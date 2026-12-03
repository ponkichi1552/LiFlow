import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publicStoreFixture } from './helpers/appliance-public-store.mjs';
import { createFirestoreUsageStore } from '../server/appliance-care-api/src/firestore-usage-store.mjs';
import { createPublicApiAccess, publicKey, PUBLIC_API_POLICY } from '../server/appliance-care-api/src/public-access.mjs';
import { createApplianceCareHttpServer } from '../server/appliance-care-api/src/http-server.mjs';
import { analysisDeliveryJson } from '../server/appliance-care-api/src/analysis-delivery-contract.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
import { screenHarness } from './helpers/screen-harness.mjs';
import { loadNativeModule } from './helpers/native-module.mjs';
import * as manualDocument from '../src/features/appliance-care/manual-document.ts';
import { syntheticManual, syntheticPdf } from './helpers/synthetic-pdf.mjs';
import { applianceResult, withUploadedManual } from './helpers/sharing-v2-appliance.mjs';
import * as workPolicy from '../src/features/appliance-care/analysis-work.ts';
import { removeUnreferencedApplianceManualInside, storeApplianceManualInside } from '../src/platform/storage/appliance-manual-storage.ts';

const principal = uid => ({ uid, anonymous: false, deviceId: publicKey(uid), installationId: 'synthetic-installation-001' });
const input = uid => ({ principal: principal(uid), requestKey: 'synthetic-result', idempotencyKey: 'synthetic-delivery-attempt' });
const output = { status: 'not_found', message: '合成した解析結果' };
const workStoragePorts = {
  './repository.ts': { withPlannerDatabaseOperation: (_database, work) => work() },
  './isolated-transaction.ts': { withIsolatedSqliteTransaction: async (database, work) => {
    let value; await database.withTransactionAsync(async () => { value = await work(database); }); return value;
  } },
  './read-only-connection.ts': await import('../src/platform/storage/read-only-connection.ts'),
  './appliance-manual-storage.ts': { removeUnreferencedApplianceManualInside, storeApplianceManualInside },
  '../../features/appliance-care/analysis-work.ts': workPolicy,
  '../../features/appliance-care/manual-document.ts': manualDocument,
};

test('pending analysis result, PDF and receipt survive cold reopen without sharing or a second upload', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'liflow-analysis-db-'));
  const path = join(folder, 'test.sqlite');
  const storage = loadNativeModule('src/platform/storage/analysis-work.ts', workStoragePorts);
  const { deviceAnalysisDeliveries } = loadNativeModule('src/platform/storage/analysis-deliveries.ts', { ...workStoragePorts, './analysis-work.ts': storage });
  let file = createDatabase(path);
  t.after(async () => { file.connection.close(); await rm(folder, { recursive: true, force: true }); });
  file.connection.exec('CREATE TABLE appliance_manual_documents (sha256 TEXT PRIMARY KEY, byte_length INTEGER, content_base64 TEXT)');
  file.connection.exec('CREATE TABLE appliances (id TEXT PRIMARY KEY, analysis_json TEXT NOT NULL)');
  file.connection.exec('CREATE TABLE appliance_shared_copies (manual_digest TEXT)');
  const owner = 'owner'; const groupId = 'group'; const applianceId = 'retained';
  const target = { groupId, applianceId }; const id = 'one-paid-attempt'; const baseUrl = 'https://synthetic.invalid';
  const basis = { selection: { groupId, applianceId, revision: 'original' }, resolveOperationIds: ['previous'] };
  const manual = syntheticManual();
  const input = { owner, id, target, baseUrl, filename: 'manual.pdf', request: { identifyFromManual: true, forceReanalysis: true, manual }, basis };
  let work = storage.deviceAnalysisWork(file.database);
  assert.equal(await work.next(owner, baseUrl), null);
  assert.equal(await work.begin(input), id);
  assert.equal(await work.begin({ ...input, id: 'duplicate-tap' }), id);
  const sameWork = await work.next(owner, baseUrl);
  assert.equal(sameWork.id, id);
  assert.deepEqual(sameWork.basis, basis);
  assert.equal('manual' in sameWork.request, false, 'the durable request does not duplicate the PDF');
  assert.equal((await work.list(owner, 'other-group')).length, 0);
  assert.equal(await work.next('different-owner', baseUrl), null);
  const requestKey = 'reanalysis-key'; const jobId = 'accepted-server-job';
  let inbox = deviceAnalysisDeliveries(file.database);
  await inbox.admission(owner, requestKey, id);
  await inbox.recordJob(owner, requestKey, id, jobId);
  assert.equal(await work.markAttempt(owner, id), true);
  await work.retry(owner, id, Date.now(), true);
  file.connection.close(); file = createDatabase(path);
  work = storage.deviceAnalysisWork(file.database); inbox = deviceAnalysisDeliveries(file.database);
  const resumed = await work.next(owner, baseUrl);
  assert.equal(resumed.attempts, 1);
  assert.equal((await work.list(owner, groupId))[0].pendingStatus, 'network');
  assert.deepEqual(await inbox.admission(owner, requestKey, 'new-uuid'), { id, jobId });
  const result = withUploadedManual(applianceResult(), manual);
  result.product.modelNumber = null;
  result.analysis.model = null;
  const receipt = { token: 'a'.repeat(64), digest: publicKey(analysisDeliveryJson(result)), expiresAt: Date.now() + 100_000 };
  const delivery = { jobId, baseUrl, receipt };
  const checkpoint = { workId: id, manualDigest: resumed.manualDigest, requestKey, admissionId: id };
  file.connection.exec("CREATE TRIGGER simulated_disk_failure BEFORE UPDATE OF state ON appliance_analysis_work BEGIN SELECT RAISE(ABORT,'simulated failed commit'); END");
  await assert.rejects(inbox.save(owner, 'ordinary-key', delivery, result, manual, checkpoint), /failed commit/);
  assert.equal((await work.read(owner, target)).state, 'pending');
  assert.deepEqual(await inbox.pending(owner), []);
  file.connection.exec('DROP TRIGGER simulated_disk_failure');
  file.connection.exec("UPDATE appliance_manual_documents SET content_base64='dGVzdA=='");
  await assert.rejects(inbox.save(owner, 'ordinary-key', delivery, result, undefined, checkpoint));
  assert.deepEqual(await inbox.pending(owner), []);
  await inbox.save(owner, 'ordinary-key', delivery, result, manual, checkpoint);
  assert.equal(file.connection.prepare('SELECT content_base64 FROM appliance_manual_documents').get().content_base64, manual.base64);
  file.connection.close(); file = createDatabase(path);
  work = storage.deviceAnalysisWork(file.database); inbox = deviceAnalysisDeliveries(file.database);
  const ready = await work.read(owner, target, id);
  assert.equal(await work.read(owner, target, 'duplicate-tap'), null);
  assert.equal(await work.read(owner, { groupId: 'other', applianceId }, id), null);
  assert.deepEqual(ready.result, result);
  assert.deepEqual(ready.basis, basis);
  assert.equal(ready.state, 'ready');
  assert.equal(await work.markAttempt(owner, id), false, 'a stale pending read cannot start another upload');
  assert.equal(await work.read('different-owner', target), null);
  assert.equal(await work.next(owner, baseUrl), null);
  assert.deepEqual(await inbox.pending(owner), [delivery]);
  assert.equal(file.connection.prepare('SELECT COUNT(*) AS n FROM appliance_manual_documents').get().n, 1);
  await inbox.acknowledged(owner, jobId);
  assert.deepEqual((await work.read(owner, target)).result, result);
  await work.remove(owner, id);
  assert.equal(await work.read(owner, target), null);
  const replacement = 'another-paid-attempt';
  assert.equal(await work.begin({ ...input, id: replacement }), replacement);
  assert.equal(await work.read(owner, target, id), null);
  assert.equal((await work.read(owner, target, replacement)).id, replacement);
});

test('discarded and replaced analysis PDFs are removed only after their last local reference', async t => {
  const { connection, database } = createDatabase();
  t.after(() => connection.close());
  connection.exec(`CREATE TABLE appliance_manual_documents (sha256 TEXT PRIMARY KEY, byte_length INTEGER, content_base64 TEXT);
    CREATE TABLE appliances (id TEXT PRIMARY KEY, analysis_json TEXT NOT NULL);
    CREATE TABLE appliance_shared_copies (manual_digest TEXT);`);
  const { deviceAnalysisWork } = loadNativeModule('src/platform/storage/analysis-work.ts', workStoragePorts);
  const work = deviceAnalysisWork(database);
  const owner = 'analysis-owner'; const other = 'other-owner'; const baseUrl = 'https://example.invalid';
  const target = {};
  const oldManual = syntheticManual();
  const newManual = { ...oldManual, base64: syntheticPdf(2).toString('base64') };
  const begin = (account, id, manual, filename) => work.begin({ owner: account, id, target, baseUrl, filename, request: { identifyFromManual: true, manual } });
  const count = () => connection.prepare('SELECT count(*) AS n FROM appliance_manual_documents').get().n;

  await assert.rejects(work.begin({ owner, id: 'wrong-pdf', target: { applianceId: 'unidentified-appliance' }, baseUrl,
    requiredManualDigest: manualDocument.verifyManualContent(oldManual.base64).sha256,
    request: { identifyFromManual: true, forceReanalysis: true, manual: newManual } }), /新しい家電/u);
  assert.equal(count(), 0, 'a different PDF does not leave a stored input or pending paid job');
  assert.deepEqual(await work.list(owner), []);

  const originalName = 'サーキュレーターの取扱説明書.pdf';
  const replacementName = 'サーキュレーター改訂版.pdf';
  await begin(owner, 'old', oldManual, originalName);
  await work.remove(owner, 'old');
  assert.equal((await work.read(owner, target)).state, 'pending');
  await work.finish(owner, 'old', output);
  const [failed] = await work.list(owner);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.filename, originalName);
  assert.equal((await work.read(owner, target, failed.id)).filename, failed.filename);
  await begin(owner, 'new', newManual, replacementName);
  assert.equal(await work.read(owner, target, failed.id), null);
  assert.equal((await work.read(owner, target, 'new')).filename, replacementName);
  assert.equal(count(), 1, 'replacement releases an unreferenced old document');
  const { manualDigest } = await work.read(owner, target);
  await begin(other, 'second', newManual);
  await work.finish(owner, 'new', output);
  await work.remove(owner, 'new');
  assert.equal(count(), 1, 'another account still has a pending analysis of the same PDF');

  connection.prepare('INSERT INTO appliances VALUES (?,?)').run('saved-appliance', JSON.stringify({ manualSource: { sha256: manualDigest } }));
  await work.finish(other, 'second', output);
  await work.remove(other, 'second');
  assert.equal(count(), 1, 'the saved appliance still needs its PDF');
  await begin(owner, 'discarded', oldManual);
  await work.finish(owner, 'discarded', output);
  await work.remove(owner, 'discarded');
  assert.equal(count(), 1, 'discard releases the PDF with neither an appliance nor an analysis row');
});

async function analysisResumeFixture(t, analyze) {
  const { database, connection } = createDatabase();
  const owner = 'synthetic-owner'; const id = 'pending-analysis'; const target = {};
  const baseUrl = 'https://analysis.example.invalid';
  const previous = process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL;
  process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL = baseUrl;
  t.after(() => {
    connection.close();
    if (previous === undefined) delete process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL;
    else process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL = previous;
  });
  connection.exec('CREATE TABLE appliance_manual_documents (sha256 TEXT PRIMARY KEY, byte_length INTEGER, content_base64 TEXT)');
  const storage = loadNativeModule('src/platform/storage/analysis-work.ts', workStoragePorts);
  const deliveries = loadNativeModule('src/platform/storage/analysis-deliveries.ts', { ...workStoragePorts, './analysis-work.ts': storage });
  const storedManuals = loadNativeModule('src/platform/storage/appliance-manuals.ts', {
    ...workStoragePorts, '../../features/appliance-care/manual-document.ts': manualDocument,
    './appliance-access.ts': await import('../src/platform/storage/appliance-access.ts'), '../../features/sharing/crypto.ts': {},
  });
  const transport = t.mock.fn(analyze);
  const { resumeAnalysisWork } = loadNativeModule('src/platform/appliance-care/analysis-work.ts', {
    'expo-crypto': {}, '../../features/appliance-care/analysis-work': workPolicy,
    '../../features/appliance-care/api-client': { analyzeApplianceCareRequest: transport, applianceCareApiBaseUrl: () => baseUrl },
    '../storage/appliance-manuals': storedManuals, '../storage/analysis-work': storage, '../storage/analysis-deliveries': deliveries,
    '../sharing/firebase-services': { isSharingConfigured: () => true, getSharingServices: () => ({ auth: {
      authStateReady: async () => {}, currentUser: { uid: owner, isAnonymous: false },
    } }) },
  });
  const work = storage.deviceAnalysisWork(database);
  const manual = syntheticManual();
  await work.begin({ owner, id, baseUrl, target, request: { identifyFromManual: true, manual } });
  return { database, connection, work, owner, id, manual, target, transport, resume: options => resumeAnalysisWork(database, owner, options) };
}

test('the appliance tab shows persisted network and retry reasons and opens the same result after recovery', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const response = withUploadedManual(applianceResult(), syntheticManual());
  let finish;
  const replies = [
    { status: 'error', code: 'TEMPORARY_NETWORK_ERROR', message: '試験用の通信中断' },
    { status: 'error', code: 'TEMPORARY_NETWORK_ERROR', message: '試験用の受付制限' },
    new Promise(resolve => { finish = resolve; }),
  ];
  let started;
  const running = new Promise(resolve => { started = resolve; });
  const h = await analysisResumeFixture(t, async (_request, _url, _timeout, _stage, _signal, _inbox, work) => {
    if (replies.length === 3) work.onConnectionError();
    if (replies.length === 1) started();
    return replies.shift();
  });
  // Simulate an existing installation opened by both the old and the updated app.
  h.connection.exec('ALTER TABLE appliance_analysis_work DROP COLUMN retry_reason');
  const legacyRead = () => h.connection.prepare('SELECT state,result_json FROM appliance_analysis_work WHERE owner=? AND id=?').get(h.owner, h.id);
  const oldSchemaVersion = h.connection.prepare('PRAGMA user_version').get().user_version;
  const routes = [];
  let items = await h.work.list(h.owner);
  const tab = screenHarness('src/app/(tabs)/manual/index.tsx', {
    snapshot: () => ({ appliances: [] }), navigate: (...route) => routes.push(route),
    mocks: {
      '@/components/workspace-tab': { WorkspaceTab: ({ children }) => children },
      '@/hooks/use-workspace': { useWorkspace: () => ({ userId: h.owner }) },
      '@/features/appliance-care/use-analysis-work': { useAnalysisWorkList: () => ({ items }) },
    },
  });
  t.after(() => tab.unmount());
  const verify = async (state, suffix) => {
    items = await h.work.list(h.owner);
    assert.equal(items.length, 1);
    assert.equal(items[0].id, h.id);
    assert.equal(items[0].state, state);
    tab.render();
    tab.button('取扱説明書PDF、' + suffix);
  };
  await verify('pending', '解析中');
  for (const [label, reason] of [['通信の回復待ち', 'network'], ['再試行待ち', 'retry']]) {
    const { retryAt } = await h.resume();
    await verify('pending', label);
    assert.equal(items[0].pendingStatus, reason);
    assert.equal((await h.work.read(h.owner, h.target)).result, null);
    assert.deepEqual({ ...legacyRead() }, { state: 'pending', result_json: null });
    assert.equal(h.connection.prepare('PRAGMA user_version').get().user_version, oldSchemaVersion);
    assert.deepEqual(await h.work.list('other-owner'), []);
    t.mock.timers.tick(retryAt - Date.now());
    await verify('pending', label);
  }
  const resuming = h.resume();
  await running;
  try { await verify('pending', '解析中'); }
  finally { finish(response); await resuming; }
  await verify('ready', '結果を確認');
  await tab.press('取扱説明書PDF、結果を確認');
  assert.deepEqual(routes, [['push', { pathname: '/manual/appliance-care', params: { returnTo: '/manual', workId: h.id, applianceId: undefined } }]]);
  assert.equal(h.transport.mock.callCount(), 3);
});

test('a transient stored PDF read failure preserves the attempted analysis and retries with the same admission', async t => {
  const result = withUploadedManual(applianceResult(), syntheticManual());
  const h = await analysisResumeFixture(t, async () => result);
  await h.work.markAttempt(h.owner, h.id);
  const query = h.database.getFirstAsync;
  let busy = true;
  t.mock.method(h.database, 'getFirstAsync', async (sql, ...args) => {
    if (busy && sql.includes('SELECT content_base64')) { busy = false; throw new Error('SQLITE_BUSY'); }
    return query(sql, ...args);
  });
  await assert.rejects(h.resume(), /SQLITE_BUSY/);
  const pending = await h.work.read(h.owner, h.target);
  assert.equal(pending.id, h.id);
  assert.equal(pending.state, 'pending');
  assert.equal(pending.attempts, 1);
  assert.equal(h.transport.mock.callCount(), 0);
  assert.equal(await h.resume(), false);
  const call = h.transport.mock.calls[0].arguments;
  assert.equal(h.transport.mock.callCount(), 1);
  assert.deepEqual(call[0].manual, h.manual);
  const { onConnectionError, ...workIdentity } = call[6];
  assert.equal(typeof onConnectionError, 'function');
  assert.deepEqual(workIdentity, { owner: h.owner, id: h.id, manualDigest: pending.manualDigest, resuming: true });
  assert.deepEqual((await h.work.read(h.owner, h.target)).result, result);
});

test('an old local PDF still gets its first analysis while attempted work uses recovery only', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const result = withUploadedManual(applianceResult(), syntheticManual());
  let attempts = 0;
  const h = await analysisResumeFixture(t, async () => ++attempts === 1
    ? { status: 'error', code: 'TEMPORARY_NETWORK_ERROR', message: '試験用の通信中断' } : result);
  const age = id => h.connection.prepare('UPDATE appliance_analysis_work SET created_at=? WHERE id=?').run(Date.now() - 25 * 60 * 60_000, id);
  age(h.id);
  const scheduled = await h.resume();
  const first = h.transport.mock.calls[0].arguments[6];
  assert.equal(first.id, h.id);
  assert.equal(first.resuming, false);
  assert.equal(first.recoveryOnly, undefined);
  const attemptedAt = (await h.work.read(h.owner, h.target)).firstAttemptAt;
  assert.equal(attemptedAt, Date.now());
  t.mock.timers.tick(scheduled.retryAt - Date.now());
  assert.equal(await h.resume(), false);
  const retry = h.transport.mock.calls[1].arguments[6];
  assert.equal(retry.id, h.id);
  assert.equal(retry.resuming, true);
  assert.equal(retry.recoveryOnly, undefined, 'age is measured from the first possible upload, even if enqueued much earlier');
  assert.equal((await h.work.read(h.owner, h.target)).firstAttemptAt, attemptedAt);
  assert.equal((await h.work.read(h.owner, h.target)).state, 'ready');
  const attempted = 'attempted';
  const baseUrl = 'https://analysis.example.invalid';
  await h.work.begin({ owner: h.owner, id: attempted, baseUrl, target: h.target, request: { identifyFromManual: true, manual: h.manual } });
  await h.work.markAttempt(h.owner, attempted);
  age(attempted);
  h.connection.prepare('UPDATE appliance_analysis_work SET first_attempt_at=NULL WHERE id=?').run(attempted);
  assert.equal(await h.resume(), false);
  assert.equal(h.transport.mock.callCount(), 3);
  const restored = h.transport.mock.calls[2].arguments[6];
  assert.equal(restored.id, attempted);
  assert.equal(restored.resuming, true);
  assert.equal(restored.recoveryOnly, true);
});

for (const failure of ['missing', 'corrupt']) test(`a ${failure} stored PDF ends the pending analysis without a network request`, async t => {
  const h = await analysisResumeFixture(t, async () => { throw new Error('invalid PDF reached transport'); });
  if (failure === 'missing') h.connection.exec('DELETE FROM appliance_manual_documents');
  else h.connection.exec("UPDATE appliance_manual_documents SET content_base64='dGVzdA=='");
  assert.equal(await h.resume(), false);
  const saved = await h.work.read(h.owner, h.target);
  assert.equal(saved.state, 'failed');
  assert.equal(saved.result.code, 'INVALID_MANUAL');
  assert.equal(h.transport.mock.callCount(), 0);
});

test('a bounded analysis run leaves an active foreground request pending without starting or waiting for another upload', async t => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const result = withUploadedManual(applianceResult(), syntheticManual());
  const h = await analysisResumeFixture(t, async () => { started.resolve(); return response.promise; });
  const foreground = h.resume();
  await Promise.race([started.promise, foreground]);
  assert.equal(h.transport.mock.callCount(), 1);
  const joined = h.resume();
  const background = h.resume({ timeoutMs: 20_000 });
  try {
    const turn = new Promise(resolve => setImmediate(resolve, 'pending'));
    assert.equal(await Promise.race([background, turn]), true);
    assert.equal(await Promise.race([joined, turn]), 'pending');
    assert.equal((await h.work.read(h.owner, h.target)).state, 'pending');
  } finally {
    response.resolve(result);
    await Promise.all([foreground, joined, background]);
  }
  assert.equal(h.transport.mock.callCount(), 1);
  assert.equal((await h.work.read(h.owner, h.target)).state, 'ready');
});

test('a changed appliance endpoint and a corrupt work record do not block healthy pending analyses or resend an old PDF', async t => {
  const h = await analysisResumeFixture(t, async () => withUploadedManual(applianceResult(), syntheticManual()));
  const baseUrl = 'https://analysis.example.invalid';
  const request = { identifyFromManual: true, manual: h.manual };
  h.connection.prepare('UPDATE appliance_analysis_work SET base_url=? WHERE id=?').run('https://retired.example.invalid', h.id);
  await h.work.begin({ owner: h.owner, id: 'unreadable', target: { applianceId: 'bad' }, baseUrl, request });
  h.connection.exec("UPDATE appliance_analysis_work SET request_json='[',created_at=0 WHERE id='unreadable'");
  await h.work.begin({ owner: h.owner, id: 'healthy', target: { applianceId: 'healthy' }, baseUrl, request });
  assert.equal(await h.resume(), false);
  assert.equal((await h.work.read(h.owner, h.target)).result.code, 'JOB_NOT_FOUND');
  assert.equal((await h.work.read(h.owner, { applianceId: 'bad' })).state, 'failed');
  assert.equal((await h.work.read(h.owner, { applianceId: 'healthy' })).state, 'ready');
  assert.equal(h.transport.mock.callCount(), 1);
  assert.equal(h.transport.mock.calls[0].arguments[6].id, 'healthy');
  await h.work.begin({ owner: h.owner, id: 'explicit-new', target: h.target, baseUrl, request });
  assert.equal((await h.work.next(h.owner, baseUrl)).id, 'explicit-new');
});

test('analysis content is erased only by the authenticated owner exact durable receipt and survives wrong missing and premature receipts', async () => {
  const f = publicStoreFixture(); const accepted = await f.store.admit(input('a'));
  const bogus = { token: 'a'.repeat(64), digest: 'b'.repeat(64), expiresAt: Date.now() + 1000 };
  assert.equal(await f.store.acknowledgeResult({ uid: 'a' }, accepted.jobId, bogus), false);
  await f.store.finish(accepted, output);
  const delivered = await f.store.read(principal('a'), accepted.jobId);
  assert.deepEqual(delivered.result, output, 'a GET is not a durable receipt');
  assert.equal(delivered.delivery.digest, publicKey(analysisDeliveryJson(output)));
  for (const [owner, receipt] of [['b', delivered.delivery], ['a', { ...delivered.delivery, token: bogus.token }],
    ['a', { ...delivered.delivery, digest: bogus.digest }], ['a', { ...delivered.delivery, expiresAt: delivered.delivery.expiresAt + 1 }]]) {
    assert.equal(await f.store.acknowledgeResult({ uid: owner }, accepted.jobId, receipt), false);
    assert.deepEqual((await f.store.read(principal('a'), accepted.jobId)).result, output);
  }
  assert.equal(await f.store.acknowledgeResult({ uid: 'a' }, accepted.jobId, delivered.delivery), true);
  const record = f.records.get(`applianceApi/v1/jobs/${accepted.jobId}`);
  assert.equal('result' in record, false); assert.equal('delivery' in record, false); assert.equal('inputManifest' in record, false);
  assert.equal(JSON.stringify(record).includes(output.message), false);
  assert.equal(await f.store.acknowledgeResult({ uid: 'a' }, accepted.jobId, delivered.delivery), true, 'lost HTTP acknowledgement can be retried');
  const restart = createFirestoreUsageStore({ firestore: f.firestore });
  assert.equal((await restart.admit(input('a'))).created, false);
  assert.equal((await restart.usage(principal('a'))).used, 1, 'erasure never repeats/refunds paid work');
});

test('AI deletion receipts remain usable without paid access or native attestation but never bypass owner authentication', async () => {
  const f = publicStoreFixture(); const accepted = await f.store.admit(input('a')); await f.store.finish(accepted, output);
  const { delivery } = await f.store.read(principal('a'), accepted.jobId); let paidChecks = 0;
  const access = createPublicApiAccess({ store: f.store,
    subscriptions: { handle: async () => false, service: { assertActive() { paidChecks++; throw new Error('synthetic expired subscription'); } } },
    verifyIdToken: async token => {
      if (!['a', 'b'].includes(token)) throw new Error('synthetic invalid');
      return { uid: token, firebase: { sign_in_provider: 'google.com' } };
    } });
  const server = createApplianceCareHttpServer({ publicAccess: access, subscriptionAccess: undefined });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/appliance-care/jobs/${accepted.jobId}/receipt`;
  try {
    for (const [token, expected] of [['invalid', 401], ['b', 404], ['a', 200], ['a', 200]]) {
      const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(delivery) });
      assert.equal(response.status, expected);
    }
    assert.equal(paidChecks, 0);
  } finally { server.closeAllConnections(); server.close(); }
});

test('AI unreceived content expires in twenty four hours while immutable admission hashes prevent a paid replay', async () => {
  let at = Date.now(); const f = publicStoreFixture({ now: () => at }); const accepted = await f.store.admit(input('a'));
  await f.store.finish(accepted, output); const { delivery } = await f.store.read(principal('a'), accepted.jobId);
  assert.equal(delivery.expiresAt - at, 86400_000); assert.equal(PUBLIC_API_POLICY.retentionMs, 86400_000);
  at = delivery.expiresAt;
  assert.equal(await f.store.read(principal('a'), accepted.jobId), null);
  assert.equal(await f.store.acknowledgeResult({ uid: 'a' }, accepted.jobId, delivery), false);
  await assert.rejects(f.store.admit(input('a')), error => error.code === 'REQUEST_CONFLICT');
});

test('device analysis inbox commits the PDF and result atomically before acknowledging and keeps receipts recoverable across connection restart', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = createDatabase();
  f.connection.exec('CREATE TABLE appliance_manual_documents(sha256 TEXT PRIMARY KEY,byte_length INTEGER,content_base64 TEXT)');
  let manualChecks = 0;
  const manualVerifier = { ...manualDocument, verifyManualContent(...args) { manualChecks++; return manualDocument.verifyManualContent(...args); } };
  const manualStorage = loadNativeModule('src/platform/storage/appliance-manual-storage.ts', {
    '../../features/appliance-care/manual-document.ts': manualVerifier,
  });
  const { deviceAnalysisDeliveries } = loadNativeModule('src/platform/storage/analysis-deliveries.ts', {
    './repository.ts': { withPlannerDatabaseOperation: (_database, work) => work() },
    './isolated-transaction.ts': { withIsolatedSqliteTransaction: async (database, work) => {
      let value;
      await database.withTransactionAsync(async () => { value = await work(database); });
      return value;
    } },
    './appliance-manual-storage.ts': manualStorage, '../../features/appliance-care/manual-document.ts': manualVerifier,
    './analysis-work.ts': { notifyAnalysisWork() {} },
  });
  const store = deviceAnalysisDeliveries(f.database); const saved = { jobId: 'a'.repeat(64), baseUrl: 'https://synthetic.invalid',
    receipt: { token: 'b'.repeat(64), digest: 'c'.repeat(64), expiresAt: Date.now() + 100000 } };
  assert.equal(deviceAnalysisDeliveries(f.database), store, 'all callers on one connection share receipt serialization');
  assert.equal(await store.hasPending(), false);
  assert.equal(f.connection.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='appliance_analysis_deliveries'").get().n, 0, 'an empty check cannot add AI tables to cold startup');
  f.connection.exec(`CREATE TABLE appliance_analysis_admissions (owner TEXT NOT NULL,request_key TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,PRIMARY KEY(owner,request_key));
    INSERT INTO appliance_analysis_admissions VALUES('a','request','first-attempt');`);
  let changes = 0; const stop = store.subscribe(() => { changes++; });
  assert.deepEqual(await store.admission('a', 'request', 'retry-attempt'), { id: 'first-attempt', jobId: null });
  await store.recordJob('a', 'request', 'first-attempt', saved.jobId);
  await store.recordJob('a', 'request', 'different-attempt', 'different-job');
  assert.deepEqual(await store.admission('a', 'request', 'retry-attempt'), { id: 'first-attempt', jobId: saved.jobId });
  f.connection.exec("CREATE TRIGGER synthetic_save_failure BEFORE INSERT ON appliance_analysis_deliveries BEGIN SELECT RAISE(ABORT,'synthetic full disk'); END");
  await assert.rejects(store.save('a', 'request', saved, output, syntheticManual()), /synthetic full disk/);
  assert.equal(manualChecks, 1, 'the inbox validates the PDF once per save attempt');
  assert.equal(changes, 0, 'a failed save cannot wake receipt delivery');
  assert.deepEqual(await store.pending('a'), []);
  assert.equal(f.connection.prepare('SELECT count(*) AS n FROM appliance_manual_documents').get().n, 0, 'no partial PDF transaction');
  f.connection.exec('DROP TRIGGER synthetic_save_failure');
  await store.save('a', 'request', saved, output, syntheticManual());
  assert.equal(manualChecks, 2);
  assert.equal(changes, 1); assert.equal(await store.hasPending(), true);
  assert.deepEqual(await deviceAnalysisDeliveries(f.database).pending('a'), [saved]);
  for (let index = 1; index <= 32; index++) {
    await store.save('a', `old-request-${index}`, { ...saved, jobId: index.toString(16).padStart(64, '0'), baseUrl: 'https://retired.example.invalid' }, output);
  }
  f.connection.exec("UPDATE appliance_analysis_deliveries SET saved_at=0 WHERE base_url LIKE '%retired%'");
  assert.deepEqual(await store.pending('a', saved.baseUrl), [saved]);
  assert.equal(await store.hasPending('b', saved.baseUrl), false);
  assert.deepEqual(await store.read('a', 'request'), output); assert.equal(await store.read('b', 'request'), null);
  await store.acknowledged('b', saved.jobId); assert.equal((await store.pending('a', saved.baseUrl)).length, 1);
  await store.acknowledged('a', saved.jobId);
  assert.deepEqual(await store.pending('a', saved.baseUrl), []);
  assert.deepEqual(await store.read('a', 'request'), output);
  await store.completeAdmission('a', 'request', 'wrong-attempt');
  assert.deepEqual(await store.admission('a', 'request', 'new'), { id: 'first-attempt', jobId: saved.jobId });
  await store.completeAdmission('a', 'request', 'first-attempt');
  assert.deepEqual(await store.admission('a', 'request', 'new'), { id: 'new', jobId: null });
  t.mock.timers.setTime(Date.now() - 5000);
  const newer = { ...output, message: '合成した最新の解析結果' };
  await store.save('a', 'request', { ...saved, jobId: 'd'.repeat(64) }, newer, syntheticManual());
  assert.deepEqual(await store.read('a', 'request'), newer, 'a clock rollback cannot make a previous job newer than a later reanalysis');
  stop(); f.connection.close();
});
