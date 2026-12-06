import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDocFromServer, setDoc } from 'firebase/firestore';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { privateCalendarAuthorityFixture } from './helpers/private-calendar-authority-cloud.mjs';
import { configureSharingPreview } from './helpers/sharing-billing-fixture.mjs';
import { sharingTestCrypto as crypto } from './helpers/sharing-crypto.mjs';
import { createPrivateCalendarCloud } from '../src/platform/sharing/private-calendar-cloud.ts';
import { createPrivateCalendarConnectionCloud } from '../src/platform/sharing/private-calendar-connection-cloud.ts';
import { createPrivateCalendarSourceStorage } from '../src/platform/storage/private-calendar-source.ts';
import { createPrivateCalendarAuthoritySync } from '../src/features/sharing/private-calendar/authority-sync.ts';
import { createPrivateCalendarSourceController, privateCalendarSourceBinding } from '../src/features/sharing/private-calendar/source-controller.ts';
import { createPrivateCalendarRuntime } from '../src/features/sharing/private-calendar/runtime.ts';
import { openPrivateCalendarCache } from '../src/features/sharing/private-calendar/cache-crypto.ts';
import { createPrivateCalendarDeviceSession } from '../src/features/sharing/private-calendar/device-session.ts';
import { createPrivateCalendarEnrollment } from '../src/features/sharing/private-calendar/key-enrollment.ts';
import { createAccountDeviceTransport } from '../src/platform/sharing/account-device-api.ts';
import { createAccountDeviceHttpServer } from '../server/account-device-api/src/http.mjs';
import { privateCalendarSetupFixture } from './helpers/private-calendar-setup.mjs';
import { createDeviceIdentity, signSharedDocument } from '../src/features/sharing/crypto.ts';
import { createPrivateCalendarRoot, advancePrivateCalendarAuthority } from '../src/features/sharing/private-calendar/authority.ts';
import { issuePrivateCalendarKeyChallenge, answerPrivateCalendarKeyChallenge } from '../src/features/sharing/private-calendar/hybrid-readiness.ts';
import { createXWingDeviceCapability } from '../src/features/sharing/xwing-device-capability.ts';
import { createPrivateCalendarEnrollmentCloud } from '../src/platform/sharing/private-calendar-key-enrollment.ts';
import { canonicalJson } from '../src/features/sharing/operations.ts';

async function localApi(t, service, uid) {
  const http = createAccountDeviceHttpServer({ service: service.service, verifyIdToken: async token => {
    assert.equal(token, 'fixture-token');
    return { uid, firebase: { sign_in_provider: 'google.com' } };
  } });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => http.close(resolve)));
  return createAccountDeviceTransport({ url: 'http://127.0.0.1:' + http.address().port, testLoopback: true,
    assertCurrent() {}, getToken: async () => 'fixture-token' });
}

test('private authority service refuses production cutover and commits an isolated transition only after matching all immutable issuer challenges and confirmations', async t => {
  if (!/^127\.0\.0\.1:\d+$/u.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) throw new Error('Requires the local Firestore emulator.');
  const projectId = 'demo-liflow-sharing';
  const uid = 'private-authority-' + randomUUID();
  const env = await initializeTestEnvironment({projectId, firestore: {rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8')}});
  const production = privateCalendarAuthorityFixture(projectId);
  const isolated = privateCalendarAuthorityFixture(projectId, {allowHybridActivation: true});
  t.after(async () => { await Promise.all([production.close(), isolated.close(), env.cleanup()]); });
  await configureSharingPreview(env);
  const firestore = env.authenticatedContext(uid).firestore();
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'privateCalendars', uid, 'keyEnrollmentControl', 'policy'), {enabled: true}));
  const wire = createPrivateCalendarEnrollmentCloud(firestore, uid, () => {});
  const defaultApi = await localApi(t, production, uid), canaryApi = await localApi(t, isolated, uid);
  const write = (service, authority) => (service === production ? defaultApi : canaryApi)('/v1/private-calendar/authority', { authorityJson: canonicalJson(authority.signed) });
  const main = await createDeviceIdentity(crypto), peer = await createDeviceIdentity(crypto);
  const root = await createPrivateCalendarRoot(crypto, uid, main);
  const current = advancePrivateCalendarAuthority(root, {mainDeviceId: main.deviceId, keyVersion: 1, devices: [main, peer]}, main);
  await write(production, root); await write(production, current);
  const kem = { publicKey: seed => xwing.getPublicKey(seed),
    encapsulate(key) { const {cipherText, sharedSecret} = xwing.encapsulate(key); try { return Uint8Array.from([...cipherText, ...sharedSecret]); } finally { sharedSecret.fill(0); } },
    decapsulate: (ciphertext, seed) => xwing.decapsulate(ciphertext, seed) };
  const confirmations = [];
  for (const device of [main, peer]) {
    const seed = await crypto.randomBytes(32);
    try {
      const cap = createXWingDeviceCapability('private-calendar', uid, device, await kem.publicKey(seed));
      await wire.put('keyCapabilities', device.deviceId, cap);
      const challenge = await issuePrivateCalendarKeyChallenge(crypto, kem, current, main, device, cap);
      await wire.put('keyChallenges', device.deviceId, challenge, current.digest);
      const receipt = await answerPrivateCalendarKeyChallenge(crypto, kem, seed, current, device, cap, challenge);
      confirmations.push(receipt);
      if (device === main) await wire.put('keyConfirmations', device.deviceId, receipt, current.digest);
    } finally { seed.fill(0); }
  }
  const rotate = keyConfirmations => advancePrivateCalendarAuthority(current, {mainDeviceId: main.deviceId, keyVersion: 2, devices: [main, peer], keyConfirmations}, main);
  const next = rotate(confirmations);
  await assert.rejects(write(isolated, next), {code: 'private-calendar/conflict'});
  const {signature: oldSignature, ...fake} = {...confirmations[1], response: '01'.repeat(32)};
  const otherReceipt = {...fake, signature: signSharedDocument({suite:'liflow-private-calendar-xwing-confirmation-v1', ...current.anchor, ...fake}, peer)};
  const forged = rotate([confirmations[0], otherReceipt]);
  await wire.put('keyConfirmations', peer.deviceId, confirmations[1], current.digest);
  await assert.rejects(write(isolated, forged), {code: 'private-calendar/conflict'});
  await assert.rejects(write(production, next), {code: 'private-calendar/conflict'});
  // Staging proofs and opting in a different UID must never activate this account.
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'privateCalendars', uid + '-other', 'keyEnrollmentControl', 'policy'), { enabled: true, activate: true }));
  await assert.rejects(write(isolated, next), { code: 'private-calendar/conflict' });
  await assert.rejects(setDoc(doc(firestore, 'privateCalendars', uid, 'keyEnrollmentControl', 'policy'), { enabled: true, activate: true }), { code: 'permission-denied' });
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'privateCalendars', uid, 'keyEnrollmentControl', 'policy'), { enabled: true, activate: true }));
  await assert.rejects(write(production, next), { code: 'private-calendar/conflict' });
  const accepted = await write(isolated, next);
  assert.equal(accepted.head.authorityDigest, next.digest);
  assert.equal(accepted.head.keyVersion, 2);
  assert.equal((await write(production, next)).head.authorityDigest, next.digest, 'already committed fixture state remains recoverable');
});

test('private device settings connect and reapprove a new X-Wing recipient through the real Firestore SDK, authenticated HTTP exchange and one-use authority commit', async t => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? '', /^127\.0\.0\.1:\d+$/u);
  const projectId = 'demo-liflow-sharing', uid = 'private-pairing-' + randomUUID();
  let clockOffset = 0, withdrawBeforeCommit = false;
  const service = privateCalendarAuthorityFixture(projectId, { allowHybridActivation: true, now: () => Date.now() + clockOffset });
  const env = await initializeTestEnvironment({ projectId, firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') } });
  const post = await localApi(t, service, uid);
  t.after(async () => { await Promise.all([service.close(), env.cleanup()]); });
  await configureSharingPreview(env);
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'privateCalendars', uid, 'keyEnrollmentControl', 'policy'), { enabled: true }));
  const kem = { publicKey: seed => xwing.getPublicKey(seed),
    encapsulate(key) { const { cipherText, sharedSecret } = xwing.encapsulate(key); try { return Uint8Array.from([...cipherText, ...sharedSecret]); } finally { sharedSecret.fill(0); } },
    decapsulate: (ciphertext, seed) => xwing.decapsulate(ciphertext, seed) };
  const pairingPost = value => post('/v1/private-calendar/pairing', value);
  const syntheticNow = Date.parse('2026-12-07T00:00:00Z');
  const intervals = [{ start: '2026-12-07T04:00:00.000Z', end: '2026-12-07T05:00:00.000Z' }];
  function open(stage) {
    const db = env.authenticatedContext(uid).firestore();
    const store = privateCalendarSetupFixture(t, { userId: uid, receivingKem: () => kem });
    const wire = createPrivateCalendarEnrollmentCloud(db, uid, () => {}, pairingPost);
    const cloud = createPrivateCalendarCloud(db, uid, () => uid, crypto, undefined, async authorityJson => {
      if (withdrawBeforeCommit && JSON.parse(authorityJson).body.schemaVersion === 2) {
        withdrawBeforeCommit = false;
        await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'privateCalendars', uid, 'keyEnrollmentControl', 'policy'), { enabled: true, activate: false }));
      }
      return post('/v1/private-calendar/authority', { authorityJson });
    });
    const enrollment = createPrivateCalendarEnrollment({ kem, crypto, secrets: store.secrets, cloud: wire, stage });
    const session = createPrivateCalendarDeviceSession({ userId: uid, assertOwner() {}, secrets: store.secrets, roots: store.roots,
      intents: store.changes, candidates: store.pairing, outbox: store.keyOutbox, cache: store.cache, cloud, enrollment,
      connections: { crypto, store: store.connections, cloud: createPrivateCalendarConnectionCloud(db, uid, () => uid) } });
    const source = createPrivateCalendarSourceStorage({ ownerUserId: uid, readProtected: store.readProtected, exclusive: store.exclusive, vault: store.vault, assertOwner() {} });
    const authoritySync = createPrivateCalendarAuthoritySync({ userId: uid, secrets: store.secrets, intents: store.changes, cloud });
    const sourceController = createPrivateCalendarSourceController({ userId: uid, secrets: store.secrets, intents: store.changes, source, authoritySync });
    const runtime = createPrivateCalendarRuntime({ userId: uid, assertOwner() {}, secrets: store.secrets, source, cache: store.cache, cloud,
      devices: session, sourceController, crypto, timeZone: () => 'Asia/Tokyo', now: () => syntheticNow,
      async authorizeGoogleSource(subject) { assert.equal(subject, 'fixture-calendar'); },
      async currentGoogleAccount() { return { subject: 'fixture-calendar', label: 'Synthetic calendar' }; },
      async queryGoogle(subject) { assert.equal(subject, 'fixture-calendar'); return intervals; } });
    return { session, db, store, wire, cloud, runtime };
  }
  const a = open('activate'), b = open('read');
  await a.session.initializeFirstDevice();
  assert.equal((await a.session.synchronizeDevices()).keyVersion, 1);
  await a.runtime.connectCurrentSource('fixture-calendar', (await a.session.read()).authorityDigest);
  await a.runtime.refreshData();
  const old = await a.store.secrets.authority(uid);
  const oldCache = await a.cloud.readCache(old);
  assert.ok(oldCache);
  const keyBefore = await a.store.secrets.currentKey(uid, old);
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'privateCalendars', uid, 'keyEnrollmentControl', 'policy'), { enabled: true, activate: true }));
  withdrawBeforeCommit = true;
  assert.equal((await a.session.synchronizeDevices()).keyVersion, 1);
  assert.equal(await a.store.changes.readPending(), null);
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'privateCalendars', uid, 'keyEnrollmentControl', 'policy'), { enabled: true, activate: true }));
  assert.equal((await a.session.synchronizeDevices()).keyVersion, 2);
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'privateCalendars', uid, 'keyEnrollmentControl', 'policy'), { enabled: true, activate: false }));
  const code = await a.session.issueConnectionCode();
  await b.session.connectWithCode(code);
  const request = (await b.store.pairing.read()).request;
  const id = request.body.device.deviceId;
  const cap = request.body.enrollment.capability;
  assert.equal(await a.wire.read('keyCapabilities', id), null);
  await assert.rejects(a.wire.put('keyCapabilities', id, cap), { code: 'permission-denied' });
  const stageId = request.body.authorityDigest + '_' + id;
  const path = ['privateCalendars', uid, 'pairingEnrollments', stageId];
  await assert.rejects(setDoc(doc(b.db, ...path), { schemaVersion: 1 }), { code: 'permission-denied' });
  await assert.rejects(getDocFromServer(doc(env.authenticatedContext('different-owner').firestore(), ...path)), { code: 'permission-denied' });
  assert.equal((await a.session.synchronizeDevices()).devices.length, 1);
  const initial = await b.wire.readPairing(request);
  assert.ok(initial.challenge && !initial.receipt);
  await b.session.synchronizeDevices();
  const answered = await b.wire.readPairing(request);
  assert.ok(answered.receipt);
  assert.equal(await a.wire.read('keyCapabilities', id), null);
  clockOffset = 11 * 60_000;
  await assert.rejects(pairingPost({ request, receipt: answered.receipt }), { code: 'private-calendar/conflict' });
  const before = await a.store.secrets.authority(uid);
  const signer = await a.store.secrets.identity(uid);
  const next = advancePrivateCalendarAuthority(before, { devices: [...before.signed.body.devices, request.body.device],
    mainDeviceId: signer.deviceId, keyVersion: before.signed.body.keyVersion, keyConfirmations: [...before.signed.body.keyConfirmations, answered.receipt] }, signer);
  await assert.rejects(post('/v1/private-calendar/authority', { authorityJson: canonicalJson(next.signed) }), { code: 'private-calendar/conflict' });
  await assert.rejects(a.session.synchronizeDevices());
  assert.equal(await a.store.changes.readPending(), null);
  clockOffset = 0;
  const paired = await a.session.synchronizeDevices();
  assert.equal(paired.devices.length, 2);
  assert.equal((await b.session.synchronizeDevices()).keyReady, true);
  assert.deepEqual(await b.wire.read('keyCapabilities', id), cap);
  assert.equal(await b.wire.readPairing(request), null);
  await assert.rejects(pairingPost({ request, challenge: initial.challenge }), { code: 'private-calendar/conflict' });
  const active = await b.store.secrets.authority(uid);
  const key = await b.store.secrets.currentKey(uid, active);
  assert.deepEqual(key, await a.store.secrets.currentKey(uid, active));
  const retained = JSON.parse(await a.store.vault.getItem('private-calendar-state:' + uid)).keys;
  const priorKey = Uint8Array.from(Buffer.from(retained.find(row => row.keyVersion === 1).value, 'hex'));
  assert.deepEqual(priorKey, keyBefore);
  assert.deepEqual((await openPrivateCalendarCache(crypto, oldCache, { authority: old, accountKey: priorKey, calendarBinding: privateCalendarSourceBinding(old) })).intervals, intervals);
  const newKeys = JSON.parse(await b.store.vault.getItem('private-calendar-state:' + uid)).keys;
  assert.deepEqual(newKeys.map(row => row.keyVersion), [2]);
  assert.equal((await b.runtime.refreshData()).kind, 'missing');
  await a.runtime.refreshData();
  assert.equal((await b.runtime.refreshData()).kind, 'received');
  assert.deepEqual((await b.runtime.readForPlan()).cache.intervals, intervals);
  keyBefore.fill(0); priorKey.fill(0);
  const removed = await a.session.revokeDevice(id, paired.authorityDigest);
  assert.equal((await b.session.synchronizeDevices()).phase, 'revoked');
  const manual = (await b.session.prepareConfirmedReference(removed.reference)).request;
  assert.equal(manual.body.enrollment.connectionId, null);
  await assert.rejects(pairingPost({ request: manual, challenge: initial.challenge }), { code: 'private-calendar/conflict' });
  await a.session.approveConfirmedRequest(manual);
  await b.session.acceptApproval();
  await a.session.approveConfirmedRequest(manual);
  assert.equal((await b.session.acceptApproval()).keyReady, true);
  const restored = await b.store.secrets.authority(uid);
  assert.notDeepEqual(await b.store.secrets.currentKey(uid, restored), key);
  assert.equal(restored.signed.body.schemaVersion, 2);
  const c = open('read');
  const stopOwner = a.session.observeConnections(), stopJoining = c.session.observeConnections();
  try {
    await c.session.connectWithCode(await a.session.issueConnectionCode());
    const end = Date.now() + 12_000;
    while ((!(await c.session.read()).keyReady || (await c.store.connections.read()).state.joining) && Date.now() < end) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal((await c.session.read()).keyReady, true, 'foreground listeners complete the exchange after the code is pasted');
    assert.equal((await c.store.connections.read()).state.joining, null);
  } finally { stopOwner(); stopJoining(); }
  key.fill(0);
});
