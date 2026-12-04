import type { LocalDate } from '../../shared/types';

export type RegularMethod = 'cycle' | 'weekdays' | 'monthly' | 'halfMonth' | 'personalGap' | 'weekdayGap';
export type RegularCandidates = Partial<Record<RegularMethod, LocalDate>>;
export type RegularScore = { baseline: number; loss: Partial<Record<RegularMethod, number>> };
const dayMs = 86_400_000;
const integerDay = (date: LocalDate) => Date.parse(date) / dayMs;
const asDate = (day: number) => new Date(day * dayMs).toISOString().slice(0, 10) as LocalDate;

function median(values: number[]) {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}
function bestGap(values: number[], radius: number, baseline: number) {
  let best = baseline;
  let support = -1;
  let distance = Infinity;
  for (const gap of values) {
    let count = 0;
    let error = 0;
    for (const value of values) {
      count += Number(Math.abs(gap - value) <= radius);
      error += Math.min(5, Math.abs(gap - value));
    }
    const closerToBaseline = Math.abs(baseline - gap) < Math.abs(baseline - best);
    if (count > support || count === support && (error < distance || error === distance && closerToBaseline)) {
      support = count;
      distance = error;
      best = gap;
    }
  }
  return best;
}

function projectCycle(days: number[], stride: number) {
  const sample = days.slice(-Math.min(18, Math.max(8, 5 * stride)));
  if (sample.length < stride * 2 + 1) return;
  const cycleLengths: number[] = [];
  for (let i = stride; i < sample.length; i++) {
    for (let j = i - stride; j >= 0; j -= stride) cycleLengths.push((sample[i] - sample[j]) * stride / (i - j));
  }
  const period = Math.round(median(cycleLengths));
  if (period < stride || period > 180) return;
  const phases: number[] = [];
  for (let phase = 0; phase < stride; phase++) {
    const past: number[] = [];
    for (let i = phase; i < sample.length; i += stride) past.push(sample[i] - Math.floor(i / stride) * period);
    phases.push(Math.round(median(past)));
  }
  const predicted = (i: number) => phases[i % stride] + Math.floor(i / stride) * period;
  const residuals = sample.map((day, index) => Math.abs(day - predicted(index)));
  const cost = residuals.reduce((sum, error) => sum + Math.min(4, error), 0) / sample.length + 0.12 * stride;
  const day = predicted(sample.length);
  if (day > sample.at(-1)! && cost < 1.4) return { day, cost, period };
}

function evidenceForAlternation(days: number[], stride: number, radius: number) {
  let forecasts = 0;
  let extraHits = 0;
  let savedDays = 0;
  for (let end = Math.max(stride * 2 + 1, days.length - 6); end < days.length; end++) {
    const observed = days.slice(0, end);
    const simpler = projectCycle(observed, 1);
    const alternate = projectCycle(observed, stride);
    if (!simpler || !alternate || simpler.day === alternate.day) continue;
    const outside = (prediction: number) => Math.max(0, Math.abs(prediction - days[end]) - radius);
    const before = outside(simpler.day);
    const after = outside(alternate.day);
    forecasts++;
    extraHits += Number(after === 0) - Number(before === 0);
    savedDays += before - after;
  }
  return forecasts >= 2 && extraHits > 0 && savedDays >= 0;
}

function repeatsAcrossRotations(days: number[], stride: number, period: number) {
  if (days.length < 3 * stride) return false;
  const recent = days.slice(-3 * stride);
  return recent.slice(stride).every((day, index) => day - recent[index] === period);
}

/** A fitted alternating pattern has to improve earlier projections before moving a regular cycle. */
function cycleDate(days: number[], radius: number) {
  const simple = projectCycle(days, 1);
  const recent = days.slice(-6);
  const stableWeeklyMultiple = simple && radius > 0 && simple.period >= 14 && simple.period % 7 === 0
    && recent.slice(1).every((date, index) => Math.abs(date - recent[index] - simple.period) <= radius);
  let best = simple;
  for (const stride of [2, 3, 4, 5]) {
    const alternate = projectCycle(days, stride);
    if (!alternate || best && alternate.cost >= best.cost) continue;
    if (stableWeeklyMultiple && Math.abs(alternate.day - simple.day) > radius
      && !repeatsAcrossRotations(days, stride, alternate.period) && !evidenceForAlternation(days, stride, radius)) continue;
    best = alternate;
  }
  return best?.day;
}

function activeWeekdays(days: number[]) {
  const last = days.at(-1)!;
  const first = Math.max(days[0], last - 27);
  if (last - first < 12) return;
  const weekdayIndex = (day: number) => (day % 7 + 7) % 7;
  const counts = Array<number>(7).fill(0);
  const opportunities = Array<number>(7).fill(0);
  for (let day = first; day <= last; day++) opportunities[weekdayIndex(day)]++;
  for (const day of days) if (day >= first) counts[weekdayIndex(day)]++;
  const active = counts.map((count, index) => count >= 2 && count / opportunities[index] >= 0.59);
  for (let offset = 1; offset <= 7; offset++) {
    if (active[weekdayIndex(last + offset)]) return last + offset;
  }
}

function monthlyDate(days: number[], twiceMonthly: boolean) {
  const dates = days.slice(-10).map(day => new Date(day * dayMs));
  const monthIndex = (date: Date) => date.getUTCFullYear() * 12 + date.getUTCMonth();
  const stride = twiceMonthly ? 2 : 1;
  let start = dates.length - 1;
  while (start >= stride && monthIndex(dates[start]) - monthIndex(dates[start - stride]) === 1) start--;
  const sample = dates.slice(Math.max(0, start - stride + 1));
  if (sample.length < (twiceMonthly ? 5 : 3)) return;
  const targetMonth = monthIndex(sample[sample.length - stride]) + 1;
  const source = twiceMonthly ? sample.filter((_, index) => (sample.length - index) % 2 === 0) : sample;
  const monthStart = (month: number) => Date.UTC(Math.floor(month / 12), month % 12, 1) / dayMs;
  const lastDays = source.map(date => monthStart(monthIndex(date) + 1) - Math.round(date.getTime() / dayMs));
  const dayOfMonth = Math.round(median(source.map(date => date.getUTCDate())));
  const beforeEnd = Math.round(median(lastDays));
  const strategies: ((month: number) => number)[] = [
    month => Math.min(monthStart(month) + dayOfMonth - 1, monthStart(month + 1) - 1),
    month => monthStart(month + 1) - beforeEnd,
  ];
  if (!twiceMonthly) {
    for (const date of source) {
      const weeksFromStart = Math.floor((date.getUTCDate() - 1) / 7);
      const weekday = date.getUTCDay();
      strategies.push(month => {
        const first = monthStart(month);
        const offset = (weekday - new Date(first * dayMs).getUTCDay() + 7) % 7;
        return first + offset + 7 * weeksFromStart;
      });
    }
  }
  let cost = Infinity;
  let next: number | undefined;
  for (const strategy of strategies) {
    const loss = source.reduce((sum, date) => sum + Math.min(5, Math.abs(strategy(monthIndex(date)) - date.getTime() / dayMs)), 0);
    const forecast = strategy(targetMonth);
    if (loss < cost && forecast > days.at(-1)! && forecast < monthStart(targetMonth + 1)) {
      next = forecast;
      cost = loss;
    }
  }
  return cost / source.length <= 2 ? next : undefined;
}

export function regularChoreCandidates(dates: readonly LocalDate[], baseline: LocalDate, radius: number): RegularCandidates {
  const result: RegularCandidates = {};
  if (dates.length < 3) return result;
  const days = dates.slice(-32).map(integerDay);
  if (days.some((day, index) => !Number.isSafeInteger(day) || index > 0 && day <= days[index - 1])) return result;
  const last = days.at(-1)!;
  const baselineDay = integerDay(baseline);
  // Keep a learned alternative close to the plan on which the household already relies.
  const limit = Math.min(14, 3 + 2 * radius);
  const add = (method: RegularMethod, day: number | undefined) => {
    if (day !== undefined && day > last && Math.abs(day - baselineDay) <= limit) result[method] = asDate(day);
  };
  add('cycle', cycleDate(days, radius));
  add('weekdays', activeWeekdays(days));
  add('monthly', monthlyDate(days, false));
  add('halfMonth', monthlyDate(days, true));
  const sample = days.slice(-18);
  const gaps = sample.slice(1).map((day, index) => day - sample[index]);
  const baselineGap = baselineDay - last;
  if (gaps.length >= 3) add('personalGap', last + bestGap(gaps, radius, baselineGap));
  const sameWeekdayGaps = gaps.filter((_, index) => (last - sample[index]) % 7 === 0);
  if (sameWeekdayGaps.length >= 2) add('weekdayGap', last + bestGap(sameWeekdayGaps, radius, baselineGap));
  return result;
}

export function selectRegularChoreMethod(proposals: RegularCandidates, scores: readonly RegularScore[]): RegularMethod | undefined {
  let best: RegularMethod | undefined;
  let bestEvidence = -Infinity;
  const history = scores.slice(-32);
  for (const method of Object.keys(proposals) as RegularMethod[]) {
    // A recent large miss can be the first sign that the routine changed.
    if ((history.at(-1)?.loss[method] ?? 0) >= 3) continue;
    let comparable = 0;
    let weight = 0;
    let hits = 0;
    let advantage = 0;
    let improvement = 0;
    let candidateLoss = 0;
    for (const [index, score] of history.entries()) {
      const loss = score.loss[method];
      if (loss === undefined) continue;
      const w = 0.93 ** (history.length - 1 - index);
      comparable++;
      weight += w;
      hits += w * Number(loss === 0);
      advantage += w * (Number(loss === 0) - Number(score.baseline === 0));
      improvement += w * (score.baseline - loss);
      candidateLoss += w * loss;
    }
    if (comparable < 2 || improvement < -1e-9) continue;
    const usesPhase = method === 'cycle' || method === 'weekdays' || method === 'monthly' || method === 'halfMonth';
    const reliable = usesPhase && hits >= 0.65 * weight && advantage >= -1e-9;
    if (!reliable && advantage < 0.55) continue;
    const evidence = (advantage + 0.15 * improvement / (1 + candidateLoss / weight)) / Math.sqrt(weight)
      + 0.015 * hits / weight;
    if (evidence > bestEvidence) {
      best = method;
      bestEvidence = evidence;
    }
  }
  return best;
}
