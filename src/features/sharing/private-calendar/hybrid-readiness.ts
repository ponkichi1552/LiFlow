import { bytesToHex } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { DevicePublicIdentity, DeviceSecretIdentity, SharingCryptoGateway } from '../crypto.ts';
import { sharedDocumentDigest, signSharedDocument, validateDevicePublicIdentity, validateDeviceSecretIdentity } from '../crypto.ts';
import { openXWingDelivery, sealXWingDelivery, type XWingDeviceCapability, type XWingKemGateway } from '../xwing-key-delivery.ts';
import type { VerifiedPrivateCalendarAuthority } from './authority.ts';
import { receiptSuite } from './key-confirmation.ts';
import { challengeContext, challengeSuite, authenticatePrivateCalendarKeyChallenge, verifiedCapability, type ChallengeContext, type PrivateCalendarKeyChallenge } from './key-challenge.ts';
import { hexBytes } from './validation.ts';

export async function issuePrivateCalendarKeyChallenge(crypto: SharingCryptoGateway, kem: XWingKemGateway,
  current: VerifiedPrivateCalendarAuthority, issuer: DeviceSecretIdentity, recipient: DevicePublicIdentity, capability: XWingDeviceCapability, pairingDigest?: string): Promise<PrivateCalendarKeyChallenge> {
  issuer = validateDeviceSecretIdentity(issuer);
  recipient = validateDevicePublicIdentity(recipient);
  if (!current.signed.body.devices.some(device => device.deviceId === issuer.deviceId)
    || current.signed.body.schemaVersion === 1 && issuer.deviceId !== current.signed.body.mainDeviceId) throw new Error('本人端末の承認を確認してください。');
  const cap = verifiedCapability(capability, current, recipient);
  const challenge = await crypto.randomBytes(32);
  try {
    if (challenge.length !== 32) throw new Error('本人端末の確認用の乱数を生成できません。');
    const header: ChallengeContext = { suite: challengeSuite, ...challengeContext(current.anchor, current.digest, recipient.deviceId, sharedDocumentDigest(cap)),
      issuerDeviceId: issuer.deviceId, commitment: bytesToHex(sha256(challenge)), ...(pairingDigest ? { pairingDigest } : {}) };
    const delivery = await sealXWingDelivery(crypto, kem, hexBytes(cap.body.publicKey, 1216), header, challenge);
    const body = { ...header, delivery };
    return { body, signature: signSharedDocument(body, issuer) };
  } finally { challenge.fill(0); }
}

/** Load the already persisted seed. A lost seed must never be replaced while this capability is enrolled. */
export async function answerPrivateCalendarKeyChallenge(crypto: SharingCryptoGateway, kem: XWingKemGateway, seed: Uint8Array,
  authority: VerifiedPrivateCalendarAuthority, recipient: DeviceSecretIdentity, capability: XWingDeviceCapability, raw: PrivateCalendarKeyChallenge) {
  recipient = validateDeviceSecretIdentity(recipient);
  const challenge = authenticatePrivateCalendarKeyChallenge(raw, authority, recipient, capability);
  const { delivery, ...header } = challenge.body;
  const recovered = await openXWingDelivery(crypto, kem, seed, header, delivery, 32);
  try {
    if (bytesToHex(sha256(recovered)) !== header.commitment) throw new Error('本人端末の鍵の復号を確認できません。');
    const fields = { deviceId: header.deviceId, capabilityDigest: header.capabilityDigest, authorityDigest: header.authorityDigest,
      challengeDigest: sharedDocumentDigest(challenge), response: bytesToHex(recovered) };
    return { ...fields, signature: signSharedDocument({ suite: receiptSuite, ...authority.anchor, ...fields }, recipient) };
  } finally { recovered.fill(0); }
}
