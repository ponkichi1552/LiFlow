const dayMillis = 86_400_000;
const dayNumber = date => Date.parse(date) / dayMillis;

function calendarPosition(serial) {
  const date = new Date(serial * dayMillis);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return { serial, month: year * 12 + month, day, fromEnd: lastDay - day };
}

// A new fit of the adopted method can confirm the recurring interior date of a
// twice-monthly chore while the older adopted center is still within its window.
export function supportedRefit({ dates, ordinary, adopted, fitted, issuedOn, radius }) {
  if (!fitted || !ordinary || ordinary !== adopted || radius < 1 || radius > 3) return;
  const next = dayNumber(fitted);
  const before = dayNumber(ordinary);
  if (Math.abs(next - before) !== 1 || Math.min(next, before) - radius <= dayNumber(issuedOn)) return;

  const history = dates.slice(-12).map(date => calendarPosition(dayNumber(date)));
  if (history.length < 8) return;
  const last = history.at(-1);
  const target = calendarPosition(next);
  if (last.fromEnd > 3 || target.month !== last.month + 1 || target.month !== calendarPosition(before).month) return;

  const byMonth = new Map();
  for (const record of history) {
    const observations = byMonth.get(record.month) ?? [];
    observations.push(record);
    if (observations.length > 2) return;
    byMonth.set(record.month, observations);
  }

  const interiors = [];
  const ends = new Map();
  let pairedMonths = 0;
  for (const [month, observations] of byMonth) {
    const edge = observations.filter(record => record.fromEnd <= 3);
    const interior = observations.filter(record => record.day >= 7 && record.fromEnd >= 7);
    if (edge.length + interior.length !== observations.length || edge.length > 1 || interior.length > 1) return;
    if (edge.length) ends.set(month, edge[0]);
    if (interior.length) interiors.push(interior[0]);
    if (edge.length && interior.length) pairedMonths++;
  }
  const supporting = interiors.filter(record => record.day === target.day).length;
  if (pairedMonths < 4 || supporting < Math.ceil(interiors.length * 2 / 3)) return;

  const drops = day => Math.abs(day - before) <= radius && Math.abs(day - next) > radius;
  const firstDay = next - target.day + 1;
  const lastDay = next + target.fromEnd;
  let elapsedSupport = 0;
  for (const record of interiors) {
    // Keep positions already covered under both month boundaries and intervals
    // that recur or start at the same distance from month-end.
    if (Math.abs(record.day - target.day) > 3 || drops(firstDay + record.day - 1) || drops(lastDay - record.fromEnd)) return;
    const previous = ends.get(record.month - 1);
    if (previous && drops(last.serial + record.serial - previous.serial)) {
      elapsedSupport++;
      if (previous.fromEnd === last.fromEnd || elapsedSupport >= 2) return;
    }
  }
  return fitted;
}
