import {  } from './helpers/calendar-ui.mjs';
import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from './helpers/sqlite.mjs';
import { sharingTestCrypto as crypto } from './helpers/sharing-crypto.mjs';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createV2DevelopmentPreview } from '../src/features/sharing/development/v2-preview-session.ts';
import { addDays } from '../src/domain/scheduling/local-date.ts';
import { createV2ScreenSession } from '../src/features/sharing/v2-ui/screen-session.ts';
import * as displayStore from '../src/features/sharing/v2-ui/workspace-display-store.ts';

// RN provides an idle scheduler. Advance it deliberately so prefetch is distinct
// from lifecycle/command work instead of racing a Node-only setTimeout fallback.
const idleWork = new Map(); let idleId = 0;
globalThis.requestIdleCallback = work => {
  const id = ++idleId;
  idleWork.set(id, () => {
  idleWork.delete(id);
  work({ didTimeout: false, timeRemaining: () => 50 });
});
  return id;
};
globalThis.cancelIdleCallback = id => idleWork.delete(id);

async function fixture(initialTime) {
  const h = createDatabase(); let id = 0; let syncs = 0;
  let clock = initialTime ? () => new Date(initialTime) : () => new Date();
  const preview = await createV2DevelopmentPreview({ development: true, crypto, makeId: () => `workspace-screen-${++id}`, now: () => clock(),
    openDatabase: async () => ({ database: h.database, close: async () => h.connection.close() }) });
  const name = (await preview.readModel({ management: true, groupPolicy: true })).groupSettings.name;
  await preview.controller.actions.editGroupOptions([{ field: 'name', value: '選択した家族', basisOperationIds: name.candidates.map(candidate => candidate.operationId) }]);
  const active = { protocol: 2, groupId: preview.groupId, userId: preview.userId, identity: { deviceId: 'native-device' }, record: async () => ({ status: 'active' }),
    session: { controller: preview.controller }, sync: async () => { syncs++; } };
  const context = { ready: true, active, userId: preview.userId, group: { groupId: preview.groupId, displayName: '選択した家族' } };
  const leaves = new Set();
  return { ...h, leaves, dispose: () => {
    for (const leave of leaves) leave();
    h.connection.close();
  }, preview, context, personalSnapshot: { chores: [], completions: [], settings: { frequencyMode: 'balanced', restDays: [], heavyDailyLimit: 2, normalDailyLimit: 3 } }, callbacks: new Set(), calendarCallbacks: new Set(), localCalendarCallbacks: new Set(), appStateListeners: new Set(),
    now: () => clock(), setNow: value => { clock = () => new Date(value); }, calendarReads: 0, calendarChecks: [], sessionInputs: [], synced: () => syncs };
}
// The delivery reader returns at most one batch. Assertions need the full local queue.
function pendingOutbox(f, groupId = f.preview.groupId) {
  return f.database.getAllAsync(`SELECT o.operation_json, q.encrypted_envelope, q.attempts, q.next_attempt_at
    FROM sharing_outbox q JOIN sharing_operations o USING(operation_id)
    WHERE o.group_id = ? ORDER BY o.logical_clock, o.operation_id`, groupId);
}

async function route(f, platform, file, params = {}, readyText = '今日の家事') {
  let focus; let picker; const navigation = [];
  const view = ({ index: 'home', 'add-chore': 'addChore', 'chore-options': 'advancedSettings', 'assignment-requests': 'assignmentRequests', 'date-rights': 'dateRights', 'group-rules': 'groupPolicy', 'appliance-review': 'applianceReview' })[file] ?? file;
  const screen = screenHarness('tests/helpers/workspace-route-host.tsx', { effectDependencies: true, effect: callback => callback(), exportName: 'WorkspaceRouteHost', layoutEffect: callback => callback(), props: { view }, platform, params, focusEffect: (callback) => { focus = callback; },
    appStateListener: callback => f.appStateListeners.add(callback), navigate: (...args) => navigation.push(args), datePicker:value=>{picker=value;},
    mocks: {
      // The native document is tested separately with actual virtual unmounts. Route tests
      // exercise the requested chapter, as the native jump makes it the visible editor.
      '../../../components/chore-book': { ChoreBook: props => ({ type: 'ChoreBook', props: { ...props, children: [props.title, props.titleAccessory, props.header,
        props.chores.length ? props.renderChore(props.chores.find(row => row.id === props.selectedId) ?? props.chores[0]) : null, props.footer] } }) },
      '../../../hooks/use-workspace': { useWorkspace: () => f.context },
      './workspace-display-store': { ...displayStore, createWorkspaceDisplayStore: loader => displayStore.createWorkspaceDisplayStore(loader, f.now) },
      './screen-session': { createV2ScreenSession: input => { f.sessionInputs.push(input); const source = createV2ScreenSession({ ...input, now: f.now });
        return { ...source, readModel: async options => {
          (f.planReadOptions ??= []).push(options);
          await f.planBarrier;
          return source.readModel(options);
        } }; } },
      '@/platform/sharing/workspaces': { sharingFailureMessage: () => '同期を確認してください。', subscribeSharingChanges: (callback) => {
        f.callbacks?.add(callback);
        return () => f.callbacks?.delete(callback);
      } },
      '../../../platform/sharing/private-calendar-runtime': { openPrivateCalendarRuntime: userId => { assert.equal(userId, f.context.userId); return {
        subscribe: callback => { f.calendarCallbacks.add(callback); return () => f.calendarCallbacks.delete(callback); },
        readForPlan: async () => { f.calendarReads++; return f.calendar ?? null; },
        readPlannerPreferences: async () => f.preferences ?? null,
        readOwnCalendar: async target => { f.calendarChecks.push(structuredClone(target)); return { kind: 'conflict' }; },
      }; } },
      '../../../platform/storage/calendar-events': {
        readLocalCalendar: async () => ({ events: f.localEvents ?? [], exceptions: [], categories: [], draft: null }),
        subscribeLocalCalendar: (_database, changed) => {
          f.localCalendarCallbacks.add(changed);
          return () => f.localCalendarCallbacks.delete(changed);
        },
      },
      '../../../platform/storage/personal-schedule-settings': { readPersonalScheduleSettings: async database => {
        assert.equal(database, f.database); return f.personalSnapshot.settings;
      } },
      '../../../hooks/use-planner-data': { usePlannerData: () => ({ database: f.database, snapshot: f.personalSnapshot }) } } });
  const leaveFocus = focus?.();
  const leave = () => {
    leaveFocus?.();
    screen.unmount();
    f.leaves.delete(leave);
  };
  f.leaves.add(leave);
  for (let n = 0; n < 30 && !(readyText === '共有カレンダー' ? screen.nodes().some(node => node.props.testID === 'calendar-weeks') : screen.text().includes(readyText)); n++) await screen.flush();
  assert.ok((readyText === '共有カレンダー' ? screen.nodes().some(node => node.props.testID === 'calendar-weeks') : screen.text().includes(readyText)), screen.text());
  return { screen, leave, navigation, picker:()=>picker };
}
async function activateChore(screen) {
  const check = screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === 'この条件で家事を有効にする');
  assert.ok(check); assert.equal(check.props.disabled, false); check.props.onPress();
  for (let i = 0; i < 15; i++) await screen.flush();
}
for (const platform of ['ios', 'android']) {
  test(`${platform} a review link cannot open a different group after the workspace changes`, async () => {
    const f = await fixture();
    try {
      const ui = await route(f, platform, 'waste', { groupId: 'an-older-group' }, '所属グループを確認してください。');
      assert.equal(f.sessionInputs.length, 0);
      ui.screen.button('共有グループへ');
    } finally { f.dispose(); }
  });
  test(`${platform} wider calendar and settings preparation waits for idle and a superseded preparation cannot restart it`, async () => {
    const f = await fixture();
    const waitForIdle = async () => { for (let i = 0; i < 75 && idleWork.size === 0; i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
      await ui.screen.flush();
    }
      assert.ok(idleWork.size); return [...idleWork.values()].at(-1); };
    let ui;
    try {
      ui = await route(f, platform, 'index'); const oldWarm = await waitForIdle();
      assert.equal(f.planReadOptions.some(options => options?.calendarMonth), false);
      for (const callback of f.appStateListeners) callback('active');
      oldWarm();
      assert.equal(f.planReadOptions.some(options => options?.calendarMonth), false, 'cancelled idle callbacks cannot start stale preparation');
      const warm = await waitForIdle(); warm();
      for (let i = 0; i < 100 && !f.planReadOptions.some(options => options?.choreSettings); i++) await ui.screen.flush();
      assert.ok(f.planReadOptions.some(options => options?.calendarMonth === 'current'));
      assert.ok(f.planReadOptions.some(options => options?.choreSettings && options.management));
      ui.leave();
    } finally { f.dispose(); }
  });
  test(`${platform} a saved home is usable before restore while completion waits for current authority and commits once after restoration`, async () => {
    const f = await fixture();
    try {
      const model = await f.preview.readModel(); const active = f.context.active;
      f.context.startupDisplay = { record: { ...f.context.group, userId: f.context.userId }, model }; f.context.active = null;
      const before = (await pendingOutbox(f)).length;
      const ui = await route(f, platform, 'index');
      assert.equal(f.sessionInputs.length, 0, 'saved display does not construct an unverified controller');
      assert.equal(typeof ui.screen.button('家事の完了を記録').props.onPress, 'function', 'an authenticated saved home exposes personal recording before its snapshot has loaded');
      const check = ui.screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && typeof node.props.onPress === 'function' && !node.props.disabled);
      assert.ok(check, ui.screen.text()); const completing = check.props.onPress();
      await ui.screen.flush(); assert.equal((await pendingOutbox(f)).length, before);
      f.context.active = active; ui.screen.render(); await ui.screen.flush(); await completing; await ui.screen.flush();
      assert.equal((await pendingOutbox(f)).length, before + 1);
      ui.leave();
    } finally { f.dispose(); }
  });
  test(`${platform} a restored card commits through current authority without waiting for unrelated presentation preparation`, async () => {
    const f = await fixture(); let release; let completing; let ui;
    try {
      const model = await f.preview.readModel(); const active = f.context.active;
      f.context.startupDisplay = { record: { ...f.context.group, userId: f.context.userId }, model }; f.context.active = null;
      f.planBarrier = new Promise(resolve => { release = resolve; });
      const before = (await pendingOutbox(f)).length;
      ui = await route(f, platform, 'index');
      const check = ui.screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && typeof node.props.onPress === 'function' && !node.props.disabled);
      assert.ok(check, ui.screen.text()); completing = check.props.onPress(); await ui.screen.flush();
      assert.equal((await pendingOutbox(f)).length, before);
      f.context.active = active; ui.screen.render();
      for (let i = 0; i < 40 && (await pendingOutbox(f)).length === before; i++) await ui.screen.flush();
      assert.equal((await pendingOutbox(f)).length, before + 1,
        'an authenticated command must not queue behind calendar/preferences/presentation preparation');
      release(); await completing; await ui.screen.flush();
      assert.equal((await pendingOutbox(f)).length, before + 1);
    } finally { release?.(); await completing; ui?.leave(); f.dispose(); }
  });
  test(`${platform} saved guide and library content is visible before restoration without constructing an unverified controller`, async () => {
    const f = await fixture();
    try {
      const model = await f.preview.readModel();
      f.context.startupDisplay = { record: { ...f.context.group, userId: f.context.userId }, model }; f.context.active = null;
      const before = await pendingOutbox(f);
      for (const [view, params, ready] of [['chores', {}, '家事一覧'], ['guide', { choreId: model.plan.chores[0].id }, model.plan.chores[0].name]]) {
        const ui = await route(f, platform, view, params, ready);
        assert.equal(f.sessionInputs.length, 0, 'cached descriptions cannot construct or authorize a live controller');
        assert.deepEqual(await pendingOutbox(f), before);
        ui.leave();
      }
    } finally { f.dispose(); }
  });
  test(`${platform} a cold calendar shows its verified saved range before restoration without authorizing a controller`, async () => {
    const f = await fixture();
    try {
      const model = await f.preview.readModel();
      f.context.startupDisplay = { record: { ...f.context.group, userId: f.context.userId }, model }; f.context.active = null;
      const before = await pendingOutbox(f);
      const ui = await route(f, platform, 'calendar', {}, '共有カレンダー');
      assert.equal(f.sessionInputs.length, 0); assert.deepEqual(await pendingOutbox(f), before);
      assert.ok(ui.screen.nodes().some(node => node.props.accessibilityLabel === '予定を追加'));
      ui.leave();
    } finally { f.dispose(); }
  });
  test(`${platform} normal v2 routes use only the authenticated private preference limits and preserve shared outbox and plan`, async () => {
    const f = await fixture();
    try {
      const before = await f.preview.readModel(); const outbox = await pendingOutbox(f, f.context.active.groupId);
      f.preferences = { ownerUserId: f.context.userId, restDays: [1], loadLimits: { heavyDailyLimit: 1, normalDailyLimit: 7 } };
      const ui = await route(f, platform, 'index', {}, '今日の家事');
      const own = await f.sessionInputs.at(-1).readPreferences();
      assert.deepEqual(own.settings.restDays, [1]);
      assert.deepEqual(own.settings.loadLimits, f.preferences.loadLimits);
      assert.equal((await f.preview.readModel()).plan.planHash, before.plan.planHash);
      assert.deepEqual(await pendingOutbox(f, f.context.active.groupId), outbox);
      ui.leave?.();
      f.preferences = { ...f.preferences, ownerUserId: 'foreign-owner' };
      const denied = await route(f, platform, 'index', {}, '家事を読み込めませんでした。');
      assert.equal(denied.screen.nodes().filter(node => node.props.accessibilityRole === 'alert').length, 1);
      assert.doesNotMatch(denied.screen.text(), /本人の予定設定を確認してください|フローリングを掃除する/u);
      assert.deepEqual(await pendingOutbox(f, f.context.active.groupId), outbox);
      denied.leave?.();
    } finally { f.dispose(); }
  });
  test(`${platform} selected v2 workspace routes reuse authenticated forms and preserve historical round parameters`, async () => {
    const f = await fixture();
    try {
      const model = await f.preview.readModel();
      const round = model.plan.occurrences.find((item) => item.activeInPeriod);
      const subject = round.subjects[0];
      const params = { occurrenceId: round.id, subjectId: subject.id, anchorDate: round.anchorDate };
      for (const [file, ready] of [['calendar', '共有カレンダー'], ['history', '実施履歴'], ['requests', '日時の変更申請'], ['assignment-requests', '担当の変更申請'],
        ['round', '共通の設定を開く'], ['date', '日時の指定'], ['assignment', '担当変更の適用範囲'], ['chores', '家事一覧'],
        ['add-chore', '家事を追加'], ['details', '詳細設定'], ['chore-options', '詳細設定'], ['group-rules', 'グループの種類'], ['date-rights', '日時変更の権限'], ['waste', '未登録'], ['appliances', '家電一覧'], ['appliance', 'お手入れ方法'], ['appliance-review', '取扱説明書PDFを選ぶ']]) {
        const r = await route(f, platform, file, ['details', 'chore-options', 'date-rights'].includes(file) ? { choreId: round.choreId } : params, ready);
        try {
          assert.equal(f.sessionInputs.at(-1).groupId, f.context.active.groupId, 'routes retain the authenticated group without repeating its name on every page');
          assert.equal(r.screen.text().includes('クラウドへ送信しません'), false);
          if (file === 'appliance-review') {
            assert.doesNotMatch(r.screen.text(), /解析内容を確認/u);
            await r.screen.press('取扱説明書PDFを選ぶ'); await r.screen.flush();
            assert.equal(r.screen.button('解析内容を確認').props.disabled, false);
          }
        } finally { r.leave?.(); }
      }
      const home = await route(f, platform, 'index');
      assert.equal(home.screen.text().includes('今すぐ同期'), false);
      assert.equal(home.screen.text().includes('設定を検査'), false);
      await home.screen.press('グループを開く');
      assert.deepEqual(home.navigation.at(-1), ['push', { pathname: '/sharing/group/[groupId]', params: { groupId: f.preview.groupId } }]);
      home.leave?.();
      const detail = await route(f, platform, 'round', params, '共通の設定を開く'); await detail.screen.press('日時を変更');
      assert.deepEqual(detail.navigation.at(-1), ['push', { pathname: '/group-v2/date', params }]); detail.leave?.();
      const editor = await route(f, platform, 'details', { choreId: round.choreId }, '詳細設定'); await editor.screen.press('詳細設定を開く');
      assert.deepEqual(editor.navigation.at(-1), ['push', { pathname: '/group-v2/chore-options', params: { choreId: round.choreId } }]);
      editor.leave?.();
      const advanced = await route(f, platform, 'chore-options', { choreId: round.choreId }, '詳細設定');
      assert.ok(advanced.screen.nodes().some(node=>node.type==='TextInput'&&node.props.accessibilityLabel==='共有家事の名前'));
      assert.equal(advanced.screen.nodes().some(node=>node.props.accessibilityLabel==='日時変更の権限を開く'),false); advanced.leave?.();
    } finally { f.dispose(); }
  });
  test(`${platform} unselected or mismatched v2 workspace routes never load shared controllers or expose edit controls`, () => {
    for (const active of [null, { protocol: 1 }, { protocol: 2, userId: 'another-account' }]) {
      let focused = 0;
      const context = { ready: true, active, userId: 'owner' };
      for (const file of ['index', 'round', 'date', 'assignment', 'configuration', 'requests', 'assignment-requests', 'history', 'calendar', 'chores', 'details', 'add-chore', 'group-rules', 'date-rights', 'waste', 'appliances', 'appliance', 'appliance-review']) {
        const view = ({ index: 'home', 'add-chore': 'addChore', 'assignment-requests': 'assignmentRequests', 'date-rights': 'dateRights', 'group-rules': 'groupPolicy', 'appliance-review': 'applianceReview' })[file] ?? file;
        const screen = screenHarness('tests/helpers/workspace-route-host.tsx', { exportName: 'WorkspaceRouteHost', layoutEffect: callback => callback(), props: { view }, platform, params: {}, focusEffect: () => { focused++; }, mocks: {
          '../../../hooks/use-workspace': { useWorkspace: () => context }, '../../../hooks/use-planner-data': { usePlannerData: () => ({}) } } });
        assert.match(screen.text(), /所属グループを確認/u); assert.equal(screen.nodes().some((node) => node.type === 'TextInput'), false);
      }
      assert.equal(focused, 0);
    }
  });
  test(`${platform} an unconfigured shared chore stays disabled until explicit valid initial settings and then enters the autosave editor`, async () => {
    const f = await fixture();
    try {
      const model = await f.preview.readModel(); const chore = model.plan.chores.find((item) => item.id.endsWith('.liflow-catalog-6.003'));
      const r = await route(f, platform, 'configuration', { choreId: chore.id }, '誰か1人');
      const before = (await pendingOutbox(f)).length;
      await activateChore(r.screen); assert.match(r.screen.text(), /担当を選んで/u);
      assert.equal((await pendingOutbox(f)).length, before);
      const preset = r.screen.nodes().find((node) => node.props.accessibilityRole === 'radio' && node.props.accessibilityLabel === 'メンバーごとに行う');
      assert.ok(preset); preset.props.onPress(); await r.screen.flush();
      await r.screen.change('初回の周期', '0'); await activateChore(r.screen);
      assert.match(r.screen.text(), /周期は1/u); assert.equal((await pendingOutbox(f)).length, before);
      await r.screen.change('初回の周期', '7'); await activateChore(r.screen);
      assert.ok(r.screen.nodes().some(node => node.type === 'TextInput' && node.props.accessibilityLabel === '共有家事の周期'));
      const configured = (await f.preview.readModel()).configurations.find((item) => item.choreId === chore.id).configuration;
      assert.equal(configured.active, true); assert.equal(configured.intervalDays, 7); assert.equal(configured.policy.completion, 'perMember');
      assert.deepEqual(configured.targetMemberIds, [f.preview.userId]);
      assert.equal((await pendingOutbox(f)).length, before + 2);
      r.leave?.();
    } finally { f.dispose(); }
  });
  test(`${platform} an initial shared chore can start on a future anchor without invalidating its effective date or creating past work`, async () => {
    const f = await fixture();
    try {
      const model = await f.preview.readModel();
      const chore = model.plan.chores.find((item) => item.id.endsWith('.liflow-catalog-6.003'));
      const future = addDays(model.plan.range.asOfDate, 7);
      const r = await route(f, platform, 'configuration', { choreId: chore.id }, '誰か1人');
      const preset = r.screen.nodes().find((node) => node.props.accessibilityRole === 'radio' && node.props.accessibilityLabel === '誰か1人が行う');
      preset.props.onPress(); await r.screen.flush(); await r.screen.change('初回の周期', '7'); await r.screen.press('詳細設定を開く');
      assert.equal(r.navigation.at(-1)[1].params.choreId,chore.id);
      const advanced=await route(f,platform,'chore-options',{choreId:chore.id},'日付');
      await advanced.screen.press('共有家事の開始日を選択');const picked=new Date(`${future}T12:00:00Z`);
      if(platform==='ios'){
        advanced.screen.nodes().find(node=>node.type==='DateTimePicker').props.onValueChange({},picked);
        await advanced.screen.press('共有家事の開始日の選択を完了');
      }
      else advanced.picker().onValueChange({},picked);
      await advanced.screen.flush();advanced.leave();
      r.screen.render();await r.screen.flush();
      await activateChore(r.screen); const next = await f.preview.readModel();
      const configuration = next.configurations.find((item) => item.choreId === chore.id).configuration;
      assert.ok(configuration, r.screen.text()); assert.equal(configuration.anchorDate, future); assert.equal(configuration.effectiveFrom, future);
      assert.ok(next.plan.occurrences.filter((round) => round.choreId === chore.id).every((round) => round.anchorDate >= future));
      assert.equal(next.plan.history.some((record) => record.choreId === chore.id), false); r.leave?.();
    } finally { f.dispose(); }
  });

  test(`${platform} normal shared creation replaces the add screen and opens its newly scheduled chore in the same workspace`, async () => {
    const f = await fixture();
    try {
      const r = await route(f, platform, 'add-chore', {}, '家事を追加');
      await r.screen.change('追加する家事の名前', '通常導線で追加した家事'); await r.screen.change('追加する家事の周期','7');
      r.screen.nodes().find(node=>node.props.accessibilityRole==='radio'&&node.props.accessibilityLabel==='誰か1人が行う').props.onPress();
      await r.screen.flush();
      await r.screen.press('追加');
      for (let n = 0; n < 25 && !r.navigation.length; n++) await r.screen.flush();
      const chore = (await f.preview.readModel()).plan.chores.find((item) => item.name === '通常導線で追加した家事');
      assert.ok(chore);
      assert.equal(chore.enabled, true);
      assert.deepEqual(r.navigation.at(-1), ['replace', { pathname: '/group-v2/details', params: { choreId: chore.id } }]); r.leave?.();
    } finally { f.dispose(); }
  });
  test(`${platform} foreground shared changes refresh only the selected user and group and unsubscribe when leaving`, async () => {
    const f = await fixture();
    try {
      const r = await route(f, platform, 'index'); const model = await f.preview.readModel();
      const chore = model.plan.chores.find((item) => item.id === 'liflow-catalog-6.001' || item.id.endsWith('.liflow-catalog-6.001'));
      assert.equal(f.callbacks.size, 1); assert.equal(f.calendarCallbacks.size, 1);
      const beforeStatus = f.calendarReads;
      for (let i = 0; i < 50; i++) for (const callback of f.callbacks) callback({ userId: f.preview.userId, groupId: f.preview.groupId, statusOnly: true });
      await new Promise(resolve => setTimeout(resolve, 120)); await r.screen.flush();
      assert.equal(f.calendarReads, beforeStatus, 'sync timestamps and unchanged status cannot repeatedly invalidate calendar calculations');
      await f.preview.controller.actions.patchChore(chore.id, { name: '別端末から届いた床掃除' });
      for (const callback of f.callbacks) callback({ userId: 'another-user', groupId: f.preview.groupId });
      await new Promise((resolve) => setTimeout(resolve, 120)); await r.screen.flush(); assert.equal(r.screen.text().includes('別端末から届いた床掃除'), false);
      for (const callback of f.callbacks) callback({ userId: f.preview.userId, groupId: f.preview.groupId });
      await new Promise((resolve) => setTimeout(resolve, 120)); await r.screen.flush(); assert.ok(r.screen.text().includes('別端末から届いた床掃除'));
      const before = f.calendarReads; for (const callback of f.calendarCallbacks) callback();
      for (let n = 0; n < 50 && f.calendarReads === before; n++) {
        await new Promise(resolve => setTimeout(resolve, 20));
        await r.screen.flush();
      }
      assert.ok(f.calendarReads > before);
      const beforeLocal = f.calendarReads; assert.equal(f.localCalendarCallbacks.size, 1);
      for (const callback of f.localCalendarCallbacks) { callback('categories'); callback('syncStatus'); }
      await new Promise(resolve => setTimeout(resolve, 120));
      await r.screen.flush();
      assert.equal(f.calendarReads, beforeLocal, 'colors and sync status do not change housework allocation');
      for (const callback of f.localCalendarCallbacks) callback('events');
      for (let n = 0; n < 50 && f.calendarReads === beforeLocal; n++) {
        await new Promise(resolve => setTimeout(resolve, 20));
        await r.screen.flush();
      }
      assert.ok(f.calendarReads > beforeLocal);
      r.leave?.(); assert.equal(f.callbacks.size, 0); assert.equal(f.calendarCallbacks.size, 0); assert.equal(f.localCalendarCallbacks.size, 0);
    } finally { f.dispose(); }
  });
  test(`${platform} normal workspace date forms invoke the own local Calendar reader and keep private conflicts outside shared writes`, async () => {
    const f = await fixture();
    try {
      const model = await f.preview.readModel();
      const round = model.plan.occurrences.find(row => row.activeInPeriod && row.assigneeIds.includes(f.preview.userId));
      assert.ok(round);
      const params = { occurrenceId: round.id, subjectId: round.subjects[0].id, anchorDate: round.anchorDate };
      const r = await route(f, platform, 'date', params, '日時の指定');
      const fixed = r.screen.nodes().find(node => node.props.accessibilityRole === 'radio' && node.props.accessibilityLabel === '固定日時に実施');
      assert.ok(fixed); fixed.props.onPress(); await r.screen.flush();
      await r.screen.change('開始時刻', '19:00'); await r.screen.change('終了時刻', '19:30');
      const readsBeforeResume = f.calendarReads;
      for (const callback of f.appStateListeners) { callback('background'); callback('active'); }
      for (let n = 0; n < 50 && f.calendarReads === readsBeforeResume; n++) {
        await new Promise(resolve => setTimeout(resolve, 20));
        await r.screen.flush();
      }
      assert.equal(r.screen.nodes().find(node => node.props.accessibilityLabel === '開始時刻').props.value, '19:00');
      assert.equal(r.screen.nodes().find(node => node.props.accessibilityLabel === '終了時刻').props.value, '19:30');
      const before = await pendingOutbox(f); await r.screen.press('日時変更を保存');
      assert.equal(f.calendarChecks.length, 1); assert.match(r.screen.text(), /カレンダーに予定が入っています/u);
      assert.deepEqual(await pendingOutbox(f), before); r.leave?.();
    } finally { f.dispose(); }
  });
  test(`${platform} shared home resume after midnight refreshes the same focused page without changing formal dates or outbox`, async () => {
    const f = await fixture('2026-10-31T14:59:00Z');
    try {
      const r = await route(f, platform, 'index');
      const before = await f.preview.readModel(); const outbox = await pendingOutbox(f);
      const initialAnchor = before.plan.occurrences[0]?.anchorDate;
      assert.ok(initialAnchor, 'seed a formal occurrence before advancing past midnight');
      const hasDate = label => r.screen.nodes().some(node => node.props.accessibilityLabel === label);
      assert.ok(hasDate('2026年10月31日土曜日')); f.setNow('2026-10-31T15:01:00Z');
      assert.ok(f.appStateListeners.size > 0);
      const reads = f.calendarReads;
      for (let n = 0; n < 50; n++) for (const callback of f.appStateListeners) callback('active');
      for (let n = 0; n < 50 && !hasDate('2026年11月1日日曜日'); n++) { await new Promise(resolve => setTimeout(resolve, 20)); await r.screen.flush(); }
      assert.ok(hasDate('2026年11月1日日曜日'), r.screen.text());
      assert.equal(f.calendarReads, reads + 1, 'duplicate foreground signals share one refresh');
      assert.equal(r.navigation.length, 0); assert.deepEqual(await pendingOutbox(f), outbox);
      assert.equal((await f.preview.readModel()).plan.occurrences[0]?.anchorDate, initialAnchor); r.leave?.();
    } finally { f.dispose(); }
  });
}

test('workspace navigation keeps the same main tabs for personal and v2 while protecting group detail routes', () => {
  const workspaces = [null, { protocol: 1 }, { protocol: 2 }];
  const recipeScreens = ['recipes/index', 'recipes/[id]', 'recipes/preferences'];
  for (const { active, mealDemoEnabled } of workspaces.flatMap(active =>
    [false, true].map(mealDemoEnabled => ({ active, mealDemoEnabled })))) {
    const guards = []; const Stack = ({ children }) => children; Stack.Screen = 'StackScreen';
    Stack.Protected = ({ guard, redirectTo, children }) => { guards.push({ guard, redirectTo }); return guard ? children : null; };
    const screen = screenHarness('src/components/workspace-navigator.tsx', { exportName: 'WorkspaceNavigator', mocks: {
      'expo-router': { Stack }, '../hooks/use-workspace': { useWorkspace: () => ({ active }) },
      '../features/recipes/enabled': { mealDemoEnabled } } });
    const names = screen.nodes().filter((node) => node.type === 'StackScreen').map((node) => node.props.name);
    assert.ok(names.includes('sharing')); assert.ok(names.includes('help'));
    assert.ok(names.includes('settings/add-chore'), 'personal creation remains available inside shared workspaces');
    assert.ok(names.includes('settings/chore-options'), 'private advanced settings remain available inside shared workspaces');
    assert.equal(names.includes('group-v2'), active?.protocol === 2); assert.equal(names.includes('(tabs)'), true);
    assert.deepEqual(names.filter(name => name.startsWith('recipes/')), mealDemoEnabled ? recipeScreens : []);
    assert.deepEqual(guards, [
      { guard: active?.protocol !== 2, redirectTo: '/' },
      { guard: active?.protocol === 2, redirectTo: '/sharing' },
      { guard: mealDemoEnabled, redirectTo: '/' },
    ]);
  }
});

test('a cold shared route opens its selected reader only after membership resolves', () => {
  const context = { ready: false, userId: 'owner', active: null, group: null };
  let peeks = 0; let screens = 0;
  const screen = screenHarness('src/features/sharing/v2-ui/workspace-route.tsx', { exportName: 'V2WorkspaceRoute',
    props: { view: 'history' }, params: { groupId: 'group' }, mocks: {
      '../../../hooks/use-workspace': { useWorkspace: () => context },
      '../../../hooks/use-planner-data': { usePlannerData: () => ({}) },
      './workspace-data': { useWorkspaceDisplay: () => ({ peek: () => { peeks++; } }) },
      './group-screen': { workspaceViewHasBack: () => true, readOptionsForView: () => ({}),
        V2GroupScreen: () => { screens++; return { type: 'Text', props: { children: '実施履歴' } }; } },
    } });
  try {
    assert.match(screen.text(), /確認中/u);
    assert.doesNotMatch(screen.text(), /共有グループへ|確認してください/u);
    context.ready = true; context.restoration = 'waiting'; screen.render();
    assert.match(screen.text(), /確認中/u);
    context.active = { protocol: 2, userId: 'other', groupId: 'group' }; screen.render();
    assert.match(screen.text(), /確認してください/u); assert.equal(peeks, 0); assert.equal(screens, 0);
    context.active = { protocol: 2, userId: 'owner', groupId: 'group' }; screen.render();
    assert.match(screen.text(), /実施履歴/u); assert.equal(peeks, 1); assert.equal(screens, 1);
  } finally { screen.unmount(); }
});

test('rejoined or departed membership cannot display a saved catalog under a new workspace generation', async () => {
  const f = await fixture();
  try {
    const saved = await f.preview.readModel();
    f.context.group = { ...f.context.group, userId: f.context.userId, localGeneration: 'new' };
    f.context.startupDisplay = { model: saved, record: { ...f.context.group, localGeneration: 'old' } };
    for (const record of [{ status: 'active', localGeneration: 'old' }, { status: 'removed', localGeneration: 'new' }]) {
      f.context.active.record = async () => record;
      const ui = await route(f, 'ios', 'chores', {}, '共有データを読み込めませんでした。');
      try {
        assert.equal(f.sessionInputs.length, 0);
        assert.doesNotMatch(ui.screen.text(), /家事一覧/u);
      } finally { ui.leave(); }
    }
  } finally { f.dispose(); }
});
