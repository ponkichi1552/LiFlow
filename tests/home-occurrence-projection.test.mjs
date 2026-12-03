import { beforeEach } from 'node:test';
import { pinPrivateFixtureTime } from './helpers/sharing-v2-private-fixture.mjs';
beforeEach(pinPrivateFixtureTime);
import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { privateFixture } from './helpers/sharing-v2-private-fixture.mjs';
import { projectV2PrivateTasks } from '../src/features/sharing/v2-ui/private-overlay.ts';
import { v2HomeUpcomingRows } from '../src/features/sharing/v2-ui/home-upcoming.ts';
import { homeReviewData } from '../src/features/development/ui-review/home-review-data.ts';
import { homeUpcomingTasks } from '../src/features/planner/home-presentation.ts';
import { screenHarness } from './helpers/screen-harness.mjs';
const repository = await import('../src/platform/storage/repository.ts');
const today = '2026-11-09', range = { from: '2026-11-10', through: '2026-11-15' };

async function input() {
  const f = await privateFixture();
  const { snapshot } = await repository.readPersonalPlannerOverlaySnapshot(f.database);
  const chore = snapshot.chores.find(item => item.id === f.chore.id);
  const entry = { id: 'same-occurrence', householdId: chore.householdId, choreId: chore.id, cycleBaseDate: '2026-11-11',
    suggestedDate: '2026-11-12', windowStart: '2026-11-12', windowEnd: '2026-11-14', assignedMemberIds: [], status: 'scheduled' };
  const completion = { id: 'one-real-completion', householdId: chore.householdId, choreId: chore.id, scheduleEntryId: entry.id,
    completedAt: '2026-11-09T01:00:00Z', completedLocalDate: today, completedTimeZone: 'Asia/Tokyo', outcome: 'completed', source: 'inApp',
    scheduledDate: '2026-11-11', scheduledWindowStart: '2026-11-10', scheduledWindowEnd: '2026-11-14' };
  return { f, chore, entry, completion, snapshot: { ...snapshot, today, chores: [chore], scheduleEntries: [entry], completions: [completion] } };
}

test('group home never repeats one personal completion on both its frozen recommendation and a recalculated day', async () => {
  const h = await input();
  try {
    const before = JSON.stringify(h.snapshot);
    const overlay = projectV2PrivateTasks({ ownerUserId: 'owner', snapshot: h.snapshot, today, timeZone: 'Asia/Tokyo' }, 'owner', { from: today, through: range.through });
    const model = { viewerUserId: 'owner', plan: { chores: [], history: [], range: { ...range, asOfDate: today } } };
    const rows = v2HomeUpcomingRows(model, { byDate: new Map() }, overlay, range, 'heavy');
    assert.deepEqual(rows.map(group => group.date), ['2026-11-11']);
    assert.equal(rows.flatMap(group => group.rows).length, 1);
    assert.equal(rows[0].rows[0].row.completed, true);
    assert.equal(JSON.stringify(h.snapshot), before);
  } finally { h.f.connection.close(); }
});

for (const platform of ['ios', 'android']) test(`${platform} home never repeats todays available occurrence in upcoming recommendations`, async () => {
  const h = await input();
  try {
    const entry = { ...h.entry, suggestedDate: '2026-11-11', windowStart: today };
    const snapshot = { ...h.snapshot, scheduleEntries: [entry], completions: [] };
    const screen = screenHarness('src/app/(tabs)/index.tsx', { platform, database: h.f.database, snapshot: () => snapshot });
    assert.equal(screen.nodes().filter(node => node.props.accessibilityRole === 'checkbox').length, 1);
    const overlay = projectV2PrivateTasks({ ownerUserId: 'owner', snapshot, today, timeZone: 'Asia/Tokyo' }, 'owner', { from: today, through: range.through });
    const model = { viewerUserId: 'owner', plan: { chores: [], history: [], range: { ...range, asOfDate: today } } };
    assert.equal(overlay.home.length, 1);
    assert.deepEqual(v2HomeUpcomingRows(model, { byDate: new Map() }, overlay, range, 'heavy'), []);
    const shared = { subject: { id: 'shared-current' }, date: '2026-11-11' };
    assert.deepEqual(v2HomeUpcomingRows(model, { byDate: new Map([[today, [shared]], ['2026-11-11', [shared]]]) }, undefined, range, 'heavy'), []);
    screen.unmount();
  } finally { h.f.connection.close(); }
});

test('personal home keeps a completed occurrence on its saved day and preserves separate later cycles with the same name', async () => {
  const h = await input();
  try {
    const next = { ...h.entry, id: 'next-occurrence', cycleBaseDate: '2026-11-15', suggestedDate: '2026-11-15', windowStart: '2026-11-15', windowEnd: '2026-11-15' };
    const result = homeUpcomingTasks([h.entry, next], [h.completion], range.from, range.through, [h.chore]);
    assert.deepEqual(result.map(row => [row.suggestedDate, row.completed]), [['2026-11-11', true], ['2026-11-15', false]]);
    assert.equal(new Set(result.map(row => row.id)).size, 2);
  } finally { h.f.connection.close(); }
});

test('personal home shows one row when a precompleted round and the next round share a recommendation without deleting either round', async () => {
  const h = await input();
  try {
    const next = { ...h.entry, id: 'real-next-round', cycleBaseDate: '2026-11-13', suggestedDate: '2026-11-11', windowStart: '2026-11-11', windowEnd: '2026-11-15' };
    const entries = [h.entry, next]; const records = [h.completion]; const before = JSON.stringify([entries, records]);
    const result = homeUpcomingTasks(entries, records, range.from, range.through, [h.chore]);
    assert.equal(result.length, 1); assert.equal(result[0].completion.id, h.completion.id);
    const undone = homeUpcomingTasks(entries, [{ ...h.completion, outcome: 'incomplete' }], range.from, range.through, [h.chore]);
    const onOriginalDay = undone.filter(row => row.suggestedDate === h.completion.scheduledDate);
    assert.equal(onOriginalDay.length, 1); assert.equal(onOriginalDay[0].entry.id, next.id); assert.equal(onOriginalDay[0].completed, false);
    assert.equal(JSON.stringify([entries, records]), before);
  } finally { h.f.connection.close(); }
});


for (const platform of ['ios', 'android']) test(`${platform} Home shows the matched work day and the recording form uses that same owner day`, async t => {
  const h = await input();
  t.after(() => h.f.connection.close());
  const entry = { ...h.entry, suggestedDate: today, windowStart: '2026-11-06', windowEnd: '2026-11-12' };
  const record = { ...h.completion, scheduledDate: today, scheduledWindowStart: entry.windowStart, scheduledWindowEnd: entry.windowEnd,
    completedAt: '2026-11-09T01:00:00Z', completedLocalDate: undefined };
  const unrelated = { ...record, id: 'earlier-record', completedLocalDate: '2026-10-01', scheduleEntryId: 'another-round',
    scheduledDate: '2026-10-01', scheduledWindowStart: '2026-10-01', scheduledWindowEnd: '2026-10-01' };
  let snapshot = { ...h.snapshot, timeZone: 'America/Los_Angeles', scheduleEntries: [entry], completions: [unrelated, record] };
  const home = screenHarness('src/app/(tabs)/index.tsx', { platform, database: h.f.database, snapshot: () => snapshot });
  t.after(() => home.unmount());
  assert.match(home.text(), /11\/8に完了/u);
  assert.doesNotMatch(home.text(), /10\/1に完了/u);
  assert.match(home.text(), /実施目安 11\/6–11\/12/u);
  assert.match(home.button(`${h.chore.name}の説明を開く`).props.accessibilityHint, /11\/8に完了/u);
  assert.match(home.button(`${h.chore.name}の説明を開く`).props.accessibilityHint, /実施目安は11月6日〜11月12日です/u);
  let androidPicker;
  const form = screenHarness('src/app/record-chore.tsx', { platform, database: h.f.database, snapshot: () => snapshot,
    datePicker: options => { androidPicker = options; }, mocks: {
      '@/hooks/use-workspace': { useWorkspace: () => ({ ready: true }) },
      '@/features/sharing/v2-ui/workspace-data': { useWorkspaceDisplay: () => ({}) },
    } });
  t.after(() => form.unmount());
  form.nodes().find(node => node.type === 'TextInput').props.onChangeText(h.chore.name);
  await form.flush();
  const recordCheckbox = () => form.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === h.chore.name);
  assert.equal(recordCheckbox().props.accessibilityState.checked, false);
  await form.press('実施日を選択');
  const picker = platform === 'android' ? androidPicker : form.nodes().find(node => node.type === 'DateTimePicker').props;
  picker.onValueChange({ type: 'set' }, new Date('2026-11-08T12:00:00Z'));
  if (platform === 'ios') await form.press('実施日の選択を完了');
  await form.flush();
  assert.deepEqual(recordCheckbox().props.accessibilityState, { checked: true, disabled: true });
  assert.doesNotMatch(form.text(), /取り消す/u);
  const overlay = projectV2PrivateTasks({ ownerUserId: 'owner', snapshot, today, timeZone: snapshot.timeZone }, 'owner', { from: today, through: today });
  const props = { row: overlay.home[0], home: true, homeDate: today, busy: false, run: async fn => fn(), onOpen() {} };
  const mixed = screenHarness('src/features/sharing/v2-ui/private-task-card.tsx', { platform, exportName: 'V2PrivateTaskCard', props });
  t.after(() => mixed.unmount());
  assert.match(mixed.text(), /11\/8に完了/u);
  snapshot = { ...snapshot, completions: [{ ...record, completedLocalDate: today }] };
  await home.flush();
  assert.doesNotMatch(home.text(), /に完了/u);
});

test('shared Home uses an accepted visible work date or its retained day for that subject', t => {
  const { model } = homeReviewData('completed');
  const round = model.plan.occurrences.find(row => row.assigneeIds.includes(model.viewerUserId));
  const subject = round.subjects[0];
  const receipt = model.plan.history.find(record => subject.completionOperationIds.includes(record.operationId));
  receipt.performedAt = '2026-12-28T16:00:00Z';
  const pending = { ...receipt, operationId: 'unconfirmed', performedAt: '2026-12-26T12:00:00Z', performedTimeConfirmed: false };
  subject.pendingCompletionIds = [pending.operationId];
  model.plan.history = [pending, ...model.plan.history];
  const props = { model, round, subject, actions: {}, home: true, busy: false, run: async fn => fn(), onOpen() {} };
  const screen = screenHarness('src/features/sharing/v2-ui/round-card.tsx', { exportName: 'V2RoundCard', props });
  t.after(() => screen.unmount());
  assert.match(screen.text(), /12\/29に完了/u);
  model.viewerUserId = 'unrelated-viewer';
  model.plan.policy.showCompletionStatus = false;
  screen.render();
  assert.doesNotMatch(screen.text(), /12\/29に完了/u);
  model.viewerUserId = receipt.recorderUserId;
  model.plan.history = [];
  subject.completionOperationIds = [];
  subject.retainedCompletion = { checkpointId: 'checkpoint', recorderUserIds: [model.viewerUserId], completedDate: '2026-12-27' };
  screen.render();
  assert.match(screen.text(), /12\/27に完了/u);
});
