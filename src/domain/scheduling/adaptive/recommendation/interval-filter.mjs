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

const maxMissing = 4;
const horizon = 120;
const timingPriorWeight = 14;
const timingPriorMean = 0.07;
const actualSkipPrior = 0.045;

const types = priorPatterns.map(pattern => {
  const count = pattern.gaps.length;
  const mean = pattern.gaps.reduce((sum, gap) => sum + gap, 0) / count;
  const transitions = Array.from({ length: count * E }, (_, state) => {
    const phase = Math.floor(state / E);
    const jitter = state % E - offset;
    let day = pattern.renew ? 0 : -jitter;
    return Array.from({ length: maxMissing + 1 }, (_, skipped) => {
      day += pattern.gaps[(phase + skipped) % count];
      return [day, (phase + skipped + 1) % count * E];
    });
  });
  const maximumDelta = Math.max(...transitions.map(jumps => jumps.at(-1)[0])) + offset;
  return { ...pattern, count, mean, transitions, maximumDelta, byDelta: new Map() };
});

const emptyTransitions = new Uint8Array(0);

function transitionsOn(type, delta) {
  if (delta <= 0 || delta > type.maximumDelta) return emptyTransitions;
  const cached = type.byDelta.get(delta);
  if (cached) return cached;
  const entries = [];
  for (let state = 0; state < type.transitions.length; state++) {
    const jumps = type.transitions[state];
    for (let misses = 0; misses < jumps.length; misses++) {
      const [gap, destination] = jumps[misses];
      const jitter = delta - gap + offset;
      if (jitter < 0 || jitter >= E) continue;
      entries.push(state, destination, misses, jitter);
    }
  }
  const indexed = Uint8Array.from(entries);
  type.byDelta.set(delta, indexed);
  return indexed;
}

const initialPriors = new Map();

function priorsFor(initialGap) {
  const known = initialPriors.get(initialGap);
  if (known) return known;
  const distributions = types.map(type => {
    const typical = initialGap === null ? 1 : Math.exp(-2 * Math.abs(Math.log(type.mean / Math.max(initialGap, 1))));
    const mass = type.prior * typical / (type.count > 1 ? 2 : 1);
    return Float64Array.from({ length: type.transitions.length }, (_, state) =>
      mass * errorWeights[state % E] / type.count);
  });
  const normalization = distributions.reduce((total, distribution) => total + distribution.reduce((a, b) => a+b), 0);
  for (const prior of distributions) for (let i=0; i<prior.length; i++) prior[i] /= normalization;
  initialPriors.set(initialGap, distributions);
  if (initialPriors.size > 16) initialPriors.delete(initialPriors.keys().next().value);
  return distributions;
}

export function createIntervalFilter(initialGap) {
  const distributions = priorsFor(initialGap);
  const models = types.map((type, index) => {
    const prior = distributions[index];
    return { type, prior, current: Float64Array.from(prior), next: new Float64Array(prior.length) };
  });
  let previous;
  let observations = 0;
  let observedOccurrences = 0;
  let missedOccurrences = 0;
  const missingRate = () => Math.min(0.4,
    (timingPriorWeight * timingPriorMean + missedOccurrences)
    / (timingPriorWeight + observedOccurrences + missedOccurrences));

  function observe(day) {
    observations++;
    const delta = day - previous;
    previous = day;
    if (!Number.isFinite(delta)) return;
    const skip = missingRate();
    const likelihood = Array.from({ length: maxMissing + 1 }, (_, k) => (1-skip) * skip ** k);
    let evidence = 0;
    let expectedMisses = 0;
    for (const { type, current, next } of models) {
      next.fill(0);
      const transitions = transitionsOn(type, delta);
      for (let index = 0; index < transitions.length; index += 4) {
        const weight = current[transitions[index]];
        if (weight < 1e-11) continue;
        const destination = transitions[index + 1];
        const misses = transitions[index + 2];
        const jitter = transitions[index + 3];
        const mass = weight * likelihood[misses] * errorWeights[jitter];
        evidence += mass;
        expectedMisses += mass * misses;
        next[destination + jitter] += mass;
      }
    }
    // A gap poorly explained by every pattern also weakens evidence of missing logs.
    const reset = .0014 + .022 * evidence;
    const reliability = evidence / (evidence + reset);
    observedOccurrences = .965 * observedOccurrences + reliability;
    missedOccurrences = .965 * missedOccurrences + expectedMisses / (evidence + reset);
    for (const { current, next, prior } of models) for (let i=0; i<current.length; i++) {
      current[i] = (next[i] + reset * prior[i]) / (evidence + reset);
    }
  }

  function forecast(radius, elapsedDays = 0) {
    const distribution = new Float64Array(horizon);
    // The chance of missing a past record does not make future work less likely.
    const skip = actualSkipPrior;
    for (const { type, current } of models) for (let i=0; i<current.length; i++) {
      let remaining = current[i];
      if (remaining < 1e-8) continue;
      const phase = Math.floor(i / E);
      let scheduled = type.renew ? 0 : offset - i % E;
      for (let j=0; j<horizon && remaining>1e-8; j++) {
        scheduled += type.gaps[(phase+j) % type.count];
        if (scheduled-offset >= horizon) break;
        let physicalAfterCutoff = 0;
        for (let e=0; e<E; e++) {
          const gap = scheduled + e - offset;
          if (gap <= elapsedDays) continue;
          physicalAfterCutoff += errorWeights[e];
          if (gap < horizon) distribution[gap] += remaining * (1-skip) * errorWeights[e];
        }
        remaining *= 1 - (1-skip)*physicalAfterCutoff;
      }
    }
    let center;
    let confidence = 0;
    const support = [];
    for (let gap = elapsedDays + 1; gap < horizon; gap++) {
      let mass = 0;
      for (let day = Math.max(elapsedDays + 1, gap-radius); day <= Math.min(horizon-1, gap+radius); day++) mass += distribution[day];
      support[gap] = mass;
      if (mass > confidence) {
        center = gap;
        confidence = mass;
      }
    }
    return { gap: center, confidence, support, n: observations };
  }
  return { observe, forecast };
}
