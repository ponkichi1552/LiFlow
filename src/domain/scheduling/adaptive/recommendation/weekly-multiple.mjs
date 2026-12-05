const dayMillis = 86_400_000;
const civilDay = value => Date.parse(value) / dayMillis;
const localDate = value => new Date(value * dayMillis).toISOString().slice(0, 10);
const weeklyOffset = difference => ((difference + 3) % 7 + 7) % 7 - 3;

export function weeklyMultipleCandidate({ dates, latestActual, ordinary, issuedOn, radius, period }) {
  if (!Number.isInteger(period) || period < 7 || period > 35 || period % 7
    || !ordinary || !Number.isInteger(radius) || radius < 0 || radius > 4) return;
  const issue = civilDay(issuedOn);
  const current = civilDay(ordinary);
  const last = civilDay(latestActual);
  if (current - radius <= issue || issue < last || issue - last > Math.min(7, Math.floor(period / 2))
    || Math.abs(current - last - 2 * period) > 3) return;
  const history = [...new Set(dates.map(civilDay))].sort((a, b) => a - b);
  const recent = history.slice(-7);
  if (recent.length < 3 || recent.at(-1) !== last) return;

  const multiples = [];
  for (let index = 1; index < recent.length; index++) {
    const gap = recent[index] - recent[index - 1];
    const multiple = Math.round(gap / period);
    if (multiple < 1 || multiple > 3 || Math.abs(gap - multiple * period) > 2) return;
    multiples.push(multiple);
  }
  if (!multiples.includes(2)) return;
  const directlyObserved = multiples.filter(multiple => multiple === 1).length;
  const stillObserved = multiples.slice(-2).includes(1);
  if (directlyObserved < 2 || !stillObserved) return;

  // The configured period preserves the weekday. Use the middle offset of
  // the observations to tolerate a one-day early or late completion.
  const offsets = recent.map(day => weeklyOffset(day - last)).sort((a, b) => a - b);
  const centre = last + period + offsets[Math.floor(offsets.length / 2)];
  if (centre - radius <= issue || centre === current) return;
  return localDate(centre);
}
