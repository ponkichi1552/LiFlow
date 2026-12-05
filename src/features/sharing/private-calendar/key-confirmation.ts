import type { DevicePublicIdentity } from '../crypto.ts';
import { verifySharedDocument } from '../crypto.ts';
import { assertSharedIdentifier } from '../identifier.ts';
import type { PrivateCalendarTrustAnchor } from './authority.ts';
import { exactRecord, hexBytes } from './validation.ts';

export const receiptSuite = 'liflow-private-calendar-xwing-confirmation-v1';
export interface PrivateCalendarReadiness {
  deviceId: string;
  capabilityDigest: string;
  authorityDigest: string;
  challengeDigest: string;
  response: string;
  signature: string;
}

export function snapshotPrivateCalendarReadiness(value: PrivateCalendarReadiness): PrivateCalendarReadiness {
  exactRecord(value, ['deviceId', 'capabilityDigest', 'authorityDigest', 'challengeDigest', 'response', 'signature']);
  assertSharedIdentifier(value.deviceId);
  for (const field of ['capabilityDigest', 'authorityDigest', 'challengeDigest', 'response'] as const) hexBytes(value[field], 32);
  hexBytes(value.signature, 64);
  return { ...value };
}

export function authenticatePrivateCalendarReadiness(raw: PrivateCalendarReadiness, anchor: PrivateCalendarTrustAnchor, recipient: DevicePublicIdentity) {
  const receipt = snapshotPrivateCalendarReadiness(raw);
  if (receipt.deviceId !== recipient.deviceId) throw new Error('本人端末の鍵の確認先が異なります。');
  const { signature, ...fields } = receipt;
  verifySharedDocument({ suite: receiptSuite, ...anchor, ...fields }, signature, recipient);
  return receipt;
}
