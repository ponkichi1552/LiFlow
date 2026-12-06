import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createRequire, registerHooks } from 'node:module';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import test from 'node:test';
import {loadNativeModule} from './helpers/native-module.mjs';
import { syntheticManual, syntheticPdf } from './helpers/synthetic-pdf.mjs';
import { HYBRID_MANUAL_UPLOAD, LEGACY_MANUAL_UPLOAD, MANUAL_METADATA_LIMIT, MANUAL_UPLOAD_CONTENT_TYPE, MAX_MANUAL_BYTES } from '../server/appliance-care-api/src/manual-upload-contract.mjs';
import { readManualUploadAdmission, readManualUploadEnvelope, readManualUploadPrivateKeys } from '../server/appliance-care-api/src/manual-upload-server.mjs';
import { prepareEncryptedAnalysisQueueInput, decodeAnalysisQueueInput } from '../server/appliance-care-api/src/analysis-queue-input.mjs';
import { createPublicApiAccess, publicJobId, publicKey } from '../server/appliance-care-api/src/public-access.mjs';
import { createApplianceCareHttpServer } from '../server/appliance-care-api/src/http-server.mjs';
import { createSupabaseAnalysisInputStore } from '../server/appliance-care-api/src/supabase-analysis-input.mjs';
import { createFirestoreUsageStore } from '../server/appliance-care-api/src/firestore-usage-store.mjs';
import { runAnalysisQueueBatch } from '../server/appliance-care-api/src/analysis-queue-worker.mjs';
import { publicStoreFixture } from './helpers/appliance-public-store.mjs';

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'react-native') return { url: 'data:text/javascript,export const Platform = { OS: "ios" };', shortCircuit: true };
  if (specifier === '../../platform/appliance-care/auth') return { url: 'data:text/javascript,let sequence=0;export async function authorizeApplianceCareApi(){if(globalThis.syntheticApplianceAuthPause)await globalThis.syntheticApplianceAuthPause;const id="synthetic-request-"+(++sequence);return {userId:"synthetic-owner",headers:async()=>({authorization:"Bearer synthetic-client", "x-idempotency-key":id})}}', shortCircuit: true };
  if (specifier === 'expo') return { url: 'data:text/javascript,export function requireOptionalNativeModule(name) { return name === "LiFlowXWing" && globalThis.syntheticPdfXWing ? { encapsulate: globalThis.syntheticPdfXWing } : null; }', shortCircuit: true };
  if (specifier === 'expo/fetch') return { url: 'data:text/javascript,export const fetch = (...args) => globalThis.fetch(...args);', shortCircuit: true };
  if (specifier === 'expo-crypto') return { url: 'data:text/javascript,' + encodeURIComponent(`
    import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
    export { randomUUID };
    export const getRandomBytesAsync = async length => randomBytes(length);
    export const getRandomValues = bytes => { bytes.set(randomBytes(bytes.length)); return bytes; };
    export const CryptoDigestAlgorithm = { SHA256: 'SHA-256' };
    export const digestStringAsync = async (_algorithm, text) => createHash('sha256').update(text).digest('hex');
    export const AESEncryptionKey = { import: async bytes => bytes };
    export const AESSealedData = {};
    export const aesDecryptAsync = () => { throw new Error('the mobile upload must not decrypt'); };
    export async function aesEncryptAsync(plaintext, key, options) {
      const cipher = createCipheriv('aes-256-gcm', key, options.nonce.bytes, { authTagLength: options.tagLength });
      cipher.setAAD(options.additionalData);
      const data = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
      return { ciphertext: async () => data };
    }`), shortCircuit: true };
  return nextResolve(specifier, context);
} });
const { analyzeApplianceCareRequest, abortApplianceWait, isApplianceCareUsage } = await import('../src/features/appliance-care/api-client.ts');
const request = { manufacturer: 'Dyson', productName: 'V12', modelNumber: 'SV20' };

test('an old local analysis can receive a later server admission but never uploads again after a lookup miss', async t => {
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  const sent = []; const jobId = 'b'.repeat(64); let accepted = true; const completed = [];
  const inbox = { read: async () => null, pending: async () => [], admission: async (_owner, _key, id) => ({ id, jobId: null }),
    recordJob: async () => {}, completeAdmission: async (_owner, _key, id) => { completed.push(id); } };
  globalThis.fetch = async (url, options) => {
    sent.push([new URL(url).pathname, options.method, options.headers['x-idempotency-key']]);
    assert.equal(options.method, 'GET');
    if (url.endsWith('/admission')) return accepted ? Response.json({ jobId }) : Response.json({ status: 'error', code: 'ADMISSION_NOT_FOUND', message: '合成した未受付' }, { status: 404 });
    assert.ok(url.endsWith(jobId));
    return Response.json({ status: 'ready', done: true, stage: 'official_manual_analysis', result: { status: 'not_found', message: '合成した有効な結果' } });
  };
  const run = id => analyzeApplianceCareRequest({ identifyFromManual: true, manual: syntheticManual(), forceReanalysis: true }, 'https://api.example.test', 1000, undefined, undefined, inbox,
    { owner: 'synthetic-owner', id, manualDigest: 'a'.repeat(64), resuming: true, recoveryOnly: true });
  assert.equal((await run('synthetic-old-local-accepted')).status, 'not_found');
  accepted = false;
  assert.equal((await run('synthetic-old-local-missing')).code, 'JOB_NOT_FOUND');
  assert.equal(sent.length, 3);
  assert.equal(sent[0][2], 'synthetic-old-local-accepted');
  assert.equal(sent[2][2], 'synthetic-old-local-missing');
  assert.deepEqual(completed, ['synthetic-old-local-accepted', 'synthetic-old-local-missing']);
});

function configureManualUpload(t) {
  const previous = process.env.EXPO_PUBLIC_APPLIANCE_CARE_UPLOAD_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_APPLIANCE_CARE_UPLOAD_KEY;
    else process.env.EXPO_PUBLIC_APPLIANCE_CARE_UPLOAD_KEY = previous;
  });
  const { publicKey: recipient, privateKey } = generateKeyPairSync('x25519');
  const bytes = recipient.export({ format: 'raw-public' });
  process.env.EXPO_PUBLIC_APPLIANCE_CARE_UPLOAD_KEY = bytes.toString('hex');
  return new Map([[publicKey(bytes), privateKey]]);
}

test('receipt sends coalesce within one account and host but never make a new account wait for the old accounts stalled request', async () => {
  const { flushAnalysisReceipts } = await import('../src/features/appliance-care/api-client.ts');
  const original = globalThis.fetch; let release; const sent = [], acknowledged = [];
  const store = { pending: async owner => [{ jobId: (owner === 'a' ? 'a' : 'b').repeat(64), baseUrl: 'https://api.example.test',
    receipt: { token: 'c'.repeat(64), digest: 'd'.repeat(64), expiresAt: Date.now() + 60000 } }],
    acknowledged: async owner => { acknowledged.push(owner); } };
  const session = owner => ({ userId: owner, headers: async () => ({ authorization: `Bearer synthetic-${owner}` }) });
  try {
    globalThis.fetch = async (_url, options) => { sent.push(options.headers.authorization);
      if (options.headers.authorization.endsWith('-a')) await new Promise(resolve => { release = resolve; });
      return Response.json({ acknowledged: true }); };
    const first = flushAnalysisReceipts(store, session('a'), 'https://api.example.test');
    assert.equal(flushAnalysisReceipts(store, session('a'), 'https://api.example.test'), first);
    while (!release) await new Promise(setImmediate);
    await flushAnalysisReceipts(store, session('b'), 'https://api.example.test');
    assert.deepEqual(sent, ['Bearer synthetic-a', 'Bearer synthetic-b']); assert.deepEqual(acknowledged, ['b']);
    release(); await first; assert.deepEqual(acknowledged, ['b', 'a']);
  } finally { release?.(); globalThis.fetch = original; }
});

test('a server-rejected receipt does not hold back a different saved result or bypass the background request limit', async t => {
  const { analysisReceiptRetryAt, flushAnalysisReceipts } = await import('../src/features/appliance-care/api-client.ts');
  const baseUrl = 'https://api.example.test';
  const a = 'a'.repeat(64), b = 'b'.repeat(64);
  const session = { userId: 'synthetic-owner', headers: async () => ({ authorization: 'Bearer synthetic' }) };
  const sent = [];
  let rejection = Response.json({ acknowledged: false }, { status: 404 });
  t.mock.method(globalThis, 'fetch', async url => {
    const id = url.split('/').at(-2);
    sent.push(id);
    return id === a ? rejection.clone() : Response.json({ acknowledged: true });
  });
  const queue = () => {
    const ids = new Set([a, b]);
    return { ids, pending: async () => [...ids].map(jobId => ({ jobId, baseUrl,
      receipt: { token: 'c'.repeat(64), digest: 'd'.repeat(64), expiresAt: Date.now() + 300_000 } })),
    acknowledged: async (owner, id) => { assert.equal(owner, session.userId); ids.delete(id); } };
  };
  const foreground = queue();
  await flushAnalysisReceipts(foreground, session, baseUrl);
  assert.deepEqual(sent.splice(0), [a, b]);
  assert.equal(foreground.ids.size, 0);
  assert.equal(analysisReceiptRetryAt(foreground, session.userId, baseUrl), 0);

  const background = queue();
  await flushAnalysisReceipts(background, session, baseUrl, true);
  assert.deepEqual(sent.splice(0), [a]);
  assert.deepEqual([...background.ids], [b]);
  await flushAnalysisReceipts(background, session, baseUrl, true);
  assert.deepEqual(sent.splice(0), [b]);

  rejection = Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
  const wrongEndpoint = queue();
  await assert.rejects(flushAnalysisReceipts(wrongEndpoint, session, baseUrl), /receipt not accepted/u);
  assert.deepEqual(sent, [a]);
  assert.deepEqual([...wrongEndpoint.ids], [a, b]);
  assert.ok(analysisReceiptRetryAt(wrongEndpoint, session.userId, baseUrl) > Date.now());
});

test('an explicit reanalysis replaces the ordinary local result cache so a later read needs no request and cannot revive the earlier result', async () => {
  const { analysisDeliveryJson } = await import('../server/appliance-care-api/src/analysis-delivery-contract.mjs');
  const { publicKey } = await import('../server/appliance-care-api/src/public-access.mjs');
  const original = globalThis.fetch; const cache = new Map(); let posts = 0;
  const deliveries = { read: async (_owner, key) => cache.get(key), pending: async () => [], acknowledged: async () => {},
    admission: async (_owner, _key, id) => ({ id, jobId: null }), recordJob: async () => {}, completeAdmission: async () => {},
    save: async (_owner, key, _delivery, value) => { cache.set(key, value); } };
  const input = { ...request, modelNumber: 'SYNTHETIC-LATEST-CACHE' };
  const source = 'https://www.dyson.co.jp/support/SV20';
  try {
    globalThis.fetch = async (_url, options) => {
      if (options.method === 'POST') { posts++; return Response.json({ jobId: String(posts).repeat(64) }); }
      const result = { status: 'verified', product: input, officialSources: { manualUrl: source }, analysis: {
        manufacturer: 'Dyson', model: input.modelNumber, analyzedAt: '2026-11-15T00:00:00Z', requiresUserReview: true,
        tasks: [{ name: `フィルター清掃 ${posts}`, recommendedIntervalDays: 30, steps: ['ほこりを取る'], tools: [], safetyCautions: [], evidence: [{ url: source }] }],
      } };
      return Response.json({ done: true, stage: 'official_manual_analysis', result,
        delivery: { token: 'a'.repeat(64), digest: publicKey(analysisDeliveryJson(result)), expiresAt: Date.now() + 86400_000 } });
    };
    const run = value => analyzeApplianceCareRequest(value, 'https://api.example.test', 1000, undefined, undefined, deliveries);
    assert.equal((await run(input)).analysis.tasks[0].name, 'フィルター清掃 1');
    assert.equal((await run({ ...input, forceReanalysis: true })).analysis.tasks[0].name, 'フィルター清掃 2');
    assert.equal((await run(input)).analysis.tasks[0].name, 'フィルター清掃 2'); assert.equal(posts, 2);
  } finally { globalThis.fetch = original; }
});

test('expired durable AI admissions retire without an automatic paid retry and legacy completed jobs still permit a new explicit reanalysis', async () => {
  const original = globalThis.fetch; let id = 'synthetic-expired-attempt', posts = 0; const ids = [];
  const deliveries = { read: async () => null, pending: async () => [], acknowledged: async () => {},
    save: async () => { throw new Error('A legacy server supplies no deletion receipt'); },
    admission: async (_owner, _key, proposed) => ({ id: id ??= proposed, jobId: null }), recordJob: async () => {},
    completeAdmission: async (_owner, _key, finished) => { if (id === finished) id = undefined; } };
  try {
    globalThis.fetch = async (_url, options) => {
      if (options.method === 'POST') { ids.push(options.headers['x-idempotency-key']); posts++;
        return Response.json(posts === 1 ? { status: 'error', code: 'REQUEST_CONFLICT', message: '合成した期限切れ' } : { jobId: 'f'.repeat(64) }); }
      return Response.json({ done: true, stage: 'official_manual_analysis', result: { status: 'not_found', message: '合成した旧版の結果' } });
    };
    const input = { ...request, modelNumber: 'SYNTHETIC-EXPIRED', forceReanalysis: true };
    assert.equal((await analyzeApplianceCareRequest(input, 'https://api.example.test', 1000, undefined, undefined, deliveries)).code, 'REQUEST_CONFLICT');
    assert.equal(posts, 1, 'a new paid job cannot start in the same operation');
    assert.equal((await analyzeApplianceCareRequest(input, 'https://api.example.test', 1000, undefined, undefined, deliveries)).status, 'not_found');
    assert.equal((await analyzeApplianceCareRequest(input, 'https://api.example.test', 1000, undefined, undefined, deliveries)).status, 'not_found');
    assert.equal(new Set(ids).size, 3);
  } finally { globalThis.fetch = original; }
});

test('mobile analysis sends a deletion receipt only after durable storage and retries lost acknowledgements without sending the result or PDF again', async () => {
  const { analysisDeliveryJson } = await import('../server/appliance-care-api/src/analysis-delivery-contract.mjs');
  const { publicKey } = await import('../server/appliance-care-api/src/public-access.mjs');
  const { flushAnalysisReceipts } = await import('../src/features/appliance-care/api-client.ts');
  const original = globalThis.fetch; const value = { status: 'not_found', message: '合成した配送検査結果' };
  const receipt = { token: 'a'.repeat(64), digest: publicKey(analysisDeliveryJson(value)), expiresAt: Date.now() + 86400_000 };
  let saved = null, jobId = null, acknowledged = false, failSave = true, failReceipt = true, receipts = 0; const admissions = [];
  const deliveries = { read: async () => null, admission: async (_owner, _key, id) => ({ id, jobId }),
    recordJob: async (_owner, _request, _id, accepted) => { jobId = accepted; }, completeAdmission: async () => {},
    save: async (owner, _request, delivery, result) => {
      assert.equal(owner, 'synthetic-owner');
      if (failSave) throw new Error('synthetic disk full');
      saved = { delivery, result };
    },
    pending: async () => saved && !acknowledged ? [saved.delivery] : [], acknowledged: async () => { acknowledged = true; } };
  try {
    globalThis.fetch = async (url, options) => {
      if (url.endsWith('/receipt')) {
        assert.ok(saved); assert.deepEqual(JSON.parse(options.body), receipt); receipts++;
        if (failReceipt) throw new Error('synthetic lost receipt response'); return Response.json({ acknowledged: true });
      }
      if (options.method === 'POST') { admissions.push(options.headers['x-idempotency-key']); return Response.json({ jobId: 'b'.repeat(64) }); }
      return Response.json({ done: true, stage: 'official_manual_analysis', result: value, delivery: receipt });
    };
    const input = { ...request, modelNumber: 'SYNTHETIC-DELIVERY' };
    assert.equal((await analyzeApplianceCareRequest(input, 'https://api.example.test', 1000, undefined, undefined, deliveries)).status, 'error');
    assert.equal(receipts, 0, 'no deletion on a failed SQLite commit');
    failSave = false;
    assert.deepEqual(await analyzeApplianceCareRequest(input, 'https://api.example.test', 1000, undefined, undefined, deliveries), value);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(admissions.length, 1, 'retry resumes the accepted job without posting the PDF again');
    assert.ok(saved); assert.equal(acknowledged, false);
    failReceipt = false;
    await flushAnalysisReceipts(deliveries, { userId: 'synthetic-owner', headers: async () => ({ authorization: 'Bearer synthetic' }) }, 'https://api.example.test');
    assert.equal(acknowledged, true); assert.equal(receipts, 2);
  } finally { globalThis.fetch = original; }
});

test('mobile analysis rejects a receipt for different result bytes before saving or acknowledging it', async () => {
  const original = globalThis.fetch; let saved = false, receiptSent = false;
  const deliveries = { read: async () => null, admission: async (_owner, _key, id) => ({ id, jobId: null }),
    recordJob: async () => {}, completeAdmission: async () => {},
    save: async () => { saved = true; }, pending: async () => [], acknowledged: async () => {} };
  try {
    globalThis.fetch = async (url, options) => {
      receiptSent ||= url.endsWith('/receipt');
      return Response.json(options.method === 'POST' ? { jobId: 'c'.repeat(64) } : { done: true, stage: 'official_manual_analysis',
        result: { status: 'not_found', message: '合成した結果' }, delivery: { token: 'd'.repeat(64), digest: 'e'.repeat(64), expiresAt: Date.now() + 10000 } });
    };
    assert.equal((await analyzeApplianceCareRequest({ ...request, modelNumber: 'SYNTHETIC-DIGEST' }, 'https://api.example.test', 1000, undefined, undefined, deliveries)).status, 'error');
    assert.equal(saved, false); assert.equal(receiptSent, false);
  } finally { globalThis.fetch = original; }
});

test('PDF-only mobile analysis submits no product fields and accepts the same-call extracted identity and tasks', async t => {
  const keys = configureManualUpload(t);
  const { analyzeUploadedManual, decodeUploadedManual } = await import('../server/appliance-care-api/src/uploaded-manual.mjs');
  const manual = syntheticManual(); const input = { identifyFromManual: true, manual };
  const decoded = decodeUploadedManual(manual); let calls = 0; let received;
  const output = await analyzeUploadedManual({ ...input, manual: decoded }, { analyzeUploaded: async () => ({ value: {
    product: { manufacturer: 'Dyson', productName: 'V12', modelNumbers: ['SV20'] }, tasks: [{ name: 'フィルター清掃',
      recommendedIntervalDays: null, recommendedConditions: ['汚れたとき'], steps: ['電源を切る。'], tools: [], safetyCautions: [], estimatedMinutes: null,
      evidence: [{ url: decoded.reference, pageOrSection: '1ページ' }] }],
  } }) });
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (_url, options) => {
      calls++;
      if (options.method === 'POST') {
        assert.equal(options.headers['content-type'], MANUAL_UPLOAD_CONTENT_TYPE);
        const bytes = Buffer.from(options.body);
        assert.equal(bytes.includes(decoded.bytes), false);
        const { requestKey } = readManualUploadEnvelope(bytes);
        const { manifest, chunks } = prepareEncryptedAnalysisQueueInput(bytes, requestKey);
        const owner = 'synthetic-owner';
        const jobId = publicJobId({ uid: owner }, options.headers['x-idempotency-key']);
        assert.throws(() => decodeAnalysisQueueInput(manifest, chunks, undefined, { owner, jobId, requestDigest: publicKey(requestKey) }), /安全な解析受付/u);
        received = decodeAnalysisQueueInput(manifest, chunks, undefined, { owner, jobId, requestDigest: publicKey(requestKey) }, keys);
        return Response.json({ jobId });
      }
      return Response.json({ done: true, stage: 'official_manual_analysis', result: output });
    };
    const result = await analyzeApplianceCareRequest(input, 'https://api.example.test');
    assert.deepEqual(received, { identifyFromManual: true, manual: decoded });
    assert.equal(calls, 2); assert.equal(result.status, 'verified'); assert.equal(result.product.modelNumber, 'SV20');
    assert.equal(result.analysis.tasks.length, 1);
    const invalid = await analyzeApplianceCareRequest({ ...input, manufacturer: 'partial' }, 'https://api.example.test');
    assert.equal(invalid.code, 'INVALID_REQUEST'); assert.equal(calls, 2, 'partial identity hints cannot trigger paid work');
  } finally { globalThis.fetch = original; }
});

async function syntheticXWingEncapsulation(recipient) {
  const { cipherText, sharedSecret } = xwing.encapsulate(recipient);
  const result = new Uint8Array(cipherText.length + sharedSecret.length);
  result.set(cipherText);
  result.set(sharedSecret, cipherText.length);
  sharedSecret.fill(0);
  return result;
}

test('a hybrid-configured mobile PDF survives the existing queue format and will not fall back to X25519', async t => {
  configureManualUpload(t);
  const previous = process.env.EXPO_PUBLIC_APPLIANCE_CARE_XWING_PUBLIC_KEY;
  const restoreKey = () => {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_APPLIANCE_CARE_XWING_PUBLIC_KEY;
    else process.env.EXPO_PUBLIC_APPLIANCE_CARE_XWING_PUBLIC_KEY = previous;
  };
  t.after(restoreKey);
  const seed = new Uint8Array(32).fill(17);
  process.env.EXPO_PUBLIC_APPLIANCE_CARE_XWING_PUBLIC_KEY = Buffer.from(xwing.keygen(seed).publicKey).toString('hex');
  const keys = readManualUploadPrivateKeys({ APPLIANCE_CARE_XWING_PRIVATE_KEYS: JSON.stringify([Buffer.from(seed).toString('hex')]) });
  const manual = syntheticManual();
  let posts = 0;
  const owner = 'synthetic-owner';
  const { decodeUploadedManual } = await import('../server/appliance-care-api/src/uploaded-manual.mjs');
  const source = decodeUploadedManual(manual);
  globalThis.syntheticPdfXWing = syntheticXWingEncapsulation;
  t.after(() => { delete globalThis.syntheticPdfXWing; });
  let requestKey; let jobId; let serverAdmissions = 0;
  const store = publicStoreFixture().store;
  const access = createPublicApiAccess({ store: {
    ...store,
    async admit(admission) {
      serverAdmissions++;
      requestKey = admission.requestKey;
      jobId = publicJobId(admission.principal, admission.idempotencyKey);
      const { manifest, chunks } = prepareEncryptedAnalysisQueueInput(admission.encryptedInput, requestKey);
      const context = { owner, jobId, requestDigest: publicKey(requestKey) };
      assert.deepEqual(decodeAnalysisQueueInput(manifest, chunks, undefined, context, keys), { identifyFromManual: true, manual: source });
      assert.throws(() => decodeAnalysisQueueInput(manifest, chunks, undefined, { ...context, jobId: 'f'.repeat(64) }, keys), /説明書PDF/u);
      return { jobId };
    },
  },
  verifyIdToken: async () => ({ uid: owner, firebase: { sign_in_provider: 'google.com' } }),
  verifyDevice: async () => ({ uid: owner, anonymous: false, deviceId: publicKey('hybrid-pdf-device'),
    installationId: 'synthetic-hybrid-installation', reinstallProtection: 'verified' }) });
  const server = createApplianceCareHttpServer({ publicAccess: { ...access, uploadKeyIds: [...keys.keys()] }, dependencies: {} });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const endpoint = `http://127.0.0.1:${server.address().port}/api/appliance-care/jobs`;
  const fetchBefore = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetchBefore; });
  globalThis.fetch = async (_url, options) => {
    if (options.method === 'POST') {
      posts++;
      const bytes = Buffer.from(options.body);
      assert.equal(options.headers['content-type'], HYBRID_MANUAL_UPLOAD.contentType);
      assert.equal(bytes.includes(source.bytes), false);
      assert.throws(() => readManualUploadEnvelope(bytes, LEGACY_MANUAL_UPLOAD), /説明書PDF/u);
      const mismatch = await fetchBefore(endpoint, { ...options, headers: { ...options.headers, 'content-type': LEGACY_MANUAL_UPLOAD.contentType } });
      assert.equal(mismatch.status, 400);
      await mismatch.body?.cancel();
      return fetchBefore(endpoint, options);
    }
    assert.ok(_url.endsWith(jobId));
    return Response.json({ done: true, stage: 'official_manual_analysis', result: { status: 'not_found', message: '合成した結果' } });
  };
  const input = { identifyFromManual: true, manual };
  assert.equal((await analyzeApplianceCareRequest(input, 'https://hybrid-api.example.test')).status, 'not_found');
  assert.equal(posts, 1);
  assert.equal(serverAdmissions, 1);
  assert.ok(requestKey.startsWith('encrypted-manual-v1:'), 'deduplication remains the same across upload formats');
  delete globalThis.syntheticPdfXWing;
  assert.equal((await analyzeApplianceCareRequest(input, 'https://hybrid-api.example.test')).code, 'ANALYSIS_INPUT_SECURITY_UNAVAILABLE');
  globalThis.syntheticPdfXWing = syntheticXWingEncapsulation;
  process.env.EXPO_PUBLIC_APPLIANCE_CARE_XWING_PUBLIC_KEY = 'invalid';
  assert.equal((await analyzeApplianceCareRequest(input, 'https://hybrid-malformed.example.test')).code, 'ANALYSIS_INPUT_SECURITY_UNAVAILABLE');
  assert.equal(posts, 1);
});

test('maximum PDF envelopes pass the public upload route, key-specific worker lease and private bucket limit', async t => {
  const { encryptManualUpload } = await import('../src/features/appliance-care/manual-upload-crypto.ts');
  const legacyKeys = configureManualUpload(t);
  const seed = Buffer.alloc(32, 23);
  const hybridKeys = readManualUploadPrivateKeys({ APPLIANCE_CARE_XWING_PRIVATE_KEYS: JSON.stringify([seed.toString('hex')]) });
  const allKeys = new Map([...legacyKeys, ...hybridKeys]);
  const previousHybrid = process.env.EXPO_PUBLIC_APPLIANCE_CARE_XWING_PUBLIC_KEY;
  t.after(() => {
    if (previousHybrid === undefined) delete process.env.EXPO_PUBLIC_APPLIANCE_CARE_XWING_PUBLIC_KEY;
    else process.env.EXPO_PUBLIC_APPLIANCE_CARE_XWING_PUBLIC_KEY = previousHybrid;
    delete globalThis.syntheticPdfXWing;
  });
  delete process.env.EXPO_PUBLIC_APPLIANCE_CARE_XWING_PUBLIC_KEY;
  globalThis.syntheticPdfXWing = syntheticXWingEncapsulation;

  // Whitespace before the trailer fills one PDF page without changing the xref offsets.
  const original = syntheticPdf();
  const trailer = original.indexOf('trailer');
  const pdf = Buffer.concat([original.subarray(0, trailer), Buffer.alloc(MAX_MANUAL_BYTES - original.length, 32), original.subarray(trailer)]);
  const manual = { base64: pdf.toString('base64'), rightsConfirmed: true };
  const principal = { uid: 'synthetic-max-owner', anonymous: false, deviceId: publicKey('synthetic-max-device'),
    installationId: 'synthetic-max-installation', reinstallProtection: 'verified' };
  let firestore;
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/u);
    const serverRequire = createRequire(new URL('../server/appliance-care-api/package.json', import.meta.url));
    const { initializeApp, deleteApp } = serverRequire('firebase-admin/app');
    const { getFirestore } = serverRequire('firebase-admin/firestore');
    const projectId = 'demo-pdf-' + randomUUID().slice(0, 8);
    const app = initializeApp({ projectId }, projectId);
    firestore = getFirestore(app);
    t.after(async () => { await firestore.terminate(); await deleteApp(app); });
  } else {
    firestore = publicStoreFixture().firestore;
  }
  const objects = new Map();
  assert.equal(LEGACY_MANUAL_UPLOAD.maximumBytes, 6_303_861);
  assert.equal(HYBRID_MANUAL_UPLOAD.maximumBytes, 6_304_965);
  let limit = LEGACY_MANUAL_UPLOAD.maximumBytes;
  let puts = 0;
  const analysisInputStore = createSupabaseAnalysisInputStore({
    APPLIANCE_CARE_INPUT_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
    APPLIANCE_CARE_INPUT_SUPABASE_SECRET: 'sb_secret_synthetic',
  }, async (url, options) => {
    const path = new URL(url).pathname;
    const name = path.split('/').at(-1);
    if (options.method === 'POST') {
      assert.equal(options.headers['content-type'], 'application/octet-stream');
      assert.match(path, /^\/storage\/v1\/object\/manual-analysis-inputs\/[0-9a-f-]+\.bin$/u);
      puts++;
      if (options.body.length > limit) return new Response(null, { status: 413 });
      objects.set(name, Buffer.from(options.body));
      return new Response(null, { status: 200 });
    }
    if (options.method === 'DELETE') {
      for (const key of JSON.parse(options.body).prefixes) objects.delete(key);
      return new Response(null, { status: 200 });
    }
    assert.match(path, /^\/storage\/v1\/object\/authenticated\/manual-analysis-inputs\//u);
    assert.ok(objects.has(name));
    return new Response(objects.get(name));
  });
  const gateway = createFirestoreUsageStore({ firestore, analysisInputStore,
    allowedUploadOwners: readManualUploadAdmission({ APPLIANCE_CARE_UPLOAD_ADMISSION: publicKey(principal.uid) }) });
  const oldWorker = createFirestoreUsageStore({ firestore, analysisInputStore, manualUploadPrivateKeys: legacyKeys });
  const worker = createFirestoreUsageStore({ firestore, analysisInputStore, manualUploadPrivateKeys: allKeys });
  const access = createPublicApiAccess({ store: gateway,
    verifyIdToken: async () => ({ uid: principal.uid, firebase: { sign_in_provider: 'google.com' } }),
    verifyDevice: async () => principal });
  const server = createApplianceCareHttpServer({ publicAccess: { ...access, uploadKeyIds: [...allKeys.keys()] }, dependencies: {} });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const route = 'http://127.0.0.1:' + server.address().port + '/api/appliance-care/jobs';
  await oldWorker.heartbeatAnalysisWorker();

  for (const [label, format] of [['v1', LEGACY_MANUAL_UPLOAD], ['v2', HYBRID_MANUAL_UPLOAD]]) {
    await t.test(label, async () => {
      const admission = 'synthetic-maximum-envelope-' + label;
      const identity = { manufacturer: 'Fixture', productName: 'PDF', modelNumber: label };
      // The client preserves product metadata bytes. A benign space-padded field exercises its exact 12 KiB ceiling.
      identity.manufacturer += ' '.repeat(MANUAL_METADATA_LIMIT - Buffer.byteLength(JSON.stringify(identity)));
      if (format === HYBRID_MANUAL_UPLOAD) {
        process.env.EXPO_PUBLIC_APPLIANCE_CARE_XWING_PUBLIC_KEY = Buffer.from(xwing.keygen(seed).publicKey).toString('hex');
      }
      const { body, contentType } = await encryptManualUpload({ ...identity, manual }, principal.uid, admission);
      assert.equal(body.byteLength, format.maximumBytes);
      assert.equal(contentType, format.contentType);
      const post = () => fetch(route, { method: 'POST', headers: { authorization: 'Bearer synthetic-test',
        'x-idempotency-key': admission, 'content-type': contentType }, body });
      const initialUsage = (await gateway.usage(principal)).used;
      if (format === HYBRID_MANUAL_UPLOAD) {
        const initialPuts = puts;
        const noLease = await post();
        assert.equal(noLease.status, 503);
        assert.equal((await noLease.json()).code, 'ANALYSIS_WORKER_UNAVAILABLE');
        assert.equal(puts, initialPuts);
        await worker.heartbeatAnalysisWorker();
        for (const undersizedLimit of [LEGACY_MANUAL_UPLOAD.maximumBytes, format.maximumBytes - 1]) {
          limit = undersizedLimit;
          const tooLarge = await post();
          assert.equal(tooLarge.status, 503);
          assert.equal((await tooLarge.json()).code, 'TEMPORARY_NETWORK_ERROR');
        }
        assert.equal(objects.size, 0);
        assert.equal((await gateway.usage(principal)).used, initialUsage);
        assert.equal(await gateway.lookupAdmission(principal, admission), null);
        limit = format.maximumBytes;
      }
      const beforePuts = puts;
      const accepted = await post();
      assert.equal(accepted.status, 202);
      const { jobId } = await accepted.json();
      const retry = await post();
      assert.equal(retry.status, 202);
      assert.equal((await retry.json()).jobId, jobId);
      assert.equal(puts, beforePuts + 1);
      assert.equal(objects.size, 1);
      assert.equal((await gateway.usage(principal)).used, initialUsage + 1);
      if (format === HYBRID_MANUAL_UPLOAD) assert.equal(await oldWorker.claimAnalysis(jobId), null);
      let calls = 0;
      const result = await runAnalysisQueueBatch({ store: format === LEGACY_MANUAL_UPLOAD ? oldWorker : worker,
        authorize: async () => {}, createDependencies: (_signal, options) => options,
        async analyze(input, { onInputAccepted }) {
          calls++;
          assert.equal(input.manual.pages, 1);
          assert.deepEqual(input.manual.bytes, pdf);
          assert.equal(input.modelNumber, label);
          onInputAccepted();
          return { status: 'verified', synthetic: true };
        }, monitor() {} });
      assert.equal(calls, 1);
      assert.equal(result.settled, 1);
      assert.equal((await gateway.read(principal, jobId)).result.status, 'verified');
      assert.equal(objects.size, 0);
    });
  }
});

test('PDF-only mobile results accept null identity when the care is bound to the uploaded manual', async t => {
  configureManualUpload(t);
  const { analyzeUploadedManual, decodeUploadedManual } = await import('../server/appliance-care-api/src/uploaded-manual.mjs');
  const manual = syntheticManual();
  const decoded = decodeUploadedManual(manual);
  const output = await analyzeUploadedManual({ identifyFromManual: true, manual: decoded }, { analyzeUploaded: async () => ({ value: {
    product: { manufacturer: null, productName: null, modelNumbers: [], category: null },
    tasks: [{ name: 'お手入れ', recommendedConditions: [], steps: ['電源を切る。'], tools: [], safetyCautions: [],
      evidence: [{ pageOrSection: '1' }] }],
  } }) });
  const fetchBefore = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetchBefore; });
  globalThis.fetch = async (_url, options) => options.method === 'POST'
    ? Response.json({ jobId: publicJobId({ uid: 'synthetic-owner' }, options.headers['x-idempotency-key']) })
    : Response.json({ done: true, stage: 'official_manual_analysis', result: output });
  const actual = await analyzeApplianceCareRequest({ identifyFromManual: true, manual }, 'https://api.example.test');
  assert.equal(actual.status, 'verified');
  assert.deepEqual(actual.product, { manufacturer: null, productName: null, modelNumber: null });
  assert.equal(actual.analysis.manufacturer, null);
  assert.equal(actual.analysis.tasks[0].evidence[0].url, decoded.reference);
});

test('a PDF covering many models preserves the full verified list through encrypted reanalysis', async t => {
  const keys = configureManualUpload(t);
  const { analyzeUploadedManual, decodeUploadedManual } = await import('../server/appliance-care-api/src/uploaded-manual.mjs');
  const { validateApplianceCareRequest } = await import('../server/appliance-care-api/src/service.mjs');
  const manual = syntheticManual(); const decoded = decodeUploadedManual(manual);
  decoded.pages = 1;
  const modelNumbers = Array.from({ length: 20 }, (_, index) => `${String(index).padStart(2, '0')}${'型'.repeat(118)}`);
  const identity = { manufacturer: '検査用メーカー', productName: '検査用製品', modelNumbers, modelEvidence: [{ modelNumber: modelNumbers[0], page: 1 }] };
  const analysis = { analyzeUploaded: async () => ({ value: { product: identity, tasks: [{ name: 'フィルター清掃',
    recommendedIntervalDays: null, recommendedConditions: ['汚れたとき'], steps: ['電源を切る。'], tools: [], safetyCautions: [], estimatedMinutes: null,
    evidence: [{ url: decoded.reference, pageOrSection: '1ページ' }] }] } }) };
  const result = await analyzeUploadedManual({ identifyFromManual: true, manual: decoded }, analysis);
  assert.equal(result.status, 'verified');
  assert.equal(result.product.modelNumber, modelNumbers.join(' / '));
  assert.equal(result.analysis.model, result.product.modelNumber);
  assert.deepEqual(result.product.modelPages, [1]);

  const { manufacturer, productName, modelNumber } = result.product;
  const request = { manufacturer, productName, modelNumber, identifyFromManual: true, manual, forceReanalysis: true };
  assert.equal(validateApplianceCareRequest({ ...request, modelNumber: `${modelNumber} / 追加のモデル` }), false);
  assert.equal(validateApplianceCareRequest({ ...request, modelNumber: `${modelNumbers[0]}超` }), false);
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.method === 'GET') return Response.json({ done: true, stage: 'official_manual_analysis', result });
    const bytes = Buffer.from(options.body);
    const { requestKey } = readManualUploadEnvelope(bytes);
    const { manifest, chunks } = prepareEncryptedAnalysisQueueInput(bytes, requestKey);
    const owner = 'synthetic-owner'; const jobId = publicJobId({ uid: owner }, options.headers['x-idempotency-key']);
    const received = decodeAnalysisQueueInput(manifest, chunks, undefined, { owner, jobId, requestDigest: publicKey(requestKey) }, keys);
    assert.equal(received.modelNumber, modelNumber);
    assert.equal((await analyzeUploadedManual(received, analysis)).product.modelNumber, modelNumber);
    return Response.json({ jobId });
  });
  assert.equal((await analyzeApplianceCareRequest(request, 'https://api.example.test')).product.modelNumber, modelNumber);
});

test('a lost PDF acceptance response uses persisted admission lookup and resends only on an explicit miss', async t => {
  configureManualUpload(t);
  const original = globalThis.fetch;
  try {
    for (const alreadyAccepted of [true, false]) {
      const calls = []; let storedId; let job; let attempts = 0;
      const result = { status: 'not_found', message: '検査用の解析結果' };
      const id = 'b'.repeat(64);
      const deliveries = { read: async () => null, pending: async () => [],
        admission: async (_user, _key, proposed) => ({ id: storedId ??= proposed, jobId: job }),
        recordJob: async (_user, _key, admitted, accepted) => { assert.equal(admitted, storedId); job = accepted; },
        completeAdmission: async () => {} };
      globalThis.fetch = async (url, options) => {
        calls.push([options.method, url]);
        if (options.method === 'POST') {
          assert.equal(options.headers['x-idempotency-key'], storedId);
          assert.ok(options.body.byteLength > 100);
          if (++attempts === 1) throw new TypeError('lost upload response');
          return Response.json({ jobId: id });
        }
        assert.equal(options.body, undefined);
        if (url.endsWith('/admission')) {
          assert.equal(options.headers['x-idempotency-key'], storedId);
          if (calls.length === 2) return Response.json({ error: 'lookup unavailable' }, { status: 503 });
          if (calls.length === 3) return Response.json({ status: 'error', code: 'RATE_LIMITED', message: '少し待って再試行してください。' }, { status: 429 });
          return alreadyAccepted ? Response.json({ jobId: id })
            : Response.json({ status: 'error', code: 'ADMISSION_NOT_FOUND', message: '未受付' }, { status: 404 });
        }
        assert.equal(url.endsWith(`/${id}`), true);
        return Response.json({ stage: 'official_manual_analysis', done: true, result });
      };
      const connectionFailures = [];
      const run = () => analyzeApplianceCareRequest({ identifyFromManual: true, manual: syntheticManual() },
        `https://admission-${alreadyAccepted}.example.test`, 2000, undefined, undefined, deliveries, {
          owner: 'synthetic-owner', id: 'synthetic-upload-id', manualDigest: 'a'.repeat(64), resuming: false,
          onConnectionError: () => connectionFailures.push(calls.length),
        });
      assert.equal((await run()).code, 'TEMPORARY_NETWORK_ERROR');
      assert.equal((await run()).code, 'TEMPORARY_NETWORK_ERROR');
      assert.equal((await run()).code, 'TEMPORARY_NETWORK_ERROR');
      assert.deepEqual(connectionFailures, [1], 'only the rejected upload reports a connection failure; HTTP 503 and 429 reached the server');
      assert.deepEqual(calls.map(([method]) => method), ['POST', 'GET', 'GET']);
      assert.deepEqual(await run(), result);
      assert.equal(attempts, alreadyAccepted ? 1 : 2);
      assert.equal(job, id);
    }
  } finally { globalThis.fetch = original; }
});

test('an unreadable completed paid result retains its original admission for retry instead of starting a second charge',async()=>{
  const original=globalThis.fetch;const ids=[],polled=[];let invalid=true;
  try{
    globalThis.fetch=async(_url,options)=>{
      if(options.method==='POST'){ids.push(options.headers['x-idempotency-key']);return Response.json({jobId:'synthetic-unreadable-result'});}
      polled.push(options.headers['x-idempotency-key']);
      return Response.json({stage:'official_manual_analysis',done:true,result:invalid?{status:'verified',analysis:null}
        :{status:'not_found',message:'合成した復旧結果'}});
    };
    const input={...request,modelNumber:'SYNTHETIC-MALFORMED-DONE',forceReanalysis:true};
    assert.equal((await analyzeApplianceCareRequest(input,'https://api.example.test')).code,'TEMPORARY_NETWORK_ERROR');
    invalid=false;assert.equal((await analyzeApplianceCareRequest(input,'https://api.example.test')).status,'not_found');
    assert.equal(ids.length,1);
    assert.deepEqual(polled,[ids[0],ids[0]],'retry the same paid admission when its returned result was unreadable');
    await analyzeApplianceCareRequest(input,'https://api.example.test');assert.equal(ids.length,2);assert.notEqual(ids[0],ids[1]);
  }finally{globalThis.fetch=original;}
});

for(const phase of ['start-fetch','start-body','poll-fetch','poll-body'])test(`appliance timeout settles an unresponsive ${phase} even when native transport ignores abort`,async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-11-07T00:00:00Z')});
  const original=globalThis.fetch;let release;let settled=false;let answer;
  try{
    globalThis.fetch=async(_url,options)=>{
      const start=options.method==='POST';const target=(start?'start':'poll');
      if(phase===`${target}-fetch`)return new Promise(resolve=>{release=()=>resolve(Response.json({status:'not_found',message:'遅れた合成応答'}));});
      if(phase===`${target}-body`)return {ok:true,json:()=>new Promise(resolve=>{release=()=>resolve({status:'not_found',message:'遅れた合成応答'});})};
      return Response.json({jobId:'synthetic-stalled-transport'});
    };
    const run=analyzeApplianceCareRequest({...request,modelNumber:`SYNTHETIC-${phase}`},'https://api.example.test',1000).then(value=>{
      settled=true;
      answer=value;
      return value;
    });
    while(!release)await new Promise(resolve=>setImmediate(resolve));
    t.mock.timers.tick(1000);await new Promise(resolve=>setImmediate(resolve));
    const timely=settled;release();await run;
    assert.equal(timely,true,'timeout must settle without waiting for the ignored native cancellation');
    assert.match(answer.message,/タイムアウト/);assert.notEqual(answer.status,'not_found');
  }finally{release?.();globalThis.fetch=original;}
});

for(const phase of ['fetch','body'])test(`account usage binding also respects its deadline when ${phase} ignores native abort`,async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-11-07T00:00:00Z')});
  const original=globalThis.fetch;const previous=process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL;let release;let settled=false;
  process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL='https://api.example.test';
  try{
    const user={uid:'binding-owner',getIdToken:async()=>'synthetic-id-token'};
    const module=loadNativeModule('src/platform/appliance-care/auth.ts',{
      'expo-crypto':{randomUUID:()=> 'synthetic-binding-request'},
      '../sharing/firebase-services':{isSharingConfigured:()=>true,getSharingServices:()=>({auth:{currentUser:user,authStateReady:async()=>{}}})},
      '../../features/appliance-care/api-client':{abortApplianceWait,isApplianceCareUsage},
    });
    const usage={limit:5,used:0,remaining:5,resetsAt:'2026-12-01T00:00:00Z'};
    globalThis.fetch=async()=>phase==='fetch'?new Promise(resolve=>{release=()=>resolve(Response.json({usage}));})
      :{ok:true,json:()=>new Promise(resolve=>{release=()=>resolve({usage});})};
    const pending=module.bindApplianceAccount(user.uid).then(value=>{settled=true;return value;},error=>{settled=true;return error;});
    while(!release)await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(10000);await new Promise(resolve=>setImmediate(resolve));
    const timely=settled;release();const result=await pending;assert.equal(timely,true);assert.ok(result instanceof Error);
  }finally{
    release?.();
    globalThis.fetch=original;
    if(previous===undefined)delete process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL;else process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL=previous;
  }
});

test('malformed API results are rejected before screens dereference them', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const payload of [
      { status: 'verified', product: null, officialSources: null, analysis: null },
      { status: 'ambiguous', candidates: [null] },
      { status: 'verified', product: request, officialSources: {}, analysis: { tasks: [null] } },
    ]) {
      globalThis.fetch = async () => Response.json(payload);
      const result = await analyzeApplianceCareRequest(request, 'https://api.example.test');
      assert.equal(result.status, 'error');
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('valid API errors retain their actionable message', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const payload = { status: 'error', code: 'RATE_LIMITED', message: '少し待って再試行してください。' };
    globalThis.fetch = async () => Response.json(payload, { status: 429 });
    assert.deepEqual(await analyzeApplianceCareRequest(request, 'https://api.example.test'), payload);
  } finally { globalThis.fetch = originalFetch; }
});

test('a rate-limited status read preserves the accepted job and resumes without another upload', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const jobId = 'a'.repeat(64), calls = [];
  let limited = true;
  const input = { ...request, modelNumber: 'SYNTHETIC-429-POLL' };
  globalThis.fetch = async (url, options) => {
    calls.push(options.method);
    if (options.method === 'POST') return Response.json({ jobId });
    assert.ok(url.endsWith(jobId));
    if (limited) return Response.json({ status: 'error', code: 'RATE_LIMITED', message: '合成した制限' }, { status: 429 });
    return Response.json({ done: true, stage: 'official_manual_analysis', result: { status: 'not_found', message: '合成した結果' } });
  };
  const run = () => analyzeApplianceCareRequest(input, 'https://api.example.test', 1000);
  assert.equal((await run()).code, 'TEMPORARY_NETWORK_ERROR');
  limited = false;
  assert.equal((await run()).status, 'not_found');
  assert.deepEqual(calls, ['POST', 'GET', 'GET']);
});

test('valid verified analysis still reaches the screen', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const payload = {
      status: 'verified', product: request,
      officialSources: { manualUrl: 'https://www.dyson.co.jp/support/SV20' },
      analysis: {
        manufacturer: 'Dyson', model: 'SV20', analyzedAt: '2026-10-25T00:00:00.000Z', requiresUserReview: true,
        tasks: [{ name: 'フィルター清掃', recommendedIntervalDays: 30, steps: ['ほこりを取る'], tools: [], safetyCautions: [],
          evidence: [{ url: 'https://www.dyson.co.jp/support/SV20' }] }],
      },
    };
    globalThis.fetch = async () => Response.json(payload);
    assert.deepEqual(await analyzeApplianceCareRequest(request, 'https://api.example.test'), payload);
  } finally { globalThis.fetch = originalFetch; }
});

test('stored analysis compatibility never weakens the review and source requirements for newly received API results', async () => {
  const originalFetch = globalThis.fetch;
  const source = 'https://www.dyson.co.jp/support/SV20';
  const task = { name: 'フィルター清掃', steps: ['冷水で洗う'], tools: [], safetyCautions: [], evidence: [{ url: source }], estimatedMinutes: 1 };
  const analysis = { manufacturer: 'Dyson', model: 'SV20', analyzedAt: '2026-10-28T00:00:00Z', requiresUserReview: true, tasks: [task] };
  const response = value => ({ status: 'verified', product: request, officialSources: { manualUrl: source }, analysis: value });
  try {
    for (const value of [
      { analyzedAt: analysis.analyzedAt, tasks: [] }, { ...analysis, tasks: [] }, { ...analysis, requiresUserReview: false },
      { ...analysis, analyzedAt: 'invalid' },
      ...[{ steps: [] }, { evidence: [] }, { evidence: [{ url: 'https://example.test/manual' }] }, { recommendedConditions: [''] },
        { recommendedConditions: '乾燥後' }, { recommendedIntervalDays: 0 }, { estimatedMinutes: -1 }].map(patch => ({ ...analysis, tasks: [{ ...task, ...patch }] })),
    ]) {
      globalThis.fetch = async () => Response.json(response(value));
      assert.equal((await analyzeApplianceCareRequest(request, 'https://api.example.test')).status, 'error');
    }
    globalThis.fetch = async () => Response.json(response(analysis));
    assert.deepEqual(await analyzeApplianceCareRequest(request, 'https://api.example.test'), response(analysis));
  } finally { globalThis.fetch = originalFetch; }
});

test('cancelled appliance requests make no network call and abort an in-flight request', async () => {
  const originalFetch = globalThis.fetch;
  try {
    let calls = 0; let requestSignal;
    globalThis.fetch = async (_url, options) => {
      calls++; requestSignal = options.signal;
      return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    };
    const cancelled = new AbortController(); cancelled.abort();
    assert.match((await analyzeApplianceCareRequest(request, 'https://api.example.test', 1000, undefined, cancelled.signal)).message, /中断/);
    assert.equal(calls, 0);
    const controller = new AbortController();
    const pending = analyzeApplianceCareRequest(request, 'https://api.example.test', 1000, undefined, controller.signal);
    await new Promise(resolve => setImmediate(resolve)); // Authentication precedes the first HTTP request.
    controller.abort();
    assert.match((await pending).message, /中断/);
    assert.equal(calls, 1); assert.equal(requestSignal.aborted, true);
  } finally { globalThis.fetch = originalFetch; }
});

test('appliance polling stops immediately after cancellation instead of requesting later job updates', async () => {
  const originalFetch = globalThis.fetch;
  try {
    let calls = 0; const controller = new AbortController();
    globalThis.fetch = async () => {
      calls++;
      return Response.json(calls === 1 ? { jobId: 'job' } : { stage: 'product_verification', done: false, pollAfterMs: 30000 });
    };
    const result = await analyzeApplianceCareRequest(request, 'https://api.example.test', 1000, () => controller.abort(), controller.signal);
    assert.match(result.message, /中断/); assert.equal(calls, 2);
  } finally { globalThis.fetch = originalFetch; }
});

test('appliance client rejects delayed results after cancellation even if fetch ignores abort', async () => {
  const originalFetch = globalThis.fetch;
  try {
    let resolve; const controller = new AbortController();
    globalThis.fetch = () => new Promise((done) => { resolve = done; });
    const pending = analyzeApplianceCareRequest(request, 'https://api.example.test', 1000, undefined, controller.signal);
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    resolve(Response.json({ status: 'error', code: 'UNEXPECTED_LATE_RESULT', message: 'stale' }));
    const result = await pending;
    assert.match(result.message, /中断/); assert.notEqual(result.code, 'UNEXPECTED_LATE_RESULT');
  } finally { globalThis.fetch = originalFetch; }
});

test('appliance API retries retain a lost paid admission ID but a later explicit reanalysis gets a fresh ID', async () => {
  const originalFetch = globalThis.fetch; const sent = [];
  try {
    globalThis.fetch = async (_url, options) => {
      sent.push(options.headers);
      if (sent.length === 1) throw new Error('synthetic connection lost after admission');
      return Response.json({ status: 'not_found', message: '合成した検索結果' });
    };
    const retry = { ...request, modelNumber: 'SYNTHETIC-IDEMPOTENCY', forceReanalysis: true };
    assert.equal((await analyzeApplianceCareRequest(retry, 'https://api.example.test')).status, 'error');
    assert.equal((await analyzeApplianceCareRequest(retry, 'https://api.example.test')).status, 'not_found');
    assert.equal((await analyzeApplianceCareRequest(retry, 'https://api.example.test')).status, 'not_found');
    assert.equal(sent[0]['x-idempotency-key'], sent[1]['x-idempotency-key']);
    assert.notEqual(sent[1]['x-idempotency-key'], sent[2]['x-idempotency-key']);
    assert.ok(sent.every(item => item.authorization === 'Bearer synthetic-client'));
  } finally { globalThis.fetch = originalFetch; }
});

test('appliance API usage metadata is validated before an untrusted quota value can reach native text', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const usage of [null, { remaining: { toString: null } }, { limit: 5, used: 4, remaining: 2, resetsAt: '2026-11-01T00:00:00Z' }]) {
      globalThis.fetch = async () => Response.json({ status: 'not_found', message: '合成した検索結果', usage });
      assert.equal((await analyzeApplianceCareRequest(request, 'https://api.example.test')).status, 'error');
    }
    const usage = { limit: 5, used: 4, remaining: 1, resetsAt: '2026-11-01T00:00:00Z' };
    globalThis.fetch = async () => Response.json({ status: 'not_found', message: '合成した検索結果', usage });
    assert.deepEqual((await analyzeApplianceCareRequest(request, 'https://api.example.test')).usage, usage);
  } finally { globalThis.fetch = originalFetch; }
});

test('appliance cancellation and timeout finish promptly while authentication is stalled and never send a late paid request', async () => {
  const originalFetch = globalThis.fetch; let release; let calls = 0;
  try {
    globalThis.syntheticApplianceAuthPause = new Promise(resolve => { release = resolve; });
    globalThis.fetch = async () => { calls++; throw new Error('must not start'); };
    const controller = new AbortController();
    const cancelled = analyzeApplianceCareRequest(request, 'https://api.example.test', 10_000, undefined, controller.signal);
    await new Promise(resolve => setImmediate(resolve)); controller.abort();
    assert.match((await cancelled).message, /中断/);
    assert.match((await analyzeApplianceCareRequest(request, 'https://api.example.test', 5)).message, /タイムアウト/);
    release(); await new Promise(resolve => setImmediate(resolve)); assert.equal(calls, 0);
  } finally { release?.(); delete globalThis.syntheticApplianceAuthPause; globalThis.fetch = originalFetch; }
});

test('an appliance analysis stays open past fifteen minutes and stops at twenty minutes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let jobSignal;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.method === 'POST') return Response.json({ jobId: 'f'.repeat(64) });
    jobSignal = options.signal;
    return new Promise(() => {});
  });
  const pending = analyzeApplianceCareRequest(request, 'https://api.example.test');
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(jobSignal);
  t.mock.timers.tick(900_001);
  assert.equal(jobSignal.aborted, false);
  t.mock.timers.tick(299_998);
  assert.equal(jobSignal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(jobSignal.aborted, true);
  assert.match((await pending).message, /タイムアウト/u);
});

test('appliance authenticated upload and polls explicitly reject redirects rather than forwarding credentials to another host', async t => {
  configureManualUpload(t);
  const originalFetch = globalThis.fetch; const sent = [];
  try {
    globalThis.fetch = async (_url, options) => {
      sent.push(options); assert.equal(options.redirect, 'error');
      return options.method === 'POST' ? Response.json({ jobId: 'synthetic-redirect-test' }, { status: 202 })
        : Response.json({ stage: 'official_manual_analysis', done: true, result: { status: 'error', code: 'ANALYSIS_FAILED', message: '合成した検査結果' } });
    };
    const value = { ...request, manual: syntheticManual() };
    const result = await analyzeApplianceCareRequest(value);
    assert.equal(result.status, 'error'); assert.equal(sent.length, 2);
    assert.equal(sent[0].headers['content-type'], MANUAL_UPLOAD_CONTENT_TYPE);
    assert.ok(sent[0].body instanceof ArrayBuffer);
    delete process.env.EXPO_PUBLIC_APPLIANCE_CARE_UPLOAD_KEY;
    assert.equal((await analyzeApplianceCareRequest(value)).code, 'ANALYSIS_INPUT_SECURITY_UNAVAILABLE');
    assert.equal(sent.length, 2, 'a missing recipient can never send a plaintext fallback');
  } finally { globalThis.fetch = originalFetch; }
});
