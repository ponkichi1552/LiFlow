import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
import { uploadedApplianceResult } from './helpers/sharing-v2-appliance.mjs';
import { applianceTaskCadenceKey } from '../src/features/appliance-care/persistence-policy.ts';

const repository = await import('../src/platform/storage/repository.ts');

const personal = 'src/app/(tabs)/manual/appliance-care.tsx';
const workId = 'test-receipt';
const owner = 'test-owner';

for (const shared of [false, true]) {
  test(`${shared ? 'shared' : 'personal'} pending appliance analysis survives a failed refresh and retries only the original receipt read`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const database = {};
    const groupId = shared ? 'test-group' : undefined;
    const pending = { id: workId, filename: 'test.pdf', state: 'pending', result: null };
    let notify, failing = false, reads = 0, submissions = 0;
    const screen = screenHarness(shared ? 'src/features/sharing/v2-ui/appliance-screen.tsx' : personal, {
      database, params: { workId }, effectDependencies: true, effect: callback => callback(),
      ...(shared ? { exportName: 'V2ApplianceScreen', props: { mode: 'applianceReview', workId, personalDatabase: database,
        model: { viewerUserId: owner, plan: { groupId, chores: [] } }, actions: {}, onBack() {} } } : {}),
      mocks: {
        '@/hooks/use-workspace': { useWorkspace: () => ({ userId: owner }) },
        '@/platform/appliance-care/analysis-work': { startAnalysisWork() { submissions++; } },
        '@/platform/storage/analysis-work': {
          subscribeAnalysisWork(callback) { notify = callback; return () => {}; },
          deviceAnalysisWork: () => ({ async read(uid, target, id) {
            assert.deepEqual([uid, target.groupId, id], [owner, groupId, workId]);
            reads++;
            if (failing) throw new Error('read unavailable');
            return reads === 1 ? pending : { ...pending, state: 'failed',
              result: { status: 'error', code: 'INVALID_MANUAL', message: '別のPDFを選んでください。' } };
          } }),
        },
      },
    });
    t.after(() => screen.unmount());
    await screen.flush();
    assert.match(screen.text(), /test.pdf.*解析中/u);
    failing = true; notify(); await screen.flush();
    for (const delay of [400, 1_200, 3_000]) { t.mock.timers.tick(delay); await screen.flush(); }
    assert.equal(reads, 5);
    assert.match(screen.text(), /test.pdf/u);
    failing = false;
    await screen.press('解析状況を確認');
    await screen.flush(); await screen.flush();
    assert.match(screen.text(), /別のPDFを選んでください/u);
    assert.deepEqual([reads, submissions], [6, 0]);
  });
}

async function reanalysis(t, { failRead = false, failWrite = false, failRemoval = false } = {}) {
  const { database, connection } = createDatabase();
  t.after(() => connection.close());
  await repository.initializeLocalDatabase(database);
  const { result, manual } = uploadedApplianceResult();
  const { applianceId } = await repository.saveReviewedApplianceCare(database,
    { ...result.product, manualUrl: result.officialSources.manualUrl }, result.analysis,
    result.analysis.tasks.map(task => ({ task, userIntervalDays: 47 })), manual, null, owner);
  const read = () => repository.loadApplianceCareReviewContext(database, applianceId, owner);
  const { appliance } = await read();
  const received = { ...result, analysis: { ...result.analysis, analyzedAt: '2026-12-10T12:00:00.000Z' } };
  const work = { id: workId, state: 'ready', manualDigest: received.analysis.manualSource.sha256,
    basis: { personalUpdatedAt: appliance.updatedAt }, result: received };
  const calls = { reads: 0, writes: 0, removals: 0, submissions: 0 };
  const screen = screenHarness(personal, { database, params: { workId, applianceId },
    effectDependencies: true, effect: callback => callback(), mocks: {
      '@/hooks/use-workspace': { useWorkspace: () => ({ userId: owner }) },
      '@/features/appliance-care/use-analysis-work': { useTargetAnalysisWork: () => ({ focused: true, value: work }) },
      '@/platform/appliance-care/analysis-work': { startAnalysisWork() { calls.submissions++; } },
      '@/platform/storage/analysis-work': { deviceAnalysisWork: () => ({ async remove(uid, id) {
        calls.removals++;
        assert.deepEqual([uid, id], [owner, workId]);
        if (failRemoval) throw new Error('receipt cleanup unavailable');
      } }) },
      '@/platform/storage/repository': { ...repository,
        async loadApplianceCareReviewContext(...args) {
          if (++calls.reads === 2 && failRead) throw new Error('transient read failure before save');
          return repository.loadApplianceCareReviewContext(...args);
        },
        async saveReviewedApplianceCare(...args) {
          if (++calls.writes === 1 && failWrite) throw new Error('transient write failure');
          return repository.saveReviewedApplianceCare(...args);
        },
      },
    } });
  t.after(() => screen.unmount());
  for (let i = 0; i < 5; i++) await screen.flush();
  return { screen, calls, read, received, database, appliance };
}

test('retrying the initial review read preserves custom cycles and saves the same analysis without a second upload', async t => {
  const { screen, calls, read, received } = await reanalysis(t, { failRead: true });
  assert.equal(calls.writes, 0);
  await screen.press('解析結果の保存を再試行');
  await screen.flush();
  assert.match(screen.text(), /解析結果を保存しました/u);
  const saved = await read();
  assert.equal(saved.appliance.analysis.analyzedAt, received.analysis.analyzedAt);
  assert.deepEqual(saved.chores.map(chore => chore.userIntervalDays), [47, 47]);
  assert.deepEqual([calls.writes, calls.removals, calls.submissions], [1, 1, 0]);
});

test('a failed local receipt cleanup does not report the committed appliance as unsaved', async t => {
  const { screen, calls, read, received } = await reanalysis(t, { failRemoval: true });
  assert.equal((await read()).appliance.analysis.analyzedAt, received.analysis.analyzedAt);
  assert.match(screen.text(), /解析結果を保存しました/u);
  assert.doesNotMatch(screen.text(), /解析結果を保存できませんでした|解析結果の保存を再試行/u);
  assert.deepEqual([calls.writes, calls.removals, calls.submissions], [1, 1, 0]);
});

test('a newer appliance revision cannot be overwritten by retrying a failed review read', async t => {
  const { screen, calls, read, database, appliance } = await reanalysis(t, { failRead: true });
  await repository.renamePersonalAppliance(database, appliance.id, appliance.updatedAt, '寝室', owner, () => {});
  await screen.press('解析結果の保存を再試行');
  await screen.flush();
  const saved = await read();
  assert.equal(saved.appliance.displayName, '寝室');
  assert.equal(saved.appliance.analysis.analyzedAt, appliance.analysis.analyzedAt);
  assert.deepEqual([calls.removals, calls.submissions], [0, 0]);
  assert.doesNotMatch(screen.text(), /解析結果を保存しました/u);
});

test('retrying a failed analysis write preserves a newer cycle while applying edits to a different task', async t => {
  const { screen, read, database, appliance, calls } = await reanalysis(t, { failWrite: true });
  const taskName = 'フィルター清掃';
  const filter = (await read()).chores.find(chore => chore.applianceTaskName === taskName);
  await repository.setApplianceTaskCycle(database, appliance.id, {
    taskName, days: 36, expectedCadence: applianceTaskCadenceKey(filter), analysisUpdatedAt: appliance.updatedAt,
  }, owner);
  await screen.change('フィルター清掃の周期', '４７'); // The same value, normalized, must not overwrite the newer edit.
  await screen.change('水滴を拭くの周期', '１８');
  const retry = screen.button('解析結果の保存を再試行');
  retry.props.onPress(); retry.props.onPress(); await screen.flush();
  const saved = await read();
  assert.equal(saved.chores.find(chore => chore.id === filter.id).userIntervalDays, 36);
  assert.equal(saved.chores.find(chore => chore.applianceTaskName === '水滴を拭く').userIntervalDays, 18);
  assert.deepEqual([calls.writes, calls.removals, calls.submissions], [2, 1, 0]);
});

test('the review cycle input refuses exponential notation and accepts full-width decimal digits', async t => {
  const { screen, read } = await reanalysis(t);
  const filterDays = async () => (await read()).chores.find(chore => chore.applianceTaskName === 'フィルター清掃').userIntervalDays;
  await screen.change('フィルター清掃の周期', '1e2');
  await screen.press('周期の変更を保存');
  assert.equal(await filterDays(), 47);
  assert.match(screen.text(), /1〜3650日/u);
  await screen.change('フィルター清掃の周期', '４５');
  await screen.press('周期の変更を保存');
  assert.equal(await filterDays(), 45);
});

test('a transient local PDF check restores page links without another library mutation or opening the PDF', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { result } = uploadedApplianceResult();
  let checks = 0;
  const screen = screenHarness('src/features/appliance-care/appliance-detail-content.tsx', {
    exportName: 'ApplianceDetailContent', effectDependencies: true, effect: callback => callback(),
    props: { database: {}, owner, context: { appliance: { ...result.product, id: 'stored', displayName: '掃除機',
      analysis: result.analysis, officialManualUrl: result.officialSources.manualUrl }, chores: [] } },
    mocks: { '@/platform/storage/appliance-manuals': { async hasScopedApplianceManual(_db, digest, scope) {
      assert.equal(digest, result.analysis.manualSource.sha256);
      assert.deepEqual(scope, { id: 'stored', owner, kind: 'appliance' });
      if (++checks === 1) throw new Error('SQLITE_BUSY');
      return true;
    } } },
  });
  t.after(() => screen.unmount());
  await screen.flush();
  assert.equal(checks, 1);
  assert.throws(() => screen.button('説明書の1ページを開く'), /missing button/u);
  t.mock.timers.tick(400);
  await screen.flush();
  screen.button('説明書の1ページを開く');
  assert.equal(checks, 2);
});

test('a delayed manual-page press never opens the new page after the visible reference changes', async t => {
  const { result } = uploadedApplianceResult();
 const props = { database: {}, accessKey: 'test', readScope: { kind: 'appliance', owner, id: 'stored' },
    digest: result.analysis.manualSource.sha256, page: 1, label: '掃除機' };
  const opened = [];
  const screen = screenHarness('src/features/appliance-care/appliance-manual-action.tsx', {
    exportName: 'ApplianceManualAction', props, focusDependencies: true, effectDependencies: true,
    effect: callback => callback(), layoutEffect: callback => callback(), mocks: {
      './open-saved-manual': { openSavedManual: async ({ present, digest, isCurrent }) => present([], digest, isCurrent) },
      '../../platform/appliance-care/manual-viewer': { async prepareManualPage(_bytes, _digest, page) { opened.push(page); } },
    },
  });
  t.after(() => screen.unmount());
  const previous = screen.button('説明書の1ページを開く');
  props.page = 2; screen.render();
  previous.props.onPress(); await screen.flush();
  assert.deepEqual(opened, []);
  await screen.press('説明書の2ページを開く');
  assert.deepEqual(opened, [2]);
});
