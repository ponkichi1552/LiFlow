const median = values => {
  const o = [...values].sort((a, b) => a - b);
  return o.length % 2 ? o[o.length >> 1] : (o[(o.length >> 1) - 1] + o[o.length >> 1]) / 2;
};
const mean = xs => xs.reduce((sum, x) => sum + x, 0) / xs.length;
function robustCycle(values, min = 2, max = 22) {
  if (values.length < 2) return;
  const spans = [];
  for (let i = 1; i < values.length; i++) for (let j = 0; j < i; j++) spans.push((values[i] - values[j]) / (i - j));
  const central = median(spans);
  const candidates = [Math.round(central) - 1, Math.round(central), Math.round(central) + 1];
  const result = [];
  for (const period of candidates) {
    if (period < min || period > max) continue;
    const shifted = values.map((d, i) => d - i * period);
    const center = median(shifted);
    const phases = new Set(shifted);
    for (const anchor of phases) {
      const deviations = shifted.map(d => Math.abs(d - anchor));
      const loss = mean(deviations.map(d => Math.min(5, d) ** .75));
      result.push({
        period,
        anchor,
        loss,
        exact: deviations.filter(d => d === 0).length,
        dist: Math.abs(center - anchor)
      });
    }
  }
  return result.sort((a, b) => a.loss - b.loss || b.exact - a.exact || a.dist - b.dist)[0];
}
export function regimeEvidence(dates, base, radius, prior) {
  if (dates.length < 7 || prior > 20) return {};
  const tail = dates.slice(-19);
  let cycle;
  let phase;
  for (let recent = 2; recent <= Math.min(7, tail.length - 5); recent++) {
    const before = tail.slice(0, -recent);
    const after = tail.slice(-recent);
    const old = robustCycle(before);
    if (!old || old.loss > 1.2 || old.exact < Math.min(3, before.length)) continue;
    const residuals = after.map((date, i) => date - old.anchor - (before.length + i) * old.period);
    const shiftedCenter = Math.round(median(residuals));
    const consist = mean(residuals.map(r => Math.abs(r - shiftedCenter)));
    // A moved calendar weekday should recur before the old weekday is set aside.
    if (Math.abs(shiftedCenter) >= 2 && Math.abs(shiftedCenter) <= 6 && consist <= .85 && residuals.every(r => Math.sign(r) === Math.sign(shiftedCenter)) && recent >= 2 && Math.abs(residuals.at(-1) - residuals[0]) <= 2 && (!phase || recent > phase.recent)) {
      phase = {
        day: old.anchor + old.period * tail.length + shiftedCenter,
        recent,
        strength: Math.abs(shiftedCenter) - consist,
        old,
        consist
      };
    }
    if (recent < 3) continue;
    const latest = robustCycle(after);
    if (!latest || Math.abs(old.period - latest.period) < Math.max(3, old.period * .28) || latest.loss > 1.0) continue;
    const gaps = after.slice(1).map((d, i) => d - after[i]);
    if (gaps.some(gap => Math.abs(gap - latest.period) > 2)) continue;
    const benefit = mean(residuals.map(r => Math.min(9, Math.abs(r)))) - latest.loss;
    const reliability = benefit - .55 * (7 - recent);
    if (reliability >= 1 && (!cycle || reliability > cycle.reliability)) {
      cycle = {
        day: latest.anchor + latest.period * recent,
        reliability,
        recent,
        old,
        latest
      };
    }
  }
  return {
    phase,
    cycle
  };
}
