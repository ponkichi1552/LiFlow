const median = values => {
  const a = [...values].sort((x, y) => x - y);
  return a.length % 2 ? a[a.length >>> 1] : (a[(a.length >>> 1) - 1] + a[a.length >>> 1]) / 2;
};
const offsetCost = d => [0, 2.25, 3.4, 4.2, 4.9, 5.4, 5.7][Math.min(6, Math.abs(d))];
function positionCenter(series) {
  const mid = median(series);
  let best = series.at(-1),
    loss = Infinity;
  for (const candidate of new Set(series)) {
    const v = series.reduce((s, x, i) => s + offsetCost(x - candidate) * (1 + .16 * i / series.length), 0) + .01 * Math.abs(candidate - mid);
    if (v < loss) {
      best = candidate;
      loss = v;
    }
  }
  return best;
}
function makeSlots(sample, k, p) {
  const positions = [];
  for (let i = 0; i < k; i++) {
    const values = [];
    for (let j = i; j < sample.length; j += k) values.push(sample[j] - Math.floor(j / k) * p);
    positions.push(positionCenter(values));
  }
  if (positions.some((x, i) => i > 0 && x <= positions[i - 1]) || positions.at(-1) >= positions[0] + p) return;
  return positions;
}
function evaluate(sample, p, phase) {
  const k = phase.length;
  const slotAt = i => phase[(i % k + k) % k] + Math.floor(i / k) * p;
  let cumulative = 0,
    consecutive = 0,
    recent = 0,
    inside = 0,
    misses = 0,
    prevIndex,
    ix = 0;
  const residuals = [];
  for (let i = 0; i < sample.length; i++) {
    const day = sample[i],
      cycle = Math.floor((day - phase[0]) / p);
    let best,
      error = Infinity,
      cost = Infinity;
    for (let index = (cycle - 1) * k; index < (cycle + 2) * k; index++) {
      if (prevIndex !== undefined && index <= prevIndex) continue;
      const e = Math.abs(slotAt(index) - day);
      const price = offsetCost(e) + .95 * Math.min(5, Math.max(0, prevIndex === undefined ? 0 : index - prevIndex - 1));
      if (price < cost || price === cost && e < error) {
        cost = price;
        error = e;
        best = index;
      }
    }
    if (best === undefined) return;
    if (prevIndex !== undefined) misses += Math.max(0, best - prevIndex - 1);
    prevIndex = best;
    ix = best;
    residuals.push(error);
    inside += +(error === 0);
    cumulative += cost;
    if (i >= sample.length - 4) recent += cost;
    consecutive = error <= 1 ? consecutive + 1 : 0;
  }
  let next = slotAt(ix + 1);
  if (next <= sample.at(-1)) return;
  const n = sample.length;
  const score = (cumulative + 1.35 * k + 2.4) / n + .15 * recent / Math.min(4, n) + .3 * Math.min(1, misses / n);
  return {
    next,
    period: p,
    phase,
    nextIndex: ix + 1,
    positions: k,
    score,
    exact: inside / n,
    consecutive,
    n,
    recent: recent / Math.min(4, n),
    residuals
  };
}
export function rotationCandidate(days) {
  const origins = [];
  for (const limit of [8, 15, 26, 40]) {
    if (days.length < 4 || limit > 8 && days.length <= [8, 15, 26][[15, 26, 40].indexOf(limit)]) continue;
    const sample = days.slice(-limit),
      n = sample.length;
    for (let k = 1; k <= Math.min(7, Math.floor((n - 1) / 2)); k++) {
      const spans = [];
      for (let i = k; i < n; i++) for (let j = i - k; j >= 0; j -= k) spans.push((sample[i] - sample[j]) * k / (i - j));
      const estimated = median(spans);
      for (const p of new Set([Math.round(estimated), Math.floor(estimated), Math.ceil(estimated), 7 * Math.round(estimated / 7)])) {
        if (p < k || p > 120 || Math.abs(estimated - p) > 1.6) continue;
        const phases = makeSlots(sample, k, p);
        if (!phases) continue;
        const z = evaluate(sample, p, phases);
        if (z) origins.push(z);
      }
    }
  }
  if (!origins.length) return;
  origins.sort((a, b) => a.score - b.score);
  const top = origins[0];
  let mass = 0,
    total = 0;
  for (const o of origins) {
    if (o.score > top.score + 1.1) break;
    const w = Math.exp(-3 * (o.score - top.score));
    total += w;
    mass += w * +(o.next === top.next);
  }
  return {
    ...top,
    agreement: mass / total
  };
}

/** Estimate a change in phase or cycle length from completions which followed a previously fitted rotation. */
