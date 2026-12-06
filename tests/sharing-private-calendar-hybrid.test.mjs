import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { sharingTestCrypto as crypto } from './helpers/sharing-crypto.mjs';
import { privateCalendarSetupFixture } from './helpers/private-calendar-setup.mjs';
import { privateCalendarMemoryCloud } from './helpers/private-calendar-cloud.mjs';
import { createPrivateCalendarDeviceSession } from '../src/features/sharing/private-calendar/device-session.ts';
import { createPrivateCalendarEnrollment } from '../src/features/sharing/private-calendar/key-enrollment.ts';
import { advancePrivateCalendarAuthority, createPrivateCalendarRoot, verifyPrivateCalendarRoot, verifyPrivateCalendarAuthorityUpdate } from '../src/features/sharing/private-calendar/authority.ts';
import { issuePrivateCalendarKeyChallenge, answerPrivateCalendarKeyChallenge } from '../src/features/sharing/private-calendar/hybrid-readiness.ts';
import { verifyPrivateCalendarKeyConfirmation } from '../src/features/sharing/private-calendar/key-challenge.ts';
import { verifyPrivateCalendarWrappedKey, unwrapPrivateCalendarKey, wrapPrivateCalendarKey } from '../src/features/sharing/private-calendar/key-envelope.ts';
import { createDeviceIdentity, sharedDocumentDigest, signSharedDocument } from '../src/features/sharing/crypto.ts';
import { createXWingDeviceCapability } from '../src/features/sharing/xwing-device-capability.ts';
import { sealPrivateCalendarCache, openPrivateCalendarCache } from '../src/features/sharing/private-calendar/cache-crypto.ts';
import { canonicalJson } from '../src/features/sharing/operations.ts';

const kem = {
  async publicKey(seed) { return xwing.getPublicKey(seed); },
  async encapsulate(publicKey) {
    const { cipherText, sharedSecret } = xwing.encapsulate(publicKey);
    try { return Uint8Array.from([...cipherText, ...sharedSecret]); } finally { sharedSecret.fill(0); }
  },
  async decapsulate(ciphertext, seed) { return xwing.decapsulate(ciphertext, seed); },
};
const uid = 'private-hybrid-synthetic';
function fixture(t) {
  const transport = privateCalendarMemoryCloud();
  const records = new Map();
  let enabled = false;
  const offers = new Map();
  const commit = transport.cloud.commitAuthority;
  transport.cloud.commitAuthority = async (previous, next) => {
    const result = await commit(previous, next);
    for (const [key, offer] of offers) {
      const device = offer.request.body.device.deviceId;
      if (next.signed.body.keyConfirmations?.some(row => row.deviceId === device && row.challengeDigest === sharedDocumentDigest(offer.challenge))) {
        records.set(['keyCapabilities', device, undefined].join(':'), offer.request.body.enrollment.capability);
        offers.delete(key);
      }
    }
    return result;
  };
  const enrollmentCloud = {
    watchPairing() { return () => {}; },
    async readPairing(request) { return structuredClone(offers.get(sharedDocumentDigest(request)) ?? null); },
    async exchangePairing({ request, challenge, receipt }) {
      const key = sharedDocumentDigest(request);
      if (challenge && !offers.has(key)) offers.set(key, { request, challenge, receipt: null });
      if (receipt) offers.get(key).receipt = receipt;
    },
    async policy() { return { enabled, activate: enabled }; },
    watch() { return () => {}; },
    async read(kind, id, digest) { return structuredClone(records.get([kind, id, digest].join(':')) ?? null); },
    async put(kind, id, value, digest) {
      const address = [kind, id, digest].join(':');
      if (!records.has(address)) records.set(address, structuredClone(value));
      return structuredClone(records.get(address));
    },
  };
  function open(storage, stage) {
    const enrollment = stage && createPrivateCalendarEnrollment({ kem, crypto, secrets: storage.secrets, cloud: enrollmentCloud, stage });
    return createPrivateCalendarDeviceSession({ userId: uid, assertOwner: () => assert.equal(storage.state.currentUser, uid),
      secrets: storage.secrets, roots: storage.roots, intents: storage.changes, candidates: storage.pairing,
      outbox: storage.keyOutbox, cache: storage.cache, cloud: transport.cloud, enrollment,
      connections: { crypto, store: storage.connections, cloud: transport.connectionCloud } });
  }
  const device = () => privateCalendarSetupFixture(t, { userId: uid, receivingKem: () => kem });
  return { ...transport, records, open, device, enroll() { enabled = true; } };
}
async function pair(owner, peer) {
  const view = await owner.read();
  const candidate = await peer.prepareConfirmedReference(view.reference);
  await owner.approveConfirmedRequest(candidate.request);
  return peer.acceptApproval();
}

test('private device settings retain old keys and data while mixed, then rotate a fresh hybrid-only generation after every device decrypts the issuer challenge', async t => {
  const f = fixture(t);
  const a = f.device(), b = f.device();
  const owner = f.open(a, 'activate'), legacy = f.open(b);
  await owner.initializeFirstDevice(); await pair(owner, legacy);
  await owner.synchronizeDevices();
  assert.equal(f.records.size, 0, 'no enrollments without the independent UID canary policy');
  const old = await a.secrets.authority(uid);
  const legacyVault = await a.vault.getItem('private-calendar-state:' + uid);
  const firstKey = await a.secrets.currentKey(uid, old);
  const main = await a.secrets.identity(uid), recipient = await b.secrets.identity(uid);
  const cache = { ownerUserId: uid, accountGeneration: old.anchor.accountGeneration, mainDeviceId: main.deviceId, mainRevision: old.signed.body.revision,
    calendarBinding: 'synthetic-calendar', timeZone: 'Asia/Tokyo', fetchedAt: '2026-10-28T00:00:00.000Z',
    coverage: { start: '2026-10-28T00:00:00.000Z', end: '2026-11-28T00:00:00.000Z' },
    intervals: [{ start: '2026-10-28T01:00:00.000Z', end: '2026-10-28T02:00:00.000Z' }] };
  const archived = await sealPrivateCalendarCache(crypto, { cache, authority: old, calendarBinding: cache.calendarBinding, accountKey: firstKey, mainDevice: main, sequence: 1 });
  f.enroll(); await owner.synchronizeDevices();
  assert.equal(await a.vault.getItem('private-calendar-state:' + uid), legacyVault);
  assert.equal((await legacy.synchronizeDevices()).authorityDigest, old.digest);
  const peer = f.open(b, 'enroll');
  await peer.synchronizeDevices(); await owner.synchronizeDevices();
  assert.equal(f.history.length, 2, 'publishing keys without returning the challenge cannot cut over');
  await peer.synchronizeDevices();
  f.flags.controlReplyLost = true;
  await assert.rejects(owner.synchronizeDevices(), /lost approval/);
  const restarted = f.open(a, 'read');
  await restarted.synchronizeDevices();
  const active = await a.secrets.authority(uid);
  assert.equal(active.signed.body.schemaVersion, 2);
  assert.equal(active.signed.body.keyVersion, 2);
  await peer.synchronizeDevices();
  const secondKey = await b.secrets.currentKey(uid, active);
  assert.deepEqual(secondKey, await a.secrets.currentKey(uid, active));
  assert.notDeepEqual(secondKey, firstKey);
  const reloaded = JSON.parse(await b.vault.getItem('private-calendar-state:' + uid));
  const oldKey = Uint8Array.from(Buffer.from(reloaded.keys.find(row => row.keyVersion === 1).value, 'hex'));
  const recoveredRoot = verifyPrivateCalendarRoot(f.history[0], reloaded.anchor);
  const oldAuthority = verifyPrivateCalendarAuthorityUpdate(recoveredRoot, f.history[1]);
  assert.deepEqual((await openPrivateCalendarCache(crypto, archived, {authority: oldAuthority, accountKey: oldKey, calendarBinding: cache.calendarBinding})).intervals, cache.intervals);
  const newEnvelope = await f.cloud.readKey(active, recipient.deviceId);
  assert.equal(newEnvelope.body.schemaVersion, 2);
  assert.ok(canonicalJson(newEnvelope).length <= 8_000);
  const legacyEnvelope = await wrapPrivateCalendarKey(crypto, firstKey, old, main, recipient.deviceId);
  assert.throws(() => verifyPrivateCalendarWrappedKey(legacyEnvelope, active, recipient.deviceId));
  assert.throws(() => verifyPrivateCalendarWrappedKey(newEnvelope, old, recipient.deviceId));
  await assert.rejects(wrapPrivateCalendarKey(crypto, secondKey, active, main, recipient.deviceId), /新しい/);
  await assert.rejects(unwrapPrivateCalendarKey(crypto, newEnvelope, active, recipient, {kem, loadSeed: async () => null}), /復元/);
  const downgrade = structuredClone(old.signed);
  Object.assign(downgrade.body, { previousDigest: active.digest, revision: active.signed.body.revision + 1, keyVersion: 3 });
  downgrade.signature = signSharedDocument(downgrade.body, main);
  assert.throws(() => verifyPrivateCalendarAuthorityUpdate(active, downgrade), /戻せません/);
  firstKey.fill(0); secondKey.fill(0); oldKey.fill(0);
});

test('private Calendar requires recoverable per-device keys and fresh issuer challenges for additions after hybrid cutover, including removal and code-based reapproval', async t => {
  const f = fixture(t); f.enroll();
  const a = f.device(), b = f.device();
  const owner = f.open(a, 'activate'); const peer = f.open(b, 'read');
  await owner.initializeFirstDevice(); await owner.synchronizeDevices();
  assert.equal((await owner.read()).keyVersion, 2);
  const code = await owner.issueConnectionCode();
  await peer.connectWithCode(code);
  await owner.synchronizeDevices();
  assert.equal((await owner.read()).devices.length, 1);
  await peer.synchronizeDevices();
  await owner.synchronizeDevices();
  await peer.synchronizeDevices();
  const paired = await owner.read(); assert.equal(paired.devices.length, 2); assert.equal((await peer.read()).keyReady, true);
  const recipient = await b.secrets.identity(uid);
  const active = await b.secrets.authority(uid);
  const retained = await b.secrets.currentKey(uid, active);
  const revoked = await owner.revokeDevice(recipient.deviceId, paired.authorityDigest);
  assert.equal(revoked.keyVersion, 3);
  assert.equal((await peer.synchronizeDevices()).phase, 'revoked');
  const oldProof = active.signed.body.keyConfirmations.find(row => row.deviceId === recipient.deviceId);
  const head = await a.secrets.authority(uid);
  const issuer = await a.secrets.identity(uid);
  assert.throws(() => advancePrivateCalendarAuthority(head, { devices: [...head.signed.body.devices, recipient],
    mainDeviceId: head.signed.body.mainDeviceId, keyVersion: head.signed.body.keyVersion,
    keyConfirmations: [...head.signed.body.keyConfirmations, oldProof] }, issuer), /古く/u);
  const candidate = await peer.prepareConfirmedReference(revoked.reference);
  await owner.approveConfirmedRequest(candidate.request);
  await peer.acceptApproval();
  await owner.approveConfirmedRequest(candidate.request);
  assert.equal((await peer.acceptApproval()).keyReady, true);
  assert.notDeepEqual(await b.secrets.currentKey(uid, await b.secrets.authority(uid)), retained);
  retained.fill(0);
});

test('private Calendar verifies the actual challenge preimage and bounded sixteen-device authority before publication', async () => {
  const identities = await Promise.all(Array.from({ length: 16 }, () => createDeviceIdentity(crypto)));
  const main = identities[0];
  const root = await createPrivateCalendarRoot(crypto, 'a'.repeat(200), main);
  const current = advancePrivateCalendarAuthority(root, { devices: identities, mainDeviceId: main.deviceId, keyVersion: 1 }, main);
  const proofs = [];
  for (const device of identities) {
    const seed = await crypto.randomBytes(32), publicKey = await kem.publicKey(seed);
    const cap = createXWingDeviceCapability('private-calendar', root.anchor.ownerUserId, device, publicKey);
    const challenge = await issuePrivateCalendarKeyChallenge(crypto, kem, current, main, device, cap);
    const receipt = await answerPrivateCalendarKeyChallenge(crypto, kem, seed, current, device, cap, challenge);
    proofs.push(verifyPrivateCalendarKeyConfirmation(receipt, challenge, current, device, cap));
    if (device === main) {
      const { signature: unused, ...bad } = { ...receipt, response: challenge.body.commitment };
      const signature = signSharedDocument({suite: 'liflow-private-calendar-xwing-confirmation-v1', ...current.anchor, ...bad}, device);
      assert.throws(() => verifyPrivateCalendarKeyConfirmation({...bad, signature}, challenge, current, device, cap), /完了/);
      const alteredIssuer = {...challenge.body, issuerDeviceId: identities[1].deviceId};
      const reSigned = {body: alteredIssuer, signature: signSharedDocument(alteredIssuer, identities[1])};
      await assert.rejects(answerPrivateCalendarKeyChallenge(crypto, kem, seed, current, device, cap, reSigned), /端末/u);
      await assert.rejects(issuePrivateCalendarKeyChallenge(crypto, kem, current, identities[1], device, cap), /承認/u);
      await assert.rejects(answerPrivateCalendarKeyChallenge(crypto, kem, new Uint8Array(32), current, device, cap, challenge));
      assert.throws(() => verifyPrivateCalendarKeyConfirmation(receipt, challenge, root, device, cap));
    }
    seed.fill(0);
  }
  const next = advancePrivateCalendarAuthority(current, {devices: identities, mainDeviceId: main.deviceId, keyVersion: 2, keyConfirmations: proofs}, main);
  const json = canonicalJson(next.signed);
  assert.ok(Buffer.byteLength(json) <= 16_000, 'all registered devices fit the existing authority doc');
  assert.ok(Buffer.byteLength(JSON.stringify({authorityJson: json})) <= 256_000, 'fits HTTP transport');
});

test('private Calendar rejects signed same-epoch classical delivery, recipient key substitution and lost seeds without rewriting approved state', async t => {
  const f = fixture(t); f.enroll();
  const a = f.device();
  const owner = f.open(a, 'activate');
  await owner.initializeFirstDevice();
  const old = await a.secrets.authority(uid);
  await owner.synchronizeDevices();
  const current = await a.secrets.authority(uid);
  const identity = await a.secrets.identity(uid);
  const accountKey = await a.secrets.currentKey(uid, current);
  const original = await a.vault.getItem('private-calendar-state:' + uid);
  const cap = f.records.get(['keyCapabilities', identity.deviceId, undefined].join(':'));
  const v1 = await wrapPrivateCalendarKey(crypto, accountKey, old, identity, identity.deviceId);
  const forgedBody = {...v1.body, authorityDigest: current.digest, keyVersion: current.signed.body.keyVersion, revision: current.signed.body.revision};
  const signed = {body: forgedBody, signature: signSharedDocument(forgedBody, identity)};
  assert.throws(() => verifyPrivateCalendarWrappedKey(signed, current, identity.deviceId), /承認世代/u);
  const replacementSeed = await crypto.randomBytes(32);
  const replacement = createXWingDeviceCapability('private-calendar', uid, identity, await kem.publicKey(replacementSeed));
  replacementSeed.fill(0);
  await assert.rejects(wrapPrivateCalendarKey(crypto, accountKey, current, identity, identity.deviceId, {kem, capability: async () => replacement}), /受信鍵/u);
  const correct = await wrapPrivateCalendarKey(crypto, accountKey, current, identity, identity.deviceId, {kem, capability: async () => cap});
  // This imitates only the local secret's loss in a disposable, synthetic protected vault.
  const seedSlot = ['xwing-seed', 'private-calendar', uid, identity.deviceId, sharedDocumentDigest(cap.body)].join(':');
  await a.vault.removeItem(seedSlot);
  const randomCalls = a.state.generations;
  await assert.rejects(a.secrets.receiveCurrentKey(uid, current, correct), /復元/u);
  await assert.rejects(a.secrets.ensureReceivingCapability(uid, cap), /復元/u);
  assert.equal(a.state.generations, randomCalls);
  assert.equal(await a.vault.getItem('private-calendar-state:' + uid), original);
  assert.deepEqual(await a.secrets.currentKey(uid, current), accountKey);
  accountKey.fill(0);
});
