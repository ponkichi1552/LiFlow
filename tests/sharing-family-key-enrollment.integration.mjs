import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { initializeTestEnvironment, assertFails } from '@firebase/rules-unit-testing';
import { familyXWingKem as kem } from './helpers/family-xwing-kem.mjs';
import { collection, disableNetwork, enableNetwork, doc, getDocFromServer, getDocsFromServer, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { sharingTestCrypto as crypto } from './helpers/sharing-crypto.mjs';
import { configureSharingPreview } from './helpers/sharing-billing-fixture.mjs';
import { createDeviceIdentity, sharedDocumentDigest, signSharedDocument, wrapGroupKey, unwrapGroupKey } from '../src/features/sharing/crypto.ts';
import { createSecureVault } from '../src/features/sharing/secure-vault.ts';
import { approveSharedDevice, createSharedRoster, rotateSharedEncryptionKey, transferSharedOwnership, sharedRosterDigest } from '../src/features/sharing/roster.ts';
import { canonicalJson } from '../src/features/sharing/operations.ts';
import { createSharingCloud } from '../src/platform/sharing/firestore-cloud.ts';
import { rosterCloudFields } from '../src/features/sharing/cloud-contract.ts';
import { activateConfirmedFamilyGeneration, activatePublishedFamilyGeneration } from '../server/account-device-api/src/family-key-floor.mjs';
import { createActiveFamilyKeys } from '../src/platform/sharing/active-family-keys.ts';
import { createEncryptedSharedSnapshot, openEncryptedSharedSnapshot } from '../src/features/sharing/snapshots.ts';
import { buildSharedReplica } from '../src/features/sharing/replica.ts';
import { createFamilyKeyEnrollment } from '../src/platform/sharing/family-key-enrollment.ts';

if (!/^127\.0\.0\.1:\d+$/u.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) throw new Error('Use the isolated local Firestore emulator only');
let database, directory;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'liflow-family-xwing-fixture-'));
  database = await initializeTestEnvironment({ projectId: 'demo-liflow-family-staging',
    firestore: { rules: await readFile(new URL('../firestore.rules', import.meta.url), 'utf8') } });
  await database.clearFirestore();
  await configureSharingPreview(database);
});
after(async () => { await database?.cleanup(); if (directory) await rm(directory, { recursive: true, force: true }); });

// A recreated service receives a fresh secure-vault object. Its backing files contain synthetic keys only.
function openVault(path) {
  return createSecureVault({
    async get(key) { try { return await readFile(join(path, key), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } },
    async set(key, value) { await writeFile(join(path, key), value, { mode: 0o600 }); },
    async remove(key) { await rm(join(path, key), { force: true }); },
  }, crypto.randomBytes);
}

test('staging uses the real Firestore exchange and freshly reopened vaults while preserving active family data', async () => {
  const owner = await createDeviceIdentity(crypto), member = await createDeviceIdentity(crypto);
  const groupId = 'synthetic-two-device-family', root = 'sharingGroups/' + groupId;
  const initial = createSharedRoster(groupId, 'owner', owner, { schemaVersion: 2 });
  const current = approveSharedDevice(initial, owner, 'member', member);
  const ownerDb = database.authenticatedContext('owner').firestore(), memberDb = database.authenticatedContext('member').firestore();
  const outsideDb = database.authenticatedContext('outsider').firestore();
  const policyPath = root + '/familyKeyEnrollment/policy';
  const policy = { schemaVersion: 1, enabled: true, enrollmentId: 'a'.repeat(64), keyVersion: current.body.keyVersion,
    baseRosterDigest: sharedRosterDigest(current) };
  const stage = root + '/familyKeyStages/' + policy.enrollmentId;
  const oldKey = await crypto.randomBytes(32);
  const legacyCloud = createSharingCloud(ownerDb, 'owner', () => 'owner');
  await legacyCloud.createGroup(initial, await wrapGroupKey(crypto, groupId, 1, oldKey, owner, owner, 'owner'));
  const keyPath = root + '/keyEnvelopes/1_' + owner.deviceId;
  const legacyKeyRecord = (await getDocFromServer(doc(ownerDb, keyPath))).data();
  const metadata = { ...rosterCloudFields(current), headSequence: 0, lastOperationId: null, snapshotId: null, snapshotThroughSequence: 0 };
  const admin = async callback => database.withSecurityRulesDisabled(context => callback(context.firestore()));
  await admin(async db => {
    await updateDoc(doc(db, root), metadata);
    await setDoc(doc(db, root + '/rosters/2'), { rosterJson: canonicalJson(current), createdAt: serverTimestamp() });
  });
  const originalMetadata = (await getDocFromServer(doc(ownerDb, root))).data();
  for (const actor of ['owner', 'member', 'lost']) await mkdir(join(directory, actor));
  const open = (userId, firestore, identity, vaultName = userId) => createFamilyKeyEnrollment({
    firestore, current, identity, userId, checkAccount() {}, crypto, kem, vault: openVault(join(directory, vaultName)),
  });
  const ownerStep = () => open('owner', ownerDb, owner).advance();
  const memberStep = (vaultName) => open('member', memberDb, member, vaultName).advance();

  assert.equal(await ownerStep(), 'disabled');
  await assertFails(setDoc(doc(ownerDb, policyPath), policy));
  await admin(db => setDoc(doc(db, policyPath), policy));
  assert.equal(await ownerStep(), 'waiting-for-devices');
  assert.equal(await memberStep(), 'waiting-for-owner');
  assert.equal(await ownerStep(), 'confirmed');
  await assert.rejects(memberStep('lost'), /registered family key is unavailable/);
  assert.equal(await memberStep(), 'confirmed');
  assert.equal(await ownerStep(), 'all-confirmed');
  assert.equal(await memberStep(), 'confirmed');

  const memberReceipt = (await getDocFromServer(doc(memberDb, stage + '/receipts/' + member.deviceId))).data();
  const proposal = (await getDocFromServer(doc(ownerDb, stage))).data();
  assert.equal(memberReceipt.proposalDigest, proposal.digest);
  assert.equal(sharedDocumentDigest(JSON.parse(proposal.recordJson)), proposal.digest);
  const ownerCapability = doc(memberDb, stage + '/capabilities/' + owner.deviceId);
  await assertFails(getDocFromServer(ownerCapability));
  await assertFails(getDocFromServer(doc(outsideDb, stage)));
  await assertFails(getDocsFromServer(collection(ownerDb, stage + '/receipts')));
  await assertFails(updateDoc(doc(ownerDb, stage), { createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(memberDb, stage + '/receipts/' + owner.deviceId), { ...memberReceipt, deviceId: owner.deviceId, createdAt: serverTimestamp() }));
  assert.deepEqual(await unwrapGroupKey(crypto, await legacyCloud.readGroupKey(groupId, 1, owner.deviceId), owner, 'owner', owner, groupId, 1), oldKey);
  await admin(async db => {
    assert.deepEqual((await getDocFromServer(doc(db, root))).data(), originalMetadata);
    assert.deepEqual((await getDocFromServer(doc(db, keyPath))).data(), legacyKeyRecord);
    assert.equal((await getDocsFromServer(collection(db, root + '/keyEnvelopes'))).size, 1);
    assert.equal((await getDocsFromServer(collection(db, root + '/rosters'))).size, 2);
    assert.equal((await getDocsFromServer(collection(db, stage + '/capabilities'))).size, 2);
    assert.equal((await getDocsFromServer(collection(db, stage + '/receipts'))).size, 2);
    await updateDoc(doc(db, root), { rotationRequired: true, revokedUserIds: ['member'] });
  });
  await assertFails(getDocFromServer(doc(ownerDb, stage)));
  await assertFails(getDocFromServer(doc(memberDb, stage)));
  await admin(db => updateDoc(doc(db, root), { rotationRequired: false, revokedUserIds: [], keyVersion: current.body.keyVersion + 1 }));
  await assertFails(getDocFromServer(doc(ownerDb, stage)));
});

test('confirmed family floor atomically advances the active roster, preserves history and pins the hybrid suite on owner transfer', async t => {
  const require = createRequire(new URL('../server/account-device-api/package.json', import.meta.url));
  const { initializeApp, deleteApp } = require('firebase-admin/app');
  const { getFirestore } = require('firebase-admin/firestore');
  const project = 'demo-liflow-family-staging', app = initializeApp({ projectId: project }, 'family-activation-test');
  const admin = getFirestore(app);
  t.after(async () => { await admin.terminate(); await deleteApp(app); });
  const groupId = 'activated-family', ownerId = 'active-owner', memberId = 'active-peer';
  const root = admin.collection('sharingGroups').doc(groupId);
  const owner = await createDeviceIdentity(crypto), member = await createDeviceIdentity(crypto);
  const initial = createSharedRoster(groupId, ownerId, owner, { schemaVersion: 2 });
  const current = approveSharedDevice(initial, owner, memberId, member), history = [initial, current];
  const ownerDb = database.authenticatedContext(ownerId).firestore(), memberDb = database.authenticatedContext(memberId).firestore();
  const ownerCloud = createSharingCloud(ownerDb, ownerId, () => ownerId);
  const oldKey = await crypto.randomBytes(32);
  await ownerCloud.createGroup(initial, await wrapGroupKey(crypto, groupId, 1, oldKey, owner, owner, ownerId));
  await root.update(rosterCloudFields(current));
  await root.collection('rosters').doc('2').set({ rosterJson: canonicalJson(current) });
  const policy = root.collection('familyKeyEnrollment').doc('policy');
  await policy.set({ schemaVersion: 1, enabled: true, enrollmentId: 'c'.repeat(64), baseRosterDigest: sharedRosterDigest(current), keyVersion: 2 });
  for (const actor of [ownerId, memberId]) await mkdir(join(directory, actor));
  function device(userId, identity, firestore) {
    const vault = openVault(join(directory, userId));
    const common = { crypto, vault, firestore, userId, identity };
    return {
      enrollment: createFamilyKeyEnrollment({ ...common, current, checkAccount() {}, kem }),
      active: createActiveFamilyKeys({ ...common, groupId, archive: () => history, check() {}, receivingKem: async () => kem,
        readLegacy: async version => userId === ownerId && version === 1 ? Uint8Array.from(oldKey) : null, saveLegacy: async () => assert.fail('Hybrid group key entered legacy storage') }),
    };
  }
  const left = device(ownerId, owner, ownerDb), right = device(memberId, member, memberDb);
  await disableNetwork(ownerDb);
  try { assert.deepEqual(await device(ownerId, owner, ownerDb).active.readKey(1), oldKey); }
  finally { await enableNetwork(ownerDb); }
  assert.equal(await left.enrollment.advance(), 'waiting-for-devices');
  assert.equal(await right.enrollment.advance(), 'waiting-for-owner');
  assert.equal(await left.enrollment.advance(), 'confirmed');
  assert.equal(await right.enrollment.advance(), 'confirmed');
  const activated = rotateSharedEncryptionKey(current, owner);
  const { proof, key } = await left.active.activationCandidate(current);
  const replica = buildSharedReplica(groupId, []), noAuthor = () => { throw new Error('Unknown synthetic author'); };
  const snapshot = await createEncryptedSharedSnapshot(crypto, replica, [], activated, owner, key, 'floor.initial', 0, noAuthor);
  await ownerCloud.prepareSnapshot(snapshot, activated);
  const ownerSignature = signSharedDocument({ domain: 'liflow-family-activate-v1', groupId, floorDigest: proof.commitDigest, baseSnapshotId: null,
    rosterDigest: sharedRosterDigest(activated), manifestDigest: sharedDocumentDigest(snapshot.manifest) }, owner);
  const packet = { groupId, proof, next: activated, baseSnapshotId: null, manifest: snapshot.manifest, ownerSignature };
  await assert.rejects(activateConfirmedFamilyGeneration(admin, packet));
  assert.equal((await root.get()).get('keyVersion'), 2);
  let preparations = 0;
  const prepare = async () => { preparations++; return packet; };
  await left.enrollment.stageActivation(prepare);
  assert.equal(preparations, 0);
  await policy.update({ prepareActivation: true });
  await left.enrollment.stageActivation(prepare);
  await left.enrollment.stageActivation(prepare);
  assert.equal(preparations, 1, 'fresh manual refresh recovers the immutable candidate');
  const packetDigest = sharedDocumentDigest(packet);
  await assert.rejects(activatePublishedFamilyGeneration(admin, groupId, proof.proposal.body.enrollmentId, packetDigest));
  await policy.update({ activationCommitDigest: proof.commitDigest, activationPacketDigest: packetDigest });
  await assert.rejects(activateConfirmedFamilyGeneration(admin, { ...packet, ownerSignature: '0'.repeat(128) }));
  assert.equal((await root.collection('familyKeyFloor').doc('current').get()).exists, false);
  assert.equal(await activatePublishedFamilyGeneration(admin, groupId, proof.proposal.body.enrollmentId, packetDigest), proof.commitDigest);
  assert.equal(await activatePublishedFamilyGeneration(admin, groupId, proof.proposal.body.enrollmentId, packetDigest), proof.commitDigest);
  history.push(activated);
  assert.deepEqual(await right.active.readKey(3), key);
  assert.equal((await root.collection('keyEnvelopes').get()).size, 1);
  assert.deepEqual(await unwrapGroupKey(crypto, await ownerCloud.readGroupKey(groupId, 1, owner.deviceId), owner, ownerId, owner, groupId, 1), oldKey);
  const successor = transferSharedOwnership(activated, owner, { userId: memberId, deviceId: member.deviceId });
  const nextKey = await crypto.randomBytes(32);
  const transfer = await createEncryptedSharedSnapshot(crypto, replica, [], successor, owner, nextKey, 'floor.transfer', 0, noAuthor);
  await ownerCloud.prepareSnapshot(transfer, successor);
  const oldSuite = await Promise.all([[ownerId, owner], [memberId, member]].map(([uid, identity]) => wrapGroupKey(crypto, groupId, 4, nextKey, owner, identity, uid)));
  await assert.rejects(ownerCloud.commitMembership(activated, successor, oldSuite, 0, transfer.manifest), { code: 'permission-denied' });
  assert.equal((await root.get()).get('keyVersion'), 3);
  const nextKeys = await left.active.wrap(activated, successor, nextKey);
  await ownerCloud.commitMembership(activated, successor, nextKeys, 0, transfer.manifest);
  history.push(successor);
  assert.equal((await root.get()).get('ownerUserId'), memberId);
  assert.equal((await root.collection('familyHybridKeys').get()).size, 2);
  assert.equal((await root.collection('keyEnvelopes').get()).size, 1);
  const reopened = device(memberId, member, memberDb);
  const received = await reopened.active.readKey(4);
  assert.deepEqual(received, nextKey);
  await openEncryptedSharedSnapshot(crypto, transfer, received, successor, noAuthor);
  await disableNetwork(memberDb);
  await disableNetwork(ownerDb);
  try {
    const offline = device(memberId, member, memberDb);
    assert.deepEqual(await offline.active.readKey(3), key);
    const cached = await offline.active.readKey(4);
    await openEncryptedSharedSnapshot(crypto, transfer, cached, successor, noAuthor);
    assert.deepEqual(await device(ownerId, owner, ownerDb).active.readKey(1), oldKey);
    const memberVault = openVault(join(directory, memberId));
    const pinKey = ['family-xwing-floor', memberId, member.deviceId, groupId].join(':');
    await memberVault.setItem(pinKey, '3:' + 'g'.repeat(64));
    await assert.rejects(device(memberId, member, memberDb).active.readKey(4), /Invalid saved family key floor/u);
  } finally { await Promise.all([enableNetwork(memberDb), enableNetwork(ownerDb)]); }
});
