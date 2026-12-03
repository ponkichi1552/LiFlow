import { withUploadedManual } from './helpers/sharing-v2-appliance.mjs';
import { applianceAnalysisScreenWork } from './helpers/appliance-analysis-work.mjs';
import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
import { localDateFromDate, weekdayOf } from '../src/domain/scheduling/local-date.ts';
import { applianceResult } from './helpers/sharing-v2-appliance.mjs';

const repository = await import('../src/platform/storage/repository.ts');
const { configurePersonalGoogleTaskSync } = await import('../src/features/google-sync/coordinator.ts');
const today = localDateFromDate(new Date());
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
  resolve = yes;
  reject = no;
});
  return { promise, resolve, reject };
};
const settingsMocks = {
  '@/features/google-sync/background-task': {},
  '@/features/google-sync/google-oauth-config': { getGoogleSyncOAuthConfig: () => ({ configured: false }) },
  '@/platform/google-tasks/google-sign-in-gateway': { hasGoogleTasksSession: async () => false },
};
function settingsScreen(section, options) {
  return screenHarness('src/app/settings.tsx', { effect: callback => callback(), effectDependencies: true, ...options, params: { section } });
}
async function fixture() {
  const h = createDatabase();
  await repository.initializeLocalDatabase(h.database);
  let snapshot = await repository.loadPlannerSnapshot(h.database, today);
  const refresh = async () => { snapshot = await repository.loadPlannerSnapshot(h.database, today); };
  return { ...h, options: { database: h.database, snapshot: () => snapshot, refresh }, snapshot: () => snapshot };
}

for (const platform of ['ios', 'android']) test(`${platform} settings use a compact category menu and open only the selected controls without changing their save behavior`, async () => {
  const h = await fixture(); const navigation = [];
  try {
    const root = screenHarness('src/app/settings.tsx', { ...h.options, platform, navigate: (...args) => navigation.push(args), mocks: settingsMocks });
    for (const label of ['家事ごとの設定', '生活リズム', 'ゴミ収集日', '共有グループ', 'アカウント・連携', '一般']) assert.ok(root.button(label));
    for (const label of ['月曜日', '家事の通知を受け取る', '天気予報に使う市区町村', 'Googleと接続']) assert.equal(root.nodes().some(node => node.props.accessibilityLabel === label), false);
    await root.press('生活リズム'); assert.deepEqual(navigation.at(-1), ['push', { pathname: '/settings', params: { section: 'rhythm' } }]);
    root.unmount();
    const rhythm = settingsScreen('rhythm', { ...h.options, platform, mocks: settingsMocks });
    assert.ok(rhythm.button('月曜日')); await rhythm.press('こまめ');
    for (let n = 0; n < 40 && h.snapshot().settings.frequencyMode !== 'frequent'; n++) {
      await new Promise(resolve => setTimeout(resolve, 25));
      await rhythm.flush();
    }
    assert.equal((await repository.loadPlannerSnapshot(h.database, today)).settings.frequencyMode, 'frequent'); rhythm.unmount();
    for (const [section, label] of [['notifications', '家事の通知を受け取る'], ['weather', '天気予報に使う市区町村'], ['birthdays', '自分の誕生日を選択']]) {
      const page = settingsScreen(section, { ...h.options, platform, mocks: settingsMocks });
      assert.ok(page.nodes().some(node => node.props.accessibilityLabel === label || node.children?.some(child => child.children?.join('') === label)));
      assert.ok(page.button('前の画面に戻る')); page.unmount();
    }
  } finally { h.connection.close(); }
});

test('waste editor rejects same-frame duplicate saves and keeps the draft available after failure', async () => {
  const pending = deferred(); const saved = [];
  const screen = screenHarness('src/features/waste/waste-schedule-editor.tsx', { exportName: 'WasteScheduleEditor', props: { onSubmit: async (value) => {
    saved.push(value);
    if (saved.length === 1) await pending.promise;
  } } });
  await screen.change('ゴミの種類', 'かん'); await screen.press('缶を選択'); await screen.press('月');
  const save = screen.button('収集日を追加'); save.props.onPress(); save.props.onPress(); await screen.flush();
  assert.equal(saved.length, 1);
  pending.reject(new Error('保存失敗')); await screen.flush();
  assert.ok(screen.text().includes('保存失敗'));
  assert.equal(screen.nodes().find((node) => node.type === 'TextInput').props.value, '缶');
  await screen.press('収集日を追加'); assert.equal(saved.length, 2);
  assert.equal(saved[1].label, '缶'); assert.deepEqual(saved[1].collectionWeekdays, [1]);
});

test('waste deletion and occurrence changes cannot overlap and unlock after a failure', async () => {
  const h = await fixture();
  try {
    await repository.saveWeeklyWasteSchedule(h.database, { id: 'weekly', label: '可燃ごみ', recurrence: 'weekly', collectionWeekdays: [weekdayOf(today)] });
    await h.options.refresh();
    const pending = deferred(); let deletions = 0; let hides = 0;
    const screen = screenHarness('src/app/waste.tsx', { ...h.options, mocks: { '@/platform/storage/repository': {
      deleteWeeklyWasteSchedule: async () => { deletions++; if (deletions === 1) await pending.promise; },
      setWasteOccurrenceHidden: async () => { hides++; },
    } } });
    const remove = screen.button('削除'); const hide = screen.button('今回は表示しない');
    remove.props.onPress(); remove.props.onPress(); hide.props.onPress(); await screen.flush();
    assert.equal(deletions, 1); assert.equal(hides, 0);
    assert.equal(screen.button('編集').props.disabled, true);
    pending.reject(new Error('削除失敗')); await screen.flush();
    assert.ok(screen.text().includes('削除失敗')); assert.equal(screen.button('編集').props.disabled, false);
    await screen.press('今回は表示しない'); assert.equal(hides, 1);
    await screen.press('削除'); assert.equal(deletions, 2);
  } finally { h.connection.close(); }
});

for (const [section, choice, method] of [['生活リズム', 'こまめ', 'updatePlannerSettings']]) {
  test(`settings ${section} saves once per interaction and can retry after a failed write`, async () => {
    const h = await fixture();
    try {
      const pending = deferred(); let writes = 0; const appStates = [];
      const screen = settingsScreen('rhythm', { ...h.options, effect: callback => callback(), appStateListener: callback => { appStates.push(callback); }, mocks: { ...settingsMocks, '@/platform/storage/repository': { [method]: async () => {
        writes++;
        if (writes === 1) await pending.promise;
      } } } });
      await screen.flush();
      await screen.press(choice);
      for (const listener of appStates) { listener('background'); listener('background'); } await screen.flush();
      assert.equal(writes, 1);
      pending.reject(new Error('保存失敗')); await screen.flush(); assert.ok(screen.text().includes('保存失敗'));
      await screen.press('保存を再試行'); assert.equal(writes, 2);
    } finally { h.connection.close(); }
  });
}

test('notification permission denial does not enable notifications and a later attempt is allowed', async () => {
  const h = await fixture();
  try {
    await repository.setNotificationsEnabled(h.database, false); await h.options.refresh();
    const pending = deferred(); let requests = 0; const saved = [];
    const screen = settingsScreen('notifications', { ...h.options, mocks: { ...settingsMocks,
      '@/platform/notifications/expo-local-notification-gateway': { ExpoLocalNotificationGateway: class { async requestPermission() {
        requests++;
        return requests === 1 ? pending.promise : true;
      } } },
      '@/platform/storage/repository': { setNotificationsEnabled: async (db, enabled) => {
        saved.push(enabled);
        await repository.setNotificationsEnabled(db, enabled);
      } },
    } });
    await screen.flush();
    const control = screen.nodes().find((node) => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === '家事の通知を受け取る');
    control.props.onPress(); control.props.onPress(); await screen.flush(); assert.equal(requests, 1);
    pending.resolve(false); await screen.flush(); assert.deepEqual(saved, []); assert.ok(screen.text().includes('通知は有効になりませんでした'));
    assert.equal(h.snapshot().settings.notificationsEnabled, false);
    control.props.onPress(); await screen.flush(); assert.equal(requests, 2); assert.deepEqual(saved, [true]);
    assert.equal(h.snapshot().settings.notificationsEnabled, true);
  } finally { h.connection.close(); }
});

test('only focused notification settings read the OS permission and check it on return', async t => {
  const h = await fixture(); t.after(() => h.connection.close());
  await repository.setNotificationsEnabled(h.database, true); await h.options.refresh();
  let focused = false; let reads = 0; const listeners = [];
  const options = { ...h.options, isFocused: () => focused, appStateListener: listener => listeners.push(listener), mocks: {
    ...settingsMocks, '@/platform/notifications/expo-local-notification-gateway': { ExpoLocalNotificationGateway: class { async hasPermission() {
      reads++;
      return true;
    } } },
  } };
  const rhythm = settingsScreen('rhythm', options); t.after(() => rhythm.unmount());
  focused = true; await rhythm.flush(); assert.equal(reads, 0);
  focused = false;
  const notifications = settingsScreen('notifications', options); t.after(() => notifications.unmount());
  await notifications.flush(); assert.equal(reads, 0);
  focused = true; await notifications.flush(); await notifications.flush(); assert.equal(reads, 1);
  listeners.forEach(listener => listener('active'));
  await notifications.flush(); assert.equal(reads, 2);
});

test('Google connection cannot open duplicate authorization flows and retries after cancellation', async () => {
  const h = await fixture();
  try {
    const pending = deferred(); let authorizations = 0;
    const screen = settingsScreen('tasks', { ...h.options, mocks: { ...settingsMocks,
      '@/features/google-sync/google-oauth-config': { getGoogleSyncOAuthConfig: () => ({ configured: true }) },
      '@/platform/google-tasks/google-sign-in-gateway': { authorizeGoogleTasks: async () => {
        authorizations++;
        if (authorizations === 1) await pending.promise;
        throw Object.assign(new Error('cancelled'), { name: 'GoogleAuthorizationCancelledError' });
      }, hasGoogleTasksSession: async () => false },
      '@/platform/storage/repository': { loadGoogleSyncState: async () => null, loadCalendarAvailabilityState: async () => null },
    } });
    await screen.flush();
    const connect = screen.button('Googleと接続');
    connect.props.onPress();
    connect.props.onPress();
    await screen.flush();
    assert.equal(authorizations, 1);
    pending.resolve(); await screen.flush(); assert.ok(screen.text().includes('Googleとの接続をキャンセルしました'));
    await screen.press('Googleと接続'); assert.equal(authorizations, 2);
  } finally { h.connection.close(); }
});

for (const platform of ['ios', 'android']) test(`${platform} account settings keep Calendar availability beside the Tasks switch and honor its prerequisites`, async t => {
  const h = await fixture(); t.after(() => h.connection.close());
  const subject = 'synthetic-owner', changes = [], foreground = [];
  await repository.saveGoogleSyncState(h.database, { householdId: repository.LOCAL_HOUSEHOLD_ID, accountSubject: subject,
    enabled: true, status: 'idle', retryCount: 0, updatedAt: new Date().toISOString() });
  let currentSubject = 'other-synthetic-owner';
  const screen = settingsScreen('account', { ...h.options, platform, appStateListener: fn => foreground.push(fn), mocks: {
    ...settingsMocks,
    '@/features/google-sync/google-oauth-config': { getGoogleSyncOAuthConfig: () => ({ configured: true }) },
    '@/platform/google-tasks/google-sign-in-gateway': {
      readGoogleSyncConnection: async () => ({ subject: currentSubject, label: 'TEST', authorized: true }),
      hasGoogleTasksSession: async expected => expected === currentSubject, getCurrentGoogleSubject: async () => currentSubject,
    },
    '@/features/google-sync/calendar-settings': { configureGoogleCalendarAvailability: async (_db, value) => { changes.push(value); return true; } },
    '@/features/google-sync/coordinator': { configurePersonalGoogleTaskSync, syncGoogleTasks: async () => ({ kind: 'success' }) },
    '@/features/google-sync/background-task': { unregisterGoogleSyncBackgroundTask: async () => {} },
  } });
  t.after(() => screen.unmount());
  const settle = async () => { for (let i = 0; i < 8; i++) await screen.flush(); };
  const toggle = label => screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === label);
  const availability = () => toggle('カレンダーの空き時間を家事配分に使う');
  await settle();
  assert.match(screen.text(), /Google Tasks家事の同期✓?カレンダーの空き時間を家事配分に使う/u);
  assert.equal(availability().props.accessibilityState.disabled, true);
  availability().props.onPress(); assert.deepEqual(changes, []);
  currentSubject = subject; foreground.forEach(fn => fn('active')); await settle();
  assert.equal(availability().props.accessibilityState.disabled, false);
  availability().props.onPress(); await settle(); assert.deepEqual(changes, [true]);
  toggle('Google Tasksの自動同期').props.onPress(); await settle();
  assert.equal(availability().props.accessibilityState.disabled, true);
  availability().props.onPress(); assert.deepEqual(changes, [true]);
});

test('connected Google settings serialize sync, pause, calendar permissions and disconnect without deleting remote tasks', async () => {
  const h = await fixture();
  try {
    const subject = 'fixture-user';
    await repository.saveGoogleSyncState(h.database, { householdId: repository.LOCAL_HOUSEHOLD_ID, accountSubject: subject,
      enabled: false, status: 'idle', retryCount: 0, updatedAt: new Date().toISOString() });
    let connected = false; let syncs = 0; let revoked = 0; let registrations = 0; let unregistrations = 0;
    let calendarState = { enabled: false, status: 'idle' }; const calendarChanges = []; const pending = deferred(); const effects = [];
    const screen = settingsScreen('tasks', { ...h.options, effect: (callback) => effects.push(callback), mocks: {
      '@/features/google-sync/google-oauth-config': { getGoogleSyncOAuthConfig: () => ({ configured: true }) },
      '@/features/google-sync/background-task': { registerGoogleSyncBackgroundTask: async () => { registrations++; }, unregisterGoogleSyncBackgroundTask: async () => { unregistrations++; } },
      '@/features/google-sync/coordinator': { configurePersonalGoogleTaskSync,
        syncGoogleTasks: async () => {
          syncs++;
          if (syncs === 2) await pending.promise;
          return { kind: 'success', created: 1, updated: 2, imported: 1 };
        } },
      '@/platform/google-tasks/google-sign-in-gateway': {
        authorizeGoogleTasks: async () => { connected = true; return subject; }, hasGoogleTasksSession: async () => connected,
        getGoogleTasksAccessToken: async () => 'test-token', disconnectGoogleTasksSession: async () => { revoked++; connected = false; },
        authorizeGoogleCalendarAvailability: async () => false,
      },
      '@/features/google-sync/calendar-settings': { configureGoogleCalendarAvailability: async (_db, enabled) => {
        calendarChanges.push(enabled); calendarState = { enabled, status: enabled ? 'permissionRequired' : 'idle' }; return !enabled;
      } },
      '@/platform/storage/repository': { ...repository, loadCalendarAvailabilityState: async () => calendarState },
    } });
    // Run mount effects, then render their completed SQLite/session hydration.
    const cleanups = effects.map((callback) => callback()); await screen.flush();
    await screen.flush();
    await screen.press('Googleと接続');
    assert.equal(syncs, 1); assert.equal(registrations, 1); assert.ok(screen.text().includes('接続し、同期しました'));
    const sync = screen.button('今すぐ同期'); const disconnect = screen.button('接続解除');
    sync.props.onPress(); sync.props.onPress(); disconnect.props.onPress(); await screen.flush();
    assert.equal(syncs, 2); assert.equal(revoked, 0);
    pending.resolve(); await screen.flush(); assert.ok(screen.text().includes('新規 1件・更新 2件・Googleから完了 1件'));
    const automatic = () => screen.nodes().find((node) => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === 'Google Tasksの自動同期');
    automatic().props.onPress(); await screen.flush();
    assert.equal((await repository.loadGoogleSyncState(h.database, repository.LOCAL_HOUSEHOLD_ID)).enabled, false);
    assert.ok(screen.text().includes('自動同期を一時停止しました'));
    automatic().props.onPress(); await screen.flush(); assert.equal(syncs, 3);
    const calendar = screen.nodes().find((node) => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === 'Googleカレンダーの予定を家事日調整に使う');
    calendar.props.onPress(); await screen.flush(); assert.deepEqual(calendarChanges, [true]);
    assert.ok(screen.text().includes('カレンダー権限が許可されませんでした'));
    assert.equal(screen.button('カレンダーへのアクセスを許可').props.accessibilityState.disabled, false);
    await repository.setCalendarAvailabilityEnabled(h.database, true);
    await screen.press('接続解除'); assert.deepEqual(calendarChanges, [true]); assert.equal(revoked, 0); assert.equal(connected, true);
    assert.ok(unregistrations >= 2); assert.ok(screen.text().includes('Google Tasks上の家事は残しています'));
    const saved = await repository.loadGoogleSyncState(h.database, repository.LOCAL_HOUSEHOLD_ID);
    assert.equal(saved.enabled, false); assert.equal(saved.disconnected, true);
    assert.equal((await repository.loadCalendarAvailabilityState(h.database)).enabled, false);
    for (const cleanup of cleanups) cleanup?.();
  } finally { h.connection.close(); }
});

test('weather selection keeps the first pending candidate consistent and permits retry after a failure', async () => {
  const h = await fixture();
  try {
    const pending = deferred(); const saved = [];
    const { searchJapaneseMunicipalities } = await import('../src/features/weather/municipality-search.ts');
    const candidates = [searchJapaneseMunicipalities('横浜市').find(row => row.name === '横浜市'), searchJapaneseMunicipalities('横浜町')[0]];
    assert.ok(candidates.every(Boolean));
    const candidateLabel = index => candidates[index].label;
    const screen = settingsScreen('weather', { ...h.options, mocks: { ...settingsMocks,
      '@/features/weather/use-municipality-suggestions': { useMunicipalitySuggestions: () => ({ status: 'results', query: 'よこはま', error: null, candidates }) },
      '@/platform/storage/repository': { saveWeatherLocation: async (_db, value) => {
        saved.push(value);
        if (saved.length === 1) await pending.promise;
      } },
    } });
    await screen.flush();
    await screen.change('天気予報に使う市区町村', 'よこはま');
    const first = screen.button(candidateLabel(0)); const second = screen.button(candidateLabel(1));
    first.props.onPress(); second.props.onPress(); await screen.flush();
    assert.equal(saved.length, 1); assert.equal(saved[0].displayName, candidates[0].label);
    assert.equal(screen.button(candidateLabel(0)).props.accessibilityState.selected, true);
    assert.equal(screen.button(candidateLabel(1)).props.accessibilityState.selected, false);
    pending.reject(new Error('地域の保存失敗')); await screen.flush(); assert.ok(screen.text().includes('地域の保存失敗'));
    await screen.press(candidateLabel(1)); assert.equal(saved.length, 2); assert.equal(saved[1].displayName, candidates[1].label);
    assert.equal(screen.nodes().find(node => node.props.accessibilityLabel === '天気予報に使う市区町村').props.value, candidates[1].label);
  } finally { h.connection.close(); }
});

test('weather drafts remain available in inline general settings without searching again', async () => {
  const h = await fixture(); let searching = false;
  try {
    const params = { section: 'weather' };
    const screen = screenHarness('src/app/settings.tsx', { params, ...h.options, mocks: { ...settingsMocks,
      '@/features/weather/use-municipality-suggestions': { useMunicipalitySuggestions: (_query, enabled) => {
        searching = enabled; return { status: enabled ? 'searching' : 'idle', candidates: [] };
      } },
    } });
    assert.equal(searching, false);
    await screen.flush(); await screen.change('天気予報に使う市区町村', 'よこはま'); assert.equal(searching, true);
    params.section = 'general'; screen.render(); assert.equal(screen.nodes().some(node => node.props.accessibilityLabel === '天気予報に使う市区町村'), true);
    assert.equal(searching, false); assert.equal(screen.nodes().find(node => node.props.accessibilityLabel === '天気予報に使う市区町村').props.value, 'よこはま');
    params.section = 'weather'; screen.render(); assert.equal(searching, false);
    assert.equal(screen.nodes().find(node => node.props.accessibilityLabel === '天気予報に使う市区町村').props.value, 'よこはま');
    assert.equal(h.snapshot().settings.weatherLocation, undefined, 'an unconfirmed search must not replace the saved location');
  } finally { h.connection.close(); }
});

test('Google settings distinguish pending hydration and failures from a disconnected account after opening their page', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await fixture();
  try {
    for (const [status, session] of [['authRequired', true], ['error', true], ['retryPending', true], ['idle', false], ['idle', true], ['read-failed', true]]) {
      const effects = [];
      const screen = settingsScreen('tasks', { ...h.options, effect: callback => effects.push(callback), mocks: { ...settingsMocks,
        '@/features/google-sync/google-oauth-config': { getGoogleSyncOAuthConfig: () => ({ configured: true }) },
        '@/platform/google-tasks/google-sign-in-gateway': { hasGoogleTasksSession: async () => session },
        '@/platform/storage/repository': { loadGoogleSyncState: async () => {
          if (status === 'read-failed') throw new Error('read failed');
          return { enabled: true, status };
        }, loadCalendarAvailabilityState: async () => null },
      } });
      assert.ok(screen.button('接続状況を確認中…').props.disabled);
      const cleanups = effects.splice(0).map(effect => effect()); await screen.flush();
      if (status === 'read-failed') for (const delay of [400, 1_200, 3_000]) { t.mock.timers.tick(delay); await screen.flush(); }
      assert.ok(screen.text().includes(status === 'read-failed' ? '連携設定を読み込めませんでした' : status === 'idle' ? session ? '接続済み' : '再認証が必要' : status === 'authRequired' ? '再認証が必要' : status === 'retryPending' ? '再試行待ち' : 'エラー'));
      assert.equal(screen.nodes().some(node => node.props.accessibilityLabel === 'Google連携を開く'), false);
      assert.equal(screen.nodes().some(node => node.props.accessibilityLabel === 'Google Tasksの自動同期'), status !== 'read-failed');
      cleanups.forEach(cleanup => cleanup?.()); screen.unmount();
    }
  } finally { h.connection.close(); }
});

test('credits links are directly accessible on their page and absent from the settings menu', async () => {
  const h = await fixture();
  try {
    const root = screenHarness('src/app/settings.tsx', { ...h.options, mocks: settingsMocks });
    assert.equal(root.nodes().filter(node => node.props.accessibilityRole === 'link').length, 0); root.unmount();
    const page = settingsScreen('credits', { ...h.options, mocks: settingsMocks });
    assert.equal(page.nodes().filter(node => node.props.accessibilityRole === 'link').length, 3); page.unmount();
  } finally { h.connection.close(); }
});

test('onboarding finish cannot initialize twice and a failed save keeps selections for retry', async () => {
  const h = await fixture();
  try {
    const pending = deferred(); const calls = []; let completed = 0;
    const screen = screenHarness('src/features/onboarding/first-run-setup.tsx', { exportName: 'FirstRunSetup', database: h.database, props: { snapshot: h.snapshot(), onComplete: async () => { completed++; } },
      mocks: { '@/platform/storage/repository': { ...repository, completeFirstSetup: async (_db, input) => {
        calls.push(input);
        if (calls.length === 1) await pending.promise;
      } } } });
    await screen.press('基本を全解除'); await screen.press('家事はあとで選ぶ');
    const finish = screen.button('設定して始める'); finish.props.onPress(); finish.props.onPress(); await screen.flush();
    assert.equal(calls.length, 1); assert.equal(completed, 0);
    pending.reject(new Error('初期設定の保存失敗')); await screen.flush(); assert.ok(screen.text().includes('初回設定を保存できませんでした'));
    await screen.press('設定して始める'); assert.equal(calls.length, 2); assert.equal(completed, 1); assert.deepEqual(calls[0], calls[1]);
  } finally { h.connection.close(); }
});

for (const leave of ['back', 'unmount', 'blur']) {
  test(`personal appliance analysis survives ${leave} and restores the same result`, async t => {
    const pending = deferred(); let saved = 0; let requests = 0; const navigation = [];
    const job = applianceAnalysisScreenWork(request => {
      requests++;
      return pending.promise.then(() => withUploadedManual(applianceResult(), request.manual));
    });
    const mount = () => screenHarness('src/app/(tabs)/manual/appliance-care.tsx', {
      params: { returnTo: '/manual' }, effectDependencies: true, effect: callback => callback(), navigate: (...args) => navigation.push(args),
      mocks: { ...job.mocks, '@/platform/storage/repository': {
        loadApplianceCareReviewContext: async () => null,
        saveReviewedApplianceCare: async (_database, product) => { saved++; return { applianceId: product.applianceId }; },
      } },
    });
    const screen = mount(); t.after(() => screen.unmount());
    await screen.press('取扱説明書PDFを選ぶ');
    await screen.press('解析内容を確認');
    assert.match(screen.text(), /LiFlowのサーバー経由でOpenAI/u);
    assert.equal(requests, 0);
    await screen.press('キャンセル');
    assert.equal(requests, 0);
    assert.doesNotMatch(screen.text(), /送信に同意して解析/u);
    await screen.press('解析内容を確認');
    const start = screen.button('送信に同意して解析'); start.props.onPress(); start.props.onPress(); await screen.flush();
    assert.equal(requests, 1); assert.equal(job.get('owner').state, 'pending');
    job.setFocused(false);
    if (leave === 'back') { await screen.press('前の画面に戻る'); assert.deepEqual(navigation, [['dismissTo', '/manual']]); }
    if (leave !== 'blur') screen.unmount();
    pending.resolve();
    await new Promise(setImmediate);
    assert.equal(job.get('owner').state, 'ready'); assert.equal(saved, 0);
    job.setFocused(true);
    const returned = leave === 'blur' ? screen : mount();
    if (returned !== screen) t.after(() => returned.unmount());
    for (let n = 0; n < 10 && !returned.text().includes('解析結果を保存しました'); n++) await returned.flush();
    assert.match(returned.text(), /解析結果を保存しました/u);
    assert.deepEqual([requests, saved], [1, 1]);
  });
}

test('a rejected appliance PDF must be replaced before another analysis can start', async t => {
  const messages = ['別の取扱説明書PDFを選んでください。', 'サーバーが応答しませんでした。'];
  let requests = 0;
  const screen = screenHarness('src/app/(tabs)/manual/appliance-care.tsx', { effectDependencies: true, effect: callback => callback(), mocks: {
    ...applianceAnalysisScreenWork(async () => {
      const attempt = requests++;
      return { status: 'error', code: attempt === 0 ? 'INVALID_MANUAL' : 'AI_SERVICE_NO_RESULT', message: messages[attempt] };
    }).mocks,
    '@/platform/storage/repository': { saveReviewedApplianceCare: () => assert.fail('invalid manuals cannot be saved') },
  } });
  t.after(() => screen.unmount());
  await screen.press('取扱説明書PDFを選ぶ');
  await screen.press('解析内容を確認'); await screen.press('送信に同意して解析');
  await screen.flush();
  assert.match(screen.text(), /別の取扱説明書PDFを選んでください/u);
  assert.doesNotMatch(screen.text(), /解析内容を確認/u);
  assert.equal(requests, 1);
  await screen.press('PDFを変更');
  assert.doesNotMatch(screen.text(), /別の取扱説明書PDFを選んでください/u);
  await screen.press('解析内容を確認'); await screen.press('送信に同意して解析');
  await screen.flush();
  assert.match(screen.text(), /サーバーが応答しませんでした/u);
  assert.equal(screen.button('解析内容を確認').props.accessibilityState.disabled, false);
  assert.equal(requests, 2);
});

test('personal reanalysis keeps the appliance read failure visible until a read retry succeeds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const screen = screenHarness('src/app/(tabs)/manual/appliance-care.tsx', { params: { applianceId: 'saved-appliance' }, effectDependencies: true,
    effect: callback => callback(), mocks: {
      ...applianceAnalysisScreenWork(() => assert.fail('a read retry must not start an analysis')).mocks,
      '@/platform/storage/repository': { ...repository, loadApplianceCareReviewContext: async () => {
        if (++reads <= 4) throw new Error('temporary read failure');
        return { appliance: { category: '掃除機', analysis: null }, chores: [] };
      } },
    } });
  t.after(() => screen.unmount());
  await screen.flush();
  assert.doesNotMatch(screen.text(), /登録した家電を読み込めませんでした/u);
  for (const delay of [400, 1_200, 3_000]) { t.mock.timers.tick(delay); await screen.flush(); }
  assert.match(screen.text(), /登録した家電を読み込めませんでした/u);
  assert.equal(screen.button('取扱説明書PDFを選ぶ').props.accessibilityState.disabled, true);
  await screen.press('家電を再読込');
  await screen.flush();
  assert.equal(reads, 5);
  assert.doesNotMatch(screen.text(), /登録した家電を読み込めませんでした/u);
  assert.equal(screen.button('取扱説明書PDFを選ぶ').props.accessibilityState.disabled, false);
});

test('an appliance display failure after saving can retry the read without repeating analysis or writing', async t => {
  const f = await fixture(); t.after(() => f.connection.close());
  let requests = 0, saves = 0, reads = 0;
  const screen = screenHarness('src/app/(tabs)/manual/appliance-care.tsx', { ...f.options, effectDependencies: true, effect: callback => callback(), mocks: {
    ...applianceAnalysisScreenWork(async ({ manual }) => { requests++; return withUploadedManual(applianceResult(), manual); }).mocks,
    '@/platform/storage/repository': { ...repository,
      saveReviewedApplianceCare: async (...args) => { saves++; return repository.saveReviewedApplianceCare(...args); },
      loadApplianceCareReviewContext: async (...args) => {
        if (++reads === 2) throw new Error('display read failed');
        return repository.loadApplianceCareReviewContext(...args);
      },
    },
  } });
  t.after(() => screen.unmount());
  await screen.press('取扱説明書PDFを選ぶ'); await screen.press('解析内容を確認'); await screen.press('送信に同意して解析');
  for (let n = 0; n < 20 && reads < 2; n++) await screen.flush();
  assert.equal(reads, 2);
  assert.doesNotMatch(screen.text(), /家電は保存済みです。|表示を再読込/u);
  const cycleInput = () => screen.nodes().find(node => node.type === 'TextInput' && node.props.accessibilityLabel?.endsWith('の周期'));
  assert.equal(cycleInput()?.props.editable, false);
  assert.doesNotMatch(screen.text(), /周期の変更を保存/u);
  assert.doesNotMatch(screen.text(), /解析結果を保存できませんでした/u);
  await new Promise(resolve => setTimeout(resolve, 450)); await screen.flush();
  assert.doesNotMatch(screen.text(), /家電は保存済みです。|表示を再読込/u);
  assert.equal(cycleInput()?.props.editable, true);
  assert.deepEqual([requests, saves, reads], [1, 1, 3]);
});

test('leaving a personal appliance during its committed save preserves the save lock until SQLite finishes', async () => {
  const f = await fixture(); const gate = deferred(); const done = deferred(); let requests = 0; let saves = 0; let screen; const cleanups = [];
  const job = applianceAnalysisScreenWork(async request => { requests++; return withUploadedManual(applianceResult(), request.manual); });
  try {
    screen = screenHarness('src/app/(tabs)/manual/appliance-care.tsx', { ...f.options, effectDependencies: true,
      effect: callback => { const cleanup = callback(); if (cleanup) cleanups.push(cleanup); },
      mocks: {
        ...job.mocks,
        '@/platform/storage/repository': { ...repository, saveReviewedApplianceCare: async (...args) => {
          saves++; await gate.promise; try { return await repository.saveReviewedApplianceCare(...args); } finally { done.resolve(); }
        } },
      } });
    await screen.press('取扱説明書PDFを選ぶ'); await screen.flush();
    await screen.press('解析内容を確認');
    const originalStart = screen.button('送信に同意して解析'); originalStart.props.onPress();
    for (let n = 0; n < 30 && saves === 0; n++) await screen.flush(); assert.equal(saves, 1); assert.equal(requests, 1);
    job.setFocused(false); await screen.flush();
    assert.equal(job.get('owner').state, 'ready', 'leaving keeps the received result until the SQLite save finishes');
    assert.match(screen.text(), /解析結果を保存中/u);
    assert.doesNotMatch(screen.text(), /解析内容を確認/u);
    originalStart.props.onPress(); await screen.flush(); assert.equal(requests, 1); assert.equal(saves, 1);
    gate.resolve(); await done.promise;
    for (let n = 0; n < 30 && !screen.text().includes('解析結果を保存し'); n++) await screen.flush();
    assert.match(screen.text(), /解析結果を保存し/u); assert.equal(f.connection.prepare('SELECT COUNT(*) AS n FROM appliances').get().n, 1);
  } finally { gate.resolve(); if (saves) await done.promise; await screen?.flush(); cleanups.forEach(cleanup => cleanup()); f.connection.close(); }
});
