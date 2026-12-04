import { buildFeatures as original } from './candidate-features.mjs';
import { regimeEvidence } from './period-changes.mjs';
import { rotation } from './rotation-forecast.mjs';
import { rotationCandidate } from './rotation-alignment.mjs';
const serial = date => Date.parse(date) / 86400000;
const median = xs => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted.length % 2 ? sorted[sorted.length >> 1] : (sorted[(sorted.length >> 1) - 1] + sorted[sorted.length >> 1]) / 2;
};
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
const mod = (day, period) => (day % period + period) % period;
const clip = value => Math.fround(Math.max(-60, Math.min(60, Number.isFinite(value) ? value : 0)));
function orderHypothesis(history, count, duration) {
  const series = history.slice(-duration);
  if (series.length < 2 * count + 1) return;
  const slopes = [];
  for (let i = count; i < series.length; i++) for (let j = i - count; j >= 0; j -= count) slopes.push((series[i] - series[j]) * count / (i - j));
  const period = Math.round(median(slopes));
  if (period < count || period > 65) return;
  const votes = [];
  for (let i = series.length - count, cycles = 1; i >= 0; i -= count, cycles++) votes.push(series[i] + period * cycles);
  const score = mean(slopes.map(s => Math.max(0, 1 - Math.abs(s - period) / Math.max(2, period * .12))));
  return {
    period,
    votes,
    score
  };
}
function weekdayHistory(history, maxDays) {
  const last = history.at(-1),
    start = Math.max(history[0], last - maxDays + 1);
  const opportunities = Array(7).fill(0),
    done = Array(7).fill(0);
  for (let i = start; i <= last; i++) opportunities[mod(i, 7)]++;
  for (const day of history) if (day >= start) done[mod(day, 7)]++;
  return done.map((count, weekday) => (count + .10) / (opportunities[weekday] + .50));
}
export function buildFeatures(dates, b, r, scores, filtered) {
  const prior = original(dates, b, r, scores, filtered);
  const history = dates.slice(-33).map(serial),
    baseline = serial(b),
    last = history.at(-1);
  const gaps = history.slice(1).map((d, i) => d - history[i]);
  const middle = gaps.length ? median(gaps) : baseline - last;
  const first = h => h.slice(0, Math.min(4, h.length));
  const priorPeriod = Math.max(1, Math.round(middle));
  const periodEvidence = rotation(history, priorPeriod);
  const regime = regimeEvidence(history, baseline, r, priorPeriod);
  const aligned = rotationCandidate(history);
  const weekdays = [15, 27].map(days => weekdayHistory(history, days));
  const offsets = [1, 2, 3, 4].map(count => [8, 23].map(duration => orderHypothesis(history, count, duration)));
  for (const [gap, row] of prior.rows) {
    const target = last + gap;
    const extra = [];
    for (const window of weekdays) {
      const upcoming = window[mod(target, 7)];
      const previousDays = Array.from({
        length: Math.min(8, gap - 1)
      }, (_, i) => window[mod(last + i + 1, 7)]);
      extra.push(upcoming, upcoming - Math.max(-1, ...previousDays), window[mod(last, 7)]);
    }
    for (const durations of offsets) for (const fit of durations) {
      const votes = fit?.votes ?? [];
      const recent = first(votes);
      const relative = target - (votes.length ? median(votes) : baseline);
      extra.push(fit?.score ?? 0, relative, mean(votes.map(d => Number(Math.abs(target - d) <= r))), mean(recent.map(d => 1 / (1 + Math.abs(target - d)))));
    }
    extra.push(periodEvidence ? target - periodEvidence.day : 25, periodEvidence?.value ?? 0, periodEvidence?.count ?? 0, regime.phase ? target - regime.phase.day : 25, regime.phase?.strength ?? 0, regime.cycle ? target - regime.cycle.day : 25, regime.cycle?.reliability ?? 0, Math.abs(gap - middle), mean(gaps.slice(-6).map(value => Math.abs(value - middle))));
    extra.push(aligned ? target - aligned.next : 25, aligned?.positions ?? 0, aligned?.period ?? 0, aligned?.agreement ?? 0, aligned?.exact ?? 0, aligned?.consecutive ?? 0, aligned?.score ?? 8);
    row.push(...extra.map(clip));
  }
  return prior;
}
