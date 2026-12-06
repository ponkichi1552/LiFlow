import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { familyXWingKem as kem } from './helpers/family-xwing-kem.mjs';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createAccountDeletionService, sixMonthsAfter } from '../server/account-device-api/src/account-deletion.mjs';
import { createAppleAccountNotificationVerifier } from '../server/account-device-api/src/account-deletion-apple.mjs';
import { createAccountDeviceHttpServer } from '../server/account-device-api/src/http.mjs';
import { inspectAccountSharing } from '../server/account-device-api/src/account-deletion-groups.mjs';
import { createAccountDeletionTree } from '../server/account-device-api/src/account-deletion-tree.mjs';
import { stepAccountSharingHistoryIndex } from '../server/account-device-api/src/account-sharing-history-index.mjs';
import { sharingTestCrypto as crypto } from './helpers/sharing-crypto.mjs';
import { createDeviceIdentity, sharedDocumentDigest, signSharedOperation, unwrapGroupKey, wrapGroupKey } from '../src/features/sharing/crypto.ts';
import { rosterCloudFields } from '../src/features/sharing/cloud-contract.ts';
import { canonicalJson } from '../src/features/sharing/operations.ts';
import { createSharedRoster, approveSharedDevice, removeSharedMembers, removeSharedMember,
  rotateSharedEncryptionKey, sharedRosterDigest, transferSharedOwnership, sharedAuthorIdentity } from '../src/features/sharing/roster.ts';
import { createEncryptedSharedSnapshot, openEncryptedSharedSnapshot } from '../src/features/sharing/snapshots.ts';
import { FAMILY_KEY_GENERATION_SUITE, prepareFamilyKeyGeneration, confirmFamilyKeyGeneration, commitFamilyKeyGeneration } from '../src/features/sharing/family-key-generation.ts';
import { createXWingDeviceCapability } from '../src/features/sharing/xwing-key-delivery.ts';
import { verifyFamilyKeyFloor, sealActiveFamilyKeys, openActiveFamilyKey } from '../src/features/sharing/active-family-keys.ts';
import { buildSharedReplica } from '../src/features/sharing/replica.ts';

const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const dbHost = process.env.FIRESTORE_EMULATOR_HOST;
if (![authHost, dbHost].every(host => /^127\.0\.0\.1:\d+$/u.test(host ?? ''))) throw new Error('Local Auth and Firestore emulators required');
const require = createRequire(new URL('../server/account-device-api/package.json', import.meta.url));
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { FieldValue, getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');

async function makeFixture(context, deletionOptions = {}) {
  const projectId = `demo-retirement-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId }, projectId);
  const authApp = initializeApp({ projectId: 'demo-liflow-sharing' }, `${projectId}-auth`);
  const firestore = getFirestore(app), auth = getAuth(authApp);
  const created = new Set();
  const root = `projects/${projectId}/databases/(default)/documents/`;
  const tree = createAccountDeletionTree(projectId, {
    async listCollectionIds({ parent, pageSize }) {
      const rows = await firestore.doc(parent.slice(root.length)).listCollections();
      return [rows.map(row => row.id).slice(0, pageSize)];
    },
    async listDocuments({ parent, collectionId, pageSize }) {
      const rows = await firestore.doc(parent.slice(root.length)).collection(collectionId).listDocuments();
      return [rows.map(row => ({ name: root + row.path })).slice(0, pageSize)];
    },
  });
  let at = Date.now();
  const service = createAccountDeletionService({ firestore, auth, tree, manualEnabled: true, now: () => at, ...deletionOptions });
  async function signIn(method, input) {
    const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:${method}?key=fixture`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, returnSecureToken: true }),
    });
    assert.ok(response.ok);
    const claims = await auth.verifyIdToken((await response.json()).idToken, true);
    created.add(claims.uid);
    at = Date.now();
    return { uid: claims.uid, provider: claims.firebase.sign_in_provider, authTime: claims.auth_time * 1000, issuedAt: claims.iat * 1000 };
  }
  const anonymous = () => signIn('signUp', {});
  function googleSignIn(sub) {
    const token = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url') + '.'
      + Buffer.from(JSON.stringify({ sub, email: `${sub}@synthetic.example`, email_verified: true, aud: 'synthetic-client', iss: 'https://accounts.google.com' })).toString('base64url') + '.';
    return signIn('signInWithIdp', { requestUri: 'http://localhost',
      postBody: new URLSearchParams({ providerId: 'google.com', id_token: token }).toString() });
  }
  async function expiredAccount() {
    const sub = `synthetic-${randomUUID()}`;
    const actor = await googleSignIn(sub);
    await Promise.all([
      firestore.doc('serviceConfiguration/billing').set({ enforced: true }),
      firestore.doc(`billingAccounts/${actor.uid}`).set({ userId: actor.uid, generation: 1, revision: 1, purchaseKeys: [],
        dormancyHistoryKnown: true, verifiedEntitlementEndedAt: at - 86_400_000, verifiedEntitlementEndCheckedAt: at,
        verifiedEntitlementEndGeneration: 1 }),
      firestore.doc(`billingEntitlements/${actor.uid}`).set({ schemaVersion: 1, userId: actor.uid, revision: 1,
        status: 'expired', store: 'google', expiresAt: at - 86_400_000, validUntil: at - 86_400_000, autoRenew: false }),
      firestore.doc(`billingPurchases/google-${sub}`).set({ store: 'google', userId: actor.uid }),
    ]);
    return actor;
  }
  async function writeGroup(rootId, rosters, { revoked = [] } = {}) {
    const ref = firestore.doc(`sharingGroups/${rootId}`);
    const batch = firestore.batch();
    batch.set(ref, { ...rosterCloudFields(rosters.at(-1)), revokedUserIds: revoked, rotationRequired: revoked.length > 0,
      headSequence: 0, lastOperationId: null, snapshotId: null, snapshotThroughSequence: 0 });
    for (const roster of rosters) batch.set(ref.collection('rosters').doc(String(roster.body.revision)), { rosterJson: canonicalJson(roster) });
    await batch.commit();
    return ref;
  }
  async function drain(milliseconds = 60_001) {
    at += milliseconds;
    for (let i = 0; i < 24; i++) await service.workOnce();
  }
  await firestore.doc('serviceConfiguration/billing').set({ enforced: false, allowPreview: true });
  context.after(async () => { await auth.deleteUsers([...created]); await firestore.terminate(); await deleteApp(app); await deleteApp(authApp); });
  return { firestore, auth, service, anonymous, expiredAccount, googleSignIn, writeGroup, drain };
}

test('account retirement fences a fresh anonymous account and purges verified closed group and orphaned private data', async context => {
  const { firestore, auth, service, anonymous, writeGroup, drain } = await makeFixture(context);
  const owner = await anonymous();
  const guest = await anonymous();
  const identity = await createDeviceIdentity(crypto), other = await createDeviceIdentity(crypto);
  const initial = createSharedRoster('closed-group', owner.uid, identity, { schemaVersion: 2 });
  const members = approveSharedDevice(initial, identity, guest.uid, other);
  const root = await writeGroup('closed-group', [initial, members, removeSharedMembers(members, identity, [owner.uid, guest.uid])]);
  const ownedChild = firestore.doc(`privateCalendars/${owner.uid}/caches/missing/parts/payload`);
  const guestCurrent = firestore.doc(`sharingUsers/${guest.uid}/memberships/current`);
  const row = firestore.doc(`privateCalendars/${guest.uid}/authorities/foreign`);
  await Promise.all([ownedChild.set({ value: 1 }), guestCurrent.set({ groupId: 'closed-group', invitationId: null }), row.set({ value: 2 })]);

  await assert.rejects(service.requestAccountDeletion({ ...owner, issuedAt: owner.issuedAt - 6 * 60000 }, {}), { code: 'recent_auth_required' });
  const accepted = await service.requestAccountDeletion(owner, {});
  assert.equal(accepted.status, 'pending');
  assert.deepEqual(await service.requestAccountDeletion(owner, {}), accepted);
  assert.deepEqual(await service.readAccountDeletionReceipt(undefined, { receiptToken: accepted.receiptToken }), { status: 'pending' });
  await drain();
  assert.deepEqual(await service.readAccountDeletionReceipt(undefined, { receiptToken: accepted.receiptToken }), { status: 'completed' });
  await assert.rejects(auth.getUser(owner.uid), { code: 'auth/user-not-found' });
  assert.equal((await Promise.all([root.get(), root.collection('rosters').doc('1').get(), guestCurrent.get(), ownedChild.get()])).some(doc => doc.exists), false);
  assert.equal((await row.get()).exists, true);
  assert.equal((await auth.getUser(guest.uid)).uid, guest.uid);
});

test('an expired owner can atomically hand over an intact signed ledger and leave the group to its successor', async context => {
  const { firestore, auth, service, anonymous, expiredAccount, writeGroup, drain } = await makeFixture(context);
  const guest = await anonymous(), owner = await expiredAccount();
  const ownerDevice = await createDeviceIdentity(crypto), guestDevice = await createDeviceIdentity(crypto);
  const groupId = 'expired-handover';
  const first = createSharedRoster(groupId, owner.uid, ownerDevice, { schemaVersion: 2 });
  const current = approveSharedDevice(first, ownerDevice, guest.uid, guestDevice);
  const root = await writeGroup(groupId, [first, current]);
  const pointer = uid => firestore.doc(`sharingUsers/${uid}/memberships/current`);
  const invite = firestore.doc('sharingInvites/expired-owner-open-invite');
  await Promise.all([pointer(owner.uid).set({ groupId, invitationId: null }), pointer(guest.uid).set({ groupId, invitationId: null }),
    root.update({ headSequence: 1, lastOperationId: 'history' }),
    invite.set({ groupId, ownerUserId: owner.uid, status: 'open', usedBy: null, expiresAt: new Date(Date.now() + 600_000) })]);
  const fact = signSharedOperation({ schemaVersion: 2, operationId: 'history', groupId, authorUserId: owner.uid,
    authorDeviceId: ownerDevice.deviceId, deviceSequence: 1, logicalClock: 1, context: {}, keyVersion: current.body.keyVersion,
    recordedAt: new Date().toISOString(), receiptContext: {}, entityType: 'chore', entityId: 'floor', operationType: 'patch', payload: { name: 'synthetic chore' } }, ownerDevice);
  const authors = (uid, device, epoch) => sharedAuthorIdentity([first, current][epoch - 1], uid, device, epoch);
  const position = { groupId, action: 'prepare-transfer' };
  assert.deepEqual(await service.resolveAccountDeletionGroup(owner, position), { rosterDigest: sharedRosterDigest(current), headSequence: 1, snapshotId: null });
  await assert.rejects(service.resolveAccountDeletionGroup(guest, position), { code: 'group_changed' });
  const next = transferSharedOwnership(current, ownerDevice, { userId: guest.uid, deviceId: guestDevice.deviceId });
  const key = await crypto.randomBytes(32);
  const [wrapped, snapshot] = await Promise.all([
    wrapGroupKey(crypto, groupId, next.body.keyVersion, key, ownerDevice, guestDevice, guest.uid),
    createEncryptedSharedSnapshot(crypto, buildSharedReplica(groupId, [fact.operation]), [fact], next, ownerDevice, key, 'handover.snapshot', 1, authors),
  ]);
  key.fill(0);
  const input = { action: 'transfer', groupId, previousSnapshotId: null, roster: next, keys: [wrapped], snapshot };
  await assert.rejects(service.resolveAccountDeletionGroup(owner, { ...input, previousSnapshotId: 'stale.snapshot' }), { code: 'group_changed' });
  await assert.rejects(service.resolveAccountDeletionGroup(owner, { ...input, keys: [] }), { code: 'group_changed' });
  assert.equal((await root.get()).get('ownerUserId'), owner.uid);
  assert.equal((await pointer(owner.uid).get()).exists, true);
  assert.equal((await root.collection('snapshots').doc('handover.snapshot').get()).exists, false);
  assert.deepEqual(await service.resolveAccountDeletionGroup(owner, input), { status: 'resolved' });
  const saved = (await root.get()).data(), path = `${next.body.keyVersion}_${guestDevice.deviceId}`;
  assert.equal(saved.ownerUserId, guest.uid);
  assert.equal(saved.rotationRequired, true);
  assert.deepEqual(saved.revokedUserIds, [owner.uid]);
  assert.equal((await pointer(owner.uid).get()).exists, false);
  assert.equal((await invite.get()).get('status'), 'revoked');
  assert.equal((await root.collection('keyEnvelopes').doc(`${next.body.keyVersion}_${ownerDevice.deviceId}`).get()).exists, false);
  const readKey = JSON.parse((await root.collection('keyEnvelopes').doc(path).get()).get('wrappedKeyJson'));
  const savedManifest = JSON.parse((await root.collection('snapshots').doc(saved.snapshotId).get()).get('manifestJson'));
  const chunks = await Promise.all(savedManifest.body.chunks.map(async chunk => JSON.parse((await root.collection('snapshotChunks').doc(chunk.id).get()).get('envelopeJson'))));
  const openedKey = await unwrapGroupKey(crypto, readKey, guestDevice, guest.uid, ownerDevice, groupId, next.body.keyVersion);
  try {
    const opened = await openEncryptedSharedSnapshot(crypto, { manifest: savedManifest, chunks }, openedKey, next, authors, [first, current, next]);
    assert.deepEqual(opened.facts, [fact]);
  } finally { openedKey.fill(0); }
  const accepted = await service.requestAccountDeletion(owner, {});
  await drain();
  assert.equal((await auth.getUser(owner.uid)).uid, owner.uid);
  const rekeyed = removeSharedMember(next, guestDevice, owner.uid);
  await root.collection('rosters').doc(String(rekeyed.body.revision)).set({ rosterJson: canonicalJson(rekeyed) });
  await root.update(rosterCloudFields(rekeyed));
  await drain(15 * 60_000 + 1);
  assert.deepEqual(await service.readAccountDeletionReceipt(undefined, { receiptToken: accepted.receiptToken }), { status: 'completed' });
  assert.equal((await root.get()).get('ownerUserId'), guest.uid);
  assert.equal((await root.collection('rosters').doc('1').get()).exists, true);
  assert.equal((await root.collection('snapshots').doc(saved.snapshotId).get()).exists, true);
});

test('verified Apple account deletion stays subject-bound and requires the full automatic retirement policy', async context => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const audience = 'com.example.synthetic';
  let at = Date.now();
  const now = () => at;
  const verifyAppleNotification = createAppleAccountNotificationVerifier({ audience, now, fetchImpl: async url => {
    assert.equal(url, 'https://appleid.apple.com/auth/keys');
    return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'apple-fixture', alg: 'RS256', use: 'sig' }] });
  } });
  const { auth, firestore, service, expiredAccount, googleSignIn, drain } = await makeFixture(context, { now, automaticEnabled: true,
    appleAutomaticEnabled: true, verifyAppleNotification, appleNotificationAudience: audience, revokeApple: () => assert.fail('unexpected Apple revoke call') });
  const target = await expiredAccount();
  const changedIdentity = await expiredAccount();
  const freshSignIn = await expiredAccount();
  const subjects = new Map();
  for (const actor of [target, changedIdentity, freshSignIn]) {
    const subject = `synthetic-${randomUUID()}`;
    await auth.updateUser(actor.uid, { providerToLink: { providerId: 'apple.com', uid: subject } });
    assert.equal((await auth.getUserByProviderUid('apple.com', subject)).uid, actor.uid);
    subjects.set(actor.uid, subject);
  }
  const server = createAccountDeviceHttpServer({ service, verifyIdToken: () => assert.fail('unexpected Firebase bearer check') });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise(resolve => server.close(resolve)));

  at = Date.now() + 1000;
  const account = uid => firestore.doc(`billingAccounts/${uid}`);
  const retirement = uid => firestore.doc(`accountRetirements/${uid}`);
  const endedAt = at - 200 * 86_400_000;
  for (const actor of [target, changedIdentity, freshSignIn]) {
    await account(actor.uid).update({ verifiedEntitlementEndedAt: endedAt, verifiedEntitlementEndCheckedAt: at,
      accountRetirementEligibleAt: sixMonthsAfter(endedAt) });
    await firestore.doc(`billingEntitlements/${actor.uid}`).update({ expiresAt: endedAt, validUntil: endedAt });
  }
  const earlierEndCheck = at - 16 * 60_000;
  await account(target.uid).update({ verifiedEntitlementEndCheckedAt: earlierEndCheck });
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const notify = async (subject, type = 'account-deleted', eventAt = at) => {
    const body = `${encode({ alg: 'RS256', kid: 'apple-fixture' })}.${encode({ iss: 'https://appleid.apple.com', aud: audience,
      iat: Math.floor(at / 1000), jti: randomUUID(), events: { type, sub: subject, event_time: eventAt } })}`;
    const payload = `${body}.${sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
    const response = await fetch(`http://127.0.0.1:${server.address().port}/v1/account-deletion/apple-notification`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payload }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'accepted' });
  };

  await service.nominateAutomatic();
  assert.equal((await retirement(changedIdentity.uid).get()).exists, false);
  await notify(subjects.get(target.uid), 'consent-revoked');
  await notify('unknown-subject');
  await notify(subjects.get(freshSignIn.uid), 'account-deleted', freshSignIn.authTime);
  assert.equal((await account(target.uid).get()).get('appleAccountDeletionProof'), undefined);
  assert.equal((await account(freshSignIn.uid).get()).get('appleAccountDeletionProof'), undefined);

  await notify(subjects.get(target.uid));
  await notify(subjects.get(changedIdentity.uid));
  await notify(subjects.get(freshSignIn.uid));
  await notify(subjects.get(target.uid), 'account-deleted', at - 1000);
  const proof = (await account(target.uid).get()).get('appleAccountDeletionProof');
  assert.deepEqual(proof, { audience, eventAt: at, identityDigest: proof.identityDigest });
  assert.match(proof.identityDigest, /^[a-f0-9]{64}$/u);
  await service.nominateAutomatic();
  assert.equal((await retirement(target.uid).get()).exists, false);
  assert.equal((await retirement(changedIdentity.uid).get()).get('confirmAppleRetirement'), true);
  assert.equal((await retirement(freshSignIn.uid).get()).get('confirmAppleRetirement'), true);
  const preserved = firestore.doc(`privateCalendars/${changedIdentity.uid}/authorities/own`);
  await preserved.set({ value: 'private' });
  // Losing a different sign-in link during the queue delay still changes the Firebase account identity.
  await auth.updateUser(changedIdentity.uid, { providersToUnlink: ['google.com'] });
  const previousGoogleSignIn = (await auth.getUser(freshSignIn.uid)).providerData.find(provider => provider.providerId === 'google.com');
  const nextAuthSecond = Math.floor(at / 1000) * 1000 + 1000;
  await new Promise(resolve => setTimeout(resolve, Math.max(0, nextAuthSecond - Date.now())));
  assert.equal((await googleSignIn(previousGoogleSignIn.uid)).uid, freshSignIn.uid);

  await account(target.uid).update({ verifiedEntitlementEndCheckedAt: at });
  assert.deepEqual(await service.readAccountDeletion(target, {}), { status: 'ready', appleAuthorizationRequired: true });
  await service.nominateAutomatic();
  assert.equal((await retirement(target.uid).get()).get('type'), 'automatic');
  at += 60_001;
  await drain();
  assert.equal((await retirement(target.uid).get()).get('stage'), 'completed');
  assert.equal((await account(target.uid).get()).exists, false);
  assert.equal((await retirement(changedIdentity.uid).get()).exists, false);
  assert.equal((await retirement(freshSignIn.uid).get()).exists, false);
  assert.equal((await preserved.get()).exists, true);
  await assert.rejects(auth.getUser(target.uid), { code: 'auth/user-not-found' });
  assert.equal((await auth.getUser(changedIdentity.uid)).uid, changedIdentity.uid);
  assert.equal((await auth.getUser(freshSignIn.uid)).uid, freshSignIn.uid);
});

test('sharing history backfill resumes after more than 256 legacy revisions and indexes signed former members', async context => {
  const { firestore, writeGroup } = await makeFixture(context);
  const owner = await createDeviceIdentity(crypto), member = await createDeviceIdentity(crypto);
  const groupId = 'legacy-long-history';
  const first = createSharedRoster(groupId, 'legacy-owner', owner, { schemaVersion: 2 });
  const joined = approveSharedDevice(first, owner, 'old-member', member);
  const rosters = [first, joined, removeSharedMember(joined, owner, 'old-member')];
  while (rosters.length < 256) rosters.push(rotateSharedEncryptionKey(rosters.at(-1), owner));
  rosters.push(removeSharedMember(rosters.at(-1), owner, 'legacy-owner'));
  await writeGroup(groupId, rosters);

  const checkpoint = firestore.doc(`accountSharingHistoryGroups/${groupId}`);
  assert.equal(await stepAccountSharingHistoryIndex(firestore), 'legacy');
  assert.equal(await stepAccountSharingHistoryIndex(firestore), 'legacy');
  assert.equal((await checkpoint.get()).get('revision'), 8);
  for (let page = 0; page < 35; page++) {
    if (await stepAccountSharingHistoryIndex(firestore) === 'caught_up') break;
  }

  const indexed = await checkpoint.get();
  assert.equal(indexed.get('revision'), 257);
  assert.equal(indexed.get('digest'), sharedRosterDigest(rosters.at(-1)));
  assert.equal(indexed.get('hasOtherParticipants'), true);
  assert.equal(indexed.get('sameClosingAuthority'), true);
  const members = await checkpoint.collection('historicalMembers').get();
  const keys = ['legacy-owner', 'old-member'].map(uid => createHash('sha256')
    .update(JSON.stringify(['account-sharing-history', uid])).digest('hex')).sort();
  assert.deepEqual(members.docs.map(row => row.id).sort(), keys);
  assert.ok(members.docs.every(row => row.get('generation') === indexed.get('generation')));
  assert.equal(await stepAccountSharingHistoryIndex(firestore), 'caught_up');
});

test('sharing history backfill replays roster writes behind the legacy cursor and keeps its cursor on a broken chain', async context => {
  const { firestore, writeGroup } = await makeFixture(context);
  const owner = await createDeviceIdentity(crypto);
  const previous = createSharedRoster('later-group', 'owner', owner, { schemaVersion: 2 });
  await writeGroup('later-group', [previous]);
  await stepAccountSharingHistoryIndex(firestore);
  await stepAccountSharingHistoryIndex(firestore);
  const state = firestore.doc('accountSharingHistoryControl/v1');
  assert.equal((await state.get()).get('lastGroup'), 'later-group');

  // Both roots precede the saved legacy cursor. They also share a commit time.
  const batch = firestore.batch();
  for (const id of ['earlier-group-a', 'earlier-group-b']) {
    const roster = createSharedRoster(id, 'owner', owner);
    const root = firestore.doc(`sharingGroups/${id}`);
    batch.set(root, { ...rosterCloudFields(roster), headSequence: 0, lastOperationId: null, snapshotId: null, snapshotThroughSequence: 0 });
    batch.set(root.collection('rosters').doc('1'), { rosterJson: canonicalJson(roster), createdAt: FieldValue.serverTimestamp() });
  }
  await batch.commit();
  const tip = rotateSharedEncryptionKey(previous, owner);
  const root = await writeGroup('later-group', [previous, tip]);
  const change = root.collection('rosters').doc('2');
  await change.set({ rosterJson: canonicalJson({ ...tip, signature: '0'.repeat(128) }), createdAt: FieldValue.serverTimestamp() });

  assert.equal(await stepAccountSharingHistoryIndex(firestore), 'legacy');
  assert.deepEqual(await Promise.all([stepAccountSharingHistoryIndex(firestore), stepAccountSharingHistoryIndex(firestore)]), ['changes', 'changes']);
  const cursor = (await state.get()).get('lastChange');
  assert.equal(cursor.path, 'sharingGroups/earlier-group-b/rosters/1');
  await assert.rejects(stepAccountSharingHistoryIndex(firestore));
  assert.deepEqual((await state.get()).get('lastChange'), cursor);
  assert.equal((await firestore.doc('accountSharingHistoryGroups/later-group').get()).get('revision'), 1);

  await change.update({ rosterJson: canonicalJson(tip) });
  assert.equal(await stepAccountSharingHistoryIndex(firestore), 'changes');
  assert.equal(await stepAccountSharingHistoryIndex(firestore), 'caught_up');
  assert.equal((await firestore.doc('accountSharingHistoryGroups/later-group').get()).get('digest'), sharedRosterDigest(tip));
  for (const id of ['earlier-group-a', 'earlier-group-b']) {
    assert.equal((await firestore.doc(`accountSharingHistoryGroups/${id}`).get()).get('revision'), 1);
  }
});

test('account retirement waits for the successor rekey and keeps the active household signed ledger', async context => {
  const { firestore, auth, service, anonymous, writeGroup, drain } = await makeFixture(context);
  const user = await anonymous();
  const owner = await anonymous();
  const ownerDevice = await createDeviceIdentity(crypto), userDevice = await createDeviceIdentity(crypto);
  const initial = createSharedRoster('active-group', owner.uid, ownerDevice, { schemaVersion: 2 });
  const members = approveSharedDevice(initial, ownerDevice, user.uid, userDevice);
  const root = await writeGroup('active-group', [initial, members], { revoked: [user.uid] });
  const privateDoc = firestore.doc(`privateCalendars/${user.uid}/authorities/r1`);
  await privateDoc.set({ value: 'private' });
  const accepted = await service.requestAccountDeletion(user, {});
  assert.equal(accepted.retainsSharedHistory, true);
  await drain();
  assert.equal((await privateDoc.get()).exists, true);
  assert.equal((await auth.getUser(user.uid)).uid, user.uid);
  const rekey = removeSharedMember(members, ownerDevice, user.uid);
  await writeGroup('active-group', [initial, members, rekey]);
  await drain(15 * 60_000 + 1);
  assert.deepEqual(await service.readAccountDeletionReceipt(undefined, { receiptToken: accepted.receiptToken }), { status: 'completed' });
  assert.equal((await privateDoc.get()).exists, false);
  assert.equal((await root.get()).exists, true);
  assert.equal((await root.collection('rosters').doc('2').get()).exists, true);
});

test('retirement status reads the active membership without scanning unrelated households or invitations', async context => {
  const { firestore, anonymous, writeGroup } = await makeFixture(context);
  const owner = await anonymous();
  const groupId = 'current-household';
  const device = await createDeviceIdentity(crypto);
  const roster = createSharedRoster(groupId, owner.uid, device, { schemaVersion: 2 });
  await writeGroup(groupId, [roster]);
  const batch = firestore.batch();
  batch.set(firestore.doc(`sharingUsers/${owner.uid}/memberships/current`), { groupId, invitationId: null });
  for (let index = 0; index < 24; index++) {
    batch.set(firestore.doc(`sharingGroups/other-${index}`), { fixture: true });
    batch.set(firestore.doc(`sharingInvites/other-${index}`), { fixture: true });
  }
  await batch.commit();
  let documents = 0;
  const decision = await firestore.runTransaction(tx => inspectAccountSharing(firestore, {
    async get(query) {
      const snapshot = await tx.get(query);
      documents += snapshot.docs?.length ?? 1;
      return snapshot;
    },
  }, owner.uid, Date.now()), { readOnly: true });
  assert.equal(decision.groupAction, 'owner');
  assert.equal(documents, 3, 'only the membership, its household and its recovery lock are needed');
});

test('an expired member can revoke only their own current membership during recent-auth account deletion', async context => {
  const { firestore, service, anonymous, expiredAccount, writeGroup } = await makeFixture(context);
  const owner = await anonymous(), member = await expiredAccount();
  const ownerDevice = await createDeviceIdentity(crypto), memberDevice = await createDeviceIdentity(crypto);
  const groupId = 'expired-member';
  const first = createSharedRoster(groupId, owner.uid, ownerDevice, { schemaVersion: 2 });
  const current = approveSharedDevice(first, ownerDevice, member.uid, memberDevice);
  const root = await writeGroup(groupId, [first, current]);
  const memberPointer = firestore.doc(`sharingUsers/${member.uid}/memberships/current`);
  await memberPointer.set({ groupId, invitationId: null });
  assert.equal((await service.readAccountDeletion(member, {})).groupAction, 'member');
  const input = { action: 'leave', groupId };
  await assert.rejects(service.resolveAccountDeletionGroup({ ...member, authTime: member.authTime - 6 * 60000 }, input), { code: 'recent_auth_required' });
  await assert.rejects(service.resolveAccountDeletionGroup(member, { ...input, groupId: 'other-group' }), { code: 'group_changed' });
  await assert.rejects(service.resolveAccountDeletionGroup(member, { ...input, userId: owner.uid }), { code: 'invalid_request' });
  assert.deepEqual(await service.resolveAccountDeletionGroup(member, input), { status: 'resolved' });
  assert.equal((await memberPointer.get()).exists, false);
  const row = (await root.get()).data();
  assert.deepEqual(row.revokedUserIds, [member.uid]);
  assert.equal(row.rotationRequired, true);
  assert.equal(row.rosterJson, canonicalJson(current));
  assert.equal((await service.requestAccountDeletion(member, {})).retainsSharedHistory, true);
});

test('an expired owner explicitly closes only their current group using the approved owner signature', async context => {
  const { firestore, auth, service, anonymous, expiredAccount, writeGroup, drain } = await makeFixture(context);
  const guest = await anonymous(), owner = await expiredAccount();
  const ownerDevice = await createDeviceIdentity(crypto), guestDevice = await createDeviceIdentity(crypto);
  const groupId = 'expired-owner';
  const first = createSharedRoster(groupId, owner.uid, ownerDevice, { schemaVersion: 2 });
  const current = approveSharedDevice(first, ownerDevice, guest.uid, guestDevice);
  const root = await writeGroup(groupId, [first, current]);
  const pointer = uid => firestore.doc(`sharingUsers/${uid}/memberships/current`);
  await Promise.all([pointer(owner.uid).set({ groupId, invitationId: null }), pointer(guest.uid).set({ groupId, invitationId: null })]);
  assert.equal((await service.readAccountDeletion(owner, {})).groupAction, 'owner');
  const closed = removeSharedMembers(current, ownerDevice, [owner.uid, guest.uid]);
  await assert.rejects(service.resolveAccountDeletionGroup(owner, { action: 'leave', groupId }), { code: 'group_changed' });
  await assert.rejects(service.resolveAccountDeletionGroup(owner, { action: 'close', groupId, roster: { ...closed, signature: '0'.repeat(128) } }), { code: 'group_changed' });
  assert.equal((await root.get()).get('closed'), false);
  assert.deepEqual(await service.resolveAccountDeletionGroup(owner, { action: 'close', groupId, roster: closed }), { status: 'resolved' });
  assert.equal((await root.get()).get('closed'), true);
  assert.equal((await root.collection('rosters').doc('3').get()).get('rosterJson'), canonicalJson(closed));
  const accepted = await service.requestAccountDeletion(owner, {});
  await drain();
  assert.deepEqual(await service.readAccountDeletionReceipt(undefined, { receiptToken: accepted.receiptToken }), { status: 'completed' });
  assert.equal((await root.get()).exists, false);
  assert.equal((await pointer(guest.uid).get()).exists, false);
  assert.equal((await auth.getUser(guest.uid)).uid, guest.uid);
});

test('an interrupted upload stops blocking retirement at expiry and cleanup preserves other accounts', async context => {
  const { firestore, service, googleSignIn, drain } = await makeFixture(context);
  const actor = await googleSignIn(`upload-${randomUUID()}`);
  const global = firestore.doc('applianceApi/v1/control/global');
  const other = { owner: 'other-user', jobId: 'other-job', runId: 'other-run', deadlineAt: Date.now() + 600_000 };
  const upload = { owner: actor.uid, jobId: 'fixture-upload', runId: 'fixture-run', uploadDay: new Date().toISOString().slice(0, 10) };
  const expiredAt = Date.now() - 120_000;
  for (const item of [{ ...upload, deadlineAt: Date.now() + 120_000 }, { ...upload, deadlineAt: null },
    { owner: actor.uid, jobId: 'accepted-job', runId: 'started', deadlineAt: expiredAt }]) {
    await global.set({ active: [other, item] });
    assert.equal((await service.readAccountDeletion(actor, {})).reason, 'analysis_review_required');
  }
  await global.set({ active: [other, { ...upload, deadlineAt: expiredAt }] });
  assert.equal((await service.readAccountDeletion(actor, {})).status, 'ready');
  const accepted = await service.requestAccountDeletion(actor, {});
  await drain();
  assert.deepEqual(await service.readAccountDeletionReceipt(undefined, { receiptToken: accepted.receiptToken }), { status: 'completed' });
  assert.deepEqual((await global.get()).get('active'), [other]);
});

test('an expired owner retires with a pinned hybrid family floor and the successor recovers the signed shared history', async t => {
  const { firestore, service, expiredAccount, anonymous, writeGroup, drain } = await makeFixture(t);
  const owner = await expiredAccount(), successor = await anonymous();
  const author = await createDeviceIdentity(crypto), reader = await createDeviceIdentity(crypto);
  const groupId = 'hybrid-retirement';
  const first = createSharedRoster(groupId, owner.uid, author, { schemaVersion: 2 });
  const enrolled = approveSharedDevice(first, author, successor.uid, reader);
  const active = rotateSharedEncryptionKey(enrolled, author);
  const root = await writeGroup(groupId, [first, enrolled, active]);
  const enrolledActors = await Promise.all([[owner, author], [successor, reader]].map(async ([actor, identity]) => {
    const seed = await crypto.randomBytes(32);
    const capability = createXWingDeviceCapability('family', actor.uid, identity, await kem.publicKey(seed));
    return { seed, identity, capability };
  }));
  const base = { crypto, kem, enrollmentId: 'd'.repeat(64), current: enrolled };
  const proposal = await prepareFamilyKeyGeneration({ ...base, owner: author, capabilities: enrolledActors.map(device => device.capability) });
  const receipts = await Promise.all(enrolledActors.map(device => confirmFamilyKeyGeneration({ ...base, ...device, proposal })));
  const commit = commitFamilyKeyGeneration({ ...base, owner: author, proposal, receipts });
  const proof = verifyFamilyKeyFloor({ suite: FAMILY_KEY_GENERATION_SUITE, groupId, firstVersion: 3, baseRosterDigest: sharedRosterDigest(enrolled),
    commitDigest: sharedDocumentDigest(commit), proposal, commit }, enrolled);
  await root.collection('familyKeyFloor').doc('current').set({ firstVersion: 3, commitDigest: proof.commitDigest, proofJson: canonicalJson(proof) });
  const pointer = uid => firestore.doc('sharingUsers/' + uid + '/memberships/current');
  await Promise.all([pointer(owner.uid).set({ groupId, invitationId: null }), pointer(successor.uid).set({ groupId, invitationId: null }),
    root.update({ headSequence: 1, lastOperationId: 'historical' })]);
  const position = await service.resolveAccountDeletionGroup(owner, { action: 'prepare-transfer', groupId });
  assert.equal(position.familyFloor.commitDigest, proof.commitDigest);
  const next = transferSharedOwnership(active, author, { userId: successor.uid, deviceId: reader.deviceId });
  const fact = signSharedOperation({ schemaVersion: 2, operationId: 'historical', groupId, authorUserId: owner.uid, authorDeviceId: author.deviceId,
    deviceSequence: 1, logicalClock: 1, context: {}, keyVersion: enrolled.body.keyVersion, recordedAt: new Date().toISOString(), receiptContext: {},
    entityType: 'chore', entityId: 'dishes', operationType: 'patch', payload: { name: 'test shared dishes' } }, author);
  const archive = [first, enrolled, active, next];
  const authors = (uid, id, version) => sharedAuthorIdentity(archive[version - 1], uid, id, version);
  const key = await crypto.randomBytes(32);
  const snapshot = await createEncryptedSharedSnapshot(crypto, buildSharedReplica(groupId, [fact.operation]), [fact], next, author, key, 'hybrid.snapshot', 1, authors);
  const keys = await sealActiveFamilyKeys(crypto, kem, proof, active, next, author, key, owner.uid);
  const legacy = await wrapGroupKey(crypto, groupId, 4, key, author, reader, successor.uid);
  const transfer = { action: 'transfer', groupId, previousSnapshotId: position.snapshotId, roster: next, keys, snapshot };
  await assert.rejects(service.resolveAccountDeletionGroup(owner, { ...transfer, keys: [legacy] }), { code: 'group_changed' });
  await assert.rejects(service.resolveAccountDeletionGroup(owner, { ...transfer, keys: [{ ...keys[0], floorDigest: 'a'.repeat(64) }] }), { code: 'group_changed' });
  assert.equal((await root.get()).get('keyVersion'), 3);
  assert.deepEqual(await service.resolveAccountDeletionGroup(owner, transfer), { status: 'resolved' });
  assert.deepEqual((await root.get()).get('revokedUserIds'), [owner.uid]);
  assert.equal((await root.collection('keyEnvelopes').get()).empty, true);
  const stored = await root.collection('familyHybridKeys').get();
  assert.equal(stored.size, 1);
  const wrapped = JSON.parse(stored.docs[0].get('wrappedKeyJson'));
  const open = await openActiveFamilyKey(crypto, kem, proof, active, next, wrapped, successor.uid, reader.deviceId, enrolledActors[1].seed);
  assert.deepEqual(open, key);
  const decoded = await openEncryptedSharedSnapshot(crypto, snapshot, open, next, authors, archive);
  assert.deepEqual(decoded.facts.map(item => item.operation.operationId), ['historical']);
  assert.equal((await pointer(owner.uid).get()).exists, false);
  const removed = removeSharedMember(next, reader, owner.uid);
  await root.update({ ...rosterCloudFields(removed), rotationRequired: false });
  await root.collection('rosters').doc(String(removed.body.revision)).set({ rosterJson: canonicalJson(removed) });
  const accepted = await service.requestAccountDeletion(owner, {});
  assert.equal(accepted.status, 'pending');
  await drain();
  assert.equal((await service.readAccountDeletionReceipt(undefined, { receiptToken: accepted.receiptToken })).status, 'completed');
  assert.equal((await root.get()).get('ownerUserId'), successor.uid);
});
