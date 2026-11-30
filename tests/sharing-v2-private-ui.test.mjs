import { beforeEach } from 'node:test';
import { pinPrivateFixtureTime } from './helpers/sharing-v2-private-fixture.mjs';
beforeEach(pinPrivateFixtureTime);
import { openCalendarDay } from './helpers/calendar-ui.mjs';
import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { privateFixture, privateToday } from './helpers/sharing-v2-private-fixture.mjs';
import { fixture, seeds, groupId } from './helpers/sharing-v2-repository-fixture.mjs';
import { createV2GroupController } from '../src/features/sharing/v2/controller.ts';
import { createV2ScreenSession } from '../src/features/sharing/v2-ui/screen-session.ts';
import { createV2PrivateTaskSource } from '../src/features/sharing/v2-ui/private-overlay.ts';
import { createWorkspaceDisplayStore } from '../src/features/sharing/v2-ui/workspace-display-store.ts';
import { listSharingOutbox } from '../src/platform/storage/sharing-ledger.ts';
import { plannerReadRetryDelays } from '../src/platform/storage/planner-read-retry.ts';
const repository = await import('../src/platform/storage/repository.ts');
const { bindAdaptiveOwnerReader, AdaptiveOwnerInputsChangedError } = await import('../src/platform/storage/adaptive-owner-inputs.ts');

async function setup({ common = false, liveClock = false } = {}) {
  const personal = await privateFixture({ commonHistory: common });
  const shared = await fixture(common || liveClock ? { clock: () => new Date() } : undefined);
  const d = await shared.device();
  let id = 0;
  const initial = seeds(); initial[1].payload.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  initial[1].payload.anchorDate = privateToday; initial[3].payload.configuration.anchorDate = privateToday;
  if (common) initial[2].payload.name = personal.chore.name;
  await d.repository.commit(initial);
  const controller = createV2GroupController(d.repository, { now: () => new Date(), makeId: () => `private-ui-${++id}`, sync: async () => {} });
  const session = createV2ScreenSession({ controller, groupId, userId: 'owner', now: () => new Date(), privateTasks: personal.source,
    readPreferences: () => ({ ownerUserId: 'owner', settings: { frequencyMode: 'balanced', restDays: [], loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 3 } } }) });
  return { personal, d, controller, session, close: () => { personal.connection.close(); d.connection.close(); } };
}
async function ready(screen, text) {
  for (let n = 0; n < 25 && !screen.text().includes(text); n++) await screen.flush();
  assert.ok(screen.text().includes(text), screen.text());
}
function checkbox(screen, name, completed = false) {
  const node = screen.nodes().find((node) => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === `${name}を${completed ? '未完了に戻す' : '完了'}`);
  assert.ok(node, `personal checkbox: ${name}, completed ${completed}`); return node;
}

test('shared home keeps the committed personal list during a temporary read failure and refreshes it automatically', async t => {
  const f = await setup({ liveClock: true });
  const previous = await f.session.readModel();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let focus;
  let reads = 0;
  const session = { ...f.session, async readModel() {
    reads++;
    if (reads === 1) return { ...previous, privateOverlay: { status: 'unavailable', retryable: true } };
    return await f.session.readModel();
  } };
  const screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen',
    props: { purpose: 'workspace', view: 'home', lifecycleManaged: true, initialDisplay: { session, model: previous },
      loadSession: async () => session, onBack() {}, onConfiguration() {}, onHistory() {} },
    focusEffect: fn => { focus = fn; } });
  let leave;
  try {
    leave = focus();
    await screen.flush();
    assert.equal(reads, 1);
    assert.ok(checkbox(screen, f.personal.chore.name));
    assert.doesNotMatch(screen.text(), /最新の個人家事を表示できません/u);

    t.mock.timers.tick(plannerReadRetryDelays[0]);
    await screen.flush();
    assert.equal(reads, 2);
    assert.ok(checkbox(screen, f.personal.chore.name));
  } finally { leave?.(); screen.unmount(); f.close(); }
});

test('cold shared home distinguishes unavailable personal chores from a confirmed empty day', async t => {
  const f = await setup({ liveClock: true });
  const latest = await f.session.readModel();
  const model = { ...latest, plan: { ...latest.plan, occurrences: [] }, waste: undefined };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let focus;
  let reads = 0;
  const session = { ...f.session, async readModel() {
    reads++;
    return reads === 1 ? { ...model, privateOverlay: { status: 'unavailable', message: '一時的な読取失敗' } } : model;
  } };
  const screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen',
    props: { purpose: 'workspace', view: 'home', lifecycleManaged: true, loadSession: async () => session,
      onBack() {}, onConfiguration() {}, onHistory() {} }, focusEffect: fn => { focus = fn; } });
  let leave;
  try {
    leave = focus();
    await screen.flush();
    assert.equal(reads, 1);
    assert.match(screen.text(), /今日の共有家事はありません/u);
    assert.doesNotMatch(screen.text(), /今日の家事はありません|一時的な読取失敗/u);

    t.mock.timers.tick(plannerReadRetryDelays[0]);
    await screen.flush();
    assert.equal(reads, 2);
    assert.ok(checkbox(screen, f.personal.chore.name));
  } finally { leave?.(); screen.unmount(); f.close(); }
});

for (const platform of ['ios', 'android']) {
  test(`${platform} a shared home that can no longer open still returns to its entry screen`, async () => {
    let focus; let returned = 0;
    const screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen', platform,
      props: { purpose: 'workspace', view: 'home', loadSession: async () => { throw new Error('Group access ended'); },
        onBack: () => { returned++; }, onConfiguration() {}, onHistory() {} }, focusEffect: callback => { focus = callback; } });
    const leave = focus();
    try {
      await ready(screen, '家事を読み込めませんでした。');
      await screen.press('前の画面に戻る');
      assert.equal(returned, 1);
    } finally { leave(); screen.unmount(); }
  });
  test(`${platform} an owner-settings race on shared history retries without a tap`, async t => {
    const f = await setup();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let focus; let reads = 0;
    const screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen', platform,
      props: { purpose: 'workspace', view: 'history', loadSession: async () => {
        if (++reads === 1) throw new AdaptiveOwnerInputsChangedError();
        return f.session;
      }, onBack() {}, onConfiguration() {}, onHistory() {} }, focusEffect: callback => { focus = callback; } });
    const leave = focus();
    try {
      await screen.flush();
      assert.equal(reads, 1);
      assert.doesNotMatch(screen.text(), /最新の設定で再計算します/u);
      t.mock.timers.tick(plannerReadRetryDelays[0]);
      await ready(screen, '実施履歴');
      assert.equal(reads, 2);
    } finally { leave(); screen.unmount(); f.close(); }
  });
  const recoveryName = platform === 'ios'
    ? 'ios a shared completion keeps private home rows when the owner inputs change during the following read'
    : 'android a shared completion keeps private home rows when the owner inputs change during the following read';
  test(recoveryName, async () => {
    const f = await setup({ liveClock: true }); let focus; let leave; let unbind; let reads = 0; let screen;
    try {
      const model = await f.session.readModel(); const name = model.plan.chores[0].name;
      screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen', platform,
        props: { purpose: 'workspace', view: 'home', loadSession: async () => f.session, onBack() {}, onConfiguration() {}, onHistory() {} },
        focusEffect: fn => { focus = fn; } });
      leave = focus(); await ready(screen, f.personal.chore.name);
      unbind = bindAdaptiveOwnerReader(f.personal.database, async () => {
        if (++reads === 1) throw new AdaptiveOwnerInputsChangedError();
        return { ownerUserId: 'owner', preferences: null, common: null, assertCurrent() {} };
      });
      await checkbox(screen, name).props.onPress(); await screen.flush();
      assert.ok(screen.text().includes(f.personal.chore.name), 'a retryable read race must not publish a shared-only home');
      assert.doesNotMatch(screen.text(), /個人の家事を一部表示できません/u);
      assert.equal(checkbox(screen, name, true).props.accessibilityState.checked, true);
      assert.equal(reads, 2, 'the second read captures fresh owner inputs instead of reusing the rejected scope');
    } finally { leave?.(); screen?.unmount(); unbind?.(); f.close(); }
  });
  test(`${platform} v2 common chores share one row and mirror completion undo and load counts while preserving original private settings`, async () => {
    const f = await setup({ common: true }); let focus;
    try {
      const definition = f.personal.connection.prepare('SELECT definition_json FROM chore_definitions WHERE id=?').get(f.personal.chore.id);
      const screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen', platform,
        props: { purpose: 'workspace', view: 'home', loadSession: async () => f.session, onBack: () => {}, onConfiguration: () => {}, onHistory: () => {} },
        focusEffect: fn => { focus = fn; } });
      const leave = focus(); await ready(screen, f.personal.chore.name);
      assert.equal(screen.nodes().filter(node => node.props.accessibilityRole === 'checkbox').length, 1);
      const before = await listSharingOutbox(f.d.database, groupId);
      await checkbox(screen, f.personal.chore.name).props.onPress(); await screen.flush();
      const mirrored = f.personal.connection.prepare('SELECT outcome FROM chore_completions').get();
      assert.ok(mirrored, screen.text()); assert.equal(mirrored.outcome, 'completed');
      let model = await f.session.readModel(); assert.equal(model.privateOverlay.home.length, 0); assert.deepEqual(model.privateOverlay.dailyLoad, {});
      assert.equal((await listSharingOutbox(f.d.database, groupId)).length, before.length + 1);
      await screen.press('直前の完了を元に戻す'); await screen.flush();
      assert.equal(f.personal.connection.prepare('SELECT outcome FROM chore_completions').get().outcome, 'incomplete');
      assert.deepEqual(f.personal.connection.prepare('SELECT definition_json FROM chore_definitions WHERE id=?').get(f.personal.chore.id), definition);
      assert.equal(JSON.stringify(await listSharingOutbox(f.d.database, groupId)).includes('非公開の手順'), false);
      leave();
    } finally { f.close(); }
  });
  test(`${platform} shared home overlays private chores and routes completion and undo to their original personal source`, async () => {
    const f = await setup(); let focus; let sharedOpened = 0;
    try {
      const before = await listSharingOutbox(f.d.database, groupId);
      const props = { purpose: 'workspace', view: 'home', loadSession: async () => f.session, onRound: () => { sharedOpened++; },
        onBack: () => {}, onConfiguration: () => {}, onHistory: () => {} };
      const screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen', platform, props, focusEffect: (fn) => { focus = fn; } });
      const leave = focus(); await ready(screen, f.personal.chore.name);
      assert.ok(screen.text().includes(`約${f.personal.chore.estimatedMinutes}分`));
      assert.match(screen.button(`${f.personal.chore.name}の説明を開く`).props.accessibilityHint, /個人の家事/u);
      await screen.press(`${f.personal.chore.name}の説明を開く`);
      assert.match(screen.text(), /非公開の手順/u); assert.equal(sharedOpened, 0);
      await checkbox(screen, f.personal.chore.name).props.onPress(); await screen.flush();
      assert.equal(checkbox(screen, f.personal.chore.name, true).props.accessibilityState.checked, true);
      assert.equal(f.personal.connection.prepare('SELECT outcome FROM chore_completions').get().outcome, 'completed');
      await checkbox(screen, f.personal.chore.name, true).props.onPress(); await screen.flush();
      assert.equal(checkbox(screen, f.personal.chore.name).props.accessibilityState.checked, false);
      assert.equal(f.personal.connection.prepare('SELECT outcome FROM chore_completions').get().outcome, 'incomplete');
      await checkbox(screen, f.personal.chore.name).props.onPress(); await screen.flush();
      await screen.press('直前の完了を元に戻す'); await screen.flush();
      assert.equal(f.personal.connection.prepare('SELECT outcome FROM chore_completions').get().outcome, 'incomplete');
      assert.deepEqual(await listSharingOutbox(f.d.database, groupId), before); leave();
    } finally { f.close(); }
  });

  test(`${platform} composite calendar counts personal recommendations and shared tasks without sending private rows to shared actions`, async () => {
    const f = await setup();
    try {
      const readOptions = { calendarMonth: privateToday }; const model = await f.session.readModel(readOptions);
      const { privateOverlay, personal, ...sharedModel } = model; const before = await listSharingOutbox(f.d.database, groupId);
      let sharedActions = 0;
      const props = { model: sharedModel, personal, privateOverlay, privateSource: f.personal.source, month: privateToday, selectedDate: privateToday, busy: false,
        actions: new Proxy({}, { get: () => () => {
          sharedActions++;
          throw new Error('private card used a shared action');
        } }), onMonth: () => {}, onSelectDate: () => {}, onRound: () => {},
        run: async (work) => {
          await work();
          const { privateOverlay, personal, ...next } = await f.session.readModel(readOptions);
          Object.assign(props, { model: next, personal, privateOverlay });
        } };
      const screen = screenHarness('src/features/sharing/v2-ui/calendar.tsx', { exportName: 'V2Calendar', props, platform });
      await openCalendarDay(screen, privateToday);
      assert.ok(screen.nodes().some((node) => /、個人家事1件(?:、|$)/u.test(node.props.accessibilityLabel ?? '')));
      assert.equal(screen.nodes().filter(node => node.props.accessibilityRole === 'checkbox').length, 0);
      const row = privateOverlay.byDate.get(privateToday).find(row => row.chore.id === f.personal.chore.id);
      await f.personal.source.setCompleted(row.key, row.revision, true);
      const refreshed = await f.session.readModel(readOptions);
      Object.assign(props, { model: refreshed, personal: refreshed.personal, privateOverlay: refreshed.privateOverlay }); screen.render();
      assert.ok(screen.nodes().some((node) => /、個人家事0件(?:、|$)/u.test(node.props.accessibilityLabel ?? '')));
      assert.ok(screen.nodes().some(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.startsWith(f.personal.chore.name)
        && node.props.accessibilityValue?.text?.includes('完了済み')));
      assert.equal(sharedActions, 0); assert.deepEqual(await listSharingOutbox(f.d.database, groupId), before);
      props.privateOverlay = { status: 'unavailable', message: '個人家事を取得できませんでした。' }; screen.render();
      assert.equal(screen.text().includes(f.personal.chore.name), false); assert.match(screen.text(), /個人の家事を一部表示できません/u);
      assert.ok(screen.nodes().some((node) => /、個人家事は未取得(?:、|$)/u.test(node.props.accessibilityLabel ?? '')));
    } finally { f.close(); }
  });

  test(`${platform} an old private checkbox cannot save or synchronize after changing the selected account or group`, async () => {
    for (const change of ['account', 'group']) {
      const f = await setup(); let focus; const googleDatabases = [];
      try {
        const active = { protocol: 2, groupId, userId: 'owner', identity: { deviceId: 'native' }, record: async () => ({ status: 'active' }),
          session: { controller: f.controller }, sync: async () => {} };
        const context = { ready: true, active, userId: 'owner', group: null };
        const privateData = { database: f.personal.database, snapshot: (await repository.readPersonalPlannerOverlaySnapshot(f.personal.database)).snapshot,
          refresh: async () => { privateData.snapshot = (await repository.readPersonalPlannerOverlaySnapshot(f.personal.database)).snapshot; } };
        const screen = screenHarness('tests/helpers/workspace-route-host.tsx', { exportName: 'WorkspaceRouteHost', props: { view: 'home' }, platform, focusEffect: (fn) => { focus = fn; }, layoutEffect: (commit) => { commit(); }, mocks: {
          '../../../hooks/use-workspace': { useWorkspace: () => context }, '../../../hooks/use-planner-data': { usePlannerData: () => privateData },
          '../../../platform/sharing/private-calendar-runtime': { openPrivateCalendarRuntime: () => ({
            readPlannerPreferences: async () => null, readForPlan: async () => null, subscribe: () => () => {},
          }) },
          '@/platform/sharing/workspaces': { subscribeSharingChanges: () => () => {}, sharingFailureMessage: () => '同期を確認してください。' },
          '@/features/google-sync/coordinator': { syncGoogleTasksAfterLocalCompletion: (database) => googleDatabases.push(database) } } });
        const leave = focus(); await ready(screen, f.personal.chore.name); const old = checkbox(screen, f.personal.chore.name);
        const before = await listSharingOutbox(f.d.database, groupId);
        if (change === 'account') context.userId = 'other'; else context.active = { ...active, groupId: 'other' };
        screen.render(); await old.props.onPress(); await screen.flush();
        assert.equal(f.personal.connection.prepare('SELECT COUNT(*) AS n FROM chore_completions').get().n, 0);
        assert.equal(googleDatabases.length, 0); assert.deepEqual(await listSharingOutbox(f.d.database, groupId), before); leave();
      } finally { f.close(); }
    }
  });
}

for (const [platform, name] of [
  ['ios', 'ios shared home reads actual personal settings while the full personal snapshot is still loading'],
  ['android', 'android shared home reads actual personal settings while the full personal snapshot is still loading'],
]) test(name, async () => {
  const f = await setup(); let focus; let screen; let leave; let completedDisplay = 0; let privateRefreshes = 0;
  try {
    const active = { protocol: 2, groupId, userId: 'owner', record: async () => ({ status: 'active' }), session: { controller: f.controller }, sync: async () => {} };
    const context = { ready: true, active, userId: 'owner', group: null, completeInitialDisplay: () => { completedDisplay++; } };
    screen = screenHarness('tests/helpers/workspace-route-host.tsx', { exportName: 'WorkspaceRouteHost', props: { view: 'home' }, platform,
      focusEffect: fn => { focus = fn; }, layoutEffect: commit => { commit(); }, mocks: {
        '../../../hooks/use-workspace': { useWorkspace: () => context },
        '../../../hooks/use-planner-data': { usePlannerData: () => ({ database: f.personal.database, snapshot: undefined, refresh: async () => { privateRefreshes++; } }) },
        '../../../platform/sharing/private-calendar-runtime': { openPrivateCalendarRuntime: () => ({
          readPlannerPreferences: async () => null, readForPlan: async () => null, subscribe: () => () => {},
        }) },
        '@/platform/sharing/workspaces': { subscribeSharingChanges: () => () => {}, sharingFailureMessage: () => '同期を確認してください。' },
      } });
    leave = focus(); await ready(screen, f.personal.chore.name);
    assert.equal(checkbox(screen, f.personal.chore.name).props.accessibilityState.checked, false);
    assert.doesNotMatch(screen.text(), /本人の予定設定を読み込んでいます/u);
    assert.ok(completedDisplay > 0); assert.equal(privateRefreshes, 0, 'reading preferences must not start another whole plan');
  } finally { leave?.(); screen?.unmount(); f.close(); }
});

for (const [platform, name] of [
  ['ios', 'ios an idle saved shared home does not decode every private calendar command and pending completion aliases remain immediate'],
  ['android', 'android an idle saved shared home does not decode every private calendar command and pending completion aliases remain immediate'],
]) test(name, async () => {
  const f = await setup(); let screen;
  try {
    const model = await f.session.readModel(); const row = model.privateOverlay.home[0]; assert.ok(row);
    const commands = await import('../src/features/planner/completion-command.ts');
    let decodes = 0; let scans = 0;
    const byDate = model.privateOverlay.byDate; const values = byDate.values.bind(byDate);
    byDate.values = () => { scans++; return values(); };
    let pending = { values: new Map(), pending: new Set(), failed: new Set(), restored: true, error: null };
    const runtime = { queue: { subscribe: () => () => {}, getSnapshot: () => pending, retryRead() {} }, watchDisplay: () => () => {} };
    screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen', platform,
      props: { purpose: 'workspace', view: 'home', lifecycleManaged: true, initialDisplay: { session: f.session, model },
        loadSession: async () => f.session, personalCompletion: runtime, onBack() {}, onConfiguration() {}, onHistory() {} },
      mocks: { '../../planner/completion-command': { ...commands, personalCompletionKey(value) {
        decodes++;
        return commands.personalCompletionKey(value);
      } } } });
    assert.equal(decodes, 0); assert.equal(scans, 0); assert.equal(checkbox(screen, f.personal.chore.name).props.accessibilityState.checked, false);
    const key = commands.personalCompletionKey(row.revision);
    pending = { ...pending, values: new Map([[key, true]]) }; screen.render();
    assert.ok(decodes > 0); assert.equal(scans, 1); assert.equal(checkbox(screen, f.personal.chore.name, true).props.accessibilityState.checked, true);
    const used = decodes;
    pending = { ...pending, values: new Map([[key, false]]) }; screen.render();
    assert.equal(decodes, used); assert.equal(scans, 1); assert.equal(checkbox(screen, f.personal.chore.name).props.accessibilityState.checked, false);
  } finally { screen?.unmount(); f.close(); }
});

test('shared display recovers a typed mirror race without replaying committed shared or private work', async () => {
  const f = await setup({ common: true, liveClock: true });
  try {
    const initial = await f.session.readModel();
    const round = initial.plan.occurrences.find(row => row.choreId === 'floor' && row.anchorDate === privateToday);
    assert.ok(round);
    await f.controller.actions.complete({ choreId: round.choreId, anchorDate: round.anchorDate, ruleVersion: round.ruleVersion, subjectUserId: null });
    const sharedBefore = await listSharingOutbox(f.d.database, groupId);
    const definitions = f.personal.connection.prepare('SELECT id,definition_json FROM chore_definitions ORDER BY id').all();
    let mirrorCalls = 0, changed = 0, afterChanges = 0, overlayCalls = 0;
    const source = createV2PrivateTaskSource({ ownerUserId: 'owner', assertAccess() {},
      mirrorShared: async (value, guard) => {
        mirrorCalls++;
        const count = await repository.mirrorSharedChoreCompletions(f.personal.database, value, guard);
        changed += count;
        return count;
      },
      afterChange() { afterChanges++; throw new AdaptiveOwnerInputsChangedError(); },
      readSnapshot: async instant => {
        overlayCalls++;
        const read = repository.readPersonalPlannerOverlaySnapshotOnce ?? repository.readPersonalPlannerOverlaySnapshot;
        return { ownerUserId: 'owner', ...await read(f.personal.database, instant) };
      }, save: async () => { throw new Error('a display read replayed a private command'); } });
    const session = createV2ScreenSession({ controller: f.controller, groupId, userId: 'owner', now: () => new Date(), privateTasks: source,
      readPreferences: () => ({ ownerUserId: 'owner', settings: { frequencyMode: 'balanced', restDays: [], loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 3 } } }) });
    const store = createWorkspaceDisplayStore(async () => session);
    try {
      const value = await store.read();
      assert.equal(value.model.privateOverlay.status, 'ready');
      assert.equal(mirrorCalls, 2); assert.equal(changed, 1); assert.equal(afterChanges, 1); assert.equal(overlayCalls, 1);
      const mirrored = f.personal.connection.prepare("SELECT outcome FROM chore_completions WHERE schedule_entry_id LIKE 'shared-home:%'").all();
      assert.deepEqual(mirrored.map(row => row.outcome), ['completed']);
      assert.deepEqual(f.personal.connection.prepare('SELECT id,definition_json FROM chore_definitions ORDER BY id').all(), definitions);
      assert.deepEqual(await listSharingOutbox(f.d.database, groupId), sharedBefore, 'presentation retry cannot append another shared operation');
      assert.equal(value.model.plan.history.filter(record => record.active && record.outcome === 'completed').length, 1);
    } finally { store.dispose(); }
  } finally { f.close(); }
});

for (const platform of ['ios', 'android']) test(`${platform} shared workspace composition spends three single owner reads instead of nesting retries`, async () => {
  const f = await setup(); let screen, leave, focus, unbind; let ownerReads = 0, overlayCalls = 0;
  try {
    unbind = bindAdaptiveOwnerReader(f.personal.database, async () => { ownerReads++; throw new AdaptiveOwnerInputsChangedError(); });
    const active = { protocol: 2, groupId, userId: 'owner', record: async () => ({ status: 'active' }), session: { controller: f.controller }, sync: async () => {} };
    const context = { ready: true, active, userId: 'owner', group: null, completeInitialDisplay() {} };
    const read = repository.readPersonalPlannerOverlaySnapshotOnce ?? repository.readPersonalPlannerOverlaySnapshot;
    screen = screenHarness('tests/helpers/workspace-route-host.tsx', { exportName: 'WorkspaceRouteHost', props: { view: 'home' }, platform,
      focusEffect: callback => { focus = callback; }, layoutEffect: commit => { commit(); }, mocks: {
        '../../../hooks/use-workspace': { useWorkspace: () => context },
        '../../../hooks/use-planner-data': { usePlannerData: () => ({ database: f.personal.database, snapshot: undefined, refresh: async () => {} }) },
        '../../../platform/storage/repository': { ...repository,
          readPersonalPlannerOverlaySnapshot: async (...args) => { overlayCalls++; return repository.readPersonalPlannerOverlaySnapshot(...args); },
          readPersonalPlannerOverlaySnapshotOnce: async (...args) => { overlayCalls++; return read(...args); } },
        '../../../platform/sharing/private-calendar-runtime': { openPrivateCalendarRuntime: () => ({
          readPlannerPreferences: async () => null, readForPlan: async () => null, subscribe: () => () => {},
        }) },
        '@/platform/sharing/workspaces': { subscribeSharingChanges: () => () => {}, sharingFailureMessage: () => '同期を確認してください。' },
      } });
    leave = focus(); await ready(screen, '家事を読み込めませんでした。');
    assert.equal(overlayCalls, 3, 'the composite budget owns the three fresh passes');
    assert.equal(ownerReads, 3, 'a private repository must not multiply those passes into nine');
    assert.equal(f.personal.connection.prepare("SELECT COUNT(*) AS n FROM chore_completions WHERE schedule_entry_id LIKE 'shared-home:%'").get().n, 0);
  } finally { leave?.(); screen?.unmount(); unbind?.(); f.close(); }
});
