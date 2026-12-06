import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { sharedDocumentDigest, signSharedDocument, validateDeviceSecretIdentity, verifySharedDocument } from './crypto.ts';
import type { DevicePublicIdentity, DeviceSecretIdentity, SharingCryptoGateway } from './crypto.ts';
import { assertJsonRecord } from './operations.ts';
import { sharedRosterDigest, validateSharedRoster } from './roster.ts';
import type { VerifiedSharedRoster } from './roster.ts';
import { V2_SCHEDULER_VERSION, WORKSPACE_COPY_SCHEDULER_VERSION } from './v2/payload-schema.ts';
import { openXWingDelivery, sealXWingDelivery, verifyXWingDeviceCapability } from './xwing-key-delivery.ts';
import type { XWingDelivery, XWingDeviceCapability, XWingKemGateway } from './xwing-key-delivery.ts';

export const FAMILY_KEY_GENERATION_SUITE = 'liflow-family-xwing-generation-v1';
const proposalDomain = 'liflow-family-key-proposal-v1';
const receiptDomain = 'liflow-family-key-receipt-v1';
const commitDomain = 'liflow-family-key-commit-v1';
const hex = (value: unknown, bytes: number): value is string =>
  typeof value === 'string' && value.length === bytes * 2 && /^[0-9a-f]+$/u.test(value);
const hashBytes = (bytes: Uint8Array) => bytesToHex(sha256(bytes));

interface Recipient {
  capability: XWingDeviceCapability;
  challengeDigest: string;
  delivery: XWingDelivery;
}
interface Generation {
  enrollmentId: string;
  suite: typeof FAMILY_KEY_GENERATION_SUITE;
  groupId: string;
  keyVersion: number;
  baseRosterDigest: string;
  ownerDeviceId: string;
}
export interface FamilyKeyProposal {
  body: Generation & { keyDigest: string; recipients: Recipient[] };
  signature: string;
}
export interface FamilyKeyReceipt {
  body: { proposalDigest: string; deviceId: string; challenge: string };
  signature: string;
}
export interface FamilyKeyCommit {
  body: { proposalDigest: string; receipts: FamilyKeyReceipt[] };
  signature: string;
}
interface FamilyKeyCrypto {
  enrollmentId: string;
  crypto: SharingCryptoGateway;
  kem: XWingKemGateway;
}
interface FamilyKeyRecipient extends FamilyKeyCrypto {
  current: VerifiedSharedRoster;
  proposal: FamilyKeyProposal;
  identity: DeviceSecretIdentity;
  seed: Uint8Array;
}

function fields(value: unknown, expected: string[]): void {
  assertJsonRecord(value);
  if (Object.keys(value).length !== expected.length || !expected.every(field => Object.hasOwn(value, field))) {
    throw new Error('Invalid family key delivery fields');
  }
}

// The caller obtains this authority from the pinned roster chain. The owner of the current
// roster may differ from its signer after an ownership transfer or same-account restore.
function sourceRoster(current: VerifiedSharedRoster, enrollmentId: string) {
  if (!hex(enrollmentId, 32)) throw new Error('Invalid family enrollment identifier');
  const roster = validateSharedRoster(current);
  const { body } = roster;
  if (body.closed || body.schemaVersion !== 2 || ![V2_SCHEDULER_VERSION, WORKSPACE_COPY_SCHEDULER_VERSION].includes(body.schedulerVersion)
    || !Number.isSafeInteger(body.keyVersion + 1)) throw new Error('Unsupported family key generation source');
  const devices = new Map<string, { userId: string; identity: DevicePublicIdentity }>();
  for (const member of body.members) {
    for (const device of member.devices) devices.set(device.identity.deviceId, { userId: member.userId, identity: device.identity });
  }
  const owner = devices.get(body.ownerDeviceId)!.identity;
  const generation: Generation = { enrollmentId, suite: FAMILY_KEY_GENERATION_SUITE, groupId: body.groupId, keyVersion: body.keyVersion + 1,
    baseRosterDigest: sharedRosterDigest(roster), ownerDeviceId: owner.deviceId };
  return { generation, owner, devices };
}
type Source = ReturnType<typeof sourceRoster>;

function requireOwner(owner: DeviceSecretIdentity, source: Source) {
  const identity = validateDeviceSecretIdentity(owner);
  if (identity.deviceId !== source.owner.deviceId) throw new Error('Family key generation needs the current owner');
  return identity;
}

function recipientContext(generation: Generation, keyDigest: string, capability: XWingDeviceCapability, challengeDigest: string) {
  return { ...generation, keyDigest, recipientUserId: capability.body.userId, recipientDeviceId: capability.body.deviceId,
    capabilityDigest: sharedDocumentDigest(capability), challengeDigest };
}

function allCapabilities(source: Source, capabilities: XWingDeviceCapability[]) {
  if (!Array.isArray(capabilities) || capabilities.length !== source.devices.size) throw new Error('All approved devices must support family X-Wing');
  const remaining = new Map(source.devices);
  return capabilities.map(capability => {
    const member = remaining.get(capability?.body?.deviceId);
    if (!member) throw new Error('Unknown or duplicate family key recipient');
    remaining.delete(member.identity.deviceId);
    return verifyXWingDeviceCapability(capability, 'family', member.userId, member.identity);
  });
}

function verifyProposal(source: Source, proposal: FamilyKeyProposal): void {
  fields(proposal, ['body', 'signature']);
  fields(proposal.body, [...Object.keys(source.generation), 'keyDigest', 'recipients']);
  const body = proposal.body;
  if (Object.entries(source.generation).some(([key, value]) => body[key as keyof Generation] !== value)
    || !hex(body.keyDigest, 32) || !Array.isArray(body.recipients) || body.recipients.length !== source.devices.size) {
    throw new Error('Family key proposal is outside the current generation');
  }
  allCapabilities(source, body.recipients.map(recipient => recipient.capability));
  const occupiedDigests = new Set([body.keyDigest]);
  for (const recipient of body.recipients) {
    fields(recipient, ['capability', 'challengeDigest', 'delivery']);
    fields(recipient.delivery, ['suite', 'encapsulation', 'ciphertext']);
    if (!hex(recipient.challengeDigest, 32) || occupiedDigests.has(recipient.challengeDigest)
      || recipient.delivery.suite !== 'liflow-xwing-hpke-aes256gcm-v1'
      || !hex(recipient.delivery.encapsulation, 1120) || !hex(recipient.delivery.ciphertext, 64 + 16)) {
      throw new Error('Invalid hybrid family key envelope');
    }
    occupiedDigests.add(recipient.challengeDigest);
  }
  verifySharedDocument({ domain: proposalDomain, body }, proposal.signature, source.owner);
}

async function random32(crypto: SharingCryptoGateway): Promise<Uint8Array> {
  const bytes = await crypto.randomBytes(32);
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32 || !bytes.some(byte => byte !== 0)) {
    if (bytes instanceof Uint8Array) bytes.fill(0);
    throw new Error('Family key randomness unavailable');
  }
  return bytes;
}

/** Staging consumes no old group key. The candidate key is fresh and is released only inside X-Wing envelopes. */
export async function prepareFamilyKeyGeneration(input: FamilyKeyCrypto & {
  current: VerifiedSharedRoster; owner: DeviceSecretIdentity; capabilities: XWingDeviceCapability[];
}): Promise<FamilyKeyProposal> {
  const source = sourceRoster(input.current, input.enrollmentId);
  const owner = requireOwner(input.owner, source);
  const capabilities = allCapabilities(source, input.capabilities);
  const key = await random32(input.crypto);
  try {
    const keyDigest = hashBytes(key);
    const recipients: Recipient[] = [];
    const occupiedDigests = new Set([keyDigest]);
    for (const capability of capabilities) {
      const challenge = await random32(input.crypto);
      const plaintext = new Uint8Array(64);
      try {
        plaintext.set(key);
        plaintext.set(challenge, 32);
        const challengeDigest = hashBytes(challenge);
        if (occupiedDigests.has(challengeDigest)) throw new Error('Repeated family key randomness');
        occupiedDigests.add(challengeDigest);
        const context = recipientContext(source.generation, keyDigest, capability, challengeDigest);
        const delivery = await sealXWingDelivery(input.crypto, input.kem, hexToBytes(capability.body.publicKey), context, plaintext);
        recipients.push({ capability, challengeDigest, delivery });
      } finally { plaintext.fill(0); challenge.fill(0); }
    }
    const body = { ...source.generation, keyDigest, recipients };
    return { body, signature: signSharedDocument({ domain: proposalDomain, body }, owner) };
  } finally { key.fill(0); }
}

async function openForRecipient(input: FamilyKeyRecipient, source: Source, identity: DeviceSecretIdentity): Promise<Uint8Array> {
  const { keyDigest, recipients } = input.proposal.body;
  const recipient = recipients.find(row => row.capability.body.deviceId === identity.deviceId);
  if (!recipient) throw new Error('Device is not a recipient of this family key');
  const { capability, challengeDigest } = recipient;
  const context = recipientContext(source.generation, keyDigest, capability, challengeDigest);
  const opened = await openXWingDelivery(input.crypto, input.kem, input.seed, context, { ...recipient.delivery }, 64);
  if (opened.length !== 64 || hashBytes(opened.subarray(0, 32)) !== keyDigest || hashBytes(opened.subarray(32)) !== challengeDigest) {
    opened.fill(0);
    throw new Error('Family key or device challenge mismatch');
  }
  return opened;
}

/** Confirm only after opening this device's envelope and checking that it contains the committed group key. */
export async function confirmFamilyKeyGeneration(input: FamilyKeyRecipient): Promise<FamilyKeyReceipt> {
  const source = sourceRoster(input.current, input.enrollmentId);
  verifyProposal(source, input.proposal);
  const proposalDigest = sharedDocumentDigest(input.proposal);
  const identity = validateDeviceSecretIdentity(input.identity);
  const opened = await openForRecipient(input, source, identity);
  try {
    const body = { proposalDigest, deviceId: identity.deviceId, challenge: bytesToHex(opened.subarray(32)) };
    return { body, signature: signSharedDocument({ domain: receiptDomain, body }, identity) };
  } finally { opened.fill(0); }
}

function verifyReceipts(source: Source, proposal: FamilyKeyProposal, receipts: FamilyKeyReceipt[], proposalDigest: string): void {
  if (!Array.isArray(receipts) || receipts.length !== source.devices.size) throw new Error('Every family device must confirm decryption');
  const remaining = new Map(proposal.body.recipients.map(recipient => [recipient.capability.body.deviceId, recipient]));
  for (const receipt of receipts) {
    fields(receipt, ['body', 'signature']);
    fields(receipt.body, ['proposalDigest', 'deviceId', 'challenge']);
    const { body } = receipt;
    const recipient = remaining.get(body.deviceId);
    if (!recipient || body.proposalDigest !== proposalDigest || !hex(body.challenge, 32)
      || hashBytes(hexToBytes(body.challenge)) !== recipient.challengeDigest) throw new Error('Invalid family device confirmation');
    verifySharedDocument({ domain: receiptDomain, body }, receipt.signature, source.devices.get(body.deviceId)!.identity);
    remaining.delete(body.deviceId);
  }
}

export function verifyPreparedFamilyKeyGeneration(current: VerifiedSharedRoster, enrollmentId: string, proposal: FamilyKeyProposal): void {
  verifyProposal(sourceRoster(current, enrollmentId), proposal);
}

/** Receipts prove readiness only. This check creates no commit or group key. */
export function verifyFamilyKeyConfirmations(current: VerifiedSharedRoster, enrollmentId: string, proposal: FamilyKeyProposal, receipts: FamilyKeyReceipt[]): void {
  const source = sourceRoster(current, enrollmentId);
  verifyProposal(source, proposal);
  verifyReceipts(source, proposal, receipts, sharedDocumentDigest(proposal));
}

/** The caller must compare-and-set the authoritative roster AND persist the minimum suite and commit digest atomically. */
export function commitFamilyKeyGeneration(input: {
  enrollmentId: string; current: VerifiedSharedRoster; owner: DeviceSecretIdentity; proposal: FamilyKeyProposal; receipts: FamilyKeyReceipt[];
}): FamilyKeyCommit {
  const source = sourceRoster(input.current, input.enrollmentId);
  const owner = requireOwner(input.owner, source);
  verifyProposal(source, input.proposal);
  const proposalDigest = sharedDocumentDigest(input.proposal);
  verifyReceipts(source, input.proposal, input.receipts, proposalDigest);
  const body = { proposalDigest, receipts: input.receipts.map(receipt => ({ body: { ...receipt.body }, signature: receipt.signature })) };
  return { body, signature: signSharedDocument({ domain: commitDomain, body }, owner) };
}

/** Authenticate the owner and all recipient confirmations using the pinned predecessor. */
export function verifyCommittedFamilyGeneration(current: VerifiedSharedRoster, enrollmentId: string, proposal: FamilyKeyProposal,
  commit: FamilyKeyCommit, pinnedCommitDigest: string): void {
  const source = sourceRoster(current, enrollmentId);
  verifyProposal(source, proposal);
  const proposalDigest = sharedDocumentDigest(proposal);
  fields(commit, ['body', 'signature']);
  fields(commit.body, ['proposalDigest', 'receipts']);
  if (commit.body.proposalDigest !== proposalDigest) throw new Error('Wrong family key proposal');
  verifyReceipts(source, proposal, commit.body.receipts, proposalDigest);
  verifySharedDocument({ domain: commitDomain, body: commit.body }, commit.signature, source.owner);
  if (!hex(pinnedCommitDigest, 32) || sharedDocumentDigest(commit) !== pinnedCommitDigest) {
    throw new Error('Family key generation does not match its trusted commit');
  }
}

/** Read a committed generation using the digest from authenticated state and its verified predecessor roster. */
export async function openCommittedFamilyKey(input: FamilyKeyRecipient & {
  commit: FamilyKeyCommit; pinnedCommitDigest: string;
}): Promise<Uint8Array> {
  verifyCommittedFamilyGeneration(input.current, input.enrollmentId, input.proposal, input.commit, input.pinnedCommitDigest);
  const source = sourceRoster(input.current, input.enrollmentId);
  const identity = validateDeviceSecretIdentity(input.identity);
  const opened = await openForRecipient(input, source, identity);
  try { return new Uint8Array(opened.subarray(0, 32)); }
  finally { opened.fill(0); }
}
