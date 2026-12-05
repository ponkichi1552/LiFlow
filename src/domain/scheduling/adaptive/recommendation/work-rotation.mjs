const dayMs = 86_400_000;
const serial = iso => Date.parse(iso) / dayMs;
const mod = (value, period) => (value % period + period) % period;
const limit = 195;
const priors = [[.46, .22, 7.8], [.19, 1.15, 5.4], [.10, 2, 2], [.25, 6.2, 1.35]];
function probabilityTable(mixture) {
  const table = Array.from({
    length: limit + 1
  }, (_, n) => new Float64Array(n + 1));
  const mean = Array.from({
    length: limit + 1
  }, (_, n) => new Float64Array(n + 1));
  for (const [weight, a, b] of mixture) {
    let allMisses = 1;
    for (let n = 0; n <= limit; n++) {
      let likelihood = allMisses;
      for (let k = 0; k <= n; k++) {
        table[n][k] += weight * likelihood;
        mean[n][k] += weight * likelihood * (a + k) / (a + b + n);
        if (k < n) likelihood *= (a + k) / (b + n - k - 1);
      }
      allMisses *= (b + n) / (a + b + n);
    }
  }
  for (let n = 0; n <= limit; n++) for (let k = 0; k <= n; k++) {
    mean[n][k] /= table[n][k];
    table[n][k] = Math.log(table[n][k]);
  }
  return {
    log: table,
    mean
  };
}
const phase = probabilityTable(priors);
const constant = probabilityTable([[1, 1, 1]]);
function secondaryClock(days, start, length, first) {
  if (first.period < 5 || length < 50 || first.predGain < 1) return;
  const lowPhase = Array.from(first.visits, (n, j) => phase.mean[n][first.counts[j]] < .34);
  const available = [];
  const seenSet = new Set(days);
  let pos = 0,
    earlyN = 0,
    earlyPos = 0;
  const cutoff = length - Math.min(30, Math.floor(length / 4));
  for (let i = 0; i < length; i++) if (lowPhase[i % first.period]) {
    const yes = +seenSet.has(start + i);
    available.push([i, yes]);
    pos += yes;
    if (i < cutoff) {
      earlyN++;
      earlyPos += yes;
    }
  }
  if (pos < 6 || available.length < 26 || pos / available.length > .42) return;
  const nullLog = constant.log[available.length][pos],
    nullEarly = constant.log[earlyN][earlyPos];
  let best;
  for (let p = 3; p <= Math.min(30, Math.floor(length / 3.6)); p++) {
    if (first.period % p === 0 || p % first.period === 0) continue;
    const n = new Uint8Array(p),
      k = new Uint8Array(p),
      en = new Uint8Array(p),
      ek = new Uint8Array(p);
    for (const [i, yes] of available) {
      const j = i % p;
      n[j]++;
      k[j] += yes;
      if (i < cutoff) {
        en[j]++;
        ek[j] += yes;
      }
    }
    let score = 0,
      early = 0,
      active = 0;
    for (let j = 0; j < p; j++) {
      score += phase.log[n[j]][k[j]];
      early += phase.log[en[j]][ek[j]];
      active += +(n[j] >= 2 && phase.mean[n[j]][k[j]] >= .48);
    }
    const gain = score - nullLog - 2.8 - Math.log(p);
    if (!active || gain < 3 || score - early - nullLog + nullEarly < .35 || best && gain <= best.gain) continue;
    best = {
      p,
      n,
      k,
      gain
    };
  }
  if (!best) return;
  const background = (pos + .5) / (available.length + 1),
    out = new Float64Array(31);
  let remaining = 1;
  for (let offset = 1; offset <= 30; offset++) {
    const i = (length + offset - 1) % first.period,
      j = (length + offset - 1) % best.p;
    const firstRate = phase.mean[first.visits[i]][first.counts[i]];
    const clean = Math.max(0, (firstRate - background) / (1 - background));
    const second = best.n[j] >= 2 ? phase.mean[best.n[j]][best.k[j]] : background;
    const any = 1 - (1 - clean) * (1 - second);
    out[offset] = remaining * any;
    remaining *= 1 - any;
  }
  return {
    weights: out,
    weight: Math.min(.86, .36 + best.gain * .045)
  };
}
function summarize(days, span) {
  const last = days.at(-1),
    start = Math.max(days[0] + 1, last - span + 1),
    length = last - start + 1;
  const sample = days.filter(d => d >= start);
  if (length < 15 || sample.length < 6) return undefined;
  const total = sample.length;
  const maximum = Math.min(40, Math.floor(length / 2.85));
  const fits = [{
    period: 1,
    log: constant.log[length][total] - .25,
    visits: [length],
    counts: [total],
    table: constant,
    predGain: 0
  }];
  const boundary = last - Math.min(36, Math.floor(length / 4)),
    pre = Math.max(0, boundary - start + 1);
  const train = sample.filter(d => d <= boundary).length;
  const nullRecent = constant.log[length][total] - constant.log[pre][train];
  for (let period = 2; period <= maximum; period++) {
    const counts = new Uint8Array(period),
      previous = new Uint8Array(period);
    for (const day of sample) {
      const j = (day - start) % period;
      counts[j]++;
      if (day <= boundary) previous[j]++;
    }
    const visits = new Uint8Array(period);
    let log = 0,
      earlier = 0;
    for (let j = 0; j < period; j++) {
      const n = visits[j] = Math.floor((length + period - 1 - j) / period);
      const m = Math.floor((pre + period - 1 - j) / period);
      log += phase.log[n][counts[j]];
      earlier += phase.log[m][previous[j]];
    }
    const predGain = log - earlier - nullRecent;
    const score = log - .85 * Math.log(period) - 2.4;
    fits.push({
      period,
      log: score,
      visits,
      counts,
      table: phase,
      predGain
    });
  }
  fits.sort((a, b) => b.log - a.log);
  const best = fits[0];
  if (best.period === 1) return undefined;
  const evidence = best.log - (constant.log[length][total] - .25);
  const horizon = 30,
    weights = new Float64Array(horizon + 1);
  let totalWeight = 0;
  for (const f of fits) {
    const w = Math.exp(.68 * (f.log - best.log));
    if (w < .008) continue;
    totalWeight += w;
    const hz = k => {
      const j = mod(length + k - 1, f.period);
      return f.table.mean[f.visits[j]][f.counts[j]];
    };
    const latent = offset => Math.max(.002, Math.min(.998, (hz(offset) - .055 * hz(offset - 1) - .055 * hz(offset + 1)) / .89));
    const assignment = [-1, 0, 1].map(d => latent(d) * (d === 0 ? .86 : .07));
    const normalization = assignment.reduce((a, b) => a + b, 0);
    for (let a = 0; a < 3; a++) {
      let survival = 1;
      const occupied = a - 1,
        part = w * assignment[a] / normalization;
      for (let k = Math.max(1, occupied + 1); k <= horizon + 1; k++) {
        const hazard = latent(k),
          mass = part * survival * hazard;
        for (let e = -1; e <= 1; e++) {
          const at = k + e;
          if (at >= 1 && at <= horizon) weights[at] += mass * (e === 0 ? .89 : .055);
        }
        survival *= 1 - hazard;
      }
    }
  }
  for (let k = 1; k <= horizon; k++) weights[k] /= totalWeight;
  const secondary = secondaryClock(sample, start, length, best);
  if (secondary) for (let k = 1; k < weights.length; k++) weights[k] = weights[k] * (1 - secondary.weight) + secondary.weights[k] * secondary.weight;
  const active = Array.from(best.visits, (n, j) => phase.mean[n][best.counts[j]]).filter(p => p >= .45).length;
  return {
    weights,
    evidence,
    recentEvidence: best.predGain,
    period: best.period,
    active,
    cycles: length / best.period
  };
}
function point(fit, gap, radius) {
  const coverage = center => {
    let w = 0;
    for (let k = Math.max(1, center - radius); k <= Math.min(fit.weights.length - 1, center + radius); k++) w += fit.weights[k];
    return w;
  };
  const base = coverage(gap);
  let chosen = gap,
    prob = base;
  for (let k = 1; k < fit.weights.length; k++) {
    const p = coverage(k);
    if (p > prob + 1e-10 || Math.abs(p - prob) <= 1e-10 && Math.abs(k - gap) < Math.abs(chosen - gap)) {
      chosen = k;
      prob = p;
    }
  }
  return {
    shift: chosen - gap,
    confidence: prob,
    gain: prob - base,
    evidence: fit.evidence,
    recentEvidence: fit.recentEvidence,
    period: fit.period,
    active: fit.active,
    cycles: fit.cycles
  };
}

/** Compute the long-window candidate once when the two-window comparison is unnecessary. */
export function longRotationPoint(dates, baseline, radius) {
  if (radius > 1 || dates.length < 8) return undefined;
  const observed = dates.slice(-96).map(serial),
    fit = summarize(observed, 150);
  return fit ? point(fit, serial(baseline) - observed.at(-1), radius) : undefined;
}
