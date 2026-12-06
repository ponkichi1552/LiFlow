import { readFamilyKeyFloor } from './family-key-floor.mjs';
import { FieldValue } from 'firebase-admin/firestore';
import { parseSharedCloudGroup, rosterCloudFields } from '../../../src/features/sharing/cloud-contract.ts';
import { canonicalJson } from '../../../src/features/sharing/operations.ts';
import { sharedRosterDigest, verifySharedRosterTransition } from '../../../src/features/sharing/roster.ts';
import { verifiedDeliveryAuthority } from './delivery-authority.mjs';
import { AccountDeviceApiError } from './service.mjs';
import { accountDeletionHandoverPosition, commitAccountDeletionHandover } from './account-deletion-handover.mjs';

const refuse = (status, code) => { throw new AccountDeviceApiError(status, code); };
const fields = { leave: 'action,groupId', close: 'action,groupId,roster',
  'prepare-transfer': 'action,groupId', transfer: 'action,groupId,keys,previousSnapshotId,roster,snapshot' };

/** Scoped to the current membership and a recent deletion-session identity. Ordinary Rules still enforce billing. */
export function createAccountDeletionGroupAction({ firestore, retirements, identity, inspect, now, manualEnabled }) {
  return async function resolveAccountDeletionGroup(actor, input) {
    if (!manualEnabled) refuse(503, 'retry_later');
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || typeof input.groupId !== 'string' || !/^[A-Za-z0-9_.:@-]{1,200}$/u.test(input.groupId)
      || typeof input.action !== 'string' || !Object.hasOwn(fields, input.action) || Object.keys(input).sort().join(',') !== fields[input.action]) {
      refuse(400, 'invalid_request');
    }
    const auth = await identity(actor, true);
    const { uid } = actor;
    const root = firestore.doc(`sharingGroups/${input.groupId}`);
    const membership = firestore.doc(`sharingUsers/${uid}/memberships/current`);
    return firestore.runTransaction(async tx => {
      if ((await tx.get(retirements.doc(uid))).exists) refuse(409, 'group_changed');
      const at = now();
      const decision = await inspect(tx, uid, 'manual', at, auth.anonymous);
      const required = input.action === 'leave' ? 'member' : 'owner';
      if (decision.groupAction !== required || decision.groupId !== input.groupId) {
        refuse(409, decision.groupAction ? 'group_changed' : decision.reason ?? 'group_changed');
      }
      const [row, pointer] = await Promise.all([tx.get(root), tx.get(membership)]);
      if (pointer.get('groupId') !== root.id || pointer.get('invitationId') !== null) refuse(409, 'group_changed');
      const { group, roster } = parseSharedCloudGroup(row.data(), root.id);
      if (group.closed || !group.memberIds.includes(uid) || group.revokedUserIds.includes(uid)
        || (group.ownerUserId === uid) !== (required === 'owner')) refuse(409, 'group_changed');
      if (input.action === 'prepare-transfer') {
        const floor = await readFamilyKeyFloor(tx, root);
        return { ...accountDeletionHandoverPosition(group), ...(floor && { familyFloor: floor }) };
      }
      if (input.action === 'leave') {
        tx.update(root, { revokedUserIds: [...group.revokedUserIds, uid], rotationRequired: true, updatedAt: FieldValue.serverTimestamp() });
        tx.delete(membership);
      } else {
        let next;
        try {
          const trusted = await verifiedDeliveryAuthority(firestore, root, row.data(), 'shared');
          if (trusted.digest !== sharedRosterDigest(roster)) throw new Error('The authority has moved');
          next = verifySharedRosterTransition(roster, input.roster);
        } catch { refuse(409, 'group_changed'); }
        if (input.action === 'transfer') {
          await commitAccountDeletionHandover({ firestore, tx, root, membership, retirements, group, previous: roster, next, input, uid, at });
        } else {
          if (!next.body.closed || next.body.ownerUserId !== uid || next.body.ownerDeviceId !== group.ownerDeviceId
            || next.body.schemaVersion !== group.schemaVersion || next.body.schedulerVersion !== roster.body.schedulerVersion) refuse(409, 'group_changed');
          tx.create(root.collection('rosters').doc(String(next.body.revision)), { rosterJson: canonicalJson(next), createdAt: FieldValue.serverTimestamp() });
          // Keep the closed pointer until retirement has discovered every signed participant and dependent copy.
          tx.update(root, { ...rosterCloudFields(next), updatedAt: FieldValue.serverTimestamp() });
        }
      }
      return { status: 'resolved' };
    }, input.action === 'prepare-transfer' ? { readOnly: true } : undefined);
  };
}
