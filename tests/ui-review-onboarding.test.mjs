import './helpers/typescript-loader.mjs';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
const repository = await import('../src/platform/storage/repository.ts');
const { anchorForMonthlyDay } = await import('../src/features/calendar/monthly-day.ts');
const selection = await import('../src/features/settings/chore-source-selection.ts');

test('monthly day selection retains 31 independently of a shorter starting month', () => {
  assert.equal(anchorForMonthlyDay('2026-11-14', 31), '2026-12-31');
  assert.equal(anchorForMonthlyDay('2028-02-01', 29), '2028-02-29');
  assert.equal(anchorForMonthlyDay('2027-02-01', 29), '2027-03-29');
  assert.throws(() => anchorForMonthlyDay('2026-11-14', 0));
});
test('chore settings remember the destination only inside the same account group and generation', () => {
  const group = { userId: 'ui-review', groupId: 'home', localGeneration: 1 };
  const scope = selection.choreSourceScope(group); selection.rememberChoreSource(scope, 'group');
  assert.equal(selection.readChoreSource(scope), 'group');
  for (const changed of [{ ...group, userId: 'other' }, { ...group, groupId: 'other' }, { ...group, localGeneration: 2 }])
    assert.equal(selection.readChoreSource(selection.choreSourceScope(changed)), 'personal');
});
for (const platform of ['ios', 'android']) test(`${platform} first run finishes from required choices without permission prompts or optional setup`, async t => {
  const db = createDatabase(); t.after(() => db.connection.close()); await repository.initializeLocalDatabase(db.database);
  const snapshot = await repository.loadPlannerSnapshot(db.database, '2026-11-14'); let completed = 0, permission = 0, back;
  const ui = screenHarness('src/features/onboarding/first-run-setup.tsx', { platform, exportName: 'FirstRunSetup', database: db.database,
    ...(platform === 'android' ? { width: 320, fontScale: 2.3 } : {}),
    effect: callback => callback(), effectDependencies: true, hardwareBackListener: callback => { back = callback; },
    props: { snapshot, onComplete: async () => { completed++; } }, mocks: {
      '@/platform/notifications/expo-local-notification-gateway': { ExpoLocalNotificationGateway: class { requestPermission() {
        permission++;
        return Promise.resolve(true);
      } } },
    } }); t.after(() => ui.unmount());
  const choreRows = () => ui.nodes().filter(node => node.props.accessibilityRole === 'checkbox');
  const selection = () => choreRows().map(node => node.props.accessibilityState.checked);
  const step = () => ui.nodes().find(node => node.props.accessibilityRole === 'progressbar').props.accessibilityValue;
  const clear = '基本を全解除';
  const selectAll = '基本を全選択';
  assert.equal(choreRows().filter(row => row.props.accessibilityLabel === '部屋の清掃').length, 1);
  assert.equal(new Set(choreRows().map(row => row.props.accessibilityLabel)).size, choreRows().length);
  assert.equal(step().now, 1);
  assert.ok(!ui.nodes().some(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === '戻る'));
  await ui.press(clear);
  assert.ok(selection().length && selection().every(checked => !checked));
  assert.match(ui.text(), /0件を選択中/u);
  assert.equal(ui.button(clear).props.disabled, true);
  choreRows()[0].props.onPress(); await ui.flush();
  assert.equal(selection().filter(Boolean).length, 1);
  assert.match(ui.text(), /1件を選択中/u);
  assert.ok(ui.button('次へ'));
  assert.equal(ui.button(clear).props.disabled, false);
  assert.equal(ui.button(selectAll).props.disabled, false);
  await ui.press(selectAll);
  assert.ok(selection().every(Boolean));
  assert.equal(ui.button(selectAll).props.disabled, true);
  choreRows()[0].props.onPress(); await ui.flush();
  const partialSelection = selection();
  await ui.press('次へ');
  assert.equal(step().now, step().max);
  await ui.press('戻る');
  assert.equal(step().now, 1);
  assert.deepEqual(selection(), partialSelection);
  await ui.press(clear);
  await ui.press('家事はあとで選ぶ');
  assert.equal(step().now, step().max);
  await ui.press('戻る');
  assert.ok(selection().every(checked => !checked));
  await ui.press('家事はあとで選ぶ');
  const sundaySelected = ui.button('日曜').props.accessibilityState.selected;
  await ui.press('日曜');
  assert.equal(ui.button('日曜').props.accessibilityState.selected, !sundaySelected);
  const editCapacity = '家事ができる時間帯・1日の上限を変更';
  assert.match(ui.button(editCapacity).props.accessibilityValue.text, /休日以外、19–21時・1日の上限なし/u);
  assert.match(ui.button(editCapacity).props.accessibilityValue.text, /休日、9–19時・1日の上限なし/u);
  await ui.press(editCapacity);
  await ui.press('30分'); await ui.press('20–22時');
  if (platform === 'android') { assert.equal(back(), true); await ui.flush(); }
  else await ui.press('設定を続ける');
  assert.match(ui.button(editCapacity).props.accessibilityValue.text, /休日以外、20–22時・1日30分まで/u);
  await ui.press('設定して始める');
  assert.equal(completed, 1); assert.equal(permission, 0);
  const saved = await repository.loadPlannerSnapshot(db.database, snapshot.today);
  assert.equal(saved.settings.setupCompleted, true); assert.equal(saved.settings.notificationsEnabled, false);
  assert.equal(saved.settings.restDays.includes(7), !sundaySelected);
  assert.equal(saved.chores.some(chore => chore.enabled), false); assert.deepEqual(saved.wasteSchedules, []);
  const prefs = await repository.loadPersonalPlacementPreferences(db.database);
  assert.equal(prefs.dayTypes.workday.maximumMinutes, 30);
  assert.deepEqual(prefs.dayTypes.workday.allowedBands, [{ startMinute: 1200, endMinute: 1320 }]);
  assert.deepEqual(prefs.dayTypes.holiday.allowedBands, [{ startMinute: 540, endMinute: 1140 }]);
});
test('first run saves time preferences atomically and never replays them after setup was committed', async t => {
  const db = createDatabase(); t.after(() => db.connection.close()); await repository.initializeLocalDatabase(db.database);
  const base = { frequencyMode: 'balanced', restDays: [6, 7], enabledChoreIds: [], previousDates: {}, weatherLocation: null,
    dayTypes: { workday: { maximumMinutes: 30 }, holiday: { maximumMinutes: 60 } } };
  const run = db.database.runAsync; let reject = true;
  db.database.runAsync = async (sql, ...args) => {
    if (reject && sql.includes('UPDATE household_settings SET frequency_mode')) throw new Error('synthetic write failure');
    return run(sql, ...args);
  };
  await assert.rejects(repository.completeFirstSetup(db.database, base), /synthetic/);
  assert.equal(db.connection.prepare('SELECT count(*) AS n FROM personal_adaptive_preferences').get().n, 0);
  reject = false; await repository.completeFirstSetup(db.database, base);
  await repository.completeFirstSetup(db.database, { ...base, dayTypes: { workday: { maximumMinutes: 999 }, holiday: {} } });
  assert.equal((await repository.loadPersonalPlacementPreferences(db.database)).dayTypes.workday.maximumMinutes, 30);
});

test('first run opens home automatically after a temporary post-save read failure without saving twice', async t => {
  const db = createDatabase(); t.after(() => db.connection.close()); await repository.initializeLocalDatabase(db.database);
  const snapshot = await repository.loadPlannerSnapshot(db.database, '2026-11-14');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let writes = 0, opens = 0;
  const ui = screenHarness('src/features/onboarding/first-run-setup.tsx', { exportName: 'FirstRunSetupForm',
    effect: effect => effect(), effectDependencies: true, props: { snapshot, initialPage: 'rhythm', persist: async () => { writes++; },
      onComplete: async () => { if (++opens === 1) throw new Error('temporary local read failure'); } } });
  t.after(() => ui.unmount());
  await ui.press('設定して始める');
  assert.equal(writes, 1); assert.equal(opens, 1);
  assert.match(ui.text(), /家事を読み込んでいます/u);
  assert.doesNotMatch(ui.text(), /再読込/u);
  t.mock.timers.tick(400); await ui.flush();
  assert.equal(writes, 1); assert.equal(opens, 2);
});

test('the shared home setup route saves in the personal database and returns to the existing home', async t => {
  const db = createDatabase();
  t.after(() => db.connection.close());
  await repository.initializeLocalDatabase(db.database);
  const today = '2026-11-14';
  let snapshot = await repository.loadPlannerSnapshot(db.database, today);
  const workspace = { ready: false, userId: 'qa-user', startupDisplay: null, restoration: 'waiting' };
  let reads = 0;
  const navigation = [];
  const ui = screenHarness('src/app/settings.tsx', { layoutEffect: effect => effect(), effectDependencies: true, mocks: {
    '@/contexts/workspace-context': { WorkspaceContext: { _currentValue: workspace } },
    '@/features/google-sync/background-task': {},
    '@/features/google-sync/google-oauth-config': { getGoogleSyncOAuthConfig: () => ({ configured: false }) },
    '@/platform/google-tasks/google-sign-in-gateway': { hasGoogleTasksSession: async () => false },
    '@/hooks/use-planner-data': { usePlannerData: options => {
      reads++;
      assert.deepEqual(options, { personal: true });
      return { database: db.database, snapshot, error: null, readError: () => null, readSnapshot: () => snapshot,
        refresh: async () => { snapshot = await repository.loadPlannerSnapshot(db.database, today); } };
    } },
    'expo-router': { useLocalSearchParams: () => ({ section: 'personal-setup' }),
      router: { canGoBack: () => true, back: () => navigation.push('back') }, Redirect: 'Redirect' },
  } });
  t.after(() => ui.unmount());
  assert.match(ui.text(), /所属グループを確認中/u);
  await ui.press('戻る');
  assert.deepEqual(navigation.splice(0), ['back']);
  workspace.ready = true;
  ui.render();
  assert.match(ui.text(), /所属グループを確認中/u);
  assert.equal(reads, 0);
  workspace.startupDisplay = { record: { userId: 'qa-user', groupId: 'qa-group' } };
  ui.render();
  assert.equal(snapshot.settings.setupCompleted, false);
  await ui.press('ホームに戻る');
  assert.deepEqual(navigation.splice(0), ['back']);
  assert.equal(snapshot.settings.setupCompleted, false);
  await ui.press('次へ');
  await ui.press('設定して始める');
  assert.equal(snapshot.settings.setupCompleted, true);
  assert.deepEqual(navigation, ['back']);
});

test('first run keeps the selected weather region after leaving an unfinished replacement search', async t => {
  const db = createDatabase(); t.after(() => db.connection.close());
  await repository.initializeLocalDatabase(db.database);
  const snapshot = await repository.loadPlannerSnapshot(db.database, '2026-11-14');
  const { searchJapaneseMunicipalities } = await import('../src/features/weather/municipality-search.ts');
  const region = searchJapaneseMunicipalities('横浜市').find(candidate => candidate.name === '横浜市');
  assert.ok(region);
  const ui = screenHarness('src/features/onboarding/first-run-setup.tsx', { exportName: 'FirstRunSetup', database: db.database,
    props: { snapshot, onComplete: async () => {} }, mocks: {
      '@/features/weather/use-municipality-suggestions': { useMunicipalitySuggestions: (query, enabled) => ({
        candidates: enabled ? searchJapaneseMunicipalities(query) : [], status: 'results',
      }) },
    } });
  t.after(() => ui.unmount());
  await ui.press('次へ');
  await ui.press('天気予報・洗濯');
  await ui.change('天気予報に使う市区町村', `横浜${'　'.repeat(120)}神奈川県`);
  await ui.press(region.label);
  const input = () => ui.nodes().find(node => node.type === 'TextInput' && node.props.accessibilityLabel === '天気予報に使う市区町村');
  assert.equal(input().props.value, region.label);
  await ui.change('天気予報に使う市区町村', '札幌市');
  await ui.press('変更せずに戻る');
  await ui.press('天気予報・洗濯');
  assert.equal(input().props.value, region.label);
  await ui.press('この地域で戻る');
  await ui.press('設定して始める');
  const saved = await repository.loadPlannerSnapshot(db.database, snapshot.today);
  assert.equal(saved.settings.weatherLocation?.municipalityId, region.id);
  assert.equal(saved.settings.weatherLocation?.region, region.name);
});

test('first run saves previous dates for the selected chores after revisiting the page', async t => {
  const db = createDatabase(); t.after(() => db.connection.close()); await repository.initializeLocalDatabase(db.database);
  const today = '2026-11-14';
  t.mock.timers.enable({ apis: ['Date'], now: new Date(`${today}T12:00:00Z`) });
  const snapshot = await repository.loadPlannerSnapshot(db.database, today);
  const ui = screenHarness('src/features/onboarding/first-run-setup.tsx', { exportName: 'FirstRunSetupForm',
    props: { snapshot, referenceDate: today, persist: submission => repository.completeFirstSetup(db.database, submission), onComplete: async () => {} } });
  t.after(() => ui.unmount());
  const room = snapshot.chores.find(chore => chore.name === '部屋の清掃');
  const bath = snapshot.chores.find(chore => chore.name === '浴室の清掃');
  const entrance = snapshot.chores.find(chore => chore.name === '玄関の床掃除');
  assert.ok(room && bath && entrance);
  await ui.press('基本を全解除');
  await ui.press('基本を全選択');
  await ui.press('次へ');
  await ui.press('前回の実施');
  const timings = name => ui.nodes().filter(node => node.props.accessibilityLabel?.startsWith(`${name}、`));
  assert.deepEqual(timings(room.name).map(node => node.props.accessibilityLabel), [
    '部屋の清掃、今日', '部屋の清掃、3日前', '部屋の清掃、1週間以上前', '部屋の清掃、不明',
  ]);
  assert.equal(ui.button('部屋の清掃、不明').props.accessibilityState.selected, true);
  await ui.press('部屋の清掃、1週間以上前');
  await ui.press('浴室の清掃、今日');
  await ui.press('設定を続ける');
  await ui.press('少なめ');
  await ui.press('前回の実施');
  assert.equal(ui.button('部屋の清掃、1週間以上前').props.accessibilityState.selected, true);
  assert.equal(ui.button('部屋の清掃、2週間以上前').props.accessibilityState.selected, false);
  assert.equal(ui.button('浴室の清掃、今日').props.accessibilityState.selected, true);
  assert.ok(ui.button('玄関の床掃除、1週間前'));
  await ui.press('玄関の床掃除、1か月以上前');
  await ui.press('浴室の清掃、不明');
  await ui.press('戻る');
  await ui.press('適度');
  await ui.press('前回の実施');
  assert.equal(ui.button('玄関の床掃除、1週間以上前').props.accessibilityState.selected, true);
  assert.ok(!timings(entrance.name).some(node => node.props.accessibilityLabel.includes('か月')));
  await ui.press('戻る');
  await ui.press('設定して始める');
  const saved = await repository.loadPlannerSnapshot(db.database, today);
  for (const chore of [room, entrance]) {
    const state = saved.states.find(state => state.choreId === chore.id);
    assert.equal(state.lastCompletedDate, '2026-11-07');
    assert.equal(state.lastCompletedEstimated, true);
    const entry = saved.scheduleEntries.find(entry => entry.choreId === chore.id);
    assert.equal(entry.cycleBaseDate, today);
    assert.ok(entry.suggestedDate >= today);
    assert.notEqual(entry.status, 'overdue');
  }
  assert.equal(saved.states.find(state => state.choreId === bath.id).lastCompletedDate, undefined);
  assert.deepEqual(saved.completions, []);
});

test('first run keeps extra chores optional and selected extras survive collapse, basic reset and navigation', async t => {
  const db = createDatabase(); t.after(() => db.connection.close()); await repository.initializeLocalDatabase(db.database);
  const today = '2026-11-14';
  const snapshot = await repository.loadPlannerSnapshot(db.database, today);
  const ui = screenHarness('src/features/onboarding/first-run-setup.tsx', { exportName: 'FirstRunSetupForm',
    props: { snapshot, referenceDate: today, persist: submission => repository.completeFirstSetup(db.database, submission), onComplete: async () => {} } });
  t.after(() => ui.unmount());
  const disclosure = 'ほかの家事を追加';
  const appliances = '家電・設備';
  const floors = '部屋・玄関';
  const checks = () => ui.nodes().filter(node => node.props.accessibilityRole === 'checkbox');
  const enabled = () => checks().filter(node => node.props.accessibilityState.checked).map(node => node.props.accessibilityLabel);
  assert.equal(checks().length, 8);
  assert.equal(ui.button(disclosure).props.accessibilityState.expanded, false);
  await ui.press(disclosure);
  assert.equal(checks().length, 8, 'opening the extra list only reveals its categories');
  assert.equal(ui.button(`${appliances}を開く`).props.accessibilityState.expanded, false);
  assert.equal(ui.button(`${floors}を開く`).props.accessibilityState.expanded, false);
  await ui.press(`${appliances}を開く`);
  assert.equal(ui.button(`${appliances}を閉じる`).props.accessibilityState.expanded, true);
  assert.ok(!checks().some(node => node.props.accessibilityLabel === '靴箱内部の清掃'));
  const fridge = checks().find(node => node.props.accessibilityLabel === '冷蔵庫内の清掃');
  assert.equal(fridge.props.accessibilityState.checked, false);
  fridge.props.onPress(); await ui.flush();
  await ui.press(`${appliances}を閉じる`);
  assert.equal(checks().length, 8, 'closed category items are unavailable to accessibility');
  await ui.press(`${floors}を開く`);
  assert.ok(checks().some(node => node.props.accessibilityLabel === '靴箱内部の清掃'));
  assert.ok(!checks().some(node => node.props.accessibilityLabel === '冷蔵庫内の清掃'));
  await ui.press(`${appliances}を開く`);
  assert.equal(ui.button(`${floors}を閉じる`).props.accessibilityState.expanded, true);
  assert.ok(enabled().includes('冷蔵庫内の清掃'));
  await ui.press(disclosure);
  assert.equal(checks().length, 8);
  assert.equal(ui.button(disclosure).props.accessibilityValue.text, '1件選択中');
  await ui.press('基本を全解除');
  assert.match(ui.text(), /1件を選択中/u);
  await ui.press('次へ');
  await ui.press('前回の実施');
  assert.ok(ui.button('冷蔵庫内の清掃、3か月以上前'));
  await ui.press('戻る');
  await ui.press('戻る');
  await ui.press(disclosure);
  assert.equal(checks().length, 8, 'the reopened list starts with its categories closed');
  await ui.press(`${appliances}を開く`);
  assert.deepEqual(enabled(), ['冷蔵庫内の清掃']);
  await ui.press('次へ');
  await ui.press('設定して始める');
  const saved = await repository.loadPlannerSnapshot(db.database, today);
  assert.deepEqual(saved.chores.filter(chore => chore.enabled).map(chore => chore.name), ['冷蔵庫内の清掃']);
});

test('first run scrolls once to reveal additional categories on opening and respects reduced motion', async t => {
  const db = createDatabase(); t.after(() => db.connection.close()); await repository.initializeLocalDatabase(db.database);
  const snapshot = await repository.loadPlannerSnapshot(db.database, '2026-11-14');
  const disclosure = 'ほかの家事を追加';
  const layout = (y, height) => ({ nativeEvent: { layout: { y, height } } });
  for (const { platform, viewport, reduceMotion, expected } of [
    { platform: 'ios', viewport: 600, reduceMotion: false, expected: [{ y: 180, animated: true }] },
    { platform: 'android', viewport: 220, reduceMotion: true, expected: [{ y: 400, animated: false }] },
    { platform: 'ios', viewport: 800, reduceMotion: false, expected: [] },
  ]) {
    const calls = [];
    const ui = screenHarness('src/features/onboarding/first-run-setup.tsx', { platform, reduceMotion, exportName: 'FirstRunSetupForm',
      props: { snapshot, persist: async () => {}, onComplete: async () => {} } });
    t.after(() => ui.unmount());
    const scrollView = ui.nodes().find(node => node.type === 'ScrollView' && !node.props.horizontal);
    scrollView.props.ref.current = { scrollTo: options => calls.push(options) };
    scrollView.props.onLayout(layout(0, viewport));
    const sectionLayout = height => ui.nodes().find(node => node.type === 'View' && node.props.onLayout
      && node.children.some(child => child.props?.accessibilityLabel === disclosure)).props.onLayout(layout(400, height));
    sectionLayout(44);
    assert.deepEqual(calls, []);
    await ui.press(disclosure);
    assert.deepEqual(calls, [], 'wait for the expanded layout');
    sectionLayout(380);
    assert.deepEqual(calls, expected);
    await ui.press('部屋・玄関を開く');
    sectionLayout(480);
    await ui.press(disclosure);
    sectionLayout(44);
    assert.deepEqual(calls, expected, 'individual category changes and collapsing do not start a scroll');
  }
});

for (const platform of ['ios', 'android']) test(`${platform} first setup spreads unknown light chores across available days without inventing history`, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 6, 10) }); // Sunday, with a much longer allowed band than Monday or Tuesday.
  const folder = mkdtempSync(join(tmpdir(), 'liflow-first-setup-'));
  const path = join(folder, 'planner.db');
  const db = createDatabase(path);
  t.after(() => { db.connection.close(); rmSync(folder, { recursive: true, force: true }); });
  await repository.initializeLocalDatabase(db.database);
  const snapshot = await repository.loadPlannerSnapshot(db.database);
  const today = '2026-12-06';
  const chores = ['洗面台の清掃', 'シンクの清掃', '玄関の床掃除'];
  if (platform === 'android') {
    const current = await repository.loadPersonalPlacementPreferences(db.database);
    await repository.savePersonalPlacementPreferences(db.database, { ...current, dayOverrides: [{ date: '2026-12-07', maximumMinutes: 0 }] }, current);
  }
  let home;
  const ui = screenHarness('src/features/onboarding/first-run-setup.tsx', { platform, exportName: 'FirstRunSetup', database: db.database,
    props: { snapshot, onComplete: async () => { home = await repository.loadPlannerSnapshot(db.database); } } });
  t.after(() => ui.unmount());
  await ui.press('基本を全解除');
  for (const name of chores) {
    ui.nodes().find(row => row.props.accessibilityRole === 'checkbox' && row.props.accessibilityLabel === name).props.onPress();
    await ui.flush();
  }
  await ui.press('次へ'); await ui.press('こまめ'); await ui.press('設定して始める');
  assert.equal(home.settings.setupCompleted, true);
  assert.equal(home.scheduleEntries.length, chores.length);
  const dates = home.scheduleEntries.map(entry => entry.suggestedDate).sort();
  const expectedDays = platform === 'ios' ? ['2026-12-06', '2026-12-07', '2026-12-08'] : ['2026-12-06', '2026-12-08'];
  assert.deepEqual([...new Set(dates)], expectedDays);
  const { selectDateTasks } = await import('../src/domain/scheduling/date-tasks.ts');
  const todayTasks = selectDateTasks(home.scheduleEntries, home.completions, today, 3, home.chores, true);
  assert.equal(todayTasks.length, dates.filter(date => date === today).length);
  assert.deepEqual(home.completions, []);
  assert.ok(home.states.every(state => state.lastCompletedDate === undefined));
  // A lost setup reply or a subsequent ordinary read cannot distribute these rounds a second time.
  await repository.completeFirstSetup(db.database, { frequencyMode: 'relaxed', restDays: [], enabledChoreIds: [], previousDates: {}, weatherLocation: null });
  const reopened = createDatabase(path);
  try {
    await repository.initializeLocalDatabase(reopened.database);
    assert.deepEqual((await repository.loadPlannerSnapshot(reopened.database)).scheduleEntries, home.scheduleEntries);
    const current = await repository.loadPersonalPlacementPreferences(reopened.database);
    await repository.savePersonalPlacementPreferences(reopened.database, {
      ...current, dayOverrides: [...current.dayOverrides, { date: '2026-12-20', maximumMinutes: 15 }],
    }, current);
    assert.deepEqual((await repository.loadPlannerSnapshot(reopened.database)).scheduleEntries, home.scheduleEntries);
  } finally { reopened.connection.close(); }
});

test('first setup keeps daily and explicit dates while anchoring a dated light chore to the reported previous day', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 6, 10) });
  const db = createDatabase(); t.after(() => db.connection.close());
  await repository.initializeLocalDatabase(db.database);
  const daily = await repository.addPersonalChore(db.database, { name: 'テスト用の日課', intervalDays: 1, load: 'light', estimatedMinutes: 5 });
  const fixed = await repository.registerPersonalCalendarChore(db.database, { name: 'テスト用の固定家事', operationId: 'calendar-intent.first-setup',
    date: '2026-12-07', repeat: true, intervalDays: 7,
    timing: { allDay: true, startMinute: 0, endMinute: 0, endDayOffset: 0, timeZone: 'Asia/Tokyo' }, options: { load: 'light', estimatedMinutes: 5 } });
  const snapshot = await repository.loadPlannerSnapshot(db.database);
  let home;
  const ui = screenHarness('src/features/onboarding/first-run-setup.tsx', { exportName: 'FirstRunSetup', database: db.database,
    props: { snapshot, onComplete: async () => { home = await repository.loadPlannerSnapshot(db.database); } } });
  t.after(() => ui.unmount());
  await ui.press('次へ'); await ui.press('こまめ'); await ui.press('前回の実施');
  await ui.press('洗面台の清掃、昨日'); await ui.press('戻る'); await ui.press('設定して始める');
  const sink = home.chores.find(chore => chore.name === '洗面台の清掃');
  const entry = id => home.scheduleEntries.find(row => row.choreId === id);
  assert.equal(entry(daily.id).suggestedDate, '2026-12-06');
  assert.equal(entry(fixed.id).suggestedDate, '2026-12-07');
  assert.equal(home.states.find(state => state.choreId === sink.id).lastCompletedDate, '2026-12-05');
  assert.equal(entry(sink.id).cycleBaseDate, '2026-12-08');
  assert.equal(entry(sink.id).suggestedDate, '2026-12-08');
  assert.deepEqual(home.completions, []);
});
