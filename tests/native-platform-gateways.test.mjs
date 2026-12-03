import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { createBackgroundAudit } from '../src/features/google-sync/background-audit.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadNativeModule as load } from './helpers/native-module.mjs';
import * as applianceAnalysisValidation from '../src/features/appliance-care/analysis-validation.ts';
import * as manualUploadContract from '../server/appliance-care-api/src/manual-upload-contract.mjs';

for (const platform of ['ios', 'android']) {
  test(`${platform} notification gateway coalesces permission requests and creates Android channels before asking`, async () => {
    const events = []; let resolve; let canAskAgain = true; let settingsRequests = 0;
    const settingsRequired = () => { settingsRequests++; };
    const { ExpoLocalNotificationGateway } = load('src/platform/notifications/expo-local-notification-gateway.ts', {
      'react-native': { Platform: { OS: platform } },
      'expo-notifications': { AndroidImportance: { DEFAULT: 3 },
        setNotificationChannelAsync: async (id) => { events.push(`channel:${id}`); },
        getPermissionsAsync: async () => { events.push('get'); return { granted: false, canAskAgain }; },
        requestPermissionsAsync: () => { events.push('ask'); return new Promise((done) => { resolve = done; }); },
      },
    });
    const gateway = new ExpoLocalNotificationGateway();
    const first = gateway.requestPermission(settingsRequired); const second = gateway.requestPermission();
    await new Promise(setImmediate);
    assert.deepEqual(events, platform === 'android' ? ['channel:housework-reminders', 'get', 'ask'] : ['get', 'ask']);
    resolve({ granted: false }); assert.deepEqual(await Promise.all([first, second]), [false, false]);
    assert.equal(settingsRequests, 0, 'a new denial does not reopen system settings');
    const third = gateway.requestPermission(); await new Promise(setImmediate); resolve({ granted: true });
    assert.equal(await third, true); assert.equal(events.filter((event) => event === 'ask').length, 2);
    canAskAgain = false;
    assert.equal(await gateway.requestPermission(settingsRequired), false);
    assert.equal(settingsRequests, 1);
    assert.equal(events.filter((event) => event === 'ask').length, 2);
  });

  test(`${platform} notification schedule round trip retains date, identity, subtitle and metadata without duplicates`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-26T00:00:00Z') });
    const saved = new Map();
    const { ExpoLocalNotificationGateway } = load('src/platform/notifications/expo-local-notification-gateway.ts', {
      'react-native': { Platform: { OS: platform } },
      'expo-notifications': { SchedulableTriggerInputTypes: { DATE: 'date' },
        scheduleNotificationAsync: async (value) => { saved.set(value.identifier, value); return value.identifier; },
        getAllScheduledNotificationsAsync: async () => [...saved.values()],
        cancelScheduledNotificationAsync: async (id) => { saved.delete(id); },
      },
    });
    const gateway = new ExpoLocalNotificationGateway();
    const request = { key: 'housework-digest:2026-10-27', title: '今日の家事', subtitle: '2件の未完了タスク',
      body: '食器を洗う、洗濯する', fireAt: '2026-10-26T23:00:00.000Z', data: { kind: 'daily-housework-digest', date: '2026-10-27' } };
    await gateway.schedule(request); await gateway.schedule(request);
    assert.equal(saved.size, 1);
    assert.equal(saved.get(request.key).trigger.date.toISOString(), request.fireAt);
    assert.equal(saved.get(request.key).trigger.channelId, 'housework-reminders');
    assert.deepEqual(await gateway.getScheduledRequests(), [request]);
    await assert.rejects(gateway.schedule({ ...request, fireAt: 'invalid' }), RangeError);
    await gateway.cancel(request.key); assert.deepEqual(await gateway.getScheduledRequests(), []);
  });

  test(`${platform} appliance API uses the reachable emulator host while preserving an explicit deployment URL`, () => {
    const previous = process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL;
    try {
      delete process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL;
      const { applianceCareApiBaseUrl } = load('src/features/appliance-care/api-client.ts', {
        'react-native': { Platform: { OS: platform } },
        '@/features/appliance-care/official-url': {}, './polling': {},
        './analysis-validation': applianceAnalysisValidation, './manual-source': {},
        '../../../server/appliance-care-api/src/manual-upload-contract.mjs': manualUploadContract,
        '@noble/hashes/sha2.js': { sha256 }, '@noble/hashes/utils.js': { bytesToHex, utf8ToBytes },
      });
      assert.equal(applianceCareApiBaseUrl(), platform === 'android' ? 'http://10.0.2.2:8787' : 'http://localhost:8787');
      process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL = ' https://api.example.test/// ';
      assert.equal(applianceCareApiBaseUrl(), 'https://api.example.test');
    } finally {
      if (previous === undefined) delete process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL;
      else process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL = previous;
    }
  });
}

test('native entry defines background work before Router can mount any screens', async () => {
  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(packageJson.main, 'index.ts');
  const events = []; const tasks = new Map();
  const googleTask = 'housework-planner-google-tasks-sync';
  const applianceTask = 'housework-planner-appliance-analysis-result';
  const backgroundMocks = {
    './background-audit': { createBackgroundAudit },
    'expo-background-task': { BackgroundTaskResult: { Success: 'success', Failed: 'failed' } },
    'expo-task-manager': { defineTask: (name, run) => { events.push(`define:${name}`); tasks.set(name, run); },
      isAvailableAsync: async () => true, isTaskRegisteredAsync: async () => true },
    'expo-sqlite': { openDatabaseAsync: async (_name, options) => {
      assert.equal(options.useNewConnection, true);
      return { closeAsync: async () => { events.push('close'); } };
    } },
    '@/platform/google-calendar/personal-runtime': { nativePersonalGoogleCalendar: () => ({ sync: async () => ({ kind: 'skipped' }) }) },
    './background-work': { personalCalendarHasPendingWork: async () => true },
      './coordinator': { syncGoogleTasks: async () => { events.push('sync'); return { kind: 'success' }; } },
    '@/platform/sharing/private-calendar-sync': { syncKnownPrivateCalendar: async budget => {
      assert.equal(budget, 15000);
      events.push('private-calendar');
    } },
    '@/platform/sharing/workspaces': { syncSharingWorkspace: async (budget) => { assert.equal(budget, 30000); events.push('sharing'); } },
    '@/platform/storage/repository': { LOCAL_HOUSEHOLD_ID: 'home', initializeLocalDatabase: async () => { events.push('initialize'); },
      loadGoogleSyncState: async () => ({ enabled: true }) },
    '../../platform/subscription/runtime': { subscriptionRequired: false },
    '../../platform/appliance-care/analysis-work': { currentAnalysisOwner: async () => 'owner',
      hasNativeAnalysisBackgroundWork: async () => true,
      resumeAnalysisWork: async (_database, owner, options) => {
        assert.equal(owner, 'owner'); assert.deepEqual(options, { timeoutMs: 20_000 });
        events.push('resume-analysis'); return true;
      } },
    '../../platform/storage/analysis-deliveries': { deviceAnalysisDeliveries: database => database },
    '../../platform/appliance-care/receipt-recovery': { recoverNativeAnalysisReceipts: async () => { events.push('recover-receipts'); } },
  };
  load(packageJson.main, {
    get './src/features/google-sync/background-task'() {
      return load('src/features/google-sync/background-task.ts', backgroundMocks);
    },
    get './src/features/appliance-care/analysis-background-task'() {
      return load('src/features/appliance-care/analysis-background-task.ts', backgroundMocks);
    },
    get 'expo-router/entry'() { assert.ok(tasks.has(googleTask) && tasks.has(applianceTask)); events.push('router'); return {}; },
  });
  assert.deepEqual(events, [`define:${googleTask}`, `define:${applianceTask}`, 'router']);
  assert.equal(await tasks.get(googleTask)({}), 'success');
  assert.deepEqual(events.slice(3), ['initialize', 'sync', 'close', 'private-calendar', 'sharing', 'close']);
  assert.equal(await tasks.get(applianceTask)({}), 'success');
  assert.deepEqual(events.slice(-3), ['resume-analysis', 'recover-receipts', 'close']);
  for (const run of tasks.values()) assert.equal(await run({ error: { message: 'OS error' } }), 'failed');
});

test('background keeps receipt recovery registered after a paid subscription expires and across a stale account callback', async () => {
  let callback;
  let owner = 'a';
  let waiting = true;
  let fail = false;
  let changeAccount = false;
  let close = 0;
  let receipts = 0;
  let unregistered = 0;
  load('src/features/appliance-care/analysis-background-task.ts', {
    'expo-task-manager': { defineTask: (_name, run) => { callback = run; }, isAvailableAsync: async () => true, isTaskRegisteredAsync: async () => true },
    'expo-background-task': { BackgroundTaskResult: { Success: 'success', Failed: 'failed' }, unregisterTaskAsync: async () => { unregistered++; } },
    'expo-sqlite': { openDatabaseAsync: async () => ({ closeAsync: async () => { close++; } }) },
    '../../platform/subscription/runtime': { subscriptionRequired: true, subscriptionAccessDeadline: async () => 0 },
    '../../platform/appliance-care/analysis-work': { currentAnalysisOwner: async () => owner,
      hasNativeAnalysisBackgroundWork: async (_db, selected, mayAnalyze) => {
        assert.equal(selected, owner);
        assert.equal(mayAnalyze, false);
        return waiting;
      },
      resumeAnalysisWork: async () => { assert.fail('No paid analysis after expiry'); } },
    '../../platform/storage/analysis-deliveries': { deviceAnalysisDeliveries: database => database },
    '../../platform/appliance-care/receipt-recovery': { recoverNativeAnalysisReceipts: async (_store, scope) => {
      assert.deepEqual(scope, { expectedOwner: 'a', background: true }); receipts++;
      if (changeAccount) owner = 'b';
      if (fail) throw new Error('offline');
      return waiting ? { retryAt: Date.now() + 1000 } : false;
    } },
  });
  assert.equal(await callback({}), 'success'); assert.equal(unregistered, 0);
  fail = true;
  assert.equal(await callback({}), 'failed'); assert.equal(unregistered, 0);
  fail = false; waiting = false; changeAccount = true;
  assert.equal(await callback({}), 'success'); assert.equal(unregistered, 0);
  owner = 'a'; changeAccount = false;
  assert.equal(await callback({}), 'success'); assert.equal(unregistered, 1);
  assert.equal(receipts, 4); assert.equal(close, 4);
});

test('background tasks close their SQLite connection after a sync failure without mounting UI', async () => {
  let callback; let closed = 0;
  load('src/features/google-sync/background-task.ts', {
    './background-audit': { createBackgroundAudit },
    'expo-background-task': { BackgroundTaskResult: { Success: 'success', Failed: 'failed' } },
    'expo-task-manager': { defineTask: (_name, run) => { callback = run; } },
    'expo-sqlite': { openDatabaseAsync: async () => ({ closeAsync: async () => { closed++; } }) },
    '@/platform/google-calendar/personal-runtime': { nativePersonalGoogleCalendar: () => ({ sync: async () => ({ kind: 'skipped' }) }) },
      './coordinator': { syncGoogleTasks: async () => { throw new Error('SQLite busy'); } },
    '@/platform/sharing/private-calendar-sync': { syncKnownPrivateCalendar: async () => {} },
    '@/platform/sharing/workspaces': { syncSharingWorkspace: async () => {} },
    '@/platform/storage/repository': { LOCAL_HOUSEHOLD_ID: 'home', initializeLocalDatabase: async () => {}, loadGoogleSyncState: async () => ({ enabled: true }) },
  });
  assert.equal(await callback({}), 'failed'); assert.equal(closed, 2);
});


test('screen roots keep Android controls outside the status bar without double insets or changing iOS', () => {
  const flatten = value => Array.isArray(value) ? Object.assign({}, ...value.map(flatten)) : value;
  const render = (platform, top) => load('src/components/screen-safe-area.tsx', {
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }) },
    'react-native': { Platform: { OS: platform }, StatusBar: { currentHeight: 24 }, StyleSheet: { flatten } },
    'react-native-safe-area-context': { SafeAreaView: 'NativeSafeAreaView', useSafeAreaInsets: () => ({ top, right: 0, bottom: 16, left: 0 }) },
  }).SafeAreaView;
  const style = { flex: 1, paddingTop: 6 }; const edges = ['top', 'bottom']; const onLayout = () => {};
  for (const top of [0, 24, 48]) {
    const view = render('android', top)({ style, edges, onLayout, children: 'header' });
    const effectiveTop = flatten(view.props.style).paddingTop;
    assert.equal(effectiveTop, Math.max(top, 24) + style.paddingTop);
    assert.equal(view.props.edges.top, 'maximum', 'the native inset cannot be added a second time');
    assert.equal(view.props.edges.bottom, 'additive'); assert.equal(view.props.onLayout, onLayout); assert.equal(view.props.children, 'header');
  }
  const bottom = render('android', 48)({ style, edges: ['bottom'] });
  assert.equal(bottom.props.style, style); assert.deepEqual(bottom.props.edges, ['bottom']);
  const maximum = render('android', 24)({ style: { paddingTop: 50 }, edges: { top: 'maximum', bottom: 'off' } });
  assert.equal(flatten(maximum.props.style).paddingTop, 50);
  const ios = render('ios', 59)({ style, edges }); assert.equal(ios.props.style, style); assert.equal(ios.props.edges, edges);
  for (const top of [0, 59]) {
    const firstFrame = render('ios', top)({ style, edges, stableTopInset: true });
    assert.equal(flatten(firstFrame.props.style).paddingTop, style.paddingTop + top);
    assert.equal(firstFrame.props.edges.top, 'maximum');
    assert.equal(firstFrame.props.edges.bottom, 'additive');
  }
  assert.deepEqual(style, { flex: 1, paddingTop: 6 }); assert.deepEqual(edges, ['top', 'bottom']);
});
