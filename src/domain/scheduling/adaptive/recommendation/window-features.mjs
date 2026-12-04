import { buildFeatures as existing } from './recurrence-features.mjs';
import { keepsInitialPeriod } from './initial-period.mjs';
const msPerDay = 86_400_000;
const serial = date => Date.parse(date) / msPerDay;
const weekday = day => ((day + 4) % 7 + 7) % 7;
const clip = value => Math.fround(Math.max(-60, Math.min(60, value)));
const mean = xs => xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : 0;
function summarizeOffsets(intervals, period) {
  const offsets = intervals.map(value => value - period);
  const mid = mean(offsets);
  let reversed = 0,
    offsetPairs = 0,
    renewed = 0;
  for (const [i, offset] of offsets.entries()) {
    const prior = offsets[i - 1];
    if (i === 0 || prior === 0) continue;
    offsetPairs++;
    reversed += Number(prior + offset === 0);
    renewed += Number(offset === 0);
  }
  return [mid, mean(offsets.map(Math.abs)), reversed / Math.max(1, offsetPairs), renewed / Math.max(1, offsetPairs), mean(offsets.map(offset => Number(offset === 0)))];
}
function distributionForPeriod(history, period) {
  const weights = new Map();
  const last = history.at(-1);
  for (const [i, day] of history.entries()) {
    const cycles = Math.floor((last - day) / period) + 1;
    const target = day + cycles * period;
    const normalized = target - last;
    const weight = 0.90 ** (history.length - i - 1);
    weights.set(normalized, (weights.get(normalized) ?? 0) + weight);
  }
  return weights;
}
function calendarSeparation(history, intervals) {
  const result = [];
  for (const stride of [1, 2]) {
    const spans = history.slice(stride).map((day, i) => day - history[i]);
    result.push(mean(spans.map(span => Number(Math.abs(span - 28) <= 1))), mean(spans.map(span => Number(span >= 30 && span <= 32))), mean(spans.slice(-7).map(span => Math.abs(span - 28))), mean(spans.slice(-7).map(span => Math.abs(span - 30.4375))));
  }
  result.push(mean(intervals.slice(-4).map(n => Number(Math.abs(n - 7) <= 1))), mean(intervals.slice(-4).map(n => Number(Math.abs(n - 14) <= 1))));
  return result;
}
export function buildFeatures(dates, baseline, radius, scores, filtered, initialDays) {
  const values = existing(dates, baseline, radius, scores, filtered);
  const history = dates.slice(-26).map(serial);
  const last = history.at(-1);
  const intervals = history.slice(1).map((day, i) => day - history[i]);
  const suppliedPeriod = Math.max(1, Math.round(initialDays));
  const hasPrior = keepsInitialPeriod(dates, suppliedPeriod, baseline, dates.at(-1)) ? 1 : 0;
  const perWeek = [7, 14].map(period => distributionForPeriod(history, period));
  const fixedEvidence = [7, 14, suppliedPeriod].flatMap(period => [...summarizeOffsets(intervals, period), ...summarizeOffsets(intervals.slice(-7), period)]);
  const separation = calendarSeparation(history, intervals);
  for (const [gap, row] of values.rows) {
    const support = perWeek.flatMap(distribution => {
      let near = 0,
        total = 0;
      for (const [days, weight] of distribution) {
        if (Math.abs(gap - days) <= radius) near += weight;
        total += weight;
      }
      return [(distribution.get(gap) ?? 0) / total, near / total];
    });
    row.push(...[suppliedPeriod, gap - suppliedPeriod, Math.abs(gap - suppliedPeriod), hasPrior, weekday(last), weekday(last + gap), Math.abs(values.baseGap - suppliedPeriod), gap - 7, gap - 14, ...support, ...fixedEvidence, ...separation].map(clip));
  }
  return values;
}
