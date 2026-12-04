const dayMillis = 86_400_000;
const serial = date => Date.parse(date) / dayMillis;
const moduloWeek = day => ((day % 7) + 7) % 7;
const fromWeekday = day => moduloWeek(day + 3) - 3;

function weeklyAnchor(dates) {
  let best;
  for (let weekday = 0; weekday < 7; weekday++) {
    const offsets = dates.map(day => fromWeekday(day - weekday));
    const exact = offsets.filter(offset => offset === 0).length;
    const close = offsets.filter(offset => Math.abs(offset) <= 1).length;
    const score = exact * 2 + close;
    if (best && score <= best.score) continue;
    const slots = dates.map((day, index) => day - offsets[index]);
    const gaps = slots.slice(1).map((slot, index) => (slot - slots[index]) / 7);
    best = { weekday, exact, close, gaps, score, next: slots.at(-1) + 7, offset: offsets.at(-1) };
  }
  return best;
}

function missingWeek(dates, current, offer) {
  const segment = dates.slice(-10);
  const fit = weeklyAnchor(segment);
  const gaps = fit.gaps;
  const latest = gaps.at(-1);
  if (latest > 2 || !gaps.every(gap => gap >= 1 && gap <= 4) || fit.exact < segment.length * .5
    || fit.close < segment.length * .75 || Math.abs(fit.offset) > 1 || current - fit.next < 4) return;
  const before = gaps.slice(0, -1);
  if (latest !== 1 && before.at(-1) !== 1) return;
  const singles = before.filter(gap => gap === 1).length;
  const recent = before.slice(-4).filter(gap => gap === 1).length;
  const fraction = singles / before.length;
  if (fraction < .6 || singles < 3 || recent < 2) return;
  const confidence = 1 + Number(fraction >= .7 && singles >= 4 && recent >= 3) + Number(fraction >= .8 && fit.exact >= 5);
  if (confidence >= 2) offer(fit.next, confidence);
}

function repeatedOmissions(dates, current, offer) {
  for (const length of [7, 11, 15]) {
    if (dates.length < length) continue;
    const fit = weeklyAnchor(dates.slice(-length));
    const latest = fit.gaps.at(-1);
    if (fit.exact / length < .6 || fit.close / length < .78 || Math.abs(fit.offset) > 1 || current - fit.next < 4
      || latest < 2 || !fit.gaps.every(gap => gap >= 1 && gap <= 5)) continue;
    const before = fit.gaps.slice(0, -1);
    if (before.at(-1) === 2 && before.at(-2) === 2) continue;
    const resumed = before.some((gap, i) => gap > 1 && before[i + 1] === 1);
    const singles = before.filter(gap => gap === 1).length;
    const fraction = singles / before.length;
    if (singles >= 4 && fraction >= .55 && (resumed || latest % 2 === 1)) {
      offer(fit.next, 1 + Number(resumed && fraction >= .65));
    }
  }
}

function confirmedNewWeekday(dates, current, offer) {
  for (const length of [2, 3, 4]) {
    if (dates.length < length + 6) continue;
    const recent = dates.slice(-length);
    const earlier = dates.slice(-length - 12, -length);
    const weekly = weeklyAnchor(recent);
    if (weekly.exact !== length || !weekly.gaps.every(gap => gap === 1) || current >= weekly.next - 1) continue;
    const counts = Array(7).fill(0);
    for (const date of earlier) counts[moduloWeek(date)]++;
    const [first, second] = counts.map((count, weekday) => ({ count, weekday })).sort((a, b) => b.count - a.count);
    if (second.count < 2 || first.count + second.count < earlier.length * .72
      || Math.abs(fromWeekday(first.weekday - second.weekday)) < 2) continue;
    const phases = [first.weekday, second.weekday];
    if (phases.includes(weekly.weekday) || !phases.includes(moduloWeek(earlier.at(-1)))) continue;
    const transition = recent[0] - earlier.at(-1);
    if (transition < 5 || transition > 15) continue;
    const pairs = earlier.slice(1).filter((day, i) => day - earlier[i] < 7 && moduloWeek(day) !== moduloWeek(earlier[i])
      && phases.includes(moduloWeek(day)) && phases.includes(moduloWeek(earlier[i]))).length;
    if (pairs >= 6) offer(weekly.next, 2);
  }
}

export function adjustForWeeklyRecordGaps({ dates, date, radius, recordedOn, initialDays }) {
  if (!date || initialDays === null || initialDays < 2 || initialDays >= 14 || radius > 2) return;
  const current = serial(date);
  const receipt = serial(recordedOn);
  if (current - radius <= receipt) return;
  const history = [...new Set(dates.map(serial))].sort((a, b) => a - b).slice(-22);
  if (history.length < 5 || history.at(-1) > receipt) return;

  let best;
  const offer = (day, confidence) => {
    if (day === current || day - radius <= receipt || Math.abs(day - current) > 9) return;
    if (!best || confidence > best.confidence) best = { day, confidence };
  };
  const horizon = current - history.at(-1);
  if (horizon >= 10) {
    missingWeek(history, current, offer);
    repeatedOmissions(history, current, offer);
  }
  if (horizon < 6) confirmedNewWeekday(history, current, offer);
  return best ? new Date(best.day * dayMillis).toISOString().slice(0, 10) : undefined;
}
