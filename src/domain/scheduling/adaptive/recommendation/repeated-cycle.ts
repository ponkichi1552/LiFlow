/** Alternate longer intervals when both retain the weekday and differ by
 * one week. A whole missing fortnight cannot explain that difference. */
function alternatingWeeks(left: number, right: number, initialDays: number) {
  return initialDays % 7 === 0 && Math.min(left, right) >= 14 && Math.max(left, right) <= 28
    && left % 7 === 0 && right % 7 === 0 && Math.abs(left - right) === 7;
}

/** Recognize a recent sequence of actual gaps. Never synthesize a completion. */
function exactRotation(gaps: readonly number[], initialDays: number) {
  // If the first weekday has already returned, a short initial cadence
  // supports trying the intervening weekday for the next occurrence.
  if (gaps.length === 2 && initialDays >= 2 && initialDays <= 5 && gaps[0] + gaps[1] === 7) return gaps[0];
  // Two different weekdays, each seen twice since registration.
  if (gaps.length === 3 && initialDays >= 2 && initialDays <= 7
    && gaps[0] === gaps[2] && gaps[0] + gaps[1] === 7) return gaps[1];
  if (gaps.length === 3 && gaps[0] === gaps[2] && alternatingWeeks(gaps[0], gaps[1], initialDays)) return gaps[1];
  // A short/long pair can compensate for moving one chore by a day.
  // Anticipate its return only when the pattern starts repeating, all three
  // gaps are distinct and their average agrees with the household setting.
  if ((gaps.length === 4 || gaps.length === 5) && initialDays >= 2 && initialDays < 7) {
    const first = gaps.slice(0, 3);
    if (new Set(first).size === 3 && first.every(gap => Math.abs(gap - initialDays) <= 1)
      && gaps.slice(3).every((gap, index) => gap === first[index])) return first[gaps.length - 3];
  }
  for (let period = 2; period <= 6 && period * 2 <= gaps.length; period++) {
    const cycle = gaps.slice(-period);
    if (!cycle.every((days, i) => days === gaps[gaps.length - 2 * period + i])) continue;
    if (cycle.every(days => days === cycle[0])) continue;
    const span = cycle.reduce((a, b) => a + b, 0);
    // A weekly rotation identifies its own weekdays. Other cycles also need
    // support from the household's configured frequency or another full turn.
    // A pair of alternating whole-week intervals can span more than a
    // month. Keep the same weekday and limit the adjustment to one week.
    if (span > 28) {
      if (period === 2 && alternatingWeeks(cycle[0], cycle[1], initialDays)) return cycle[0];
      continue;
    }
    const closeToSetting = span >= 6 && Math.abs(span / period - initialDays) <= Math.max(1, initialDays * .3);
    if (span !== 7 && !closeToSetting
      && (period * 3 > gaps.length || !cycle.every((days, i) => days === gaps[gaps.length - 3 * period + i]))) continue;
    return cycle[0];
  }
}

/** Anchor whole weeks on the latest receipt, allowing a few absent records. */
function recurringWeek(gaps: readonly number[]) {
  const counts = [1, 0, 0, 0, 0, 0, 0];
  let age = 0;
  let records = 1;
  for (let i = gaps.length - 1; i >= 0 && age + gaps[i] < 28; i--) {
    age += gaps[i];
    counts[age % 7]++;
    records++;
  }
  if (age < 14 || counts.includes(1) || counts[0] < 3) return;
  const active = counts.filter(Boolean).length;
  if (active < 2 || active > 6) return;
  let expected = 0;
  for (let i = 0; i <= age; i++) if (counts[i % 7]) expected++;
  if (records * 4 < expected * 3) return;
  const next = counts.findLastIndex(Boolean);
  if (counts[next] >= 3) return 7 - next;
}

/** Accept a constant interval after a sustained run, or a return to an
 * established routine after a different run. A single gap is not a switch. */
function steadyInterval(gaps: readonly number[]) {
  const last = gaps.at(-1)!;
  if (last < 2 || last > 21) return;
  if (gaps.at(-2) !== last) {
    // One return can restore an established interval after a shorter run
    // of a different routine. Ignore isolated pauses and large changes.
    const interim = gaps.at(-2)!;
    if (gaps.length < 8 || Math.abs(interim - last) > 7) return;
    let start = gaps.length - 2;
    while (start > 0 && gaps[start - 1] === interim) start--;
    const run = gaps.length - 1 - start;
    if (run >= 3 && start > run && gaps.slice(start - run - 1, start).every(gap => gap === last)) return last;
    return;
  }
  if (gaps.at(-3) === last && gaps.at(-4) === last) return last;
  const change = gaps.findLastIndex(gap => gap !== last);
  if (change < 3) return;
  // Distinguish a new run of three from an isolated gap or a short break.
  if (gaps.at(-3) === last && gaps.slice(change - 3, change + 1).every(days => days === gaps[change])) return last;
  const old = gaps[change];
  let start = change;
  while (start > 0 && gaps[start - 1] === old) start--;
  if (change > start && start >= 3 && gaps.slice(start - 3, start).every(days => days === last)) return last;
}

/** Keep a short routine when actual records confirm the initial cadence.
 * Ignore an isolated one-day displacement only after two matching gaps. */
function corroboratedInterval(gaps: readonly number[], initialDays: number) {
  if (initialDays < 2 || initialDays >= 7) return;
  const recent = gaps.slice(-7);
  const shifted = recent.filter(gap => gap !== initialDays);
  if (!shifted.length || (shifted.length === 1 && recent.length >= 3
    && Math.abs(shifted[0] - initialDays) === 1)) return initialDays;
}

/** A small departure from the usual weekday can shift the next estimate.
 * Restore that weekday only after a previous departure and return. */
function recurringWeekday(gaps: readonly number[], initialDays: number) {
  if (initialDays % 7 !== 0 || initialDays > 21 || gaps.length < 4) return;
  const offsets = [0];
  for (const gap of gaps.slice(-11)) offsets.push(offsets.at(-1)! + gap - initialDays);
  const phase = [...offsets].sort((a, b) => a - b)[Math.floor(offsets.length / 2)];
  if (offsets.at(-1) === phase || offsets.at(-2) !== phase
    || offsets.filter(offset => offset === phase).length * 2 <= offsets.length
    || offsets.some(offset => Math.abs(offset - phase) > 2)
    || offsets.slice(0, -1).every(offset => offset === phase)) return;
  return initialDays + phase - offsets.at(-1)!;
}

export function repeatedCycleGap(gaps: readonly number[], initialDays: number) {
  if (!gaps.length || gaps.some(days => !Number.isInteger(days) || days < 1)) return;
  // On the second completion, only the actual configured short gap
  // can corroborate the initial cadence. Do not infer a new rotation.
  if (gaps.length === 1) return corroboratedInterval(gaps, initialDays);
  return exactRotation(gaps, initialDays) ?? steadyInterval(gaps) ?? recurringWeek(gaps) ?? corroboratedInterval(gaps, initialDays)
    ?? recurringWeekday(gaps, initialDays);
}


/** Whole weeks can temporarily resemble a month-end chore after missed
 * records. Require one stable weekday, allowing only doubled intervals. */
export function establishedWeeks(gaps: readonly number[], initialDays: number) {
  if (initialDays < 7 || initialDays > 28 || initialDays % 7 !== 0 || gaps.length < 6) return;
  const recent = gaps.slice(-12);
  if (recent.some(gap => gap !== initialDays && gap !== 2 * initialDays)) return;
  if (recent.filter(gap => gap === initialDays).length * 3 < recent.length * 2) return;
  if (recent.slice(-3).every(gap => gap === 2 * initialDays)) return;
  return initialDays;
}
