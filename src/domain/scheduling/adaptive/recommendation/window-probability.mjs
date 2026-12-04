import { buildFeatures } from './window-features.mjs';
const msPerDay = 86_400_000;
const serial = date => Date.parse(date) / msPerDay;
function logOdds(model, row) {
  let result = model.mean;
  for (const tree of model.trees) {
    let node = tree[0];
    while (node.length > 1) node = tree[row[node[0]] <= node[1] ? node[2] : node[3]];
    result += node[0];
  }
  return result;
}
function probabilityNear(points, center, radius) {
  let chance = 0;
  for (const [day, weight] of points) {
    if (Math.abs(day - center) <= radius) chance += weight;
  }
  return chance;
}
export function possibleWindows({
  dates,
  baseline,
  reference,
  radius,
  scores,
  filtered,
  initialDays,
  model,
  includeWindowEvidence
}, temperatures) {
  const bundle = buildFeatures(dates, baseline, radius, scores, filtered, initialDays);
  const sourceDay = serial(dates.at(-1));
  const previous = serial(reference) - sourceDay;
  const raw = bundle.rows.map(([gap, row]) => [gap, logOdds(model, row)]);
  const largest = Math.max(...raw.map(([, score]) => score));
  const centers = new Set([previous]);
  for (const [gap] of raw) {
    for (let offset = -radius; offset <= radius; offset++) {
      if (gap + offset > 0 && Math.abs(gap + offset - previous) <= 7) centers.add(gap + offset);
    }
  }
  const alternatives = temperatures.map(temperature => {
    const chances = raw.map(([day, score]) => [day, Math.exp((score - largest) / temperature)]);
    const sum = chances.reduce((total, [, chance]) => total + chance, 0);
    const previousChance = probabilityNear(chances, previous, radius);
    let best = previous;
    let bestChance = previousChance;
    for (const day of centers) {
      const chance = probabilityNear(chances, day, radius);
      if (chance > bestChance + 1e-9 || Math.abs(chance - bestChance) <= 1e-9 && Math.abs(day - previous) < Math.abs(best - previous)) {
        best = day;
        bestChance = chance;
      }
    }
    return {
      date: new Date((sourceDay + best) * msPerDay).toISOString().slice(0, 10),
      movement: Math.abs(best - previous),
      confidence: bestChance / sum,
      benefit: (bestChance - previousChance) / sum
    };
  });
  return {
    alternatives,
    candidates: bundle.c,
    ...(includeWindowEvidence ? { scoresByDay: raw.map(([gap, value]) => [sourceDay + gap, value]) } : {})
  };
}
