import type { AppleSpan } from '../apple-calendar/long-span';
import { hasAppleLinks, readAppleControl } from '../apple-calendar/storage.ts';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { LocalDate } from '../../domain/shared/types.ts';
import { validateEventDraft } from '../../features/calendar/events.ts';
import type { CalendarEvent, CalendarException, EventDraft } from '../../features/calendar/events.ts';
import { canWriteGoogleCalendar } from '../google-calendar/calendar-api.ts';
import type { GoogleCalendarListEntry } from '../google-calendar/calendar-api';
import { googleCalendarEventLink } from '../google-calendar/event-link.ts';
import { addDays, daysBetween, parseLocalDate } from '../../domain/scheduling/local-date.ts';
import { googleCalendarInstant } from '../../features/calendar/import-formatter.ts';
import { googleCalendarOwner, canReadGoogleCalendarConnection } from './google-calendar-owner.ts';

type ValidatedRow = { json: string | null; revision: number; value: EventDraft | null; retained?: boolean };
type ValidatedProjection = { events: Map<string, ValidatedRow>; exceptions: Map<string, ValidatedRow> };
export interface CalendarEventReadRange { from: LocalDate; through: LocalDate }
export interface CalendarEventReadTarget { eventId: string; anchorDate?: LocalDate }
export interface CalendarEventReadPage { afterId?: string; limit: number }
export class CalendarHistoryLimitError extends Error {
  readonly code = 'calendar/history-limit';
  constructor() { super('保存された予定が多すぎます。表示期間を整理してください。'); }
}
export async function readCalendarEventRowsPage(database: SQLiteDatabase, afterId?: string, limit = 500) {
  return readCalendarEventRows(database, undefined, undefined, { ...(afterId ? { afterId } : {}), limit });
}
const validated = new WeakMap<SQLiteDatabase, { full?: ValidatedProjection; ranges: Map<string, ValidatedProjection> }>();
const MAX_CACHED_RANGES = 4;
// Never hand a cached object (including custom weekdays) to an editable caller.
const copy = (value: EventDraft): EventDraft => ({ ...value, ...(value.customRecurrence ? { customRecurrence: {
  ...value.customRecurrence, ...(value.customRecurrence.unit === 'week' ? { weekdays: [...value.customRecurrence.weekdays] } : {}),
  ...(value.customRecurrence.unit === 'month' && value.customRecurrence.on === 'dates' ? { days: [...value.customRecurrence.days] } : {}),
} } : {}) });

interface CalendarEventRows { events: CalendarEvent[]; exceptions: CalendarException[]; nextAfterId?: string }

/** Caller supplies a verified personal DB/serialized transaction; no cloud or UI imports. */
export async function readCalendarEventRows(database: SQLiteDatabase, range?: CalendarEventReadRange, target?: CalendarEventReadTarget, page?: CalendarEventReadPage): Promise<CalendarEventRows> {
  return (await readScopedCalendarEventRows(database, range, target, page)).rows;
}

/** Ownership-dependent imports must pass their account checks again at the next planning read. */
export async function readScopedCalendarEventRows(database: SQLiteDatabase, range?: CalendarEventReadRange, target?: CalendarEventReadTarget, page?: CalendarEventReadPage) {
  if (page && (!Number.isSafeInteger(page.limit) || page.limit < 1 || page.limit > 500 || page.afterId !== undefined && !page.afterId)) throw new Error('予定の検索範囲を確認してください。');
  if (page && target) throw new Error('予定の検索範囲を確認してください。');
  if (target) {
    if (!target.eventId || target.eventId.length > 1024) throw new Error('予定の識別子を確認してください。');
    if (target.anchorDate) parseLocalDate(target.anchorDate);
  }
  if (range) {
    parseLocalDate(range.from); parseLocalDate(range.through);
    if (range.from > range.through || daysBetween(range.from, range.through) > 370) throw new Error('表示期間は1年以内にしてください。');
  }
  const projectionRange = range ? { from: addDays(range.from, -2), through: addDays(range.through, 2) } : undefined;
  const hasGoogle = Boolean(await database.getFirstAsync("SELECT name FROM sqlite_master WHERE type='table' AND name='calendar_google_links'"));
  const control = hasGoogle && await database.getFirstAsync("SELECT name FROM sqlite_master WHERE type='table' AND name='calendar_google_control'")
    ? await database.getFirstAsync<{ control_json: string }>('SELECT control_json FROM calendar_google_control WHERE singleton=1') : null;
  let currentSubject: string | null = null;
  let currentCalendars = new Map<string, GoogleCalendarListEntry>();
  let connection: { subject?: unknown; ownerUid?: unknown } | undefined;
  try {
    const value = JSON.parse(control?.control_json ?? '{}');
    if (await canReadGoogleCalendarConnection(value) && typeof value.subject === 'string' && Array.isArray(value.calendars)) {
      connection = value;
      currentSubject = value.subject;
      currentCalendars = new Map(value.calendars.filter((row: GoogleCalendarListEntry) => typeof row?.id === 'string').map((row: GoogleCalendarListEntry) => [row.id, row]));
    }
  } catch { /* An invalid account cannot expose archived imports. */ }
  // Bound the active projection, not the retained archives of other accounts.
  // Filtering in SQLite also avoids parsing those old definitions on every read.
  const visibleSql = hasGoogle ? ` AND (NOT EXISTS(SELECT 1 FROM calendar_google_links l WHERE l.event_id=e.id)
    OR EXISTS(SELECT 1 FROM calendar_google_links l WHERE l.event_id=e.id AND l.anchor_date='' AND l.active=1
      AND l.subject=? AND l.calendar_id IN (SELECT value FROM json_each(?))))` : '';
  const parameters = hasGoogle ? [currentSubject ?? '', JSON.stringify([...currentCalendars.keys()])] : [];
  const hasApple = await hasAppleLinks(database);
  const appleOwner = hasApple ? (await googleCalendarOwner()).uid ?? 'local' : '';
  const apple = hasApple ? await readAppleControl(database, appleOwner) : null;
  const appleScope = apple ? ` AND NOT EXISTS(SELECT 1 FROM calendar_apple_links a WHERE a.event_id=e.id AND a.anchor='' AND a.origin='apple'
    AND (a.owner<>? OR NOT EXISTS(SELECT 1 FROM json_each(?) s WHERE json_extract(s.value,'$.id')=a.calendar AND json_extract(s.value,'$.source')=a.source)))` : '';
  const visibleArgs = [...parameters, ...(apple ? [appleOwner,JSON.stringify(apple.selected)] : [])];
  const longGoogleSpanSql = hasGoogle ? `EXISTS(SELECT 1 FROM calendar_google_links gl WHERE gl.event_id=e.id
        AND gl.anchor_date='' AND gl.active=1 AND gl.read_only=1 AND json_valid(gl.remote_json) AND gl.subject=?
        AND gl.calendar_id IN (SELECT value FROM json_each(?))
        AND substr(coalesce(json_extract(gl.remote_json,'$.start.date'),json_extract(gl.remote_json,'$.start.dateTime')),1,10)<=?
        AND substr(coalesce(json_extract(gl.remote_json,'$.end.date'),json_extract(gl.remote_json,'$.end.dateTime')),1,10)>=?)` : '0';
  const longAppleSpanSql = hasApple ? `EXISTS(SELECT 1 FROM calendar_apple_links a WHERE a.event_id=e.id AND a.anchor='' AND a.span IS NOT NULL
    AND json_extract(a.span,'$.startDate')<=? AND json_extract(a.span,'$.endDate')>=?)` : '0';
  const rangeSql = range ? ` AND (
    (json_extract(e.definition_json,'$.recurrence')='none' AND json_extract(e.definition_json,'$.startDate')<=?
      AND (json_extract(e.definition_json,'$.endDate')>=? OR ${longGoogleSpanSql} OR ${longAppleSpanSql}))
    OR (json_extract(e.definition_json,'$.recurrence')<>'none' AND json_extract(e.definition_json,'$.startDate')<=?
      AND (json_extract(e.definition_json,'$.untilDate') IS NULL OR json_extract(e.definition_json,'$.untilDate')>=?))
    OR EXISTS(SELECT 1 FROM calendar_event_exceptions xr WHERE xr.event_id=e.id
      AND (xr.anchor_date BETWEEN ? AND ? OR (xr.override_json IS NOT NULL
        AND json_extract(xr.override_json,'$.startDate')<=? AND json_extract(xr.override_json,'$.endDate')>=?)))
  )` : '';
  const rangeValues = projectionRange ? [projectionRange.through, projectionRange.from, ...(hasGoogle ? [...parameters, projectionRange.through, projectionRange.from] : []),
    ...(hasApple ? [projectionRange.through,projectionRange.from] : []), projectionRange.through, addDays(projectionRange.from, -366), projectionRange.from, projectionRange.through, projectionRange.through, projectionRange.from] : [];
  const eventScopeSql = target ? ' AND e.id=?' : `${rangeSql}${page?.afterId ? ' AND e.id>?' : ''}`;
  const eventScopeValues = target ? [target.eventId] : [...rangeValues, ...(page?.afterId ? [page.afterId] : [])];
  // Check the cap inside SQLite before copying and validating historical event bodies.
  if (!range && !target && !page && await database.getFirstAsync(
    `SELECT 1 FROM calendar_events e WHERE e.deleted=0${visibleSql}${appleScope} LIMIT 1 OFFSET 10000`, ...visibleArgs)) {
    throw new CalendarHistoryLimitError();
  }
  const rawRows = await database.getAllAsync<{ id: string; definition_json: string; revision: number }>(
    `SELECT e.* FROM calendar_events e WHERE e.deleted=0${visibleSql}${appleScope}${eventScopeSql} ORDER BY e.id LIMIT ${page ? '?' : '10001'}`,
    ...visibleArgs, ...eventScopeValues, ...(page ? [page.limit + 1] : []));
  const hasMoreRows = Boolean(page && rawRows.length > page.limit);
  const rows = hasMoreRows ? rawRows.slice(0, page!.limit) : rawRows;
  if (!page && rows.length > 10000) throw new CalendarHistoryLimitError();
  // A cancellation or move can apply to a series that started before the visible range.
  const exceptionRangeSql = range ? ` AND ((x.anchor_date BETWEEN ? AND ? AND x.anchor_date>=date(?,printf('-%d days',
    julianday(json_extract(e.definition_json,'$.endDate'))-julianday(json_extract(e.definition_json,'$.startDate')))))
    OR (x.override_json IS NOT NULL AND json_extract(x.override_json,'$.startDate')<=? AND json_extract(x.override_json,'$.endDate')>=?))` : '';
  const exceptionRangeValues = projectionRange ? [addDays(projectionRange.from, -366), projectionRange.through,
    projectionRange.from, projectionRange.through, projectionRange.from] : [];
  const exceptionTargetSql = target ? ` AND x.event_id=?${target.anchorDate ? ' AND x.anchor_date=?' : ' AND 1=0'}` : exceptionRangeSql;
  const exceptionTargetValues = target ? target.anchorDate ? [target.eventId, target.anchorDate] : [target.eventId]
    : [...exceptionRangeValues, ...(page ? [JSON.stringify(rows.map(row => row.id))] : [])];
  const exceptionPageSql = page ? ' AND x.event_id IN (SELECT value FROM json_each(?))' : '';
  const exceptions = await database.getAllAsync<{ event_id: string; anchor_date: LocalDate; override_json: string | null; revision: number }>(
    `SELECT x.* FROM calendar_event_exceptions x JOIN calendar_events e ON e.id=x.event_id WHERE e.deleted=0${visibleSql}${appleScope}${exceptionTargetSql}${exceptionPageSql} LIMIT 20001`, ...visibleArgs, ...exceptionTargetValues);
  if (exceptions.length > 20000) throw new CalendarHistoryLimitError();
  const cache = validated.get(database);
  const rangeKey = range ? `${range.from}:${range.through}` : null;
  const previous = target || page ? undefined : rangeKey ? cache?.ranges.get(rangeKey) : cache?.full;
  if (rangeKey && previous && cache) {
    cache.ranges.delete(rangeKey);
    cache.ranges.set(rangeKey, previous);
  }
  const next = { events: new Map<string, ValidatedRow>(), exceptions: new Map<string, ValidatedRow>() };
  const hasCurrentGoogle = currentSubject !== null && currentCalendars.size > 0;
  const scoped = hasCurrentGoogle && Boolean(range || target || page);
  const metadataParameters = scoped ? [JSON.stringify([...rows.map(row => [row.id, '']), ...exceptions.map(row => [row.event_id, row.anchor_date])]), ...parameters] : parameters;
  // Iterate scoped keys once and probe each link's index. A correlated lookup
  // across the whole key array would become quadratic after a large import.
  const metadataSource = scoped ? `json_each(?) k CROSS JOIN calendar_google_links l
    ON l.event_id=json_extract(k.value,'$[0]') AND l.anchor_date=json_extract(k.value,'$[1]')` : 'calendar_google_links l';
  const googleMetadata = hasCurrentGoogle && (rows.length || exceptions.length) ? await database.getAllAsync<{
    calendar_id: string; event_id: string; anchor_date: string; read_only: number; transparency: unknown; html_link: unknown;
    event_type: unknown; active: number; remote_start_date: unknown; remote_end_date: unknown;
    remote_start_clock: string | null; remote_end_clock: string | null;
  }>(`SELECT l.calendar_id,l.event_id,l.anchor_date,l.read_only,l.active,
    CASE WHEN json_valid(l.remote_json) THEN json_extract(l.remote_json,'$.transparency') END AS transparency,
    CASE WHEN json_valid(l.remote_json) THEN json_extract(l.remote_json,'$.htmlLink') END AS html_link,
    CASE WHEN json_valid(l.remote_json) THEN json_extract(l.remote_json,'$.eventType') END AS event_type,
    CASE WHEN json_valid(l.remote_json) THEN json_extract(l.remote_json,'$.start.date') END AS remote_start_date,
    CASE WHEN json_valid(l.remote_json) THEN json_extract(l.remote_json,'$.end.date') END AS remote_end_date,
    CASE WHEN json_valid(l.remote_json) THEN json_extract(l.remote_json,'$.start') END AS remote_start_clock,
    CASE WHEN json_valid(l.remote_json) THEN json_extract(l.remote_json,'$.end') END AS remote_end_clock FROM ${metadataSource}
    JOIN calendar_events e ON e.id=l.event_id WHERE e.deleted=0 AND l.active=1 AND l.subject=? AND l.calendar_id IN (SELECT value FROM json_each(?))`,
    ...metadataParameters) : [];
  const metadata = new Map(googleMetadata.map(row => {
    const externalUrl = googleCalendarEventLink(row.html_link);
    const holiday = row.calendar_id.endsWith('#holiday@group.v.calendar.google.com');
    let longRange: Partial<Pick<EventDraft, 'startDate' | 'endDate' | 'allDay' | 'startMinute' | 'endMinute' | 'timeZone'>> | undefined;
    try {
      const startDate = row.remote_start_date, endExclusive = row.remote_end_date;
      if (typeof startDate === 'string' && typeof endExclusive === 'string' && daysBetween(startDate as LocalDate, endExclusive as LocalDate) > 367)
        longRange = { startDate: startDate as LocalDate, endDate: addDays(endExclusive as LocalDate, -1), allDay: true };
      else if (row.read_only && row.remote_start_clock && row.remote_end_clock) {
        const zone = currentCalendars.get(row.calendar_id)?.timeZone ?? 'UTC';
        const start = googleCalendarInstant(JSON.parse(row.remote_start_clock), zone);
        const end = googleCalendarInstant(JSON.parse(row.remote_end_clock), zone);
        if (Number.isFinite(start) && Number.isFinite(end) && Math.floor(Math.ceil(end / 60_000) / 1440) - Math.floor(start / 86_400_000) > 366) {
          const first = new Date(Math.floor(start / 60_000) * 60_000);
          const last = new Date(Math.ceil(end / 60_000) * 60_000);
          longRange = { startDate: first.toISOString().slice(0, 10) as LocalDate, endDate: last.toISOString().slice(0, 10) as LocalDate,
            allDay: false, timeZone: 'UTC', startMinute: first.getUTCHours() * 60 + first.getUTCMinutes(), endMinute: last.getUTCHours() * 60 + last.getUTCMinutes() };
        }
      }
    } catch { /* The validated stored projection remains available if private source JSON is damaged. */ }
    return [JSON.stringify([row.event_id, row.anchor_date]), { readOnly: Boolean(row.read_only) || !canWriteGoogleCalendar(currentCalendars.get(row.calendar_id)!), active: row.active, blocksTime: !holiday && row.transparency !== 'transparent' && row.event_type !== 'birthday', ...(longRange ? { longRange } : {}), ...(holiday ? { holiday: true } : {}), ...(externalUrl ? { externalUrl } : {}) }];
  }));
  const read = (json: string | null, revision: number, prior?: ValidatedRow): ValidatedRow => {
    if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('保存された予定の更新番号を確認してください。');
    if (prior?.json === json && prior.revision === revision) return prior;
    const parsed = json === null ? null : JSON.parse(json);
    return { json, revision, value: parsed === null ? null : validateEventDraft(parsed), retained: parsed?._retainedOccurrence === true };
  };
  const appleReadOnly = hasApple ? new Map((await database.getAllAsync<{event_id:string;span:string|null}>(`SELECT event_id,span FROM calendar_apple_links
    WHERE anchor='' AND origin<>'retained' AND writable=0 AND event_id IN (SELECT value FROM json_each(?))`,JSON.stringify(rows.map(row=>row.id))))
    .map(link=>[link.event_id,link.span ? JSON.parse(link.span) as AppleSpan | null : null])) : null;
  const events = rows.map(row => {
    const value = read(row.definition_json, row.revision, previous?.events.get(row.id));
    next.events.set(row.id, value);
    const { longRange, ...source } = metadata.get(JSON.stringify([row.id, ''])) ?? {};
    return { ...copy(value.value!), ...longRange, ...source, ...(appleReadOnly?.has(row.id) ? {...appleReadOnly.get(row.id),readOnly:true,readOnlySource:'apple' as const} : {}), id: row.id, revision: row.revision };
  });
  const projectedExceptions = exceptions.map(row => {
    const key = `${row.event_id}:${row.anchor_date}`; parseLocalDate(row.anchor_date);
    const value = read(row.override_json, row.revision, previous?.exceptions.get(key));
    next.exceptions.set(key, value);
    const source = metadata.get(JSON.stringify([row.event_id, row.anchor_date]));
    return { eventId: row.event_id, anchorDate: row.anchor_date, override: value.value ? copy(value.value) : null, revision: row.revision,
      ...(value.retained ? { detached: true } : {}),
      ...(source ? { blocksTime: source.blocksTime, readOnly: source.readOnly, ...(source.externalUrl ? { externalUrl: source.externalUrl } : {}) } : {}) };
  });
  if (hasApple && ((await googleCalendarOwner()).uid ?? 'local') !== appleOwner) throw Error('アカウントが変わりました。');
  if (connection && !await canReadGoogleCalendarConnection(connection)) throw new Error('Googleカレンダーのアカウントが変わりました。');
  // Publish only after the entire read validates. Removed rows are evicted; no DB writes or migrations are skipped.
  if (!target && !page) {
    const nextCache = cache ?? { ranges: new Map<string, ValidatedProjection>() };
    if (rangeKey) {
      nextCache.ranges.delete(rangeKey); nextCache.ranges.set(rangeKey, next);
      while (nextCache.ranges.size > MAX_CACHED_RANGES) nextCache.ranges.delete(nextCache.ranges.keys().next().value!);
    } else nextCache.full = next;
    validated.set(database, nextCache);
  }
  return { rows: { events, exceptions: projectedExceptions, ...(hasMoreRows && rows.length ? { nextAfterId: rows.at(-1)!.id } : {}) },
    localOnly: !control };
}
