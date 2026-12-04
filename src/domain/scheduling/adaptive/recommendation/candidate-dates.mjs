import { slotCandidate } from './weekday-patterns.mjs';
// No case identifier, future observation, or simulator context is accepted.
const dayMs = 86400000;
const median = a => {
  a.sort((a, b) => a - b);
  return a.length % 2 ? a[a.length >> 1] : (a[(a.length >> 1) - 1] + a[a.length >> 1]) / 2;
};
const unix = date => Date.parse(date) / dayMs;
const month = day => {
  const d = new Date(day * dayMs);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
};
const monthStart = m => Date.UTC(Math.floor(m / 12), m % 12, 1) / dayMs;
const weekday = d => ((d + 4) % 7 + 7) % 7;
const loss = e => [0, 1.9, 2.8, 3.6, 4][Math.min(4, Math.abs(e))];
function mode(values) {
  const mid = median([...values]);
  const choices = new Set([...values, Math.round(mid)]);
  let best = Math.round(mid),
    cost = Infinity;
  for (const x of choices) {
    const sum = values.reduce((v, y) => v + loss(x - y), 0) + 0.02 * Math.abs(x - mid);
    if (sum < cost) {
      cost = sum;
      best = x;
    }
  }
  return best;
}
function phases(days) {
  const proposals = [];
  for (const n of [6, 11, 20]) {
    const sample = days.slice(-n);
    for (const stride of [1, 2, 3, 4, 5]) {
      if (sample.length < 2 * stride + 1) continue;
      const slopes = [];
      for (let i = stride; i < sample.length; i++) for (let j = i - stride; j >= 0; j -= stride) slopes.push((sample[i] - sample[j]) * stride / (i - j));
      const estimated = median(slopes);
      const periods = new Set([Math.floor(estimated), Math.ceil(estimated), 7 * Math.round(estimated / 7)]);
      let best;
      for (const p of periods) {
        if (p < stride || p > 180 || Math.abs(p - estimated) > 2.5) continue;
        const anchors = [];
        for (let g = 0; g < stride; g++) {
          const obs = [];
          for (let i = g; i < sample.length; i += stride) obs.push(sample[i] - Math.floor(i / stride) * p);
          anchors.push(mode(obs));
        }
        const calc = i => anchors[i % stride] + Math.floor(i / stride) * p;
        const next = calc(sample.length);
        if (next <= sample.at(-1)) continue;
        const residual = sample.map((date, i) => Math.abs(date - calc(i)));
        const error = residual.reduce((v, y) => v + loss(y), 0);
        const cost = (error + 1.7 * stride + 2.2 + (p % 7 === 0 ? 0 : 0.7)) / sample.length;
        const candidate = {
          date: next,
          cost,
          p,
          stride,
          support: residual.filter(e => e === 0).length / sample.length,
          n: sample.length
        };
        if (!best || candidate.cost < best.cost) best = candidate;
      }
      if (best) proposals.push(best);
    }
  }
  proposals.sort((a, b) => a.cost - b.cost);
  return proposals;
}
function weekdayHazard(days) {
  const last = days.at(-1),
    options = [];
  for (const n of [12, 25, 42]) {
    const from = Math.max(days[0], last - n + 1);
    if (last - from < 5) continue;
    const counts = Array(7).fill(0),
      opportunities = Array(7).fill(0);
    for (let i = from; i <= last; i++) opportunities[weekday(i)]++;
    const obs = days.filter(d => d >= from);
    for (const d of obs) counts[weekday(d)]++;
    let mask = counts.map((c, i) => c >= Math.max(1, opportunities[i] * 0.55));
    const business = obs.length >= 4 && obs.every(d => weekday(d) > 0 && weekday(d) < 6) && obs.length / (last - from + 1) >= 0.52;
    if (business) mask = [false, true, true, true, true, true, false];
    let next = last + 1;
    while (next < last + 8 && !mask[weekday(next)]) next++;
    if (next === last + 8) continue;
    const mistakes = counts.reduce((s, c, i) => s + (mask[i] ? opportunities[i] - c : c), 0);
    const cost = (mistakes + 1.4) / (obs.length + 1);
    options.push({
      date: next,
      cost,
      n: obs.length,
      business
    });
  }
  options.sort((a, b) => a.cost - b.cost);
  return options[0];
}
function monthly(days, twice) {
  const stride = twice ? 2 : 1;
  let st = days.length - 1;
  while (st >= stride && month(days[st]) - month(days[st - stride]) === 1) st--;
  const obs = days.slice(Math.max(0, st - stride + 1)).slice(-12);
  if (obs.length < (twice ? 4 : 2)) return;
  const targetMonth = month(obs[obs.length - stride]) + 1;
  const which = obs.filter((_, i) => (obs.length - i) % stride === 0);
  const dateOf = d => d - monthStart(month(d)) + 1,
    end = d => monthStart(month(d) + 1) - 1 - d;
  const models = [];
  for (const da of new Set(which.map(dateOf))) models.push(m => Math.min(monthStart(m + 1) - 1, monthStart(m) + da - 1));
  for (const behind of new Set(which.map(end))) models.push(m => monthStart(m + 1) - 1 - behind);
  if (!twice) {
    for (const observed of which) {
      const wd = weekday(observed),
        ordinal = Math.floor((dateOf(observed) - 1) / 7);
      models.push(m => monthStart(m) + (wd - weekday(monthStart(m)) + 7) % 7 + ordinal * 7);
    }
    models.push(m => {
      let d = monthStart(m + 1) - 1;
      while (weekday(d) === 0 || weekday(d) === 6) d--;
      return d;
    });
  }
  let best;
  for (const calc of models) {
    const next = calc(targetMonth);
    if (next <= days.at(-1) || month(next) !== targetMonth) continue;
    const errors = which.map(d => Math.abs(calc(month(d)) - d));
    const cost = (errors.reduce((s, e) => s + Math.min(6, e), 0) + 1.5) / which.length;
    if (!best || cost < best.cost) best = {
      date: next,
      cost,
      n: which.length
    };
  }
  return best;
}
export function candidates(dates, baseline, radius) {
  const ds = dates.slice(-36).map(unix),
    last = ds.at(-1),
    base = unix(baseline),
    n = ds.length;
  const out = {};
  if (n < 2) return out;
  const p = phases(ds),
    w = weekdayHazard(ds),
    m = monthly(ds, false),
    h = monthly(ds, true);
  const put = (id, o) => {
    if (o && Math.abs(o.date - base) <= Math.max(9, 3 * radius + 3)) out[id] = o;
  };
  const slots = slotCandidate(ds);
  if (slots && slots.cost < 2) put('slots', slots);
  if (p[0] && p[0].cost < 2.9) put('phase', p[0]);
  const recent = p.filter(x => x.n <= 6).at(0);
  if (recent && recent.cost < 2.4) put('short', recent);
  if (w && w.cost <= 0.42) put('weekday', w);
  if (m && m.cost < 3.5) put('monthly', m);
  if (h && h.cost < 3.5) put('half', h);
  const gs = ds.slice(1).map((v, i) => v - ds[i]).slice(-14);
  const g = mode(gs),
    prop = gs.filter(x => x === g).length / gs.length;
  if (gs.length >= 2 && prop >= 0.40) put('renew', {
    date: last + g,
    cost: 1.5 * (1 - prop),
    n: gs.length
  });
  return out;
}
