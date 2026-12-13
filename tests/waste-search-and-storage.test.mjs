import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { searchWasteTypes } from '../src/features/waste/waste-types.ts';
import { formatJapaneseDate } from '../src/domain/scheduling/local-date.ts';
import { createDatabase } from './helpers/sqlite.mjs';
const repository = await import('../src/platform/storage/repository.ts');

test('waste suggestions search Japanese readings immediately and normalize kana and gomi variants', () => {
  for (const query of ['かね', 'かねん', 'カネン', '可燃ゴミ', 'もえる']) assert.equal(searchWasteTypes(query)[0].label, '可燃ごみ', query);
  assert.equal(searchWasteTypes('びん')[0].label, 'びん');
  assert.equal(searchWasteTypes('かん')[0].label, '缶');
  for (const query of ['ふねん', 'しげん', 'ぺっと', 'ぷら', 'しんぶん', 'だんぼ', 'でんち', 'そだい']) assert.ok(searchWasteTypes(query).length, query);
  assert.deepEqual(searchWasteTypes(''), []);
  assert.deepEqual(searchWasteTypes('見つからない区分'), []);
  assert.ok(searchWasteTypes('ごみ').length > 20);
});

test('waste creation, edit, one-time hiding, restore and deletion persist without changing other weeks', async () => {
  const h = createDatabase();
  try {
    await repository.initializeLocalDatabase(h.database);
    await repository.saveWeeklyWasteSchedule(h.database, { id: 'qa-waste', label: '可燃ごみ', collectionWeekdays: [1, 1, 4] });
    let snapshot = await repository.loadPlannerSnapshot(h.database);
    assert.deepEqual(snapshot.wasteSchedules.find((item) => item.id === 'qa-waste').collectionWeekdays, [1, 4]);
    const upcoming = snapshot.upcomingWasteDates.filter((item) => item.scheduleId === 'qa-waste');
    assert.ok(upcoming.length > 1);
    await repository.setWasteOccurrenceHidden(h.database, 'qa-waste', upcoming[0].date, true);
    snapshot = await repository.loadPlannerSnapshot(h.database);
    assert.equal(snapshot.hiddenWasteDates.length, 1);
    assert.equal(snapshot.upcomingWasteDates.some((item) => item.date === upcoming[0].date), false);
    assert.equal(snapshot.upcomingWasteDates.some((item) => item.date === upcoming[1].date), true);
    await repository.setWasteOccurrenceHidden(h.database, 'qa-waste', upcoming[0].date, false);
    snapshot = await repository.loadPlannerSnapshot(h.database);
    assert.equal(snapshot.hiddenWasteDates.length, 0);
    assert.equal(snapshot.upcomingWasteDates.length, upcoming.length);
    await repository.saveWeeklyWasteSchedule(h.database, { id: 'qa-waste', label: '資源ごみ', collectionWeekdays: [2] });
    snapshot = await repository.loadPlannerSnapshot(h.database);
    assert.equal(snapshot.wasteSchedules.length, 1);
    assert.equal(snapshot.wasteSchedules[0].label, '資源ごみ');
    await repository.deleteWeeklyWasteSchedule(h.database, 'qa-waste');
    snapshot = await repository.loadPlannerSnapshot(h.database);
    assert.equal(snapshot.wasteSchedules.length, 0);
  } finally { h.connection.close(); }
});

test('waste persistence rejects invalid weekdays, labels and nonexistent dates', async () => {
  const h = createDatabase();
  try {
    await repository.initializeLocalDatabase(h.database);
    for (const collectionWeekdays of [[], [0], [8], [1.5]]) await assert.rejects(repository.saveWeeklyWasteSchedule(h.database,
      { label: '可燃ごみ', collectionWeekdays }));
    await assert.rejects(repository.saveWeeklyWasteSchedule(h.database, { label: ' ', collectionWeekdays: [1] }));
    await assert.rejects(repository.setWasteOccurrenceHidden(h.database, 'qa', '2026-02-30', true));
  } finally { h.connection.close(); }
});

test('personal waste settings open from SQLite when the full planner is unavailable', async t => {
  const h = createDatabase();
  t.after(() => h.connection.close());
  await repository.initializeLocalDatabase(h.database);
  await repository.saveWeeklyWasteSchedule(h.database, { id: 'offline-waste', label: '資源ごみ', collectionWeekdays: [6] });
  const { upcomingWasteDates: [hidden, next] } = await repository.readWasteScheduleSettings(h.database);
  await repository.setWasteOccurrenceHidden(h.database, 'offline-waste', hidden.date, true);
  const screen = screenHarness('src/app/waste.tsx', { database: h.database, effectDependencies: true, effect: callback => callback(),
    mocks: { '@/hooks/use-planner-data': { usePlannerData: () => ({ snapshot: null, database: h.database, error: '全体データの取得エラー',
      refresh: async () => assert.fail('opening saved waste settings must not refresh the planner') }) } },
  });
  t.after(() => screen.unmount());
  for (let n = 0; n < 10 && !screen.text().includes('次の収集日'); n++) await screen.flush();
  assert.ok(screen.nodes().find(node => node.props.accessibilityRole === 'button' && /^「資源ごみ」の収集日（.+）を編集$/u.test(node.props.accessibilityLabel ?? '')));
  assert.doesNotMatch(screen.text(), /全体データの取得エラー|端末の収集日データを開けませんでした/u);
  const upcoming = screen.text().split('非表示の収集日')[0];
  assert.ok(upcoming.includes(formatJapaneseDate(next.date, { weekday: true })));
  assert.ok(!upcoming.includes(formatJapaneseDate(hidden.date, { weekday: true })));
});

test('personal waste settings recover a temporary local read without manual retry or planner refresh', async t => {
  const h = createDatabase();
  t.after(() => h.connection.close());
  await repository.initializeLocalDatabase(h.database);
  await repository.saveWeeklyWasteSchedule(h.database, { id: 'local-calendar', label: 'びん・缶', collectionWeekdays: [6] });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  let focused = true;
  let locked = true;
  let foreground;
  const screen = screenHarness('src/app/waste.tsx', { database: h.database, isFocused: () => focused, effectDependencies: true,
    effect: callback => callback(), appStateListener: listener => { foreground = listener; }, mocks: {
      '@/hooks/use-planner-data': { usePlannerData: () => ({ snapshot: null, database: h.database, error: '全体データの取得エラー',
        refresh: async () => assert.fail('recovery must only read the saved collection rules') }) },
      '@/platform/storage/repository': { ...repository, async readWasteScheduleSettings(...args) {
        reads++;
        if (locked) throw new Error('SQLITE_BUSY: database is locked');
        return repository.readWasteScheduleSettings(...args);
      } },
    } });
  t.after(() => screen.unmount());
  await screen.flush();
  assert.equal(reads, 1);
  assert.match(screen.text(), /曜日設定を読み込んでいます/);
  assert.doesNotMatch(screen.text(), /もう一度読み込む|データを開けません/);
  focused = false; screen.render();
  t.mock.timers.tick(500); await screen.flush();
  assert.equal(reads, 1, 'leaving cancels the queued attempt');

  focused = true; screen.render(); await screen.flush();
  assert.equal(reads, 2);
  locked = false; t.mock.timers.tick(400); await screen.flush();
  const edit = () => screen.nodes().find(node => node.props.accessibilityRole === 'button' && /^「びん・缶」の収集日（.+）を編集$/u.test(node.props.accessibilityLabel ?? ''));
  assert.ok(edit());
  assert.equal(reads, 3);
  foreground('background');
  locked = true;
  foreground('active'); await screen.flush();
  assert.ok(edit());
  assert.doesNotMatch(screen.text(), /もう一度読み込む|データを開けません/);
  locked = false; t.mock.timers.tick(400); await screen.flush();
  assert.equal(reads, 5);
});

test('personal waste edits preserve newer untouched fields and never resurrect a deleted edited schedule', async () => {
  const h = createDatabase();
  try {
    await repository.initializeLocalDatabase(h.database);
    await repository.saveWeeklyWasteSchedule(h.database, { id: 'edited-waste', label: '可燃ごみ', collectionWeekdays: [2] });
    const displayed = (await repository.loadPlannerSnapshot(h.database)).wasteSchedules[0];
    await repository.saveWeeklyWasteSchedule(h.database, { ...displayed, recurrence: 'monthly', monthlyDay: 28 });
    await repository.saveWeeklyWasteSchedule(h.database, { ...displayed, label: 'びん' }, displayed);
    const current = (await repository.loadPlannerSnapshot(h.database)).wasteSchedules[0];
    assert.equal(current.label, 'びん'); assert.equal(current.recurrence, 'monthly');
    await repository.deleteWeeklyWasteSchedule(h.database, displayed.id);
    await assert.rejects(repository.saveWeeklyWasteSchedule(h.database, displayed, displayed), /見つかりません/);
    assert.equal((await repository.loadPlannerSnapshot(h.database)).wasteSchedules.length, 0);
  } finally { h.connection.close(); }
});

for (const platform of ['ios', 'android']) test(`${platform} personal waste editing persists the latest numeric input before another paint`, async () => {
  const h = createDatabase();
  try {
    await repository.initializeLocalDatabase(h.database);
    await repository.saveWeeklyWasteSchedule(h.database, { id: 'latest-waste-input', label: '粗大ごみ', recurrence: 'monthly', collectionWeekdays: [], monthlyDay: 28 });
    let snapshot = await repository.loadPlannerSnapshot(h.database);
    const screen = screenHarness('src/app/waste.tsx', { platform, database: h.database, snapshot: () => snapshot,
      refresh: async () => { snapshot = await repository.loadPlannerSnapshot(h.database); } });
    await screen.press('編集'); const save = screen.button('変更を保存');
    screen.nodes().find(node => node.type === 'TextInput' && node.props.accessibilityLabel === '毎月の収集日').props.onChangeText('17');
    save.props.onPress();
    for (let n = 0; n < 30 && snapshot.wasteSchedules[0].monthlyDay !== 17; n++) await screen.flush();
    assert.equal(snapshot.wasteSchedules[0].monthlyDay, 17); assert.equal(snapshot.wasteSchedules.length, 1);
  } finally { h.connection.close(); }
});

test('personal waste settings can retry in place after all automatic reads fail', async t => {
  const h = createDatabase();
  t.after(() => h.connection.close());
  await repository.initializeLocalDatabase(h.database);
  await repository.saveWeeklyWasteSchedule(h.database, { id: 'recover', label: '古紙', collectionWeekdays: [3] });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const screen = screenHarness('src/app/waste.tsx', { database: h.database, effectDependencies: true,
    effect: callback => callback(), mocks: {
      '@/hooks/use-planner-data': { usePlannerData: () => ({ snapshot: null, database: h.database, error: '取得失敗',
        refresh: async () => assert.fail('only the local schedule should be retried') }) },
      '@/platform/storage/repository': { ...repository, async readWasteScheduleSettings(...args) {
        if (++reads <= 4) throw new Error('SQLITE_BUSY');
        return repository.readWasteScheduleSettings(...args);
      } },
    } });
  t.after(() => screen.unmount());
  await screen.flush();
  for (const delay of [400, 1200, 3000]) { t.mock.timers.tick(delay); await screen.flush(); }
  assert.match(screen.text(), /収集日を読み込めません/);
  await screen.press('もう一度読み込む');
  await screen.flush();
  assert.match(screen.text(), /古紙/);
  assert.equal(reads, 5);
});
