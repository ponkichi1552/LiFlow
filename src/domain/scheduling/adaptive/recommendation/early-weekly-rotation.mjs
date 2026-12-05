import { rotationCandidate } from './rotation-alignment.mjs';
import { longRotationPoint } from './work-rotation.mjs';

const dayNumber = date => Date.parse(date) / 86_400_000;

/** Retain a weekday after an irregular receipt if the same shift previously returned to it. */
export function selectWeeklyReturn({ dates, ordinary, recordedOn, initialDays, radius, weeklyDate, slotDate }) {
  if (initialDays !== 7 || radius !== 0 || dates.length < 7 || !weeklyDate || weeklyDate !== slotDate
    || !ordinary || weeklyDate <= recordedOn || ordinary <= recordedOn) return;
  const samples = dates.slice(-16).map(dayNumber);
  const last = samples.at(-1);
  const receiptDelay = dayNumber(recordedOn) - last;
  const phase = dayNumber(weeklyDate);
  const shift = last + 7 - phase;
  if (receiptDelay < 1 || receiptDelay > 3 || Math.abs(shift) !== 1 || dayNumber(ordinary) !== last + 7) return;
  const latestSlot = last - shift;
  let previous;
  let returns = 0;
  let exact = 0;
  for (const actual of samples.slice(0, -1)) {
    const slot = phase + 7 * Math.round((actual - phase) / 7);
    const offset = actual - slot;
    if (Math.abs(offset) > 1 || previous && (slot <= previous.slot || slot > previous.slot + 14)) return;
    if (offset === 0) {
      exact++;
      if (previous?.offset === shift && slot === previous.slot + 7) returns++;
    }
    previous = { slot, offset };
  }
  if (latestSlot === previous.slot + 14 && returns > 0 && exact >= Math.ceil((samples.length - 1) * .75)) return weeklyDate;
}

/** Prefer the next weekly occurrence when the received day fits the impending slot. */
export function nextAfterCompletedWeeklySlot({ dates, issuedOn, ordinary, slots, initialDays }) {
  if (!slots || initialDays < 5 || initialDays > 9 || dates.length < 5 || dates.at(-1) !== issuedOn) return;
  const current = dayNumber(ordinary);
  const ahead = current - dayNumber(issuedOn);
  if (ahead < 1 || ahead > 2 || dayNumber(slots) !== current + 7) return;

  const recent = dates.slice(-9, -1);
  let previous;
  let directWeeks = 0;
  let exact = 0;
  for (const date of recent) {
    const day = dayNumber(date);
    const offset = ((day - current + 3) % 7 + 7) % 7 - 3;
    if (Math.abs(offset) > 2) return;
    const slot = day - offset;
    if (previous !== undefined) {
      const gap = slot - previous;
      if (gap !== 7 && gap !== 14) return;
      if (gap === 7) directWeeks++;
    }
    if (offset === 0) exact++;
    previous = slot;
  }
  if (current - previous === 14 && directWeeks >= 3 && exact >= recent.length * .625) return slots;
}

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
