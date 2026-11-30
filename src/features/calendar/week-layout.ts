import { addDays } from '../../domain/scheduling/local-date.ts';
import type { LocalDate } from '../../domain/shared/types.ts';
import { timelineDayMinutes, weekStart } from './layout.ts';

export const weekHours = Array.from({ length: timelineDayMinutes / 60 + 1 }, (_, hour) => hour);

export function weekHourLabelColumns(days: readonly LocalDate[], isBlocked: (day: LocalDate, minute: number) => boolean) {
  const center = Math.floor(days.length / 2);
  const preferredDays = [days[center], days[center - 1], days[center + 1]];
  return weekHours.map(hour => preferredDays.find(day => day && !isBlocked(day, hour * 60)));
}

export function calendarWeekDays(date: LocalDate, start = weekStart(date)): LocalDate[] {
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}
export function calendarWeekLabel(date: LocalDate, from = weekStart(date)) {
  const through = addDays(from, 6);
  const label = (day: LocalDate, year = false) => `${year ? `${Number(day.slice(0, 4))}年` : ''}${Number(day.slice(5, 7))}月${Number(day.slice(-2))}日`;
  return `${label(from, from.slice(0, 4) !== through.slice(0, 4))}〜${from.slice(0, 7) === through.slice(0, 7) ? `${Number(through.slice(-2))}日` : label(through, from.slice(0, 4) !== through.slice(0, 4))}`;
}
