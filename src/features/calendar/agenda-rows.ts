import { addDays } from '../../domain/scheduling/local-date.ts';
import type { LocalDate } from '../../domain/shared/types';

export type CalendarAgendaRow = { anchor: LocalDate; from: LocalDate; through: LocalDate; empty: boolean };

/** Keep real dates and month boundaries while folding runs of known empty days. */
export function calendarAgendaRows(anchor: LocalDate, length: number, isEmpty: (day: LocalDate) => boolean): CalendarAgendaRow[] {
  const rows: CalendarAgendaRow[] = [];
  let firstEmpty: LocalDate | undefined;
  let lastEmpty: LocalDate | undefined;
  const flush = () => {
    if (!firstEmpty || !lastEmpty) return;
    if (addDays(firstEmpty, 1) < lastEmpty) rows.push({ anchor, from: firstEmpty, through: lastEmpty, empty: true });
    else {
      rows.push({ anchor, from: firstEmpty, through: firstEmpty, empty: true });
      if (firstEmpty !== lastEmpty) rows.push({ anchor, from: lastEmpty, through: lastEmpty, empty: true });
    }
    firstEmpty = undefined;
    lastEmpty = undefined;
  };
  for (let offset = 0; offset < length; offset++) {
    const day = addDays(anchor, offset);
    const empty = isEmpty(day);
    if (!empty || offset === 0) {
      flush();
      rows.push({ anchor, from: day, through: day, empty });
      continue;
    }
    if (lastEmpty && lastEmpty.slice(0, 7) !== day.slice(0, 7)) flush();
    firstEmpty ??= day;
    lastEmpty = day;
  }
  flush();
  return rows;
}
