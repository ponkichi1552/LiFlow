import { verifyFamilyActivationCandidate, type FamilyActivationCandidate } from '../../features/sharing/active-family-keys.ts';
import { doc, getDocFromServer, runTransaction, serverTimestamp, Timestamp } from 'firebase/firestore';
import type { DocumentData, DocumentReference, Firestore } from 'firebase/firestore';
import { sharedDocumentDigest, validateDeviceSecretIdentity } from '../../features/sharing/crypto.ts';
import type { DeviceSecretIdentity, SharingCryptoGateway } from '../../features/sharing/crypto.ts';
import { confirmFamilyKeyGeneration, prepareFamilyKeyGeneration, verifyFamilyKeyConfirmations,
  verifyPreparedFamilyKeyGeneration } from '../../features/sharing/family-key-generation.ts';
import type { FamilyKeyProposal, FamilyKeyReceipt } from '../../features/sharing/family-key-generation.ts';
import { canonicalJson } from '../../features/sharing/operations.ts';
import { sharedRosterDigest, validateSharedRoster } from '../../features/sharing/roster.ts';
import type { VerifiedSharedRoster } from '../../features/sharing/roster.ts';
import { createXWingDeviceKeyVault, verifyXWingDeviceCapability } from '../../features/sharing/xwing-key-delivery.ts';
import type { XWingDeviceCapability, XWingKemGateway } from '../../features/sharing/xwing-key-delivery.ts';
import { sharingCloudWithDeadline, sharingSequenceGuard } from './network-deadline.ts';

interface EnrollmentInput {
  firestore: Firestore;
  current: VerifiedSharedRoster;
  identity: DeviceSecretIdentity;
  userId: string;
  checkAccount: () => void;
  crypto: SharingCryptoGateway;
  kem: XWingKemGateway;
  vault: { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<void> };
}
type EnrollmentState = 'disabled' | 'waiting-for-devices' | 'waiting-for-owner' | 'confirmed' | 'all-confirmed';
type RecordKind = 'proposal' | 'capabilities' | 'receipts';
type Content = { proposal: FamilyKeyProposal; capabilities: XWingDeviceCapability; receipts: FamilyKeyReceipt };
const limits: Record<RecordKind, number> = { proposal: 420000, capabilities: 4000, receipts: 1200 };
const digest = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);

/** One foreground step. No code in this adapter reads or writes an active family key or mutates the roster. */
export function createFamilyKeyEnrollment(input: EnrollmentInput) {
  // Only the caller can verify the current checkpoint against its existing local trust anchor.
  const current = validateSharedRoster(input.current) as VerifiedSharedRoster;
  const identity = validateDeviceSecretIdentity(input.identity);
  const { groupId, ownerDeviceId, keyVersion } = current.body;
  const group = doc(input.firestore, 'sharingGroups', groupId);
  const baseRosterDigest = sharedRosterDigest(current);
  const devices = current.body.members.flatMap(member => member.devices.map(device => ({ userId: member.userId, identity: device.identity })));
  if (current.body.closed || !devices.some(device => device.userId === input.userId && device.identity.deviceId === identity.deviceId)) {
    throw new Error('Family enrollment requires an approved device');
  }
  const local = createXWingDeviceKeyVault(input.vault, input.crypto, input.kem);
  const capabilityPointer = 'family-xwing-capability:' + input.userId + ':' + identity.deviceId;
  let pending: Promise<EnrollmentState> | undefined;

  async function advance(): Promise<EnrollmentState> {
    const check = sharingSequenceGuard(input.checkAccount);
    check();
    const policy = await getDocFromServer(doc(group, 'familyKeyEnrollment', 'policy'));
    check();
    if (!policy.exists() || policy.get('enabled') !== true) return 'disabled';
    const enrollmentId = policy.get('enrollmentId');
    if (policy.get('schemaVersion') !== 1 || !digest(enrollmentId) || policy.get('baseRosterDigest') !== baseRosterDigest
      || policy.get('keyVersion') !== keyVersion) throw new Error('Family enrollment no longer matches the approved roster');
    const stage = doc(group, 'familyKeyStages', enrollmentId);

    function address(kind: RecordKind, deviceId: string): DocumentReference {
      return kind === 'proposal' ? stage : doc(stage, kind, deviceId);
    }
    function parse<K extends RecordKind>(kind: K, deviceId: string, data: DocumentData, proposalDigest?: string): Content[K] {
      if (data.schemaVersion !== 1 || data.deviceId !== deviceId || data.keyVersion !== keyVersion + 1
        || data.baseRosterDigest !== baseRosterDigest || data.proposalDigest !== proposalDigest || !(data.createdAt instanceof Timestamp)
        || typeof data.recordJson !== 'string' || data.recordJson.length > limits[kind]) throw new Error('Invalid family enrollment record');
      const record = JSON.parse(data.recordJson);
      if (sharedDocumentDigest(record) !== data.digest) throw new Error('Family enrollment record digest mismatch');
      return record as Content[K];
    }
    async function read<K extends RecordKind>(kind: K, deviceId: string, proposalDigest?: string): Promise<Content[K] | null> {
      check();
      const saved = await getDocFromServer(address(kind, deviceId));
      check();
      return saved.exists() ? parse(kind, deviceId, saved.data(), proposalDigest) : null;
    }
    async function put<K extends RecordKind>(kind: K, deviceId: string, candidate: Content[K], proposalDigest?: string): Promise<Content[K]> {
      const recordJson = canonicalJson(candidate);
      if (recordJson.length > limits[kind]) throw new Error('Family enrollment record is too large');
      const target = address(kind, deviceId);
      check();
      const result = await runTransaction(input.firestore, async transaction => {
        check();
        const saved = await transaction.get(target);
        check();
        if (saved.exists()) return parse(kind, deviceId, saved.data(), proposalDigest);
        transaction.set(target, { schemaVersion: 1, deviceId, baseRosterDigest, keyVersion: keyVersion + 1,
          createdAt: serverTimestamp(), recordJson, digest: sharedDocumentDigest(candidate), ...(proposalDigest ? { proposalDigest } : {}) });
        return candidate;
      });
      check();
      return result;
    }

    // Persist and reread the seed before publishing. Retries recover the same capability, even after an uncertain write.
    let capability = await read('capabilities', identity.deviceId);
    if (!capability) {
      const previous = await input.vault.getItem(capabilityPointer);
      check();
      const candidate = previous === null ? await local.create('family', input.userId, identity)
        : verifyXWingDeviceCapability(JSON.parse(previous), 'family', input.userId, identity);
      const seed = await local.loadSeed(candidate);
      if (!seed) throw new Error('Missing stored family enrollment seed');
      seed.fill(0);
      check();
      await input.vault.setItem(capabilityPointer, canonicalJson(candidate));
      capability = await put('capabilities', identity.deviceId, candidate);
    }
    capability = verifyXWingDeviceCapability(capability, 'family', input.userId, identity);
    const persistedSeed = await local.loadSeed(capability);
    if (!persistedSeed) throw new Error('The registered family key is unavailable on this device');
    try {
      let proposal = await read('proposal', ownerDeviceId);
      const owner = identity.deviceId === ownerDeviceId;
      if (!proposal) {
        if (!owner) return 'waiting-for-owner';
        const capabilities = await Promise.all(devices.map(device => read('capabilities', device.identity.deviceId)));
        if (capabilities.some(value => value === null)) return 'waiting-for-devices';
        const candidate = await prepareFamilyKeyGeneration({ ...input, enrollmentId, current, owner: identity,
          capabilities: capabilities.filter(value => value !== null) });
        proposal = await put('proposal', ownerDeviceId, candidate);
      }
      verifyPreparedFamilyKeyGeneration(current, enrollmentId, proposal);
      const entry = proposal.body.recipients.find(recipient => recipient.capability.body.deviceId === identity.deviceId);
      if (!entry || sharedDocumentDigest(entry.capability) !== sharedDocumentDigest(capability)) {
        throw new Error('Family key proposal does not use the registered device key');
      }
      const receipt = await confirmFamilyKeyGeneration({ ...input, enrollmentId, current, identity, proposal, seed: persistedSeed });
      const proposalDigest = sharedDocumentDigest(proposal);
      const saved = await put('receipts', identity.deviceId, receipt, proposalDigest);
      if (sharedDocumentDigest(saved) !== sharedDocumentDigest(receipt)) throw new Error('Different family key receipt already exists');
      if (!owner) return 'confirmed';
      const receipts = await Promise.all(devices.map(device => read('receipts', device.identity.deviceId, proposalDigest)));
      if (receipts.some(value => value === null)) return 'confirmed';
      verifyFamilyKeyConfirmations(current, enrollmentId, proposal, receipts.filter(value => value !== null));
      return 'all-confirmed';
    } finally { persistedSeed.fill(0); }
  }
  async function stageActivation(prepare: () => Promise<FamilyActivationCandidate>) {
    if (identity.deviceId !== ownerDeviceId) return;
    // Stage generation during an explicitly opted-in foreground refresh. Feature enablement alone never publishes it.
    const check = sharingSequenceGuard(input.checkAccount, 120000);
    check();
    const policy = await getDocFromServer(doc(group, 'familyKeyEnrollment', 'policy')); check();
    if (!policy.exists() || policy.get('enabled') !== true || policy.get('prepareActivation') !== true) return;
    const enrollmentId = policy.get('enrollmentId');
    if (!digest(enrollmentId) || policy.get('baseRosterDigest') !== baseRosterDigest || policy.get('keyVersion') !== keyVersion) {
      throw new Error('Family activation source changed');
    }
    const target = doc(group, 'familyKeyStages', enrollmentId, 'activation', 'current');
    function verify(data: DocumentData) {
      if (data.baseRosterDigest !== baseRosterDigest || data.keyVersion !== keyVersion + 1 || data.deviceId !== identity.deviceId
        || typeof data.recordJson !== 'string' || data.recordJson.length > 700000) throw new Error('Invalid saved family activation candidate');
      const packet = JSON.parse(data.recordJson) as FamilyActivationCandidate;
      if (packet.proof.proposal.body.enrollmentId !== enrollmentId || sharedDocumentDigest(packet) !== data.digest) throw new Error('Wrong family activation candidate');
      verifyFamilyActivationCandidate(current, packet);
    }
    const saved = await getDocFromServer(target); check();
    if (saved.exists()) { verify(saved.data()); return; }
    const packet = await prepare(); check();
    const data = { baseRosterDigest, keyVersion: keyVersion + 1, deviceId: identity.deviceId, recordJson: canonicalJson(packet), digest: sharedDocumentDigest(packet) };
    verify(data);
    await runTransaction(input.firestore, async tx => {
      check(); const prior = await tx.get(target); check();
      if (prior.exists()) { verify(prior.data()); return; }
      tx.set(target, { ...data, schemaVersion: 1, createdAt: serverTimestamp() });
    });
    check();
  }
  return sharingCloudWithDeadline({ stageActivation, advance(): Promise<EnrollmentState> {
    if (!pending) pending = advance().finally(() => { pending = undefined; });
    return pending;
  } }, 30000, name => name === 'stageActivation' ? 120000 : undefined);
}
