import weights from './calibrated-window-weights.json';

const dayMillis = 86_400_000;
const day = value => Date.parse(value) / dayMillis;
const asDate = value => new Date(value * dayMillis).toISOString().slice(0, 10);
const temperatures = [.65, 1, 1.5];

const normalizeDateScores = (raw, temperature, start, stop, issue) => {
  if (!raw?.length) return;
  const eligible = raw.filter(([when]) => when > issue);
  if (!eligible.length) return;
  const maximum = Math.max(...eligible.map(([, value]) => value));
  const values = Array(stop - start + 1).fill(0);
  let sum = 0;
  for (const [when, value] of eligible) {
    const mass = Math.exp((value - maximum) / temperature);
    if (when >= start && when <= stop) values[when - start] += mass;
    sum += mass;
  }
  return values.map(value => value / sum);
};

function windowEvidence(options, evidence) {
  const { dates, radius, recordedOn } = options;
  const current = day(options.date);
  const issue = day(recordedOn);
  const last = day(dates.at(-1));
  if (!evidence || evidence.last !== last || dates.length < 3 || !Number.isInteger(radius) || radius < 0 || radius > 3
    || current - radius <= issue || current - issue > 45 || last > issue) return;
  if (!Number.isFinite(current) || !Number.isFinite(issue) || !evidence.exact?.length) return;
  const start = current - 4 - radius;
  const stop = current + 4 + radius;
  const centers = Array.from({ length: 9 }, (_, index) => current + index - 4)
    .filter(center => center - radius > issue);
  const result = {};
  for (const temperature of temperatures) {
    const signal = normalizeDateScores(evidence.exact, temperature, start, stop, issue);
    if (!signal) return;
    const reference = normalizeDateScores(evidence.reference, temperature, current - 4, current + 4, issue);
    result[temperature] = centers.map(center => {
      const at = center - start;
      const exact = signal.slice(at - radius, at + radius + 1).reduce((total, value) => total + value, 0);
      const metrics = { day: exact };
      if (reference?.length) metrics.reference = reference[center - current + 4];
      const filtered = evidence.filtered?.[center - evidence.last];
      if (Number.isFinite(filtered)) metrics.filtered = filtered;
      const components = [metrics.day, metrics.reference, metrics.filtered].filter(value => value !== undefined);
      if (components.length > 1) {
        metrics.blend = components.reduce((total, value) => total + value, 0) / components.length;
        metrics.consensus = Math.min(...components);
      }
      return { date: asDate(center), move: Math.abs(center - current), metrics };
    });
  }
  return { date: options.date, radius, issue: recordedOn, data: result };
}

const signals = ['day', 'reference', 'filtered', 'blend', 'consensus'];

// Preserve the order of features used by the trained model.
function comparableWindows(panel) {
  const center = day(panel.date);
  const first = day(panel.issue);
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
      const date = day(option.date);
      const calendar = new Date(date * dayMillis);
      const primary = [
        1, panel.radius, center - first, date - first, date - center, option.move,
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

function calibratedSelection(options) {
  let best;
  let maxGain = 0.185;
  for (const option of options) {
    const gain = gainAt(weights, option.features);
    if (gain > maxGain || (gain === maxGain && best && option.move < best.move)) {
      maxGain = gain;
      best = option;
    }
  }
  return best?.date;
}

/** Re-evaluate a new automatic period from the evidence available at the time it is recommended. */
export function selectCalibratedWindow(options, evidence) {
  const panel = windowEvidence(options, evidence);
  return panel ? calibratedSelection(comparableWindows(panel)) : undefined;
}
