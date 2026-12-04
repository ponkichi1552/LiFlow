import { candidates } from './candidate-dates.mjs';
const MS = 86400000,
  un = d => Date.parse(d) / MS,
  mod = (x, y) => (x % y + y) % y;
const median = arr => {
  const a = arr.sort((x, y) => x - y);
  return a.length % 2 ? a[a.length >> 1] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
};
export const names = ['phase', 'short', 'slots', 'weekday', 'monthly', 'half', 'renew'];
export function buildFeatures(dates, b, r, scores, filtered) {
  const ds = dates.slice(-40).map(un),
    n = ds.length,
    last = ds.at(-1),
    base = un(b),
    baseGap = base - last;
  const gaps = ds.slice(1).map((d, i) => d - ds[i]),
    tail = gaps.slice(-12);
  const med = tail.length ? median([...tail]) : baseGap;
  const mad = tail.length ? median(tail.map(x => Math.abs(x - med))) : 0;
  const c = candidates(dates, b, r);
  const pred = new Set([baseGap]);
  const max = Math.max(3 + baseGap, Math.min(120, Math.round(med * 1.8 + 5)));
  const put = g => {
    if (Number.isInteger(g) && g >= 1 && g <= Math.max(max, baseGap) && Math.abs(g - baseGap) <= Math.max(14, 3 * r + 5)) pred.add(g);
  };
  if (filtered) put(filtered.gap);
  for (const v of Object.values(c)) put(v.date - last);
  for (const g of tail) put(g);
  for (let i = 0; i < Math.min(10, max); i++) put(i + 1);
  for (const g of [...pred]) {
    put(g - 1);
    put(g + 1);
  }
  const weekday = d => mod(d + 4, 7);
  const wd = weekday(last),
    h = ds.slice(-25);
  const maxVector = 60;
  const bounded = x => Math.fround(Math.max(-maxVector, Math.min(maxVector, Number.isFinite(x) ? x : 0)));
  const methodStats = {};
  for (const k of names) {
    let num = 0,
      hits = 0,
      baseHits = 0,
      loss = 0,
      weight = 0;
    for (let i = Math.max(0, scores.length - 16); i < scores.length; i++) {
      const row = scores[i];
      if (row[k] === undefined) continue;
      const w = .93 ** (scores.length - 1 - i);
      num++;
      weight += w;
      hits += w * +(row[k] === 0);
      baseHits += w * +(row.base === 0);
      loss += w * Math.min(8, row[k]);
    }
    methodStats[k] = [num, weight ? (hits + .5) / (weight + 1) : .5, weight ? (hits - baseHits) / (weight + 1) : 0, weight ? loss / weight : 4];
  }
  const reps = [];
  for (const stride of [1, 2, 3, 4, 5]) {
    const spans = h.slice(stride).map((d, i) => d - h[i]),
      period = spans.length ? Math.round(median([...spans])) : 0;
    const projected = [];
    if (period > 0) for (let x = h.length - stride, z = 1; x >= 0; x -= stride, z++) projected.push(h[x] + z * period - last);
    reps.push({
      period,
      projected
    });
  }
  const profile = [7, Math.max(2, Math.min(60, reps[1].period || 7)), 14].map(p => {
    const counts = Array(p).fill(0);
    for (const day of h) counts[mod(day, p)]++;
    return {
      p,
      counts
    };
  });
  const rows = [];
  for (const gap of pred) {
    const target = last + gap,
      wdNext = weekday(target),
      date = new Date(target * MS);
    const v = [n, r, baseGap, gap, gap - baseGap, Math.abs(gap - baseGap), med, mad, gap - med, (gap - med) / (mad + 1), tail.at(-1) ?? 0, gap - (tail.at(-1) ?? 0), (tail.at(-1) ?? 0) - med, (tail.at(-2) ?? 0) - med, +(wdNext === 0 || wdNext === 6), +(wd === 0 || wd === 6), date.getUTCDate(), new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate() - date.getUTCDate()];
    function fraction(list, project) {
      if (!list.length) {
        v.push(-1, -1);
        return;
      }
      let exact = 0,
        near = 0;
      for (const val of list) {
        const d = Math.abs(project(val));
        exact += +(d === 0);
        near += +(d <= r);
      }
      v.push(exact / list.length, near / list.length);
    }
    fraction(tail, x => x - gap);
    fraction(tail.slice(-5), x => x - gap);
    const transitions = ds.slice(1).flatMap((d, i) => weekday(ds[i]) === wd ? [d - ds[i]] : []);
    fraction(transitions, x => x - gap);
    for (const {
      period,
      projected
    } of reps) {
      v.push(period);
      fraction(projected.slice(0, 7), x => x - gap);
    }
    for (const {
      p,
      counts
    } of profile) {
      const k = mod(target, p);
      v.push(counts[k] / Math.max(1, Math.ceil((h.at(-1) - h[0] + 1) / p)), counts[k] / Math.max(1, Math.max(...counts)));
    }
    for (const k of names) {
      const obj = c[k],
        [num, hit, adv, err] = methodStats[k];
      v.push(obj ? Math.abs(obj.date - target) : 50, obj?.cost ?? 8, num, hit, adv, err);
    }
    if (filtered) v.push(filtered.gap - gap, filtered.support[gap] ?? 0, filtered.confidence, (filtered.support[gap] ?? 0) - filtered.confidence);
    rows.push([gap, v.map(bounded)]);
  }
  return {
    rows,
    c,
    baseGap
  };
}
