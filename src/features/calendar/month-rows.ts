import { addDays } from '../../domain/scheduling/local-date.ts';
import type { LocalDate } from '../../domain/shared/types';

export interface CalendarMonthRow {
  id: string; month: LocalDate; days: readonly (LocalDate | null)[];
  monthStartColumn: number | null; height: number; offset: number;
}
export const MONTH_HEADING_HEIGHT = 38;

type RowGeometry = Omit<CalendarMonthRow, 'height' | 'offset'>;
const geometry = new WeakMap<readonly LocalDate[], readonly RowGeometry[]>();

/** A boundary week becomes two partial rows, with the new month at its actual weekday column. */
export function calendarMonthRows(weeks: readonly LocalDate[], rowHeight: number): CalendarMonthRow[] {
  let shape = geometry.get(weeks);
  if (!shape) {
    const rows: RowGeometry[] = [];
    for (const start of weeks) {
      const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
      const months = [...new Set(days.map(day => `${day.slice(0, 7)}-01` as LocalDate))];
      for (const month of months) {
        const cells = days.map(day => day.slice(0, 7) === month.slice(0, 7) ? day : null);
        const first = cells.indexOf(month); const monthStartColumn = first >= 0 ? first : null;
        rows.push({ id: `${start}:${month}`, month, days: cells, monthStartColumn });
      }
    }
    shape = rows; geometry.set(weeks, rows);
  }
  let offset = 0;
  return shape.map(row => {
    const height = rowHeight + (row.monthStartColumn === null ? 0 : MONTH_HEADING_HEIGHT);
    const result = { ...row, days: [...row.days], height, offset }; offset += height; return result;
  });
}
export function calendarRowForDate(rows: readonly CalendarMonthRow[], date: LocalDate) {
  return rows.findIndex(row => row.days.includes(date));
}

/** Keep existing week geometry when either end is extended during a fling. */
export function createCalendarMonthWindow() {
  let last: { anchor: LocalDate; from: number; through: number; height: number; rows: CalendarMonthRow[] } | undefined;
  return (anchor: LocalDate, from: number, through: number, height: number) => {
    const previous = last?.anchor === anchor && from <= last.through && through >= last.from ? last : undefined;
    if (previous && from === previous.from && through === previous.through && height === previous.height) return previous.rows;
    const build = (first: number, end: number) => calendarMonthRows(
      Array.from({ length: end - first + 1 }, (_, i) => addDays(anchor, (first + i) * 7)), height);
    const prefix = build(from, previous ? previous.from - 1 : through);
    let offset = (prefix.at(-1)?.offset ?? 0) + (prefix.at(-1)?.height ?? 0);
    const position = (row: CalendarMonthRow) => {
      const size = height + (row.monthStartColumn === null ? 0 : MONTH_HEADING_HEIGHT);
      const result = row.offset === offset && row.height === size ? row : { ...row, height: size, offset };
      offset += size;
      return result;
    };
    let rows = prefix;
    if (previous) {
      // A bounded window can evict weeks from either end. Preserve the date
      // arrays of every remaining row so its memoized native preview stays put.
      const first = from <= previous.from ? 0 : calendarRowForDate(previous.rows, addDays(anchor, from * 7));
      const end = through >= previous.through ? previous.rows.length : 1 + calendarRowForDate(previous.rows, addDays(anchor, through * 7 + 6));
      for (let i = first; i < end; i++) rows.push(position(previous.rows[i]));
      if (through > previous.through) rows = rows.concat(build(previous.through + 1, through).map(position));
    }
    last = { anchor, from, through, height, rows };
    return rows;
  };
}
