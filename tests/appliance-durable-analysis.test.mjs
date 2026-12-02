import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createCipheriv, createPrivateKey, decapsulate } from 'node:crypto';
import { createRequire } from 'node:module';
import { x25519 } from '@noble/curves/ed25519.js';
import { expand, extract } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import test from 'node:test';
import { publicStoreFixture, syntheticAnalysisQueueKeys } from './helpers/appliance-public-store.mjs';
import { syntheticManual, syntheticPdf } from './helpers/synthetic-pdf.mjs';
import { createFirestoreUsageStore } from '../server/appliance-care-api/src/firestore-usage-store.mjs';
import { analysisRequestKey } from '../server/appliance-care-api/src/analysis-runner.mjs';
import { analyzeUploadedManual, decodeUploadedManual, MAX_MANUAL_BYTES } from '../server/appliance-care-api/src/uploaded-manual.mjs';
import { prepareAnalysisQueueInput, decodeAnalysisQueueInput, readAnalysisQueueKeys } from '../server/appliance-care-api/src/analysis-queue-input.mjs';
import { QueuedAnalysisAuthorizationError, runAnalysisQueueBatch } from '../server/appliance-care-api/src/analysis-queue-worker.mjs';
import { PUBLIC_API_POLICY, publicKey } from '../server/appliance-care-api/src/public-access.mjs';
import { deriveManualAead, deriveManualKemSecret } from '../server/appliance-care-api/src/manual-hpke.mjs';
import { createPublicAnalysisDependencies } from '../server/appliance-care-api/src/public-analysis.mjs';
import { OpenAIResponsesClient } from '../server/appliance-care-api/src/openai-responses-client.mjs';
import { MANUAL_REREAD_NAME } from '../server/appliance-care-api/src/manual-reread.mjs';
import { citedPage, MANUAL_SOURCE_REVIEW_NAME } from '../server/appliance-care-api/src/manual-source-review.mjs';
import { MANUAL_REGION_REVIEW_NAME, MANUAL_REGION_SELECTION_NAME } from '../server/appliance-care-api/src/manual-region-review.mjs';
import { MANUAL_ROW_READ_NAME, MANUAL_ROW_REVIEW_NAME } from '../server/appliance-care-api/src/manual-row-review.mjs';
import { MIN_MANUAL_UPLOAD_BYTES } from '../server/appliance-care-api/src/manual-upload-contract.mjs';
import { analysisInputRetentionMs, createSupabaseAnalysisInputStore } from '../server/appliance-care-api/src/supabase-analysis-input.mjs';

test('manual upload HPKE matches the RFC 9180 X25519 AES-256-GCM reference vector', () => {
  // CFRG HPKE test-vectors.json, base mode 0, KEM 32, KDF 1, AEAD 2, first message.
  const hex = value => Buffer.from(value, 'hex');
  const ephemeral = hex('179d4b53b6365c45b600c4163b61d95cbc2f4d9e36f1695558dce265ab8bab11');
  const recipient = hex('430f4b9859665145a6b1ba274024487bd66f03a2dd577d7753c68d7d7d00c00c');
  const recipientPrivate = createPrivateKey({ key: hex('497b4502664cfea5d5af0b39934dac72242a74f8480451e1aee7d6a53320333d'),
    format: 'raw-private', asymmetricKeyType: 'x25519' });
  const kdf = { extract: (salt, data) => extract(sha256, data, salt), expand: (key, info, count) => expand(sha256, key, info, count) };
  const enc = x25519.getPublicKey(ephemeral);
  assert.equal(Buffer.from(enc).toString('hex'), '6c93e09869df3402d7bf231bf540fadd35cd56be14f97178f0954db94b7fc256');
  const secret = deriveManualKemSecret(x25519.getSharedSecret(ephemeral, recipient), enc, recipient, kdf);
  assert.equal(Buffer.from(secret).toString('hex'), '3101c54c3a4f87439eaac080699ed9bbcc726ffe44e860c0424ccb7e3e2ead7b');
  assert.deepEqual(decapsulate(recipientPrivate, enc), Buffer.from(secret));
  const { key, nonce } = deriveManualAead(secret, hex('4f6465206f6e2061204772656369616e2055726e'), kdf);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(hex('436f756e742d30'));
  const ciphertext = Buffer.concat([cipher.update(hex('4265617574792069732074727574682c20747275746820626561757479')), cipher.final(), cipher.getAuthTag()]);
  assert.equal(ciphertext.toString('hex'), 'e5d84cd531cfb583096e7cfa9641bd3079cf3a91cda813c52deb5f512be9931980a41de125a925cdad859d5b7a');
});

const principal = { uid: 'synthetic-queue-owner', anonymous: false, deviceId: publicKey('synthetic-queue-device'),
  installationId: 'synthetic-installation-0001', authTimeMs: Date.parse('2026-11-05T00:50:00Z') };
const request = { manufacturer: '検査', productName: '合成した製品', modelNumber: 'QA', manual: decodeUploadedManual(syntheticManual()) };
const result = { status: 'verified', synthetic: true };
function fixture() {
  let clock = Date.parse('2026-11-05T01:00:00Z'); const now = () => clock;
  const f = publicStoreFixture({ now }); let calls = 0; const logs = [];
  const store = () => createFirestoreUsageStore({ firestore: f.firestore, now, analysisQueueKeys: f.analysisQueueKeys });
  return { ...f, now, advance: delta => { clock += delta; }, restart: store, logs, calls: () => calls,
    async admit(change = {}) {
      await f.store.heartbeatAnalysisWorker();
      return f.store.admit({ principal, requestKey: analysisRequestKey(request), idempotencyKey: 'synthetic-durable-analysis', analysisRequest: request, ...change });
    },
    work: (change = {}) => runAnalysisQueueBatch({ store: store(), now, authorize: async () => {}, createDependencies: () => ({}),
      analyze: async (value, _deps, progress) => {
        calls++;
        assert.equal(value.manual.reference, request.manual.reference);
        progress('official_manual_analysis');
        return result;
      },
      monitor: event => logs.push(event), ...change }),
  };
}

test('durable AI admission stores the exact uploaded input with its quota transaction and a cold worker alone invokes analysis', async () => {
  const f = fixture(); const receipt = await f.admit();
  assert.equal(f.calls(), 0); assert.equal((await f.store.read(principal, receipt.jobId)).done, false);
  assert.equal((await f.restart().admit({ principal, requestKey: analysisRequestKey(request), idempotencyKey: 'synthetic-durable-analysis', analysisRequest: request })).created, false);
  assert.equal((await f.work()).settled, 1); assert.equal(f.calls(), 1);
  assert.deepEqual((await f.restart().read(principal, receipt.jobId)).result, result);
  assert.equal((await f.store.usage(principal)).used, 1);
  assert.equal([...f.records.keys()].some(path => path.includes('/analysisInputChunks/')), false);
  assert.equal((await f.work()).attempted, 0);
});

test('a definite authorization rejection settles a queued legacy upload without a provider call or monthly charge', async () => {
  const f = fixture();
  const receipt = await f.admit();
  const work = await f.work({ authorize: async () => { throw new QueuedAnalysisAuthorizationError(); } });
  assert.equal(work.settled, 1);
  assert.equal(f.calls(), 0);
  assert.equal((await f.store.read(principal, receipt.jobId)).result.code, 'AUTHENTICATION_REQUIRED');
  assert.equal((await f.store.usage(principal)).used, 0);
  assert.equal([...f.records.keys()].some(path => path.includes('/analysisInputChunks/')), false);
});

test('a paid execution claim deletes the queued PDF and the worker releases decoded bytes before awaiting the provider', async () => {
  const f = fixture();
  const receipt = await f.admit();
  const hasInput = () => [...f.records.keys()].some(path => path.includes('/analysisInputChunks/'));
  assert.equal(hasInput(), true);
  let decoded;
  let decodedBytes;
  let sent = 0;
  const store = { ...f.store, async readAnalysisInput(claim) {
    assert.equal(hasInput(), true);
    decoded = await f.store.readAnalysisInput(claim);
    decodedBytes = decoded.manual.bytes;
    return decoded;
  } };
  const batch = await f.work({ store, analyze: analyzeUploadedManual, createDependencies: () => ({
    async analyzeUploaded(body) {
      sent++;
      assert.equal(hasInput(), false);
      assert.equal(decoded.manual.bytes, undefined);
      assert.equal(decodedBytes.every(byte => byte === 0), true);
      const file = body.input.flatMap(message => message.content).find(part => part.type === 'input_file');
      assert.equal(file.file_data, 'data:application/pdf;base64,' + syntheticManual().base64);
      const waiting = await f.restart().read(principal, receipt.jobId);
      assert.equal(waiting.done, false);
      assert.equal(await f.restart().claimAnalysis(receipt.jobId), null);
      return { value: { tasks: [{ name: '合成した点検', recommendedConditions: [], steps: ['確認する'], tools: [], safetyCautions: [],
        evidence: [{ pageOrSection: '1' }] }] } };
    },
  }) });
  assert.equal(sent, 1);
  assert.equal(batch.settled, 1);
  assert.equal((await f.restart().read(principal, receipt.jobId)).result.status, 'verified');
  assert.equal((await f.store.usage(principal)).used, 1);
});

test('the streamed OpenAI draft acknowledges PDF input before emitting the structured result', async () => {
  const encoder = new TextEncoder();
  let stream;
  const client = new OpenAIResponsesClient({ apiKey: 'synthetic', fetchImpl: async (_url, options) => {
    const request = JSON.parse(options.body);
    assert.equal(request.stream, true);
    assert.equal(request.store, false);
    return new Response(new ReadableStream({ start(controller) { stream = controller; } }), {
      headers: { 'content-type': 'text/event-stream' },
    });
  } });
  let accepted = 0;
  let complete = false;
  let acknowledged;
  const notified = new Promise(resolve => { acknowledged = resolve; });
  const response = client.createStructured({ name: 'synthetic_pdf', schema: {}, input: [], onInputAccepted() {
    accepted++;
    acknowledged();
  } }).then(result => { complete = true; return result; });
  stream.enqueue(encoder.encode('event: response.created\r\ndata: {"type":"response.'));
  stream.enqueue(encoder.encode('created","response":{"id":"synthetic"}}\r\n\r\n'));
  await notified;
  assert.equal(complete, false);
  const done = { type: 'response.completed', response: { output_text: '{"done":true}' } };
  stream.enqueue(encoder.encode(`data: ${JSON.stringify(done)}\n\n`));
  stream.close();
  assert.equal(accepted, 1);
  assert.deepEqual((await response).value, { done: true });
});

test('concurrent Supabase admissions leave only the winning encrypted object and require a compatible worker', async () => {
  const f = publicStoreFixture();
  const keyId = publicKey('synthetic-supabase-worker');
  const requestDigest = publicKey('synthetic-supabase-request');
  const encryptedInput = Buffer.alloc(MIN_MANUAL_UPLOAD_BYTES);
  Buffer.from(keyId, 'hex').copy(encryptedInput);
  Buffer.from(requestDigest, 'hex').copy(encryptedInput, 64);
  const admission = { principal, encryptedInput, requestKey: 'encrypted-manual-v1:' + requestDigest, idempotencyKey: 'supabase-atomic-admission' };
  const blobs = new Map();
  const uploadStarted = Promise.withResolvers();
  const finishUpload = Promise.withResolvers();
  let serial = 0;
  let rejectUpload = false;
  const analysisInputStore = {
    identity: 'synthetic-private-bucket',
    async put(bytes) {
      const name = String(++serial);
      if (rejectUpload) throw new Error('fixture Storage unavailable');
      uploadStarted.resolve();
      await finishUpload.promise;
      blobs.set(name, bytes);
      return name;
    },
    async remove(name) { blobs.delete(name); },
  };
  const policy = { ...PUBLIC_API_POLICY, monthlyLimit: 1, dailyGlobalLimit: 1 };
  const makeStore = options => createFirestoreUsageStore({ firestore: f.firestore, policy, ...options });
  const legacyWorker = makeStore({ manualUploadPrivateKeys: new Map([[keyId, 'fixture only']]) });
  const gateway = () => makeStore({ analysisInputStore });
  await legacyWorker.heartbeatAnalysisWorker();
  await assert.rejects(gateway().admit(admission), error => error.code === 'ANALYSIS_WORKER_UNAVAILABLE');
  assert.equal(blobs.size, 0);
  assert.equal(serial, 0, 'a rejected admission must not reach Storage');
  assert.equal((await gateway().usage(principal)).used, 0);
  const compatible = makeStore({ analysisInputStore, manualUploadPrivateKeys: new Map([[keyId, 'fixture only']]) });
  await compatible.heartbeatAnalysisWorker();
  rejectUpload = true;
  await assert.rejects(gateway().admit(admission), /fixture Storage unavailable/);
  assert.equal(await gateway().lookupAdmission(principal, admission.idempotencyKey), null);
  assert.equal((await gateway().usage(principal)).used, 0);
  rejectUpload = false;
  const pending = gateway().admit(admission);
  await uploadStarted.promise;
  try {
    await assert.rejects(gateway().admit(admission), error => error.code === 'TEMPORARY_NETWORK_ERROR');
    await assert.rejects(gateway().lookupAdmission(principal, admission.idempotencyKey), error => error.code === 'TEMPORARY_NETWORK_ERROR');
    await assert.rejects(gateway().admit({ ...admission, principal: { ...principal, uid: 'another-account', deviceId: 'b'.repeat(64) } }),
      error => error.code === 'SERVICE_LIMIT_REACHED');
    assert.deepEqual(await compatible.listAnalysisWork(), []);
    assert.equal((await gateway().usage(principal)).used, 0);
  } finally { finishUpload.resolve(); }
  const receipts = [await pending, await gateway().admit(admission)];
  assert.equal(receipts[0].jobId, receipts[1].jobId);
  assert.equal(receipts.filter(receipt => receipt.created).length, 1);
  assert.equal(blobs.size, 1);
  const reanalysisInput = Buffer.from(encryptedInput);
  reanalysisInput[96] = 1;
  await assert.rejects(gateway().admit({ ...admission, forceReanalysis: true, encryptedInput: reanalysisInput,
    idempotencyKey: 'supabase-over-monthly-limit' }),
    error => error.code === 'MONTHLY_LIMIT_REACHED');
  assert.equal(serial, 2, 'only the failed upload and the successful retry reach Storage');
  assert.equal([...f.records.keys()].some(path => path.includes('/analysisInputChunks/')), false);
  assert.deepEqual(await legacyWorker.listAnalysisWork(), []);
  assert.deepEqual(await compatible.listAnalysisWork(), [receipts[0].jobId]);
  assert.equal((await gateway().usage(principal)).used, 1);
});

test('Supabase expiry cleanup lists the root prefix and removes only expired analysis inputs', async () => {
  const now = Date.parse('2026-11-30T10:00:00Z');
  const expired = '00000000-0000-4000-8000-000000000001.bin';
  const active = '00000000-0000-4000-8000-000000000002.bin';
  const removed = [];
  const store = createSupabaseAnalysisInputStore({
    APPLIANCE_CARE_INPUT_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
    APPLIANCE_CARE_INPUT_SUPABASE_SECRET: 'sb_secret_synthetic',
  }, async (url, options) => {
    const body = JSON.parse(options.body);
    if (url.endsWith('/object/list/manual-analysis-inputs') && options.method === 'POST') {
      if (body.prefix !== '') return new Response(null, { status: 400 });
      assert.deepEqual(body.sortBy, { column: 'created_at', order: 'asc' });
      return Response.json([
        { name: expired, created_at: new Date(now - analysisInputRetentionMs - 1).toISOString() },
        { name: active, created_at: new Date(now - analysisInputRetentionMs).toISOString() },
      ]);
    }
    assert.equal(new URL(url).pathname, '/storage/v1/object/manual-analysis-inputs');
    assert.equal(options.method, 'DELETE');
    removed.push(...body.prefixes);
    return Response.json([]);
  });
  assert.equal(await store.prune(now), 1);
  assert.deepEqual(removed, [expired]);
});

test('a lost Supabase admission commit reply preserves the accepted input and its active slot', async () => {
  const f = publicStoreFixture();
  const keyId = publicKey('supabase-commit-reply-fixture');
  const requestDigest = publicKey('supabase-commit-reply-request');
  const encryptedInput = Buffer.alloc(MIN_MANUAL_UPLOAD_BYTES);
  Buffer.from(keyId, 'hex').copy(encryptedInput);
  Buffer.from(requestDigest, 'hex').copy(encryptedInput, 64);
  const admission = { principal, encryptedInput, requestKey: 'encrypted-manual-v1:' + requestDigest,
    idempotencyKey: 'supabase-lost-commit-reply' };
  const blobs = new Map();
  let puts = 0;
  const analysisInputStore = {
    identity: 'synthetic-private-bucket',
    async put(bytes) { const name = String(++puts); blobs.set(name, bytes); return name; },
    async remove(name) { blobs.delete(name); },
  };
  const store = createFirestoreUsageStore({ firestore: f.firestore, analysisInputStore,
    manualUploadPrivateKeys: new Map([[keyId, 'fixture only']]) });
  await store.heartbeatAnalysisWorker();
  const transact = f.firestore.runTransaction;
  let loseReply = true;
  f.firestore.runTransaction = async (...args) => {
    const result = await transact(...args);
    if (result?.created && loseReply) { loseReply = false; throw new Error('fixture commit reply lost'); }
    return result;
  };
  await assert.rejects(store.admit(admission), /fixture commit reply lost/);
  const receipt = await store.lookupAdmission(principal, admission.idempotencyKey);
  assert.ok(receipt);
  assert.deepEqual(await store.listAnalysisWork(), [receipt.jobId]);
  assert.equal((await store.admit(admission)).created, false);
  const reanalysisInput = Buffer.from(encryptedInput);
  reanalysisInput[96] = 1;
  await assert.rejects(store.admit({ ...admission, forceReanalysis: true, encryptedInput: reanalysisInput,
    idempotencyKey: 'supabase-while-active' }), error => error.code === 'RATE_LIMITED');
  assert.equal(puts, 1);
  assert.equal(blobs.size, 1);
});

test('one uploaded PDF can correct a grounded clause and recover a missing warning within the same paid admission', async () => {
  const f = fixture();
  const cadence = 'Clean the dust screen every two months.';
  const instruction = 'Rinse the dust screen with clean water.';
  const removeScreen = 'Remove the dust screen before cleaning.';
  const useOnlyWater = 'Do not use detergents on the dust screen.';
  const warning = 'If smoke appears, turn the power off immediately.';
  const bytes = syntheticPdf(3, { textByPage: [cadence + '\n' + removeScreen, instruction + '\n' + useOnlyWater, warning] });
  const manual = decodeUploadedManual({ base64: bytes.toString('base64'), rightsConfirmed: true });
  const analysisRequest = { manual, identifyFromManual: true };
  const receipt = await f.admit({ analysisRequest, requestKey: analysisRequestKey(analysisRequest) });
  const calls = [];
  const firstTask = { name: 'フィルターの清掃', steps: ['電源を切る。', '濡れた布で拭く。'], safetyCautions: ['十分に乾燥させる。'],
    tools: [], recommendedConditions: [], recommendedIntervalDays: 60, intervalEvidence: { page: 1, passage: cadence },
    evidence: [{ pageOrSection: 'p.1' }] };
  const separateTask = { ...firstTask, name: 'ケースの清掃', recommendedIntervalDays: null, intervalEvidence: null };
  let decodedBytes;
  const store = { ...f.store, async readAnalysisInput(claim) {
    const input = await f.store.readAnalysisInput(claim);
    decodedBytes = input.manual.bytes;
    return input;
  } };
  const outcome = await f.work({ store, analyze: analyzeUploadedManual, createDependencies: (signal, deadline) =>
    createPublicAnalysisDependencies(signal, { ...deadline, reviewOriginal: true, createAi: () => ({ async createStructured(body) {
      calls.push(body.name);
      const files = body.input.flatMap(message => message.content).filter(part => part.type === 'input_file');
      assert.equal(files.length, 1);
      assert.equal(files[0].file_data, 'data:application/pdf;base64,' + bytes.toString('base64'));
      assert.equal(decodedBytes.every(byte => byte === 0), true);
      assert.equal([...f.records.keys()].some(path => path.includes('/analysisInputChunks/')), false);
      if (body.name !== MANUAL_SOURCE_REVIEW_NAME) return { value: { product: { manufacturer: '検査メーカー', productName: '合成製品',
        modelNumbers: [], modelEvidence: [], category: null }, tasks: [firstTask, separateTask] } };
      const draft = JSON.parse(body.input[1].content[1].text).draft;
      assert.deepEqual(draft.map(item => [item.task, item.name]), [[1, firstTask.name], [2, separateTask.name]]);
      return { value: {
        revisions: [{ task: 1, keepInterval: true, edits: [
          { field: 'steps', before: '濡れた布で拭く。', after: ['きれいな水ですすぐ。'],
            source: { page: 2, kind: 'text', cue: `「${instruction}」「${useOnlyWater}」` } },
          { field: 'safetyCautions', before: null, after: ['洗う前にフィルターを取り外す。'],
            source: { page: 1, kind: 'text', cue: removeScreen } },
          { field: 'safetyCautions', before: null, after: ['洗剤を使わない。'],
            source: { page: 2, kind: 'text', cue: useOnlyWater } },
        ] },
        { task: 2, keepInterval: false, edits: [{ field: 'steps', before: '濡れた布で拭く。', after: ['架空の作業。'],
          source: { page: 2, kind: 'text', cue: `「${instruction}」「Not in the submitted manual.」` } }] }],
        additions: [
          { name: '煙が出たときの対処', steps: ['直ちに電源を切る。'], tools: [], safetyCautions: [],
            recommendedConditions: ['煙が出たとき'], source: { page: 2, kind: 'text', cue: warning } },
          { name: '存在しない図の作業', steps: ['部品を外す。'], tools: [], safetyCautions: [], recommendedConditions: [],
            source: { page: 4, kind: 'visual', cue: '図に示す取り外し' } },
        ],
      } };
    } }) }) });
  assert.equal(outcome.settled, 1);
  assert.deepEqual(calls, ['uploaded_appliance_product_and_care', MANUAL_SOURCE_REVIEW_NAME]);
  const saved = (await f.restart().read(principal, receipt.jobId)).result;
  assert.equal(saved.status, 'verified');
  assert.equal(saved.analysis.tasks.length, 3);
  const [corrected, kept, added] = saved.analysis.tasks;
  assert.deepEqual(corrected.steps, ['電源を切る。', 'きれいな水ですすぐ。']);
  assert.deepEqual(corrected.safetyCautions, [...firstTask.safetyCautions, '洗う前にフィルターを取り外す。', '洗剤を使わない。']);
  assert.equal(corrected.recommendedIntervalDays, 60);
  assert.deepEqual(corrected.evidence.map(item => item.pageOrSection), ['p.1', 'p.2']);
  assert.deepEqual(kept.steps, separateTask.steps);
  assert.equal(added.name, '煙が出たときの対処');
  assert.equal(added.recommendedIntervalDays, undefined);
  assert.deepEqual(added.evidence, [{ url: manual.reference, pageOrSection: 'p.3' }]);
  assert.equal((await f.store.usage(principal)).used, 1);
  assert.equal((await f.work()).attempted, 0);
});

test('a failed optional source review preserves a valid paid draft without a refund or additional retry', async () => {
  const f = fixture();
  const receipt = await f.admit();
  const calls = [];
  const outcome = await f.work({ analyze: analyzeUploadedManual, createDependencies: (signal, deadline) =>
    createPublicAnalysisDependencies(signal, { ...deadline, reviewOriginal: true, createAi: () => ({ async createStructured(body) {
      calls.push(body.name);
      if (body.name === MANUAL_SOURCE_REVIEW_NAME) throw Object.assign(new Error('Unavailable'), { providerNoResult: true });
      return { value: { tasks: [{ name: '合成した点検', recommendedConditions: [], steps: ['確認する'], tools: [], safetyCautions: [],
        evidence: [{ pageOrSection: 'p.1' }] }] } };
    } }) }) });
  assert.equal(outcome.settled, 1);
  assert.deepEqual(calls, ['uploaded_appliance_care', MANUAL_SOURCE_REVIEW_NAME]);
  assert.equal((await f.restart().read(principal, receipt.jobId)).result.analysis.tasks[0].name, '合成した点検');
  assert.equal((await f.store.usage(principal)).used, 1);
  assert.equal((await f.work()).attempted, 0);
});

test('regional review rereads automatically selected source images and applies grounded changes inside one admission', async () => {
  const f = fixture();
  const caution = 'Disconnect the power before rinsing the screen.';
  const bytes = Buffer.from(syntheticPdf(3, { monochromeScanPage: 3, textByPage: [
    'Model reference and package contents. Read the product label for the appliance identification details.',
    'Cleaning the dust screen\n' + caution + '\nRinse the screen with water and let it dry.',
  ] }).toString('ascii').replaceAll('/MediaBox [0 0 595 300]', '/MediaBox [0 0 595 842]'));
  const manual = decodeUploadedManual({ base64: bytes.toString('base64'), rightsConfirmed: true });
  const analysisRequest = { manual, identifyFromManual: true };
  const receipt = await f.admit({ analysisRequest, requestKey: analysisRequestKey(analysisRequest) });
  const sent = [];
  let scanDecoded = false;
  const work = await f.work({ analyze: analyzeUploadedManual, collectReviewLayout: true, createDependencies: (signal, deadline) =>
    createPublicAnalysisDependencies(signal, { ...deadline, reviewRegions: true, createAi: () => ({ async createStructured(body) {
      sent.push(body);
      assert.equal([...f.records.keys()].some(path => path.includes('/analysisInputChunks/')), false);
      if (body.name === MANUAL_REGION_SELECTION_NAME) {
        const content = body.input[1].content;
        const index = JSON.parse(content[0].text);
        assert.equal(index.pages.find(page => page.page === 2).draftCitations, 1);
        const position = content.findIndex(part => part.text === 'PDF physical page 3, preview 1');
        assert.ok(position >= 0);
        const require = createRequire(new URL('../server/appliance-care-api/package.json', import.meta.url));
        const { createCanvas, loadImage } = require('@napi-rs/canvas');
        const scan = await loadImage(content[position + 1].image_url);
        const canvas = createCanvas(16, 16);
        const context = canvas.getContext('2d');
        context.drawImage(scan, 0, 0, 16, 16);
        const pixels = context.getImageData(0, 0, 16, 16).data;
        const colors = [...pixels].filter((_, index) => index % 4 === 0);
        assert.ok(colors.some(red => red < 50) && colors.some(red => red > 200), 'the scanned image contains readable marks');
        scanDecoded = true;
        return { value: { targets: [{ page: 2, anchor: caution,
          concern: 'Check the electrical prerequisite for the documented washing procedure.', tasks: [1] }] } };
      }
      if (body.name === MANUAL_REGION_REVIEW_NAME) return { value: { revisions: [{ task: 1, keepInterval: false,
        edits: [{ field: 'safetyCautions', before: null, after: ['水洗いの前に電源を切り離す。'], source: { kind: 'text', page: 2, cue: caution } }] }],
      additions: [{ name: '対象外の頁を根拠にした追加', steps: ['架空の作業を実施する。'], tools: [], safetyCautions: [], recommendedConditions: [],
        source: { page: 3, kind: 'visual', cue: '出力しなかった図の作業' } }] } };
      return { value: { product: { manufacturer: null, productName: '合成製品', modelNumbers: [], modelEvidence: [], category: null },
        tasks: [{ name: 'フィルターの清掃', steps: ['水ですすいで乾かす。'], tools: [], safetyCautions: [], recommendedConditions: [],
          evidence: [{ pageOrSection: '物理PDFページ2（印刷ページ1）' }] }] } };
    } }) }) });
  assert.equal(work.settled, 1);
  assert.equal(scanDecoded, true);
  assert.deepEqual(sent.map(body => body.name), ['uploaded_appliance_product_and_care', MANUAL_REGION_SELECTION_NAME, MANUAL_REGION_REVIEW_NAME]);
  const allParts = sent.flatMap(body => body.input.flatMap(message => message.content));
  assert.deepEqual(allParts.filter(part => part.type === 'input_file').map(part => part.file_data), ['data:application/pdf;base64,' + bytes.toString('base64')]);
  const regionParts = sent[2].input[1].content;
  assert.ok(regionParts.some(part => part.text === 'PDF physical page 2, picture 1'));
  assert.ok(regionParts.some(part => part.type === 'input_image'
    && Buffer.from(part.image_url.split(',')[1], 'base64').subarray(0, 2).equals(Buffer.from([255, 216]))));
  assert.ok(regionParts.every(part => part.text !== 'PDF physical page 3, picture 1'));
  const saved = (await f.store.read(principal, receipt.jobId)).result;
  assert.equal(saved.status, 'verified');
  assert.equal(saved.analysis.tasks.length, 1);
  assert.deepEqual(saved.analysis.tasks[0].safetyCautions, ['水洗いの前に電源を切り離す。']);
  assert.equal((await f.store.usage(principal)).used, 1);
  assert.equal((await f.work()).attempted, 0);
  assert.deepEqual(['物理PDFページ３（印刷ページ1）', 'PDF p. 5–6', '物理頁9', '7ページ', '12M', '印刷ページ11'].map(citedPage),
    [3, 5, 9, 7, NaN, NaN]);
});

test('row review checks each selected table row and replaces a procedure with its applicable conditions and prohibitions in one admission', async t => {
  const facts = {
    batch: 'Wet from storage | Unplug before removing the cartridge | Replace with a dry cartridge',
    prohibition: 'Cartridge replacement only | Do not rinse the replacement',
    cause: 'Warm room | Deposits may appear even when the cartridge is installed correctly',
  };
  const bytes = syntheticPdf(3, { textByPage: [
    'Contents and model details for the appliance. Read the appliance label and keep this manual.',
    'Maintenance and replacement\n' + facts.batch + '\n' + facts.prohibition,
    'Troubleshooting and checks\n' + facts.cause,
  ] });
  const draftTask = { name: 'カートリッジを水洗いする', steps: ['水洗いして乾かす。'], tools: [],
    recommendedConditions: [], safetyCautions: ['水洗い後すぐに戻さない。'], evidence: [{ pageOrSection: 'p.2' }] };
  const reading = (label, original, conditions = [], actions = [], prohibitions = []) =>
    ({ label, original: [original], subject: 'カートリッジ', conditions, actions, prohibitions });
  const rows = [
    reading('濡れた状態', facts.batch, ['保管中に濡れた場合'], ['抜栓してから乾いたカートリッジへ交換する。']),
    { ...reading('交換時の禁止', facts.prohibition, ['交換用カートリッジ'], [], ['水ですすがない。']),
      original: [facts.prohibition, ...Array.from({ length: 10 }, (_, index) => '欄 ' + (index + 1))] },
    reading('設置環境', facts.cause, ['室温が高いと正常に取り付けても汚れが付くことがある。']),
  ];
  for (const [name, incomplete, parallelRows] of [
    ['all rows are accounted for', false, false],
    ['missing row decision retains the draft', true, false],
    ['source rows are read while the original PDF request is still running', false, true],
  ]) await t.test(name, async () => {
    const f = fixture();
    const manual = decodeUploadedManual({ base64: bytes.toString('base64'), rightsConfirmed: true });
    const analysisRequest = { manual, identifyFromManual: true };
    const receipt = await f.admit({ analysisRequest, requestKey: analysisRequestKey(analysisRequest) });
    const names = [];
    const draft = Promise.withResolvers();
    const firstResponse = { value: { product: { manufacturer: null, productName: '合成製品', modelNumbers: [], modelEvidence: [], category: null },
      tasks: [draftTask] } };
    let inlinePdfs = 0;
    const batch = await f.work({ analyze: analyzeUploadedManual, collectReviewLayout: true, createDependencies: (signal, deadline) =>
      createPublicAnalysisDependencies(signal, { ...deadline, reviewRows: true, parallelRows, createAi: () => ({
        async createStructured(request) {
          names.push(request.name);
          inlinePdfs += request.input.flatMap(message => message.content).filter(part => part.type === 'input_file').length;
          assert.equal([...f.records.keys()].some(path => path.includes('/analysisInputChunks/')), false);
          if (request.name === MANUAL_REGION_SELECTION_NAME) {
            assert.equal(Object.hasOwn(JSON.parse(request.input[1].content[0].text), 'draft'), !parallelRows);
            return { value: { targets: [2, 3].map(page =>
              ({ page, anchor: null, concern: 'Read the full table.', tasks: parallelRows ? [] : [1] })) } };
          }
          if (request.name === MANUAL_ROW_READ_NAME) {
            const content = request.input[1].content;
            assert.ok(content.some(part => part.text?.includes(facts.prohibition)));
            const pages = content.flatMap(part => part.text?.startsWith('{') ? [JSON.parse(part.text).physicalPage] : []);
            assert.ok(pages.includes(2) && pages.includes(3));
            draft.resolve(firstResponse);
            return { value: { pages: pages.map(page => ({ page, complete: true,
              rows: page === 2 ? rows.slice(0, 2) : page === 3 ? rows.slice(2) : [] })) } };
          }
          if (request.name === MANUAL_ROW_REVIEW_NAME) {
            const input = JSON.parse(request.input[1].content[0].text);
            assert.deepEqual(input.sourceRows.map(row => row.label), rows.map(row => row.label));
            assert.ok(request.input.every(message => message.content.every(part => part.type === 'input_text')));
            assert.equal(request.schema.properties.changes.items.properties.steps.minItems, 1);
            return { value: { decisions: { present: [], changed: input.sourceRows.slice(0, incomplete ? 2 : 3).map(({ row }) => row), outOfScope: [] },
              changes: [{ task: 1, rows: [1, 2, 3], name: '濡れたカートリッジを交換する', steps: rows[0].actions, tools: [],
                recommendedConditions: [...rows[0].conditions, ...rows[2].conditions], safetyCautions: rows[1].prohibitions,
                keepInterval: false, keepMinutes: false }] } };
          }
          return parallelRows ? draft.promise : firstResponse;
        },
      }) }) });
    assert.equal(batch.settled, 1);
    assert.deepEqual(names, ['uploaded_appliance_product_and_care', MANUAL_REGION_SELECTION_NAME, MANUAL_ROW_READ_NAME, MANUAL_ROW_REVIEW_NAME]);
    assert.equal(inlinePdfs, 1);
    const { result } = await f.restart().read(principal, receipt.jobId);
    assert.equal(result.analysis.tasks.length, 1);
    const saved = result.analysis.tasks[0];
    if (incomplete) {
      assert.equal(saved.name, draftTask.name);
      assert.deepEqual(saved.safetyCautions, draftTask.safetyCautions);
    } else {
      assert.equal(saved.name, '濡れたカートリッジを交換する');
      assert.deepEqual(saved.steps, rows[0].actions);
      assert.deepEqual(saved.safetyCautions, rows[1].prohibitions);
      assert.deepEqual(saved.recommendedConditions, [...rows[0].conditions, ...rows[2].conditions]);
      assert.deepEqual(saved.evidence.map(source => source.pageOrSection), ['p.2', 'p.3']);
      assert.equal(saved.recommendedIntervalDays, undefined);
    }
    assert.equal((await f.store.usage(principal)).used, 1);
    assert.equal((await f.work()).attempted, 0);
  });
});

test('two-call PDF reread sends Luna max twice and saves grounded replacements in one admission', async t => {
  const replace = 'Unplug before replacing the cartridge.';
  const caution = 'Never rinse the replacement cartridge.';
  const stop = 'If smoke appears, switch off immediately.';
  const bytes = syntheticPdf(3, { textByPage: ['Cartridge maintenance', replace + '\n' + caution, stop] });
  const draftTask = { name: 'カートリッジの水洗い', steps: ['カートリッジを洗う。'], recommendedConditions: ['カートリッジが汚れたとき'],
    safetyCautions: ['洗った後は乾かす。'], tools: [], evidence: [{ pageOrSection: 'p.2' }] };
  for (const reviewUnavailable of [false, true]) await t.test(reviewUnavailable ? 'provider unavailable' : 'provider completed', async () => {
    const f = fixture();
    const manual = decodeUploadedManual({ base64: bytes.toString('base64'), rightsConfirmed: true });
    const analysisRequest = { ...request, manual };
    const receipt = await f.admit({ analysisRequest, requestKey: analysisRequestKey(analysisRequest) });
    const calls = [];
    const source = (page, cue) => ({ page, kind: 'text', cue });
    const change = { task: 1, name: 'カートリッジの交換', steps: ['抜栓してからカートリッジを交換する。'],
      recommendedConditions: null, safetyCautions: ['交換用カートリッジは水洗いしない。'], tools: null,
      keepInterval: false, keepMinutes: false, sources: [source(2, replace), source(3, 'Unverified secondary quote.'), source(2, caution)] };
    const batch = await f.work({ analyze: analyzeUploadedManual, collectReviewLayout: true, createDependencies: (signal, deadline) =>
      createPublicAnalysisDependencies(signal, { ...deadline, rereadOriginal: true, createAi: options =>
        new OpenAIResponsesClient({ ...options, apiKey: 'synthetic-only', fetchImpl: async (_url, args) => {
          const body = JSON.parse(args.body);
          calls.push(body.text.format.name);
          assert.deepEqual([body.model, body.reasoning.effort, body.store, body.tools], ['gpt-6-luna', 'max', false, undefined]);
          const parts = body.input.flatMap(message => message.content);
          const pdfs = parts.filter(part => part.type === 'input_file');
          if (calls.length === 1) {
            assert.deepEqual(pdfs.map(file => file.file_data), ['data:application/pdf;base64,' + bytes.toString('base64')]);
            return Response.json({ output_text: JSON.stringify({ tasks: [draftTask] }) });
          }
          assert.equal(pdfs.length, 0);
          assert.ok(parts.some(part => part.type === 'input_image' && part.image_url.startsWith('data:image/jpeg;base64,')));
          assert.ok(parts.some(part => part.text?.includes(stop)));
          if (reviewUnavailable) return new Response(null, { status: 503 });
          const additional = { ...change, task: 0, name: '発煙時の対処', steps: ['直ちに電源を切る。'], tools: [],
            recommendedConditions: ['煙が出た場合'], safetyCautions: [], sources: [source(3, stop)] };
          const ungrounded = { ...additional, name: '架空の作業', sources: [source(3, 'Invented instruction.'), source(3, stop)] };
          return Response.json({ output_text: JSON.stringify({ changes: [change, additional, ungrounded] }) });
        } }) }) });
    assert.equal(batch.settled, 1);
    assert.deepEqual(calls, ['uploaded_appliance_care', MANUAL_REREAD_NAME]);
    const { result } = await f.restart().read(principal, receipt.jobId);
    const tasks = result.analysis.tasks;
    assert.deepEqual(tasks.map(task => task.name), reviewUnavailable ? [draftTask.name] : [change.name, '発煙時の対処']);
    assert.deepEqual(tasks[0].safetyCautions, reviewUnavailable ? draftTask.safetyCautions : change.safetyCautions);
    assert.deepEqual(tasks[0].recommendedConditions, draftTask.recommendedConditions);
    assert.equal((await f.store.usage(principal)).used, 1);
    assert.equal((await f.work()).attempted, 0);
  });
});

test('independent concurrent AI workers cannot start the same paid job twice and resends keep the same monthly charge', async () => {
  const f = fixture(); await Promise.all(Array.from({ length: 12 }, () => f.admit()));
  const workers = await Promise.all(Array.from({ length: 12 }, () => f.work()));
  assert.equal(workers.reduce((sum, row) => sum + row.settled, 0), 1); assert.equal(f.calls(), 1);
  assert.equal((await f.store.usage(principal)).used, 1);
});

test('a worker stopped before paid execution can renew its preparation lease while the obsolete claimant is fenced', async () => {
  const f = fixture(); const receipt = await f.admit(); const old = await f.store.claimAnalysis(receipt.jobId);
  assert.ok(old); assert.equal(await f.restart().claimAnalysis(receipt.jobId), null);
  f.advance(30_000); const replacement = await f.restart().claimAnalysis(receipt.jobId);
  assert.ok(replacement); assert.notEqual(replacement.admission.claimId, old.admission.claimId);
  assert.equal(await f.store.startAnalysis(old.admission), false);
  f.advance(30_000); assert.equal((await f.work()).settled, 1); assert.equal(f.calls(), 1);
  assert.equal((await f.store.usage(principal)).used, 1);
});

test('an AI worker stopped after the paid start or provider response is never rerun and expires as an explicit interrupted job', async () => {
  for (const point of ['analysisStarted', 'providerReturned']) {
    const f = fixture(); const receipt = await f.admit();
    assert.equal(receipt.deadlineAt, f.now() + 1_200_000);
    const first = await f.work({ checkpoint: async phase => { if (phase === point) throw new Error('synthetic process termination, never log this text'); } });
    assert.equal(first.failed, 1); assert.equal(f.calls(), point === 'analysisStarted' ? 0 : 1);
    f.advance(1_199_999);
    assert.equal((await f.store.read(principal, receipt.jobId)).done, false);
    assert.equal((await f.work()).attempted, 0);
    f.advance(1); assert.equal((await f.work()).settled, 1);
    assert.equal((await f.store.read(principal, receipt.jobId)).result.code, 'ANALYSIS_INTERRUPTED');
    assert.equal((await f.store.usage(principal)).used, 1);
    assert.equal((await f.admit()).created, false);
    assert.ok(f.logs.every(value => Object.keys(value).every(key => ['event', 'jobId', 'stage'].includes(key))));
    assert.doesNotMatch(JSON.stringify(f.logs), /termination|合成した製品|base64|accessToken/u);
  }
});

test('a staged AI result survives termination and later settlement without rerunning analysis or losing a proved no-result refund', async () => {
  for (const output of [result, { status: 'error', code: 'AI_SERVICE_NO_RESULT', message: '合成した無応答' }]) {
    const f = fixture(); const receipt = await f.admit(); let paidCalls = 0;
    assert.equal((await f.work({ analyze: async () => {
      paidCalls++;
      f.advance(1_199_999);
      return output;
    }, checkpoint: async phase => {
      if (phase === 'resultStaged') throw new Error('synthetic termination after durable result');
    } })).failed, 1);
    f.advance(2);
    const waiting = await f.restart().read(principal, receipt.jobId);
    assert.equal(waiting.done, false, 'a durable result remains pending until its usage and delivery receipt are committed');
    assert.equal(waiting.result, undefined);
    if (output.status === 'verified') {
      const reused = await f.admit({ idempotencyKey: 'synthetic-durable-analysis-resubmitted' });
      assert.equal(reused.jobId, receipt.jobId);
      assert.equal(reused.created, false);
    }
    assert.equal((await f.work({ analyze: async () => { throw new Error('must not rerun'); } })).settled, 1);
    assert.deepEqual((await f.restart().read(principal, receipt.jobId)).result, output); assert.equal(paidCalls, 1);
    assert.equal((await f.store.usage(principal)).used, output.status === 'error' ? 0 : 1);
  }
});

test('failed AI final writes are observable and a cold worker retries only the persisted result', async () => {
  const f = fixture(); const receipt = await f.admit(); const store = f.restart();
  const outcome = await f.work({ store: { ...store, finish: async () => { throw new Error('synthetic permanent storage failure containing private input'); } } });
  assert.equal(outcome.failed, 1); assert.equal(f.calls(), 1);
  assert.deepEqual(f.logs.at(-1), { event: 'analysis_worker_failed', jobId: receipt.jobId, stage: 'settlement' });
  assert.equal((await f.work()).settled, 1); assert.equal(f.calls(), 1);
});

test('paid analysis settles once while progress storage stalls and the first result write fails transiently', async () => {
  const f = fixture(); const receipt = await f.admit(); const store = f.restart();
  let writes = 0; let progressStarted = false;
  const traced = { ...store, progress: () => { progressStarted = true; return new Promise(() => {}); },
    stageAnalysisResult: async (...args) => {
      if (++writes === 1) throw Object.assign(new Error('temporary Firestore failure'), { code: 14 });
      return store.stageAnalysisResult(...args);
    } };
  assert.equal((await f.work({ store: traced })).settled, 1);
  assert.equal(progressStarted, true);
  assert.equal(writes, 2);
  assert.equal(f.calls(), 1);
  assert.deepEqual((await store.read(principal, receipt.jobId)).result, result);
});

test('AI queued work rechecks user authority before the paid start and does not bypass it after a preparation restart', async () => {
  const f = fixture(); const receipt = await f.admit(); let checked = 0;
  const denied = () => f.work({ authorize: async (owner, authTimeMs) => {
    assert.equal(owner, principal.uid);
    assert.equal(authTimeMs, principal.authTimeMs);
    checked++;
    throw new Error('synthetic authorization service timeout');
  } });
  assert.equal((await denied()).failed, 1); assert.equal(f.calls(), 0);
  f.advance(30_000); assert.equal((await denied()).failed, 1); assert.equal(checked, 2); assert.equal(f.calls(), 0);
  assert.equal((await f.store.read(principal, receipt.jobId)).done, false);
  await assert.rejects(runAnalysisQueueBatch({ store: f.store }), /authorization/u);
});

test('AI input chunks preserve a maximum-size PDF and reject corrupt missing reordered oversized or foreign input without paid work', async () => {
  const bytes = Buffer.alloc(MAX_MANUAL_BYTES, 32); bytes.write('%PDF-1.4\n'); bytes.write('%%EOF', bytes.length - 5);
  const input = { ...request, manual: decodeUploadedManual({ base64: bytes.toString('base64'), rightsConfirmed: true }) };
  const key = analysisRequestKey(input); const keys = syntheticAnalysisQueueKeys();
  const context = { owner: principal.uid, jobId: publicKey('synthetic-input-job'), requestDigest: publicKey(key) };
  const prepared = prepareAnalysisQueueInput(input, key, keys, context);
  assert.equal(prepared.manifest.version, 2);
  assert.ok(prepared.manifest.bytes < MAX_MANUAL_BYTES + 1024, 'the queue keeps the PDF in binary form');
  assert.ok(prepared.chunks.length > 1 && prepared.chunks.every(chunk => Buffer.byteLength(chunk) < 1024 * 1024));
  assert.deepEqual(decodeAnalysisQueueInput(prepared.manifest, prepared.chunks, keys, context).manual.bytes, bytes);
  const otherManual = Buffer.from(bytes); otherManual[32] = 65;
  assert.throws(() => prepareAnalysisQueueInput({ ...input, manual: { ...input.manual, bytes: otherManual } }, key, keys, context),
    /Invalid analysis queue manual identity/u, 'valid PDF framing still requires the exact bytes that were accepted');
  const corrupt = Buffer.from(prepared.chunks[0]); corrupt[0] ^= 1;
  for (const chunks of [prepared.chunks.slice(1), [...prepared.chunks].reverse(), [Buffer.alloc(1024 * 1024), ...prepared.chunks.slice(1)],
    [corrupt, ...prepared.chunks.slice(1)]]) assert.throws(() => decodeAnalysisQueueInput(prepared.manifest, chunks, keys, context));
  assert.throws(() => decodeAnalysisQueueInput(prepared.manifest, prepared.chunks, keys, { ...context, requestDigest: publicKey('another-request') }));
  assert.throws(() => prepareAnalysisQueueInput({ ...request, manual: { ...request.manual, reference: 'file:///private' } }, analysisRequestKey(request), keys, context));
  const f = fixture(); await f.admit(); const path = [...f.records.keys()].find(value => value.includes('/analysisInputChunks/'));
  f.records.get(path).runId = 'foreign-run'; assert.equal((await f.work()).failed, 1); assert.equal(f.calls(), 0);
});

test('AI queue still processes saved version 1 Base64 PDF jobs after switching to binary writes', () => {
  const keys = syntheticAnalysisQueueKeys();
  const context = { owner: principal.uid, jobId: publicKey('legacy-input-job'), requestDigest: publicKey(analysisRequestKey(request)) };
  const plaintext = Buffer.from(JSON.stringify({
    manufacturer: request.manufacturer,
    productName: request.productName,
    modelNumber: request.modelNumber,
    manual: { rightsConfirmed: true, base64: request.manual.bytes.toString('base64') },
  }), 'utf8');
  const nonce = Buffer.alloc(12, 19);
  const manifest = { version: 1, keyId: keys.activeKeyId, bytes: plaintext.length, sha256: publicKey(plaintext), chunks: 1,
    nonce: nonce.toString('hex') };
  const cipher = createCipheriv('aes-256-gcm', keys.keys.get(keys.activeKeyId), nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(JSON.stringify(['liflow-analysis-input-v1', context.owner, context.jobId, context.requestDigest,
    manifest.version, manifest.keyId, manifest.bytes, manifest.sha256, manifest.chunks]), 'utf8'));
  const chunks = [Buffer.concat([cipher.update(plaintext), cipher.final()])];
  const input = { ...manifest, tag: cipher.getAuthTag().toString('hex') };

  assert.deepEqual(decodeAnalysisQueueInput(input, chunks, keys, context), request);
  assert.throws(() => decodeAnalysisQueueInput({ ...input, version: 2 }, chunks, keys, context));
});

test('AI queue encryption binds the account job input and key version and rejects missing keys forged tags and rotated-away keys before paid work', async () => {
  const keys = syntheticAnalysisQueueKeys();
  const context = { owner: principal.uid, jobId: publicKey('encrypted-input-job'), requestDigest: publicKey(analysisRequestKey(request)) };
  const prepared = prepareAnalysisQueueInput(request, analysisRequestKey(request), keys, context);
  const next = prepareAnalysisQueueInput(request, analysisRequestKey(request), keys, context);
  assert.notEqual(prepared.manifest.nonce, next.manifest.nonce); assert.notDeepEqual(prepared.chunks, next.chunks);
  assert.equal(prepared.manifest.product, undefined);
  for (const changed of [{ ...context, owner: 'other-owner' }, { ...context, jobId: publicKey('other-job') }, { ...context, requestDigest: publicKey('other-input') }]) {
    assert.throws(() => decodeAnalysisQueueInput(prepared.manifest, prepared.chunks, keys, changed));
  }
  for (const manifest of [{ ...prepared.manifest, tag: '0'.repeat(32) }, { ...prepared.manifest, nonce: '0'.repeat(24) },
    { ...prepared.manifest, sha256: '0'.repeat(64) }, { ...prepared.manifest, keyId: 'different-key' }]) assert.throws(() => decodeAnalysisQueueInput(manifest, prepared.chunks, keys, context));
  assert.throws(() => prepareAnalysisQueueInput(request, analysisRequestKey(request), undefined, context), error => error.code === 'ANALYSIS_INPUT_SECURITY_UNAVAILABLE');
  assert.throws(() => decodeAnalysisQueueInput(prepared.manifest, prepared.chunks, undefined, context));
  const rotated = { activeKeyId: 'synthetic-new-key', keys: new Map([...keys.keys, ['synthetic-new-key', Buffer.alloc(32, 17)]]) };
  assert.equal(decodeAnalysisQueueInput(prepared.manifest, prepared.chunks, rotated, context).manual.reference, request.manual.reference);
  rotated.keys.delete(keys.activeKeyId); assert.throws(() => decodeAnalysisQueueInput(prepared.manifest, prepared.chunks, rotated, context));
  assert.equal(readAnalysisQueueKeys({}), undefined);
  for (const env of [{ APPLIANCE_CARE_QUEUE_KEYS: 'not-json' }, { APPLIANCE_CARE_QUEUE_KEYS: '{}', APPLIANCE_CARE_QUEUE_ACTIVE_KEY_ID: 'missing' },
    { APPLIANCE_CARE_QUEUE_KEYS: '{"synthetic":"not-a-key"}', APPLIANCE_CARE_QUEUE_ACTIVE_KEY_ID: 'synthetic' }]) {
    assert.throws(() => readAnalysisQueueKeys(env), error => error.code === 'ANALYSIS_INPUT_SECURITY_UNAVAILABLE' && !error.message.includes('not-a-key'));
  }
  const f = fixture(); const receipt = await f.admit();
  const metadata = f.records.get(`applianceApi/v1/jobs/${receipt.jobId}`);
  assert.doesNotMatch(JSON.stringify(metadata), /合成した製品|base64|manufacturer/u);
  const withoutKeys = createFirestoreUsageStore({ firestore: f.firestore, now: f.now });
  assert.equal(await withoutKeys.claimAnalysis(receipt.jobId), null);
  assert.deepEqual(await withoutKeys.listAnalysisWork(), []);
  assert.equal(f.calls(), 0);
  assert.equal((await f.work()).settled, 1, 'the worker with the correct key can still process the job');
});

test('AI admission chunk failure rolls back the job receipt monthly quota and global reservation together', async () => {
  const f = fixture(); const transact = f.firestore.runTransaction;
  f.firestore.runTransaction = callback => transact(transaction => callback({ ...transaction, create(ref, value) {
    if (ref.path.includes('/analysisInputChunks/')) throw new Error('synthetic chunk write failure'); transaction.create(ref, value);
  } }));
  await assert.rejects(f.admit(), /chunk write/u);
  assert.deepEqual([...f.records.keys()], ['applianceApi/v1/control/analysisWorker']);
  f.firestore.runTransaction = transact;
  assert.equal((await f.admit()).usage.used, 1); assert.equal((await f.work()).settled, 1);
});

test('AI admissions without a recently running independent worker fail before reserving quota while old receipts remain readable', async () => {
  const f = fixture();
  const input = { principal, requestKey: analysisRequestKey(request), idempotencyKey: 'synthetic-without-worker', analysisRequest: request };
  await assert.rejects(f.store.admit(input), error => error.code === 'ANALYSIS_WORKER_UNAVAILABLE'); assert.equal(f.records.size, 0);
  await f.store.heartbeatAnalysisWorker(); const receipt = await f.store.admit(input); assert.equal(receipt.usage.used, 1);
  f.advance(90_000);
  await assert.rejects(f.store.admit({ ...input, forceReanalysis: true, idempotencyKey: 'synthetic-with-stale-worker' }), error => error.code === 'ANALYSIS_WORKER_UNAVAILABLE');
  assert.equal((await f.store.admit(input)).jobId, receipt.jobId); assert.equal((await f.store.usage(principal)).used, 1);
  assert.equal((await f.store.read(principal, receipt.jobId)).done, false);
});

test('a completed analysis survives the transport closing with an error after its final event', async () => {
  const terminal = { type: 'response.completed', response: { output_text: '{"done":true}' } };
  let source;
  const client = new OpenAIResponsesClient({ apiKey: 'fixture', fetchImpl: async () => new Response(
    new ReadableStream({ start(controller) {
      source = controller;
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(terminal)}\n\n`));
    } }), { headers: { 'content-type': 'text/event-stream' } },
  ) });
  const received = client.createStructured({ name: 'fixture', schema: {}, input: [], onInputAccepted() {} });
  // The complete frame is available before the transport reports the disconnect.
  await new Promise(resolve => setImmediate(resolve));
  source.error(new Error('synthetic connection closed'));
  assert.deepEqual((await received).value, { done: true });
});
