import { doc, getDocFromServer, type Firestore } from 'firebase/firestore';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { openActiveFamilyKey, sealActiveFamilyKeys, verifyFamilyKeyFloor, type ActiveFamilyKey, type FamilyKeyFloor,
  type VerifiedFamilyKeyFloor } from '../../features/sharing/active-family-keys.ts';
import { commitFamilyKeyGeneration, FAMILY_KEY_GENERATION_SUITE, openCommittedFamilyKey, type FamilyKeyProposal, type FamilyKeyReceipt } from '../../features/sharing/family-key-generation.ts';
import { sharedDocumentDigest } from '../../features/sharing/crypto.ts';
import type { DeviceSecretIdentity, SharingCryptoGateway } from '../../features/sharing/crypto.ts';
import type { VerifiedSharedRoster } from '../../features/sharing/roster.ts';
import { createXWingDeviceKeyVault, type XWingKemGateway } from '../../features/sharing/xwing-key-delivery.ts';

interface Options {
  firestore: Firestore; groupId: string; userId: string; identity: DeviceSecretIdentity; crypto: SharingCryptoGateway;
  receivingKem(): Promise<XWingKemGateway | null>; archive(): readonly VerifiedSharedRoster[]; check(): void;
  vault: { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<void> };
  readLegacy(version: number): Promise<Uint8Array | null>; saveLegacy(version: number, key: Uint8Array): Promise<void>;
}

/** A hybrid key is kept outside the legacy key namespace so an older client cannot reuse it for a classical restore grant. */
export function createActiveFamilyKeys(input: Options) {
  const root = doc(input.firestore, 'sharingGroups', input.groupId);
  let active: VerifiedFamilyKeyFloor | null = null;
  let legacyThrough = 0;
  const pinName = ['family-xwing-floor', input.userId, input.identity.deviceId, input.groupId].join(':');
  let pin: { firstVersion: number; commitDigest: string } | null | undefined;
  async function pinned() {
    if (pin === undefined) {
      const text = await input.vault.getItem(pinName); input.check();
      if (text === null) return pin = null;
      const match = /^([1-9][0-9]{0,15}):([0-9a-f]{64})$/u.exec(text);
      if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) < 2) throw new Error('Invalid saved family key floor');
      pin = { firstVersion: Number(match[1]), commitDigest: match[2] };
    }
    return pin;
  }
  async function remember(proof: VerifiedFamilyKeyFloor) {
    const known = await pinned();
    if (known && (known.firstVersion !== proof.firstVersion || known.commitDigest !== proof.commitDigest)) throw new Error('Family key floor changed');
    if (!known) {
      await input.vault.setItem(pinName, proof.firstVersion + ':' + proof.commitDigest); input.check();
      pin = { firstVersion: proof.firstVersion, commitDigest: proof.commitDigest };
    }
  }
  const keyName = (floor: { commitDigest: string }, version: number) =>
    ['family-xwing-key', input.userId, input.identity.deviceId, input.groupId, floor.commitDigest, version].join(':');
  async function floor(version: number) {
    input.check();
    if (active) return version >= active.firstVersion ? active : null;
    if (version <= legacyThrough) return null;
    const knownVersion = input.archive().at(-1)?.body.keyVersion ?? 0;
    const row = await getDocFromServer(doc(root, 'familyKeyFloor', 'current')); input.check();
    if (!row.exists()) {
      // The floor can only appear together with a subsequent roster version.
      if (await pinned() !== null) throw new Error('Previously committed family floor is missing');
      legacyThrough = Math.max(legacyThrough, knownVersion);
      return null;
    }
    const record = row.get('proofJson');
    if (typeof record !== 'string' || record.length > 500000) throw new Error('Invalid family key floor record');
    const value = JSON.parse(record) as FamilyKeyFloor;
    const source = input.archive().find(epoch => epoch.body.keyVersion === value.firstVersion - 1);
    if (!source || row.get('firstVersion') !== value.firstVersion || row.get('commitDigest') !== value.commitDigest) {
      throw new Error('Missing verified family activation history');
    }
    const verified = verifyFamilyKeyFloor(value, source);
    await remember(verified);
    active = verified;
    return version >= active.firstVersion ? active : null;
  }
  async function receiver() {
    const kem = await input.receivingKem(); input.check();
    if (!kem) throw new Error('共有鍵を受け取るにはLiFlowを更新してください。');
    return kem;
  }
  return {
    async activationCandidate(current: VerifiedSharedRoster) {
      const policy = await getDocFromServer(doc(root, 'familyKeyEnrollment', 'policy')); input.check();
      const enrollmentId = policy.get('enrollmentId');
      if (policy.get('enabled') !== true || typeof enrollmentId !== 'string' || !/^[a-f0-9]{64}$/u.test(enrollmentId)
        || current.body.ownerDeviceId !== input.identity.deviceId) throw new Error('No approved family enrollment');
      const stage = doc(root, 'familyKeyStages', enrollmentId);
      const record = await getDocFromServer(stage); input.check();
      const json = record.get('recordJson');
      if (typeof json !== 'string' || json.length > 420000) throw new Error('Missing family proposal');
      const proposal = JSON.parse(json) as FamilyKeyProposal;
      const receipts = await Promise.all(current.body.members.flatMap(member => member.devices.map(async device => {
        const row = await getDocFromServer(doc(stage, 'receipts', device.identity.deviceId)); input.check();
        const text = row.get('recordJson');
        if (typeof text !== 'string' || text.length > 1200) throw new Error('Missing family device confirmation');
        return JSON.parse(text) as FamilyKeyReceipt;
      })));
      const commit = commitFamilyKeyGeneration({ enrollmentId, current, owner: input.identity, proposal, receipts });
      const proof = verifyFamilyKeyFloor({ suite: FAMILY_KEY_GENERATION_SUITE, groupId: input.groupId, firstVersion: current.body.keyVersion + 1,
        baseRosterDigest: proposal.body.baseRosterDigest, commitDigest: sharedDocumentDigest(commit), proposal, commit }, current);
      const capability = proposal.body.recipients.find(row => row.capability.body.deviceId === input.identity.deviceId)!.capability;
      const kem = await receiver();
      const seed = await createXWingDeviceKeyVault(input.vault, input.crypto, kem).loadSeed(capability);
      if (!seed) throw new Error('Missing confirmed device key');
      try {
        const key = await openCommittedFamilyKey({ current, identity: input.identity, seed, enrollmentId, crypto: input.crypto, kem,
          proposal, commit, pinnedCommitDigest: proof.commitDigest });
        return { proof, key };
      } finally { seed.fill(0); }
    },
    async wrapForDeletion(previous: VerifiedSharedRoster, next: VerifiedSharedRoster, key: Uint8Array, supplied: FamilyKeyFloor) {
      const source = input.archive().find(epoch => epoch.body.keyVersion === supplied.firstVersion - 1);
      if (!source) throw new Error('Incomplete family activation history');
      const trusted = verifyFamilyKeyFloor(supplied, source);
      await remember(trusted);
      if (active && active.commitDigest !== trusted.commitDigest) throw new Error('Conflicting family key floor');
      return sealActiveFamilyKeys(input.crypto, await receiver(), trusted, previous, next, input.identity, key, input.userId);
    },
    async wrap(previous: VerifiedSharedRoster, next: VerifiedSharedRoster, key: Uint8Array, excludedUserId?: string) {
      const active = await floor(next.body.keyVersion); if (!active) return null;
      return sealActiveFamilyKeys(input.crypto, await receiver(), active, previous, next, input.identity, key, excludedUserId);
    },
    async saveKey(version: number, key: Uint8Array) {
      const active = await floor(version);
      if (!active) return input.saveLegacy(version, key);
      if (key.length !== 32) throw new Error('Invalid family key size');
      input.check(); await input.vault.setItem(keyName(active, version), bytesToHex(key)); input.check();
    },
    async readKey(version: number) {
      input.check();
      const pin = await pinned();
      // A committed hybrid epoch never writes a key into the legacy vault, even after a process restart.
      if (!pin || version < pin.firstVersion) {
        const saved = await input.readLegacy(version); input.check();
        if (saved || pin) return saved;
      }
      const archive = input.archive();
      const previous = archive.find(epoch => epoch.body.keyVersion === version - 1);
      const next = archive.find(epoch => epoch.body.keyVersion === version);
      function requireRecipient() {
        if (!next || !previous || !next.body.members.find(member => member.userId === input.userId)?.devices.some(device => device.identity.deviceId === input.identity.deviceId)) {
          throw new Error('No approved family key epoch for device');
        }
        return { previous, next };
      }
      if (pin) {
        requireRecipient();
        const saved = await input.vault.getItem(keyName(pin, version)); input.check();
        if (saved !== null) {
          if (!/^[a-f0-9]{64}$/u.test(saved)) throw new Error('Invalid saved hybrid family key');
          return hexToBytes(saved);
        }
      }
      const active = await floor(version);
      if (!active) return null;
      const epoch = requireRecipient();
      const capability = active.proposal.body.recipients.find(recipient => recipient.capability.body.deviceId === input.identity.deviceId)?.capability;
      if (!capability || capability.body.userId !== input.userId) throw new Error('Device was not enrolled for hybrid family delivery');
      const kem = await receiver();
      const seed = await createXWingDeviceKeyVault(input.vault, input.crypto, kem).loadSeed(capability);
      if (!seed) throw new Error('Registered hybrid family key is missing from this device');
      let result: Uint8Array | undefined;
      try {
        input.check();
        if (version === active.firstVersion) result = await openCommittedFamilyKey({ current: epoch.previous, identity: input.identity, seed,
          enrollmentId: active.proposal.body.enrollmentId, crypto: input.crypto, kem, proposal: active.proposal,
          commit: active.commit, pinnedCommitDigest: active.commitDigest });
        else {
          const row = await getDocFromServer(doc(root, 'familyHybridKeys', version + '_' + input.identity.deviceId)); input.check();
          const json = row.get('wrappedKeyJson');
          if (typeof json !== 'string' || json.length > 10000 || row.get('floorDigest') !== active.commitDigest) throw new Error('Invalid family key record');
          const key = JSON.parse(json) as ActiveFamilyKey;
          result = await openActiveFamilyKey(input.crypto, kem, active, epoch.previous, epoch.next, key, input.userId, input.identity.deviceId, seed);
        }
        input.check();
        await input.vault.setItem(keyName(active, version), bytesToHex(result)); input.check();
        return Uint8Array.from(result);
      } finally { seed.fill(0); result?.fill(0); }
    },
  };
}
export type ActiveFamilyKeys = ReturnType<typeof createActiveFamilyKeys>;
