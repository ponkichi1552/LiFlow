const MS_DAY = 86_400_000;
const serial = value => typeof value === 'number' ? value : Date.parse(value) / MS_DAY;
const asDate = day => new Date(day * MS_DAY).toISOString().slice(0, 10);
const monthOf = day => {
  const date = new Date(day * MS_DAY);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
};
const start = month => Date.UTC(Math.floor(month / 12), month % 12, 1) / MS_DAY;
const mday = day => day - start(monthOf(day)) + 1;
const weightedMean = xs => xs.reduce((t, x, i) => t + x * .88 ** (xs.length - 1 - i), 0) / xs.reduce((n, _, i) => n + .88 ** (xs.length - 1 - i), 0);
function fitPosition(samples, nextMonth, radius, comparisonDate) {
  const variations = [];
  const positions = samples.map(d => mday(d));
  const untilEnd = samples.map(d => start(monthOf(d) + 1) - 1 - d);
  const nearMonthEnd = untilEnd.filter(days => days <= 4).length >= Math.ceil(samples.length * .85);
  const alignedEnd = start(nextMonth + 1) - 1 - radius;
  const fits = [{
    values: positions,
    position: (m, b) => Math.min(start(m) + b - 1, start(m + 1) - 1)
  }, {
    values: untilEnd,
    position: (m, b) => Math.max(start(m), start(m + 1) - 1 - b)
  }];
  for (const {
    values,
    position
  } of fits) {
    const first = Math.min(...values) - radius,
      last = Math.max(...values) + radius;
    for (let center = first; center <= last; center++) {
      const interior = m => Math.max(start(m) + radius, Math.min(start(m + 1) - 1 - radius, position(m, center)));
      const distances = samples.map(date => Math.abs(date - interior(monthOf(date))));
      const missed = distances.map(distance => Math.max(0, distance - radius));
      const coverage = weightedMean(missed.map(loss => +(loss === 0)));
      const harm = weightedMean(missed);
      const spread = weightedMean(distances);
      const date = interior(nextMonth);
      variations.push({
        date,
        coverage,
        harm,
        spread,
        score: coverage - 0.035 * harm - 0.018 * spread - 0.003 * Math.abs(date - comparisonDate)
      });
    }
  }
  variations.sort((a, b) => b.score - a.score || a.spread - b.spread);
  const best = variations[0];
  if (nearMonthEnd) {
    const fromEnd = variations.find(candidate => candidate.date === alignedEnd);
    if (fromEnd && fromEnd.coverage + 0.06 >= best.coverage) return fromEnd;
  }
  return best;
}
export function monthlyPair(dates, baseline, radius, options = {}) {
  if (dates.length < 5 || radius < 1) return;
  const last = serial(dates.at(-1));
  const nominal = serial(baseline);
  const current = monthOf(last);
  const byMonth = new Map();
  for (const raw of dates.slice(-16)) {
    const day = serial(raw),
      month = monthOf(day);
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month).push(day);
  }
  const eligible = [];
  const lookback = options.lookback ?? 5;
  let complete = 0,
    total = 0;
  for (let month = current - lookback; month < current; month++) {
    const batch = byMonth.get(month);
    if (batch || byMonth.keys().next().value < month) total++;
    if (batch?.length !== 2) continue;
    if (batch[1] - batch[0] < 7) continue;
    complete++;
    eligible.push(batch);
  }
  if (eligible.length < (options.count ?? 2) || complete / total < (options.density ?? .75)) return;
  const targets = (phase, month) => fitPosition(eligible.map(values => values[phase]), month, radius, nominal);
  const earlier = targets(0, current);
  const later = targets(1, current);
  if (later.date - earlier.date < 7 || earlier.coverage < (options.coverage ?? .75) || later.coverage < (options.coverage ?? .75) || Math.max(earlier.spread, later.spread) > (options.spread ?? 2.4)) return;
  const already = byMonth.get(current);
  if (!already || already.length > 2) return;
  const next = already.length === 1 && Math.abs(last - earlier.date) < Math.abs(last - later.date) && later.date > last ? later : targets(0, current + 1);
  if (next.date <= last || Math.abs(next.date - nominal) > (options.move ?? 5)) return;
  // Credible evidence must cover the observed dates. A larger display window is never inferred here.
  return {
    date: asDate(next.date),
    coverage: next.coverage,
    scatter: next.spread,
    months: eligible.length
  };
}
