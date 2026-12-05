const dayMillis = 86_400_000;
const modulo = (value, period) => ((value % period) + period) % period;
const offset = (value, period) => modulo(value + Math.floor(period / 2), period) - Math.floor(period / 2);

function fortnightlyPhase(dates) {
  const counts = Array(14).fill(0);
  for (const date of dates) counts[modulo(date, 14)]++;
  let best;
  for (let phase = 0; phase < counts.length; phase++) {
    const exact = counts[phase];
    if (exact < dates.length / 2) continue;
    const near = exact + counts[modulo(phase - 1, 14)] + counts[modulo(phase + 1, 14)];
    if (near < dates.length * .78) continue;
    let previous, ordinary = 0, valid = true;
    for (const date of dates) {
      const tick = date - offset(date - phase, 14);
      if (previous !== undefined) {
        const gap = tick - previous;
        if (gap < 14 || gap > 42) {
          valid = false;
          break;
        }
        if (gap === 14) ordinary++;
      }
      previous = tick;
    }
    if (!valid || ordinary < (dates.length - 1) * .65) continue;
    const weight = (exact + .4 * near) / dates.length + .5 * ordinary / (dates.length - 1);
    if (!best || weight > best.weight) best = { phase, weight };
  }
  return best;
}

/** An extra completion between fortnightly slots and a switch to weekly can imply the same next day. */
export function selectFortnightlySlot({ dates, date, radius, recordedOn, initialDays }) {
  if (initialDays !== 14 || dates.length < 6 || !date || !Number.isInteger(radius) || radius < 0 || radius > 3) return;
  const current = Date.parse(date) / dayMillis;
  const issue = Date.parse(recordedOn) / dayMillis;
  if (current - radius <= issue) return;
  const history = [...new Set(dates.map(value => Date.parse(value) / dayMillis))].sort((a, b) => a - b).slice(-32);
  const last = history.at(-1);
  if (last > issue || issue - last >= 7 || current - last < 11) return;
  let best;
  for (let age = 1; age <= Math.min(5, history.length - 5); age++) {
    const start = history.length - age;
    const gap = history[start] - history[start - 1];
    if (gap < 4 || gap > 10) continue;
    const recent = history.slice(start);
    if (recent.some((day, index) => {
      if (index === 0) return false;
      const days = day - recent[index - 1];
      return days < 4 || days > 17 || Math.abs(offset(days, 7)) > 2;
    })) continue;
    const established = fortnightlyPhase(history.slice(Math.max(0, start - 14), start));
    if (!established || recent.some(day => Math.abs(offset(day - established.phase, 7)) > 2)) continue;
    const untilSlot = modulo(established.phase - last, 14);
    if (untilSlot < 5 || untilSlot > 9) continue;
    const oldSlot = last + untilSlot, weeklySlot = last + 7;
    const low = Math.max(oldSlot, weeklySlot) - radius;
    const high = Math.min(oldSlot, weeklySlot) + radius;
    if (low > high || current <= high) continue;
    // The current recommendation is after high. This is the nearest centre
    // whose unchanged window contains both the fortnightly and weekly slots.
    const centre = high;
    if (centre - radius <= issue || Math.abs(centre - current) > 9) continue;
    const weight = established.weight + age * .05;
    if (!best || weight > best.weight) best = { centre, weight };
  }
  return best ? new Date(best.centre * dayMillis).toISOString().slice(0, 10) : undefined;
}
