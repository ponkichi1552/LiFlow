import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { jumpCalendarMonth, scrollCalendarToDate, selectCalendarView } from './helpers/calendar-ui.mjs';
import { addDays, formatJapaneseDate } from '../src/domain/scheduling/local-date.ts';
import { calendarMonthRows, createCalendarMonthWindow, calendarRowForDate, MONTH_HEADING_HEIGHT } from '../src/features/calendar/month-rows.ts';

test('personal guide and trivia open from saved definitions while a pending group never receives those definitions', async t => {
  const householdId = 'local-household';
  const chore = { id: 'a:b', name: '換気扇', category: '台所', enabled: true, instructions: ['拭く'], tools: [], cautions: [], recommendedCycleDays: 7,
    trivia: [{ id: '1', title: '見分け方', body: '端末に保存した説明' }] };
  const definitions = { chores: [chore], settings: { householdId, frequencyMode: 'balanced' } };
  const database = {};
  let workspace = null;
  const enabled = [];
  const mocks = {
    '@/contexts/workspace-context': { WorkspaceContext: { get _currentValue() { return workspace; } } },
    '@/components/workspace-tab': { WorkspaceTab: ({ children }) => children },
    '@/hooks/use-planner-data': { usePlannerData: () => ({ database, snapshot: null, loading: true, refresh: async () => {}, readError: () => null }) },
    '@/hooks/use-personal-settings-data': { usePersonalSettingsData: ({ enabled: active }) => {
      enabled.push(active);
      return { database, loading: false, snapshot: definitions, refresh: async () => {}, readError: () => null };
    } },
  };
  const guide = screenHarness('src/app/(tabs)/guide.tsx', { mocks });
  t.after(() => guide.unmount());
  await guide.change('家事、素材、困りごとを検索', '換気扇');
  await guide.press('換気扇の説明を開く');
  assert.match(guide.text(), /拭く/u);
  const params = { id: 'a:b:1', source: 'current', householdId };
  const article = screenHarness('src/app/trivia.tsx', { mocks, params });
  t.after(() => article.unmount());
  assert.match(article.text(), /端末に保存した説明/u);
  assert.ok(enabled.every(Boolean));
  workspace = { active: { groupId: 'other', protocol: 2 } };
  article.render();
  assert.equal(enabled.at(-1), false);
  assert.doesNotMatch(article.text(), /端末に保存した説明/u);
});

test('the personal chore selection screen scrolls the committed catalog and opens the chosen settings or appliance destination', async t => {
  const chores = Array.from({ length: 70 }, (_, i) => ({ id: String(i), name: '家事' + i, enabled: true, category: '台所', recommendedCycleDays: 7 }));
  const calls = [];
  const ui = screenHarness('src/app/chores/index.tsx', { flatListItemHeight: 50, snapshot: () => ({
    chores, appliances: [], scheduleEntries: [], settings: { frequencyMode: 'balanced' },
  }), navigate: (...args) => calls.push(args), mocks: { '@/hooks/use-workspace': { useWorkspace: () => ({ userId: null }) } } });
  t.after(() => ui.unmount());
  const list = () => ui.nodes().find(row => row.type === 'FlatList');
  const name = '家事54を有効にする';
  const checkbox = () => ui.nodes().find(row => row.props.accessibilityLabel === name);
  assert.equal(list().props.data.length, 70);
  assert.equal(checkbox(), undefined);
  list().props.onScroll({ nativeEvent: { contentOffset: { y: 54 * 50 } } });
  ui.render();
  assert.ok(checkbox());
  await ui.press('個別設定');
  assert.deepEqual(calls.at(-1), ['push', { pathname: '/settings/chore/[id]', params: { id: '54' } }]);
  await ui.press('家電一覧を開く');
  assert.deepEqual(calls.at(-1), ['push', '/manual']);
});

test('month geometry stays bounded at entry and expands to distant dates in either direction', async t => {
  const sizes = [];
  const read = createCalendarMonthWindow();
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar',
    props: { today: '2026-12-03', timeZone: 'Asia/Tokyo', dayInfo: () => ({ loaded: true }), renderChores: () => null },
    mocks: { './month-rows': { calendarRowForDate, MONTH_HEADING_HEIGHT, createCalendarMonthWindow: () => (anchor, from, through, height) => {
      sizes.push(through - from + 1);
      return read(anchor, from, through, height);
    } } },
  });
  t.after(() => ui.unmount());
  assert.ok(sizes[0] > 0 && sizes[0] < 104, 'do not prepare multiple years before accepting a tap');
  for (const date of ['2024-01-01', '2029-01-01']) {
    await scrollCalendarToDate(ui, date);
    assert.ok(ui.nodes().some(row => row.props.accessibilityLabel?.startsWith(formatJapaneseDate(date, { year: true }))));
  }
});

test('a fling extends civil rows without reprocessing existing dates or changing month headings and drag geometry', () => {
  const anchor = '2026-11-29';
  const read = createCalendarMonthWindow();
  const initial = read(anchor, -26, 26, 90);
  const ahead = read(anchor, -26, 78, 90);
  assert.ok(initial.every((row, i) => row === ahead[i]));
  const above = read(anchor, -78, 78, 90);
  const middle = above.findIndex(row => row.id === ahead[0].id);
  assert.ok(ahead.every((row, i) => row.days === above[middle + i].days));
  for (const [first, last, height] of [[-78, 78, 90], [-78, 78, 120], [-26, 26, 120]]) {
    const weeks = Array.from({ length: last - first + 1 }, (_, index) => addDays(anchor, 7 * (first + index)));
    assert.deepEqual(read(anchor, first, last, height), calendarMonthRows(weeks, height));
  }
});

test('scrolling a populated agenda does not classify every stored date again', async t => {
  const seen = [];
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar',
    props: { agendaDataRevision: {}, today: '2026-12-03', timeZone: 'Asia/Tokyo', dayInfo: day => { seen.push(day); return { loaded: true, total: 1 }; }, renderChores: () => null },
  });
  t.after(() => ui.unmount());
  await selectCalendarView(ui, 'リスト表示');
  const list = () => ui.nodes().find(row => row.props.testID === 'calendar-agenda');
  const before = list().props.data;
  seen.length = 0;
  list().props.onViewableItemsChanged({ viewableItems: [{ isViewable: true, index: 6, item: before[6] }] });
  ui.render();
  assert.equal(list().props.data, before);
  assert.ok(!seen.includes(before.at(-1).from), 'a visible heading update does not touch the far end of the list');
});

test('a distant browsed year and a distant week reopen their actual month window', async t => {
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar',
    props: { today: '2026-12-03', timeZone: 'Asia/Tokyo', dayInfo: () => ({ loaded: true }), renderChores: () => null },
  });
  t.after(() => ui.unmount());
  await ui.press('年表示に戻る');
  const year = ui.nodes().find(row => row.props.testID === 'calendar-year').props;
  const yearIndex = year.data.findIndex(row => row.year === 2042 && row.quarter === null);
  year.onScrollBeginDrag();
  year.onScroll({ nativeEvent: { contentOffset: { y: year.getItemLayout(year.data, yearIndex).offset } } });
  await ui.flush();
  await selectCalendarView(ui, '月表示');
  const month = () => ui.nodes().find(row => row.props.testID === 'calendar-weeks').props;
  assert.equal(month().data[month().initialScrollIndex].month, '2042-12-01');
  await selectCalendarView(ui, '7日表示');
  await jumpCalendarMonth(ui, 2012, 2);
  await ui.press('月表示に戻る');
  assert.equal(month().data[month().initialScrollIndex].month, '2012-02-01');
});
