const dayMillis = 86_400_000;
const toDay = value => Date.parse(value) / dayMillis;
const temperatures = [.65, 1, 1.5];
const signals = ['day', 'reference', 'filtered', 'blend', 'consensus'];

export function comparableWindows(panel) {
  const center = toDay(panel.date);
  const first = toDay(panel.issue);
  const nominal = new Date(center * dayMillis);
  const groups = temperatures.map(temperature => ({
    byDate: new Map(panel.data[temperature].map(option => [option.date, option.metrics])),
    maximum: Object.fromEntries(signals.map(signal =>
      [signal, Math.max(...panel.data[temperature].map(option => option.metrics[signal] ?? 0))])),
  }));
  const options = panel.data[1];
  const centerMetrics = panel.data[1].find(option => option.date === panel.date).metrics;
  return options.filter(option => option.move > 0 && signals.some(signal =>
    option.metrics[signal] !== undefined && option.metrics[signal] - (centerMetrics[signal] ?? 0) >= .015))
    .map(option => {
      const date = toDay(option.date);
      const calendar = new Date(date * dayMillis);
      const primary = [
        Number(panel.scope === 'configured'), panel.radius, center - first, date - first, date - center, option.move,
        nominal.getUTCDay(), calendar.getUTCDay(), nominal.getUTCDate(), calendar.getUTCDate(),
        Number(calendar.getUTCMonth() !== nominal.getUTCMonth()),
      ];
      for (const { byDate, maximum } of groups) {
        for (const signal of signals) {
          const proposed = byDate.get(option.date)?.[signal];
          const original = byDate.get(panel.date)?.[signal];
          const peak = maximum[signal];
          primary.push(Number(proposed !== undefined), proposed ?? 0, original ?? 0,
            (proposed ?? 0) - (original ?? 0), peak - (proposed ?? 0));
        }
      }
      return { date: option.date, move: option.move, features: primary.map(Math.fround) };
    });
}

function gainAt(model, features) {
  let total = model.mean;
  for (const tree of model.trees) {
    let current = tree[0];
    while (current.length > 1) current = tree[features[current[0]] <= current[1] ? current[2] : current[3]];
    total += current[0];
  }
  return total;
}

export function calibratedSelection(options, model, gate) {
  let best;
  let maxGain = gate.margin;
  for (const option of options) {
    if (option.move > gate.maxMove) continue;
    const gain = gainAt(model, option.features);
    if (gain > maxGain || (gain === maxGain && best && option.move < best.move)) {
      maxGain = gain;
      best = option;
    }
  }
  return best?.date;
}

export const thresholds = Object.freeze([.027, .049, .075, .105, .145, .185, .25].flatMap(margin =>
  [1, 2, 4].map(maxMove => ({ margin, maxMove }))));
