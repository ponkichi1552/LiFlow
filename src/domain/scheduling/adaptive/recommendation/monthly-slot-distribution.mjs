const dayMillis = 86_400_000;
const toDay = date => Date.parse(date) / dayMillis;
const modulo = (value, period) => (value % period + period) % period;
const weekday = day => modulo(day + 4, 7);
const monthStart = month => Date.UTC(Math.floor(month / 12), modulo(month, 12), 1) / dayMillis;
const monthEnd = month => monthStart(month + 1) - 1;
const timingLikelihood = [.58, .14, .046, .016, .006];
const rulesByMonth = new Map();

function calendarMonth(day) {
  const date = new Date(day * dayMillis);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

function lowerMedian(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

function businessDayFromBoundary(month, offset, fromEnd) {
  const direction = fromEnd ? -1 : 1;
  let day = fromEnd ? monthEnd(month) : monthStart(month);
  for (let remaining = offset; ; day += direction) {
    const dayOfWeek = weekday(day);
    if (dayOfWeek !== 0 && dayOfWeek !== 6 && remaining-- === 0) return day;
  }
}

function rulesForMonth(month) {
  const existing = rulesByMonth.get(month);
  if (existing) return existing;

  const first = monthStart(month);
  const last = monthEnd(month);
  // Give each family the same total prior weight. A family with more
  // equivalent date encodings does not automatically get more votes.
  const groups = [
    Array.from({ length: 31 }, (_, index) => Math.min(first + index, last)),
    Array.from({ length: 14 }, (_, index) => last - index),
    Array.from({ length: 28 }, (_, index) => first + modulo(index % 7 - weekday(first), 7) + 7 * Math.floor(index / 7)),
    Array.from({ length: 28 }, (_, index) => last - modulo(weekday(last) - index % 7, 7) - 7 * Math.floor(index / 7)),
    Array.from({ length: 8 }, (_, index) => businessDayFromBoundary(month, index % 4, index >= 4)),
  ];
  const rules = groups.flatMap(group => group.map(day => ({ day, logPrior: -Math.log(group.length) })));
  if (rulesByMonth.size >= 128) rulesByMonth.clear();
  rulesByMonth.set(month, rules);
  return rules;
}

const logLikelihood = offset => Math.log(timingLikelihood[Math.abs(offset)] ?? .0008);
const historyLikelihood = offsets => offsets.reduce((total, offset) => total + logLikelihood(offset), 0);

function supportedRules(samples, nextMonth) {
  if (samples.length < 4) return [];
  const observed = samples.map(day => rulesForMonth(calendarMonth(day)));
  const matches = [];
  for (const [index, { day, logPrior }] of rulesForMonth(nextMonth).entries()) {
    const offsets = samples.map((sample, position) => sample - observed[position][index].day);
    if (offsets.some(offset => Math.abs(offset) > 6)
      || offsets.filter(offset => Math.abs(offset) <= 1).length < samples.length * .65
      || offsets.slice(-2).every(offset => Math.abs(offset) > 2)) continue;
    matches.push({ day, offsets, logWeight: logPrior + historyLikelihood(offsets) });
  }
  if (!matches.length) return [];
  const bestWeight = Math.max(...matches.map(match => match.logWeight));
  return matches.filter(match => match.logWeight >= bestWeight - 7);
}

function inferMonthlySlot(days) {
  const grouped = new Map();
  for (const day of days) {
    const month = calendarMonth(day);
    const observations = grouped.get(month) ?? [];
    observations.push(day);
    if (observations.length > 2) return;
    grouped.set(month, observations);
  }
  const months = [...grouped.keys()];
  const current = months.at(-1);
  if (months.length < 4 || current - months[0] > months.length + Math.ceil(months.length * .4)) return;
  const pairs = [...grouped].filter(([, observations]) => observations.length === 2);
  if (!pairs.length) return { samples: days, nextMonth: current + 1, frequency: 1 };
  if (pairs.length < 2 || pairs.length < months.length * .34) return;
  const offsets = [0, 1].map(index => lowerMedian(pairs.map(([month, pair]) => pair[index] - monthStart(month))));
  if (offsets[1] - offsets[0] < 7) return;

  const slots = [[], []];
  let lastRole;
  for (const [month, observations] of grouped) {
    let used = null;
    for (const day of observations) {
      const offset = day - monthStart(month);
      const [firstDistance, secondDistance] = offsets.map(centre => Math.abs(centre - offset));
      const role = firstDistance < secondDistance ? 0 : 1;
      if (used === role || Math.abs(firstDistance - secondDistance) < 3
        || Math.min(firstDistance, secondDistance) > 6) return;
      used = role;
      slots[role].push(day);
      lastRole = role;
    }
  }
  if (slots.some(slot => slot.length < 4 || current - calendarMonth(slot.at(-1)) > 2)) return;
  return { samples: slots[1 - lastRole], nextMonth: current + lastRole, frequency: 2 };
}

function fixedIntervalDisagrees(days, initialDays, target, radius, minimumLikelihood) {
  for (let gap = Math.max(7, initialDays - 5); gap <= initialDays + 5; gap++) {
    for (let phase = 0; phase < gap; phase++) {
      const cycles = days.map(day => Math.round((day - phase) / gap));
      if (cycles.slice(1).some((cycle, index) => cycle <= cycles[index] || cycle - cycles[index] > 3)) continue;
      const offsets = cycles.map((cycle, index) => days[index] - cycle * gap - phase);
      if (offsets.some(offset => Math.abs(offset) > 3)
        || offsets.filter(offset => Math.abs(offset) <= 1).length < days.length * .8) continue;
      const next = (cycles.at(-1) + 1) * gap + phase;
      if (Math.abs(next - target) > radius && historyLikelihood(offsets) / days.length >= minimumLikelihood) return true;
    }
  }
  return false;
}

function losesCoveredMonthDate(samples, month, ordinary, target, radius) {
  const first = monthStart(month);
  const last = monthEnd(month);
  for (const fromEnd of [false, true]) {
    const offsets = samples.map(day => fromEnd ? monthEnd(calendarMonth(day)) - day : day - monthStart(calendarMonth(day)));
    if (Math.max(...offsets) - Math.min(...offsets) > 6) continue;
    for (const offset of offsets) {
      const day = fromEnd ? last - offset : Math.min(first + offset, last);
      if (Math.abs(day - ordinary) <= radius && Math.abs(day - target) > radius) return true;
    }
  }
  return false;
}

function nextDateMass(rules, issuedOn, samplesCount) {
  const dailyMass = new Map();
  const best = Math.max(...rules.map(rule => rule.logWeight));
  let totalMass = 0;
  for (const rule of rules) {
    // Observed timing around each rule contributes additional mass.
    const offsets = new Map([[0, 5], [-1, 1], [1, 1], [-2, .35], [2, .35]]);
    for (const offset of rule.offsets) offsets.set(offset, 1 + (offsets.get(offset) ?? 0));
    const priorWeight = Math.exp(rule.logWeight - best);
    for (const [offset, count] of offsets) {
      const day = rule.day + offset;
      if (day <= issuedOn) continue;
      const probability = priorWeight * count / (7.7 + samplesCount);
      dailyMass.set(day, (dailyMass.get(day) ?? 0) + probability);
      totalMass += probability;
    }
  }
  return { dailyMass, totalMass };
}

/** A regular monthly date brought forward to Friday if it lands on a weekend.
 * Require an observed advance and agreement on the next date, including for
 * months where the nominal date does not exist. Never infer a skipped month. */
export function weekdayMonthlySlot(dates, initialDays) {
  if (dates.length < 3 || initialDays < 23 || initialDays > 37) return;
  const days = dates.slice(-12).map(toDay);
  const months = days.map(calendarMonth);
  if (months.some((month, i) => month !== months[0] + i)) return;
  // With a short history, equal elapsed gaps have a simpler explanation.
  if (days.length < 5 && days.slice(2).every((day, i) => day - days[i + 1] === days[1] - days[0])) return;
  const nominal = (month, day) => Math.min(monthStart(month) + day - 1, monthEnd(month));
  const adjusted = day => day - (weekday(day) === 0 ? 2 : weekday(day) === 6 ? 1 : 0);
  let target;
  for (let day = 1; day <= 31; day++) {
    const scheduled = months.map(month => nominal(month, day));
    if (!scheduled.every((date, i) => adjusted(date) === days[i])) continue;
    if (scheduled.every((date, i) => date === days[i])) return;
    const next = adjusted(nominal(months.at(-1) + 1, day));
    if (target !== undefined && target !== next) return;
    target = next;
  }
  if (target === undefined) return;
  return new Date(target * dayMillis).toISOString().slice(0, 10);
}

/** Move a recommendation only if the recorded calendar rules all agree. */
export function exactMonthlySlot(dates, initialDays, ordinary, singleDay = false) {
  if (dates.length < (singleDay ? 2 : 5)) return;
  const days = dates.slice(-12).map(toDay);
  const months = days.map(calendarMonth);
  const stride = months[1] - months[0];
  if (stride < 1 || stride > 5 || (days.length < 5 && stride !== 1) || Math.abs(initialDays - stride * 30) > 7
    || months.some((month, i) => month !== months[0] + i * stride)) return;

  // An elapsed interval or a repeating sequence of intervals can look monthly
  // for a while. Require the calendar to explain a change in that sequence.
  const gaps = days.slice(1).map((day, i) => day - days[i]);
  // With just two months, use only a repeated day of the month or
  // two month ends. A whole-week interval is too ambiguous this early.
  if (days.length === 2) {
    const sameDate = days[0] - monthStart(months[0]) === days[1] - monthStart(months[1]);
    if (gaps[0] % 7 === 0 || (!sameDate && !days.every((day, i) => day === monthEnd(months[i])))) return;
  }
  for (let period = 1; period * 2 <= gaps.length; period++) {
    if (gaps.every((gap, i) => gap === gaps[i % period])) return;
  }

  const history = months.map(rulesForMonth);
  const next = rulesForMonth(months.at(-1) + stride);
  // A single exception need not erase a recurring monthly slot. Require
  // six exact matches, including the latest completion. Prefer unanimous
  // rules and abstain if equally well supported rules disagree.
  const tolerateOne = singleDay && stride === 1 && days.length >= 7;
  let best = tolerateOne ? 1 : 0;
  const targets = new Set();
  for (const [index, rule] of next.entries()) {
    if (history.at(-1)[index].day !== days.at(-1)) continue;
    let missed = 0;
    for (let i = 0; i < days.length && missed <= best; i++) {
      if (history[i][index].day !== days[i]) missed++;
    }
    if (missed > best) continue;
    if (missed < best) targets.clear();
    best = missed;
    targets.add(rule.day);
  }
  if (targets.size !== 1) return;
  const [target] = targets;
  const current = toDay(ordinary);
  if (target === current || Math.abs(target - current) > 7) return;
  return new Date(target * dayMillis).toISOString().slice(0, 10);
}

/** Choose a better-supported calendar date without widening the existing window. */
export function recommendMonthlySlot({ dates, issuedOn, ordinary, radius, initialDays }) {
  if (!Number.isInteger(initialDays) || initialDays < 12 || initialDays > 34
    || !Number.isInteger(radius) || radius < 0 || radius > 3 || !ordinary || dates.length < 4) return;
  const current = toDay(ordinary);
  const issue = toDay(issuedOn);
  const days = [...new Set(dates.map(toDay))].sort((left, right) => left - right).slice(-20);
  const latest = days.at(-1);
  if (!Number.isInteger(current) || !Number.isInteger(issue)
    || current - radius <= issue || issue < latest || issue - latest > 10) return;

  const slot = inferMonthlySlot(days);
  if (!slot || Math.abs(initialDays * slot.frequency - 30) > 8) return;
  const { samples, nextMonth } = slot;
  const rules = supportedRules(samples, nextMonth);
  if (!rules.length) return;
  const { dailyMass, totalMass } = nextDateMass(rules, issue, samples.length);
  if (!totalMass) return;
  function coverage(centre) {
    let probability = 0;
    for (let day = centre - radius; day <= centre + radius; day++) probability += dailyMass.get(day) ?? 0;
    return probability / totalMass;
  }

  const centres = new Set();
  for (const day of dailyMass.keys()) {
    for (let centre = day - radius; centre <= day + radius; centre++) {
      if (centre - radius > issue && Math.abs(centre - current) <= 32) centres.add(centre);
    }
  }
  const distanceFromCurrent = centre => Math.abs(centre - current);
  const ranked = [...centres].map(centre => ({ centre, mass: coverage(centre) }))
    .sort((left, right) => right.mass - left.mass || distanceFromCurrent(left.centre) - distanceFromCurrent(right.centre));
  const preferred = ranked[0];
  if (!preferred || preferred.centre === current) return;

  // Among near ties, move the suggested date by the smallest amount.
  const { centre, mass } = ranked.filter(choice => choice.mass >= preferred.mass - .014)
    .sort((left, right) => distanceFromCurrent(left.centre) - distanceFromCurrent(right.centre))[0];
  if (centre === current || mass < .66 || mass - coverage(current) < .22
    || losesCoveredMonthDate(samples, nextMonth, current, centre, radius)) return;
  const calendarLikelihood = Math.max(...rules.map(rule => historyLikelihood(rule.offsets) / samples.length));
  if (fixedIntervalDisagrees(days, initialDays, centre, radius, calendarLikelihood - .33)) return;

  return new Date(centre * dayMillis).toISOString().slice(0, 10);
}
