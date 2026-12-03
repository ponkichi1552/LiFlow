import assert from 'node:assert/strict';
import { createDatabase } from './helpers/sqlite.mjs';
import './helpers/typescript-loader.mjs';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplianceTaskCycleConflict, applianceTaskCadenceKey } from '../src/features/appliance-care/persistence-policy.ts';
import { syntheticManual, syntheticPdf } from './helpers/synthetic-pdf.mjs';
import { withUploadedManual } from './helpers/sharing-v2-appliance.mjs';

const repository = await import('../src/platform/storage/repository.ts');
const { createPlannerRefreshController } = await import('../src/features/planner/refresh-controller.ts');


function task(name, intervalDays, evidenceUrl, step) {
  return {
    name,
    ...(intervalDays !== undefined ? { recommendedIntervalDays: intervalDays } : {}),
    ...(intervalDays === undefined ? { recommendedConditions: ['汚れが気になったとき'] } : {}),
    steps: [step],
    tools: ['やわらかい布'],
    safetyCautions: ['電源を切る'],
    estimatedMinutes: 5,
    evidence: [{ url: evidenceUrl, pageOrSection: 'お手入れ' }],
  };
}

function analysis(modelNumber, tasks, analyzedAt) {
  return {
    manufacturer: 'Dyson',
    model: modelNumber,
    tasks,
    analyzedAt,
    requiresUserReview: true,
  };
}

function product(productName, modelNumber) {
  return {
    manufacturer: 'Dyson',
    productName,
    modelNumber,
    category: '掃除機',
    officialProductUrl: 'https://www.dyson.co.jp/products/vacuum-cleaners',
    manualUrl: `https://www.dyson.co.jp/support/journey/${modelNumber}`,
  };
}

test('reanalysis keeps a shared PDF until the last saved appliance replaces it', async t => {
  const { database, connection } = createDatabase();
  t.after(() => connection.close());
  await repository.initializeLocalDatabase(database);
  const original = syntheticManual();
  const replacement = { ...original, base64: syntheticPdf(2).toString('base64') };
  const save = (id, manual) => {
    const identity = product(id, id);
    const analyzed = analysis(id, [task('外側を拭く', undefined, identity.manualUrl, 'ほこりを取る')], '2026-10-24T01:00:00.000Z');
    const draft = withUploadedManual({ analysis: analyzed }, manual);
    return repository.saveReviewedApplianceCare(database, { ...identity, applianceId: id, manualUrl: draft.officialSources.manualUrl },
      draft.analysis, draft.analysis.tasks.map(item => ({ task: item })), manual);
  };
  const count = () => connection.prepare('SELECT count(*) AS n FROM appliance_manual_documents').get().n;
  await save('appliance-a', original);
  await save('appliance-b', original);
  assert.equal(count(), 1);
  await save('appliance-a', replacement);
  assert.equal(count(), 2);
  await save('appliance-b', replacement);
  assert.equal(count(), 1);
  assert.equal(connection.prepare('SELECT content_base64 FROM appliance_manual_documents').get().content_base64, replacement.base64);
});

test('unprinted identity survives local save and same-PDF reanalysis without replacing a different manual', async t => {
  const { database, connection } = createDatabase();
  t.after(() => connection.close());
  await repository.initializeLocalDatabase(database);
  const original = syntheticManual();
  const replacement = { ...original, base64: syntheticPdf(2).toString('base64') };
  const identity = { manufacturer: null, productName: null, modelNumber: null, category: 'air_purifier' };
  const draft = withUploadedManual({ analysis: {
    manufacturer: null, model: null, tasks: [task('フィルターを掃除', 30, 'unused', '電源を切る。')],
    analyzedAt: '2026-10-24T01:00:00.000Z', requiresUserReview: true,
  } }, original);
  const save = (product, result, manual, id) => repository.saveReviewedApplianceCare(database,
    { ...product, ...(id ? { applianceId: id } : {}), manualUrl: result.officialSources.manualUrl },
    result.analysis, result.analysis.tasks.map(item => ({ task: item })), manual);
  const { applianceId } = await save(identity, draft, original);
  const read = () => repository.loadApplianceCareReviewContext(database, applianceId);
  const { appliance, chores } = await read();
  assert.equal(appliance.displayName, '空気清浄機');
  assert.equal(appliance.manufacturer, null);
  assert.equal(appliance.productName, null);
  assert.equal(appliance.modelNumber, null);
  assert.equal(chores.length, 1);
  const reanalysis = { ...draft, analysis: { ...draft.analysis, manufacturer: '別の読み取り', model: 'OTHER', modelPages: [1] } };
  await save({ ...identity, manufacturer: '別の読み取り', modelNumber: 'OTHER' }, reanalysis, original, applianceId);
  const saved = (await read()).appliance;
  assert.equal(saved.manufacturer, null);
  assert.equal(saved.modelNumber, null);
  assert.equal(saved.analysis.modelPages, undefined);
  const different = withUploadedManual(draft, replacement);
  await assert.rejects(save(identity, different, replacement, applianceId), /新しい家電/u);
  assert.equal((await read()).appliance.analysis.manualSource.sha256, draft.analysis.manualSource.sha256);
});

test('setting and changing a single saved appliance cycle preserves the analysis and other chore settings', async t => {
  const { database, connection } = createDatabase(); t.after(() => connection.close());
  await repository.initializeLocalDatabase(database);
  const identity = product('周期設定の掃除機', 'QA-CYCLE');
  const conditional = task('汚れを確認', undefined, identity.manualUrl, '外側を拭く');
  const recurring = task('フィルターを掃除', 30, identity.manualUrl, 'フィルターを外す');
  const result = await repository.saveReviewedApplianceCare(database, identity, analysis('QA-CYCLE', [conditional, recurring], '2026-10-24T01:00:00.000Z'),
    [{ task: conditional }, { task: recurring }]);
  const id = result.applianceId;
  const before = await repository.loadApplianceCareReviewContext(database, id);
  assert.deepEqual(before.chores.map(chore => chore.applianceTaskName), [recurring.name]);
  const save = (taskName, days, previous) => repository.setApplianceTaskCycle(database, id, {
    analysisUpdatedAt: before.appliance.updatedAt, taskName, days, expectedCadence: applianceTaskCadenceKey(previous),
  });
  await assert.rejects(save(conditional.name, 0), RangeError);
  const submissions = await Promise.allSettled([save(conditional.name, 14), save(conditional.name, 15)]);
  const saved = submissions[0].value;
  assert.equal(saved.userIntervalDays, 14);
  assert.ok(submissions[1].reason instanceof ApplianceTaskCycleConflict);
  assert.equal(saved.enabled, true);
  assert.equal(connection.prepare('SELECT initial_pending FROM chore_state WHERE chore_id = ?').get(saved.id).initial_pending, 1);
  assert.ok(connection.prepare('SELECT member_id FROM chore_assignments WHERE chore_id = ?').get(saved.id));
  await repository.updateChoreDefinition(database, { ...saved, enabled: false, instructions: ['自分の手順'] });
  connection.prepare(`INSERT INTO chore_completions (id, household_id, chore_id, completed_at, source, schedule_entry_id, outcome)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run('cycle-history', repository.LOCAL_HOUSEHOLD_ID, saved.id, '2026-10-20T10:00:00.000Z', 'inApp', 'cycle-history-entry', 'completed');
  const changed = await save(conditional.name, 21, saved);
  assert.equal(changed.id, saved.id);
  assert.equal(changed.userIntervalDays, 21);
  assert.equal(changed.enabled, false);
  assert.deepEqual(changed.instructions, ['自分の手順']);
  await assert.rejects(save(conditional.name, 15, saved), ApplianceTaskCycleConflict);
  const after = await repository.loadApplianceCareReviewContext(database, id);
  assert.deepEqual(after.appliance, before.appliance);
  assert.deepEqual(after.chores.find(chore => chore.applianceTaskName === recurring.name), before.chores[0]);
  assert.deepEqual(after.chores.find(chore => chore.id === saved.id), JSON.parse(JSON.stringify(changed)));
  assert.ok(connection.prepare('SELECT id FROM chore_completions WHERE id = ?').get('cycle-history'));
});

test('appliance display names avoid a repeated manufacturer and preserve stored source data and custom names', async () => {
  const { connection, database } = createDatabase();
  try {
    await repository.initializeLocalDatabase(database);
    const identity = product('Dyson V12 Detect Slim', 'SV20');
    const careTask = task('フィルター清掃', 30, identity.manualUrl, '清掃手順');
    const draft = analysis('SV20', [careTask], '2026-10-26T00:00:00.000Z');
    const saved = await repository.saveReviewedApplianceCare(database, identity, draft, [{ task: careTask }]);
    const expected = 'Dyson V12 Detect Slim（SV20）';
    assert.equal(connection.prepare('SELECT display_name FROM appliances WHERE id = ?').get(saved.applianceId).display_name, expected);
    const legacyName = 'Dyson Dyson V12 Detect Slim（SV20）';
    connection.prepare('UPDATE appliances SET display_name = ? WHERE id = ?').run(legacyName, saved.applianceId);
    const snapshot = await repository.loadPlannerSnapshot(database, '2026-10-26');
    assert.equal(snapshot.appliances.find((item) => item.id === saved.applianceId).displayName, expected);
    const context = await repository.loadApplianceCareReviewContext(database, saved.applianceId);
    assert.equal(context.appliance.displayName, expected);
    assert.equal(context.appliance.productName, identity.productName);
    assert.deepEqual(context.appliance.analysis, draft);
    assert.equal(connection.prepare('SELECT display_name FROM appliances WHERE id = ?').get(saved.applianceId).display_name, legacyName);
    connection.prepare('UPDATE appliances SET display_name = ? WHERE id = ?').run('リビングの掃除機', saved.applianceId);
    assert.equal((await repository.loadApplianceCareReviewContext(database, saved.applianceId)).appliance.displayName, 'リビングの掃除機');
  } finally { connection.close(); }
});

test('saving appliance care refreshes the shared snapshot; reading its detail preserves the cache', async () => {
  const { connection, database } = createDatabase();
  try {
    await repository.initializeLocalDatabase(database);
    const controller = createPlannerRefreshController({
      load: async () => ({
        snapshot: repository.readCachedPlannerSnapshot(database) ?? await repository.loadPlannerSnapshot(database),
        canPublishWidget: true,
      }),
      weather: async () => null,
      publish: () => {},
    });
    await controller.refresh();
    const before = controller.getSnapshot().snapshot;
    const careTask = task('フィルター清掃', 30, 'https://www.dyson.co.jp/support/journey/SV20#filter', '清掃手順');
    const saved = await repository.saveReviewedApplianceCare(database, product('V12 Detect Slim', 'SV20'),
      analysis('SV20', [careTask], new Date().toISOString()), [{ task: careTask }]);
    assert.equal(repository.readCachedPlannerSnapshot(database), null);
    await controller.refresh();
    const after = controller.getSnapshot().snapshot;
    assert.notEqual(after, before);
    assert.equal(after.appliances.some((item) => item.id === saved.applianceId), true);
    assert.equal(after.chores.some((item) => item.applianceId === saved.applianceId), true);
    await repository.loadApplianceCareReviewContext(database, saved.applianceId);
    assert.equal(repository.readCachedPlannerSnapshot(database), after);
  } finally { connection.close(); }
});

test('native appliance details and legacy tasks open from the committed owner view during a planner write', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'liflow-appliance-detail-'));
  const path = join(directory, 'personal.db');
  const { database, connection } = createDatabase(path);
  t.after(() => { connection.close(); rmSync(directory, { recursive: true }); });
  await repository.initializeLocalDatabase(database);
  const identity = product('掃除機', 'QA-DETAIL');
  const care = task('ブラシ点検', 7, identity.manualUrl, '毛を取る');
  const saved = await repository.saveReviewedApplianceCare(database, identity,
    analysis(identity.modelNumber, [care], '2026-10-24T00:00:00.000Z'), [{ task: care }]);
  const { appliance, chores } = await repository.loadApplianceCareReviewContext(database, saved.applianceId);
  connection.prepare('UPDATE appliances SET local_owner_uid=? WHERE id=?').run('owner', appliance.id);
  const legacy = { ...chores[0], id: 'legacy', applianceCareSource: identity };
  delete legacy.applianceId;
  const add = connection.prepare('INSERT INTO chore_definitions(id, household_id, name, enabled, definition_json) VALUES(?,?,?,?,?)');
  add.run(legacy.id, appliance.householdId, legacy.name, 0, JSON.stringify(legacy));
  add.run('other', appliance.householdId, 'other', 1, JSON.stringify({ ...legacy, id: 'other', applianceId: 'another-appliance' }));
  const definitionCounts = [];
  database.withExclusiveTransactionAsync = async work => {
    const peer = createDatabase(path);
    const getAll = peer.database.getAllAsync;
    peer.database.getAllAsync = async (sql, ...params) => {
      const rows = await getAll(sql, ...params);
      if (sql.includes('chore_definitions')) definitionCounts.push(rows.length);
      return rows;
    };
    try { await peer.database.withTransactionAsync(() => work(peer.database)); }
    finally { peer.connection.close(); }
  };
  let start, finish;
  const started = new Promise(resolve => { start = resolve; });
  const held = new Promise(resolve => { finish = resolve; });
  const write = repository.withPlannerDatabaseOperation(database, async () => {
    connection.exec('BEGIN');
    connection.prepare('UPDATE appliances SET display_name=? WHERE id=?').run('新しい名前', appliance.id);
    start();
    await held;
    connection.exec('COMMIT');
  });
  await started;
  let timer;
  try {
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('detail waited for the planner')), 2000); });
    const [current, denied] = await Promise.race([Promise.all([
      repository.loadApplianceCareReviewContext(database, appliance.id, 'owner'),
      repository.loadApplianceCareReviewContext(database, appliance.id, 'other'),
    ]), timeout]);
    assert.equal(denied, null);
    assert.equal(current.appliance.displayName, appliance.displayName);
    assert.deepEqual(current.chores.map(chore => chore.id).sort(), [chores[0].id, legacy.id].sort());
    assert.deepEqual(definitionCounts, [2], 'only the matching and legacy tasks cross the SQLite boundary');
  } finally { clearTimeout(timer); finish(); await write; }
  assert.equal((await repository.loadApplianceCareReviewContext(database, appliance.id, 'owner')).appliance.displayName, '新しい名前');
});

test('repository saves and retrieves appliance snapshots, separates no-cycle tasks, distinguishes same-category appliances, and preserves overrides and history on reanalysis', async () => {
  const { connection, database } = createDatabase();
  try {
    await repository.initializeLocalDatabase(database);
    const firstRunSnapshot = await repository.loadPlannerSnapshot(database, '2026-10-24');
    assert.equal(firstRunSnapshot.settings.setupCompleted, false);
    assert.equal(firstRunSnapshot.settings.notificationsEnabled, false);

    const originalTasks = [
      task('フィルター清掃', 30, 'https://www.dyson.co.jp/support/journey/SV20#filter', '旧手順'),
      task('汚れを確認', undefined, 'https://www.dyson.co.jp/support/journey/SV20#care', '条件時の手順'),
    ];
    const initial = await repository.saveReviewedApplianceCare(
      database,
      product('V12 Detect Slim', 'SV20'),
      analysis('SV20', originalTasks, '2026-10-24T00:00:00.000Z'),
      [
        { task: originalTasks[0], userIntervalDays: 60 },
        { task: originalTasks[1] },
      ],
    );

    assert.equal(initial.scheduledTaskCount, 1);
    assert.equal(initial.noCycleTaskCount, 1);
    const firstContext = await repository.loadApplianceCareReviewContext(database, initial.applianceId);
    assert.equal(firstContext.appliance.analysis.tasks.length, 2);
    assert.equal(firstContext.appliance.analysis.tasks[1].evidence[0].pageOrSection, 'お手入れ');
    assert.equal(firstContext.chores.length, 1);
    const firstChore = firstContext.chores[0];
    assert.equal(firstChore.userIntervalDays, 60);
    assert.equal(firstChore.manufacturerRecommendedIntervalDays, 30);
    assert.equal(firstChore.applianceCareSource.evidence[0].url, originalTasks[0].evidence[0].url);
    const changedIdentityTask = task('別製品の手入れ', 30, 'https://www.dyson.co.jp/support/journey/OTHER#care', '手順');
    await assert.rejects(repository.saveReviewedApplianceCare(
      database,
      { ...product('別製品', 'OTHER'), applianceId: initial.applianceId },
      analysis('OTHER', [changedIdentityTask], '2026-10-24T00:30:00.000Z'),
      [{ task: changedIdentityTask }],
    ), /再解析で変更できません/u);

    connection.prepare(`
      INSERT INTO chore_completions
      (id, household_id, chore_id, completed_at, source, schedule_entry_id, outcome)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run('history-1', repository.LOCAL_HOUSEHOLD_ID, firstChore.id, '2026-10-20T10:00:00.000Z', 'inApp', 'entry-1', 'completed');

    const revisedTask = task('フィルター清掃', 30, 'https://www.dyson.co.jp/support/journey/SV20#filter-update', '新手順');
    await repository.saveReviewedApplianceCare(
      database,
      { ...product('V12 Detect Slim', 'SV20'), applianceId: initial.applianceId },
      analysis('SV20', [revisedTask], '2026-10-24T01:00:00.000Z'),
      [{ task: revisedTask }],
    );

    const revisedContext = await repository.loadApplianceCareReviewContext(database, initial.applianceId);
    assert.equal(revisedContext.appliance.analysis.tasks[0].steps[0], '新手順');
    assert.equal(revisedContext.appliance.analysis.tasks[0].evidence[0].url, revisedTask.evidence[0].url);
    assert.equal(revisedContext.chores.length, 1);
    assert.equal(revisedContext.chores[0].id, firstChore.id);
    assert.equal(revisedContext.chores[0].instructions[0], '新手順');
    assert.equal(revisedContext.chores[0].userIntervalDays, 60);
    assert.equal(revisedContext.chores[0].manufacturerRecommendedIntervalDays, 30);
    const snapshotAfterReanalysis = await repository.loadPlannerSnapshot(database, '2026-10-24');
    assert.equal(snapshotAfterReanalysis.completions.some((item) => item.id === 'history-1'), true);
    assert.equal(snapshotAfterReanalysis.chores.some((item) => item.name.includes('汚れを確認')), false);

    const secondTasks = [task('ブラシの点検', 14, 'https://www.dyson.co.jp/support/journey/OTHER#brush', '点検手順')];
    const second = await repository.saveReviewedApplianceCare(
      database,
      product('別の掃除機', 'OTHER'),
      analysis('OTHER', secondTasks, '2026-10-24T02:00:00.000Z'),
      [{ task: secondTasks[0] }],
    );
    assert.notEqual(second.applianceId, initial.applianceId);
    const secondContext = await repository.loadApplianceCareReviewContext(database, second.applianceId);
    assert.equal(secondContext.appliance.modelNumber, 'OTHER');
    assert.equal(secondContext.chores.length, 1);
    assert.notEqual(secondContext.chores[0].id, revisedContext.chores[0].id);
  } finally {
    connection.close();
  }
});

test('a scoped personal nickname survives PDF review, rejects stale or other-owner edits and can return to the product name', async t => {
  const { database, connection } = createDatabase();
  t.after(() => connection.close());
  await repository.initializeLocalDatabase(database);
  const identity = product('扇風機', 'QA-F1');
  const manual = syntheticManual();
  const result = withUploadedManual({ analysis: analysis(identity.modelNumber,
    [task('外側を拭く', 7, identity.manualUrl, '布で拭く')], '2026-10-24T01:00:00.000Z') }, manual);
  const save = expected => repository.saveReviewedApplianceCare(database, { ...identity, applianceId: 'fan-1', manualUrl: result.officialSources.manualUrl },
    result.analysis, result.analysis.tasks.map(task => ({ task })), manual, expected, 'owner');
  await save(null);
  const get = () => repository.loadApplianceCareReviewContext(database, 'fan-1', 'owner');
  const before = await get();
  const rename = (revision, nickname, viewer, guard = () => {}) => repository.renamePersonalAppliance(database, 'fan-1', revision, nickname, viewer, guard);
  await assert.rejects(rename(before.appliance.updatedAt, '別居室', 'other'), ApplianceTaskCycleConflict);
  await assert.rejects(rename(before.appliance.updatedAt, '別居室', null), ApplianceTaskCycleConflict);
  let checks = 0;
  await assert.rejects(rename(before.appliance.updatedAt, '持ち越さない呼び名', 'owner', () => {
    if (++checks === 2) throw new Error('viewer changed');
  }), /viewer changed/);
  assert.deepEqual((await get()).appliance, before.appliance);
  const updated = await rename(before.appliance.updatedAt, '  書斎の扇風機  ', 'owner');
  await assert.rejects(rename(before.appliance.updatedAt, '古い画面', 'owner'), ApplianceTaskCycleConflict);
  const named = await get();
  assert.deepEqual(named.appliance, { ...before.appliance, ...updated, displayName: '書斎の扇風機' });
  assert.deepEqual(named.chores, before.chores);
  assert.equal(await repository.loadApplianceCareReviewContext(database, 'fan-1', 'other'), null);
  await save(updated.updatedAt);
  const reanalyzed = await get();
  assert.equal(reanalyzed.appliance.displayName, '書斎の扇風機');
  assert.equal(reanalyzed.appliance.localOwnerUid, 'owner');
  await rename(reanalyzed.appliance.updatedAt, '', 'owner');
  assert.equal((await get()).appliance.displayName, before.appliance.displayName);
});
