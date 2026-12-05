const msPerDay = 86_400_000;
const standardPeriods = [1, 2, 3, 4, 5, 7, 10, 14, 21, 30, 45, 60, 90, 120, 180, 365];
const serial = date => Date.parse(date) / msPerDay;
function likelihood(gap, period, noise) {
  const deviation = duration => Math.exp(-Math.abs(gap - duration) / noise) / (1 + 2 * noise);
  return 0.96 * deviation(period) + 0.035 * deviation(2 * period) + 0.005 * deviation(3 * period) + 0.00002;
}

/** An explicit request for suggested intervals can learn a starting period from prior completions. */
export function inferStartingPeriod(dates, {
  minimumIntervals = 2,
  recency = 0.91,
  prior = 0.32
} = {}) {
  const last = [...new Set(dates)].sort().slice(-22).map(serial);
  if (last.length <= minimumIntervals) return;
  const gaps = last.slice(1).map((day, index) => day - last[index]);
  const candidates = new Set(standardPeriods);
  for (const [index, gap] of gaps.entries()) {
    candidates.add(gap);
    if (index > 0) candidates.add(Math.round((gap + gaps[index - 1]) / 2));
    if (index > 1) candidates.add(Math.round((gap + gaps[index - 1] + gaps[index - 2]) / 3));
  }
  let best;
  for (const period of candidates) {
    if (period < 1 || period > 3650) continue;
    const noise = Math.max(0.50, period * 0.065);
    let support = 0,
      total = 0;
    for (const [index, gap] of gaps.entries()) {
      const weight = recency ** (gaps.length - 1 - index);
      support += weight * Math.log(likelihood(gap, period, noise));
      total += weight;
    }
    // Prefer recognizable week and month durations only while observations are sparse.
    const familiar = standardPeriods.includes(period) ? prior : 0;
    const score = (support + familiar) / total;
    if (!best || score > best.score) best = {
      days: period,
      score
    };
  }
  return best?.days;
}
