import test, { beforeEach } from 'node:test';
import { pinPrivateFixtureTime, privateFixture, privateToday } from './helpers/sharing-v2-private-fixture.mjs';
import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createCompletionIntents } from '../src/features/planner/completion-intents.ts';
import { sharedChoreRecordTargets } from '../src/features/planner/shared-chore-record-targets.ts';
import { captureCompletionTarget, completionIntentDigest, prepareCompletionRequest } from '../src/features/planner/completion-command.ts';
import { screenHarness } from './helpers/screen-harness.mjs';
import { CALENDAR_HELP_SEEN_KEY } from '../src/features/calendar/help-store.ts';
import { openCalendarDay } from './helpers/calendar-ui.mjs';
import { addDays, localDateFromDate } from '../src/domain/scheduling/local-date.ts';
import { fixture as sharedFixture, seeds, now, draft, groupId, receiptsFor } from './helpers/sharing-v2-repository-fixture.mjs';
import { createV2GroupController } from '../src/features/sharing/v2/controller.ts';
import { createV2ScreenSession } from '../src/features/sharing/v2-ui/screen-session.ts';
import { applyReceivedSharedFacts, loadSharedFacts, readSharingCheckpoint } from '../src/platform/storage/sharing-ledger.ts';
import { createWorkspaceDisplayStore } from '../src/features/sharing/v2-ui/workspace-display-store.ts';
beforeEach(pinPrivateFixtureTime);
const repository = await import('../src/platform/storage/repository.ts');

function runtimeFixture({ apply, refresh, at, initialSaved = [] }) {
  let release; let first = true; let saved = structuredClone(initialSaved); const readers = new Set();
  const blocked = new Promise(resolve => { release = resolve; });
  const queue = createCompletionIntents({ capture: captureCompletionTarget, prepareRequest: prepareCompletionRequest, makeId: () => `completion-intent.${randomUUID()}`,
    now: at, isCurrent: () => true, apply,
    store: { load: async () => saved, save: async rows => { if (first) { first = false; await blocked; } saved = structuredClone(rows); } },
    refresh: async () => { const visible = [...readers].filter(reader => reader.active()); if (!visible.length) return false;
      await refresh?.(); await Promise.all(visible.map(reader => reader.read())); },
  });
  return { queue, release, acquire() { void queue.activate(); return () => {}; },
    watchDisplay(read, active = () => true) {
      const reader = { read, active };
      readers.add(reader);
      queue.retryRead();
      return () => { readers.delete(reader); };
    } };
}
const checkbox = screen => {
  const node = screen.nodes().find(node => node.props.accessibilityRole === 'checkbox');
  assert.ok(node, 'the real screen must expose a chore checkbox'); return node;
};

test('Android paints the check layer only after the queue accepts the gesture and restores an unconfirmed value', () => {
  let accepted = false;
  const paint = [];
  const screen = screenHarness('src/components/task-checkbox-row.tsx', {
    exportName: 'TaskCheckboxRow', platform: 'android', layoutEffect: callback => callback(),
    props: { home: true, immediateCheckbox: true, chore: { name: '床を掃除する' }, onOpen() {}, onToggle: () => accepted },
  });
  try {
    const layer = screen.nodes().find(node => node.props.ref && node.props.accessibilityElementsHidden);
    assert.ok(layer, 'the existing native layer can be painted without mounting a glyph after the touch');
    layer.props.ref.current = { setNativeProps: ({ style }) => paint.push(style.opacity) };
    checkbox(screen).props.onPress();
    assert.deepEqual(paint, []);
    accepted = true;
    checkbox(screen).props.onPress();
    assert.deepEqual(paint, [1]);
    screen.render(); // A refused write keeps the row on its original unchecked value.
    assert.deepEqual(paint, [1, 0]);
  } finally { screen.unmount(); }
});

for (const platform of ['ios', 'android']) {
  test(`${platform} expired shared Undo stays in the expanded expired section while persistence and refreshed recommendations are pending`, async () => {
    const f = await sharedFixture(); const d = await f.device(); let screen; let runtime;
    try {
      const initial = seeds(); Object.assign(initial[3].payload.configuration, { anchorDate: '2026-10-14', intervalDays: 30 });
      await d.repository.commit([...initial, draft('other-chore', 'chore', 'other', { name: '別の期限切れ家事', enabled: true }),
        draft('other-policy', 'chorePolicy', 'other', { configuration: structuredClone(initial[3].payload.configuration) })]);
      let sequence = 0;
      const controller = createV2GroupController(d.repository, { now, makeId: () => `expired-undo-${++sequence}`, sync: async () => {} });
      await controller.actions.complete({ choreId: 'floor', anchorDate: '2026-10-14', ruleVersion: 1, subjectUserId: null });
      const session = createV2ScreenSession({ controller, groupId: d.options.groupId, userId: 'owner', now,
        readPreferences: async () => ({ ownerUserId: 'owner', settings: { frequencyMode: 'balanced', restDays: [], loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 3 } } }) });
      runtime = runtimeFixture({ at: now, apply: intent => controller.actions.setCompletedIntent({ id: intent.id, digest: completionIntentDigest('expired-ui', intent) },
        intent.target.ref, intent.completed, { createdAt: intent.createdAt, expectedAssigneeIds: intent.target.expectedAssigneeIds, observedCompletionIds: intent.target.observedCompletionIds, precedingCompletionIntentIds: intent.target.precedingCompletionIntentIds, retainedUndo: intent.target.retainedUndo }) });
      await runtime.queue.activate();
      screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen', platform,
        effectDependencies: true, focusDependencies: true, effect: callback => callback(), layoutEffect: callback => callback(),
        props: { purpose: 'workspace', view: 'home', lifecycleManaged: true, initialDisplay: { session, model: await session.readModel() }, loadSession: async () => session,
          sharedCompletion: runtime, onBack() {}, onConfiguration() {}, onHistory() {} } });
      await screen.flush();
      const undo = screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === '床を掃除するを未完了に戻す');
      assert.ok(undo?.props.onPress); undo.props.onPress(); screen.render();
      const placement = () => screen.nodes().find(node => node.type === 'FlatList').props.data
        .filter(row => row.item?.source === 'shared' && row.item.round.choreId === 'floor').map(row => row.kind);
      const assertExpiredRowsVisible = () => {
        assert.match(screen.text(), /期限を過ぎた家事/u);
        assert.doesNotMatch(screen.text(), /今日の家事/u);
        assert.equal(screen.nodes().filter(row => row.props.accessibilityRole === 'checkbox').length, 2);
      };
      assert.deepEqual(placement(), ['expired'], 'optimistic Undo must never detour through Today');
      assertExpiredRowsVisible();
      runtime.release(); await runtime.queue.settled(); await screen.flush();
      assert.deepEqual(placement(), ['expired']);
      assertExpiredRowsVisible();
      assert.equal((await session.readModel()).plan.history.find(row => row.choreId === 'floor').active, false);
    } finally { runtime?.release(); await runtime?.queue.settled(); screen?.unmount(); d.connection.close(); }
  });

  test(`${platform} restoring a committed gesture before the focused shared display cannot hide a later completion`, async () => {
    const f = await sharedFixture(); const d = await f.device(); let screen; let runtime; let store;
    try {
      await d.repository.commit(seeds()); let sequence = 0;
      const controller = createV2GroupController(d.repository, { now, makeId: () => `restored-ack-${++sequence}`, sync: async () => {} });
      const source = createV2ScreenSession({ controller, groupId: d.options.groupId, userId: 'owner', now,
        readPreferences: async () => ({ ownerUserId: 'owner', settings: { frequencyMode: 'balanced', restDays: [], loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 3 } } }) });
      const first = await source.readModel(); const round = first.plan.occurrences[0]; const subject = round.subjects[0];
      const ref = { choreId: round.choreId, anchorDate: round.anchorDate, ruleVersion: round.ruleVersion, subjectUserId: subject.subjectUserId };
      await controller.actions.complete(ref);
      store = createWorkspaceDisplayStore(async () => source, now);
      const session = { ...source, invalidate: store.invalidate, readModel: async options => (await store.read(options)).model };
      runtime = runtimeFixture({ at: now, apply: async () => assert.fail('a committed gesture must never be applied again'),
        initialSaved: [{ id: 'previous-committed-undo', key: `shared:${subject.id}`, completed: false, status: 'committed', createdAt: now().toISOString(),
          target: { kind: 'shared', ref, expectedAssigneeIds: [] } }] });
      runtime.release(); await runtime.queue.activate(); await runtime.queue.settled();
      assert.equal(runtime.queue.getSnapshot().values.size, 1, 'the display is not mounted yet');
      screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen', platform,
        effectDependencies: true, focusDependencies: true, effect: callback => callback(), layoutEffect: callback => callback(),
        props: { purpose: 'workspace', view: 'home', lifecycleManaged: true, initialDisplay: { session, model: await session.readModel() },
          loadSession: async () => session, subscribe: store.subscribe, invalidateCompletionDisplay: store.invalidate,
          sharedCompletion: runtime, onBack() {}, onConfiguration() {}, onHistory() {} } });
      await screen.flush(); await runtime.queue.settled(); await screen.flush();
      assert.equal(runtime.queue.getSnapshot().values.size, 0);
      assert.equal(checkbox(screen).props.accessibilityState.checked, true);
    } finally { runtime?.release(); await runtime?.queue.settled(); screen?.unmount(); store?.dispose(); d.connection.close(); }
  });

  test(`${platform} a prepared shared display notification acknowledges the committed gesture and does not mask later remote changes`, async () => {
    const f = await sharedFixture(); const d = await f.device(); let screen; let runtime; let store;
    try {
      await d.repository.commit(seeds()); let operations = 0;
      const controller = createV2GroupController(d.repository, { now, makeId: () => `display-ack-${++operations}`, sync: async () => {} });
      const source = createV2ScreenSession({ controller, groupId: d.options.groupId, userId: 'owner', now,
        readPreferences: async () => ({ ownerUserId: 'owner', settings: { frequencyMode: 'balanced', restDays: [], loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 3 } } }) });
      store = createWorkspaceDisplayStore(async () => source, now);
      const session = { ...source, invalidate: store.invalidate, readModel: async options => (await store.read(options)).model };
      runtime = runtimeFixture({ at: now, apply: intent => controller.actions.setCompletedIntent({ id: intent.id, digest: completionIntentDigest('display-ack', intent) },
        intent.target.ref, intent.completed, { createdAt: intent.createdAt, expectedAssigneeIds: intent.target.expectedAssigneeIds, observedCompletionIds: intent.target.observedCompletionIds, precedingCompletionIntentIds: intent.target.precedingCompletionIntentIds, retainedUndo: intent.target.retainedUndo }) });
      await runtime.queue.activate();
      screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen', platform,
        effectDependencies: true, focusDependencies: true, effect: callback => callback(), layoutEffect: callback => callback(),
        props: { purpose: 'workspace', view: 'home', lifecycleManaged: true, initialDisplay: { session, model: await session.readModel() },
          loadSession: async () => session, subscribe: store.subscribe, invalidateCompletionDisplay: store.invalidate,
          sharedCompletion: runtime, onBack() {}, onConfiguration() {}, onHistory() {} } });
      await screen.flush(); checkbox(screen).props.onPress(); screen.render();
      runtime.release(); await runtime.queue.settled(); await screen.flush();
      assert.equal(runtime.queue.getSnapshot().values.size, 0, 'a successful prepared read must release the optimistic value');
      assert.equal(runtime.queue.getSnapshot().error, null);
      assert.equal(checkbox(screen).props.accessibilityState.checked, true);
      const complete = (await d.repository.readState()).replica.operations.find(op => op.operationType === 'complete');
      assert.ok(complete); await controller.actions.undoMany([complete.operationId]);
      store.invalidate(); await store.read(); await screen.flush();
      assert.equal(checkbox(screen).props.accessibilityState.checked, false, 'a later independent Undo must be visible');
    } finally { runtime?.release(); await runtime?.queue.settled(); screen?.unmount(); store?.dispose(); d.connection.close(); }
  });

  test(`${platform} personal home and calendar immediately share the last completion gesture while protected persistence is blocked`, async t => {
    const h = await privateFixture(); let home; let calendar; let runtime; const alerts = [];
    try {
      let snapshot = await repository.loadPlannerSnapshot(h.database); let businessWrites = 0;
      const scheduled = snapshot.scheduleEntries.find(row => row.choreId === h.chore.id);
      assert.ok(scheduled, 'the screen fixture must expose the persisted occurrence to complete');
      const refresh = async () => { snapshot = await repository.loadPlannerSnapshot(h.database); };
      runtime = runtimeFixture({ at: () => new Date(), refresh, apply: async intent => {
        businessWrites++;
        await repository.setPersonalDateTaskCompletedIntent(h.database, { ...intent.target.command, completed: intent.completed },
          { id: intent.id, digest: completionIntentDigest('ui-test', intent), householdCreatedAt: snapshot.household.createdAt, createdAt: intent.createdAt }, () => {});
      } });
      await runtime.queue.activate();
      const options = { platform, database: h.database, snapshot: () => snapshot, refresh,
        alert: (...args) => alerts.push(args),
        effectDependencies: true, focusDependencies: true, effect: callback => callback(), layoutEffect: callback => callback(),
        mocks: { '../platform/storage/completion-intents': { personalCompletionIntents: () => runtime },
          // Completion resumption uses an established calendar; initial help is covered in calendar-help.test.mjs.
          'expo-sqlite/kv-store': { __esModule: true, default: { getItemSync: key => key === CALENDAR_HELP_SEEN_KEY ? '1' : null, setItemSync() {} } } } };
      home = screenHarness('src/app/(tabs)/index.tsx', options); await home.flush();
      const inputCountBefore = home.nodes().filter(node => node.type === 'TextInput').length;
      const visibleModalCountBefore = home.nodes().filter(node => node.type === 'Modal' && node.props.visible === true).length;
      checkbox(home).props.onPress(); home.render();
      assert.equal(checkbox(home).props.accessibilityState.checked, true); assert.equal(businessWrites, 0);
      assert.equal(alerts.length, 0, 'ordinary completion must not ask for an extra confirmation');
      assert.equal(home.nodes().filter(node => node.type === 'TextInput').length, inputCountBefore,
        'ordinary completion must not open an additional-input step');
      assert.equal(home.nodes().filter(node => node.type === 'Modal' && node.props.visible === true).length, visibleModalCountBefore,
        'ordinary completion must not open a confirmation modal');
      calendar = screenHarness('src/app/(tabs)/explore.tsx', options); await openCalendarDay(calendar, localDateFromDate(new Date()));
      assert.equal(calendar.nodes().filter(node => node.props.accessibilityRole === 'checkbox').length, 0);
      const announcedPending = () => calendar.nodes().find(node => /の家事を(?:開く|閉じる)$/u.test(node.props.accessibilityLabel ?? ''))?.props.accessibilityValue?.text;
      assert.match(announcedPending(), /1件、未完了0件/u);
      checkbox(home).props.onPress(); calendar.render(); home.render();
      assert.equal(checkbox(home).props.accessibilityState.checked, false); assert.equal(businessWrites, 0);
      assert.match(announcedPending(), /1件、未完了1件/u, 'the date announcement must follow the same optimistic Undo as the checkmark');
      checkbox(home).props.onPress(); home.render(); calendar.render();
      assert.equal(calendar.nodes().filter(node => node.props.accessibilityRole === 'checkbox').length, 0);
      assert.match(announcedPending(), /1件、未完了0件/u);
      runtime.release(); await runtime.queue.settled(); await home.flush(); await calendar.flush();
      assert.equal(businessWrites, 1, 'superseded queued gestures never write contradictory history');
      assert.equal(snapshot.completions.filter(row => row.outcome === 'completed').length, 1);
      const saved = h.connection.prepare(`SELECT id, household_id, chore_id, schedule_entry_id, source, outcome
        FROM chore_completions WHERE chore_id=? AND outcome='completed'`).all(h.chore.id);
      assert.equal(saved.length, 1, 'the normal Home action must reach the durable personal completion API');
      assert.equal(saved[0].schedule_entry_id, scheduled.id, 'the API must save the exact displayed occurrence');
      assert.equal(saved[0].source, 'inApp');
      assert.equal(h.connection.prepare('SELECT COUNT(*) AS count FROM planner_completion_intents').get().count, 1,
        'the authenticated completion intent must commit with the saved completion');
      assert.ok(h.writes.some(write => write.sql.includes('INSERT INTO chore_completions')));
      assert.equal(checkbox(home).props.accessibilityState.checked, true);
    } finally { runtime?.release(); await runtime?.queue.settled(); home?.unmount(); calendar?.unmount(); h.connection.close(); }
  });

  test(`${platform} shared home completion and Undo stay immediate and commit one authorized signed intent after the pending save`, async () => {
    const f = await sharedFixture(); const d = await f.device(); let screen; let runtime;
    try {
      await d.repository.commit(seeds()); let operations = 0;
      const controller = createV2GroupController(d.repository, { now, makeId: () => `queued-ui-${++operations}`, sync: async () => {} });
      const session = createV2ScreenSession({ controller, groupId: d.options.groupId, userId: 'owner', now,
        readPreferences: async () => ({ ownerUserId: 'owner', settings: { frequencyMode: 'balanced', restDays: [], loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 3 } } }) });
      const model = await session.readModel();
      runtime = runtimeFixture({ at: now, apply: intent => controller.actions.setCompletedIntent({ id: intent.id, digest: completionIntentDigest('shared-ui', intent) },
        intent.target.ref, intent.completed, { createdAt: intent.createdAt, expectedAssigneeIds: intent.target.expectedAssigneeIds, observedCompletionIds: intent.target.observedCompletionIds, precedingCompletionIntentIds: intent.target.precedingCompletionIntentIds, retainedUndo: intent.target.retainedUndo }) });
      await runtime.queue.activate();
      let deferOrder = false; let lastOrderedCompletions;
      screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen', platform,
        effectDependencies: true, focusDependencies: true, effect: callback => callback(), layoutEffect: callback => callback(),
        deferredValue: value => deferOrder ? lastOrderedCompletions : (lastOrderedCompletions = value),
        props: { purpose: 'workspace', view: 'home', lifecycleManaged: true, initialDisplay: { session, model }, loadSession: async () => session,
          sharedCompletion: runtime, onBack() {}, onConfiguration() {}, onHistory() {} } });
      await screen.flush();
      deferOrder = true;
      checkbox(screen).props.onPress(); screen.render();
      assert.equal(checkbox(screen).props.accessibilityState.checked, true); assert.equal(operations, 0);
      await screen.press('直前の完了を元に戻す');
      assert.equal(checkbox(screen).props.accessibilityState.checked, false); assert.equal(operations, 0);
      deferOrder = false;
      checkbox(screen).props.onPress(); screen.render();
      assert.equal(checkbox(screen).props.accessibilityState.checked, true);
      runtime.release(); await runtime.queue.settled(); await screen.flush();
      assert.equal(operations, 1); assert.equal(checkbox(screen).props.accessibilityState.checked, true);
      assert.equal(d.connection.prepare('SELECT count(*) AS n FROM sharing_v2_mutation_intents').get().n, 1);
      assert.equal((await d.repository.readState()).replica.operations.filter(op => op.operationType === 'complete').length, 1);
    } finally { runtime?.release(); await runtime?.queue.settled(); screen?.unmount(); d.connection.close(); }
  });
}

for (const interruption of ['sharing changes', 'date changes']) test(`shared recording keeps the saved check and accepts Undo when ${interruption} supersede the display read`, async t => {
  const clock = () => new Date();
  const f = await sharedFixture({ clock }); const d = await f.device();
  const initial = seeds();
  initial[1].payload.anchorDate = initial[3].payload.configuration.anchorDate = privateToday;
  await d.repository.commit(initial);
  let sequence = 0;
  const controller = createV2GroupController(d.repository, { now: clock, makeId: () => `recording-${++sequence}`, sync: async () => {} });
  const writes = [];
  const runtime = runtimeFixture({ at: clock, apply: async intent => {
    writes.push(intent.completed);
    await controller.actions.setCompletedIntent({ id: intent.id, digest: completionIntentDigest('recording', intent) },
      intent.target.ref, intent.completed, { ...intent.target, createdAt: intent.createdAt });
  } });
  await runtime.queue.activate();
  const saved = Promise.withResolvers(), latest = Promise.withResolvers();
  const scope = { userId: 'owner', groupId };
  let reads = 0, notify, changeDay;
  const session = { ...scope, controller: { readModel: async (...args) => {
    const number = ++reads;
    const model = await controller.readModel(...args);
    if (number === 2) await saved.promise;
    if (number > 2) await latest.promise;
    return model;
  } } };
  const display = { peek: () => undefined, loadSession: async () => session, sharedCompletion: runtime };
  const screen = screenHarness('src/app/record-chore.tsx', {
    effectDependencies: true, focusDependencies: true, effect: callback => callback(), mocks: {
      '@/hooks/use-workspace': { useWorkspace: () => ({ ready: true, userId: scope.userId, active: { ...scope, protocol: 2 } }) },
      '@/features/sharing/v2-ui/workspace-data': { useWorkspaceDisplay: () => display },
      '@/features/calendar/calendar-field': { CalendarField: props => { if (props.mode === 'date') changeDay = props.onDate; return null; } },
      '@/platform/sharing/workspaces': { subscribeSharingChanges: listener => { notify = listener; return () => {}; } },
    },
  });
  t.after(async () => {
    saved.resolve(); latest.resolve(); runtime.release();
    await runtime.queue.settled(); screen.unmount(); d.connection.close();
  });
  screen.nodes().find(node => node.props.accessibilityLabel === '共有に記録').props.onPress();
  screen.render(); await screen.flush();
  await screen.change('家事名を検索', '床');
  assert.equal(checkbox(screen).props.accessibilityState.checked, false);
  checkbox(screen).props.onPress(); runtime.release(); await screen.flush();
  assert.equal(reads, 2);
  assert.deepEqual(writes, [true]);
  if (interruption === 'sharing changes') {
    for (let i = 0; i < 5; ++i) notify(scope);
  } else {
    changeDay(addDays(privateToday, -1)); screen.render(); await screen.flush();
    changeDay(privateToday); screen.render(); await screen.flush();
  }
  saved.resolve(); await screen.flush();
  assert.equal(checkbox(screen).props.accessibilityState.checked, true, 'discarding a superseded read must not uncheck a saved chore');
  if (interruption === 'sharing changes') assert.equal(reads, 3, 'the burst needs just one fresh projection');
  checkbox(screen).props.onPress(); screen.render();
  assert.equal(checkbox(screen).props.accessibilityState.checked, false);
  latest.resolve(); await runtime.queue.settled(); await screen.flush();
  assert.deepEqual(writes, [true, false]);
  assert.equal(checkbox(screen).props.accessibilityState.checked, false);
  const { plan } = await controller.readModel({ from: privateToday, through: privateToday, asOfDate: privateToday });
  assert.deepEqual(plan.history.map(record => [record.choreId, record.active]), [['floor', false]]);
});

test('iOS home omits another members overdue chore while authorized substitution preserves the original assignment', async () => {
  const fixture = await sharedFixture();
  const owner = await fixture.device();
  const member = await fixture.device('member', fixture.member);
  let screen;
  try {
    const initial = seeds();
    Object.assign(initial[0].payload.configuration, { allowSubstitution: false, showCompletionStatus: false });
    Object.assign(initial[3].payload.configuration, {
      anchorDate: '2026-10-19', once: true, policy: { completion: 'one', assignment: { mode: 'selected', memberIds: ['owner'] } },
    });
    await owner.repository.commit(initial);
    const receive = async () => {
      const facts = await loadSharedFacts(owner.database, groupId);
      const checkpoint = await readSharingCheckpoint(member.database, groupId);
      return applyReceivedSharedFacts(member.database, groupId, facts, String(facts.length), member.repository.project,
        checkpoint.cursor, now().getTime(), member.repository.evidenceForServerReceipts(receiptsFor(facts)));
    };
    await receive();
    let operations = 0;
    const controller = createV2GroupController(member.repository, { now, makeId: () => `substitution-ui-${++operations}`, sync: async () => {} });
    const ref = { choreId: 'floor', anchorDate: '2026-10-19', ruleVersion: 1, subjectUserId: null };
    const session = createV2ScreenSession({ controller, groupId, userId: 'member', now,
      readPreferences: async () => ({ ownerUserId: 'member', settings: { frequencyMode: 'balanced', restDays: [], loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 3 } } }) });
    const mountHome = model => screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen', platform: 'ios',
      effectDependencies: true, focusDependencies: true, effect: callback => callback(), layoutEffect: callback => callback(),
      props: { purpose: 'workspace', view: 'home', lifecycleManaged: true, initialDisplay: { session, model }, loadSession: async () => session,
        onBack() {}, onConfiguration() {}, onHistory() {} } });
    const before = await session.readModel();
    assert.equal(sharedChoreRecordTargets(before, ref.anchorDate).get('floor').status, '代行・承認が必要');
    screen = mountHome(before);
    await screen.flush();
    const assertOtherWorkHidden = () => {
      assert.ok(!screen.nodes().some(node => node.props.accessibilityRole === 'checkbox'));
      assert.doesNotMatch(screen.text(), /期限を過ぎた家事/u);
    };
    assertOtherWorkHidden();
    screen.unmount();
    screen = undefined;
    const admin = createV2GroupController(owner.repository, { now, makeId: () => 'allow-substitution', sync: async () => {} });
    await admin.actions.patchGroupPolicy({ allowSubstitution: true });
    await receive();
    const model = await session.readModel();
    const { round, subject } = model.plan.occurrences.flatMap(round => round.subjects.map(subject => ({ round, subject })))
      .find(({ round, subject }) => round.anchorDate === ref.anchorDate && subject.showExpiredOnHome);
    assert.deepEqual(round.assigneeIds, ['owner']);
    assert.equal(subject.completed, false);
    screen = mountHome(model);
    await screen.flush();
    assertOtherWorkHidden();
    const substitute = sharedChoreRecordTargets(model, ref.anchorDate).get('floor');
    assert.equal(substitute.status, '代行');
    await controller.actions.complete(substitute.target.ref, { expectedAssigneeIds: substitute.target.expectedAssigneeIds });
    const record = (await session.readModel()).plan.history.find(entry => entry.choreId === 'floor');
    assert.deepEqual([record.anchorDate, record.performerUserId, record.acceptance], [ref.anchorDate, 'member', 'accepted']);
    assert.deepEqual(record.originalAssigneeIds, ['owner']);
  } finally { screen?.unmount(); owner.connection.close(); member.connection.close(); }
});
