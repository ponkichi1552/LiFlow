import { FieldValue } from 'firebase-admin/firestore';
import { assertSharedIdentifier } from '../../../src/features/sharing/identifier.ts';
import { sharedDocumentDigest } from '../../../src/features/sharing/crypto.ts';
import { canonicalJson } from '../../../src/features/sharing/operations.ts';
import { verifyPrivateCalendarRoot, verifyPrivateCalendarAuthorityUpdate } from '../../../src/features/sharing/private-calendar/authority.ts';
import { verifyPrivateCalendarKeyConfirmation } from '../../../src/features/sharing/private-calendar/key-challenge.ts';
import { parsePrivateCalendarCloudAuthority, parsePrivateCalendarCloudHead, privateCalendarCloudFields } from '../../../src/features/sharing/private-calendar/cloud-contract.ts';
import { MAX_PRIVATE_CALENDAR_AUTHORITIES, MAX_PRIVATE_CALENDAR_AUTHORITY_HISTORY_BYTES } from '../../../src/features/sharing/private-calendar/authority-history-limits.ts';
import { AccountDeviceApiError, assertSharingEntitlement } from './service.mjs';
import { verifyPendingReceiver } from './private-calendar-pairing.mjs';
import { verifiedDeliveryAuthority } from './delivery-authority.mjs';

const conflict = () => new AccountDeviceApiError(409, 'private-calendar/conflict');

async function checkNewReceivers(transaction, root, previous, next, now) {
  const fresh = next.signed.body.keyConfirmations?.filter(row => !previous.signed.body.keyConfirmations?.some(known => known.deviceId === row.deviceId)) ?? [];
  if (!fresh.length) return [];
  if (previous.signed.body.schemaVersion === 2) {
    const promotions = [];
    for (const proof of fresh) {
      const device = next.signed.body.devices.find(item => item.deviceId === proof.deviceId);
      promotions.push(await verifyPendingReceiver(transaction, root, previous, device, proof, next.signed.body.signerDeviceId, now));
    }
    return promotions;
  }
  const rows = await transaction.getAll(...fresh.flatMap(proof => {
    const key = `${previous.digest}_${proof.deviceId}`;
    return [root.collection('keyCapabilities').doc(proof.deviceId), root.collection('keyChallenges').doc(key), root.collection('keyConfirmations').doc(key)];
  }));
  for (const [index, proof] of fresh.entries()) {
    const device = next.signed.body.devices.find(item => item.deviceId === proof.deviceId);
    const [cap, challenge, confirmation] = rows.slice(index * 3, index * 3 + 3).map(snapshot => snapshot.data());
    if (cap?.deviceId !== device.deviceId || challenge?.authorityDigest !== previous.digest || confirmation?.authorityDigest !== previous.digest
      || challenge?.deviceId !== device.deviceId || confirmation?.deviceId !== device.deviceId || typeof cap.capabilityJson !== 'string' || cap.capabilityJson.length > 4000
      || typeof challenge.challengeJson !== 'string' || challenge.challengeJson.length > 6000 || typeof confirmation.confirmationJson !== 'string' || confirmation.confirmationJson.length > 3000) throw conflict();
    try {
      const receipt = verifyPrivateCalendarKeyConfirmation(JSON.parse(confirmation.confirmationJson), JSON.parse(challenge.challengeJson), previous, device, JSON.parse(cap.capabilityJson));
      if (sharedDocumentDigest(receipt) !== sharedDocumentDigest(proof)) throw conflict();
    } catch { throw conflict(); }
  }
  return [];
}

export function createPrivateCalendarAuthorityService({ firestore, now = Date.now, allowHybridActivation = false }) {
  const billing = firestore.doc('serviceConfiguration/billing');
  return async (actor, input) => {
    if (!['google.com', 'apple.com', 'anonymous'].includes(actor?.provider)) throw new AccountDeviceApiError(403, 'identity_required');
    let signed;
    try {
      assertSharedIdentifier(actor.uid);
      if (!input || Object.keys(input).join() !== 'authorityJson') throw new Error('Invalid authority request');
      signed = parsePrivateCalendarCloudAuthority(input.authorityJson);
      if (signed.body.ownerUserId !== actor.uid || signed.body.revision > MAX_PRIVATE_CALENDAR_AUTHORITIES) throw new Error('Invalid owner or revision');
    } catch {
      throw new AccountDeviceApiError(400, 'invalid_request');
    }
    const uid = actor.uid;
    const root = firestore.doc(`privateCalendars/${uid}`);
    const revision = signed.body.revision;
    const archive = root.collection('authorities').doc(String(revision));
    const entitlement = firestore.doc(`billingEntitlements/${uid}`);
    const retirement = firestore.doc(`accountRetirements/${uid}`);
    const [saved, policy, grant, retiring] = await firestore.getAll(root, billing, entitlement, retirement);
    if (retiring.exists) throw new AccountDeviceApiError(403, 'identity_required');
    assertSharingEntitlement(policy.data(), grant.data(), uid, now());
    const readHead = raw => {
      const { createdAt, updatedAt, ...fields } = raw;
      return parsePrivateCalendarCloudHead(fields, uid);
    };
    let previous;
    let next;
    let alreadyAccepted = false;
    const json = canonicalJson(signed);
    try {
      if (saved.exists) {
        previous = await verifiedDeliveryAuthority(firestore, root, saved.data(), 'private');
        if (revision <= previous.metadata.authorityRevision) {
          alreadyAccepted = true;
        } else {
          if (previous.historyBytes + json.length > MAX_PRIVATE_CALENDAR_AUTHORITY_HISTORY_BYTES) throw conflict();
          next = verifyPrivateCalendarAuthorityUpdate(previous.authority, signed);
        }
      } else {
        if (revision !== 1) throw conflict();
        next = verifyPrivateCalendarRoot(signed, {
          ownerUserId: uid,
          accountGeneration: signed.body.accountGeneration,
          rootDigest: sharedDocumentDigest(signed),
        });
      }
    } catch {
      throw conflict();
    }
    return firestore.runTransaction(async transaction => {
      const [current, accepted, currentPolicy, currentGrant, currentRetirement] = await transaction.getAll(root, archive, billing, entitlement, retirement);
      if (currentRetirement.exists) throw new AccountDeviceApiError(403, 'identity_required');
      assertSharingEntitlement(currentPolicy.data(), currentGrant.data(), uid, now());
      const head = current.exists ? readHead(current.data()) : null;
      if (accepted.exists) {
        const row = accepted.data();
        const acceptedTip = head?.authorityDigest === next?.digest && head?.authorityRevision === revision;
        if ((!alreadyAccepted && !acceptedTip) || !head || row?.revision !== revision || row.authorityJson !== json
          || row.authorityDigest !== sharedDocumentDigest(signed)) throw conflict();
        return { created: false, head };
      }
      if (previous && (!head || head.rootDigest !== previous.metadata.rootDigest
        || head.authorityRevision !== previous.metadata.authorityRevision || head.authorityDigest !== previous.digest)) throw conflict();
      if (alreadyAccepted || !next || Boolean(head) !== Boolean(previous)) throw conflict();
      let promotions = [];
      if (next.signed.body.schemaVersion === 2 && previous) {
        if (previous.authority.signed.body.schemaVersion === 1) {
          if (allowHybridActivation !== true) throw conflict();
          const policy = (await transaction.get(root.collection('keyEnrollmentControl').doc('policy'))).data();
          if (policy?.enabled !== true || policy.activate !== true) throw conflict();
        }
        promotions = await checkNewReceivers(transaction, root, previous.authority, next, now());
      }
      const oldKeys = previous ? await transaction.getAll(...previous.authority.signed.body.devices.map(device =>
        root.collection('keyEnvelopes').doc(`${previous.digest}_${device.deviceId}`))) : [];
      for (const promote of promotions) promote();
      const fields = privateCalendarCloudFields(next, head?.cacheHead);
      const timestamp = FieldValue.serverTimestamp();
      if (head) transaction.update(root, { ...fields, updatedAt: timestamp });
      else transaction.create(root, { ...fields, createdAt: timestamp, updatedAt: timestamp });
      transaction.create(archive, { schemaVersion: 1, revision, authorityDigest: next.digest, authorityJson: json, createdAt: timestamp });
      for (const key of oldKeys) if (key.exists) transaction.delete(key.ref);
      return { created: !head, head: fields };
    });
  };
}
