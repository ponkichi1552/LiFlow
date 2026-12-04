const millis = 86_400_000;
const toDay = date => Date.parse(date) / millis;
const asDate = day => new Date(day * millis).toISOString().slice(0, 10);
const mod = (n, d) => (n % d + d) % d;
const horizon = 42;
const offsets = [-2, -1, 0, 1, 2];
const jitter = [.025, .085, .77, .095, .025];
const distance = [0, 1.7, 3.1, 5.4];
const minimumGap = 2;
const cycleLengths = [3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 21, 28];

function periodicTemplates(dates, interval) {
  const span = dates.at(-1) - dates[0];
  const roughGap = span / (dates.length - 1);
  const ranked = [];
  for (const period of [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 21, 28]) {
    if (span < 2 * period || roughGap > period * 1.5 || period / roughGap > 7) continue;
    const perSlot = Array(period).fill(0);
    for (const [i, day] of dates.entries()) {
      const w = .65 + .35 * i / (dates.length - 1);
      for (const offset of offsets) perSlot[mod(day + offset, period)] += w * jitter[offset + 2];
    }
    const phases = [...perSlot.keys()].sort((a, b) => perSlot[b] - perSlot[a] || a - b);
    const density = period / roughGap;
    const minSlots = Math.max(1, Math.round(density) - 1);
    const maxSlots = Math.min(period, 6, Math.round(density) + 1);
    for (let count = minSlots; count <= maxSlots; count++) {
      const options = [phases.slice(0, count)];
      for (let swap = 0; swap < Math.min(2, count); swap++) {
        for (const replacement of phases.slice(count, count + 2)) {
          options.push([...phases.slice(0, count - 1 - swap), ...phases.slice(count - swap, count), replacement]);
        }
      }
      for (const mask of options) {
        if (count === 2 && Math.min(mod(mask[0] - mask[1], period), mod(mask[1] - mask[0], period)) < minimumGap) continue;
        const selected = new Set(mask);
        const strength = mask.reduce((sum, phase) => sum + perSlot[phase], 0);
        const prior = .75 * Math.abs(Math.log(period / count / (interval || roughGap)));
        const key = period + ':' + [...mask].sort((a, b) => a - b).join(',');
        ranked.push({ key, strength: strength - count * .74 - prior, complexity: .55 + count * .38 + prior,
          slots: (start, end) => {
            const out = [];
            for (let day = start; day <= end; day++) if (selected.has(mod(day, period))) out.push(day);
            return out;
          } });
      }
    }
  }
  const available = new Set();
  return ranked.sort((a, b) => b.strength - a.strength).filter(row => {
    if (available.has(row.key)) return false;
    available.add(row.key);
    return true;
  }).slice(0, 14);
}

function monthlyTemplates(dates, interval) {
  const average = (dates.at(-1) - dates[0]) / (dates.length - 1);
  if (average < 10 && (interval || 0) < 13) return [];
  const weekday = day => mod(day + 4, 7);
  const lastWeekday = day => day - [2, 0, 0, 0, 0, 0, 1][weekday(day)];
  const rules = [];
  for (let day = 1; day <= 31; day++) {
    rules.push({ key: 'month:' + day, centers: (first, last) => [Math.min(first + day - 1, last)] });
  }
  rules.push({ key: 'month:last-weekday', centers: (_, last) => [lastWeekday(last)] });
  for (let ordinal = 0; ordinal < 3; ordinal++) for (const weekDay of [0, 6]) {
    rules.push({ key: 'ordinal:' + ordinal + ':' + weekDay, centers: first => [first + 7 * ordinal + mod(weekDay - weekday(first), 7)] });
  }
  for (let mid = 12; mid <= 18; mid++) {
    rules.push({ key: 'half:' + mid, centers: (first, last) => [first + mid - 1, last] });
  }
  return rules.map(({ key, centers }) => ({
    key, complexity: key.startsWith('half') ? 1.35 : 1.1,
    slots(start, end) {
      const date = new Date(start * millis);
      let first;
      let last;
      let delta = 0;
      const out = [];
      do {
        first = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + delta, 1) / millis;
        last = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + delta + 1, 0) / millis;
        for (const day of centers(first, last)) if (day >= start && day <= end) out.push(day);
        delta++;
      } while (last < end);
      return out;
    },
  }));
}

// A match consumes one recorded completion and one scheduled occasion.
// Skipping a slot or keeping an off-schedule completion has its own cost.
function align(dates, slots, miss) {
  const rows = slots.length;
  const last = dates.at(-1);
  let previous = new Float64Array(rows + 1);
  for (let j = 1; j <= rows; j++) previous[j] = previous[j - 1] + miss;
  for (const date of dates) {
    const next = new Float64Array(rows + 1);
    next[0] = previous[0] + 3.1;
    for (let j = 1; j <= rows; j++) {
      const difference = Math.abs(date - slots[j - 1]);
      const matched = difference <= 3 ? previous[j - 1] + distance[difference] : Infinity;
      next[j] = Math.min(next[j - 1] + miss, previous[j] + 3.1, matched);
    }
    previous = next;
  }
  // Only nearby slots can have ambiguous ownership at the trailing boundary.
  // An earlier trailing state must explain each definitively past unmatched slot.
  const alignments = [];
  for (let j = 0; j <= rows; j++) {
    const consumed = slots[j - 1];
    if (consumed > last + 2) break;
    const next = slots[j];
    if (next && next < last - 2) continue;
    alignments.push({ cost: previous[j], next: j });
  }
  return alignments;
}

function distribution(slots, nextIndex, issue) {
  const values = new Float64Array(horizon);
  let alive = 1;
  // Process each slot once. Every pending occasion can yield at most one completion.
  // CDFs combine independent occasions without counting crossing early/late days twice.
  const pending = slots.slice(nextIndex).filter(slot => slot + 2 > issue);
  for (let i = 0; i < horizon; i++) {
    const nextDay = issue + i + 1;
    let survival = 1;
    for (const slot of pending) {
      if (slot - 2 > nextDay) break;
      let probability = 0;
      for (const [j, offset] of offsets.entries()) {
        if (slot + offset > issue && slot + offset <= nextDay) probability += .95 * jitter[j];
      }
      survival *= 1 - probability;
    }
    values[i] = Math.max(0, alive - survival);
    alive = survival;
    if (alive < .00001) break;
  }
  return values;
}

function estimate(dates, initialDays, issue, radius) {
  const templates = [...periodicTemplates(dates, initialDays), ...monthlyTemplates(dates, initialDays)];
  const paths = [];
  const miss = 1.45;
  for (const template of templates) {
    const slots = template.slots(dates[0] - 2, issue + horizon + 2);
    const past = slots.filter(day => day <= dates.at(-1) + 2);
    if (past.length < dates.length * .60 || past.length > dates.length * 1.65) continue;
    for (const alignment of align(dates, past, miss)) {
      paths.push({ slots, next: alignment.next, key: template.key, cost: alignment.cost + template.complexity });
    }
  }
  if (!paths.length) return;
  paths.sort((a, b) => a.cost - b.cost);
  const best = paths[0];
  if (best.cost > dates.length * 1.25) return;
  const mass = new Float64Array(horizon);
  let total = 0;
  for (const path of paths.slice(0, 12)) {
    if (path.cost - best.cost > 5) break;
    const weight = Math.exp((best.cost - path.cost) / 1.25);
    const probabilities = distribution(path.slots, path.next, issue);
    total += weight;
    for (let day = 0; day < horizon; day++) mass[day] += weight * probabilities[day];
  }
  const score = date => {
    let result = 0;
    for (let day = date - radius; day <= date + radius; day++) result += mass[day - issue - 1] ?? 0;
    return result / total;
  };
  return score;
}

function supportsTransition(from, to, dates) {
  if (to <= from) return false;
  return cycleLengths.some(period => {
    if (to - from > period) return false;
    let count = 0;
    for (let cycle = 1; cycle <= 4; cycle++) {
      const index = dates.indexOf(from - cycle * period);
      if (index >= 0 && dates[index + 1] === to - cycle * period) count++;
      if (count === 2) return true;
    }
    return false;
  });
}

/** Compare a new automatic date only where two earlier cycles support the same consecutive pair. */
export function selectRepeatedTransitionWindow({ dates, date, radius, recordedOn, initialDays }) {
  const issue = toDay(recordedOn);
  const current = toDay(date);
  if (radius > 3 || dates.length < 7 || current - radius <= issue || current - issue > horizon - 2) return;
  const history = [...new Set(dates.map(toDay))].sort((a, b) => a - b).slice(-32);
  const last = history.at(-1);
  if (!Number.isFinite(issue) || last > issue || issue - last > 8 || supportsTransition(last, current, history)) return;
  const candidates = [];
  const supported = new Set();
  const earliest = Math.max(issue + radius + 1, current - 3);
  const latest = Math.min(issue + horizon - radius, current + 3);
  for (let candidate = earliest; candidate <= latest; candidate++) {
    candidates.push(candidate);
    if (supportsTransition(last, candidate, history)) supported.add(candidate);
  }
  if (!supported.size) return;
  const recent = history.slice(-18).filter(day => day >= last - 190);
  if (recent.length < 7 || last - recent[0] < 17) return;
  const score = estimate(recent, initialDays, issue, radius);
  if (!score) return;
  const baseline = score(current);
  let best = baseline;
  let selected = current;
  for (const candidate of candidates) {
    const probability = score(candidate);
    if (probability > best) {
      best = probability;
      selected = candidate;
    }
  }
  if (supported.has(selected) && best >= .52 && best - baseline >= .14) return asDate(selected);
}

// Detect a new two-day-per-week routine once both consecutive full weeks
// confirm it and the prior weekly routine occupied a different day.
export function selectResumedWeeklyPair({ dates, date, recordedOn, radius, initialDays }) {
  if (!Number.isInteger(initialDays) || initialDays < 3 || initialDays > 6
    || (radius !== 0 && radius !== 1) || dates.length < 8) return;
  const issue = toDay(recordedOn);
  const current = toDay(date);
  const observed = dates.slice(-24).map(toDay);
  const latest = observed.at(-1);
  if (latest !== issue || !Number.isSafeInteger(current) || current - radius <= issue) return;
  const [first, firstPartner, second, secondPartner] = observed.slice(-5, -1);
  const gap = firstPartner - first;
  if ((gap !== 3 && gap !== 4) || first !== latest - 14
    || second !== latest - 7 || secondPartner !== second + gap) return;
  const next = latest + gap;
  if (next - radius <= issue || Math.abs(next - current) <= radius || Math.abs(next - current) > 3) return;
  const before = observed.slice(0, -5).filter(day => day >= first - 35);
  const old = before.at(-1);
  if (before.length < 3 || first - old > 10 || (latest - old) % 7 === 0 || (next - old) % 7 === 0) return;
  const tail = before.slice(-3);
  const weekly = tail.slice(1).every((day, index) => day - tail[index] === 7 || day - tail[index] === 14);
  if (!weekly) return;
  return asDate(next);
}
