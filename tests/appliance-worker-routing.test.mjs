import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createCipheriv, encapsulate, generateKeyPairSync, randomUUID } from 'node:crypto';
import test from 'node:test';
import { expand, extract } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { createFirestoreUsageStore } from '../server/appliance-care-api/src/firestore-usage-store.mjs';
import { runAnalysisQueueBatch } from '../server/appliance-care-api/src/analysis-queue-worker.mjs';
import { createHostedAnalysisProviders, runHostedAnalysisDispatcher } from '../server/appliance-care-api/src/analysis-worker-routing.mjs';
import { deriveManualAead } from '../server/appliance-care-api/src/manual-hpke.mjs';
import { MANUAL_HEADER_BYTES, manualHpkeInfo, manualUploadAad } from '../server/appliance-care-api/src/manual-upload-contract.mjs';
import { encryptedManualRequestKey, readManualUploadPrivateKeys } from '../server/appliance-care-api/src/manual-upload-server.mjs';
import { publicJobId, publicKey } from '../server/appliance-care-api/src/public-access.mjs';
import { decodeUploadedManual } from '../server/appliance-care-api/src/uploaded-manual.mjs';
import { publicStoreFixture } from './helpers/appliance-public-store.mjs';
import { syntheticManual } from './helpers/synthetic-pdf.mjs';

function fixture() {
  let clock = Date.parse('2026-11-30T03:10:00Z');
  const now = () => clock;
  const { firestore } = publicStoreFixture({ now });
  const { publicKey: recipient, privateKey } = generateKeyPairSync('x25519');
  const keyId = publicKey(recipient.export({ format: 'raw-public' }));
  const privateKeys = readManualUploadPrivateKeys({ APPLIANCE_CARE_UPLOAD_PRIVATE_KEYS: JSON.stringify([
    privateKey.export({ format: 'raw-private' }).toString('hex'),
  ]) });
  const storage = new Map();
  const analysisInputStore = {
    identity: 'synthetic-supabase',
    async put(bytes) {
      const name = randomUUID();
      storage.set(name, Buffer.from(bytes));
      return name;
    },
    async read(name) { return storage.get(name); },
    async remove(name) { storage.delete(name); },
  };
  const gateway = createFirestoreUsageStore({ firestore, now, hostedAnalysis: true, analysisInputStore });
  const worker = createFirestoreUsageStore({ firestore, now, analysisInputStore, manualUploadPrivateKeys: privateKeys });
  const dispatcher = () => createFirestoreUsageStore({ firestore, now, hostedAnalysis: true, analysisInputStore, dispatchKeyIds: [keyId] });
  const tickets = { northflank: [], modal: [] };
  const providerResult = { northflank: { status: 'accepted', id: 'fake-1' }, modal: { status: 'accepted', id: 'fc-fake' } };
  const controls = { available: 'available', concluded: false };
  const host = provider => ({ async start(ticket) {
    tickets[provider].push(ticket);
    return providerResult[provider];
  } });
  const tick = (overrides = {}) => runHostedAnalysisDispatcher({ store: dispatcher(),
    northflank: { ...host('northflank'), availability: async () => controls.available, isConcluded: async () => controls.concluded },
    modal: host('modal'), now, monitor() {}, ...overrides });
  const manual = decodeUploadedManual(syntheticManual());
  const kdf = { extract: (salt, data) => extract(sha256, data, salt), expand: (key, info, count) => expand(sha256, key, info, count) };
  function input(label) {
    const principal = { uid: `synthetic-hosted-${label}`, anonymous: false, deviceId: publicKey(`device-${label}`),
      installationId: 'synthetic-installation-2026', authTimeMs: now() - 1000 };
    const idempotencyKey = `synthetic-hosted-admission-${label}`;
    const identity = { identifyFromManual: true };
    const requestKey = encryptedManualRequestKey(principal.uid, { ...identity, manual });
    const { sharedKey, ciphertext: enc } = encapsulate(recipient);
    const header = Buffer.alloc(MANUAL_HEADER_BYTES);
    Buffer.from(keyId, 'hex').copy(header);
    enc.copy(header, 32);
    Buffer.from(requestKey.split(':')[1], 'hex').copy(header, 64);
    const metadata = Buffer.from(JSON.stringify(identity));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(metadata.length);
    const { key, nonce } = deriveManualAead(sharedKey, manualHpkeInfo(), kdf);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(manualUploadAad(publicJobId(principal, idempotencyKey), header));
    return { principal, requestKey, idempotencyKey,
      encryptedInput: Buffer.concat([header, cipher.update(length), cipher.update(metadata), cipher.update(manual.bytes), cipher.final(), cipher.getAuthTag()]) };
  }
  return { now, advance: delta => { clock += delta; }, gateway, dispatcher, worker, storage, tickets, providerResult, controls, tick, input, manual };
}

test('hosted admissions require dispatcher readiness, run one Northflank job, and fence each Modal spawn and worker', async () => {
  const f = fixture();
  const first = f.input('first');
  await f.worker.heartbeatAnalysisWorker();
  await assert.rejects(f.gateway.admit(first), error => error.code === 'ANALYSIS_WORKER_UNAVAILABLE');
  assert.equal(f.storage.size, 0);
  await f.tick();
  const receipts = [await f.gateway.admit(first), await f.gateway.admit(f.input('second'))];
  assert.deepEqual(await f.worker.listAnalysisWork(), []);
  assert.equal(await f.worker.claimAnalysis(receipts[0].jobId), null);
  await Promise.all([f.tick(), f.tick(), f.tick()]);
  assert.deepEqual([f.tickets.northflank.length, f.tickets.modal.length], [1, 1]);

  const [ticket] = f.tickets.northflank;
  assert.equal(await f.worker.takeHostedAnalysisDispatch(ticket, 'modal'), null);
  const claims = await Promise.all([f.worker.takeHostedAnalysisDispatch(ticket, 'northflank'), f.worker.takeHostedAnalysisDispatch(ticket, 'northflank')]);
  const [claim] = claims.filter(Boolean);
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(claim.jobId, receipts[0].jobId);
  const [modalTicket] = f.tickets.modal;
  assert.equal(await f.worker.takeHostedAnalysisDispatch(modalTicket, 'modal'), null);
  const spawns = await Promise.all([f.worker.takeHostedModalSubmission(modalTicket), f.worker.takeHostedModalSubmission(modalTicket)]);
  assert.equal(spawns.filter(Boolean).length, 1);
  assert.equal((await f.worker.takeHostedAnalysisDispatch(modalTicket, 'modal')).jobId, receipts[1].jobId);
  assert.equal(await f.worker.takeHostedAnalysisDispatch(modalTicket, 'modal'), null);

  let paid = 0;
  const result = { status: 'verified', synthetic: true };
  const work = await runAnalysisQueueBatch({ store: f.worker, hostedDispatch: claim, now: f.now,
    authorize: async uid => assert.equal(uid, first.principal.uid), createDependencies: (_signal, deadline) => deadline,
    async analyze(request, { deadlineAt, onInputAccepted }) {
      paid++;
      assert.equal(request.manual.reference, f.manual.reference);
      assert.equal(deadlineAt, receipts[0].deadlineAt);
      assert.equal(f.storage.size, 2);
      onInputAccepted();
      assert.equal(f.storage.size, 1);
      return result;
    }, monitor() {} });
  assert.equal(work.settled, 1);
  assert.equal(paid, 1, JSON.stringify(await f.gateway.read(first.principal, claim.jobId)));
  assert.deepEqual((await f.gateway.read(first.principal, claim.jobId)).result, result);
  await f.worker.finishHostedAnalysisWorker(claim);

  f.controls.available = 'busy';
  await f.gateway.admit(f.input('still-busy'));
  await f.tick();
  assert.deepEqual([f.tickets.northflank.length, f.tickets.modal.length], [1, 2]);
  f.controls.concluded = true;
  f.controls.available = 'available';
  await f.gateway.admit(f.input('free-again'));
  await f.tick();
  assert.deepEqual([f.tickets.northflank.length, f.tickets.modal.length], [2, 2]);
});

test('dispatcher shutdown drains an already reserved ticket and leaves other jobs for the next run', async () => {
  for (const provider of ['northflank', 'modal']) {
    const f = fixture();
    f.controls.available = provider === 'northflank' ? 'available' : 'busy';
    await f.tick();
    const receipt = await f.gateway.admit(f.input('reserved'));
    const controller = new AbortController();
    const store = f.dispatcher();
    const reserve = store.reserveHostedAnalysisDispatch.bind(store);
    store.reserveHostedAnalysisDispatch = async (...args) => {
      const dispatch = await reserve(...args);
      controller.abort();
      return dispatch;
    };

    await f.tick({ store, signal: controller.signal });
    assert.equal(f.tickets[provider].length, 1, provider);
    const [ticket] = f.tickets[provider];
    if (provider === 'modal') assert.equal(await f.worker.takeHostedModalSubmission(ticket), true);
    assert.equal((await f.worker.takeHostedAnalysisDispatch(ticket, provider)).jobId, receipt.jobId);

    await f.gateway.admit(f.input('following'));
    await f.tick({ signal: controller.signal });
    assert.equal(f.tickets.modal.length + f.tickets.northflank.length, 1);
    await f.tick();
    assert.equal(f.tickets.modal.length + f.tickets.northflank.length, 2);
  }
});

test('a lost Northflank reply never retries the same job and expiry still refunds and deletes its encrypted input', async () => {
  const f = fixture();
  await f.tick();
  const first = f.input('unknown');
  const receipt = await f.gateway.admit(first);
  f.providerResult.northflank = { status: 'uncertain' };
  await f.tick();
  await f.tick();
  assert.deepEqual([f.tickets.northflank.length, f.tickets.modal.length], [1, 0]);
  assert.equal(await f.gateway.claimAnalysis(receipt.jobId), null);
  const [ticket] = f.tickets.northflank;
  const unrelated = f.input('unrelated');
  await f.gateway.admit(unrelated);
  await f.tick();
  assert.deepEqual([f.tickets.northflank.length, f.tickets.modal.length], [1, 1]);

  f.advance(receipt.deadlineAt - f.now());
  assert.equal(await f.worker.takeHostedAnalysisDispatch(ticket, 'northflank'), null);
  const cleanup = await runAnalysisQueueBatch({ store: f.dispatcher(), now: f.now, settlementOnly: true });
  assert.equal(cleanup.settled, 2);
  assert.equal(f.storage.size, 0);
  assert.equal((await f.gateway.usage(first.principal)).used, 0);
  assert.equal((await f.dispatcher().getNorthflankAnalysisSlot()).ticket, ticket);

  f.advance(30_000);
  f.controls.available = 'busy';
  await f.tick();
  await f.gateway.admit(f.input('provider-still-busy'));
  await f.tick();
  assert.deepEqual([f.tickets.northflank.length, f.tickets.modal.length], [1, 2]);
  assert.equal((await f.dispatcher().getNorthflankAnalysisSlot()).ticket, ticket);

  f.controls.available = 'available';
  await f.gateway.admit(f.input('after-expiry'));
  await f.tick();
  assert.deepEqual([f.tickets.northflank.length, f.tickets.modal.length], [2, 2]);
  assert.notEqual((await f.dispatcher().getNorthflankAnalysisSlot()).ticket, ticket);
});

test('Northflank refusal immediately switches the same queued job to Modal and fences the retired ticket', async () => {
  const f = fixture();
  await f.tick();
  await f.gateway.admit(f.input('refused'));
  f.providerResult.northflank = { status: 'rejected' };
  await f.tick();
  await f.tick();
  assert.deepEqual([f.tickets.northflank.length, f.tickets.modal.length], [1, 1]);
  assert.equal(await f.dispatcher().getNorthflankAnalysisSlot(), undefined);
  assert.equal(await f.worker.takeHostedAnalysisDispatch(f.tickets.northflank[0], 'northflank'), null);
  assert.equal(await f.worker.takeHostedModalSubmission(f.tickets.modal[0]), true);
});

test('a resumed Modal-only PDF dispatch skips the primary slot and its availability wait', async () => {
  const f = fixture();
  await f.tick();
  const job = await f.gateway.admit(f.input('resume-fallback'));
  const store = f.dispatcher();
  const rejected = await store.reserveHostedAnalysisDispatch(job.jobId, 'northflank');
  await store.recordHostedAnalysisSubmission(rejected, { status: 'rejected' });

  const before = f.now();
  let slotReads = 0;
  let availabilityChecks = 0;
  await f.tick({
    store: { ...store, getNorthflankAnalysisSlot: () => { slotReads++; return store.getNorthflankAnalysisSlot(); } },
    northflank: { availability: async () => { availabilityChecks++; f.advance(8000); return 'unavailable'; } },
  });
  assert.deepEqual({ slotReads, availabilityChecks, waitedMs: f.now() - before },
    { slotReads: 0, availabilityChecks: 0, waitedMs: 0 });
  assert.deepEqual([f.tickets.northflank.length, f.tickets.modal.length], [0, 1]);
  assert.equal(await f.worker.takeHostedAnalysisDispatch(rejected.ticket, 'northflank'), null);
  assert.equal(await f.worker.takeHostedModalSubmission(f.tickets.modal[0]), true);
  assert.equal((await f.worker.takeHostedAnalysisDispatch(f.tickets.modal[0], 'modal')).jobId, job.jobId);
});

test('a terminal Northflank run that never took its ticket falls back even without another queued PDF', async () => {
  const f = fixture();
  await f.tick();
  const job = await f.gateway.admit(f.input('ended-before-start'));
  await f.tick();
  const [ticket] = f.tickets.northflank;
  await f.tick();
  assert.deepEqual([f.tickets.northflank.length, f.tickets.modal.length], [1, 0]);

  f.controls.concluded = true;
  await Promise.all([f.tick(), f.tick()]);
  assert.deepEqual([f.tickets.northflank.length, f.tickets.modal.length], [1, 1]);
  const [modalTicket] = f.tickets.modal;
  assert.equal(await f.worker.takeHostedAnalysisDispatch(ticket, 'northflank'), null);
  assert.equal(await f.worker.takeHostedModalSubmission(modalTicket), true);
  assert.equal((await f.worker.takeHostedAnalysisDispatch(modalTicket, 'modal')).jobId, job.jobId);
});

test('a definite fallback refusal settles the unused admission and deletes its encrypted PDF before deadline', async () => {
  const f = fixture();
  await f.tick();
  const input = f.input('modal-refused');
  const job = await f.gateway.admit(input);
  f.controls.available = 'unavailable';
  f.providerResult.modal = { status: 'rejected' };
  await f.tick();
  assert.equal(f.tickets.modal.length, 1);
  assert.equal(await f.worker.takeHostedModalSubmission(f.tickets.modal[0]), false);
  assert.equal((await runAnalysisQueueBatch({ store: f.dispatcher(), now: f.now, settlementOnly: true })).settled, 1);
  assert.ok(f.now() < job.deadlineAt);
  assert.equal((await f.gateway.read(input.principal, job.jobId)).done, true);
  assert.equal((await f.gateway.usage(input.principal)).used, 0);
  assert.equal(f.storage.size, 0);
});

test('completed worker and idle Northflank history restore the primary slot after a lost dispatch receipt', async () => {
  const f = fixture();
  await f.tick();
  await f.gateway.admit(f.input('lost-receipt'));
  f.providerResult.northflank = { status: 'uncertain' };
  await f.tick();
  const [ticket] = f.tickets.northflank;
  const claim = await f.worker.takeHostedAnalysisDispatch(ticket, 'northflank');
  await f.worker.finishHostedAnalysisWorker(claim);

  f.controls.available = 'busy';
  await f.gateway.admit(f.input('closing-run'));
  await f.tick();
  assert.deepEqual([f.tickets.northflank.length, f.tickets.modal.length], [1, 1]);
  f.controls.available = 'available';
  await f.gateway.admit(f.input('closed-run'));
  await f.tick();
  assert.deepEqual([f.tickets.northflank.length, f.tickets.modal.length], [2, 1]);
});

test('provider run contracts submit only the random ticket and distinguish preflight failures from uncertain POSTs', async () => {
  const requests = [];
  let reply;
  const { northflank, modal } = createHostedAnalysisProviders({ APPLIANCE_CARE_NORTHFLANK_TEAM: 'example-team',
    APPLIANCE_CARE_NORTHFLANK_PROJECT: 'example-project', APPLIANCE_CARE_NORTHFLANK_JOB: 'analysis-worker',
    APPLIANCE_CARE_NORTHFLANK_TOKEN: 'fake-token', APPLIANCE_CARE_MODAL_DISPATCH_URL: 'https://example-dispatch.modal.run',
    APPLIANCE_CARE_MODAL_PROXY_KEY: 'wk-fake-key', APPLIANCE_CARE_MODAL_PROXY_SECRET: 'ws-fake-secret' }, async (url, options) => {
    requests.push({ url, ...options });
    return reply();
  });
  const ticket = randomUUID();
  const json = data => Response.json(data);
  reply = () => json({ data: { runs: [] }, pagination: { hasNextPage: false } });
  assert.equal(await northflank.availability(), 'available');
  reply = () => json({ data: { runs: [{ active: 1, concluded: false, status: 'RUNNING' }] }, pagination: { hasNextPage: false } });
  assert.equal(await northflank.availability(), 'busy');
  reply = () => new Response(null, { status: 503 });
  assert.equal(await northflank.availability(), 'unavailable');
  assert.deepEqual(await northflank.start(ticket), { status: 'uncertain' });
  reply = () => { throw new Error('synthetic lost reply'); };
  assert.deepEqual(await northflank.start(ticket), { status: 'uncertain' });
  reply = () => new Response(null, { status: 429 });
  assert.deepEqual(await northflank.start(ticket), { status: 'rejected' });
  reply = () => json({ data: { id: 'test-run' } });
  assert.deepEqual(await northflank.start(ticket), { status: 'accepted', id: 'test-run' });
  const northflankPost = requests.at(-1);
  assert.deepEqual(JSON.parse(northflankPost.body), { runtimeEnvironment: { 'liflow-dispatch-ticket': ticket } });
  assert.equal(northflankPost.url, 'https://api.northflank.com/v1/teams/example-team/projects/example-project/jobs/analysis-worker/runs');
  assert.equal(northflankPost.redirect, 'error');
  reply = () => json({ data: { id: 'test-run', active: 0, status: 'SUCCESS', concluded: true } });
  assert.equal(await northflank.isConcluded('test-run'), true);
  assert.equal(await northflank.isConcluded('different-run'), false);
  reply = () => json({ call_id: 'fc-test' });
  assert.deepEqual(await modal.start(ticket), { status: 'accepted', id: 'fc-test' });
  assert.deepEqual(JSON.parse(requests.at(-1).body), { ticket });
  assert.equal(requests.at(-1).headers['Modal-Key'], 'wk-fake-key');
  reply = () => json({ accepted: true });
  assert.deepEqual(await modal.start(ticket), { status: 'uncertain' });
});
