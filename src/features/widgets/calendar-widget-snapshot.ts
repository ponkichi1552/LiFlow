import type { LocalDate } from '../../domain/shared/types.ts';
import { occurrencesOnDate } from '../../domain/calendar/events.ts';
import { addDays, formatJapaneseDate, weekdayOf } from '../../domain/scheduling/local-date.ts';
import { pinnedClockAt } from '../../domain/scheduling/zoned-clock.ts';
import { CATEGORY_PRESETS, UNCATEGORIZED_CALENDAR_CATEGORY, type CalendarCategory, type CalendarEvent } from '../calendar/events.ts';
import { calendarEventAppearance, uncategorizedOverlapAppearances } from '../calendar/event-appearance.ts';
import { timelineDayMinutes, timelineGroups } from '../calendar/layout.ts';
import { projectPrivateCalendarDisplayEvents, type PrivateCalendarException } from '../calendar/private-event-projection.ts';
import { calendarTitleDisplay } from '../calendar/title-display.ts';
import { millisecondsUntilNextSharedDay } from '../sharing/group-clock.ts';
import { v2WallTimeCandidates } from '../sharing/v2/local-time.ts';

type Appearance = ReturnType<typeof calendarEventAppearance>;
type Colors = { light: Appearance; dark: Appearance };

export interface CalendarWidgetRow {
  title: string;
  time: string;
  endTime?: string;
  colors?: Colors;
}

export interface CalendarWidgetDay {
  start: number;
  end: number;
  agenda?: { rows: readonly CalendarWidgetRow[]; count: number };
  allDay?: CalendarWidgetRow;
  allDayCount: number;
  timed: readonly (CalendarWidgetRow & { start: number; end: number; lane: number; split: boolean })[];
  hidden: number;
}

export interface CalendarWidgetProps {
  date?: LocalDate;
  dateLabel?: string;
  weekday?: string;
  appearance?: 'system' | 'light' | 'dark';
  contentUntil?: number;
  accessUntil?: number;
  rows: readonly CalendarWidgetRow[];
  compactRows?: readonly CalendarWidgetRow[];
  next?: CalendarWidgetRow;
  largeRows?: readonly CalendarWidgetRow[];
  count?: number;
  day?: CalendarWidgetDay;
  remaining: number;
  nextRemaining: number;
  hadEvents?: boolean;
  /** Full-day agenda remains valid while the upcoming list needs a new publication. */
  agendaOnlyDate?: LocalDate;
}

export function calendarWidgetReadRange(date: LocalDate) {
  return { from: addDays(date, -2), through: addDays(date, 2) };
}

export function createCalendarWidgetTimeline(
  source: { events: readonly CalendarEvent[]; exceptions: readonly PrivateCalendarException[]; categories?: readonly CalendarCategory[] },
  now: Date,
  timeZone: string,
  shorten: boolean,
  accessUntil?: number,
  appearance?: CalendarWidgetProps['appearance'],
) {
  const { date } = pinnedClockAt(now, timeZone);
  const range = calendarWidgetReadRange(date);
  const occurrences = projectPrivateCalendarDisplayEvents(source.events, source.exceptions, range.from, range.through, timeZone);
  const contentUntil = now.getTime() + millisecondsUntilNextSharedDay(now, timeZone);
  const deadline = Math.min(contentUntil, accessUntil ?? Infinity);
  const today = occurrencesOnDate(occurrences.filter(event => !event.holiday), date);
  const groups = timelineGroups(today.filter(event => !event.timeIssue), date);
  const timed = groups.flat();
  const firstHour = timed.reduce((hour, item) => Math.min(hour, Math.floor(item.start / 120) * 120), 8 * 60);
  const lastHour = timed.reduce((hour, item) => Math.max(hour, Math.ceil(item.end / 120) * 120), 20 * 60);
  const start = Math.max(0, firstHour);
  const end = Math.min(lastHour, timelineDayMinutes);
  const colorsForScheme = (dark: boolean) => {
    const categories = new Map(source.categories?.map(category => [category.id, calendarEventAppearance(category.color, dark)]));
    const fallback = calendarEventAppearance(UNCATEGORIZED_CALENDAR_CATEGORY.color, dark);
    const used = new Set([...categories.values(), fallback].map(color => color.accent.toLowerCase()));
    const available = CATEGORY_PRESETS.map(color => calendarEventAppearance(color, dark)).filter(color => !used.has(color.accent.toLowerCase()));
    const overrides = uncategorizedOverlapAppearances(groups, available);
    return (id: string, categoryId: string) => overrides.get(id) ?? categories.get(categoryId) ?? fallback;
  };
  const light = colorsForScheme(false);
  const dark = colorsForScheme(true);
  const clock = (minute: number) => `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')}`;
  const entries = today.map(event => {
    const time = event.allDay ? '終日' : event.timeIssue ? '時刻確認'
      : event.startDate < date ? '継続中' : clock(event.startMinute);
    const timed = !event.allDay && !event.timeIssue;
    const row: CalendarWidgetRow = { title: calendarTitleDisplay.label(event.title, date, shorten), time,
      ...(timed && event.endDate === date ? { endTime: clock(event.endMinute) } : {}),
      colors: { light: light(event.id, event.categoryId), dark: dark(event.id, event.categoryId) } };
    const original = event.original ?? event;
    const [end] = timed ? v2WallTimeCandidates({ date: original.endDate,
      hour: Math.floor(original.endMinute / 60), minute: original.endMinute % 60, timeZone: original.timeZone }) : [];
    return { id: event.id, row, ends: Math.min(end ?? contentUntil, contentUntil), timed };
  });
  const rowsById = new Map(entries.map(item => [item.id, item.row]));
  const allDay = entries.filter(item => !item.timed);
  const visible = timed.filter(item => item.lane < 2).slice(0, 16);
  const day: CalendarWidgetDay = { start, end, allDayCount: allDay.length,
    agenda: {
      rows: [...allDay, ...entries.filter(item => item.timed)].slice(0, 12).map(item => item.row),
      count: entries.length,
    },
    ...(allDay.length ? { allDay: allDay[0].row } : {}),
    timed: visible.map(item => ({ ...rowsById.get(item.row.id)!, start: item.start,
      end: Math.min(end, item.end), lane: item.lane, split: item.lanes > 1 })),
    hidden: timed.length - visible.length };
  const boundaries = [...new Set(entries.map(row => row.ends).filter(at => now.getTime() < at && at < deadline))]
    .sort((a, b) => a - b);
  const base = { dateLabel: formatJapaneseDate(date, { weekday: true }), weekday: '日月火水木金土'[weekdayOf(date)],
    contentUntil, day, ...(appearance ? { appearance } : {}),
    ...(accessUntil === undefined ? {} : { accessUntil }), hadEvents: entries.length > 0 };
  // Keep full-day agenda payloads bounded. Once the next unrepresented event ends,
  // upcoming views must stop using the previous list. The last end restores an exact list.
  const overflow = boundaries.length > 26 ? boundaries[24] : undefined;
  const regularBoundaries = overflow === undefined ? boundaries
    : [...boundaries.slice(0, 24), overflow, boundaries[boundaries.length - 1]];
  const snapshots = [now.getTime(), ...regularBoundaries].map(at => {
    if (at === overflow) {
      const props: CalendarWidgetProps = { ...base, agendaOnlyDate: date, rows: [], remaining: 0, nextRemaining: 0 };
      return { date: new Date(at), props };
    }
    const active = entries.filter(row => at < row.ends && at < deadline);
    const compact = [...active.filter(row => row.timed), ...active.filter(row => !row.timed)].slice(0, 3);
    const props: CalendarWidgetProps = { ...base, date, rows: active.slice(0, 4).map(item => item.row),
      compactRows: compact.map(item => item.row), largeRows: active.slice(0, 8).map(item => item.row), count: active.length,
      remaining: Math.max(0, active.length - 4), nextRemaining: Math.max(0, active.length - compact.length) };
    return { date: new Date(at), props };
  });
  // Timelines can be rendered in advance, so the boundary entry must already be empty and locked/stale.
  snapshots.push({ date: new Date(deadline), props: { rows: [], remaining: 0, nextRemaining: 0,
    ...(deadline === accessUntil ? { accessUntil: 0 } : { contentUntil: 0 }) } });
  return snapshots;
}
