import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { canonicalJson } from '../../../src/features/sharing/operations.ts';
import { assertSharedIdentifier } from '../../../src/features/sharing/identifier.ts';
import { sharedDocumentDigest } from '../../../src/features/sharing/crypto.ts';
import { verifyConnectionGrant } from '../../../src/features/sharing/private-calendar/connection-code.ts';
import { verifyPrivateCalendarPairingRequest } from '../../../src/features/sharing/private-calendar/pairing.ts';
import { verifyPrivateCalendarPairingOffer } from '../../../src/features/sharing/private-calendar/pairing-enrollment.ts';
import { verifyPrivateCalendarKeyConfirmation } from '../../../src/features/sharing/private-calendar/key-challenge.ts';
import { verifiedDeliveryAuthority } from './delivery-authority.mjs';
import { AccountDeviceApiError, assertSharingEntitlement } from './service.mjs';

const conflict = () => new AccountDeviceApiError(409, 'private-calendar/conflict');
export function pairingDocument(root, current, deviceId) {
  return root.collection('pairingEnrollments').doc(current.digest + '_' + deviceId);
}

export async function checkPairingOffer(transaction, root, current, request, challenge, now) {
  const checked = verifyPrivateCalendarPairingOffer(request, challenge, current, now);
  const enrollment = request.body.enrollment;
  if (enrollment.connectionId === null) return;
  const row = (await transaction.get(root.collection('connectionCodes').doc(enrollment.connectionId))).data();
  if (!row || row.state !== 'claimed' || row.requestJson !== canonicalJson(request) || row.authorityDigest !== current.digest
    || row.issuerDeviceId !== checked.body.issuerDeviceId || row.expiresAt?.toMillis() !== enrollment.expiresAt
    || !row.claimedAt || row.claimedAt.toMillis() >= enrollment.expiresAt || !/^[0-9a-f]{64}$/u.test(row.proof)) throw conflict();
  const grant = verifyConnectionGrant(JSON.parse(row.grantJson), current, current.anchor.ownerUserId, now);
  if (grant.body.codeId !== enrollment.connectionId || grant.body.issuerDeviceId !== checked.body.issuerDeviceId
    || grant.body.expiresAt !== enrollment.expiresAt) throw conflict();
}

/** Firebase identifies an account. Only the signed offer from an approved device can open a pending exchange. */
export function createPrivateCalendarPairingService({ firestore, now = Date.now }) {
  return async (actor, input) => {
    if (!['google.com', 'apple.com', 'anonymous'].includes(actor?.provider)) throw new AccountDeviceApiError(403, 'identity_required');
    let request;
    try {
      assertSharedIdentifier(actor.uid);
      const keys = Object.keys(input).sort().join(',');
      if (!['challenge,request', 'receipt,request'].includes(keys) || JSON.stringify(input).length > 16_000) throw conflict();
      request = verifyPrivateCalendarPairingRequest(input.request);
      if (!request.body.enrollment || request.body.ownerUserId !== actor.uid) throw conflict();
    } catch { throw new AccountDeviceApiError(400, 'invalid_request'); }
    const uid = actor.uid;
    const root = firestore.doc('privateCalendars/' + uid);
    const policy = firestore.doc('serviceConfiguration/billing');
    const entitlement = firestore.doc('billingEntitlements/' + uid);
    const retirement = firestore.doc('accountRetirements/' + uid);
    const control = root.collection('keyEnrollmentControl').doc('policy');
    const requireAccess = (head, billing, grant, retiring, flag) => {
      if (retiring.exists) throw new AccountDeviceApiError(403, 'identity_required');
      assertSharingEntitlement(billing.data(), grant.data(), uid, now());
      if (head.data()?.authorityDigest !== request.body.authorityDigest || flag.data()?.enabled !== true) throw conflict();
    };
    const rows = await firestore.getAll(root, policy, entitlement, retirement, control);
    requireAccess(...rows);
    const { authority } = await verifiedDeliveryAuthority(firestore, root, rows[0].data(), 'private');
    const stage = pairingDocument(root, authority, request.body.device.deviceId);
    const json = canonicalJson(request);
    return firestore.runTransaction(async transaction => {
      const [head, billing, grant, retiring, flag, existing] = await transaction.getAll(root, policy, entitlement, retirement, control, stage);
      requireAccess(head, billing, grant, retiring, flag);
      const saved = existing.data();
      try {
        if ('challenge' in input) {
          await checkPairingOffer(transaction, root, authority, request, input.challenge, now());
          if (saved?.requestJson === json) return { accepted: true };
          if (saved && saved.expiresAt.toMillis() > now()) throw conflict();
          transaction.set(stage, { schemaVersion: 1, requestJson: json, challengeJson: canonicalJson(input.challenge), receiptJson: null,
            expiresAt: Timestamp.fromMillis(request.body.enrollment.expiresAt), createdAt: FieldValue.serverTimestamp() });
        } else {
          if (saved?.requestJson !== json) throw conflict();
          const challenge = JSON.parse(saved.challengeJson);
          await checkPairingOffer(transaction, root, authority, request, challenge, now());
          const receipt = verifyPrivateCalendarKeyConfirmation(input.receipt, challenge, authority, request.body.device, request.body.enrollment.capability);
          if (saved.receiptJson && saved.receiptJson !== canonicalJson(receipt)) throw conflict();
          if (!saved.receiptJson) transaction.update(stage, { receiptJson: canonicalJson(receipt) });
        }
      } catch { throw conflict(); }
      return { accepted: true };
    });
  };
}

/** Called in the same transaction that installs the new head. Promote only the exact verified public key. */
export async function verifyPendingReceiver(transaction, root, previous, device, proof, signerDeviceId, now) {
  const stage = pairingDocument(root, previous, device.deviceId);
  const cap = root.collection('keyCapabilities').doc(device.deviceId);
  const [offer, registered, policy] = await transaction.getAll(stage, cap, root.collection('keyEnrollmentControl').doc('policy'));
  try {
    const row = offer.data();
    if (policy.data()?.enabled !== true || !row?.receiptJson) throw conflict();
    const request = verifyPrivateCalendarPairingRequest(JSON.parse(row.requestJson));
    const challenge = JSON.parse(row.challengeJson);
    if (canonicalJson(request.body.device) !== canonicalJson(device) || signerDeviceId !== challenge.body.issuerDeviceId) throw conflict();
    await checkPairingOffer(transaction, root, previous, request, challenge, now);
    const capability = request.body.enrollment.capability;
    const receipt = verifyPrivateCalendarKeyConfirmation(JSON.parse(row.receiptJson), challenge, previous, device, capability);
    const capabilityJson = canonicalJson(capability);
    if (sharedDocumentDigest(receipt) !== sharedDocumentDigest(proof) || registered.exists && registered.data().capabilityJson !== capabilityJson) throw conflict();
    return () => {
      if (!registered.exists) transaction.create(cap, { schemaVersion: 1, deviceId: device.deviceId, capabilityJson, createdAt: FieldValue.serverTimestamp() });
      transaction.delete(stage);
    };
  } catch { throw conflict(); }
}
