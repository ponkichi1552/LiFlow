import { buildFeatures } from './window-features.mjs';
import { inferStartingPeriod } from './infer-initial-days.mjs';
import { createIntervalFilter } from './learned-filter.mjs';
const dayMillis = 86_400_000;
export const serialDay = date => Date.parse(date) / dayMillis;
export const isoDay = value => new Date(value * dayMillis).toISOString().slice(0, 10);

/** Keep the unknown-prior path independent of a catalogue or a user's starting interval. */
export function createUnknownPriorHistory() {
  const filter = createIntervalFilter(null);
  const dates = [];
  const scores = [];
  let previous;
  function observe(date) {
    const day = serialDay(date);
    if (previous) {
      const error = candidate => Math.abs(candidate - day);
      scores.push({
        base: error(previous.baseline),
        ...Object.fromEntries(Object.entries(previous.candidates).map(([method, data]) => [method, error(data.date)]))
      });
      if (scores.length > 16) scores.shift();
    }
    dates.push(date);
    filter.observe(day);
    const interval = inferStartingPeriod(dates, {
      minimumIntervals: 1
    });
    if (interval === undefined) return;
    const baseline = day + interval;
    const bundle = buildFeatures(dates, isoDay(baseline), 0, scores, filter.forecast(0), interval);
    previous = {
      baseline,
      candidates: bundle.c
    };
    return {
      rows: bundle.rows,
      baseline,
      day,
      interval
    };
  }
  return {
    observe
  };
}
function scoresByDay(issuance, model) {
  return issuance.rows.map(([gap, features]) => {
    let score = model.mean;
    for (const tree of model.trees) {
      let split = tree[0];
      while (split.length > 1) split = tree[features[split[0]] <= split[1] ? split[2] : split[3]];
      score += split[0];
    }
    return [issuance.day + gap, score];
  });
}
export function scoreUnknownPrior(issuance, model) {
  if (!issuance) return;
  let prediction;
  let bestScore = -Infinity;
  const scores = scoresByDay(issuance, model);
  for (const [day, score] of scores) {
    if (score > bestScore || score === bestScore && Math.abs(day - issuance.baseline) < Math.abs(prediction - issuance.baseline)) {
      prediction = day;
      bestScore = score;
    }
  }
  if (prediction !== undefined) return { date: prediction, scores, baseline: issuance.baseline, interval: issuance.interval };
}

export function predictUnknownPrior(issuance, model) {
  return scoreUnknownPrior(issuance, model)?.date;
}
