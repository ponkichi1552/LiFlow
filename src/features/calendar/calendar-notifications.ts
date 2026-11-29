import type { CalendarEvent, CalendarException, CalendarOccurrence } from './events';
import { calendarEventsInTimeZone, isCalendarAnchor } from './events.ts';
import type { LocalDate } from '../../domain/shared/types';
import { projectPrivateCalendarEvents } from './private-event-projection.ts';
import { addDays, parseLocalDate } from '../../domain/scheduling/local-date.ts';
import { pinnedClockAt } from '../../domain/scheduling/zoned-clock.ts';
import { v2WallTimeCandidates } from '../sharing/v2/local-time.ts';
import type { CalendarReminderSettings } from './reminder-preferences.ts';
import { calendarReminderDuration } from './reminder-preferences.ts';
import type { LocalNotificationRequest } from '../notifications/contracts';
import { sharedDocumentDigest } from '../sharing/crypto.ts';
import { localDayBoundary } from './local-day-boundary.ts';

export const CALENDAR_NOTIFICATION_PREFIX = 'liflow-calendar:';
export interface CalendarNotificationSource { scope: string; events: readonly CalendarEvent[]; exceptions: readonly CalendarException[] }
const noticeLimit = 32;
const horizonDays = 62;
const dayMilliseconds = 86_400_000;

function occurrenceFireAt(row: CalendarOccurrence, minutes: number) {
  const localTime = (date: LocalDate) => v2WallTimeCandidates({ date, hour: Math.floor(row.startMinute / 60), minute: row.startMinute % 60, timeZone: row.timeZone });
  const start = row.allDay ? localDayBoundary(row.startDate, row.timeZone) : localTime(row.startDate)[0];
  if (start === undefined || row.allDay && pinnedClockAt(start, row.timeZone).date !== row.startDate) return NaN;
  if (minutes === 0 || minutes % 1440 !== 0) return start - minutes * 60_000;
  const days = minutes / 1440;
  const date = addDays(row.startDate, -days);
  if (row.allDay) {
    const boundary = localDayBoundary(date, row.timeZone);
    return pinnedClockAt(boundary, row.timeZone).date === date ? boundary : NaN;
  }
  const candidates = localTime(date); const elapsed = start - days * dayMilliseconds;
  // Keep the target civil date and resolve clock changes using the elapsed offset.
  if (!candidates.length) return pinnedClockAt(elapsed, row.timeZone).date === date ? elapsed : NaN;
  return candidates.reduce((nearest, candidate) => Math.abs(candidate - elapsed) < Math.abs(nearest - elapsed) ? candidate : nearest);
}

/** Explicit opt-in only. Conflicting/DST-ambiguous occurrences cannot produce a guessed reminder. */
export function calendarNotificationRequests(settings: CalendarReminderSettings, sources: readonly CalendarNotificationSource[], now = Date.now()): LocalNotificationRequest[] {
  if (!settings.enabled) return [];
  const rulesByScope = new Map<string, Map<string, Map<LocalDate | null, number | null>>>();
  for (const rule of settings.rules) {
    const events = rulesByScope.get(rule.scope) ?? new Map();
    const rules = events.get(rule.eventId) ?? new Map();
    if (!rules.has(rule.anchorDate)) rules.set(rule.anchorDate, rule.minutes);
    events.set(rule.eventId, rules);
    rulesByScope.set(rule.scope, events);
  }
  const daysByZone = new Map<string, LocalDate>();
  const todayInZone = (zone: string) => {
    const day = daysByZone.get(zone) ?? pinnedClockAt(now, zone).date;
    daysByZone.set(zone, day);
    return day;
  };
  const work: { scope: string; event: CalendarEvent; exceptions: CalendarException[]; day: LocalDate; rules: Map<LocalDate | null, number | null>; leadDays: number }[] = [];
  for (const source of sources) {
    const selected = rulesByScope.get(source.scope);
    if (!selected) continue;
    const exceptions = new Map<string, CalendarException[]>();
    for (const row of source.exceptions) if (selected.has(row.eventId)) {
      const existing = exceptions.get(row.eventId);
      if (existing) existing.push(row);
      else exceptions.set(row.eventId, [row]);
    }
    for (const event of source.events) {
      const rules = selected.get(event.id);
      if (!rules || event.holiday || event.birthday) continue;
      let maxMinutes = -1;
      for (const minutes of rules.values()) if (minutes !== null) maxMinutes = Math.max(maxMinutes, minutes);
      if (maxMinutes < 0) continue;
      const overrides = exceptions.get(event.id) ?? [];
      const day = overrides.reduce((earliest, row) => {
        if (!row.override) return earliest;
        const localDay = todayInZone(row.override.timeZone);
        return localDay < earliest ? localDay : earliest;
      }, todayInZone(event.timeZone));
      const leadDays = Math.ceil(maxMinutes / 1440);
      work.push({ scope: source.scope, event, exceptions: overrides, day, rules, leadDays });
    }
  }
  if (!work.length) return [];
  const earliestDay = work.reduce((earliest, entry) => entry.day < earliest ? entry.day : earliest, work[0].day);
  const maxLeadDays = work.reduce((maximum, entry) => Math.max(maximum, entry.leadDays), 1);
  const horizon = horizonDays + maxLeadDays - 1;
  const result: { at: number; key: string; scope: string; row: CalendarOccurrence; minutes: number }[] = [];
  for (let offset = 0, edge = 4; offset < horizon; offset = edge, edge = Math.min(horizon, edge * 2)) {
    for (const input of work) {
      const end = Math.min(edge, horizonDays + Math.max(0, input.leadDays - 1));
      if (offset >= end) continue;
      const from = addDays(input.day, offset);
      const through = addDays(input.day, end - 1);
      if (input.event.startDate > through && !input.exceptions.length) continue;
      for (const row of projectPrivateCalendarEvents([input.event], input.exceptions, from, through)) {
        if (row.timeIssue || (offset > 0 && row.startDate < from)) continue;
        const minutes = input.rules.has(row.anchorDate) ? input.rules.get(row.anchorDate) : input.rules.get(null);
        if (minutes == null) continue;
        const at = occurrenceFireAt(row, minutes);
        const last = result.at(noticeLimit - 1);
        if (!Number.isFinite(at) || at <= now || last && at > last.at) continue;
        const key = `${CALENDAR_NOTIFICATION_PREFIX}${sharedDocumentDigest([input.scope, row.eventId, row.anchorDate])}`;
        const later = result.findIndex(previous => previous.at > at || previous.at === at && previous.key.localeCompare(key) > 0);
        result.splice(later < 0 ? result.length : later, 0, { at, key, scope: input.scope, row, minutes });
        if (result.length > noticeLimit) result.pop();
      }
    }
    // Account for both the longest reminder lead and the event zone's UTC offset.
    const earliestUnseen = parseLocalDate(addDays(earliestDay, edge)).getTime() - (maxLeadDays + 1) * dayMilliseconds;
    if (result.length === noticeLimit && result[noticeLimit - 1].at < earliestUnseen) break;
  }
  return result.map(({ at, key, scope, row, minutes }) => ({ key, title: row.title,
    body: minutes === 0 ? '予定の開始時刻です' : minutes === 1440 ? '明日の予定です' : `${calendarReminderDuration(minutes)}後に始まります`,
    fireAt: new Date(at).toISOString() as LocalNotificationRequest['fireAt'],
    data: { kind: 'calendar-event', scope, eventId: row.eventId, anchorDate: row.anchorDate, date: row.startDate, minute: row.allDay ? -1 : row.startMinute } }));
}

/** A tap resolves against the current source, never an account or title supplied by notification metadata. */
export function calendarNotificationDestination(data: unknown, sources: readonly CalendarNotificationSource[], timeZone: string) {
  if (!data || typeof data !== 'object') return null;
  const value = data as Record<string, unknown>;
  if (value.kind !== 'calendar-event' || typeof value.scope !== 'string' || typeof value.eventId !== 'string' || typeof value.anchorDate !== 'string') return null;
  try { parseLocalDate(value.anchorDate as LocalDate); } catch { return null; }
  const source = sources.find(source => source.scope === value.scope);
  const event = source?.events.find(event => event.id === value.eventId && !event.holiday);
  if (!source || !event) return null;
  const anchor = value.anchorDate as LocalDate;
  const exception = source.exceptions.find(row => row.eventId === event.id && row.anchorDate === anchor);
  if (exception ? !exception.override : !isCalendarAnchor(event, anchor)) return null;
  const date = exception?.override?.startDate ?? anchor;
  const row = projectPrivateCalendarEvents([event], source.exceptions, date, date).find(row => row.anchorDate === anchor);
  if (!row) return null;
  const [visible] = calendarEventsInTimeZone([row], timeZone);
  return { date: visible.startDate, minute: visible.allDay ? null : visible.startMinute };
}
