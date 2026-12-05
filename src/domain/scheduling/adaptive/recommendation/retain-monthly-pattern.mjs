const dayMillis = 86_400_000;
const toDay = date => Date.parse(date) / dayMillis;
const weekday = day => ((day + 4) % 7 + 7) % 7;

function calendarMonth(day) {
  const date = new Date(day * dayMillis);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

const monthStart = month => Date.UTC(Math.floor(month / 12), month % 12, 1) / dayMillis;
const monthEnd = month => monthStart(month + 1) - 1;

function businessDayFromEnd(month, index) {
  let day = monthEnd(month);
  for (let remaining = index; ; day--) {
    const dayOfWeek = weekday(day);
    if (dayOfWeek >= 1 && dayOfWeek <= 5 && remaining-- === 0) return day;
  }
}

const monthlyRules = [
  ...Array.from({ length: 31 }, (_, day) => month => Math.min(monthStart(month) + day, monthEnd(month))),
  ...Array.from({ length: 9 }, (_, daysBeforeEnd) => month => monthEnd(month) - daysBeforeEnd),
  ...Array.from({ length: 4 }, (_, index) => month => businessDayFromEnd(month, index)),
  ...Array.from({ length: 28 }, (_, index) => month => {
    const first = monthStart(month);
    return first + (index % 7 - weekday(first) + 7) % 7 + Math.floor(index / 7) * 7;
  }),
];

/** Retain the inferred last weekday only when observed monthly rules do not support the other date. */
export function retainsLearnedLastWeekday(dates, forecast, selected, recordedOn) {
  if (!selected || !forecast || forecast <= recordedOn || dates.length < 2) return false;
  const history = dates.slice(-6).map(toDay);
  const latest = history.at(-1);
  if (latest > toDay(recordedOn)) return false;
  const months = history.map(calendarMonth);
  const nextMonth = months.at(-1) + 1;
  if (toDay(forecast) !== businessDayFromEnd(nextMonth, 0)
    || history.some((day, index) => day !== businessDayFromEnd(months[index], 0)
      || index > 0 && months[index] !== months[index - 1] + 1)) return false;
  if (history.every((day, index) => day === monthEnd(months[index]))
    || history.every(day => weekday(day) === weekday(latest))) return false;
  const other = toDay(selected);
  if (monthlyRules.some(rule => rule(nextMonth) === other && history.every((day, index) => day === rule(months[index])))) return false;
  const otherGap = other - latest;
  return !history.slice(1).every((day, index) => day - history[index] === otherGap);
}

function matchingRules(months) {
  const ranked = [];
  const count = months.length;
  const minimumExact = Math.max(3, Math.ceil(count * .5));
  const minimumNear = Math.ceil(count * .8);
  for (const rule of monthlyRules) {
    let loss = 0, exact = 0, near = 0;
    for (const [month, day] of months) {
      const error = Math.abs(day - rule(month));
      loss += Math.min(error, 4);
      exact += Number(error === 0);
      near += Number(error <= 1);
    }
    if (exact >= minimumExact && near >= minimumNear) {
      ranked.push({ rule, score: loss / count - .07 * exact / count });
    }
  }
  return ranked.sort((left, right) => left.score - right.score);
}

/** Keep an established monthly rule when the recent history resumes after a missing month. */
export function retainMonthlyPattern({ dates, date, recordedOn, initialDays, radius }, selectedDate = date) {
  if (initialDays === null || initialDays < 25 || initialDays > 36 || !selectedDate
    || dates.length < 6 || !Number.isInteger(radius) || radius < 0 || radius > 3) return;
  const current = toDay(selectedDate);
  const issued = toDay(recordedOn);
  if (current - radius <= issued) return;
  const history = dates.slice(-12).map(toDay);
  const latest = history.at(-1);
  if (latest > issued || issued - latest > 14) return;

  const months = history.map(day => [calendarMonth(day), day]);
  const gaps = months.slice(1).map(([month], index) => month - months[index][0]);
  const missing = gaps.findLastIndex(gap => gap > 1);
  if (missing < 2 || missing < gaps.length - 5 || missing > gaps.length - 2
    || gaps.some(gap => gap < 1 || gap > 2)
    || gaps.filter(gap => gap === 2).length > Math.floor(gaps.length / 3)) return;
  const nextMonth = months.at(-1)[0] + 1;
  if (calendarMonth(current) !== nextMonth) return;

  const overall = matchingRules(months);
  if (!overall.length || overall[0].score > .72) return;
  const beforeGap = matchingRules(months.slice(0, missing + 1));
  if (!beforeGap.length) return;
  const established = new Set(beforeGap.filter(({ score }) => score <= beforeGap[0].score + .17)
    .map(({ rule }) => rule));
  // A different weekday can stay within one day of the old rule for months.
  const recent = months.slice(-2);
  const matchingDates = overall
    .filter(({ rule, score }) => score <= overall[0].score + .18 && established.has(rule)
      && recent.some(([month, day]) => rule(month) === day))
    .map(({ rule }) => rule(nextMonth));
  if (!matchingDates.length) return;

  // Use the closest centre whose unchanged window covers every supported date.
  const low = Math.max(...matchingDates) - radius;
  const high = Math.min(...matchingDates) + radius;
  if (low > high || (current >= low && current <= high)) return;
  const centre = Math.max(low, Math.min(high, current));
  if (centre - radius <= issued || Math.abs(centre - current) > 5) return;
  return new Date(centre * dayMillis).toISOString().slice(0, 10);
}

function followsRollingWeekday(history, ordinary) {
  const recent = history.slice(-8);
  const latest = recent.at(-1);
  const forecastGap = ordinary - latest;
  for (const direction of [-1, 1]) {
    for (let interval = Math.max(25, forecastGap - 2); interval <= Math.min(36, forecastGap + 2); interval++) {
      const shiftToWeekday = day => {
        let next = day + interval;
        while (weekday(next) === 0 || weekday(next) === 6) next += direction;
        return next;
      };
      if (shiftToWeekday(latest) === ordinary
        && recent.slice(1).every((day, index) => shiftToWeekday(recent[index]) === day)) return true;
    }
  }
  return false;
}

/** Keep observed monthly weekdays together when a newly issued window drifts past them. */
export function coverMonthEnd({ dates, ordinary, issuedOn, initialDays, radius, alternatives }) {
  if (!Number.isInteger(initialDays) || initialDays < 25 || initialDays > 36
    || !Number.isInteger(radius) || radius < 1 || radius > 3 || dates.length < 8) return;
  const issued = toDay(issuedOn);
  const current = toDay(ordinary);
  if (current - radius <= issued) return;
  const history = dates.slice(-12).map(toDay);
  const latest = history.at(-1);
  if (issued < latest || issued - latest > 14) return;
  const months = history.map(calendarMonth);
  const nextMonth = months.at(-1) + 1;
  if (calendarMonth(current) !== nextMonth + 1
    || months.slice(1).some((month, index) => month !== months[index] + 1)) return;
  const offsets = history.map((day, index) => {
    const month = months[index];
    if (day === businessDayFromEnd(month, 0)) return 0;
    return day === businessDayFromEnd(month, 1) ? 1 : Infinity;
  });
  if (offsets.some(offset => offset > 1)) return;
  const split = Math.floor(offsets.length / 2);
  const mostlyLastWeekday = values => values.filter(offset => offset === 0).length * 2 > values.length;
  if (!mostlyLastWeekday(offsets.slice(0, split)) || !mostlyLastWeekday(offsets.slice(split))) return;

  const finalDay = businessDayFromEnd(nextMonth, 0);
  const firstDay = businessDayFromEnd(nextMonth, Math.max(...offsets));
  const centre = firstDay + radius;
  if (centre >= current || current - centre > 2 || firstDay <= issued || centre + radius < finalDay) return;
  const candidate = new Date(centre * dayMillis).toISOString().slice(0, 10);
  // A fixed elapsed interval adjusted for weekends can produce the same month-end history.
  if (!alternatives.some(dates => dates.includes(candidate)) || followsRollingWeekday(history, current)) return;
  return candidate;
}
