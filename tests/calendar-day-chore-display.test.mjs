import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { formatJapaneseDate } from '../src/domain/scheduling/local-date.ts';
import { createHideDayChoresStore, HIDE_DAY_CHORES_KEY } from '../src/features/calendar/display-preference-store.ts';
import { CALENDAR_HELP_SEEN_KEY } from '../src/features/calendar/help-store.ts';
import { newEventDraft } from '../src/features/calendar/events.ts';
import { createV2GroupController } from '../src/features/sharing/v2/controller.ts';
import { chorePolicyFromPreset } from '../src/features/sharing/v2/model.ts';
import { projectV2PrivateTasks } from '../src/features/sharing/v2-ui/private-overlay.ts';
import { fixture, now, seeds } from './helpers/sharing-v2-repository-fixture.mjs';
import { openCalendarDay, scrollCalendarToDate, selectCalendarView } from './helpers/calendar-ui.mjs';
import { screenHarness } from './helpers/screen-harness.mjs';

const day = '2026-10-27', zone = 'Asia/Tokyo', householdId = 'local-household';
const range = { from: '2026-10-01', through: '2026-11-30', asOfDate: day };
const hideLabel = '日表示で家事を隠す';
const dayTitle = formatJapaneseDate(day, { year: true });
const waste = { id: 'waste', householdId, label: '資源ごみ', recurrence: 'monthly', collectionWeekdays: [], monthlyDay: 27 };

function storage() {
  const values = new Map([[CALENDAR_HELP_SEEN_KEY, '1']]);
  return { getItemSync: key => values.get(key) ?? null, setItemSync: (key, value) => values.set(key, value) };
}
test('day chore hiding is opt-in, persists independently and keeps the accepted value on write failure', () => {
  const saved = storage();
  const state = createHideDayChoresStore(saved);
  assert.equal(state.getSnapshot(), false);
  saved.setItemSync(HIDE_DAY_CHORES_KEY, 'invalid');
  assert.equal(createHideDayChoresStore(saved).getSnapshot(), false);
  const observed = [];
  const unsubscribe = state.subscribe(() => observed.push(state.getSnapshot()));
  state.select(true);
  state.select(true);
  assert.equal(createHideDayChoresStore(saved).getSnapshot(), true);
  const write = saved.setItemSync;
  saved.setItemSync = () => { throw new Error('full'); };
  assert.throws(() => state.select(false), /full/);
  assert.equal(state.getSnapshot(), true);
  saved.setItemSync = write;
  state.select(false); unsubscribe();
  assert.deepEqual(observed, [true, false]);
  assert.equal(createHideDayChoresStore(saved).getSnapshot(), false);
});

function personalData() {
  const chore = (id, name, days) => ({ id, name, householdId, enabled: true, estimatedMinutes: 10, load: 'normal',
    frequencyDaysByMode: { frequent: days, balanced: days, relaxed: days }, windowRadiusDays: 0, instructions: [], tools: [], cautions: [] });
  const entry = (choreId, date) => ({ id: 'round-' + choreId, choreId, householdId, cycleBaseDate: date,
    suggestedDate: date, windowStart: date, windowEnd: date, status: 'scheduled', assignedMemberIds: [] });
  return { today: day, timeZone: zone, household: { id: householdId }, members: [], settings: { frequencyMode: 'balanced', setupCompleted: true },
    chores: [chore('timed', '個人の洗濯', 7), chore('done', '完了した掃除', 7), chore('annual', '年一回の手入れ', 365)],
    scheduleEntries: [{ ...entry('timed', day), calendarTime: { start: Date.parse(day + 'T01:00:00Z'), end: Date.parse(day + 'T01:15:00Z') } },
      entry('annual', '2025-10-27')],
    completions: [{ id: 'done-log', choreId: 'done', householdId, outcome: 'completed', completedLocalDate: day, completedAt: day + 'T01:20:00Z' }],
    wasteSchedules: [waste], hiddenWasteOccurrenceKeys: [] };
}
const local = {
  database: {}, loading: false, error: null,
  snapshot: { events: [
    { ...newEventDraft(day, zone), id: 'meeting', title: '作業会', startMinute: 900, endMinute: 930, revision: 1 },
    { ...newEventDraft(day, zone), id: 'allday', title: '記念日', allDay: true, revision: 1 },
  ], exceptions: [], categories: [], drafts: [] },
};

function textContent(node) {
  return typeof node === 'string' ? node : node.children.map(textContent).join('');
}
function checkbox(screen) {
  const row = screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === hideLabel);
  assert.ok(row); return row;
}
function assertHiddenDay(ui) {
  const announced = ui.nodes().map(node => [node.props.accessibilityLabel, node.props.accessibilityValue?.text].filter(Boolean).join(' ')).join(' ');
  assert.doesNotMatch(announced, /の家事を(?:開く|閉じる)|家事\s*\d|未完了\d|個人の洗濯|完了した掃除|年一回の手入れ|共用の換気/);
  assert.doesNotMatch(ui.text(), /個人の洗濯|完了した掃除|年一回の手入れ|共用の換気|次回の仮予定|家事\s*\d/);
  assert.equal(ui.nodes().some(node => node.props.testID === 'calendar-fixed-chores' || node.props.testID?.startsWith('calendar-chore-divider:')), false);
  ui.button('作業会を編集'); ui.button('記念日を編集');
  assert.match(ui.text() + announced, /資源ごみ/);
}

for (const platform of ['ios', 'android']) test(`${platform} calendar settings hide only day chores on personal and mixed shared calendars and search opens the visible result`, async t => {
  const personal = personalData();
  const original = structuredClone(personal);
  const saved = storage();
  const mocks = {
    'expo-sqlite/kv-store': { __esModule: true, default: saved },
    '@/features/calendar/use-local-calendar': { useLocalCalendar: () => local },
    '@/hooks/use-task-completion': { useTaskCompletion: () => ({ pending: new Set(), project: rows => rows, canToggle: () => false }) },
  };
  const settings = () => screenHarness('src/app/settings/calendar.tsx', { platform, mocks });
  const first = settings();
  assert.equal(checkbox(first).props.accessibilityState.checked, false);
  const openPersonal = () => screenHarness('src/app/(tabs)/explore.tsx', { platform, mocks, snapshot: () => personal });
  const before = openPersonal();
  await openCalendarDay(before, day);
  before.button('個人の洗濯を編集');
  assert.match(before.text(), /完了した掃除/); assert.match(before.text(), /年一回の手入れ/); assert.match(before.text(), /仮/);
  before.unmount();
  checkbox(first).props.onPress(); await first.flush();
  assert.equal(checkbox(first).props.accessibilityState.checked, true);
  first.unmount();
  const second = settings();
  t.after(() => second.unmount());
  assert.equal(checkbox(second).props.accessibilityState.checked, true);

  const device = await (await fixture()).device(); t.after(() => device.connection.close());
  await device.repository.commit(seeds());
  let sequence = 0;
  const controller = createV2GroupController(device.repository, { now, makeId: () => 'hide-test-' + ++sequence, sync: async () => {} });
  await controller.actions.addConfiguredChore('共用の換気', 1, chorePolicyFromPreset('common'), { once: true, startDate: day,
    calendarTiming: { allDay: false, startMinute: 720, endMinute: 735, endDayOffset: 0, timeZone: zone } });
  await controller.actions.addWasteSchedule({ label: waste.label, recurrence: 'monthly', collectionWeekdays: [], monthlyDay: 27 });
  const model = await controller.readModel(range, { waste: true });
  const overlay = projectV2PrivateTasks({ ownerUserId: model.viewerUserId, today: day, timeZone: zone, snapshot: personal }, model.viewerUserId, range);
  const sharedProps = { model: { ...model, plan: { ...model.plan, initialized: false } }, local, month: range.from, selectedDate: day,
    privateOverlay: overlay, busy: true, actions: controller.actions,
    run: async () => assert.fail('display changes must not write to the group'), onMonth() {}, onSelectDate() {}, onRound() {} };
  const shared = () => screenHarness('src/features/sharing/v2-ui/calendar.tsx', { exportName: 'V2Calendar', platform, mocks, props: sharedProps });
  const beforeGroup = device.state();
  for (const open of [openPersonal, shared]) {
    const ui = open();
    try {
      await scrollCalendarToDate(ui, day);
      assert.ok(ui.nodes().some(node => node.props.accessibilityLabel?.startsWith(dayTitle + '、') && node.props.accessibilityLabel.includes('家事')));
      if (open === shared) {
        await ui.press(dayTitle + 'の家事一覧');
        const pending = textContent(ui.nodes().find(node => node.type === 'Modal' && node.props.transparent));
        assert.match(pending, /家事を読み込み中…/u);
        assert.match(pending, /個人の洗濯/u);
        assert.doesNotMatch(pending, /この日の家事はありません|共用の換気/u);
        sharedProps.model = model;
        sharedProps.busy = false;
        ui.render();
        const loaded = ui.nodes().find(node => node.type === 'Modal' && node.props.transparent);
        assert.match(textContent(loaded), /共用の換気/u);
        assert.doesNotMatch(textContent(loaded), /未取得|読み込み中/u);
        await ui.press('家事一覧を閉じる');
      }
      const count = ui.button(dayTitle + 'の家事一覧');
      const names = ['個人の洗濯', '完了した掃除', '年一回の手入れ'];
      if (open === shared) names.push('共用の換気', '床を掃除する');
      assert.equal(textContent(count).replace(/\s/gu, ''), '家事' + names.length + '件');
      await ui.press(dayTitle + 'の家事一覧');
      const popup = ui.nodes().find(node => node.type === 'Modal' && node.props.transparent);
      const items = ui.nodes([popup]);
      const labels = items.filter(node => node.type === 'Text').map(textContent);
      for (const name of names) assert.equal(labels.filter(text => text === name).length, 1);
      const rowLabels = items.filter(node => node.props.accessible).map(node => node.props.accessibilityLabel);
      const source = open === shared ? '、個人' : '';
      assert.ok(rowLabels.includes(`個人の洗濯${source}、未完了`));
      assert.ok(rowLabels.includes(`完了した掃除${source}、完了`));
      assert.ok(labels.includes('未完了'));
      assert.ok(labels.includes('完了'));
      assert.equal(labels.includes('共有'), open === shared);
      assert.equal(labels.includes('個人'), open === shared);
      assert.ok(labels.includes('10月27日（火）の家事'));
      assert.deepEqual(items.filter(node => node.props.accessibilityRole === 'button').map(node => node.props.accessibilityLabel), ['家事一覧を閉じる']);
      await ui.press('家事一覧を閉じる');
      assert.equal(ui.button('カレンダーの表示を選択').props.accessibilityValue.text, '月表示');
      await ui.press('年表示に戻る');
      assert.ok(ui.nodes().some(node => node.props.testID === 'calendar-year'));
      await selectCalendarView(ui, '1日表示');
      for (const mode of ['1日', '2日', '3日', '7日']) {
        await selectCalendarView(ui, mode + '表示');
        assertHiddenDay(ui);
      }
      const title = open === shared ? '共用の換気' : '個人の洗濯';
      await ui.press('予定を検索する'); await ui.change('予定を検索', title);
      await ui.press(title + 'の検索結果を開く');
      if (platform === 'ios') { ui.nodes().find(node => node.type === 'Modal').props.onDismiss(); await ui.flush(); }
      assert.equal(ui.button('カレンダーの表示を選択').props.accessibilityValue.text, 'リスト');
      assert.match(ui.text(), /個人の洗濯/);
      if (open === shared) assert.match(ui.text(), /共用の換気/);
      await ui.press('月表示に戻る'); await openCalendarDay(ui, day, { chores: false });
      assert.equal(ui.button('カレンダーの表示を選択').props.accessibilityValue.text, '7日');
      assertHiddenDay(ui);
      await selectCalendarView(ui, 'リスト表示');
      assert.ok(ui.nodes().some(node => node.props.accessibilityLabel?.startsWith(dayTitle + 'の家事を')));
    } finally { ui.unmount(); }
  }
  checkbox(second).props.onPress(); await second.flush();
  const restored = shared();
  try {
    await openCalendarDay(restored, day);
    restored.button('個人の洗濯を編集'); restored.button('共用の換気を編集');
  } finally { restored.unmount(); }
  assert.deepEqual(personal, original);
  assert.deepEqual(device.state(), beforeGroup);
});
