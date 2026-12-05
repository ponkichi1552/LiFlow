import { rotationCandidate } from './rotation-alignment.mjs';
import { longRotationPoint } from './work-rotation.mjs';

const dayNumber = date => Date.parse(date) / 86_400_000;

/** Check a saved future weekday against a rotation confirmed after an earlier skipped slot. */
export function recoverBeforeWeeklyAnchor({ dates, initialDays, ordinary, issuedOn, radius, model }) {
  if (radius !== 0 || model?.method !== 'weekly' || model.weeks !== 1 || dates.length < 12
    || initialDays < 2 || initialDays > 12) return;
  const last = dayNumber(dates.at(-1));
  const anchor = dayNumber(model.anchor);
  const old = dayNumber(ordinary);
  if (last !== dayNumber(issuedOn) || anchor <= last || old !== anchor + 7) return;

  const days = dates.slice(-32).map(dayNumber);
  const n = days.length;
  const first = days[n - 2] - days[n - 3];
  const second = days[n - 3] - days[n - 4];
  const cycle = first + second;
  if (first < 2 || second < 2 || Math.abs(first - second) < 2 || last - days[n - 2] !== cycle
    || old <= last + cycle || Math.abs(initialDays - cycle / 2) > 1) return;

  // A whole cycle preserves the expected phase. At least two observed single
  // steps after an earlier gap distinguish a resumed routine from one long pause.
  let expected = first;
  let previousSkips = 0;
  let firstCount = 0;
  let secondCount = 0;
  for (let index = n - 2; index > 0; index--) {
    const gap = days[index] - days[index - 1];
    if (gap === cycle) {
      if (firstCount + secondCount >= 2) previousSkips++;
      continue;
    }
    if (gap !== expected) break;
    if (expected === first) firstCount++;
    else secondCount++;
    expected = cycle - expected;
  }
  if (!previousSkips || firstCount < 2 || secondCount < 2) return;
  const target = last + second;
  if (target >= anchor || old - target > 14) return;

  const aligned = rotationCandidate(days);
  const point = longRotationPoint(dates, ordinary, 0);
  if (aligned?.next !== target || !point || point.period !== cycle || old + point.shift !== target
    || point.active < 2 || point.cycles < 4 || point.evidence < 6 || point.recentEvidence < 1 || point.confidence < .45) return;
  return new Date(target * 86_400_000).toISOString().slice(0, 10);
}
