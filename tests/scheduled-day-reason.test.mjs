import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
import { openCalendarDay } from './helpers/calendar-ui.mjs';
import { fixture, seeds, now } from './helpers/sharing-v2-repository-fixture.mjs';
import { createV2GroupController } from '../src/features/sharing/v2/controller.ts';
import { personalDayReason, personalGuideDayReason, sharedGuideDayReason } from '../src/features/planner/scheduled-day-reason.ts';
const { completeFirstSetup, initializeLocalDatabase, loadPlannerSnapshot } = await import('../src/platform/storage/repository.ts');
import { readAdaptivePersonalInside } from '../src/platform/storage/adaptive-personal-chores.ts';
import { formatJapaneseDate } from '../src/domain/scheduling/local-date.ts';

test('day explanations distinguish a selected working slot, a baseline fallback and a date explicitly set for this round', () => {
  const day = '2026-12-03';
  const plan = { id: 'a', originalBaseDate: day, recommendedDate: day, fallback: false, slot: { start: 0, end: 900_000 } };
  assert.match(personalDayReason(plan).text, /12月3日.*15分/u);
  assert.match(personalDayReason({ ...plan, fallback: true, slot: null }).text, /基準日/u);
  assert.match(personalDayReason({ ...plan, manualDate: day }).text, /指定/u);
  assert.equal(personalDayReason({ ...plan, slot: null }), undefined);
  assert.equal(personalDayReason({ ...plan, manualDate: '2026-12-04' }), undefined);
  assert.equal(personalDayReason({ ...plan, manualTime: true }), undefined);
  assert.equal(personalGuideDayReason(personalDayReason(plan), 'a', '2026-12-04'), undefined);
  assert.equal(personalGuideDayReason(personalDayReason(plan), 'obsolete', day), undefined);
});

test('a shared date instruction is explained only for its own matching pending subject and day', () => {
  const date = '2026-12-03';
  const subject = { id: 'assigned-one', subjectUserId: 'person', suggestedDate: date, formalDate: { kind: 'manual', mode: 'day' },
    requestReviewIds: [], pendingCompletionIds: [], completed: false };
  const round = { choreId: 'chore', activeInPeriod: true, assigneeIds: [], subjects: [subject] };
  const schedule = { scheduleId: subject.id, scheduleDate: date };
  const explain = (overrides = {}, args = schedule, viewer = 'person') => sharedGuideDayReason([{ ...round, subjects: [{ ...subject, ...overrides }] }], viewer, 'chore', args);
  assert.match(explain(), /共有の実施日が12月3日に指定/u);
  assert.equal(explain({ completed: true }), undefined);
  assert.equal(explain({ formalDate: { kind: 'manual', mode: 'deadline' } }), undefined);
  assert.equal(explain({ formalDate: { kind: 'automatic' } }), undefined);
  assert.equal(explain({ requestReviewIds: ['pending'] }), undefined);
  assert.equal(explain({}, { ...schedule, scheduleDate: '2026-12-04' }), undefined);
  assert.equal(explain({}, schedule, 'another-person'), undefined);
});

test('Home and Calendar open the same saved round explanation while library and stale links omit it', async t => {
  const platform = process.env.HOUSEWORK_TEST_PLATFORM === 'android' ? 'android' : 'ios';
  const today = '2026-12-03';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(today + 'T00:00:00Z') });
  const h = createDatabase();
  t.after(() => h.connection.close());
  await initializeLocalDatabase(h.database);
  const catalog = await loadPlannerSnapshot(h.database, today);
  const chore = catalog.chores.find(item => item.personalRecipeId && item.personalSchedulingKind !== 'seasonal' && !item.requiresCycleSelection && item.estimatedMinutes > 0);
  assert.ok(chore);
  await completeFirstSetup(h.database, { frequencyMode: 'balanced', restDays: [], enabledChoreIds: [chore.id], previousDates: {}, weatherLocation: null });
  const first = await loadPlannerSnapshot(h.database, today);
  const scheduledDate = first.scheduleEntries.find(item => item.choreId === chore.id).suggestedDate;
  t.mock.timers.setTime(Date.parse(scheduledDate + 'T00:00:00Z'));
  const snapshot = await loadPlannerSnapshot(h.database, scheduledDate);
  const { plan } = await readAdaptivePersonalInside(h.database, chore.id);
  assert.equal(plan.recommendedDate, scheduledDate);
  assert.ok(plan.slot && !plan.fallback && !plan.manualDate);
  const reasonText = personalDayReason(plan).text;
  assert.ok(reasonText.includes(formatJapaneseDate(scheduledDate)));
  const routes = [];
  const options = { platform, database: h.database, snapshot: () => snapshot, navigate: (_method, route) => routes.push(route) };
  const home = screenHarness('src/app/(tabs)/index.tsx', options);
  await home.press(chore.name + 'の説明を開く');
  const { pathname, params } = routes.pop();
  assert.equal(pathname, '/(tabs)/guide');
  assert.equal(params.returnTo, 'home');
  assert.equal(params.scheduleId, plan.id);
  assert.equal(params.scheduleDate, plan.recommendedDate);
  const guide = screenHarness('src/app/(tabs)/guide.tsx', { ...options, params });
  const checkDisclosure = async screen => {
    assert.equal(screen.button('日程の理由').props.accessibilityState.expanded, false);
    assert.ok(!screen.text().includes(reasonText));
    await screen.press('日程の理由');
    assert.ok(screen.text().includes(reasonText));
    await screen.press('日程の理由');
    assert.ok(!screen.text().includes(reasonText));
  };
  await checkDisclosure(guide);
  guide.unmount();
  home.unmount();
  for (const changed of [{ returnTo: undefined }, { scheduleId: 'completed-round' }, { scheduleDate: '2027-01-01' }]) {
    const other = screenHarness('src/app/(tabs)/guide.tsx', { ...options, params: { ...params, ...changed } });
    assert.ok(!other.nodes().some(node => node.props.accessibilityLabel === '日程の理由'));
    other.unmount();
  }

  const calendar = screenHarness('src/app/(tabs)/explore.tsx', options);
  await openCalendarDay(calendar, scheduledDate);
  await calendar.press(chore.name + 'の予定日を変更');
  const edit = routes.pop();
  assert.equal(edit.pathname, '/calendar-chore-date');
  assert.deepEqual(edit.params, { choreId: chore.id, entryId: plan.id });
  let androidPicker;
  const sheet = screenHarness('src/app/calendar-chore-date.tsx', {
    platform, datePicker: value => { androidPicker = value; },
    effectDependencies: true, effect: callback => callback(), mocks: {
      'expo-router': { router: { back() {} }, Stack: { Screen: 'StackScreen' }, useLocalSearchParams: () => edit.params },
      '../../hooks/use-planner-data': { usePlannerData: () => ({ database: h.database, snapshot, refresh() {} }) },
    },
  });
  for (let i = 0; i < 12; i++) await sheet.flush();
  await checkDisclosure(sheet);
  if (platform === 'android') await sheet.press('今回の予定日を選択');
  const picker = platform === 'android' ? androidPicker : sheet.nodes().find(node => node.type === 'DateTimePicker')?.props;
  assert.ok(picker, 'the date editor must open its platform date picker');
  await picker.onValueChange({ type: 'set' }, new Date('2027-01-01T00:00:00Z'));
  await sheet.flush();
  assert.ok(!sheet.nodes().some(node => node.props.accessibilityLabel === '日程の理由'));
  sheet.unmount();
  calendar.unmount();
});

test('the shared home guide and calendar editor explain the applicable date instruction without publishing edits', async t => {
  const { device } = await fixture();
  const d = await device();
  t.after(() => d.connection.close());
  await d.repository.commit(seeds());
  const controller = createV2GroupController(d.repository, { now, makeId: () => 'review-date', sync: async () => {} });
  const anchorDate = '2026-10-27';
  const date = '2026-10-29';
  await controller.actions.changeDate({ choreId: 'floor', anchorDate, ruleVersion: 1, subjectUserId: null },
    { mode: 'day', target: { precision: 'date', date } });
  const range = { from: '2026-10-01', through: '2026-10-31', asOfDate: anchorDate };
  const model = await controller.readModel(range);
  const round = model.plan.occurrences.find(row => row.choreId === 'floor' && row.anchorDate === anchorDate);
  const subject = round.subjects[0];
  const schedule = { scheduleId: subject.id, scheduleDate: date };
  const reasonText = sharedGuideDayReason(model.plan.occurrences, model.viewerUserId, round.choreId, schedule);
  assert.ok(reasonText);
  const props = { model, round, subject, home: true, busy: false, actions: controller.actions, run: async work => work() };
  let opened;
  const home = screenHarness('src/features/sharing/v2-ui/round-card.tsx', { exportName: 'V2RoundCard', props: {
    ...props, onOpen: value => { opened = value; },
  } });
  await home.press('床を掃除するの説明を開く');
  assert.deepEqual(opened, schedule);
  const guide = screenHarness('src/features/sharing/v2-ui/chore-book.tsx', { exportName: 'V2ChoreBook', props: {
    ...props, source: 'shared', selectedId: round.choreId, schedule: opened, onBack() {}, onConfiguration() {}, groupName: 'テスト用',
  } });
  await guide.press('日程の理由');
  assert.ok(guide.text().includes(reasonText));

  let toEdit;
  const calendar = screenHarness('src/features/sharing/v2-ui/calendar.tsx', { exportName: 'V2Calendar', props: {
    ...props, month: range.from, selectedDate: date, onMonth() {}, onSelectDate() {}, onDate: (...args) => { toEdit = args; }, onRound() {},
  } });
  await openCalendarDay(calendar, date);
  await calendar.press('床を掃除するの予定日を変更');
  assert.deepEqual(toEdit, [round.id, subject.id, date, anchorDate]);
  const editor = screenHarness('src/features/sharing/v2-ui/date-form.tsx', { exportName: 'V2DateForm', props: { ...props, initialDate: toEdit[2] } });
  await editor.press('日程の理由');
  assert.ok(editor.text().includes(reasonText));
  for (const surface of [home, guide, calendar, editor]) surface.unmount();
  assert.equal((await controller.readModel(range)).plan.planHash, model.plan.planHash);
});
