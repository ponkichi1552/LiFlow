import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { sharedChoreRecordTargets } from '../src/features/planner/shared-chore-record-targets.ts';
import { buildHomeRows } from '../src/features/sharing/v2-ui/home-rows.ts';
import { v2CalendarProjection } from '../src/features/sharing/v2-ui/calendar-projection.ts';
import { homeReviewData, homeReviewScenarios, homeReviewViewer } from '../src/features/development/ui-review/home-review-data.ts';
import { addDays, formatJapaneseDate } from '../src/domain/scheduling/local-date.ts';
import { projectV2PrivateTasks } from '../src/features/sharing/v2-ui/private-overlay.ts';
import { scrollCalendarToDate } from './helpers/calendar-ui.mjs';
import { sharedLocalDate } from '../src/features/sharing/group-clock.ts';

function home(scenario, scope = 'current', expanded = false, order = 'heavy') {
  const fixture = homeReviewData(scenario);
  return { ...fixture, rows: buildHomeRows(fixture.model, fixture.personal, fixture.overlay, scope, order, new Map(), expanded) };
}

test('home counts only personal, assigned and open work across all sections, even for an admin who can substitute', () => {
  const { model, personal, overlay } = homeReviewData('assignments');
  const today = model.plan.range.asOfDate;
  model.adminUserId = model.viewerUserId;
  model.plan.policy.allowSubstitution = true;
  const other = model.plan.occurrences.find(round => round.assigneeIds.length === 1 && !round.assigneeIds.includes(model.viewerUserId));
  const calendar = v2CalendarProjection(model, personal);
  assert.ok(calendar.byDate.get(today).some(row => row.round.id === other.id));
  const project = () => buildHomeRows(model, personal, overlay, 'current', 'heavy', new Map(), true, true, true);
  const all = project();
  assert.equal(all.total, 5);
  assert.equal(all.done, 0);
  assert.ok(!all.listRows.some(row => row.item?.round?.id === other.id));
  assert.ok(all.listRows.some(row => row.item?.round?.assigneeIds.length === 0));
  assert.ok(all.listRows.some(row => row.item?.round?.assigneeIds.includes(model.viewerUserId)));
  assert.ok(all.listRows.some(row => row.item?.subject?.subjectUserId === model.viewerUserId));
  const open = model.plan.occurrences.find(round => round.assigneeIds.length === 0);
  open.needsAssignment = true;
  assert.equal(project().total, 4, 'a missing assignment requiring review is not an open chore');
  const pending = { ...other, anchorDate: addDays(today, -2), subjects: [{ ...other.subjects[0], automaticBacklog: 'pending' }] };
  const later = { ...other, id: 'later-for-me', anchorDate: today, assigneeIds: [model.viewerUserId],
    subjects: [{ ...other.subjects[0], id: 'later-for-me', automaticBacklog: 'later', suggestedDate: addDays(today, 1),
      executionWindowStart: today, executionWindowEnd: addDays(today, 1) }] };
  const waiting = { ...model, plan: { ...model.plan, occurrences: [pending, later] } };
  assert.equal(buildHomeRows(waiting, personal, undefined, 'current', 'heavy', new Map(), true).listRows
    .some(row => row.item?.source === 'shared'), false, 'a later slot cannot point the quick check at another persons pending round');
  for (const scenario of ['completed', 'upcoming', 'overdue']) {
    const f = homeReviewData(scenario);
    const others = new Set(f.model.plan.occurrences.map(round => {
      round.assigneeIds = ['review-minato'];
      round.subjects = round.subjects.map(subject => ({ ...subject, assigneeIds: ['review-minato'], subjectUserId: null }));
      return round.choreId;
    }));
    for (const scope of ['current', 'next']) {
      const rows = buildHomeRows(f.model, f.personal, f.overlay, scope, 'heavy', new Map(), true, true, true);
      if (scenario === 'completed') assert.equal(rows.listRows.some(row => row.item?.source === 'personal'), false, 'yesterday’s completed card is not assigned to today');
      else assert.ok(rows.listRows.some(row => row.item?.source === 'personal') || scope === 'next' && !rows.total);
      assert.ok(!rows.listRows.some(row => others.has(row.item?.round?.choreId)));
      assert.equal(rows.total, rows.listRows.filter(row => row.kind === 'today').length);
      assert.equal(rows.done, rows.listRows.filter(row => row.kind === 'today' && row.item.row.completed).length);
      assert.equal(rows.expiredCount, rows.listRows.filter(row => row.kind === 'expired').length);
    }
  }
});

test('the home recording flow uses named categories and a second tap cancels the same pending completion', async t => {
  const day = '2026-12-02';
  const chore = { id: 'sink-test', householdId: 'private', name: 'シンクの清掃', category: 'キッチン', enabled: false };
  const completion = { id: 'receipt', choreId: chore.id, completedLocalDate: day, outcome: 'completed', manualRecord: true };
  let snapshot = { today: day, settings: { setupCompleted: true }, chores: [chore], completions: [] };
  const writes = [];
  let commit;
  const screen = screenHarness('src/features/planner/record-chore-screen.tsx', {
    exportName: 'RecordChoreScreen', props: { onBack() {} }, mocks: {
      '@/hooks/use-planner-data': { usePlannerData: () => ({ database: {}, snapshot, refresh: async () => {} }) },
      '@/features/google-sync/coordinator': { syncGoogleTasksAfterLocalCompletion() {} },
      '@/platform/storage/repository': {
        recordPersonalChore: async (_database, id, date) => {
          writes.push(['save', id, date]);
          await new Promise(resolve => { commit = resolve; });
          snapshot = { ...snapshot, completions: [completion] };
          return completion;
        },
        undoCompletionReceipt: async (_database, receipt) => {
          writes.push(['undo', receipt.id]);
          snapshot = { ...snapshot, completions: [] };
          return true;
        },
      },
    },
  });
  t.after(() => screen.unmount());
  const checkbox = () => screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === chore.name);
  assert.equal(checkbox(), undefined);
  await screen.press('キッチン、1件');
  assert.equal(checkbox().props.accessibilityState.checked, false);
  checkbox().props.onPress();
  await screen.flush();
  assert.equal(checkbox().props.accessibilityState.checked, true);
  checkbox().props.onPress();
  await screen.flush();
  assert.equal(checkbox().props.accessibilityState.checked, false);
  commit();
  await screen.flush();
  assert.deepEqual(writes, [['save', chore.id, day], ['undo', completion.id]]);
  assert.equal(snapshot.completions.length, 0);
  assert.equal(checkbox().props.accessibilityState.checked, false);
  assert.ok(!screen.nodes().some(node => node.props.accessibilityLabel === '直前の完了を元に戻す'));
});

test('personal completion recording groups three frequent chores by distinct days without duplicating their rows or ranking the day being edited', async t => {
  const today = '2026-12-03';
  const chores = [
    ['iron', 'アイロンがけ'], ['sink', 'シンクを清掃'], ['table', 'テーブルを拭く'],
    ['plant', '鉢植えの水やり'], ['cloth', '布巾を交換'],
  ].map(([id, name]) => ({ id, name, householdId: 'private', category: 'キッチン', enabled: false }));
  const completed = (choreId, completedLocalDate, outcome = 'completed') => ({
    choreId, completedLocalDate, outcome, manualRecord: true,
  });
  const oldRecords = [
    completed('iron', '2026-12-01'), completed('iron', '2026-12-01'),
    completed('iron', '2026-11-30'), completed('iron', '2026-11-29'),
    completed('sink', '2026-12-02'), completed('sink', '2026-11-30'),
    completed('table', '2026-12-01'), completed('table', '2026-11-30'),
    completed('plant', '2026-11-28'), completed('plant', '2026-11-27'),
    completed('cloth', '2026-12-02'), completed('cloth', '2026-12-03'),
    completed('cloth', '2026-12-01', 'incomplete'), completed('cloth', '2026-11-02'),
  ];
  const snapshot = { today, settings: { setupCompleted: true }, chores, completions: oldRecords };
  const screen = screenHarness('src/features/planner/record-chore-screen.tsx', {
    exportName: 'RecordChoreScreen', props: { onBack() {} }, mocks: {
      '@/hooks/use-planner-data': { usePlannerData: () => ({ database: {}, snapshot, refresh: async () => {} }) },
    },
  });
  t.after(() => screen.unmount());
  const labels = () => screen.nodes().filter(node => node.props.accessibilityRole === 'checkbox').map(node => node.props.accessibilityLabel);
  assert.match(screen.text(), /よく記録する家事/u);
  assert.deepEqual(labels(), ['アイロンがけ', 'シンクを清掃', 'テーブルを拭く']);
  await screen.press('キッチン、2件');
  assert.deepEqual(new Set(labels()), new Set(chores.map(chore => chore.name)));
  assert.equal(labels().length, 5);
  await screen.change('家事名を検索', 'アイロン');
  assert.deepEqual(labels(), ['アイロンがけ']);
  assert.doesNotMatch(screen.text(), /よく記録する家事/u);
});

test('personal recording opens overdue chores first once, keeps Undo in place and evaluates the chosen day', async t => {
  const today = '2026-12-04';
  const definitions = ['棚A', '棚B', '棚C', '棚D', '棚E', '棚F', '棚G'];
  const [overdue, frequent, dueToday, done, fixed, shared, legacy] = definitions;
  const chores = definitions.map(id => ({ id, name: id, householdId: 'private', category: '掃除', enabled: true }));
  const entry = (id, end) => ({ id: 'round-' + id, householdId: 'private', choreId: id,
    windowStart: '2026-12-01', windowEnd: end, suggestedDate: end });
  const history = (id, day) => ({ id: id + day, choreId: id, outcome: 'completed', completedLocalDate: day });
  const original = {
    today, settings: { setupCompleted: true }, chores, sharedManagedPersonalChoreIds: [shared],
    personalCadences: { [fixed]: { fixedRecordDate: '2026-12-02' } },
    scheduleEntries: [entry(overdue, '2026-12-02'), entry(dueToday, today), entry(done, '2026-12-02'),
      entry(fixed, '2026-12-02'), entry(shared, '2026-12-02'), entry(legacy, '2026-12-02')],
    completions: [overdue, frequent].flatMap(id => ['2026-11-28', '2026-11-29'].map(day => history(id, day))).concat(
      { ...history(done, '2026-12-03'), scheduleEntryId: 'round-' + done }, history(legacy, '2026-12-01')),
  };
  let snapshot = original;
  let changeDay;
  const writes = [];
  const screen = screenHarness('src/features/planner/record-chore-screen.tsx', {
    exportName: 'RecordChoreScreen', props: { onBack() {} }, mocks: {
      '@/features/calendar/calendar-field': { CalendarField: props => { changeDay = props.onDate; return null; } },
      '@/hooks/use-planner-data': { usePlannerData: () => ({ database: {}, snapshot, refresh: async () => {} }) },
      '@/features/google-sync/coordinator': { syncGoogleTasksAfterLocalCompletion() {} },
      '@/platform/storage/repository': {
        recordPersonalChore: async (_db, id, day) => {
          writes.push([id, day]);
          const receipt = { ...history(id, day), manualRecord: true, scheduleEntryId: 'round-' + id };
          snapshot = { ...original, scheduleEntries: original.scheduleEntries.filter(row => row.choreId !== id), completions: [...original.completions, receipt] };
          return receipt;
        },
        undoCompletionReceipt: async (_db, receipt) => { writes.push(receipt.id); snapshot = original; return true; },
      },
    },
  });
  t.after(() => screen.unmount());
  const rows = () => screen.nodes().filter(node => node.props.accessibilityRole === 'checkbox');
  const names = () => rows().map(node => node.props.accessibilityLabel);
  assert.match(screen.text(), /期限を過ぎた家事.*棚A.*よく記録する家事.*棚B/u);
  assert.deepEqual(names(), [overdue, frequent]);
  await screen.press('掃除、5件');
  assert.equal(new Set(names()).size, names().length);
  await screen.change('家事名を検索', '棚');
  assert.equal(names()[0], overdue);
  assert.equal(names().length, definitions.length);
  await screen.change('家事名を検索', '');
  rows()[0].props.onPress();
  await screen.flush();
  assert.equal(names()[0], overdue);
  assert.equal(rows()[0].props.accessibilityState.checked, true);
  assert.match(screen.text(), /期限を過ぎた家事✓棚A取り消す/u);
  rows()[0].props.onPress();
  await screen.flush();
  assert.deepEqual(writes, [[overdue, today], overdue + today]);
  assert.equal(names()[0], overdue);
  assert.equal(rows()[0].props.accessibilityState.checked, false);
  changeDay('2026-12-02');
  await screen.flush();
  assert.doesNotMatch(screen.text(), /期限を過ぎた家事/u);
  changeDay('2026-12-03');
  await screen.flush();
  assert.match(screen.text(), /期限を過ぎた家事棚Aよく記録する家事/u);
});

test('shared recording promotes only the actual eligible round and never another member’s personal subject', () => {
  const { model } = homeReviewData('mixed');
  const today = model.plan.range.asOfDate;
  const due = addDays(today, -1);
  const round = model.plan.occurrences[0];
  const subject = { ...round.subjects[0], required: true, subjectUserId: null, completed: false, pendingCompletionIds: [],
    formalDate: { kind: 'automatic' }, automaticBacklog: 'pending', executionWindowStart: addDays(due, -2), executionWindowEnd: due,
    retainedCompletion: null };
  const occurrence = (id, changes) => ({ ...round, choreId: id, anchorDate: due, activeInPeriod: true, assignmentConflictIds: [],
    subjects: [{ ...subject, id, ...changes }] });
  model.plan.occurrences = [occurrence('late'), occurrence('other-member', { subjectUserId: 'other' }),
    occurrence('done', { completed: true }), occurrence('approval', { pendingCompletionIds: ['waiting'] }),
    occurrence('due-today', { executionWindowEnd: today }),
    { ...occurrence('conflict'), assignmentConflictIds: ['conflict'] }];
  model.plan.chores = [];
  model.plan.history = [];
  const available = sharedChoreRecordTargets(model, today);
  assert.deepEqual([...available].filter(([, row]) => row.overdue).map(([id]) => id), ['late']);
  assert.equal(available.get('late').target.ref.anchorDate, due);
  assert.equal(available.get('due-today').overdue, undefined);
  const previous = sharedChoreRecordTargets(model, due);
  assert.equal(previous.get('late').overdue, undefined);
  assert.equal(previous.has('other-member'), false);
  model.plan.members = [];
  assert.equal(sharedChoreRecordTargets(model, today).size, 0);
});

test('the recording screen switches to a shared chore outside its suggested day and immediately toggles the correct shared round', async t => {
  const { model } = homeReviewData('mixed');
  const { timeZone } = model.plan;
  const today = sharedLocalDate(new Date(), timeZone);
  const tomorrow = addDays(today, 1);
  const round = model.plan.occurrences[0];
  const sharedChore = { id: 'custom-shared-cleanup', name: '共用台を掃除', category: '共用キッチン', enabled: true };
  const frequentChore = { ...sharedChore, id: 'custom-shared-ironing', name: '共用アイロンがけ' };
  const lateChore = { ...sharedChore, id: 'shared-late', name: '共用棚を拭く' };
  const personalChore = { ...sharedChore, id: 'custom-personal-cleanup', name: '個人の台を掃除', category: '個人キッチン', householdId: 'local' };
  const subject = { ...round.subjects[0], required: true, subjectUserId: null, assigneeIds: [model.viewerUserId],
    completed: false, pendingCompletionIds: [], formalDate: { kind: 'automatic' }, executionWindowStart: today,
    executionWindowEnd: tomorrow, suggestedDate: tomorrow };
  Object.assign(model.plan, {
    range: { from: addDays(today, -14), through: addDays(today, 14), asOfDate: today }, chores: [sharedChore, frequentChore, lateChore],
    history: [-1, -2].flatMap(offset => [
      { choreId: frequentChore.id, recorderUserId: model.viewerUserId, active: true, outcome: 'completed', acceptance: 'accepted',
        historyOnly: true, anchorDate: addDays(today, offset) },
      { choreId: sharedChore.id, recorderUserId: 'another-member', active: true, outcome: 'completed', acceptance: 'accepted',
        historyOnly: true, anchorDate: addDays(today, offset) },
    ]),
    occurrences: [
      { ...round, choreId: lateChore.id, anchorDate: addDays(today, -3), activeInPeriod: true, assignmentConflictIds: [],
        subjects: [{ ...subject, id: 'late-test-subject', automaticBacklog: 'pending', executionWindowStart: addDays(today, -3), executionWindowEnd: addDays(today, -1) }] },
      { ...round, choreId: sharedChore.id, anchorDate: tomorrow, activeInPeriod: true, assignmentConflictIds: [], subjects: [subject] },
      { ...round, choreId: frequentChore.id, anchorDate: tomorrow, activeInPeriod: true, assignmentConflictIds: [], subjects: [{ ...subject, id: 'frequent-test-subject' }] },
    ],
  });
  const requests = [];
  let queueState = { values: new Map(), pending: new Set(), error: null };
  const source = {
    userId: model.viewerUserId, groupId: model.plan.groupId, initial: model,
    runtime: { queue: {
      subscribe: () => () => {}, getSnapshot: () => queueState,
      request(key, target, checked) {
        requests.push({ key, target, checked });
        queueState = { ...queueState, values: new Map([[key, checked]]), pending: new Set([key]) };
        return true;
      },
    } },
  };
  const screen = screenHarness('src/app/record-chore.tsx', { mocks: {
      '@/hooks/use-workspace': { useWorkspace: () => ({ ready: true, userId: source.userId,
        active: { protocol: 2, groupId: source.groupId, userId: source.userId } }) },
      '@/features/sharing/v2-ui/workspace-data': { useWorkspaceDisplay: () => ({
        peek: () => ({ model }), sharedCompletion: source.runtime,
      }) },
      '@/hooks/use-planner-data': { usePlannerData: () => ({ database: {}, snapshot: { today, settings: { setupCompleted: true }, chores: [personalChore], completions: [] } }) },
    },
  });
  t.after(() => screen.unmount());
  const tap = async (label) => {
    const node = screen.nodes().find(entry => entry.props.accessibilityLabel === label && typeof entry.props.onPress === 'function');
    assert.ok(node, label);
    node.props.onPress();
    await screen.flush();
  };
  assert.ok(screen.nodes().some(node => node.props.accessibilityRole === 'radiogroup' && node.props.accessibilityLabel === '記録先'));
  assert.equal(screen.nodes().find(node => node.props.accessibilityLabel === '個人に記録').props.accessibilityState.checked, true);
  await screen.change('家事名を検索', '個人の台');
  assert.ok(screen.nodes().some(node => node.props.accessibilityLabel === personalChore.name));
  await screen.change('家事名を検索', '');
  await screen.press('個人キッチン、1件');
  await tap('共有に記録');
  assert.equal(screen.nodes().find(node => node.props.accessibilityLabel === '共有に記録').props.accessibilityState.checked, true);
  assert.match(screen.text(), /実施日：今日/u);
  assert.match(screen.text(), /期限を過ぎた家事共用棚を拭くよく記録する家事.*共用アイロンがけ/u);
  assert.equal(screen.nodes().filter(node => node.props.accessibilityLabel === lateChore.name).length, 1);
  await tap(lateChore.name);
  assert.match(screen.text(), /期限を過ぎた家事✓共用棚を拭く取り消す/u);
  await tap(lateChore.name);
  assert.match(screen.text(), /期限を過ぎた家事共用棚を拭くよく記録する家事/u);
  await screen.press('共用キッチン、1件');
  const sharedCheck = () => screen.nodes().find(node => node.props.accessibilityLabel === sharedChore.name);
  assert.equal(sharedCheck().props.accessibilityState.checked, false);
  const key = `shared:${subject.id}`;
  queueState = { ...queueState, values: new Map([[key, true]]), pending: new Set([key]) };
  await screen.flush();
  assert.deepEqual(sharedCheck().props.accessibilityState, { checked: false, disabled: true });
  queueState = { ...queueState, values: new Map(), pending: new Set() };
  await screen.flush();
  await tap(sharedChore.name);
  assert.equal(sharedCheck().props.accessibilityState.checked, true);
  await tap(sharedChore.name);
  assert.equal(sharedCheck().props.accessibilityState.checked, false);
  assert.deepEqual(requests.map(({ target, checked }) => [target.kind, target.ref.choreId, target.ref.anchorDate, checked]),
    [['shared', lateChore.id, addDays(today, -3), true], ['shared', lateChore.id, addDays(today, -3), false],
      ['shared', sharedChore.id, tomorrow, true], ['shared', sharedChore.id, tomorrow, false]]);
  await tap('個人に記録');
  assert.ok(screen.nodes().some(node => node.props.accessibilityLabel === personalChore.name));
});

test('home review data exercises distinct source, period, completion and empty states using the production home projection', () => {
  const ids = homeReviewScenarios.map(entry => entry.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) {
    for (const scope of ['current', 'next']) {
      const { rows, scenario } = home(id, scope, true);
      assert.equal(scenario, id);
      assert.equal(new Set(rows.listRows.map(row => row.key)).size, rows.listRows.length, id);
    }
  }
  const mixed = home('mixed');
  const today = mixed.rows.listRows.filter(row => row.kind === 'today').map(row => row.item);
  assert.equal(mixed.rows.total, 4);
  assert.equal(mixed.rows.done, 1);
  assert.equal(mixed.rows.waste.length, 1);
  assert.equal(today.some(row => row.source === 'waste'), false);
  assert.ok(today.some(row => row.source === 'personal' && row.row.chore.name === '洗面台の清掃'));
  assert.ok(today.some(row => row.source === 'shared' && mixed.model.plan.chores.find(chore => chore.id === row.round.choreId)?.name === '洗面台の清掃'));
  assert.equal(home('overdue').rows.expiredCount, 2);
  assert.deepEqual(home('overdue', 'current', true).rows.listRows.filter(row => row.kind === 'expired').map(row => row.item.source).sort(), ['personal', 'shared']);
  const expiredOnly = home('expired-only').rows;
  assert.equal(expiredOnly.total, 0);
  assert.equal(expiredOnly.expiredCount, 2);
  assert.equal(expiredOnly.onlyExpired, true);
  assert.equal(expiredOnly.listRows.filter(row => row.kind === 'expired').length, 2);
  assert.ok(!expiredOnly.listRows.some(row => row.kind === 'emptyToday'));
  const expiredSources = order => home('expired-only', 'current', true, order).rows.listRows.filter(row => row.kind === 'expired').map(row => row.item.source);
  assert.deepEqual(expiredSources('heavy'), ['shared', 'personal']);
  assert.deepEqual(expiredSources('light'), ['personal', 'shared']);
  const upcoming = home('upcoming');
  assert.equal(upcoming.rows.total, 0);
  const dates = view => view.rows.listRows.filter(row => row.kind === 'upcomingDate').map(row => row.date);
  assert.deepEqual(dates(upcoming), ['2026-12-31', '2027-01-03']);
  assert.deepEqual(dates(home('upcoming', 'next')), ['2027-01-04', '2027-01-06', '2027-01-09']);
  assert.equal(home('completed').rows.summary.percent, 100);
  assert.equal(home('empty').rows.summary.showProgress, false);
  for (const period of ['current', 'next']) {
    for (const scenario of ['empty', 'private-unavailable', 'empty-shared']) {
      assert.ok(!home(scenario, period).rows.listRows.some(row => row.kind === 'weeks' || row.kind === 'emptyWeek'), scenario);
    }
  }
  assert.equal(home('empty-shared').overlay.setupCompleted, false);
  assert.equal(home('private-unavailable').overlay.status, 'unavailable');
  assert.notEqual(home('time-zones').overlay.today, home('time-zones').model.plan.range.asOfDate);
  const long = home('overflow');
  assert.ok(long.rows.total >= 30);
  assert.equal(long.rows.listRows.filter(row => row.kind === 'today').length, 7);
  assert.equal(long.rows.listRows[7].kind, 'todayMore');
  const [sharedName, personalName] = long.rows.listRows;
  const shared = long.model.plan.chores.find(chore => chore.id === sharedName.item.round.choreId);
  assert.match(shared.name, /共用ワークスペース/);
  assert.equal(shared.estimatedMinutes, 125);
  assert.match(personalName.item.row.chore.name, /HiyoriSampleAirCareLivingRoomEdition/);
  assert.equal(personalName.item.row.chore.estimatedMinutes, undefined);
});

function device(platform, scenario, options = {}) {
  const external = () => assert.fail('the home review used a device preference, account, external destination or real birthday data');
  return screenHarness('src/features/development/ui-review/home-review.tsx', {
    exportName: 'HomeReview', props: { scenario }, platform, navigate: external, flatListItemHeight: 55, ...options,
    mocks: { 'expo-sqlite/kv-store': { __esModule: true, default: { getItemSync: external, setItemSync: external } },
      '@/features/calendar/use-local-calendar': { useOwnBirthday: external } },
  });
}
const checkbox = (screen, label) => {
  const found = screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === label);
  assert.ok(found, label);
  return found;
};
for (const platform of ['ios', 'android']) {
  test(`${platform} fixture claims, completion, overdue undo and weekly switches stay within one home review session`, async t => {
    const screen = device(platform, 'mixed');
    t.after(() => screen.unmount());
    assert.match(screen.text(), /4件中1件/);
    assert.match(screen.text(), /今週のおすすめはありません。/u);
    checkbox(screen, '洗面台の清掃（個人）を完了');
    checkbox(screen, '洗面台の清掃（共有）を完了');
    const sourceLabels = () => screen.nodes().filter(node => node.props.accessibilityElementsHidden)
      .flatMap(node => screen.nodes(node.children))
      .filter(node => node.type === 'Text' && ['個人', '共有'].includes(node.children.join('')))
      .map(node => node.children.join('')).sort();
    assert.deepEqual(sourceLabels(), ['個人', '共有']);
    assert.doesNotMatch(screen.text(), /あおい/u);
    for (const label of ['個人', '共有']) {
      checkbox(screen, `洗面台の清掃（${label}）を完了`).props.onPress();
      await screen.flush();
      assert.deepEqual(sourceLabels(), ['個人', '共有']);
      checkbox(screen, `洗面台の清掃（${label}）を未完了に戻す`).props.onPress();
      await screen.flush();
      assert.deepEqual(sourceLabels(), ['個人', '共有']);
    }
    await screen.press('担う');
    assert.ok(!screen.nodes().some(node => node.props.accessibilityLabel === '担う'));
    await screen.press('担当を外す');
    screen.button('担う');
    await screen.press('期限を過ぎた家事（1件）を開く');
    checkbox(screen, '玄関の床掃除を完了').props.onPress();
    await screen.flush();
    assert.match(screen.text(), /5件中2件/);
    assert.equal(checkbox(screen, '玄関の床掃除を未完了に戻す').props.accessibilityState.checked, true);
    assert.doesNotMatch(screen.text(), /期限を過ぎた家事/u);
    await screen.press('直前の完了を元に戻す');
    assert.match(screen.text(), /4件中1件/);
    assert.equal(checkbox(screen, '玄関の床掃除を完了').props.disabled, false);
    await screen.press('期限を過ぎた家事（1件）を閉じる');
    await screen.press('来週');
    assert.match(screen.text(), /1月5日（火）のおすすめ/);
    await screen.press('負荷の並び順：重い順');
    screen.button('負荷の並び順：軽い順');
    await screen.press('浴室の清掃の説明を開く');
    assert.match(screen.text(), /浴室の清掃.*浴槽・床.*排水口.*鏡・水栓/u);
    assert.doesNotMatch(screen.text(), /詳しい手順・注意点/);
    await screen.press('前の画面に戻る');
    await screen.press('設定を開く');
    await screen.press('負荷の並び順：軽い順');
    await screen.press('前の画面に戻る');
    screen.button('負荷の並び順：重い順');
    const fresh = device(platform, 'mixed');
    t.after(() => fresh.unmount());
    fresh.button('担う');
    assert.match(fresh.text(), /4件中1件/);
  });

  test(`${platform} confirmed private overdue chores move to today while pending shared checks remain independently undoable`, async t => {
    for (const scenario of ['overdue', 'expired-only']) {
      const screen = device(platform, scenario);
      t.after(() => screen.unmount());
      if (scenario === 'overdue') await screen.press('期限を過ぎた家事（2件）を開く');
      const placements = () => screen.nodes().find(node => node.type === 'FlatList').props.data
        .filter(row => row.kind === 'today' || row.kind === 'expired').map(row => [row.kind, row.item.key]);
      const before = new Map(placements().map(([kind, key]) => [key, kind]));
      assert.equal([...before.values()].filter(kind => kind === 'expired').length, 2);
      const chores = ['ベランダの清掃', '洗濯機の糸くずフィルター清掃'];
      const privateKey = [...before].find(([key, kind]) => key.startsWith('personal:') && kind === 'expired')[0];
      const verifyPlacement = completed => {
        const expected = new Map(before);
        if (completed) expected.set(privateKey, 'today');
        assert.deepEqual(new Map(placements().map(([kind, key]) => [key, kind])), expected);
      };
      const keepExpiredVisible = async () => {
        const toggle = screen.nodes().find(node => node.props.accessibilityLabel?.match(/^期限を過ぎた家事（\d+件）を開く$/u));
        if (toggle) await screen.press(toggle.props.accessibilityLabel);
      };
      const privateName = screen.nodes().find(node => node.type === 'FlatList').props.data
        .find(row => row.item?.key === privateKey).item.row.chore.name;
      let privateCompleted = false;
      for (const chore of chores) {
        await keepExpiredVisible();
        checkbox(screen, `${chore}を完了`).props.onPress();
        await screen.flush();
        if (chore === privateName) privateCompleted = true;
        await keepExpiredVisible();
        assert.equal(checkbox(screen, `${chore}を未完了に戻す`).props.accessibilityState.checked, true);
        verifyPlacement(privateCompleted);
      }
      checkbox(screen, `${chores[0]}を未完了に戻す`).props.onPress();
      await screen.flush();
      await keepExpiredVisible();
      assert.equal(checkbox(screen, `${chores[0]}を完了`).props.accessibilityState.checked, false);
      assert.equal(checkbox(screen, `${chores[1]}を未完了に戻す`).props.accessibilityState.checked, true);
      verifyPlacement(privateName !== chores[0]);
    }
  });
}

test('the home review omits repeated overdue dates and keeps the month when recommendations cross it', async t => {
  const expired = device('ios', 'expired-only');
  const shared = device('ios', 'overdue');
  const upcoming = device('ios', 'upcoming');
  t.after(() => { expired.unmount(); shared.unmount(); upcoming.unmount(); });
  assert.match(expired.text(), /2026\/12\/30・水.*期限を過ぎた家事/u);
  assert.doesNotMatch(expired.text(), /今日の家事/u);
  assert.ok(!expired.nodes().some(node => node.props.accessibilityLabel === '期限を過ぎた家事（2件）を開く'));
  assert.doesNotMatch(expired.text(), /期限 12\/24|12\/26–12\/28/u);
  await shared.press('期限を過ぎた家事（2件）を開く');
  assert.doesNotMatch(shared.text(), /期限 12\/27/u);
  assert.match(upcoming.text(), /31日（木）のおすすめ/u);
  assert.match(upcoming.text(), /1月3日（日）のおすすめ/u);
  assert.doesNotMatch(upcoming.text(), /1月1日（金）のおすすめ/u);
  await upcoming.press('来週');
  assert.match(upcoming.text(), /1月4日（月）のおすすめ/u);
});

test('home keeps the chore list visible when weather reschedules laundry or cannot be read', t => {
  const adjusted = device('ios', 'weather');
  const unavailable = device('ios', 'weather-unavailable');
  t.after(() => { adjusted.unmount(); unavailable.unmount(); });
  for (const screen of [adjusted, unavailable]) {
    assert.match(screen.text(), /今日の家事.*調理後の片付け/u);
    assert.doesNotMatch(screen.text(), /予報を取得できませんでした|合わせて洗濯予定を調整しました|Weather data/u);
  }
  assert.match(adjusted.text(), /31日（木）のおすすめ.*衣類・タオルの洗濯/u);
  assert.match(adjusted.button('キッチンマットの洗濯の説明を開く').props.accessibilityHint, /15時ごろから雨予報/u);
  assert.doesNotMatch(adjusted.button('衣類・タオルの洗濯の説明を開く').props.accessibilityHint, /雨予報/u);
  checkbox(unavailable, '衣類・タオルの洗濯を完了');
});

test('home weather can be turned off and on without changing the chores', async t => {
  const screen = device('ios', 'weather'); t.after(() => screen.unmount());
  const row = () => screen.nodes().find(node => node.props.testID === 'home-forecast');
  const week = () => screen.nodes().find(node => node.props.testID === 'home-weekly-forecast');
  assert.equal(row()?.props.accessibilityRole, 'button');
  const details = () => screen.nodes().find(node => node.props.testID === 'home-forecast-details');
  assert.equal(details(), undefined);
  row().props.onPress();
  await screen.flush();
  assert.ok(details());
  assert.match(screen.text(), /12月30日（水）の天気/u);
  const hourStrip = () => screen.nodes().find(node => node.props.testID === 'weather-hour-strip');
  assert.match(hourStrip().props.accessibilityLabel, /12月30日.*の時間別予報/u);
  const hour = screen.nodes().find(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.startsWith('13:00'));
  await screen.press(hour.props.accessibilityLabel);
  await screen.press('体感温度');
  assert.equal(screen.button('体感温度').props.accessibilityState.selected, true);
  assert.equal(screen.nodes().find(node => node.props.testID === 'weather-plot-air_temperature'), undefined);
  const apparent = screen.nodes().find(node => node.props.testID === 'weather-plot-apparent_air_temperature');
  assert.equal(apparent?.props.accessibilityValue.text, '13:00、10℃');
  const rain = screen.nodes().find(node => node.props.testID === 'weather-plot-precipitationAmount');
  assert.equal(rain?.props.accessibilityValue.text, '13:00〜14:00、0 mm');
  assert.equal(screen.button('湿度のグラフ').props.accessibilityValue.text, '62%');
  await screen.press('湿度のグラフ');
  assert.equal(screen.button('湿度のグラフ').props.accessibilityState.expanded, true);
  await screen.press('ホームに戻る');
  assert.equal(details(), undefined);
  assert.match(screen.text(), /2026\/12\/30.*くもり・降水確率30%.*今日の家事/u);
  await screen.press('設定を開く');
  await screen.press('表示なし');
  await screen.press('戻る');
  assert.equal(row(), undefined);
  assert.match(screen.text(), /今日の家事.*調理後の片付け/u);
  await screen.press('設定を開く');
  await screen.press('1週間');
  await screen.press('戻る');
  assert.equal(row(), undefined);
  assert.ok(week());
  assert.equal(details(), undefined);
  assert.match(screen.text(), /今日の家事.*週間予報.*12\/30.*1\/5/u);
  await screen.press('詳しい天気予報を開く');
  const day = screen.nodes().find(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.startsWith('12月31日'));
  await screen.press(day.props.accessibilityLabel);
  assert.ok(details());
  assert.match(hourStrip().props.accessibilityLabel, /12月31日.*の時間別予報/u);
  await screen.press('ホームに戻る');
  assert.equal(details(), undefined);
  await screen.press('設定を開く');
  await screen.press('今日');
  await screen.press('戻る');
  assert.ok(row());
  assert.equal(week(), undefined);
});

test('shared home review can complete personal setup and returns to the same shared home', async t => {
  const screen = device('ios', 'empty-shared');
  t.after(() => screen.unmount());
  assert.match(screen.text(), /今日の共有家事はありません/u);
  await screen.press('個人の家事を設定');
  screen.button('家事はあとで選ぶ');
  await screen.press('ホームに戻る');
  screen.button('個人の家事を設定');
  await screen.press('個人の家事を設定');
  await screen.press('家事はあとで選ぶ');
  await screen.press('設定して始める');
  assert.match(screen.text(), /ひより荘（サンプル）/u);
  assert.equal(screen.nodes().some(node => node.props.accessibilityLabel === '個人の家事を設定'), false);
});

test('UI review recovers the private home rows without requiring a button', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const screen = device('ios', 'private-unavailable', { effectDependencies: true, effect: callback => callback() });
  t.after(() => screen.unmount());
  assert.match(screen.text(), /今日の共有家事はありません/u);
  assert.doesNotMatch(screen.text(), /今週の残り|来週/u);
  assert.doesNotMatch(screen.text(), /保持しています|再試行/u);
  t.mock.timers.tick(400);
  await screen.flush();
  assert.match(screen.text(), /今日の家事.*部屋の清掃/u);
  assert.match(screen.text(), /今週の残り.*来週/u);
});

test('home review shows weekly assignments and only the dates that differ from the home date', async t => {
  const assigned = device('ios', 'assignments');
  const zones = device('ios', 'time-zones');
  t.after(() => { assigned.unmount(); zones.unmount(); });
  assert.match(assigned.text(), /15:15〜16:45/u);
  assert.doesNotMatch(assigned.text(), /12(?:月30日|\/30) 15:15|12(?:月30日|\/30) 16:45|約5分 · 12(?:月30日|\/30)|Europe\/London|指定時の地域/u);
  assert.match(assigned.text(), /31日（木）のおすすめ/u);
  await assigned.press('来週');
  assert.match(assigned.text(), /1月4日（月）のおすすめ/u);
  assert.match(zones.text(), /約20分 · 12\/29/u);
  assert.doesNotMatch(zones.text(), /America\/Los_Angeles|Europe\/London|個人の今日|地域が異なる/u);
});

test('shared review rows keep actionable conditions and independent per-member subjects', async t => {
  const fixture = home('conditions');
  const screen = device('ios', 'conditions');
  t.after(() => screen.unmount());
  assert.doesNotMatch(screen.text(), /再実施の目安|先に必要な家事/u);
  assert.doesNotMatch(screen.text(), /実施記録の確認・承認待ち|引き受けが重なっています|担当が競合しています|以前の担当指定|日時の確認が必要/u);
  assert.doesNotMatch(screen.text(), /個人|共有/u);
  screen.button('ごみ箱の清掃の説明を開く');
  assert.ok(!screen.nodes().some(node => node.props.accessibilityLabel === 'ごみ箱の清掃を完了'));
  const more = screen.nodes().find(node => node.props.accessibilityLabel?.startsWith('今日の家事の残り'));
  await screen.press(more.props.accessibilityLabel);
  const list = screen.nodes().find(node => node.type === 'FlatList');
  list.props.onScroll({ nativeEvent: { contentOffset: { y: 55 * 5 } } });
  screen.render();
  const checked = recipe => screen.nodes().find(node => node.type === 'FlatList').props.data
    .find(row => row.item?.source === 'shared' && row.item.round.choreId.endsWith(recipe))?.item.subject.completed;
  assert.equal(checkbox(screen, '槽乾燥の操作を完了').props.disabled, false);
  checkbox(screen, '槽乾燥の操作を完了').props.onPress();
  await screen.flush();
  assert.equal(checked('.035'), true);
  assert.equal(checked('.034'), false);
  checkbox(screen, '洗濯槽のお手入れを完了').props.onPress();
  await screen.flush();
  assert.equal(checked('.034'), true);
  assert.ok(fixture.model.plan.occurrences.some(round => round.subjects.some(subject => subject.completed && subject.strictInstructionUnfulfilled)));
  const assigned = home('assignments');
  const each = assigned.model.plan.occurrences.find(round => round.configuration.policy.completion === 'perMember');
  assert.equal(each.subjects.length, assigned.model.plan.members.length);
  assert.ok(assigned.rows.listRows.filter(row => row.kind === 'today' && row.item.source === 'shared')
    .every(row => row.item.subject.subjectUserId === null || row.item.subject.subjectUserId === homeReviewViewer));
  const done = device('android', 'completed');
  t.after(() => done.unmount());
  assert.doesNotMatch(done.text(), /窓まわりの清掃/u);
});

test('reading a chore guide retains the position in a long review list', async t => {
  const screen = device('ios', 'overflow');
  t.after(() => screen.unmount());
  const more = screen.nodes().find(node => node.props.accessibilityLabel?.startsWith('今日の家事の残り'));
  assert.ok(more);
  await screen.press(more.props.accessibilityLabel);
  const list = screen.nodes().find(node => node.type === 'FlatList');
  list.props.onScroll({ nativeEvent: { contentOffset: { y: 55 * 18 } } });
  screen.render();
  const opener = screen.nodes().find(node => node.props.accessibilityLabel?.endsWith('の説明を開く')).props.accessibilityLabel;
  await screen.press(opener);
  await screen.press('前の画面に戻る');
  screen.button(opener);
  assert.ok(!screen.nodes().some(node => node.props.accessibilityLabel?.startsWith('共用ワークスペース')));
});

test('shared Home uses an accepted visible work date or its retained day for that subject', () => {
  const { model, personal } = homeReviewData('completed');
  const today = model.plan.range.asOfDate;
  const round = model.plan.occurrences.find(row => row.assigneeIds.includes(model.viewerUserId));
  const subject = round.subjects[0];
  const receipt = model.plan.history.find(record => subject.completionOperationIds.includes(record.operationId));
  const yesterday = addDays(today, -1);
  const tomorrow = addDays(today, 1);
  const project = (values = new Map()) => buildHomeRows(model, personal, undefined, 'current', 'heavy', values, true, true, true)
    .listRows.filter(row => row.item?.subject?.id === subject.id).map(row => row.kind);
  const window = (from, through) => {
    subject.executionWindowStart = from; subject.executionWindowEnd = through;
    receipt.schedule = { ...receipt.schedule, windowStart: from, windowEnd: through };
  };
  window(today, tomorrow);
  subject.suggestedDate = tomorrow;
  receipt.performedAt = yesterday + 'T02:00:00Z';
  receipt.performedTimeConfirmed = true;
  const pending = { ...receipt, operationId: 'pending-only', performedAt: today + 'T02:00:00Z', acceptance: 'pending' };
  subject.pendingCompletionIds = [pending.operationId];
  model.plan.history = [pending, ...model.plan.history];
  assert.deepEqual(project(), [], 'a confirmed past receipt is absent from today, overdue and upcoming');
  assert.equal(v2CalendarProjection(model, personal, undefined, true).byDate.get(yesterday)?.some(row => row.id === subject.id), true);
  window(tomorrow, tomorrow);
  // Tokyo is already on today's civil date at 16:00 UTC yesterday.
  receipt.performedAt = yesterday + 'T16:00:00Z';
  assert.deepEqual(project(), ['today'], 'early completion moves from the recommendation to today once');
  window(yesterday, yesterday);
  assert.deepEqual(project(), ['today'], 'late completion moves out of expired');
  assert.deepEqual(project(new Map([['shared:' + subject.id, false]])), ['expired'], 'pending undo reopens the expired occurrence');
  receipt.performedTimeConfirmed = false;
  assert.deepEqual(project(), ['expired'], 'a device-only preview retains the original checkbox before acknowledgment');
  receipt.performedTimeConfirmed = true;
  subject.completionOperationIds = ['retained'];
  subject.retainedCompletion = { checkpointId: 'checkpoint', completedDate: yesterday, recorderUserIds: [model.viewerUserId] };
  window(today, tomorrow);
  assert.deepEqual(project(), []);
  subject.retainedCompletion.completedDate = today;
  assert.deepEqual(project(), ['today']);
  round.assigneeIds = ['another-member'];
  model.plan.policy.showCompletionStatus = false;
  assert.deepEqual(project(), [], 'a retained receipt cannot expose another person’s card in the home list');
});

for (const platform of ['ios', 'android']) test(`${platform} shared home and month place an early private completion on its actual day and keep the next cycle`, async t => {
  const { model, snapshot, personal } = homeReviewData('mixed');
  const today = model.plan.range.asOfDate;
  const early = addDays(today, -2), next = addDays(today, 2);
  const chore = { ...snapshot.chores[0], name: '日付を検証する家事' };
  const entry = { ...snapshot.scheduleEntries.find(row => row.choreId === chore.id), cycleBaseDate: today, suggestedDate: today, windowStart: today, windowEnd: today };
  const future = { ...entry, id: 'another-cycle', cycleBaseDate: next, suggestedDate: next, windowStart: next, windowEnd: next };
  const receipt = { id: 'early-receipt', choreId: chore.id, householdId: chore.householdId, scheduleEntryId: entry.id, completedLocalDate: early,
    completedAt: early + 'T05:00:00Z', outcome: 'completed', scheduledDate: today, scheduledWindowStart: today, scheduledWindowEnd: today };
  const data = { ...snapshot, chores: [chore], scheduleEntries: [entry, future], completions: [receipt] };
  const overlay = projectV2PrivateTasks({ ownerUserId: model.viewerUserId, snapshot: data, today, timeZone: snapshot.timeZone }, model.viewerUserId, model.plan.range);
  const session = { controller: { actions: {} } };
  const home = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { platform, exportName: 'V2GroupScreen', props: {
    purpose: 'workspace', view: 'home', initialDisplay: { session, model: { ...model, personal, privateOverlay: overlay } }, lifecycleManaged: true,
    loadSession: async () => session, onBack() {}, onConfiguration() {}, onHistory() {},
  } });
  t.after(() => home.unmount());
  const cards = home.nodes().find(node => node.type === 'FlatList').props.data.filter(row => row.item?.row?.chore.id === chore.id);
  assert.deepEqual(cards.map(row => [row.kind, row.item.row.entryId]), [['upcoming', future.id]]);
  assert.doesNotMatch(home.text(), /に完了/u);
  const calendar = screenHarness('src/features/sharing/v2-ui/calendar.tsx', { platform, exportName: 'V2Calendar', props: {
    model, personal, month: today.slice(0, 7) + '-01', selectedDate: today, privateOverlay: overlay, busy: false,
    actions: {}, run: () => assert.fail('opening the calendar must not write'), onMonth() {}, onSelectDate() {}, onRound() {},
  } });
  t.after(() => calendar.unmount());
  const popoverNames = async day => {
    await scrollCalendarToDate(calendar, day);
    const label = formatJapaneseDate(day, { year: true }) + 'の家事一覧';
    if (!calendar.nodes().some(node => node.props.accessibilityLabel === label)) return [];
    await calendar.press(label);
    const modal = calendar.nodes().find(node => node.type === 'Modal' && node.props.transparent);
    const names = calendar.nodes([modal]).filter(node => node.type === 'Text').map(node => node.children.join(''));
    await calendar.press('家事一覧を閉じる');
    return names;
  };
  const earlyRows = await popoverNames(early);
  assert.equal(earlyRows.filter(name => name === chore.name).length, 1);
  assert.ok(earlyRows.includes('完了'));
  assert.equal((await popoverNames(today)).includes(chore.name), false);
  const nextRows = await popoverNames(next);
  assert.equal(nextRows.filter(name => name === chore.name).length, 1);
  assert.ok(nextRows.includes('未完了'));
});
