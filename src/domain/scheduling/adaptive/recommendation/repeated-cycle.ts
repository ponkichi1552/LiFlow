/** Recognize a recent sequence of actual gaps. Never synthesize a completion. */
function exactRotation(gaps: readonly number[], initialDays: number) {
  // Two different weekdays, each seen twice since registration.
  if (gaps.length === 3 && initialDays >= 2 && initialDays <= 7
    && gaps[0] === gaps[2] && gaps[0] + gaps[1] === 7) return gaps[1];
  for (let period = 2; period <= 6 && period * 2 <= gaps.length; period++) {
    const cycle = gaps.slice(-period);
    if (!cycle.every((days, i) => days === gaps[gaps.length - 2 * period + i])) continue;
    if (cycle.every(days => days === cycle[0])) continue;
    const span = cycle.reduce((a, b) => a + b, 0);
    // A weekly rotation identifies its own weekdays. Other cycles also need
    // support from the household's configured frequency or another full turn.
    if (span > 28) continue;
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
  if (last < 2 || last > 21 || gaps.at(-2) !== last) return;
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

export function repeatedCycleGap(gaps: readonly number[], initialDays: number) {
  if (gaps.length < 3 || gaps.some(days => !Number.isInteger(days) || days < 1)) return;
  return exactRotation(gaps, initialDays) ?? steadyInterval(gaps) ?? recurringWeek(gaps);
}
