const dayMs = 86_400_000;
const dayNumber = date => Date.parse(date) / dayMs;

/** Keep an established initial weekly multiple until the alternative has historical support. */
export function keepsInitialPeriod(dates, initialDays, baseline, choice, {
  support = 12,
  alignment = 2,
  minMove = 1
} = {}) {
  if (!Number.isInteger(initialDays) || initialDays < 10 || initialDays % 7 !== 0 || dates.length === 0 || dates.length > support + 1) return false;
  const from = dayNumber(dates.at(-1));
  const oldDate = dayNumber(baseline);
  if (Math.abs(oldDate - from - initialDays) > 1 || Math.abs(dayNumber(choice) - oldDate) < minMove) return false;
  const recent = dates.slice(-6).map(dayNumber);
  const gaps = recent.slice(1).map((date, i) => date - recent[i]);
  return gaps.every(gap => Math.abs(gap - initialDays) <= alignment) && (gaps.length < 2 || gaps.some(gap => Math.abs(gap - initialDays) <= 1));
}

/** Protect a recently learned exact interval until a competing pattern has more observations. */
export function keepsRecentlyLearnedPeriod({ dates, initialDays, baseline, radius }, choice) {
  if (dates.length < 4 || dates.length > 6 || radius < 1
    || Math.abs(dayNumber(choice) - dayNumber(baseline)) <= radius) return false;
  const recent = dates.slice(-4).map(dayNumber);
  const interval = dayNumber(baseline) - recent.at(-1);
  return interval > 0 && Math.abs(interval - initialDays) > radius
    && recent.slice(1).every((date, index) => date - recent[index] === interval);
}
