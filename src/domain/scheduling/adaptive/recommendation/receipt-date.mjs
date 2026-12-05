import weights from './receipt-date-weights.json';

const dayMillis = 86_400_000;
const serialDay = date => Date.parse(date) / dayMillis;
const periods = [3, 4, 5, 6, 7, 8, 10, 14, 21, 28];
const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;

function monthPosition(day) {
  const date = new Date(day * dayMillis);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const week = date.getUTCDay();
  const dayOfMonth = date.getUTCDate();
  const remaining = Date.UTC(year, month + 1, 0) / dayMillis - day;
  return { dayOfMonth, remaining, week, ordinal: Math.floor((dayOfMonth - 1) / 7),
    ordinalFromEnd: Math.floor(remaining / 7), month: year * 12 + month };
}

function periodEvidence(day, period, earliest, last, seen) {
  let possible = 0;
  let exact = 0;
  let nearby = 0;
  let recent = 0;
  for (let match = day - period; match >= earliest && day - match <= 110; match -= period) {
    if (match > last) continue;
    possible++;
    if (seen.has(match)) {
      exact++;
      if (possible <= 3) recent++;
    }
    if (seen.has(match) || seen.has(match - 1) || seen.has(match + 1)) nearby++;
  }
  return [(.5 + exact) / (2 + possible), (.5 + nearby) / (2 + possible), (.5 + recent) / (2 + Math.min(3, possible))];
}

function nativeEvidence(native, day, center) {
  const values = native?.scores;
  const score = values?.get(day);
  const centerScore = values?.get(center);
  return [Number(Boolean(values)), Number(score !== undefined), score ?? 0, centerScore ?? 0,
    (score ?? centerScore ?? 0) - (centerScore ?? score ?? 0),
    values && score !== undefined ? [...values.values()].filter(other => other > score).length : 0,
    native ? day - native.baseline : 0, native?.interval ?? 0];
}

/** The feature order is part of the compact 89-column model. */
export function receiptDateFeatures({ dates, date, radius, recordedOn, initialDays, ruleDate, alternatives }, native) {
  if (dates.length < 2 || radius > 3) return [];
  const center = serialDay(date);
  const issued = serialDay(recordedOn);
  if (center - radius <= issued || center > issued + 45) return [];
  const recorded = dates.map(serialDay);
  if (recorded.some(day => !Number.isFinite(day) || day > issued)) return [];

  const families = [[ruleDate], ...alternatives, []].map(dates => dates.map(serialDay).filter(day => day - radius > issued));
  const candidates = new Set([center, ...families.flat(), ...(native?.scores.keys() ?? [])]);
  const eligible = [...candidates].filter(day => day - radius > issued && Math.abs(day - center) <= 2).sort((a, b) => a - b);
  if (eligible.length < 2) return [];

  const observed = [...new Set(recorded)].sort((a, b) => a - b).slice(-45);
  const seen = new Set(observed);
  const last = observed.at(-1);
  const earliest = observed[0];
  const gaps = observed.slice(1).map((day, index) => day - observed[index]);
  const recent = gaps.slice(-4);
  const recentMean = mean(recent);
  const elapsed = [initialDays ?? 0, Number(initialDays === null), radius, Math.min(dates.length, 48),
    issued - last, center - issued, center - last, Math.min(gaps.at(-1) ?? 0, 60), Math.min(recentMean, 60),
    Math.min(mean(recent.map(gap => Math.abs(gap - recentMean))), 60), Math.min(Math.max(...recent, 0), 60),
    observed.length / Math.max(1, Math.min(last - earliest + 1, 370))];
  const positions = observed.slice(-28).reverse().map(monthPosition);
  const latestMonth = positions[0].month;
  const firstMonth = positions.at(-1).month;
  const monthCounts = new Map();
  for (const position of positions) monthCounts.set(position.month, (monthCounts.get(position.month) ?? 0) + 1);
  const completeMonthMean = mean([...monthCounts].filter(([month]) => month !== latestMonth && month !== firstMonth).map(([, count]) => count));
  const share = predicate => positions.filter(predicate).length / positions.length;

  return eligible.map(day => {
    const { dayOfMonth, remaining, week, ordinal, ordinalFromEnd, month } = monthPosition(day);
    const recurrence = periods.flatMap(period => periodEvidence(day, period, earliest, last, seen));
    const calendar = [dayOfMonth, remaining, ordinal, ordinalFromEnd, month - latestMonth, monthCounts.get(latestMonth), completeMonthMean,
      share(prior => prior.dayOfMonth === dayOfMonth),
      share(prior => Math.abs(prior.dayOfMonth - dayOfMonth) <= 1),
      share(prior => Math.abs(prior.dayOfMonth - dayOfMonth) <= 2),
      share(prior => prior.remaining === remaining),
      share(prior => Math.abs(prior.remaining - remaining) <= 1),
      share(prior => Math.abs(prior.remaining - remaining) <= 2),
      share(prior => prior.week === week && prior.ordinal === ordinal),
      share(prior => prior.week === week && prior.ordinalFromEnd === ordinalFromEnd)];
    const agreement = families.flatMap(days => [days.length,
      days.filter(value => value === day).length / Math.max(1, days.length),
      days.filter(value => Math.abs(value - day) <= radius).length / Math.max(1, days.length)]);
    return { day, features: [...elapsed, day - center, Math.abs(day - center), day - issued, day - last,
      week, Number(week === 0 || week === 6), Math.min(10, dayOfMonth), Math.min(10, remaining),
      gaps.slice(-7).filter(gap => gap === day - last).length, ...recurrence, ...calendar,
      ...nativeEvidence(native, day, center), ...agreement].map(Math.fround) };
  });
}

function score(features) {
  let value = weights.mean;
  for (const tree of weights.trees) {
    let node = tree[0];
    while (node.length > 1) node = tree[features[node[0]] <= node[1] ? node[2] : node[3]];
    value += node[0];
  }
  return value;
}

export function selectReceiptDate(input, native) {
  const rows = receiptDateFeatures(input, native);
  const center = rows.find(row => row.day === serialDay(input.date));
  if (!center) return;
  let best = score(center.features) + (input.initialDays === null ? .25 : .9);
  let selected;
  for (const row of rows) {
    if (row === center) continue;
    const value = score(row.features);
    if (value > best) {
      best = value;
      selected = row.day;
    }
  }
  return selected === undefined ? undefined : new Date(selected * dayMillis).toISOString().slice(0, 10);
}
