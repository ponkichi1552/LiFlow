// A hidden scheduled occurrence may be early, late, or skipped. The observations
// are completion dates only. Models reset their prior with a small changepoint probability.
const errorWeights = [.008, .022, .075, .79, .075, .022, .008];
const offset = 3,
  E = 7,
  priorPatterns = [];
for (let gap = 1; gap <= 40; gap++) {
  priorPatterns.push({
    gaps: [gap],
    renew: false,
    prior: gap % 7 === 0 ? 2.5 : 1
  });
  priorPatterns.push({
    gaps: [gap],
    renew: true,
    prior: gap % 7 === 0 ? 1.4 : .6
  });
}
for (let a = 1; a <= 12; a++) for (let b = a + 1; b <= 16; b++) {
  const p = a + b;
  priorPatterns.push({
    gaps: [a, b],
    renew: false,
    prior: p % 7 === 0 ? 1.3 : .65
  });
}
const seen = new Set();
for (let mask = 1; mask < 128; mask++) {
  const slots = Array.from({
    length: 7
  }, (_, i) => i).filter(i => mask & 1 << i);
  if (slots.length < 3 || slots.length > 6) continue;
  const gaps = slots.map((t, i) => (slots[(i + 1) % slots.length] - t + 7) % 7 || 7);
  const canon = gaps.map((_, i) => [...gaps.slice(i), ...gaps.slice(0, i)].join(',')).sort()[0];
  if (seen.has(canon)) continue;
  seen.add(canon);
  priorPatterns.push({
    gaps,
    renew: false,
    prior: .9
  });
}
const types = priorPatterns.map(p => {
  const k = p.gaps.length,
    mean = p.gaps.reduce((s, x) => s + x, 0) / k,
    table = [];
  for (let phase = 0; phase < k; phase++) for (let e = 0; e < E; e++) {
    const jump = [];
    let gap = 0;
    for (let skip = 0; skip < 3; skip++) {
      gap += p.gaps[(phase + skip) % k];
      const scheduled = gap - (p.renew ? 0 : e - offset);
      jump.push([scheduled, (phase + skip + 1) % k * E, [.951, .042, .007][skip]]);
    }
    table.push(jump);
  }
  return {
    ...p,
    k,
    mean,
    table
  };
});
export function createIntervalFilter(initialGap) {
  const models = types.map(type => {
    const priorMass = type.prior * (initialGap === null ? 1 : Math.exp(-2.0 * Math.abs(Math.log(type.mean / Math.max(initialGap, 1))))) / (type.k > 1 ? 2 : 1);
    const prior = new Float64Array(type.k * E);
    for (let i = 0; i < prior.length; i++) prior[i] = priorMass / type.k * errorWeights[i % E];
    return {
      type,
      prior,
      current: Float64Array.from(prior),
      next: new Float64Array(prior.length)
    };
  });
  const initialTotal = models.reduce((s, m) => s + m.prior.reduce((a, b) => a + b), 0);
  for (const m of models) for (let z = 0; z < m.prior.length; z++) m.current[z] = m.prior[z] /= initialTotal;
  let previous = null,
    n = 0;
  return {
    observe(day) {
      n++;
      if (previous === null) {
        previous = day;
        return;
      }
      const delta = day - previous;
      previous = day;
      let evidence = 0;
      for (const m of models) {
        const next = m.next;
        next.fill(0);
        for (let z = 0; z < m.current.length; z++) {
          const old = m.current[z];
          if (old < 1e-11) continue;
          for (const [when, phase, prob] of m.type.table[z]) {
            const er = delta - when + offset;
            if (er >= 0 && er < E) {
              const add = old * prob * errorWeights[er];
              next[phase + er] += add;
              evidence += add;
            }
          }
        }
      }
      // Unexplained observations replenish hypotheses. Persistent phase re-estimation
      // stays possible, while an occasional shifted completion leaves phase uncertainty.
      const reset = .0014 + 0.022 * evidence,
        total = evidence + reset;
      for (const m of models) {
        for (let z = 0; z < m.current.length; z++) m.current[z] = (m.next[z] + reset * m.prior[z]) / total;
      }
    },
    forecast(radius) {
      const dist = new Float64Array(120);
      for (const m of models) for (let z = 0; z < m.current.length; z++) {
        const w = m.current[z];
        if (w < 1e-8) continue;
        for (const [when,, chance] of m.type.table[z]) for (let e = 0; e < E; e++) {
          const gap = when + e - offset;
          if (gap > 0 && gap < dist.length) dist[gap] += w * chance * errorWeights[e];
        }
      }
      let best = 1,
        high = -1;
      const support = [];
      for (let g = 1; g < dist.length; g++) {
        let p = 0;
        for (let k = Math.max(1, g - radius); k <= Math.min(dist.length - 1, g + radius); k++) p += dist[k];
        support[g] = p;
        if (p > high) {
          best = g;
          high = p;
        }
      }
      return {
        gap: best,
        support,
        confidence: high,
        n
      };
    }
  };
}
