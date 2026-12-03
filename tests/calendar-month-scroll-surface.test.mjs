import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { screenHarness } from './helpers/screen-harness.mjs';
import { advanceCalendarMonthWindow } from '../src/features/calendar/month-scroll-bounds.ts';
import { createCalendarMonthWindow } from '../src/features/calendar/month-rows.ts';
import { newEventDraft } from '../src/features/calendar/events.ts';

test('consecutive flings and reversals retain overlapping civil weeks with a bounded native scroll range', () => {
  const window = createCalendarMonthWindow();
  let bounds = { from: -26, through: 26 };
  let rows = window('2028-02-27', bounds.from, bounds.through, 141);
  for (const direction of [1, 1, 1, -1, -1, -1, -1, -1, 1, 1]) {
    const next = advanceCalendarMonthWindow(bounds, direction);
    assert.ok(direction === 1 ? next.through > bounds.through : next.from < bounds.from);
    assert.ok(next.through - next.from < 104);
    const updated = window('2028-02-27', next.from, next.through, 141);
    const retained = new Map(updated.map(row => [row.id, row]));
    const overlap = rows.filter(row => retained.has(row.id));
    assert.ok(overlap.length > rows.length / 2);
    const shift = retained.get(overlap[0].id).offset - overlap[0].offset;
    for (const row of overlap) {
      const remaining = retained.get(row.id);
      assert.deepEqual(remaining.days, row.days);
      assert.equal(remaining.offset - row.offset, shift);
    }
    for (let i = 1; i < updated.length; i++) assert.equal(updated[i].offset, updated[i - 1].offset + updated[i - 1].height);
    bounds = next; rows = updated;
  }
  const end = { from: 19_922, through: 20_000 }, start = { from: -20_000, through: -19_922 };
  assert.equal(advanceCalendarMonthWindow(end, 1), end);
  assert.equal(advanceCalendarMonthWindow(start, -1), start);
});

test('continuing or reversing a month scroll reuses the prepared dates of every surviving week', t => {
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', {
    exportName: 'PlannerCalendar',
    props: { today: '2028-02-29', timeZone: 'Asia/Tokyo', dayInfo: () => ({ loaded: true }), renderChores: () => null },
  });
  t.after(() => ui.unmount());
  const list = () => ui.nodes().find(node => node.props.testID === 'calendar-weeks').props;
  list().onScrollBeginDrag();
  for (const edge of ['onEndReached', 'onEndReached', 'onStartReached', 'onStartReached']) {
    const before = new Map(list().data.map(row => [row.id, row]));
    list()[edge]();
    ui.render();
    const after = list().data;
    const retained = after.filter(row => before.has(row.id));
    const reused = retained.filter(row => row.days === before.get(row.id).days);
    assert.ok(retained.length > after.length / 2 && retained.length < after.length);
    assert.equal(reused.length, retained.length, 'reused date arrays for overlapping prepared weeks');
  }
});

for (const platform of ['ios', 'android']) {
  test(`${platform} native month spacers already contain tappable civil dates and visible saved titles while detailed cells are late`, async t => {
    const selected = [];
    const timed = { ...newEventDraft('2027-04-01', 'Asia/Tokyo'), id: 'night', revision: 1, allDay: false, startMinute: 30, endMinute: 90, title: '夜間受付' };
    const repeating = { ...newEventDraft('2026-01-07', 'America/Los_Angeles'), id: 'weekly', revision: 1, recurrence: 'weekly', weekdays: [3], allDay: true, title: '定例相談' };
    const planner = screenHarness('src/features/calendar/planner-calendar.tsx', {
      exportName: 'PlannerCalendar', platform, colorScheme: platform === 'android' ? 'dark' : 'light', fontScale: 1.5,
      props: { today: '2026-12-03', timeZone: 'America/Los_Angeles', onSelectDate: value => selected.push(value),
        dayInfo: () => ({ loaded: true }), renderChores: () => null,
        local: { snapshot: { events: [timed, repeating], exceptions: [], categories: [] }, loading: false, error: null, refresh() {} } },
    });
    t.after(() => planner.unmount());
    const list = planner.nodes().find(node => node.props.testID === 'calendar-weeks').props;
    const detail = list.data[list.initialScrollIndex];
    const real = React.createElement('NativeDetailedWeek', { key: list.keyExtractor(detail), testID: 'measured-week' });
    const spacer = React.createElement('View', { key: '$spacer-0', testID: 'blank-spacer', style: { height: detail.offset } });
    // The framework supplies renderScrollComponent with its keyed measured cells and its height-only spacers.
    const native = list.renderScrollComponent({ children: [spacer, real], maintainVisibleContentPosition: { minIndexForVisible: 0 } });
    const surface = screenHarness('src/features/calendar/month-scroll-surface.tsx', { exportName: 'CalendarMonthScrollSurface',
      platform, fontScale: 1.5, props: native.props, mocks: { react: { ...React, memo: component => component } } });
    t.after(() => surface.unmount());
    const nodes = surface.nodes();
    assert.equal(nodes.filter(node => node.props.testID === 'measured-week').length, 1);
    assert.equal(nodes.find(node => node.props.testID === 'blank-spacer').props.pointerEvents, 'none', 'spacers pass the first tap to the native date');
    const day = nodes.find(node => node.props.accessibilityLabel?.startsWith('2027年3月31日'));
    assert.match(day.props.accessibilityLabel, /夜間受付/);
    assert.match(day.props.accessibilityLabel, /定例相談/);
    assert.ok(surface.text().includes('夜間受付'), 'a native text title is visible, not only announced');
    assert.ok(nodes.some(node => node.props.accessibilityLabel?.startsWith('2027年4月1日')));
    const keys = nodes.filter(node => node.type === 'Pressable').map(node => node.key);
    assert.equal(keys.length, new Set(keys).size, 'a boundary date has one tappable weekday cell');
    const covered = nodes.find(node => node.key === detail.id && node.type === 'View');
    assert.equal(covered.props.accessibilityElementsHidden, true);
    assert.equal(covered.props.pointerEvents, 'none', 'the detailed week owns interaction while its native anchor stays mounted');
    day.props.onPress();
    planner.render();
    assert.equal(selected.at(-1), '2027-03-31');
    assert.ok(planner.nodes().some(node => node.props.testID === 'calendar-timeline'));
  });
}
