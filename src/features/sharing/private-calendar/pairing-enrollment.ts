import type { VerifiedPrivateCalendarAuthority } from './authority.ts';
import { sharedDocumentDigest } from '../crypto.ts';
import { PRIVATE_PAIRING_LIFETIME_MS, privateCalendarPairingApproval, type PrivateCalendarPairingRequest } from './pairing.ts';
import { authenticatePrivateCalendarKeyChallenge, type PrivateCalendarKeyChallenge } from './key-challenge.ts';
import type { PrivateCalendarReadiness } from './key-confirmation.ts';

export interface PrivateCalendarPairingOffer {
  request: PrivateCalendarPairingRequest;
  challenge: PrivateCalendarKeyChallenge;
  receipt: PrivateCalendarReadiness | null;
}
export type PrivateCalendarPairingExchange = { request: PrivateCalendarPairingRequest } & (
  { challenge: PrivateCalendarKeyChallenge } | { receipt: PrivateCalendarReadiness }
);

export function privateCalendarPairingCapability(request: PrivateCalendarPairingRequest, current: VerifiedPrivateCalendarAuthority, now: number) {
  privateCalendarPairingApproval(request, current);
  const enrollment = request.body.enrollment;
  if (current.signed.body.schemaVersion !== 2 || current.signed.body.devices.some(row => row.deviceId === request.body.device.deviceId)
    || !enrollment || enrollment.expiresAt <= now || enrollment.expiresAt > now + PRIVATE_PAIRING_LIFETIME_MS + 60_000) {
    throw new Error('新しい接続コードか確認依頼を受け取ってください。');
  }
  return enrollment.capability;
}

export function verifyPrivateCalendarPairingOffer(request: PrivateCalendarPairingRequest, challenge: PrivateCalendarKeyChallenge,
  current: VerifiedPrivateCalendarAuthority, now: number) {
  const cap = privateCalendarPairingCapability(request, current, now);
  const checked = authenticatePrivateCalendarKeyChallenge(challenge, current, request.body.device, cap);
  if (checked.body.pairingDigest !== sharedDocumentDigest(request)) throw new Error('本人端末の鍵確認と接続依頼が一致しません。');
  return checked;
}
