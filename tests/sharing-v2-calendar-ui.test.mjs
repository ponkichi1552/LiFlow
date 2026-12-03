import { openCalendarDay, scrollCalendarToDate } from './helpers/calendar-ui.mjs';
import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { fixture, seeds, now, draft, groupId } from './helpers/sharing-v2-repository-fixture.mjs';
import { createV2GroupController } from '../src/features/sharing/v2/controller.ts';
import { createV2ScreenSession } from '../src/features/sharing/v2-ui/screen-session.ts';
import { v2CalendarMonth, v2CalendarProjection } from '../src/features/sharing/v2-ui/calendar-projection.ts';
import { buildV2PersonalPlan } from '../src/features/sharing/v2/personal-plan.ts';
import { sharedLocalDate } from '../src/features/sharing/group-clock.ts';

async function setup(platform = 'ios', anchorDate = '2026-10-27', hideStatus = false) {
  const f = await fixture(); const d = await f.device(); let id = 0; const initial = seeds();
  if (hideStatus) initial[0].payload.configuration.showCompletionStatus = false;
  Object.assign(initial[3].payload.configuration, { anchorDate, intervalDays: 30 }); await d.repository.commit(initial);
  const controller = createV2GroupController(d.repository, { makeId: () => `calendar-ui-${++id}`, now, sync: async () => {} });
  const grid = v2CalendarMonth('2026-10-27'); const range = { from: grid.from, through: grid.through, asOfDate: '2026-10-27' };
  const navigation = [];
  const props = { model: await controller.readModel(range), month: grid.month, selectedDate: anchorDate, busy: false, actions: controller.actions,
    onRound: (...args) => navigation.push(args), onSelectDate: (date) => { props.selectedDate = date; }, onMonth: () => {},
    run: async (work) => { await work(); props.model = await controller.readModel(range); } };
  const screen = screenHarness('src/features/sharing/v2-ui/calendar.tsx', { exportName: 'V2Calendar', props, platform });
  await openCalendarDay(screen, anchorDate);
  return { ...f, d, controller, props, screen, navigation, close: () => d.connection.close() };
}

test('shared timed chore opens its displayed date while retaining the clicked recurrence anchor', async () => {
  const f = await fixture(); const d = await f.device();
  try {
    await d.repository.commit(seeds());
    const controller = createV2GroupController(d.repository, { makeId: () => 'shared-timed-click', now, sync: async () => {} });
    const ref = { choreId: 'floor', anchorDate: '2026-10-27', ruleVersion: 1, subjectUserId: null };
    await controller.actions.changeDate(ref, { mode: 'fixed', target: { precision: 'interval', start: '2026-10-29T01:15:00.000Z', end: '2026-10-29T01:45:00.000Z' } });
    const range = { from: '2026-10-01', through: '2026-10-31', asOfDate: '2026-10-27' };
    const model = await controller.readModel(range); let calendarProps; const opened = [];
    const screen = screenHarness('src/features/sharing/v2-ui/calendar.tsx', { exportName: 'V2Calendar', navigate: (_name, value) => opened.push(value), props: {
      model, month: '2026-10-01', selectedDate: '2026-10-27', busy: false, actions: controller.actions, run: async work => work(),
      onMonth() {}, onSelectDate() {}, onRound: () => assert.fail('a timed date edit must not open the chore round'),
      onDate: (...args) => opened.push(args),
    }, mocks: { '../../calendar/planner-calendar': { PlannerCalendar: props => { calendarProps = props; return null; } } } });
    try {
      const round = model.plan.occurrences.find(row => row.choreId === 'floor' && row.anchorDate === ref.anchorDate); assert.ok(round);
      const subject = round.subjects[0]; const block = calendarProps.timedChores.find(row => row.id === subject.id); assert.ok(block);
      block.onOpen();
      assert.deepEqual(opened, [[round.id, subject.id, '2026-10-29', ref.anchorDate]]);
    } finally { screen.unmount(); }
  } finally { d.connection.close(); }
});

test('shared calendar retains every timed personal occurrence for a recurring chore', async () => {
  const f = await fixture(); const d = await f.device();
  try {
    await d.repository.commit(seeds());
    const controller = createV2GroupController(d.repository, { makeId: () => 'shared-personal-time', now, sync: async () => {} });
    const range = { from: '2026-10-01', through: '2026-10-31', asOfDate: '2026-10-27' };
    const model = await controller.readModel(range); let calendarProps; const opened = [];
    const chore = { id: 'repeating-personal', name: '繰り返しの時刻付き家事', householdId: 'local-household', load: 'light', enabled: true, archived: false };
    const row = (date, entryId) => ({ key: `personal:${date}:${entryId}`, entryId, source: 'personal', date, suggestedDate: date,
      revision: `${entryId}:1`, ownerUserId: model.viewerUserId, householdId: 'local-household', graceDays: 0, chore, completed: false,
      windowStart: date, windowEnd: date, calendarTime: { start: Date.parse(`${date}T01:00:00.000Z`), end: Date.parse(`${date}T01:20:00.000Z`) } });
    const overlay = { status: 'ready', ownerUserId: model.viewerUserId, householdId: 'local-household', timeZone: 'Asia/Tokyo', today: range.asOfDate,
      setupCompleted: true, range, generatedThrough: '2027-04-25', home: [], byDate: new Map([['2026-10-27', [row('2026-10-27', 'entry-one')]], ['2026-10-29', [row('2026-10-29', 'entry-two')]]]), counts: new Map(), dailyLoad: {} };
    const screen = screenHarness('src/features/sharing/v2-ui/calendar.tsx', { exportName: 'V2Calendar', navigate: (_name, value) => opened.push(value), props: {
      model, month: '2026-10-01', selectedDate: '2026-10-27', privateOverlay: overlay, busy: false, actions: controller.actions, run: async work => work(),
      onMonth() {}, onSelectDate() {}, onRound() {},
    }, mocks: { '../../calendar/planner-calendar': { PlannerCalendar: props => { calendarProps = props; return null; } } } });
    try {
      const blocks = calendarProps.timedChores.filter(row => row.name === chore.name);
      assert.equal(blocks.length, 2); assert.deepEqual(blocks.map(row => row.id).sort(), ['personal:entry-one', 'personal:entry-two']);
      blocks.forEach(row => row.onOpen());
      assert.deepEqual(opened.map(value => value.params.entryId).sort(), ['entry-one', 'entry-two']);
    } finally { screen.unmount(); }
  } finally { d.connection.close(); }
});

test('v2 calendar month cells use the minimum complete weeks and stay identical across device timezones', () => {
  const previous = process.env.TZ;
  try {
    for (const zone of ['UTC', 'Asia/Tokyo', 'America/Los_Angeles']) {
      process.env.TZ = zone;
      assert.equal(v2CalendarMonth('2026-02-15').cells.length, 28);
      assert.equal(v2CalendarMonth('2024-02-15').cells.length, 35);
      assert.ok(v2CalendarMonth('2024-02-15').cells.includes('2024-02-29'));
      const next = v2CalendarMonth('2026-12-28', 1); assert.equal(next.month, '2027-01-01'); assert.equal(next.cells.length, 42);
      assert.equal(v2CalendarMonth('2026-10-27').cells[0], '2026-09-27');
    }
  } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});

test('v2 calendar recommendation binding refuses another account, another group or an outdated common plan', async () => {
  const f = await setup();
  try {
    const model = f.props.model; const personal = buildV2PersonalPlan(model.plan, { viewerUserId: model.viewerUserId, now: now().getTime(),
      settings: { frequencyMode: 'balanced', restDays: [], loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 3 } } });
    for (const patch of [{ viewerUserId: 'member' }, { groupId: 'other' }, { commonPlanHash: 'outdated' }]) {
      assert.throws(() => v2CalendarProjection(model, { ...personal, ...patch }), /本人と現在の共有予定/);
    }
    assert.ok(v2CalendarProjection(model, personal).byDate.size > 0);
  } finally { f.close(); }
});

test('a pending shared completion undo keeps the clicked calendar day visible while its personal recommendation is being restored', async () => {
  const f = await setup('ios', '2026-10-25');
  try {
    const range = { from: '2026-10-01', through: '2026-10-31', asOfDate: '2026-10-27' };
    const ref = { choreId: 'floor', anchorDate: '2026-10-25', ruleVersion: 1, subjectUserId: null };
    let model = await f.controller.readModel(range);
    const personalFor = model => buildV2PersonalPlan(model.plan, { viewerUserId: model.viewerUserId, now: now().getTime(),
      settings: { frequencyMode: 'balanced', restDays: [], loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 3 } } });
    const first = model.plan.occurrences.find(round => round.anchorDate === ref.anchorDate).subjects[0];
    const personal = personalFor(model);
    personal.recommendations.find(value => value.subjectOccurrenceId === first.id).date = '2026-10-27';
    assert.equal(v2CalendarProjection(model, personal, undefined, true).byDate.get('2026-10-27').length, 1);
    await f.controller.actions.complete(ref); model = await f.controller.readModel(range);
    const settledPersonal = personalFor(model);
    const settledRecommendation = settledPersonal.recommendations.find(value => value.subjectOccurrenceId === first.id);
    assert.equal(settledRecommendation.state, 'completed');
    assert.equal(settledRecommendation.date, '2026-10-25', 'completed work falls back to its common suggestion');
    const saved = JSON.stringify(model);
    const pendingUndo = v2CalendarProjection(model, settledPersonal, new Map([[`shared:${first.id}`, false]]), true);
    const restored = pendingUndo.byDate.get('2026-10-27')?.find(value => value.id === first.id);
    assert.ok(restored, 'the pending undo must not temporarily move this row back to the old common suggestion');
    assert.equal(restored.completed, false); assert.equal(restored.completedDate, undefined);
    assert.equal(JSON.stringify(model), saved, 'placement feedback never edits the signed common plan or history');
    const commonUndo = v2CalendarProjection(model, undefined, new Map([[`shared:${first.id}`, false]]), true);
    assert.ok(commonUndo.byDate.get('2026-10-25')?.some(value => value.id === first.id),
      'without a personal recommendation to restore, undo returns directly to the unchanged common suggestion');
    const retained = structuredClone(model); retained.plan.history = [];
    retained.plan.occurrences.find(round => round.anchorDate === ref.anchorDate).subjects[0].retainedCompletion = {
      completedDate: '2026-10-27', recorderUserIds: [model.viewerUserId],
    };
    assert.equal(v2CalendarProjection(retained, settledPersonal, new Map([[`shared:${first.id}`, false]]), true)
      .byDate.get('2026-10-27')?.find(value => value.id === first.id)?.completed, false,
      'a compacted completion keeps the same temporary placement without requiring deleted raw history');
  } finally { f.close(); }
});

test('a pending expired shared undo returns directly to its execution window without a temporary row on today', async () => {
  const f = await setup('ios', '2026-10-24');
  try {
    const range = { from: '2026-10-01', through: '2026-10-31', asOfDate: '2026-10-27' };
    const ref = { choreId: 'floor', anchorDate: '2026-10-24', ruleVersion: 1, subjectUserId: null };
    await f.controller.actions.complete(ref);
    const model = await f.controller.readModel(range);
    const subject = model.plan.occurrences.find(round => round.anchorDate === ref.anchorDate).subjects[0];
    const personal = buildV2PersonalPlan(model.plan, { viewerUserId: model.viewerUserId, now: now().getTime(),
      settings: { frequencyMode: 'balanced', restDays: [], loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 3 } } });
    assert.equal(subject.executionWindowEnd, '2026-10-26');
    const saved = JSON.stringify(model);
    for (const source of [model, (() => {
      const retained = structuredClone(model); retained.plan.history = [];
      retained.plan.occurrences.find(round => round.anchorDate === ref.anchorDate).subjects[0].retainedCompletion = {
        completedDate: range.asOfDate, recorderUserIds: [model.viewerUserId],
      };
      return retained;
    })()]) {
      const projection = v2CalendarProjection(source, personal, new Map([[`shared:${subject.id}`, false]]));
      assert.equal(projection.byDate.get(range.asOfDate)?.some(row => row.id === subject.id) ?? false, false);
      assert.equal(projection.byDate.get('2026-10-26')?.find(row => row.id === subject.id)?.completed, false);
    }
    assert.equal(JSON.stringify(model), saved);
  } finally { f.close(); }
});

test('v2 calendar never applies the viewers private recommendation to another assigned member', async () => {
  const f = await setup();
  try {
    await f.controller.actions.assign({ choreId: 'floor', anchorDate: '2026-10-27', ruleVersion: 1, subjectUserId: null }, ['member'], 'this', false);
    const model = await f.controller.readModel({ from: '2026-10-01', through: '2026-10-31', asOfDate: '2026-10-27' });
    const personal = buildV2PersonalPlan(model.plan, { viewerUserId: 'owner', now: now().getTime(),
      settings: { frequencyMode: 'balanced', restDays: [], loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 3 } } });
    const candidate = personal.recommendations.find((entry) => entry.date === '2026-10-27'); assert.ok(candidate);
    candidate.date = '2026-10-28'; const before = JSON.stringify(model.plan);
    const projection = v2CalendarProjection(model, personal);
    assert.ok(projection.byDate.get('2026-10-27')?.some((entry) => entry.id === candidate.subjectOccurrenceId));
    const inPeriod = projection.byDate.get('2026-10-28')?.find(entry => entry.id === candidate.subjectOccurrenceId);
    assert.ok(inPeriod, 'calendar counts every day inside the execution period');
    assert.equal(inPeriod.recommendation, undefined); assert.equal(inPeriod.date, '2026-10-27');
    assert.equal(JSON.stringify(model.plan), before);
  } finally { f.close(); }
});

test('v2 model clock ranges use the timezone from the same authenticated read instead of a prior device-zone read', async () => {
  const f = await setup();
  try {
    await f.d.repository.commit([draft('clock-zone', 'settings', 'settings', { timeZone: 'America/New_York' })]);
    const model = await f.controller.readModel(({ timeZone }) => {
      const date = sharedLocalDate(now(), timeZone);
      return { from: date, through: date, asOfDate: date };
    });
    assert.equal(model.plan.timeZone, 'America/New_York'); assert.equal(model.plan.range.asOfDate, '2026-10-26');
  } finally { f.close(); }
});

test('v2 calendar markers follow shared-card visibility and cannot reveal another assignees hidden completion state', async () => {
  const f = await setup('ios', '2026-10-27', true); const range = { from: '2026-10-01', through: '2026-10-31', asOfDate: '2026-10-27' };
  try {
    const ref = { choreId: 'floor', anchorDate: '2026-10-27', ruleVersion: 1, subjectUserId: null };
    let model = await f.controller.readModel(range);
    assert.equal(v2CalendarProjection({ ...model, viewerUserId: 'member' }).counts.get(ref.anchorDate), 1, 'an unassigned common round is visible to all members');
    await f.controller.actions.assign(ref, ['owner'], 'this', false); model = await f.controller.readModel(range);
    assert.equal(v2CalendarProjection({ ...model, viewerUserId: 'member' }).counts.get(ref.anchorDate) ?? 0, 0);
    await f.controller.actions.complete(ref); model = await f.controller.readModel(range);
    assert.equal(model.plan.occurrences[0].completed, true);
    assert.equal(v2CalendarProjection({ ...model, viewerUserId: 'member' }).counts.get(ref.anchorDate) ?? 0, 0);
    assert.equal(v2CalendarProjection({ ...model, viewerUserId: 'member' }, undefined,
      new Map([[`shared:${model.plan.occurrences[0].subjects[0].id}`, false]])).counts.get(ref.anchorDate) ?? 0, 0);
    f.props.model = { ...model, viewerUserId: 'member' };
    f.screen.render();
    await f.screen.press('月表示に戻る');
    await scrollCalendarToDate(f.screen, ref.anchorDate);
    await f.screen.press('2026年10月27日の家事一覧');
    for (const values of [new Map(), new Map([[`shared:${model.plan.occurrences[0].subjects[0].id}`, false]])]) {
      f.props.feedback = { values, run: async () => {} };
      f.screen.render();
      const modal = f.screen.nodes().find(node => node.type === 'Modal' && node.props.transparent);
      const rows = f.screen.nodes([modal]).filter(node => node.props.accessible);
      assert.deepEqual(rows.map(node => node.props.accessibilityLabel), ['床を掃除する']);
      assert.doesNotMatch(f.screen.text(), /未完了|完了/u);
    }
  } finally { f.close(); }
});

for (const platform of ['ios', 'android']) {
  test(`${platform} v2 calendar reflects completion feedback immediately without changing stored state or shifting the loaded header`, async () => {
    const f = await setup(platform);
    try {
      const subject = f.props.model.plan.occurrences[0].subjects[0]; const key = `shared:${subject.id}`;
      const before = JSON.stringify(f.props.model);
      f.props.feedback = { values: new Map([[key, true]]), run: async () => {} }; f.props.busy = true; f.screen.render();
      assert.ok(f.screen.nodes().some(node => node.props.accessibilityLabel === '2026年10月27日、確認できる未完了の共有家事0件'));
      assert.match(f.screen.button('床を掃除するの説明を開く').props.accessibilityValue?.text, /^完了済み(?:、|$)/u);
      assert.ok(!f.screen.nodes().some(node => node.props.accessibilityRole === 'checkbox'));
      assert.equal(f.screen.text().includes('共有予定を読み込んでいます…'), false);
      assert.equal(JSON.stringify(f.props.model), before);
      f.props.feedback.values.clear(); f.screen.render();
      assert.ok(f.screen.nodes().some(node => node.props.accessibilityLabel === '2026年10月27日、確認できる未完了の共有家事1件'));
      await f.controller.actions.complete({ choreId: 'floor', anchorDate: '2026-10-27', ruleVersion: 1, subjectUserId: null });
      f.props.model = await f.controller.readModel({ from: '2026-09-27', through: '2026-10-31', asOfDate: '2026-10-27' });
      f.props.feedback.values.set(key, false); f.screen.render();
      assert.ok(f.screen.nodes().some(node => node.props.accessibilityLabel === '2026年10月27日、確認できる未完了の共有家事1件'));
      assert.equal(f.props.model.plan.occurrences[0].subjects[0].completed, true);
    } finally { f.close(); }
  });
  test(`${platform} calendar mutations keep the visible cards and known counts without exposing completion actions`, async () => {
    const f = await setup(platform);
    try {
      const actions = () => f.screen.nodes().filter(node => node.props.accessibilityRole === 'button'
        && /の(?:説明を開く|予定日を変更)$/u.test(node.props.accessibilityLabel ?? '')).map(node => node.props.accessibilityLabel);
      const before = actions();
      assert.ok(before.includes('床を掃除するの説明を開く'));
      f.props.busy = true; f.screen.render();
      assert.deepEqual(actions(), before);
      assert.ok(f.screen.nodes().some((node) => node.props.accessibilityLabel === '2026年10月27日、確認できる未完了の共有家事1件'));
      assert.ok(!f.screen.nodes().some(node => node.props.accessibilityRole === 'checkbox'));
      assert.equal(f.props.model.plan.history.length, 0);
    } finally { f.close(); }
  });
  test(`${platform} home completion updates the v2 calendar count and completed state without adding calendar completion controls`, async () => {
    const f = await setup(platform);
    try {
      const day = f.screen.nodes().find((node) => node.props.accessibilityLabel === '2026年10月27日、確認できる未完了の共有家事1件'); assert.ok(day);
      const before = f.props.model.plan.sourceHash;
      assert.ok(!f.screen.nodes().some(node => node.props.accessibilityRole === 'checkbox'));
      const round = f.props.model.plan.occurrences[0];
      const home = screenHarness('src/features/sharing/v2-ui/round-card.tsx', { platform, exportName: 'V2RoundCard', props: {
        model: f.props.model, round, subject: round.subjects[0], actions: f.props.actions, busy: false, run: f.props.run, home: true, onOpen: () => {},
      } });
      try {
        const checkbox = home.nodes().find(node => node.props.accessibilityRole === 'checkbox');
        assert.ok(checkbox, 'home keeps its existing completion control');
        await checkbox.props.onPress(); await home.flush(); await f.screen.flush();
      } finally { home.unmount(); }
      assert.ok(f.screen.nodes().some((node) => node.props.accessibilityLabel === '2026年10月27日、確認できる未完了の共有家事0件'));
      assert.ok(!f.screen.nodes().some(node => node.props.accessibilityRole === 'checkbox'));
      assert.match(f.screen.button('床を掃除するの説明を開く').props.accessibilityValue?.text, /^完了済み(?:、|$)/u);
      assert.notEqual(f.props.model.plan.sourceHash, before); assert.equal(f.props.model.plan.history.length, 1);
    } finally { f.close(); }
  });
  test(`${platform} v2 calendar retains the oldest pending round beyond five days and opens its real group identity`, async () => {
    const f = await setup(platform, '2026-10-12');
    try {
      const round = f.props.model.plan.occurrences.find((entry) => entry.anchorDate === '2026-10-12');
      assert.equal(round.subjects[0].showExpiredOnHome, true);
      await f.screen.press('床を掃除するの説明を開く'); assert.deepEqual(f.navigation, [[round.id, round.subjects[0].id, '2026-10-12']]);
      assert.equal(f.props.model.plan.history.length, 0);
    } finally { f.close(); }
  });
  test(`${platform} v2 unloaded calendar months show a retry state rather than falsely claiming an empty day`, async () => {
    const f = await setup(platform);
    try {
      let reloaded;
      f.props.onSelectDate = date => { f.props.selectedDate = date; f.props.month = v2CalendarMonth(date).month; };
      f.props.onReloadMonth = month => { reloaded = month; };
      f.screen.render();
      await openCalendarDay(f.screen, '2026-12-01');
      assert.ok(f.screen.text().includes('共有予定を一部表示できません'));
      assert.equal(f.screen.text().includes('この日の共有家事はありません'), false);
      assert.ok(f.screen.nodes().some((node) => node.props.accessibilityLabel === '2026年12月1日、予定は未取得'));
      assert.equal(f.screen.button('この月を再読込').props.disabled, false);
      await f.screen.press('この月を再読込'); assert.equal(reloaded, '2026-12-01');
    } finally { f.close(); }
  });
}

for (const platform of ['ios', 'android']) test(`${platform} a shared monthly waste rule outside loaded exception coverage stays internally unknown until that month is read`, async t => {
  const f = await setup(platform); t.after(() => f.close());
  await f.controller.actions.addWasteSchedule({ label: '粗大ごみ', recurrence: 'monthly', collectionWeekdays: [], monthlyDay: 15 });
  const far = { from: '2027-03-01', through: '2027-03-31', asOfDate: '2026-10-27' };
  let loaded = await f.controller.readModel(far, { waste: true });
  await f.controller.actions.setWasteOccurrenceHidden(loaded.waste.occurrences[0].selection, true);
  const partial = await f.controller.readModel({ from: '2026-10-01', through: '2026-10-31', asOfDate: '2026-10-27' }, { waste: true });
  assert.equal(partial.waste.schedules.length, 1); assert.equal(partial.waste.hiddenKeys.length, 0);
  assert.equal(partial.waste.calendarPolicy, undefined, 'a non-calendar partial model does not claim complete exception coverage');
  assert.ok(partial.waste.range.through < '2027-03-15');
  assert.equal(partial.waste.occurrences.some(entry => entry.occurrence.date === '2027-03-15'), false);
  const props = { ...f.props, model: partial, selectedDate: '2027-03-15', month: '2027-03-01' };
  const screen = screenHarness('src/features/sharing/v2-ui/calendar.tsx', { exportName: 'V2Calendar', props, platform });
  await scrollCalendarToDate(screen, '2027-03-15');
  const day = () => screen.nodes().find(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.startsWith('2027年3月15日'));
  assert.doesNotMatch(day().props.accessibilityLabel, /収集未取得|粗大/);
  assert.doesNotMatch(screen.text(), /収集未取得/);
  screen.render();
  assert.doesNotMatch(day().props.accessibilityLabel, /収集未取得|粗大/, 'an unavailable refresh cannot replace internal unknown with a guessed mark');
  loaded = await f.controller.readModel(far, { waste: true }); props.model = loaded; screen.render();
  assert.equal(loaded.waste.occurrences.find(entry => entry.occurrence.date === '2027-03-15').hidden, true);
  assert.doesNotMatch(day().props.accessibilityLabel, /収集未取得|粗大/);
  await f.controller.actions.setWasteOccurrenceHidden(loaded.waste.occurrences[0].selection, false);
  props.model = await f.controller.readModel(far, { waste: true }); screen.render();
  assert.match(day().props.accessibilityLabel, /粗大/);
});

test('a shared calendar projects distant waste and its hidden state from complete authenticated policy without another read', async () => {
  const f = await setup();
  try {
    await f.controller.actions.addWasteSchedule({ label: '粗大ごみ', recurrence: 'monthly', collectionWeekdays: [], monthlyDay: 15 });
    const far = { from: '2027-03-01', through: '2027-03-31', asOfDate: '2026-10-27' };
    let loaded = await f.controller.readModel(far, { waste: true });
    const distant = loaded.waste.occurrences.find(entry => entry.occurrence.date === '2027-03-15'); assert.ok(distant);
    await f.controller.actions.setWasteOccurrenceHidden(distant.selection, true);

    const calendarSession = createV2ScreenSession({ controller: f.controller, groupId, userId: 'owner', now,
      readPreferences: () => ({ ownerUserId: 'owner', settings: { frequencyMode: 'balanced', restDays: [], loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 3 } } }) });
    const readCalendar = () => calendarSession.readModel({ calendarMonth: 'current', waste: true });
    let calendar = await readCalendar();
    assert.equal(calendar.waste.calendarPolicy.complete, true);
    assert.ok(calendar.waste.range.through < '2027-03-15', 'the waste snapshot does not extend recurrence or chore generation through the distant month');
    assert.ok(!calendar.waste.occurrences.some(entry => entry.occurrence.date === '2027-03-15'), 'the existing bounded preview stays bounded');
    assert.deepEqual(calendar.waste.calendarPolicy.exceptions.filter(entry => entry.key === `${distant.selection.scheduleId}:2027-03-15`).map(entry => entry.hidden), [true]);

    const requested = []; f.props.onMonth = month => requested.push(month); f.props.model = calendar; f.screen.render();
    await scrollCalendarToDate(f.screen, '2026-10-15');
    const activeDay = () => f.screen.nodes().find(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.startsWith('2026年10月15日'));
    assert.match(activeDay().props.accessibilityLabel, /粗大ごみ/);
    const activeOccurrence = calendar.waste.occurrences.find(entry => entry.occurrence.date === '2026-10-15'); assert.ok(activeOccurrence);
    await f.controller.actions.setWasteOccurrenceHidden(activeOccurrence.selection, true);
    calendar = await readCalendar(); f.props.model = calendar; f.screen.render();
    await scrollCalendarToDate(f.screen, '2026-10-15');
    assert.doesNotMatch(activeDay().props.accessibilityLabel, /粗大ごみ/);
    await f.controller.actions.setWasteOccurrenceHidden(calendar.waste.occurrences.find(entry => entry.occurrence.date === '2026-10-15').selection, false);
    calendar = await readCalendar(); f.props.model = calendar; f.screen.render();
    await scrollCalendarToDate(f.screen, '2026-10-15');
    assert.match(activeDay().props.accessibilityLabel, /粗大ごみ/);
    await scrollCalendarToDate(f.screen, '2027-03-15');
    const hiddenDay = () => f.screen.nodes().find(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.startsWith('2027年3月15日'));
    assert.doesNotMatch(hiddenDay().props.accessibilityLabel, /収集未取得|粗大ごみ/);
    assert.equal(requested.length, 0, 'scrolling beyond the Scheduler horizon does not request a month read');

    loaded = await f.controller.readModel(far, { waste: true });
    await f.controller.actions.setWasteOccurrenceHidden(loaded.waste.occurrences.find(entry => entry.occurrence.date === '2027-03-15').selection, false);
    calendar = await readCalendar();
    f.props.model = calendar; f.screen.render();
    await scrollCalendarToDate(f.screen, '2027-03-15');
    const restoredDay = () => f.screen.nodes().find(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.startsWith('2027年3月15日'));
    assert.match(restoredDay().props.accessibilityLabel, /粗大ごみ/);
    assert.doesNotMatch(restoredDay().props.accessibilityLabel, /収集未取得/);
    assert.equal(requested.length, 0);
  } finally { f.close(); }
});
