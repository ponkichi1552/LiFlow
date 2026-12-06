import { canonicalJson } from './operations.ts';
import { verifySharedSnapshotManifest, type SignedSharedSnapshotManifest } from './snapshots.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { sharedDocumentDigest, signSharedDocument, validateDeviceSecretIdentity, verifySharedDocument } from './crypto.ts';
import type { DeviceSecretIdentity, SharingCryptoGateway } from './crypto.ts';
import { FAMILY_KEY_GENERATION_SUITE, verifyCommittedFamilyGeneration, type FamilyKeyCommit, type FamilyKeyProposal } from './family-key-generation.ts';
import { sharedRosterDigest, verifySharedRosterTransition, type VerifiedSharedRoster } from './roster.ts';
import { sealXWingDelivery, openXWingDelivery, verifyXWingDeviceCapability, type XWingDelivery, type XWingKemGateway } from './xwing-key-delivery.ts';

export interface FamilyKeyFloor {
  suite: typeof FAMILY_KEY_GENERATION_SUITE;
  groupId: string;
  firstVersion: number;
  baseRosterDigest: string;
  commitDigest: string;
  proposal: FamilyKeyProposal;
  commit: FamilyKeyCommit;
}
declare const authenticatedFloor: unique symbol;
export type VerifiedFamilyKeyFloor = FamilyKeyFloor & { readonly [authenticatedFloor]: true };

export function verifyFamilyKeyFloor(floor: FamilyKeyFloor, source: VerifiedSharedRoster): VerifiedFamilyKeyFloor {
  if (!floor || Object.keys(floor).sort().join(',') !== 'baseRosterDigest,commit,commitDigest,firstVersion,groupId,proposal,suite'
    || floor.suite !== FAMILY_KEY_GENERATION_SUITE || floor.groupId !== source.body.groupId
    || floor.firstVersion !== source.body.keyVersion + 1 || floor.baseRosterDigest !== sharedRosterDigest(source)) throw new Error('Invalid family key floor');
  verifyCommittedFamilyGeneration(source, floor.proposal.body.enrollmentId, floor.proposal, floor.commit, floor.commitDigest);
  return floor as VerifiedFamilyKeyFloor;
}

export const ACTIVE_FAMILY_KEY_SUITE = 'liflow-family-xwing-hpke-ed25519-v1';
interface ActiveKeyHeader {
  schemaVersion: 2; suite: typeof ACTIVE_FAMILY_KEY_SUITE; groupId: string; keyVersion: number; floorDigest: string;
  previousDigest: string; rosterDigest: string; senderDeviceId: string; recipientUserId: string; recipientDeviceId: string;
  capabilityDigest: string; keyDigest: string;
}
export interface ActiveFamilyKey extends ActiveKeyHeader { delivery: XWingDelivery; signature: string }
function header(floor: VerifiedFamilyKeyFloor, previous: VerifiedSharedRoster, next: VerifiedSharedRoster,
  userId: string, deviceId: string, keyDigest: string) {
  if (floor.groupId !== next.body.groupId || floor.firstVersion > previous.body.keyVersion || !/^[0-9a-f]{64}$/u.test(keyDigest)
    || next.body.previousDigest !== sharedRosterDigest(previous) || next.body.keyVersion !== previous.body.keyVersion + 1
    || next.body.closed || next.body.accountDeviceRestore || next.signer.deviceId !== previous.body.ownerDeviceId) throw new Error('Invalid hybrid family transition');
  const identity = next.body.members.find(member => member.userId === userId)?.devices.find(device => device.identity.deviceId === deviceId)?.identity;
  const old = floor.proposal.body.recipients.find(recipient => recipient.capability.body.deviceId === deviceId)?.capability;
  if (!identity || !old) throw new Error('A confirmed hybrid recipient is required');
  const capability = verifyXWingDeviceCapability(old, 'family', userId, identity);
  const context: ActiveKeyHeader = { schemaVersion: 2, suite: ACTIVE_FAMILY_KEY_SUITE, groupId: next.body.groupId, keyVersion: next.body.keyVersion,
    floorDigest: floor.commitDigest, previousDigest: next.body.previousDigest, rosterDigest: sharedRosterDigest(next),
    senderDeviceId: previous.body.ownerDeviceId, recipientUserId: userId, recipientDeviceId: deviceId,
    capabilityDigest: sharedDocumentDigest(capability), keyDigest };
  return { context, capability };
}

export function verifyActiveFamilyKey(floor: VerifiedFamilyKeyFloor, previous: VerifiedSharedRoster, next: VerifiedSharedRoster,
  value: ActiveFamilyKey, userId: string, deviceId: string) {
  const { context, capability } = header(floor, previous, next, userId, deviceId, value.keyDigest);
  if (Object.keys(value).length !== Object.keys(context).length + 2
    || Object.entries(context).some(([key, expected]) => value[key as keyof ActiveKeyHeader] !== expected)
    || !value.delivery || Object.keys(value.delivery).sort().join(',') !== 'ciphertext,encapsulation,suite'
    || value.delivery.suite !== 'liflow-xwing-hpke-aes256gcm-v1' || typeof value.delivery.encapsulation !== 'string'
    || !/^[a-f0-9]{2240}$/u.test(value.delivery.encapsulation) || !/^[a-f0-9]{96}$/u.test(value.delivery.ciphertext)) {
    throw new Error('Invalid active family key envelope');
  }
  verifySharedDocument({ ...context, delivery: value.delivery }, value.signature, next.signer);
  return { context, capability };
}

export async function sealActiveFamilyKeys(crypto: SharingCryptoGateway, kem: XWingKemGateway, floor: VerifiedFamilyKeyFloor,
  previous: VerifiedSharedRoster, next: VerifiedSharedRoster, owner: DeviceSecretIdentity, key: Uint8Array, excludedUserId?: string) {
  verifySharedRosterTransition(previous, next);
  const signer = validateDeviceSecretIdentity(owner);
  if (signer.deviceId !== previous.body.ownerDeviceId || key.length !== 32 || !key.some(byte => byte !== 0)) throw new Error('Invalid family key or sender');
  const copy = Uint8Array.from(key);
  try {
    const keyDigest = bytesToHex(sha256(copy));
    const keys: ActiveFamilyKey[] = [];
    for (const member of next.body.members) {
      if (member.userId === excludedUserId) continue;
      for (const device of member.devices) {
        const { context, capability } = header(floor, previous, next, member.userId, device.identity.deviceId, keyDigest);
        const delivery = await sealXWingDelivery(crypto, kem, hexToBytes(capability.body.publicKey), { ...context }, copy);
        const body = { ...context, delivery };
        keys.push({ ...body, signature: signSharedDocument(body, signer) });
      }
    }
    return keys;
  } finally { copy.fill(0); }
}

export async function openActiveFamilyKey(crypto: SharingCryptoGateway, kem: XWingKemGateway, floor: VerifiedFamilyKeyFloor,
  previous: VerifiedSharedRoster, next: VerifiedSharedRoster, key: ActiveFamilyKey, userId: string, deviceId: string, seed: Uint8Array) {
  const { context } = verifyActiveFamilyKey(floor, previous, next, key, userId, deviceId);
  const value = await openXWingDelivery(crypto, kem, seed, { ...context }, key.delivery, 32);
  if (bytesToHex(sha256(value)) !== context.keyDigest) { value.fill(0); throw new Error('Family key commitment mismatch'); }
  return value;
}

export interface FamilyActivationCandidate {
  groupId: string; proof: FamilyKeyFloor; next: VerifiedSharedRoster; baseSnapshotId: string | null;
  manifest: SignedSharedSnapshotManifest; ownerSignature: string;
}

export function verifyFamilyActivationCandidate(source: VerifiedSharedRoster, packet: FamilyActivationCandidate) {
  if (!packet || Object.keys(packet).sort().join(',') !== 'baseSnapshotId,groupId,manifest,next,ownerSignature,proof'
    || packet.groupId !== source.body.groupId || packet.baseSnapshotId !== null && typeof packet.baseSnapshotId !== 'string') {
    throw new Error('Invalid family activation record');
  }
  const floor = verifyFamilyKeyFloor(packet.proof, source);
  const next = verifySharedRosterTransition(source, packet.next);
  if (next.body.accountDeviceRestore || next.body.closed || next.body.schedulerVersion !== source.body.schedulerVersion
    || next.body.ownerDeviceId !== source.body.ownerDeviceId || next.body.ownerUserId !== source.body.ownerUserId
    || canonicalJson(next.body.members) !== canonicalJson(source.body.members)) throw new Error('Family activation cannot change membership');
  const manifest = verifySharedSnapshotManifest(packet.manifest, next);
  verifySharedDocument({ domain: 'liflow-family-activate-v1', groupId: packet.groupId, floorDigest: floor.commitDigest,
    baseSnapshotId: packet.baseSnapshotId, rosterDigest: sharedRosterDigest(next), manifestDigest: sharedDocumentDigest(manifest) },
  packet.ownerSignature, next.signer);
  return { floor, next, manifest };
}
