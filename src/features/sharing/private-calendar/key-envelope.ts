import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { DeviceSecretIdentity, SharingCryptoGateway } from '../crypto.ts';
import { sharedDocumentDigest, signSharedDocument, validateDeviceSecretIdentity, verifySharedDocument } from '../crypto.ts';
import { canonicalJson } from '../operations.ts';
import type { VerifiedPrivateCalendarAuthority } from './authority.ts';
import { exactRecord, hexBytes } from './validation.ts';

import { snapshotXWingDeviceCapability } from '../xwing-device-capability.ts';
import type { XWingDelivery, XWingDeviceCapability, XWingKemGateway } from '../xwing-key-delivery.ts';
import { openXWingDelivery, sealXWingDelivery, verifyXWingDeviceCapability } from '../xwing-key-delivery.ts';

export interface PrivateCalendarHybridKeyAccess {
  kem: XWingKemGateway;
  capability?(authority: VerifiedPrivateCalendarAuthority, deviceId: string): Promise<XWingDeviceCapability>;
  loadSeed?(capability: XWingDeviceCapability): Promise<Uint8Array | null>;
}

const HYBRID_SUITE = 'liflow-private-calendar-key-xwing-hpke-ed25519-v2';
const SUITE = 'liflow-private-calendar-key-x25519-hkdfsha256-aes256gcm-ed25519-v1';
interface KeyHeader {
  schemaVersion: 1; suite: typeof SUITE; ownerUserId: string; accountGeneration: string; authorityDigest: string;
  keyVersion: number; revision: number; senderDeviceId: string; recipientDeviceId: string;
  ephemeralPublicKey: string; salt: string; nonce: string;
}
interface HybridHeader {
  schemaVersion: 2; suite: typeof HYBRID_SUITE; ownerUserId: string; accountGeneration: string; authorityDigest: string;
  rootDigest: string; keyVersion: number; revision: number; senderDeviceId: string; recipientDeviceId: string; capabilityDigest: string;
}
export interface WrappedPrivateCalendarKey { body: (KeyHeader & { encryptedKey: string }) | (HybridHeader & { delivery: XWingDelivery; recipientCapability: XWingDeviceCapability }); signature: string }
const HEADER_FIELDS = ['schemaVersion', 'suite', 'ownerUserId', 'accountGeneration', 'authorityDigest', 'keyVersion', 'revision', 'senderDeviceId', 'recipientDeviceId', 'ephemeralPublicKey', 'salt', 'nonce'];
const utf8 = (value: unknown) => new TextEncoder().encode(canonicalJson(value));

/** Copy bounded transport metadata before a storage/authentication await. This is not an approval check. */
export function snapshotPrivateCalendarWrappedKey(wrapped: WrappedPrivateCalendarKey): WrappedPrivateCalendarKey {
  exactRecord(wrapped, ['body', 'signature']);
  if (wrapped.body?.schemaVersion === 2) {
    const header = wrapped.body;
    exactRecord(header, ['schemaVersion', 'suite', 'ownerUserId', 'accountGeneration', 'authorityDigest', 'rootDigest',
      'keyVersion', 'revision', 'senderDeviceId', 'recipientDeviceId', 'capabilityDigest', 'delivery', 'recipientCapability']);
    exactRecord(header.delivery, ['suite', 'encapsulation', 'ciphertext']);
    for (const [name, value] of Object.entries(header)) if (name !== 'delivery' && name !== 'recipientCapability' && !(typeof value === 'string' && value.length <= 256 || Number.isSafeInteger(value))) throw new Error('本人用の鍵情報の形式が異なります。');
    if (header.suite !== HYBRID_SUITE || header.delivery.suite !== 'liflow-xwing-hpke-aes256gcm-v1') throw new Error('本人用の鍵配布方式が異なります。');
    hexBytes(header.delivery.encapsulation, 1120); hexBytes(header.delivery.ciphertext, 48);
    hexBytes(header.capabilityDigest, 32); hexBytes(wrapped.signature, 64);
    const capability = snapshotXWingDeviceCapability(header.recipientCapability);
    if (capability.body.scope !== 'private-calendar' || capability.body.userId !== header.ownerUserId
      || capability.body.deviceId !== header.recipientDeviceId) throw new Error('本人端末の受信鍵の形式が異なります。');
    return { body: { ...header, delivery: { ...header.delivery }, recipientCapability: capability }, signature: wrapped.signature };
  }
  exactRecord(wrapped.body, [...HEADER_FIELDS, 'encryptedKey']);
  hexBytes(wrapped.signature, 64);
  for (const value of Object.values(wrapped.body)) if (!(typeof value === 'string' && value.length <= 256 || Number.isSafeInteger(value))) throw new Error('本人用の鍵情報が大きすぎるか無効です。');
  return { body: { ...wrapped.body }, signature: wrapped.signature };
}

/** Public authentication precedes storage or transport; only the recipient can perform the later decryption. */
export function verifyPrivateCalendarWrappedKey(wrapped: WrappedPrivateCalendarKey, authority: VerifiedPrivateCalendarAuthority,
  recipientDeviceId: string): WrappedPrivateCalendarKey {
  wrapped = snapshotPrivateCalendarWrappedKey(wrapped);
  const header = wrapped.body; const state = authority.signed.body;
  const sender = state.devices.find((device) => device.deviceId === header.senderDeviceId);
  if (header.schemaVersion !== state.schemaVersion || header.ownerUserId !== state.ownerUserId || header.accountGeneration !== state.accountGeneration
    || header.authorityDigest !== authority.digest || header.revision !== state.revision || header.keyVersion !== state.keyVersion || !sender
    || header.recipientDeviceId !== recipientDeviceId || !state.devices.some((device) => device.deviceId === recipientDeviceId)) throw new Error('本人用の鍵の宛先・承認世代が異なります。');
  if (header.schemaVersion === 2) {
    if (header.rootDigest !== authority.anchor.rootDigest || header.capabilityDigest !== state.keyConfirmations?.find(row => row.deviceId === recipientDeviceId)?.capabilityDigest) throw new Error('本人用の受信鍵または信頼世代が異なります。');
    const capability = verifyXWingDeviceCapability(header.recipientCapability, 'private-calendar', state.ownerUserId, state.devices.find(device => device.deviceId === recipientDeviceId)!);
    if (sharedDocumentDigest(capability) !== header.capabilityDigest) throw new Error('本人端末で確認した受信鍵が異なります。');
    verifySharedDocument(header, wrapped.signature, sender);
    return wrapped;
  }
  if (header.suite !== SUITE) throw new Error('本人用の鍵の宛先・承認世代が異なります。');
  hexBytes(header.encryptedKey, 48);
  hexBytes(header.salt, 32);
  hexBytes(header.nonce, 12);
  hexBytes(header.ephemeralPublicKey, 32);
  verifySharedDocument(wrapped.body, wrapped.signature, sender); return wrapped;
}

async function hybridRecipient(authority: VerifiedPrivateCalendarAuthority, deviceId: string, port?: PrivateCalendarHybridKeyAccess) {
  const device = authority.signed.body.devices.find(row => row.deviceId === deviceId);
  const confirmation = authority.signed.body.keyConfirmations?.find(row => row.deviceId === deviceId);
  if (!port?.capability || !device || !confirmation) throw new Error('本人端末の新しい鍵配布を利用できません。');
  const capability = verifyXWingDeviceCapability(await port.capability(authority, deviceId), 'private-calendar', authority.anchor.ownerUserId, device);
  if (sharedDocumentDigest(capability) !== confirmation.capabilityDigest) throw new Error('本人端末で確認した受信鍵が異なります。');
  return { port, capability, confirmation };
}

export async function createPrivateCalendarAccountKey(crypto: SharingCryptoGateway): Promise<Uint8Array> {
  const key = await crypto.randomBytes(32);
  if (key.length !== 32) throw new Error('安全な本人用の鍵を生成できません。');
  return key;
}
/** Approval and a fresh key on revocation precede this transport step; group memberships grant no access. */
export async function wrapPrivateCalendarKey(crypto: SharingCryptoGateway, accountKey: Uint8Array, authority: VerifiedPrivateCalendarAuthority,
  sender: DeviceSecretIdentity, recipientDeviceId: string, hybrid?: PrivateCalendarHybridKeyAccess): Promise<WrappedPrivateCalendarKey> {
  sender = validateDeviceSecretIdentity(sender); const state = authority.signed.body;
  const recipient = state.devices.find((device) => device.deviceId === recipientDeviceId);
  if (accountKey.length !== 32 || !recipient || !state.devices.some((device) => device.deviceId === sender.deviceId)) throw new Error('本人用の鍵は承認済み端末にだけ渡せます。');
  const privateKey = accountKey.slice();
  let ephemeral: Uint8Array | undefined;
  let shared: Uint8Array | undefined;
  let derived: Uint8Array | undefined;
  try {
    if (state.schemaVersion === 2) {
      const { port, capability, confirmation } = await hybridRecipient(authority, recipientDeviceId, hybrid);
      const header: HybridHeader = { schemaVersion: 2, suite: HYBRID_SUITE, ownerUserId: state.ownerUserId, accountGeneration: state.accountGeneration,
        rootDigest: authority.anchor.rootDigest, authorityDigest: authority.digest, keyVersion: state.keyVersion, revision: state.revision,
        senderDeviceId: sender.deviceId, recipientDeviceId, capabilityDigest: confirmation.capabilityDigest };
      const delivery = await sealXWingDelivery(crypto, port.kem, hexBytes(capability.body.publicKey, 1216), { ...header }, privateKey);
      const body = { ...header, delivery, recipientCapability: capability };
      return { body, signature: signSharedDocument(body, sender) };
    }
    ephemeral = await crypto.randomBytes(32);
    const salt = await crypto.randomBytes(32); const nonce = await crypto.randomBytes(12);
    if (ephemeral.length !== 32 || salt.length !== 32 || nonce.length !== 12) throw new Error('安全な乱数を生成できません。');
    const header: KeyHeader = { schemaVersion: 1, suite: SUITE, ownerUserId: state.ownerUserId, accountGeneration: state.accountGeneration,
      authorityDigest: authority.digest, keyVersion: state.keyVersion, revision: state.revision, senderDeviceId: sender.deviceId, recipientDeviceId,
      ephemeralPublicKey: bytesToHex(x25519.getPublicKey(ephemeral)), salt: bytesToHex(salt), nonce: bytesToHex(nonce) };
    const aad = utf8(header);
    shared = x25519.getSharedSecret(ephemeral, hexBytes(recipient.agreementPublicKey, 32));
    derived = hkdf(sha256, shared, salt, aad, 32);
    const encrypted = await crypto.encrypt(derived, nonce, privateKey, aad);
    if (encrypted.length !== 48) throw new Error('本人用の鍵を暗号化できませんでした。');
    const body = { ...header, encryptedKey: bytesToHex(encrypted) };
    return { body, signature: signSharedDocument(body, sender) };
  } finally { privateKey.fill(0); ephemeral?.fill(0); shared?.fill(0); derived?.fill(0); }
}
export async function unwrapPrivateCalendarKey(crypto: SharingCryptoGateway, wrapped: WrappedPrivateCalendarKey,
  authority: VerifiedPrivateCalendarAuthority, recipient: DeviceSecretIdentity, hybrid?: PrivateCalendarHybridKeyAccess): Promise<Uint8Array> {
  validateDeviceSecretIdentity(recipient);
  wrapped = verifyPrivateCalendarWrappedKey(wrapped, authority, recipient.deviceId);
  if (wrapped.body.schemaVersion === 2) {
    const { delivery, recipientCapability, ...header } = wrapped.body;
    if (!hybrid?.loadSeed) throw new Error('本人端末の新しい鍵配布を利用できません。');
    const seed = await hybrid.loadSeed(recipientCapability);
    if (!seed) throw new Error('この本人端末の受信鍵を復元できません。承認済み端末で復旧してください。');
    try { return await openXWingDelivery(crypto, hybrid.kem, seed, header, delivery, 32); }
    finally { seed.fill(0); }
  }
  const { encryptedKey, ...header } = wrapped.body;
  const ciphertext = hexBytes(encryptedKey, 48);
  const salt = hexBytes(header.salt, 32);
  const nonce = hexBytes(header.nonce, 12);
  hexBytes(wrapped.signature, 64);
  const aad = utf8(header);
  const shared = x25519.getSharedSecret(hexBytes(recipient.agreementSecretKey, 32), hexBytes(header.ephemeralPublicKey, 32));
  const derived = hkdf(sha256, shared, salt, aad, 32);
  try {
    const key = await crypto.decrypt(derived, nonce, ciphertext, aad);
    if (key.length !== 32) { key.fill(0); throw new Error('本人用の鍵を復号できませんでした。'); }
    return key;
  } finally { shared.fill(0); derived.fill(0); }
}
