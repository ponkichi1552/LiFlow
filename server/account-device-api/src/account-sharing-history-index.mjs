import { createHash } from 'node:crypto';
import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import { assertSharedIdentifier } from '../../../src/features/sharing/identifier.ts';
import { parseSharedCloudGroup } from '../../../src/features/sharing/cloud-contract.ts';
import { sharedRosterDigest, validateSharedRoster, verifySharedRosterTransition } from '../../../src/features/sharing/roster.ts';

const REVISIONS_PER_PAGE = 8;
const documentId = FieldPath.documentId();
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const memberKey = uid => digest(['account-sharing-history', uid]);

function readRoster(snapshot, groupId, revision) {
  const encoded = snapshot.get('rosterJson');
  if (typeof encoded !== 'string' || encoded.length > 60_000) throw new Error('Incomplete account sharing roster history');
  const roster = JSON.parse(encoded);
  if (roster.body?.groupId !== groupId || roster.body.revision !== revision) throw new Error('Unexpected account sharing roster identity');
  return roster;
}

function rosterUsers(roster) {
  return new Set([roster.body.ownerUserId, ...roster.body.members.map(member => member.userId)]);
}

async function indexGroupPage(firestore, tx, ref) {
  assertSharedIdentifier(ref.id);
  const indexRef = firestore.doc(`accountSharingHistoryGroups/${ref.id}`);
  const history = ref.collection('rosters');
  const [root, progress, first] = await tx.getAll(ref, indexRef, history.doc('1'));
  if (!root.exists) return true;

  const { roster: current } = parseSharedCloudGroup(root.data(), ref.id);
  const anchor = validateSharedRoster(readRoster(first, ref.id, 1));
  if (!(root.createTime instanceof Timestamp) || anchor.body.closed || anchor.body.members.length !== 1) {
    throw new Error('Invalid account sharing roster anchor');
  }
  const generation = digest([root.createTime.seconds, root.createTime.nanoseconds, sharedRosterDigest(anchor)]);
  const saved = progress.data();
  const sameGeneration = saved?.generation === generation;
  const indexedRevision = sameGeneration ? saved.revision : 0;
  if (!Number.isSafeInteger(indexedRevision) || indexedRevision < 0 || indexedRevision > current.body.revision) {
    throw new Error('Invalid account sharing history checkpoint');
  }
  const currentDigest = sharedRosterDigest(current);
  if (indexedRevision === current.body.revision) {
    const tip = indexedRevision === 1 ? anchor : readRoster(await tx.get(history.doc(String(indexedRevision))), ref.id, indexedRevision);
    if (saved.digest !== currentDigest || currentDigest !== sharedRosterDigest(tip)) {
      throw new Error('Account sharing roster diverged from checkpoint');
    }
    return true;
  }

  // Re-read the exact signed checkpoint before using it to verify the next page.
  const start = Math.max(2, indexedRevision);
  const end = Math.min(current.body.revision, indexedRevision + REVISIONS_PER_PAGE);
  const refs = Array.from({ length: Math.max(0, end - start + 1) }, (_, index) => history.doc(String(start + index)));
  const rows = refs.length ? await tx.getAll(...refs) : [];
  let prior = indexedRevision <= 1 ? anchor : validateSharedRoster(readRoster(rows.shift(), ref.id, indexedRevision));
  if (indexedRevision && sharedRosterDigest(prior) !== saved.digest) throw new Error('Account sharing checkpoint no longer matches history');
  let previousUsers = rosterUsers(prior);
  const additions = indexedRevision === 0 ? new Set(previousUsers) : new Set();
  let hasOtherParticipants = sameGeneration && saved.hasOtherParticipants === true;
  let sameClosingAuthority = false;
  for (const row of rows) {
    const next = verifySharedRosterTransition(prior, readRoster(row, ref.id, prior.body.revision + 1));
    const users = rosterUsers(next);
    for (const uid of users) if (!previousUsers.has(uid)) additions.add(uid);
    hasOtherParticipants = hasOtherParticipants || [...users].some(uid => uid !== anchor.body.ownerUserId);
    sameClosingAuthority = next.body.closed && prior.body.ownerUserId === next.body.ownerUserId
      && prior.body.ownerDeviceId === next.body.ownerDeviceId && prior.body.schedulerVersion === next.body.schedulerVersion;
    previousUsers = users;
    prior = next;
  }
  const tipDigest = sharedRosterDigest(prior);
  const complete = end === current.body.revision;
  if (complete && tipDigest !== currentDigest) throw new Error('Account sharing roster tip differs from signed history');
  for (const uid of additions) {
    const account = memberKey(uid);
    tx.set(indexRef.collection('historicalMembers').doc(account), { account, generation });
  }
  tx.set(indexRef, { schemaVersion: 1, generation, revision: end, digest: tipDigest, sameClosingAuthority, hasOtherParticipants });
  return complete;
}

/** Each call commits a single group page and its cursor together. No retirement decisions consume this index. */
export function stepAccountSharingHistoryIndex(firestore) {
  const marker = firestore.doc('accountSharingHistoryControl/v1');
  return firestore.runTransaction(async tx => {
    const snapshot = await tx.get(marker);
    const state = snapshot.data();
    if (!state) {
      tx.create(marker, { schemaVersion: 1, phase: 'legacy', lastGroup: null, checkedThrough: snapshot.readTime });
      return 'legacy';
    }
    if (state.schemaVersion !== 1 || !(state.checkedThrough instanceof Timestamp)) throw new Error('Invalid account sharing history index state');
    if (state.phase === 'legacy') {
      // Walk roots by ID, including records predating server-timestamp fields.
      const groups = firestore.collection('sharingGroups').orderBy(documentId).limit(1).select();
      const page = await tx.get(state.lastGroup === null ? groups : groups.startAfter(state.lastGroup));
      const root = page.docs[0];
      if (!root) tx.set(marker, { schemaVersion: 1, phase: 'changes', checkedThrough: state.checkedThrough });
      else if (await indexGroupPage(firestore, tx, root.ref)) tx.update(marker, { lastGroup: root.id });
      return 'legacy';
    }
    if (state.phase !== 'changes') throw new Error('Invalid account sharing history index phase');
    // Roster creates on the supported client and server paths carry the commit timestamp.
    // A path tie-breaker prevents loss when several writes share a timestamp.
    const changes = firestore.collectionGroup('rosters').where('createdAt', '>', state.checkedThrough)
      .orderBy('createdAt').orderBy(documentId).limit(1).select('createdAt');
    const page = await tx.get(state.lastChange ? changes.startAfter(state.lastChange.createdAt, firestore.doc(state.lastChange.path)) : changes);
    const change = page.docs[0];
    if (!change) {
      if (state.lastChange) tx.set(marker, { schemaVersion: 1, phase: 'changes', checkedThrough: page.readTime });
      return 'caught_up';
    }
    const parent = change.ref.parent.parent;
    const createdAt = change.get('createdAt');
    if (parent?.parent.id !== 'sharingGroups' || parent.path !== `sharingGroups/${parent.id}` || !(createdAt instanceof Timestamp)) {
      throw new Error('Unexpected account sharing history change');
    }
    if (await indexGroupPage(firestore, tx, parent)) tx.update(marker, { lastChange: { createdAt, path: change.ref.path } });
    return 'changes';
  });
}
