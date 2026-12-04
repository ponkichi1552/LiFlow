const median = values => {
  const a = [...values].sort((x, y) => x - y);
  return a.length % 2 ? a[a.length >> 1] : (a[(a.length >> 1) - 1] + a[a.length >> 1]) / 2;
};
const close = [1, .30, .11, .03, .01];
const affinity = n => close[Math.abs(n)] ?? 0;
function scores(dates, period, count) {
  let strength = 0,
    weight = 0,
    exact = 0;
  for (let lag = 1; lag <= Math.min(8, Math.floor((dates.length - 1) / count)); lag++) {
    const stride = count * lag;
    const w = 1 / (1 + lag * .17);
    for (let i = stride; i < dates.length; i++) {
      const delta = dates[i] - dates[i - stride] - lag * period;
      strength += w * affinity(delta);
      exact += w * Number(delta === 0);
      weight += w;
    }
  }
  return {
    strength: strength / weight,
    exact: exact / weight,
    weight
  };
}
function periodChoices(dates, count) {
  const choices = new Set();
  for (let i = count; i < dates.length; i++) {
    for (let j = i - count; j >= 0; j -= count) {
      const p = Math.round((dates[i] - dates[j]) * count / (i - j));
      if (p >= count && p <= 42) choices.add(p);
    }
  }
  return choices;
}
function forecast(dates, count, period) {
  const guesses = [];
  for (let index = dates.length - count; index >= 0; index -= count) {
    const lag = (dates.length - index) / count;
    guesses.push(dates[index] + lag * period);
  }
  const nominal = median(guesses);
  const votes = new Map();
  for (const [i, day] of guesses.entries()) {
    const importance = 1 + 0.06 * Math.max(0, 6 - i);
    for (let delta = -1; delta <= 1; delta++) {
      const guess = day + delta;
      if (guess <= dates.at(-1)) continue;
      votes.set(guess, (votes.get(guess) ?? 0) + importance * (delta === 0 ? 1 : .13));
    }
  }
  return [...votes].sort((a, b) => b[1] - a[1] || Math.abs(a[0] - nominal) - Math.abs(b[0] - nominal) || a[0] - b[0])[0]?.[0];
}
export function rotation(history, prior, decay = 0.035) {
  if (history.length < 4 || prior > 22) return;
  let best;
  // A short independently aligned series can describe a shifted routine, but must
  // overcome the extra parameter for a new regime and its smaller support.
  for (const len of new Set([Math.min(12, history.length), Math.min(30, history.length), Math.min(7, history.length)])) {
    const dates = history.slice(-len);
    const measured = (dates.at(-1) - dates[0]) / (dates.length - 1);
    if (measured > 30) continue;
    for (let count = 1; count <= 3; count++) {
      if (len < Math.max(count * 2 + 1, 4)) continue;
      for (const p of periodChoices(dates, count)) {
        if (Math.abs(p / count - measured) > 4) continue;
        const s = scores(dates, p, count);
        if (s.strength < .46) continue;
        const value = s.strength - 0.09 * (count - 1) - decay * Math.abs(measured - p / count) - .115 / Math.sqrt(s.weight) - .007 * Math.min(8, Math.abs(p / count - prior));
        if (best && value <= best.value) continue;
        const day = forecast(dates, count, p);
        if (!day) continue;
        best = {
          day,
          value,
          count,
          period: p,
          strength: s.strength,
          exact: s.exact,
          len
        };
      }
    }
  }
  return best;
}
