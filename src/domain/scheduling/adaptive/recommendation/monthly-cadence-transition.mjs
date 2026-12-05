const dayMs = 86_400_000;
const dayNumber = value => Date.parse(value) / dayMs;
const dateLabel = value => new Date(value * dayMs).toISOString().slice(0, 10);
const median = values => {
  const sorted = [...values].sort((left, right) => left - right);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
};
const range = values => Math.max(...values) - Math.min(...values);
const monthStart = index => Date.UTC(Math.floor(index / 12), ((index % 12) + 12) % 12, 1) / dayMs;
function monthDay(day) {
  const d = new Date(day * dayMs);
  const month = d.getUTCFullYear() * 12 + d.getUTCMonth();
  return { day, month, position: d.getUTCDate(), beforeEnd: monthStart(month + 1) - 1 - day };
}
function earlyEnd(rows) {
  if (rows.length < 4 || rows.length > 8 || rows.at(-1).beforeEnd < 7) return;
  const months = new Set(rows.map(row => row.month));
  if (months.size < 3 || rows.at(-1).month - rows[0].month > months.size + 1) return;
  const end = rows.filter(row => row.beforeEnd <= 2);
  const interior = rows.filter(row => row.beforeEnd >= 7 && row.position >= 6);
  if (end.length + interior.length !== rows.length || end.length < 2 || interior.length < 2) return;
  // A shift wholly within one month cannot count as repeated evidence.
  const endMonths = new Set(end.map(row => row.month));
  const interiorMonths = new Set(interior.map(row => row.month));
  if (endMonths.size !== end.length || interiorMonths.size !== interior.length
    || !interior.some(row => endMonths.has(row.month)) || rows.at(-1).month - end.at(-1).month > 2
    || range(interior.map(row => row.position)) > 4) return;
  const middle = median(interior.map(row => row.position));
  if (middle < 7 || middle > 22) return;
  return monthStart(rows.at(-1).month + 1) - 1 - Math.round(median(end.map(row => row.beforeEnd)));
}
function changedPosition(rows) {
  if (rows.length < 6 || new Set(rows.map(row => row.month)).size !== rows.length
    || rows.at(-1).month - rows[0].month > rows.length + 3) return;
  for (let size = Math.min(8, rows.length - 3); size >= 3; size--) {
    const before = rows.slice(0, -size).slice(-7).map(row => row.position);
    const after = rows.slice(-size);
    const recent = after.map(row => row.position);
    const position = median(recent);
    if (range(before) > 4 || range(recent) > 4 || Math.abs(median(before) - position) < 6
      || !recent.slice(-2).includes(position)
      || after.slice(1).some((row, i) => row.month - after[i].month > 2)) continue;
    return Math.min(monthStart(rows.at(-1).month + 1) + Math.round(position) - 1, monthStart(rows.at(-1).month + 2) - 1);
  }
}
const weekday = day => ((day + 4) % 7 + 7) % 7;
function preservesWeekday(rows, phase, target, ordinary, radius) {
  const observed = phase === 'early' ? rows.filter(row => row.beforeEnd <= 2) : rows;
  const targetMonth = monthDay(target).month;
  const rules = [];
  for (let index = 0; index < 28; index++) {
    const ordinal = Math.floor(index / 7), wanted = index % 7;
    rules.push(month => {
      const end = monthStart(month + 1) - 1;
      return end - (weekday(end) - wanted + 7) % 7 - 7 * ordinal;
    });
    if (phase === 'changed') rules.push(month => {
      const first = monthStart(month);
      return first + (wanted - weekday(first) + 7) % 7 + 7 * ordinal;
    });
  }
  rules.push(month => {
    let day = monthStart(month + 1) - 1;
    while (weekday(day) === 6 || weekday(day) === 0) day--;
    return day;
  });
  for (const rule of rules) {
    const errors = observed.map(row => Math.abs(row.day - rule(row.month)));
    if (errors.some(error => error > 1) || errors.filter(error => error === 0).length < 2) continue;
    const alternative = rule(targetMonth);
    if (Math.abs(alternative - ordinary) <= radius && Math.abs(alternative - target) > radius) return false;
  }
  return true;
}
function preservesElapsed(dates, initialDays, ordinary, target, radius) {
  for (let interval = Math.max(9, initialDays - 4); interval <= initialDays + 4; interval++) {
    for (const observed of dates.slice(-3)) {
      for (let offset = -1; offset <= 1; offset++) {
        const anchor = observed + offset;
        const ticks = dates.map(day => Math.round((day - anchor) / interval));
        const errors = dates.map((day, index) => Math.abs(day - (anchor + ticks[index] * interval)));
        if (ticks.slice(1).some((tick, index) => tick <= ticks[index] || tick - ticks[index] > 3)
          || errors.some(error => error > 2)
          || errors.filter(error => error === 0).length < dates.length / 2) continue;
        const elapsed = anchor + (ticks.at(-1) + 1) * interval;
        if (Math.abs(elapsed - ordinary) <= radius && Math.abs(elapsed - target) > radius) return false;
      }
    }
  }
  return true;
}
export function additionalMonthlyDate({ dates, issuedOn, ordinary, radius, initialDays }) {
  if (!Number.isInteger(initialDays) || !Number.isInteger(radius) || radius < 1 || radius > 3 || !ordinary) return;
  const phase = initialDays >= 12 && initialDays <= 20 ? 'early' : initialDays >= 25 && initialDays <= 34 ? 'changed' : undefined;
  if (!phase) return;
  const history = [...new Set(dates.map(dayNumber))].sort((a,b) => a-b);
  const issue = dayNumber(issuedOn), current = dayNumber(ordinary), last = history.at(-1);
  if (!history.length || !Number.isInteger(issue) || !Number.isInteger(current)
    || current - radius <= issue || last > issue || issue - last > 10) return;
  const rows = (phase === 'early' ? history : history.slice(-16)).map(monthDay);
  const target = phase === 'early' ? earlyEnd(rows) : changedPosition(rows);
  if (target === undefined || target - radius <= issue || Math.abs(target - current) <= radius
    || Math.abs(target - current) > 32 || !preservesWeekday(rows, phase, target, current, radius)
    || !preservesElapsed(rows.map(row => row.day), initialDays, current, target, radius)) return;
  return dateLabel(target);
}
