const dayMs = 86_400_000;
const serial = s => Date.parse(s) / dayMs;
const iso = n => new Date(n * dayMs).toISOString().slice(0, 10);
const monthId = s => Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7)) - 1;
const start = m => Date.UTC(Math.floor(m / 12), m % 12, 1) / dayMs;
const kernel = [.58, .15, .045, .015]; // symmetric; total mass is one
const sorted = values => [...values].sort((left, right) => left - right);
const median = v => sorted(v)[Math.floor(v.length / 2)];
const support = (x, y) => kernel[Math.abs(x - y)] ?? 0;

// Each record is a completed two-slot month. Both the calendar length and
// the first slot of a held-out month are known when forecasting its second.
function transfer(pair, current, rule) {
  const deltaEnd = current.length - pair.length;
  const deltaFirst = current.first - pair.first;
  switch (rule) {
    case 0:
      return Math.min(current.length, pair.last);
    case 1:
      return pair.last + deltaEnd;
    case 2:
      return pair.last + deltaFirst;
    case 3:
      return pair.last + deltaEnd + deltaFirst;
  }
}
function forecastWeights(pairs) {
  const prior = [.33, .33, .22, .12];
  const evidence = prior.map((mass, rule) => {
    let score = Math.log(mass);
    for (const example of pairs) {
      let total = 0;
      for (const other of pairs) {
        if (other !== example) total += support(transfer(other, example, rule), example.last);
      }
      // An exceptional month may follow a completely different calendar.
      score += .7 * Math.log(.03 / example.length + .97 * total / (pairs.length - 1));
    }
    return score;
  });
  const largest = Math.max(...evidence);
  const unscaled = evidence.map(log => Math.exp(log - largest));
  const total = unscaled.reduce((a, b) => a + b);
  return unscaled.map(w => w / total);
}
function estimatePairedMonth(dates, issue) {
  const months = new Map();
  const history = [...new Set(dates)].sort();
  if (history.length < 9 || !issue || !history.length) return;
  const currentMonth = monthId(history.at(-1));
  if (monthId(issue) !== currentMonth || serial(issue) - serial(history.at(-1)) > 8 || issue < history.at(-1)) return;
  for (const date of history) {
    const m = monthId(date);
    if (m < currentMonth - 12) continue;
    if (!months.has(m)) months.set(m, []);
    const slots = months.get(m);
    slots.push(Number(date.slice(8)));
    if (slots.length > 2) return;
  }
  const latest = months.get(currentMonth);
  if (latest.length !== 1) return;
  const pairs = [];
  for (const [m, slots] of months) {
    if (slots.length === 2) pairs.push({
      first: slots[0],
      last: slots[1],
      length: start(m + 1) - start(m)
    });
  }
  if (pairs.length < 4 || pairs.length < .4 * (months.size - 1)) return;
  const typicalFirst = median(pairs.map(p => p.first));
  const typicalLast = median(pairs.map(p => p.last));
  if (typicalLast - typicalFirst < 9 || pairs.some(p => p.last - p.first < 6) || !months.has(currentMonth - 1) || Math.abs(latest[0] - typicalFirst) > 6 || Math.abs(latest[0] - typicalFirst) + 3 >= Math.abs(latest[0] - typicalLast)) return;
  const current = {
    first: latest[0],
    length: start(currentMonth + 1) - start(currentMonth)
  };
  const mass = new Float64Array(current.length + 1);
  const ruleWeights = forecastWeights(pairs);
  for (const pair of pairs) {
    for (let rule = 0; rule < 4; rule++) {
      const centre = transfer(pair, current, rule);
      // Keep probability for days which have already passed. Otherwise late
      // entries can produce false confidence by removing all early alternatives.
      for (let day = 1; day <= current.length; day++) mass[day] += support(centre, day) * ruleWeights[rule] / pairs.length;
    }
  }
  return {
    mass,
    firstDay: start(currentMonth)
  };
}
function recurringPhysicalDates(days, issue) {
  const window = days.slice(-8);
  const centres = new Set();
  if (window.length < 6) return centres;
  const gaps = window.slice(1).map((d, i) => d - window[i]);
  for (let period = 10; period <= 21; period++) {
    if (gaps.filter(g => Math.abs(g - period) <= 2).length < 3) continue;
    for (let offset = 0; offset < period; offset++) {
      const distance = window.map(d => Math.abs(d - offset - period * Math.round((d - offset) / period)));
      if (median(distance) > 1 || distance.filter(d => d <= 1).length < window.length * .75 || distance.at(-1) > 1) continue;
      const last = window.at(-1);
      const day = offset + (Math.round((last - offset) / period) + 1) * period;
      if (day > issue) centres.add(day);
    }
  }
  return centres;
}
function pairProposal(dates, ordinary, radius, issue, initialDays) {
  if (!Number.isInteger(initialDays) || initialDays < 10 || initialDays > 21 || ![2, 3].includes(radius) || !ordinary || dates.length < 9) return;
  const old = serial(ordinary),
    now = serial(issue);
  if (old - radius <= now) return;
  const days = [...new Set(dates.map(serial))].sort((a, b) => a - b);
  const mass = new Map(),
    starts = [0, 7, 14, 21];
  let frames = 0;
  for (const shift of starts) {
    // A cycle starting on the 1st, 8th, 15th or 22nd can contain the
    // early/late pair. Shifting actual days preserves 28–31-day lengths.
    const estimate = estimatePairedMonth(days.map(d => iso(d - shift)), iso(now - shift));
    if (!estimate) continue;
    frames++;
    for (let i = 1; i < estimate.mass.length; i++) {
      const d = estimate.firstDay + i - 1 + shift;
      mass.set(d, (mass.get(d) ?? 0) + estimate.mass[i]);
    }
  }
  if (!frames) return;
  const coverage = centre => {
    let p = 0;
    for (let d = centre - radius; d <= centre + radius; d++) p += mass.get(d) ?? 0;
    return p / frames;
  };
  const oldProbability = coverage(old);
  const protect = [...recurringPhysicalDates(days, now)].filter(d => Math.abs(d - old) <= radius);
  const centres = [];
  for (let c = Math.max(old - 30, now + radius + 1); c <= old + 30; c++) {
    if (protect.some(d => Math.abs(d - c) > radius)) continue;
    centres.push({
      c,
      p: coverage(c)
    });
  }
  if (!centres.length) return;
  const best = Math.max(...centres.map(x => x.p));
  if (best < .7 || best - oldProbability < .18) return;
  const selected = centres.filter(x => x.p >= best - .018).sort((a, b) => Math.abs(a.c - old) - Math.abs(b.c - old))[0];
  return selected.c !== old ? iso(selected.c) : undefined;
}
const inside = (d, c, r) => Math.abs(d - c) <= r;
function corroboratesCalendar(dates, issue, old, next, radius) {
  const sample = new Map();
  const latest = dates.at(-1),
    current = monthId(latest);
  for (const date of dates) {
    const m = monthId(date);
    if (m < current - 12) continue;
    if (!sample.has(m)) sample.set(m, []);
    const a = sample.get(m);
    a.push(serial(date) - start(m));
    if (a.length > 2) return false;
  }
  const pairs = [...sample.values()].filter(a => a.length === 2);
  if (pairs.length < 3) return false;
  const typical = [0, 1].map(i => median(pairs.map(p => p[i])));
  if (typical[1] - typical[0] < 8) return false;
  const role = d => {
    const a = Math.abs(d - typical[0]),
      b = Math.abs(d - typical[1]);
    if (Math.abs(a - b) < 4 || Math.min(a, b) > 5) return null;
    return a < b ? 0 : 1;
  };
  const lastRole = role(serial(latest) - start(current));
  if (lastRole === null) return false;
  const target = 1 - lastRole,
    targetMonth = current + lastRole;
  if (next + radius < start(targetMonth) || next - radius >= start(targetMonth + 1)) return false;
  const early = [],
    late = [];
  for (const [m, a] of sample) {
    if (a.length === 2 && (role(a[0]) !== 0 || role(a[1]) !== 1)) return false;
    for (const d of a) {
      if (role(d) !== target) continue;
      early.push(d);
      late.push(start(m + 1) - start(m) - 1 - d);
    }
  }
  if (early.length < 4) return false;
  let candidateSupported = false;
  for (const [index, positions] of [early, late].entries()) {
    if (Math.max(...positions) - Math.min(...positions) > 6) continue;
    const datesNext = positions.map(p => index === 0 ? Math.min(start(targetMonth + 1) - 1, start(targetMonth) + p) : start(targetMonth + 1) - 1 - p);
    if (datesNext.some(d => d > issue && inside(d, old, radius) && !inside(d, next, radius))) return false;
    const gains = datesNext.filter(d => d > issue && inside(d, next, radius) && !inside(d, old, radius)).length;
    const insideNew = datesNext.filter(d => d > issue && inside(d, next, radius)).length;
    if (gains >= 2 && insideNew >= .75 * datesNext.length) candidateSupported = true;
  }
  return candidateSupported;
}
function corroboratesInterval(dates, issue, old, next, radius, period) {
  const days = dates.slice(-14).map(serial),
    last = days.at(-1);
  if (days.length < 8 || old - next < period / 2 || issue - last > 6) return false;
  const gaps = days.slice(1).map((d, i) => d - days[i]);
  if (gaps.filter(g => Math.abs(g - period) <= 2).length < 3) return false;
  if (gaps.some(g => g < period - 3 || g > period * 5 + 2)) return false;
  const supported = [];
  for (let phase = 0; phase < period; phase++) {
    const offsets = days.map(d => d - phase - period * Math.round((d - phase) / period));
    if (median(offsets.map(Math.abs)) > 1 || offsets.filter(x => Math.abs(x) <= 2).length < days.length * .85 || Math.abs(offsets.at(-1)) > 2) continue;
    const future = phase + period * (Math.round((last - phase) / period) + 1);
    if (future > issue) supported.push(future);
  }
  return supported.length > 0 && supported.every(d => inside(d, next, radius) && !inside(d, old, radius));
}
export function corroboratedMonthlyPair({
  dates: history,
  ordinary,
  radius,
  issuedOn: issued,
  initialDays
}) {
  const proposed = pairProposal(history, ordinary, radius, issued, initialDays);
  if (!proposed) return;
  const dates = [...new Set(history)].sort(),
    issue = serial(issued),
    old = serial(ordinary),
    next = serial(proposed);
  if (corroboratesCalendar(dates, issue, old, next, radius) || corroboratesInterval(dates, issue, old, next, radius, initialDays)) return proposed;
}
