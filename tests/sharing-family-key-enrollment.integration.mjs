import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { initializeTestEnvironment, assertFails } from '@firebase/rules-unit-testing';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { collection, doc, getDocFromServer, getDocsFromServer, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { sharingTestCrypto as crypto } from './helpers/sharing-crypto.mjs';
import { configureSharingPreview } from './helpers/sharing-billing-fixture.mjs';
import { createDeviceIdentity, sharedDocumentDigest, wrapGroupKey, unwrapGroupKey } from '../src/features/sharing/crypto.ts';
import { createSecureVault } from '../src/features/sharing/secure-vault.ts';
import { approveSharedDevice, createSharedRoster, sharedRosterDigest } from '../src/features/sharing/roster.ts';
import { canonicalJson } from '../src/features/sharing/operations.ts';
import { createSharingCloud } from '../src/platform/sharing/firestore-cloud.ts';
import { rosterCloudFields } from '../src/features/sharing/cloud-contract.ts';
import { createFamilyKeyEnrollment } from '../src/platform/sharing/family-key-enrollment.ts';

if (!/^127\.0\.0\.1:\d+$/u.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) throw new Error('Use the isolated local Firestore emulator only');
const kem = {
  async publicKey(seed) { return xwing.keygen(seed).publicKey; },
  async encapsulate(publicKey) {
    const { cipherText, sharedSecret } = xwing.encapsulate(publicKey);
    try { return new Uint8Array([...cipherText, ...sharedSecret]); } finally { sharedSecret.fill(0); }
  },
  async decapsulate(ciphertext, seed) { return xwing.decapsulate(ciphertext, seed); },
};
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
