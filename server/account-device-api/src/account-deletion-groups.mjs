import { assertSharedIdentifier } from '../../../src/features/sharing/identifier.ts';
import { parseSharedCloudGroup } from '../../../src/features/sharing/cloud-contract.ts';
import { sharedRosterDigest, validateSharedRoster, verifySharedRosterTransition } from '../../../src/features/sharing/roster.ts';
import { isVerifiedRecoveryLock } from '../../../src/features/sharing/v2/recovery-lock.ts';
import { ACCOUNT_DEVICE_RESTORE_SLOTS, ACCOUNT_DEVICE_RESTORE_TTL_MS } from '../../../src/features/sharing/account-device-restore.ts';

const GROUP_LIMIT = 48;
const ROSTER_LIMIT = 256;
const GROUP_PURGE_LIMIT = 8;
const REVIEW = { reason: 'group_review_required', groupAction: 'manual' };

/** A removed membership pointer says nothing about the signed history or its copies. */
export async function inspectAccountSharing(firestore, tx, uid, at) {
  const membership = firestore.doc(`sharingUsers/${uid}/memberships/current`);
  const pointer = await tx.get(membership);
  try {
    if (pointer.exists) {
      const { groupId, invitationId } = pointer.data();
      assertSharedIdentifier(groupId);
      const snapshot = await tx.get(firestore.doc(`sharingGroups/${groupId}`));
      const { group } = parseSharedCloudGroup(snapshot.data(), groupId);
      if (!group.closed && group.memberIds.includes(uid) && !group.revokedUserIds.includes(uid) && invitationId === null) {
        const lock = await tx.get(snapshot.ref.collection('recoveryLocks').doc('current'));
        if (isVerifiedRecoveryLock(lock.data(), group.keyVersion)) return { reason: 'restore_active' };
        return { reason: 'group_review_required', groupId, groupAction: group.ownerUserId === uid ? 'owner' : 'member' };
      }
      if (!group.closed && invitationId !== null) return REVIEW;
    }

    // A current owner or member already has a definitive next action. Only
    // retirement eligibility needs a scan of signed history and invitations.
    const [groups, invitations] = await Promise.all([
      tx.get(firestore.collection('sharingGroups').limit(GROUP_LIMIT + 1)),
      tx.get(firestore.collection('sharingInvites').limit(GROUP_LIMIT + 1).select('groupId', 'ownerUserId', 'status', 'usedBy', 'expiresAt')),
    ]);
    const count = groups.docs.reduce((sum, row) => sum + (Number.isSafeInteger(row.get('rosterRevision')) && row.get('rosterRevision') > 0
      ? row.get('rosterRevision') : ROSTER_LIMIT + 1), 0);
    if (groups.size > GROUP_LIMIT || count > ROSTER_LIMIT || invitations.size > GROUP_LIMIT) return REVIEW;

    const closingGroups = [];
    const closedMemberships = [];
    const detachedRestores = [];
    let retainsSharedHistory = false;
    let awaitingGroup = false;
    const origins = [];
    for (const row of groups.docs) {
      const revision = row.get('rosterRevision');
      const historyRefs = Array.from({ length: revision }, (_, index) => row.ref.collection('rosters').doc(String(index + 1)));
      const [origin, ...history] = await tx.getAll(row.ref.collection('workspaceCopy').doc('origin'), ...historyRefs);
      if (origin.exists) {
        const originData = origin.data();
        assertSharedIdentifier(originData.groupId);
        if (!Array.isArray(originData.userIds)) return REVIEW;
        origins.push({ source: originData.groupId, accounts: originData.userIds });
      }
      const rosters = history.map((snapshot, index) => {
        const encoded = snapshot.get('rosterJson');
        if (typeof encoded !== 'string' || encoded.length > 60_000) throw new Error('Incomplete roster');
        const roster = JSON.parse(encoded);
        if (roster.body?.revision !== index + 1 || roster.body.groupId !== row.id || !Array.isArray(roster.body.members)) {
          throw new Error('Unexpected roster identity');
        }
        return roster;
      });
      const tip = rosters.at(-1);
      if (sharedRosterDigest(tip) !== sharedRosterDigest(JSON.parse(row.get('rosterJson')))) return REVIEW;
      const rosterOwners = new Set(rosters.flatMap(roster => [roster.body.ownerUserId, ...roster.body.members.map(member => member.userId)]));
      if (!rosterOwners.has(uid)) continue;
      const { group, roster } = parseSharedCloudGroup(row.data(), row.id);
      const [lock, restores] = await Promise.all([
        tx.get(row.ref.collection('recoveryLocks').doc('current')),
        tx.get(row.ref.collection('accountDeviceRestores').doc(uid).collection('accountDeviceRequests').limit(ACCOUNT_DEVICE_RESTORE_SLOTS + 1)),
      ]);
      if (isVerifiedRecoveryLock(lock.data(), group.keyVersion) || restores.docs.some(item => {
        const value = item.data();
        const createdAt = value.createdAt?.toMillis?.();
        return value.userId !== uid || !Number.isSafeInteger(createdAt) || !['requested', 'accepted', 'acknowledged'].includes(value.status)
          || value.status !== 'acknowledged' && createdAt + ACCOUNT_DEVICE_RESTORE_TTL_MS > at;
      })) return { reason: 'restore_active' };
      if (restores.size > ACCOUNT_DEVICE_RESTORE_SLOTS) return REVIEW;
      const verified = rosters.slice(1).reduce((prior, next) => verifySharedRosterTransition(prior, next), validateSharedRoster(rosters[0]));
      if (verified.body.revision < 2 || sharedRosterDigest(verified) !== sharedRosterDigest(roster)) return REVIEW;
      if (group.rotationRequired && group.revokedUserIds.includes(uid) && group.ownerUserId !== uid) {
        awaitingGroup = true;
        retainsSharedHistory = true;
        continue;
      }
      if (group.rotationRequired || group.memberIds.includes(uid)) return REVIEW;
      if (verified.body.closed) {
        const prior = rosters.at(-2).body;
        if (prior.ownerUserId !== verified.body.ownerUserId || prior.ownerDeviceId !== verified.body.ownerDeviceId
          || prior.schedulerVersion !== verified.body.schedulerVersion) return REVIEW;
      }
      if (verified.body.closed && verified.body.ownerUserId === uid) closingGroups.push({ ref: row.ref, rosterOwners });
      else {
        retainsSharedHistory = true;
        detachedRestores.push(row.ref.collection('accountDeviceRestores').doc(uid).path);
      }
    }

    if (closingGroups.length > GROUP_PURGE_LIMIT) return REVIEW;
    const groupTrees = [];
    const sources = new Set();
    let directoryReads = 0;
    for (const target of closingGroups) {
      if (origins.some(origin => origin.source === target.ref.id)) {
        retainsSharedHistory = true;
        detachedRestores.push(target.ref.collection('accountDeviceRestores').doc(uid).path);
        continue;
      }
      sources.add(target.ref.id);
      groupTrees.push(target.ref.path);
      for (const memberId of target.rosterOwners) {
        assertSharedIdentifier(memberId);
        if (memberId === uid) continue;
        if (++directoryReads > ROSTER_LIMIT) return REVIEW;
        const other = await tx.get(firestore.doc(`sharingUsers/${memberId}/memberships/current`));
        if (other.get('groupId') === target.ref.id) closedMemberships.push(other.ref.path);
      }
    }
    if (origins.some(origin => origin.accounts.includes(uid))) retainsSharedHistory = true;
    const ownedInviteTrees = [];
    const joinRequests = [];
    const usedInvites = [];
    for (const row of invitations.docs) {
      const invite = row.data();
      const request = await tx.get(row.ref.collection('requests').doc(uid));
      if (sources.has(invite.groupId)) {
        ownedInviteTrees.push(row.ref.path);
      } else {
        if (invite.ownerUserId === uid) {
          if (invite.status === 'open' && !(invite.expiresAt?.toMillis?.() <= at)) return REVIEW;
          retainsSharedHistory = true;
        }
        if (request.exists) {
          if (invite.status === 'open' && !(invite.expiresAt?.toMillis?.() <= at)) return REVIEW;
          if (request.get('userId') !== uid) return REVIEW;
          joinRequests.push(request.ref.path);
        }
        if (invite.usedBy === uid) usedInvites.push(row.ref.path);
      }
    }
    if (detachedRestores.length + groupTrees.length + ownedInviteTrees.length > GROUP_LIMIT) return REVIEW;
    return { groupTrees, ownedInviteTrees, joinRequests, usedInvites, closedMemberships, detachedRestores, retainsSharedHistory, awaitingGroup,
      hasOtherParticipants: closingGroups.some(group => group.rosterOwners.size > 1) };
  } catch (error) {
    if (typeof error?.code === 'number') throw error;
    return REVIEW;
  }
}
