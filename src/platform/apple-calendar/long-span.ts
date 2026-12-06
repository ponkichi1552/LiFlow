import { addDays, daysBetween } from '../../domain/scheduling/local-date.ts';
import type { LocalDate } from '../../domain/shared/types';
import type { EventDraft } from '../../domain/calendar/events';
import { googleCalendarInstant } from '../../features/calendar/import-formatter.ts';
import type { AppleEvent } from './types';
export type AppleSpan = Partial<
  Pick<EventDraft, 'allDay' | 'startDate' | 'endDate' | 'startMinute' | 'endMinute' | 'timeZone'>
>;
export function appleLongSpan(event: AppleEvent): AppleSpan | null {
  const { start, end } = event.body;
  if (start?.date && end?.date) {
    const first = start.date as LocalDate,
      last = addDays(end.date as LocalDate, -1);
    return daysBetween(first, last) > 366 ? { allDay: true, startDate: first, endDate: last } : null;
  }
  const from = googleCalendarInstant(start, event.zone),
    through = googleCalendarInstant(end, event.zone);
  if (!Number.isFinite(from) || !Number.isFinite(through)) return null;
  const first = new Date(Math.floor(from / 60_000) * 60_000),
    last = new Date(Math.ceil(through / 60_000) * 60_000);
  const startDate = first.toISOString().slice(0, 10) as LocalDate,
    endDate = last.toISOString().slice(0, 10) as LocalDate;
  return daysBetween(startDate, endDate) > 366
    ? {
        allDay: false,
        startDate,
        endDate,
        startMinute: first.getUTCHours() * 60 + first.getUTCMinutes(),
        endMinute: last.getUTCHours() * 60 + last.getUTCMinutes(),
        timeZone: 'UTC',
      }
    : null;
}
