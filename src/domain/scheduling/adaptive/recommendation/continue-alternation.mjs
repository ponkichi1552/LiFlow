const dayMs = 86_400_000;
const toDay = date => Date.parse(date) / dayMs;

/** Restore an alternating phase when a completion confirms that the pattern resumed. */
export function continueAlternation({ dates, initialDays, ordinary, radius, issuedOn }) {
  if (dates.length < 9 || !Number.isInteger(radius) || radius < 0 || radius > 3 || !ordinary) return;
  const days = dates.slice(-15).map(toDay);
  const last = days.at(-1);
  const issued = toDay(issuedOn);
  const centre = toDay(ordinary);
  if (last > issued || issued - last > 7 || centre - radius <= issued) return;
  const gaps = days.slice(1).map((date, index) => date - days[index]);
  if (gaps.some(gap => !Number.isInteger(gap) || gap < 2)) return;
  const singleGaps = [...new Set(gaps.filter(gap => gap <= 12))];
  const proposedDays = new Set();
  for (const first of singleGaps) {
    for (const second of singleGaps) {
      if (Math.abs(first - second) < 2) continue;
      const period = first + second;
      if (initialDays !== null && Math.abs(period / 2 - initialDays) > Math.max(1, .30 * initialDays)) continue;
      const pattern = [first, second];
      const exact = [0, 0];
      let phase = 0;
      let recentSkip = false;
      let skips = 0;
      let matched = 0;
      for (const [index, gap] of gaps.entries()) {
        if (gap === pattern[phase]) {
          exact[phase]++;
          phase = 1 - phase;
        } else if (gap === period && Math.min(...exact) >= 3 && skips < 2) {
          skips++;
          recentSkip = index >= gaps.length - 3 && index < gaps.length - 1;
        } else break;
        matched++;
      }
      if (matched === gaps.length && recentSkip) proposedDays.add(last + pattern[phase]);
    }
  }
  if (proposedDays.size !== 1) return;
  const [target] = proposedDays;
  if (target - radius <= issued || Math.abs(target - centre) <= radius || Math.abs(target - centre) > 4) return;
  return new Date(target * dayMs).toISOString().slice(0, 10);
}
