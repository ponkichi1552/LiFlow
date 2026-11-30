import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { newEventDraft } from '../src/domain/calendar/events.ts';

for (const compact of [false, true]) test(`calendar conflict compares monthly dates in the ${compact ? 'quick' : 'detailed'} view`, t => {
  const value = { ...newEventDraft('2026-12-01', 'UTC'), title: '在庫確認', allDay: true, recurrence: 'custom' };
  const local = { ...value, customRecurrence: { unit: 'month', interval: 1, on: 'dates', days: [1, 2, 3, 4, 5, 6] } };
  const remote = { id: 'synthetic', summary: value.title, start: { date: value.startDate }, end: { date: '2026-12-02' },
    recurrence: ['RRULE:FREQ=MONTHLY;BYMONTHDAY=1,2,3,4,5,7'] };
  const props = { row: { local, remote, canKeepLocal: true }, ...(compact ? { onChoose() {} } : {}) };
  const ui = screenHarness('src/features/calendar/google-conflict-comparison.tsx', { exportName: 'GoogleConflictComparison', props });
  t.after(() => ui.unmount());
  assert.match(ui.text(), /毎月（1・2・3・4・5・6日）/u);
  assert.match(ui.text(), /毎月（1・2・3・4・5・7日）/u);
  props.row = { ...props.row, remote: { ...remote, recurrence: ['RRULE:FREQ=MONTHLY;BYMONTHDAY=6,5,4,3,2,1'] } };
  ui.render();
  assert.doesNotMatch(ui.text(), /毎月/u);
  props.row = { ...props.row, remote: { ...remote, recurrence: ['RRULE:FREQ=MONTHLY;BYMONTHDAY=6,5,4,3,2,1;UNTIL=20261231'] } };
  ui.render();
  assert.match(ui.text(), /2026年12月31日まで/u);
});

function openReview(t, scenario, platform) {
  const deviceCalls = [];
  const external = name => () => {
    deviceCalls.push(name);
    throw new Error('The UI review accessed ' + name);
  };
  const props = { scenario };
  const ui = screenHarness('src/features/development/ui-review/failure-review.tsx', {
    platform, exportName: 'FailureReview', props,
    effectDependencies: true, effect: fn => fn(), layoutEffect: fn => fn(),
    mocks: {
      'expo-sqlite/kv-store': { __esModule: true, default: { getItemSync: external('device storage'), setItemSync: external('device storage') } },
      '../../platform/notifications/notification-settings': { openDeviceNotificationSettings: external('device settings') },
      '../../platform/notifications/expo-local-notification-gateway': {
        expoLocalNotificationGateway: { hasPermission: external('device permission'), requestPermission: external('device permission') },
      },
    },
  });
  t.after(() => { ui.unmount(); assert.deepEqual(deviceCalls, []); });
  return { ui, changeScenario: next => { props.scenario = next; ui.render(); } };
}

for (const platform of ['ios', 'android']) {
  test(`${platform} review search automatically recovers unread history while retaining partial results, and resets on reopening`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { ui, changeScenario } = openReview(t, 'search-history', platform);
    const advance = async ms => { t.mock.timers.tick(ms); await ui.flush(); };
    assert.match(ui.text(), /保存済みの予定を検索中/);
    await advance(200);
    assert.match(ui.text(), /保存済みの予定を検索中/);
    assert.doesNotMatch(ui.text(), /一致する予定・家事はありません|一部の予定を検索できませんでした|検索を再試行/);
    await advance(250);
    ui.button('給湯器の点検の検索結果を開く');

    changeScenario('search-partial'); await advance(200);
    ui.button('火災報知器の点検の検索結果を開く');
    assert.match(ui.text(), /保存済みの予定を検索中/);
    assert.doesNotMatch(ui.text(), /給湯器/);
    await advance(250);
    ui.button('火災報知器の点検の検索結果を開く');
    assert.doesNotMatch(ui.text(), /保存済みの予定を検索中|検索を再試行/);
    await ui.press('給湯器の点検の検索結果を開く');
    if (platform === 'ios') { ui.nodes().find(node => node.type === 'Modal').props.onDismiss(); await ui.flush(); }
    assert.match(ui.text(), /給湯器の点検/);
    await ui.press('最初の状態で検索を開く'); await advance(200);
    ui.button('火災報知器の点検の検索結果を開く');
    assert.doesNotMatch(ui.text(), /給湯器/);
    await advance(250);
    ui.button('給湯器の点検の検索結果を開く');

    changeScenario('search-empty');
    assert.match(ui.text(), /一致する予定・家事はありません/);
    assert.doesNotMatch(ui.text(), /一部の予定を検索できませんでした/);
    await ui.change('予定を検索', '給湯器');
    ui.button('給湯器の点検の検索結果を開く');
  });

  test(`${platform} a home calendar conflict compares the changed details and can be deferred`, async t => {
    const { ui, changeScenario } = openReview(t, 'google-calendar-conflict', platform);
    const modal = () => ui.nodes().find(node => node.type === 'Modal');
    assert.ok(modal());
    assert.match(ui.text(), /図書館で読書会.*09:00〜10:00.*11:00〜12:00/u);
    assert.equal(ui.text().split('図書館で読書会').length, 2);
    ui.button('LiFlowを採用');
    await ui.press('あとで確認');
    assert.equal(modal(), undefined);
    ui.button('設定を開く');
    changeScenario('home-loading');
    changeScenario('google-calendar-conflict');
    await ui.press('Googleを採用');
    assert.equal(modal(), undefined);
  });

  test(`${platform} review notification denial preserves the app preference and simulates either return from settings`, async t => {
    const { ui } = openReview(t, 'notification-denied', platform);
    const checkbox = () => ui.nodes().find(node => node.props.accessibilityRole === 'checkbox');
    assert.equal(checkbox().props.accessibilityState.checked, true);
    assert.match(ui.text(), /端末の通知がオフ/);
    await ui.press('端末の設定を開く'); await ui.press('許可せず戻る');
    assert.equal(checkbox().props.accessibilityState.checked, true);
    assert.match(ui.text(), /端末の通知がオフ/);
    checkbox().props.onPress(); await ui.flush();
    assert.equal(checkbox().props.accessibilityState.checked, false);
    checkbox().props.onPress(); await ui.flush();
    assert.equal(checkbox().props.accessibilityState.checked, false);
    await ui.press('端末の設定を開く'); await ui.press('許可して戻る');
    assert.equal(checkbox().props.accessibilityState.checked, true);
    assert.doesNotMatch(ui.text(), /端末の通知がオフ/);
  });

  test(`${platform} review Google sync retries its read and requires a dummy account confirmation to recover authorization`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { ui, changeScenario } = openReview(t, 'sync-read', platform);
    const advance = async ms => { t.mock.timers.tick(ms); await ui.flush(); };
    await ui.flush();
    assert.doesNotMatch(ui.text(), /読み込めませんでした/);
    await advance(400);
    assert.match(ui.text(), /連携中/);
    changeScenario('sync-read-persistent'); await ui.flush();
    for (const delay of [400, 1_200, 3_000]) await advance(delay);
    assert.match(ui.text(), /共有家事の接続状態を読み込めませんでした/);
    await ui.press('Google連携を再読込'); await ui.flush();
    assert.match(ui.text(), /連携中/);
    changeScenario('sync-auth'); await ui.flush();
    assert.match(ui.text(), /再認証が必要/);
    assert.doesNotMatch(ui.text(), /連携中|共有家事を今すぐ同期/);
    assert.doesNotMatch(ui.text(), /送信待ちは保持/);
    await ui.press('Googleアカウントを確認'); await ui.press('このアカウントで連携');
    assert.match(ui.text(), /更新1件/);
    assert.doesNotMatch(ui.text(), /再認証が必要/);
    ui.button('共有家事を今すぐ同期');
  });

  test(`${platform} review startup hands both retry and the held loading state to the populated home fixture`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { ui, changeScenario } = openReview(t, 'home-read', platform);
    await ui.flush();
    assert.match(ui.text(), /今日の家事を読み込んでいます/);
    assert.doesNotMatch(ui.text(), /もう一度読み込む/);
    t.mock.timers.tick(400); await ui.flush();
    assert.match(ui.text(), /今日の家事を読み込んでいます/);
    t.mock.timers.tick(1_200); await ui.flush();
    assert.match(ui.text(), /ひより荘（サンプル）/);
    changeScenario('home-loading');
    assert.match(ui.text(), /今日の家事を読み込んでいます/);
    await ui.press('テストデータの読み込みを完了');
    assert.match(ui.text(), /ひより荘（サンプル）/);
  });
}

test('the Home conflict prompt reads on focus, defers without writing, and ignores an old account read', async t => {
  const database = {};
  const conflict = { eventId: 'appointment', calendarId: 'primary', googleId: 'synced', version: 'first',
    connection: { subject: 'qa', generation: 1 }, canKeepLocal: true,
    local: { ...newEventDraft('2026-12-30', 'Asia/Tokyo'), title: '図書館で読書会' },
    remote: { id: 'synced', summary: '会場で読書会', start: { date: '2026-12-30' }, end: { date: '2026-12-31' } } };
  let rows = [conflict], focus, blur, calendar, account, pending;
  let reads = 0, syncs = 0;
  const decisions = [];
  const runtime = {
    async readConflicts(options) { reads++; assert.deepEqual(options, { currentAccountOnly: true }); return pending ?? rows; },
    async resolveConflict(row, choice) { decisions.push([row.version, choice]); rows = rows.filter(saved => saved !== row); },
    async sync() { syncs++; },
  };
  const ui = screenHarness('src/features/calendar/google-conflict-review.tsx', { exportName: 'HomeGoogleConflictReview',
    props: { database }, focusEffect: callback => { focus = callback; }, mocks: {
      '../../platform/storage/calendar-events': { subscribeLocalCalendar(_db, notify) { calendar = notify; return () => { calendar = undefined; }; } },
      '../google-sync/account-change-events': { subscribeToGoogleAccountChanges(_db, notify) {
        account = notify;
        return () => { account = undefined; };
      } },
      '../planner/initial-display-gate': { waitForInitialFrame: async () => {} },
      '../../platform/google-calendar/personal-runtime': { nativePersonalGoogleCalendar: () => runtime },
    } });
  t.after(() => { blur?.(); ui.unmount(); });
  assert.equal(reads, 0);
  blur = focus(); await ui.flush();
  assert.equal(reads, 1);
  ui.button('LiFlowを採用');
  await ui.press('あとで確認');
  assert.deepEqual(decisions, []);
  blur(); blur = focus(); await ui.flush();
  assert.doesNotMatch(ui.text(), /予定の変更を選ぶ/);
  assert.equal(syncs, 0);

  rows = [{ ...conflict, version: 'next', canKeepLocal: false }];
  calendar('sync'); await ui.flush();
  assert.equal(ui.nodes().some(node => node.props.accessibilityLabel === 'LiFlowを採用'), false);
  await ui.press('Googleを採用');
  assert.deepEqual(decisions, [['next', 'google']]);
  assert.equal(syncs, 1);
  assert.doesNotMatch(ui.text(), /予定の変更を選ぶ/);

  let finishRead;
  pending = new Promise(resolve => { finishRead = resolve; });
  calendar('sync'); await ui.flush();
  pending = undefined;
  account(); await ui.flush();
  finishRead([{ ...conflict, version: 'stale' }]); await ui.flush();
  assert.doesNotMatch(ui.text(), /予定の変更を選ぶ/);
  assert.equal(syncs, 1);
});

test('the calendar opens saved Google conflicts on demand and removes its entry after the last choice', async t => {
  const database = {};
  const draft = { ...newEventDraft('2026-12-30', 'Asia/Tokyo', true), title: '読書会', endDate: '2027-01-02' };
  const first = { eventId: 'first', calendarId: 'calendar', googleId: 'one', version: 'revision-1', connection: { subject: 'qa', generation: 1 },
    canKeepLocal: true, local: draft, remote: { id: 'one', summary: '読書会・会場変更', start: { date: '2026-12-30' }, end: { date: '2027-01-03' } } };
  const second = { ...first, eventId: 'second', googleId: 'two', canKeepLocal: false, local: { ...draft, title: '打ち合わせ' } };
  const decisions = [];
  let rows = [], syncs = 0, calendar, blur;
  const runtime = {
    async readConflicts(options) { assert.deepEqual(options, { currentAccountOnly: true }); return rows; },
    async resolveConflict(row, choice) { decisions.push([row.eventId, choice]); rows = rows.filter(saved => saved !== row); },
    async sync() { syncs++; },
  };
  const ui = screenHarness('src/features/calendar/google-conflict-review.tsx', { exportName: 'CalendarGoogleConflictReview',
    props: { database }, focusEffect: callback => { if (!blur) blur = callback(); }, mocks: {
      '../../platform/storage/calendar-events': { subscribeLocalCalendar(_db, callback) { calendar = callback; return () => {}; } },
      '../planner/initial-display-gate': { waitForInitialFrame: async () => {} },
      '../../platform/google-calendar/personal-runtime': { nativePersonalGoogleCalendar: () => runtime },
    } });
  t.after(() => { blur?.(); ui.unmount(); });
  await ui.flush();
  assert.doesNotMatch(ui.text(), /個人予定の変更を確認/);
  rows = [first, second]; calendar('sync'); await ui.flush();
  assert.doesNotMatch(ui.text(), /予定の変更を選ぶ/);
  await ui.press('個人予定の変更を確認（2件）');
  const comparison = ui.text();
  assert.equal(comparison.match(/2026年12月30日〜2027年1月2日/g)?.length, 1);
  assert.match(comparison, /Google.*読書会・会場変更.*LiFlow.*読書会/u);
  assert.equal(comparison.match(/読書会/g)?.length, 2);
  await ui.press('あとで確認');
  assert.doesNotMatch(ui.text(), /予定の変更を選ぶ/);
  assert.deepEqual(decisions, []);
  assert.equal(syncs, 0);
  await ui.press('個人予定の変更を確認（2件）');
  await ui.press('LiFlowを採用');
  assert.match(ui.text(), /個人予定の変更を確認（1件）.*予定の変更を選ぶ.*打ち合わせ/u);
  assert.doesNotMatch(ui.text(), /LiFlowを採用/);
  await ui.press('Googleを採用');
  assert.doesNotMatch(ui.text(), /予定の変更を選ぶ|個人予定の変更を確認/);
  assert.deepEqual(decisions, [['first', 'local'], ['second', 'google']]);
  assert.equal(syncs, 2);
});
