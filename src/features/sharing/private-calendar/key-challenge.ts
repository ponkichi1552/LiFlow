import { bytesToHex } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { DevicePublicIdentity } from '../crypto.ts';
import { sharedDocumentDigest, verifySharedDocument } from '../crypto.ts';
import { verifyXWingDeviceCapability, type XWingDeviceCapability } from '../xwing-device-capability.ts';
import type { XWingDelivery } from '../xwing-key-delivery.ts';
import type { PrivateCalendarTrustAnchor, VerifiedPrivateCalendarAuthority } from './authority.ts';
import { authenticatePrivateCalendarReadiness, type PrivateCalendarReadiness } from './key-confirmation.ts';
import { exactRecord, hexBytes } from './validation.ts';

export const challengeContext = (anchor: PrivateCalendarTrustAnchor, authorityDigest: string, deviceId: string, capabilityDigest: string) =>
  ({ ...anchor, authorityDigest, deviceId, capabilityDigest });
export const challengeSuite = 'liflow-private-calendar-xwing-challenge-v1';
export type ChallengeContext = ReturnType<typeof challengeContext> & { suite: typeof challengeSuite; issuerDeviceId: string; commitment: string; pairingDigest?: string };
export interface PrivateCalendarKeyChallenge {
  body: ChallengeContext & { delivery: XWingDelivery };
  signature: string;
}

export function verifiedCapability(capability: XWingDeviceCapability, authority: VerifiedPrivateCalendarAuthority, device: DevicePublicIdentity) {
  return verifyXWingDeviceCapability(capability, 'private-calendar', authority.anchor.ownerUserId, device);
}

/** Validate public bounds and the issuing device before asking a recipient to open any ciphertext. */
export function authenticatePrivateCalendarKeyChallenge(raw: PrivateCalendarKeyChallenge, current: VerifiedPrivateCalendarAuthority,
  recipient: DevicePublicIdentity, capability: XWingDeviceCapability): PrivateCalendarKeyChallenge {
  exactRecord(raw, ['body', 'signature']);
  exactRecord(raw.body, ['suite', 'ownerUserId', 'rootDigest', 'accountGeneration', 'authorityDigest', 'deviceId', 'capabilityDigest', 'issuerDeviceId', 'commitment', 'delivery', ...(Object.hasOwn(raw.body, 'pairingDigest') ? ['pairingDigest'] : [])]);
  exactRecord(raw.body.delivery, ['suite', 'encapsulation', 'ciphertext']);
  const body = { ...raw.body, delivery: { ...raw.body.delivery } };
  const signature = raw.signature;
  if (body.suite !== challengeSuite || body.delivery.suite !== 'liflow-xwing-hpke-aes256gcm-v1') throw new Error('本人端末の鍵確認の形式が異なります。');
  hexBytes(body.delivery.encapsulation, 1120); hexBytes(body.delivery.ciphertext, 48);
  if (Object.hasOwn(body, 'pairingDigest')) hexBytes(body.pairingDigest, 32);
  hexBytes(body.commitment, 32); hexBytes(signature, 64);
  const expected = challengeContext(current.anchor, current.digest, recipient.deviceId, sharedDocumentDigest(verifiedCapability(capability, current, recipient)));
  if (Object.entries(expected).some(([key, value]) => body[key as keyof typeof expected] !== value)) throw new Error('本人端末の鍵の確認世代が異なります。');
  const issuer = current.signed.body.devices.find(device => device.deviceId === body.issuerDeviceId);
  if (!issuer || current.signed.body.schemaVersion === 1 && issuer.deviceId !== current.signed.body.mainDeviceId) throw new Error('未承認の端末からの鍵確認です。');
  verifySharedDocument(body, signature, issuer);
  return { body, signature };
}

/** Only a matching, fresh signed preimage can authorize the new recipient's key. */
export function verifyPrivateCalendarKeyConfirmation(raw: PrivateCalendarReadiness, challenge: PrivateCalendarKeyChallenge,
  authority: VerifiedPrivateCalendarAuthority, recipient: DevicePublicIdentity, capability: XWingDeviceCapability) {
  const checked = authenticatePrivateCalendarKeyChallenge(challenge, authority, recipient, capability);
  const receipt = authenticatePrivateCalendarReadiness(raw, authority.anchor, recipient);
  if (receipt.challengeDigest !== sharedDocumentDigest(checked) || receipt.capabilityDigest !== checked.body.capabilityDigest
    || receipt.authorityDigest !== authority.digest || bytesToHex(sha256(hexBytes(receipt.response, 32))) !== checked.body.commitment) throw new Error('本人端末の鍵確認が完了していません。');
  return receipt;
}
