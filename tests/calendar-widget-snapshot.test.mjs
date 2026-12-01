import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { newEventDraft } from '../src/domain/calendar/events.ts';
import { createCalendarWidgetTimeline } from '../src/features/widgets/calendar-widget-snapshot.ts';
import { calendarEventAppearance } from '../src/features/calendar/event-appearance.ts';

const date = '2026-12-01';
const zone = 'Asia/Tokyo';
const event = (id, overrides = {}) => ({
  ...newEventDraft(date, zone), id, title: id, revision: 1, notes: '本文は共有領域に書き出さない', location: '住所も書き出さない', ...overrides,
});

test('calendar widget schedules the next active event, keeps all-day events, and drops titles at the deadline', () => {
  const now = new Date('2026-12-01T04:45:00Z');
  const deadline = Date.parse('2026-12-01T06:00:00Z');
  const source = { events: [
    event('終了済み', { startMinute: 8 * 60, endMinute: 9 * 60 }),
    event('提出', { allDay: true }),
    event('買い出し', { startMinute: 14 * 60, endMinute: 14 * 60 + 30 }),
    event('面談', { startMinute: 16 * 60, endMinute: 17 * 60 }),
    event('配達', { startMinute: 18 * 60, endMinute: 18 * 60 + 30 }),
    event('散歩', { startMinute: 20 * 60, endMinute: 21 * 60 }),
    event('隣の日', { startDate: '2026-12-02', endDate: '2026-12-02' }),
  ], exceptions: [] };
  const timeline = createCalendarWidgetTimeline(source, now, zone, false, deadline);
  const [initial, second, end] = timeline;
  assert.deepEqual(initial.props.compactRows.map(({ title, time }) => ({ title, time })), [
    { title: '買い出し', time: '14:00' }, { title: '面談', time: '16:00' }, { title: '配達', time: '18:00' },
  ]);
  assert.deepEqual(initial.props.rows.map(row => row.title), ['提出', '買い出し', '面談', '配達']);
  assert.equal(initial.props.remaining, 1);
  assert.equal(initial.props.nextRemaining, 2);
  assert.equal(second.date.toISOString(), '2026-12-01T05:30:00.000Z');
  assert.equal(second.props.compactRows[0].title, '面談');
  assert.equal(end.date.getTime(), deadline);
  assert.equal(end.props.accessUntil, 0);
  assert.deepEqual(end.props.rows, []);
  assert.equal(end.props.compactRows, undefined);
  assert.equal(initial.props.day.timed[0].title, '終了済み');
  assert.ok(!initial.props.rows.some(row => row.title === '終了済み'));
  assert.equal(end.props.day, undefined);
  assert.doesNotMatch(JSON.stringify(timeline), /本文|住所|隣の日/);
});

test('calendar widget uses the display timezone and the saved recurrence exceptions', () => {
  const shifted = event('海外からの日付変更', { timeZone: 'America/Los_Angeles',
    startDate: '2026-11-30', endDate: '2026-11-30', startMinute: 23 * 60, endMinute: 23 * 60 + 30 });
  const cancelled = event('取り消した回', { startDate: '2026-11-25', endDate: '2026-11-25', allDay: true, recurrence: 'daily' });
  const source = { events: [shifted, cancelled], exceptions: [{ eventId: cancelled.id, anchorDate: date, revision: 2, override: null }] };
  const timeline = createCalendarWidgetTimeline(source, new Date('2026-11-30T16:00:00Z'), zone, false);
  assert.equal(timeline[0].props.date, date);
  assert.equal(timeline[0].props.rows[0].title, shifted.title);
  assert.equal(timeline[0].props.rows[0].time, '16:00');
  assert.equal(timeline[0].props.rows[0].endTime, '16:30');
  assert.equal(timeline.at(-1).date.toISOString(), '2026-12-01T15:00:00.000Z');
  assert.equal(timeline.at(-1).props.contentUntil, 0);
  assert.deepEqual(timeline.at(-1).props.rows, []);
});

test('calendar widget uses the app card colors and opens the axis to include early and late events', () => {
  const source = { events: [
    event('早朝', { categoryId: 'work', startMinute: 330, endMinute: 360 }),
    event('夜間', { categoryId: 'work', startMinute: 1350, endMinute: 1400 }),
  ], exceptions: [], categories: [{ id: 'work', name: '仕事', color: '#BA527D' }] };
  const now = new Date('2026-11-30T16:00:00Z');
  const { day, rows, appearance } = createCalendarWidgetTimeline(source, now, zone, false, undefined, 'dark')[0].props;
  assert.equal(appearance, 'dark');
  assert.equal(day.start, 240);
  assert.equal(day.end, 1440);
  assert.deepEqual(day.timed.map(({ start, end }) => [start, end]), [[330, 360], [1350, 1400]]);
  assert.deepEqual(rows[0].colors.light, calendarEventAppearance('#BA527D', false));
  assert.deepEqual(day.timed[1].colors.dark, calendarEventAppearance('#BA527D', true));
  const changed = { ...source, categories: [{ ...source.categories[0], color: '#3D906A' }] };
  assert.deepEqual(createCalendarWidgetTimeline(changed, now, zone, false)[0].props.day.timed[0].colors.dark, calendarEventAppearance('#3D906A', true));
});

test('calendar widget keeps consecutive short appointments on the same lane unless they actually overlap', () => {
  const { day } = createCalendarWidgetTimeline({ events: [
    event('第一', { startMinute: 540, endMinute: 545 }),
    event('第二', { startMinute: 550, endMinute: 555 }),
    event('第三', { startMinute: 560, endMinute: 565 }),
  ], exceptions: [] }, new Date('2026-11-30T16:00:00Z'), zone, false)[0].props;
  assert.deepEqual(day.timed.map(row => [row.title, row.lane, row.split]), [
    ['第一', 0, false], ['第二', 0, false], ['第三', 0, false],
  ]);
  assert.equal(day.hidden, 0);
});
