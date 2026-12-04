const mod = (a, b) => (a % b + b) % b;
const center = arr => {
  const a = arr.sort((a, b) => a - b),
    i = a.length >> 1;
  return a.length % 2 ? a[i] : .5 * (a[i - 1] + a[i]);
};
const charge = [0, 1.7, 2.8, 3.5, 4.1, 4.5];
function model(sample, period, k, centers) {
  const p = period,
    n = sample.length;
  const nearest = Array(p),
    rank = Array(p);
  for (let t = 0; t < p; t++) {
    let a,
      best = Infinity,
      index = 0;
    for (let j = 0; j < k; j++) {
      const c = centers[j],
        v = c + Math.round((t - c) / p) * p,
        d = Math.abs(t - v);
      if (d < best) {
        a = v;
        index = j;
        best = d;
      }
    }
    nearest[t] = a;
    rank[t] = index + Math.floor(a / p) * k;
  }
  let error = 0,
    lastIndex,
    firstIndex,
    dupes = 0,
    exact = 0,
    tail = 0,
    weight = 0;
  for (let i = 0; i < n; i++) {
    const x = sample[i],
      bucket = Math.floor(x / p),
      r = x - bucket * p,
      pos = bucket * k + rank[r],
      e = Math.abs(r - nearest[r]);
    const w = .65 + .35 * i / (n - 1);
    error += charge[Math.min(5, e)] * w;
    weight += w;
    if (i >= n - 3) tail += charge[Math.min(5, e)];
    exact += +(e === 0);
    if (lastIndex !== undefined && pos <= lastIndex) dupes++;
    if (firstIndex === undefined) firstIndex = pos;
    lastIndex = pos;
  }
  const gaps = Math.max(0, lastIndex - firstIndex - (n - 1) + dupes);
  // Long missing stretches should not assert unobserved chore completions.
  const nominal = lastIndex + 1;
  let next = Math.floor(nominal / k) * p + centers[mod(nominal, k)];
  if (next <= sample[n - 1]) return;
  const cost = error / weight + (2.6 * gaps + 5.1 * dupes + 2.3 + 1.2 * k) / n + 0.08 * (tail / 3) + (p % 7 === 0 ? 0 : 0.04);
  return {
    date: next,
    cost,
    n,
    period: p,
    k,
    gaps,
    dupes,
    support: exact / n
  };
}
export function slotCandidate(days) {
  const samples = [8, 18, 32];
  let best;
  for (const len of samples) {
    const sample = days.slice(-len),
      n = sample.length;
    if (n < 3 || n !== len && len !== samples[0] && n <= samples[samples.indexOf(len) - 1]) continue;
    const periods = new Set([7, 14, 21, 28]);
    for (let k = 1; k <= Math.min(5, n - 2); k++) {
      const gaps = sample.slice(k).map((x, i) => x - sample[i]),
        m = Math.round(center(gaps));
      periods.add(m - 1);
      periods.add(m);
      periods.add(m + 1);
    }
    for (const p of periods) {
      if (p < 1 || p > 65 || sample.at(-1) - sample[0] < p * 1.25) continue;
      const hist = Array(p).fill(0);
      for (let i = 0; i < n; i++) hist[mod(sample[i], p)] += 1 + 0.12 * i / n;
      const ranked = Array.from({
        length: p
      }, (_, i) => i).filter(i => hist[i] > 0).sort((a, b) => hist[b] - hist[a]);
      const expected = n * p / (sample.at(-1) - sample[0] + 1);
      for (let k = Math.max(1, Math.floor(expected) - 1); k <= Math.min(7, Math.ceil(expected) + 1, ranked.length); k++) {
        const centers = ranked.slice(0, k).sort((a, b) => a - b);
        const v = model(sample, p, k, centers);
        if (v && (!best || v.cost < best.cost)) best = v;
      }
    }
  }
  return best;
}
