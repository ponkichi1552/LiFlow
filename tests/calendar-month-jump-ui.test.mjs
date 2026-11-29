import './helpers/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { screenHarness } from './helpers/screen-harness.mjs';
import { jumpCalendarMonth, selectCalendarView } from './helpers/calendar-ui.mjs';
import { CALENDAR_HELP_SEEN_KEY } from '../src/features/calendar/help-store.ts';

for (const platform of ['ios', 'android']) {
  test(`${platform} month title opens a bounded year-month picker and jumping preserves detail mode and clamps the preferred day`, async () => {
    for (const mode of ['month', '1日表示', '2日表示', 'リスト表示']) {
      const dates = []; const screen = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform, props: {
        today: '2026-11-30', timeZone: 'Asia/Tokyo', onSelectDate: value => dates.push(value), dayInfo: () => ({ loaded: true, total: 2 }), renderChores: () => null,
      } });
      if (mode !== 'month') await selectCalendarView(screen, mode);
      await jumpCalendarMonth(screen, 2027, 2);
      assert.equal(dates.at(-1), '2027-02-28');
      const expected = mode === 'month' ? 'calendar-weeks' : mode === 'リスト表示' ? 'calendar-agenda' : 'calendar-timeline';
      assert.ok(screen.nodes().some(node => node.props.testID === expected), `${mode} remains selected`);
      assert.ok(!screen.nodes().some(node => node.type === 'Modal'));
    }
  });
  test(`${platform} a split-month first day keeps its weekday and selects the real date without adjacent-month duplicates`, () => {
    const selected = [];
    const screen = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform, props: {
      today: '2026-12-01', timeZone: 'Asia/Tokyo', onSelectDate: day => selected.push(day), dayInfo: () => ({ loaded: true, total: 2 }), renderChores: () => null,
    } });
    const first = screen.nodes().find(node => node.type === 'Pressable' && node.props.accessibilityLabel?.startsWith('2026年12月1日、'));
    assert.ok(first);
    assert.equal(screen.nodes().filter(node => node.props.accessibilityLabel?.startsWith('2026年12月1日、')).length, 1);
    const list = screen.nodes().find(node => node.props.testID === 'calendar-weeks');
    const row = list.props.data.find(row => row.days.includes('2026-12-01'));
    assert.equal(row.days[1], null); assert.equal(row.days[2], '2026-12-01');
    first.props.onPress(); screen.render(); assert.equal(selected.at(-1), '2026-12-01');
  });
  test(`${platform} a distant month positions after the list connects and a density change keeps the browsed month`, async t => {
    const calls = [];
    const screen = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform, props: {
      today: '2026-11-28', timeZone: 'Asia/Tokyo', dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null,
    } });
    t.after(() => screen.unmount());
    const list = () => screen.nodes().find(node => node.props.testID === 'calendar-weeks').props;
    await jumpCalendarMonth(screen, 2030, 4);
    const targetList = list();
    targetList.onLayout();
    targetList.onStartReached();
    screen.render();
    assert.equal(list().data.length, targetList.data.length);
    targetList.ref.current = { scrollToOffset: request => calls.push(request) };
    list().onContentSizeChange();
    const first = list().data[list().initialScrollIndex];
    assert.equal(first.month, '2030-04-01');
    assert.equal(calls.at(-1)?.offset, first.offset);
    list().onScrollBeginDrag();
    screen.render();
    const future = list().data.findIndex(row => row.days.includes('2030-07-07'));
    const item = list().data[future];
    list().onScroll({ nativeEvent: { contentOffset: { y: item.offset } } });
    list().onViewableItemsChanged({ viewableItems: [{ item, index: future, isViewable: true }] });
    screen.render();
    await screen.press('カレンダーの表示を選択');
    await screen.press('月表示を詳しくにする');
    list().onContentSizeChange();
    const visible = list().data.slice(list().initialScrollIndex, list().initialScrollIndex + 3);
    assert.ok(visible.some(row => row.days.includes('2030-07-07')));
    assert.equal(calls.at(-1)?.offset, visible[0].offset);
  });
}

test('rapid month scrolling requests Google for the settled month while local ranges follow immediately', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const remote = [], local = [];
  const screen = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar',
    focusDependencies: true, effectDependencies: true, effect: effect => effect(),
    mocks: { 'expo-sqlite/kv-store': { __esModule: true, default: { getItemSync: key => key === CALENDAR_HELP_SEEN_KEY ? '1' : null } } },
    props: { today: '2026-11-28', timeZone: 'Asia/Tokyo', dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null,
      local: { loading: false, error: null, snapshot: { events: [], exceptions: [], categories: [] },
        requestRange: (from, through) => remote.push({ from, through }), loadRange: (from, through) => local.push({ from, through }) },
    },
  });
  t.after(() => screen.unmount());
  const list = () => screen.nodes().find(node => node.props.testID === 'calendar-weeks').props;
  assert.deepEqual(remote, [{ from: '2026-10-01', through: '2026-12-31' }]);
  list().onScrollBeginDrag();
  screen.render();
  for (const today of ['2027-01-10', '2027-02-10', '2027-03-10']) {
    const index = list().data.findIndex(row => row.days.includes(today));
    list().onViewableItemsChanged({ viewableItems: [{ item: list().data[index], index, isViewable: true }] });
    screen.render();
    t.mock.timers.tick(60);
  }
  assert.equal(local.length, 4);
  assert.equal(remote.length, 1);
  t.mock.timers.tick(120);
  assert.deepEqual(remote.at(-1), { from: '2027-02-01', through: '2027-04-30' });
  assert.equal(remote.length, 2);
});
