const dayMillis = 86_400_000;
const toDay = date => Date.parse(date) / dayMillis;
const monthStart = month => Date.UTC(Math.floor(month / 12), month % 12, 1) / dayMillis;
const fixedIntervals = [7, 10, 12, 13, 14, 15, 16, 17, 18, 20, 21];

function lowerMedian(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

function monthlySlots(history) {
  const months = new Map();
  for (const date of history) {
    const month = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
    const dates = months.get(month) ?? [];
    dates.push(toDay(date));
    if (dates.length > 2) return;
    months.set(month, dates);
  }
  const currentMonth = [...months.keys()].at(-1);
  const recent = [...months].filter(([month]) => month >= currentMonth - 7);
  const pairs = recent.filter(([, dates]) => dates.length === 2);
  if (pairs.length < 3 || !pairs.some(([month]) => month >= currentMonth - 2)
    || recent.at(-2)[0] < currentMonth - 1) return;

  const offsets = [0, 1].map(index => lowerMedian(pairs.map(([month, dates]) => dates[index] - monthStart(month))));
  const separation = offsets[1] - offsets[0];
  if (separation < 8 || separation > 23) return;
  const slots = [[], []];
  for (const [month, dates] of recent) {
    const matched = new Set();
    for (const date of dates) {
      const offset = date - monthStart(month);
      const first = Math.abs(offset - offsets[0]);
      const second = Math.abs(offset - offsets[1]);
      const index = first < second ? 0 : 1;
      if (Math.min(first, second) > 4 || Math.abs(first - second) < 3 || matched.has(index)) return;
      matched.add(index);
      slots[index].push({ month, date });
    }
  }
  return slots;
}

function monthlyTargets(records, month) {
  if (records.length < 4 || records.at(-1).month < month - 2) return [];
  const supported = [];
  for (const fromEnd of [false, true]) {
    const offsets = records.map(({ month: observedMonth, date }) => fromEnd
      ? monthStart(observedMonth + 1) - 1 - date : date - monthStart(observedMonth));
    const offset = lowerMedian(offsets);
    const errors = offsets.map(observed => Math.abs(observed - offset));
    const exact = errors.filter(error => error === 0).length;
    if (exact < 3 || exact < records.length / 2 || errors.filter(error => error <= 2).length < Math.ceil(records.length * .8)
      || errors.slice(-2).every(error => error > 1)) continue;
    const lastDay = monthStart(month + 1) - 1;
    const target = fromEnd ? lastDay - offset : Math.min(monthStart(month) + offset, lastDay);
    const loss = errors.reduce((total, error) => total + Math.min(4, error), 0) / records.length;
    supported.push({ target, loss });
  }
  const best = Math.min(...supported.map(({ loss }) => loss));
  return supported.filter(({ loss }) => loss <= best + .35).map(({ target }) => target);
}

// A fixed interval and a pair of recurring dates can both explain the observed months.
function elapsedTargets(history) {
  const days = history.slice(-10).map(toDay);
  const targets = [];
  for (const period of fixedIntervals) {
    for (const anchor of days.slice(-3)) {
      const phases = days.map(day => {
        const tick = Math.round((day - anchor) / period);
        return { tick, error: Math.abs(day - anchor - tick * period) };
      });
      const gaps = phases.slice(1).map(({ tick }, index) => tick - phases[index].tick);
      if (gaps.some(gap => gap < 1 || gap > 3) || gaps.filter(gap => gap === 1).length < gaps.length * .65) continue;
      if (phases.filter(({ error }) => error === 0).length < days.length * .55
        || phases.filter(({ error }) => error <= 1).length < days.length * .8 || phases.at(-1).error > 1) continue;
      targets.push(anchor + (phases.at(-1).tick + 1) * period);
    }
  }
  return targets;
}

/** Keep both monthly slots when a missed record would otherwise make the next round distant. */
export function selectHalfMonthSlot({ dates, recordedOn, date, radius, initialDays }, selectedDate = date) {
  if (initialDays === null || initialDays < 10 || initialDays > 21 || !selectedDate
    || !Number.isInteger(radius) || radius < 0 || radius > 3 || dates.length < 8) return;
  const current = toDay(selectedDate);
  const issued = toDay(recordedOn);
  if (current - radius <= issued) return;
  const history = dates.slice(-16);
  const latest = toDay(history.at(-1));
  if (issued < latest || issued - latest > 10) return;

  const slots = monthlySlots(history);
  if (!slots) return;
  const laterSlot = slots[1].at(-1).date === latest;
  const currentMonth = slots[laterSlot ? 1 : 0].at(-1).month;
  const nextSlot = laterSlot ? 0 : 1;
  const targets = slots.map((records, index) =>
    monthlyTargets(records, index === nextSlot ? currentMonth + Number(laterSlot) : currentMonth));
  if (targets.some(dates => !dates.length)) return;

  // Preserve the current interval width even when several plausible rules predict different dates.
  const possibleDates = [...targets[nextSlot], ...elapsedTargets(history)];
  const low = Math.max(...possibleDates) - radius;
  const high = Math.min(...possibleDates) + radius;
  if (low > high) return;
  const centre = Math.max(low, Math.min(high, lowerMedian(possibleDates)));
  if (centre - radius <= issued || centre - latest < 6 || centre - latest > 24
    || Math.abs(current - centre) < Math.max(5, 2 * radius + 1)) return;
  return new Date(centre * dayMillis).toISOString().slice(0, 10);
}
