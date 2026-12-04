import { monthlyPair } from './month-window.mjs';
import { buildFeatures } from './recurrence-features.mjs';
import { createIntervalFilter } from './interval-filter.mjs';
const msPerDay = 86_400_000;
const serial = date => Date.parse(date) / msPerDay;
const asDate = day => new Date(day * msPerDay).toISOString().slice(0, 10);
function likelihood(features, model) {
  let result = model.mean;
  for (const tree of model.trees) {
    let node = tree[0];
    while (node.length > 1) node = tree[features[node[0]] <= node[1] ? node[2] : node[3]];
    result += node[0];
  }
  return result;
}

/** The caller provides actual completion dates, baseline forecast, original window
 * radius and scores for candidates genuinely issued before their targets. */
export function predictChoreDate({
  dates,
  baseline,
  radius,
  initialDays,
  scores,
  model,
  filter,
  includeWindowEvidence
}) {
  if (dates.length === 0 || !Number.isSafeInteger(radius) || radius < 0) return {
    date: baseline
  };
  const last = serial(dates.at(-1));
  if (!filter) {
    filter = createIntervalFilter(initialDays);
    for (const day of dates) filter.observe(serial(day));
  }
  const {
    rows,
    baseGap,
    c
  } = buildFeatures(dates, baseline, radius, scores, filter.forecast(radius));
  const scoresByDay = includeWindowEvidence ? [] : undefined;
  let baselineScore,
    bestScore = -Infinity,
    nextGap = baseGap;
  for (const [gap, features] of rows) {
    const s = likelihood(features, model);
    scoresByDay?.push([last + gap, s]);
    if (gap === baseGap) baselineScore = s;
    if (s > bestScore) {
      bestScore = s;
      nextGap = gap;
    }
  }
  const selected = bestScore >= baselineScore ? nextGap : baseGap;
  const fitted = asDate(last + selected);
  const subMonthly = monthlyPair(dates, fitted, radius, {
    count: 2,
    coverage: .84,
    spread: 2.9,
    move: 6
  });
  const date = subMonthly?.date ?? fitted;
  const shadow = Object.fromEntries(Object.entries(c).map(([method, candidate]) => [method, asDate(candidate.date)]));
  return {
    date,
    baseline,
    radius,
    shadow,
    ...(scoresByDay ? { scoresByDay } : {})
  };
}
