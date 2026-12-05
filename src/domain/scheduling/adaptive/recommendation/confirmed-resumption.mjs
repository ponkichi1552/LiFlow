const dayMs = 86_400_000;
const serial = value => Date.parse(value) / dayMs;

/** Retain the fitted date once completion receipts confirm an old interval has resumed. */
export function confirmedResumption({ dates, ordinary, rule, radius, issuedOn }) {
  if (dates.length < 11 || radius !== 0) return;
  const target = serial(rule);
  const issued = serial(issuedOn);
  if (serial(ordinary) !== target + 1 || target <= issued) return;
  const days = dates.slice(-17).map(serial);
  const latest = days.at(-1);
  const period = target - latest;
  if (!Number.isInteger(period) || period < 2 || period > 7 || latest > issued || issued - latest > 7) return;
  const gaps = days.slice(1).map((day, index) => day - days[index]);
  if (gaps.some(gap => !Number.isInteger(gap) || gap < 1)) return;
  for (let hiatus = gaps.length - 3; hiatus >= Math.max(7, gaps.length - 7); hiatus--) {
    if (gaps[hiatus] < Math.max(28, period * 4)) continue;
    const earlier = gaps.slice(Math.max(0, hiatus - 8), hiatus);
    if (earlier.filter(gap => gap === period).length < earlier.length - 2
      || earlier.filter(gap => Math.abs(gap - period) > 1).length > 1) continue;
    const resumed = gaps.slice(hiatus + 1);
    if (resumed.some(gap => Math.abs(gap - period) > 1)
      || resumed.filter(gap => gap === period).length * 2 < resumed.length) continue;
    return rule;
  }
}
