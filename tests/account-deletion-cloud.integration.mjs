import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createAccountDeletionService } from '../server/account-device-api/src/account-deletion.mjs';
import { createAccountDeletionTree } from '../server/account-device-api/src/account-deletion-tree.mjs';
import { sharingTestCrypto as crypto } from './helpers/sharing-crypto.mjs';
import { createDeviceIdentity } from '../src/features/sharing/crypto.ts';
import { rosterCloudFields } from '../src/features/sharing/cloud-contract.ts';
import { canonicalJson } from '../src/features/sharing/operations.ts';
import { createSharedRoster, approveSharedDevice, removeSharedMembers, removeSharedMember } from '../src/features/sharing/roster.ts';

const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const dbHost = process.env.FIRESTORE_EMULATOR_HOST;
if (![authHost, dbHost].every(host => /^127\.0\.0\.1:\d+$/u.test(host ?? ''))) throw new Error('Local Auth and Firestore emulators required');
const require = createRequire(new URL('../server/account-device-api/package.json', import.meta.url));
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');

async function makeFixture(context) {
  const projectId = `demo-retirement-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId }, projectId);
  const authApp = initializeApp({ projectId: 'demo-liflow-sharing' }, `${projectId}-auth`);
  const firestore = getFirestore(app), auth = getAuth(authApp);
  const created = [];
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
  const service = createAccountDeletionService({ firestore, auth, tree, manualEnabled: true, now: () => at });
  async function anonymous() {
    const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fixture`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }),
    });
    assert.ok(response.ok);
    const claims = await auth.verifyIdToken((await response.json()).idToken, true);
    created.push(claims.uid);
    at = Date.now();
    return { uid: claims.uid, provider: claims.firebase.sign_in_provider, authTime: claims.auth_time * 1000, issuedAt: claims.iat * 1000 };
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
  context.after(async () => { await auth.deleteUsers(created); await firestore.terminate(); await deleteApp(app); await deleteApp(authApp); });
  return { firestore, auth, service, anonymous, writeGroup, drain };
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
