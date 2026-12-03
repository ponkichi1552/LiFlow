interface MonthBounds { from: number; through: number }

/** A half-year extension keeps a full year of reversal room without mounting
 * lightweight native date cells for every year ever visited. */
export function advanceCalendarMonthWindow(before: MonthBounds, direction: -1 | 1): MonthBounds {
  const extension = 26, retainedWeeks = 78, limit = 20_000;
  if (direction === 1) {
    const through = Math.min(limit, before.through + extension);
    return through === before.through ? before : { from: Math.max(before.from, through - retainedWeeks), through };
  }
  const from = Math.max(-limit, before.from - extension);
  return from === before.from ? before : { from, through: Math.min(before.through, from + retainedWeeks) };
}
