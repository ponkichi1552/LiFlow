import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
const { replayAdaptiveHistory, adaptiveModeConversionDays } = await import('../src/domain/scheduling/adaptive/history.ts');
const { adaptiveWindowRadius } = await import('../src/domain/scheduling/adaptive/models.ts');
const { personalAdaptiveNextIntervalDays } = await import('../src/domain/scheduling/adaptive/personal-models.ts');
const { selectRegularChoreMethod } = await import('../src/domain/scheduling/adaptive/regular-models.ts');
const { addDays } = await import('../src/domain/scheduling/local-date.ts');
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const baseline = { choreId: 'personal-bathroom', kind: 'personal', mode: 'balanced',
  initialDays: { frequent: 7, balanced: 14, relaxed: 28 }, enabled: true, fixedDays: null, version: 'recipe-v1' };
function complete(sequence, day, change = {}) {
  return { operationId: `op-${sequence}`, sequence, recordedAt: `${day}T12:00:00.000Z`, type: 'complete',
    completionId: `completion-${sequence}`, roundId: `round-${sequence}`, localDate: day, timeZone: 'Asia/Tokyo', origin: 'personal',
    mode: 'balanced', initialDays: 14, displayedWindow: null, ...change };
}
const settings = (sequence, patch) => ({ operationId: `op-${sequence}`, sequence, type: 'settings', recordedAt: '2028-01-01T00:00:00.000Z', ...patch });
const undo = (sequence, target) => ({ operationId: `op-${sequence}`, sequence, type: 'undo', recordedAt: '2029-01-01T00:00:00.000Z',
  completionId: target.completionId, targetOperationId: target.operationId });
const replay = (events, change = {}) => replayAdaptiveHistory({ policy: baseline, events, forecasts: [], fingerprint, ...change });
const every = (gaps, change = {}) => {
  let day = '2026-01-01';
  return [complete(1, day, change), ...gaps.map((gap, i) => complete(i + 2, day = addDays(day, gap), change))];
};

function replayCadenceChange(intervals, options = {}, policy = baseline) {
  const drafts = every(intervals, { cadenceChange: 1, initialDays: policy.initialDays.balanced });
  const events = []; const forecasts = []; const states = [];
  for (const [index, draft] of drafts.entries()) {
    const previous = states.at(-1);
    const date = previous?.forecast?.dates[previous.forecast.adoptedMethod];
    const radius = previous && adaptiveWindowRadius(personalAdaptiveNextIntervalDays(previous.model, events.at(-1).localDate));
    const displayedWindow = date && radius ? { revision: `w-${index}`, from: addDays(date, -radius), through: addDays(date, radius) } : null;
    const event = { ...draft, displayedWindow, ...options[index] };
    events.push(event);
    const state = replay(events, { policy, forecasts, capture: {
      afterOperationId: event.operationId, forRoundId: `round-${index + 2}`, createdAt: event.recordedAt,
    } });
    states.push(state);
    if (state.forecast) forecasts.push(state.forecast);
  }
  return { events, forecasts, states };
}

test('personal regularity requires genuine forecasts from before the actual day', () => {
  const gaps = [3, 5, 3, 5];
  const policy = { ...baseline, initialDays: { ...baseline.initialDays, balanced: 4 } };
  const options = every(gaps).map(() => ({ regularity: 1 }));
  const fresh = replayCadenceChange(gaps, options, policy);
  assert.equal(fresh.states.at(-1).regularBaseDate, '2026-01-20');
  assert.equal(fresh.states.at(-1).forecast.regularity.radius, 0);

  const legacy = replayCadenceChange(gaps, {}, policy);
  assert.ok(legacy.states.every(state => state.regularBaseDate === undefined && state.forecast.regularity === undefined));

  const backfilled = replayCadenceChange(gaps, options.map((option, index) => ({
    ...option, recordedAt: `2026-02-01T12:0${index}:00.000Z`,
  })), policy);
  assert.ok(backfilled.states.at(-1).forecast.regularity);
  assert.equal(backfilled.states.at(-1).regularBaseDate, undefined);
});

test('personal regularity pauses a candidate after a large miss even after a series of wins', () => {
  const date = '2026-04-11';
  const proposals = { cycle: date };
  const wins = Array.from({ length: 8 }, () => ({ baseline: 2, loss: { cycle: 0 } }));
  assert.equal(selectRegularChoreMethod(proposals, wins), 'cycle');
  assert.equal(selectRegularChoreMethod(proposals, [...wins, { baseline: 0, loss: { cycle: 3 } }]), undefined);
});

test('cadence change needs three separated gaps and an independently issued win and Undo restores the preceding period', () => {
  const original = [14, 14, 14, 14, 14, 14];
  const { states, events, forecasts } = replayCadenceChange([...original, 7, 7, 7]);
  assert.equal(states.at(-3).model.method, 'median');
  const shadow = states.at(-2).forecast;
  assert.equal(states.at(-2).model.method, 'median');
  assert.equal(shadow.cadenceChangeDate, events.at(-1).localDate);
  assert.deepEqual(states.at(-1).model, { method: 'recentCadence', days: 7 });
  assert.equal(states.at(-1).forecast.adoptedMethod, 'recentCadence');
  assert.equal(states.at(-1).forecast.dates.recentCadence, addDays(events.at(-1).localDate, 7));
  assert.equal(replay([...events, undo(events.length + 1, events.at(-1))], { forecasts }).model.days, 14);

  const delay = replayCadenceChange([...original, 18, 10, 14]);
  assert.ok(delay.states.every(state => state.model.method !== 'recentCadence' && !state.forecast?.cadenceChangeDate));
  const overlap = replayCadenceChange([6, 7, 8, 8, 9, 9, 9]);
  assert.ok(overlap.states.every(state => state.model.method !== 'recentCadence'));

  const jump = [4, 4, 4, 4, 4, 4, 19, 19, 19];
  assert.notEqual(replayCadenceChange(jump).states.at(-1).model.method, 'recentCadence', 'a very large increase needs a fourth gap');
  assert.deepEqual(replayCadenceChange([...jump, 19]).states.at(-1).model, { method: 'recentCadence', days: 19 });
});

test('cadence change respects displayed windows and discards retroactive candidate wins', () => {
  const intervals = [14, 14, 14, 14, 14, 14, 7, 7, 7];
  const actual = every(intervals).at(-1).localDate;
  const alreadyInRange = replayCadenceChange(intervals, {
    9: { displayedWindow: { revision: 'observed', from: actual, through: addDays(actual, 4) } },
  });
  assert.equal(alreadyInRange.states.at(-1).model.method, 'median', 'a hit inside the published interval is not a loss');
  const deliberatelyPlaced = replayCadenceChange(intervals, { 9: { displayedWindow: null, displayedDate: actual } });
  assert.notEqual(deliberatelyPlaced.states.at(-1).model.method, 'recentCadence', 'the placed date, not the cycle anchor, is what the person saw');
  const loggedLate = replayCadenceChange(intervals, {
    8: { recordedAt: `${addDays(actual, 1)}T12:00:00.000Z` },
    9: { recordedAt: `${addDays(actual, 2)}T12:00:00.000Z` },
  });
  assert.equal(loggedLate.states.at(-2).forecast.cadenceChangeDate, actual);
  assert.notEqual(loggedLate.states.at(-1).model.method, 'recentCadence', 'the forecast was made after the actual completion');
  const manual = replayCadenceChange(intervals, { 7: { cadenceChange: false } });
  assert.equal(manual.states.at(-2).forecast.cadenceChangeDate, undefined);
  assert.notEqual(manual.states.at(-1).model.method, 'recentCadence');
});

test('legacy completion journals never issue retrospective cadence-change forecasts', () => {
  const events = every([14, 14, 14, 14, 14, 14, 7, 7, 7]);
  const forecasts = [];
  for (const event of events) {
    const first = event.sequence === 1;
    const state = replay(events.slice(0, event.sequence), { forecasts, capture: {
      afterOperationId: event.operationId, forRoundId: `round-${event.sequence + 1}`, createdAt: event.recordedAt,
    } });
    assert.ok(first || state.scores.length > 0);
    assert.ok(state.forecast && !state.forecast.cadenceChangeDate);
    assert.notEqual(state.model.method, 'recentCadence');
    forecasts.push(state.forecast);
  }
  assert.equal(replay(events, { forecasts }).scores.length, events.length - 1);
});

test('cadence change does not count in-window completions as errors or switch again after a single miss', () => {
  const policy = { ...baseline, initialDays: { ...baseline.initialDays, balanced: 7 } };
  const stable = [7, 7, 7, 7, 14, 14, 14, 14, 14];
  const { states } = replayCadenceChange([...stable, 13, 12, 12, 11], {}, policy);
  for (const state of states.slice(-5)) assert.deepEqual(state.model, { method: 'recentCadence', days: 14 });
  for (const state of states.slice(-4, -1)) assert.equal(state.scores.at(-1).errors.recentCadence, 0);
  assert.equal(states.at(-1).scores.at(-1).errors.recentCadence, 1);
  const again = replayCadenceChange([...stable, 14, 21, 21, 21], {}, policy).states;
  assert.deepEqual(again.at(-1).model, { method: 'recentCadence', days: 21 });
  assert.notEqual(again.at(-1).epoch, again.at(-2).epoch);
  const returned = replayCadenceChange([7, 7, 7, 7, 7, 7, 14, 14, 14, 7, 7, 7], {}, policy).states;
  assert.deepEqual(returned.at(-3).model, { method: 'recentCadence', days: 14 });
  assert.notEqual(returned.at(-2).model.method, 'recentCadence', 'another method proved itself twice after the temporary cadence ended');
});

test('adaptive ordered history learns after three actual intervals without manufacturing elapsed-time observations', () => {
  const events = every([60, 60, 60]);
  assert.equal(replay(events.slice(0, 3)).model.days, 14);
  const learned = replay(events); assert.equal(learned.model.days, 60); assert.equal(learned.validIntervalCount, 3);
  assert.equal(learned.lastCompletedDate, '2026-06-30');
  assert.equal(replay(every([14, 14, 180])).model.days, 14);
  assert.deepEqual(replay(events), replay(events), 'rendering or elapsed time is not an input event');
});

test('adaptive frozen displayed windows retain current parameters while inside-window observations still inform later learning', () => {
  const events = every([16, 16, 16]).map(event => ({ ...event,
    displayedWindow: { revision: `published-${event.sequence}`, from: addDays(event.localDate, -2), through: event.localDate } }));
  assert.equal(replay(events).model.days, 14);
  events.push(complete(5, addDays(events.at(-1).localDate, 60)));
  const result = replay(events); assert.equal(result.model.days, 16); assert.equal(result.validIntervalCount, 4);
  const missing = every([60, 60, 60]); missing.at(-1).displayedWindow = 'missing';
  const held = replay(missing); assert.equal(held.model.days, 14); assert.equal(held.validIntervalCount, 3);
  assert.deepEqual(held.issues, [{ operationId: 'op-4', kind: 'missingWindow' }]);
});

test('adaptive Undo removes its learning and preserves later explicit settings and independent completions', () => {
  const events = every([60, 60, 60]);
  const cancelled = replay([...events, undo(5, events[3])]);
  assert.equal(cancelled.model.days, 14); assert.equal(cancelled.validIntervalCount, 2);
  const later = complete(6, '2028-02-01');
  const result = replay([...events, settings(5, { fixedDays: 20 }), later, undo(7, events[1])]);
  assert.equal(result.model.days, 20); assert.equal(result.policy.fixedDays, 20); assert.equal(result.lastCompletedDate, later.localDate);
  assert.equal(result.validIntervalCount, 0);
  assert.equal(events.length, 4, 'raw input is immutable');
});

test('adaptive mode changes normalize each recipe basis, exclude crossing intervals and preserve exact round trips', () => {
  const policy = { ...baseline, initialDays: { frequent: 3, balanced: 7, relaxed: 14 } };
  const events = every([10, 10, 10], { initialDays: 7 });
  assert.equal(replay(events, { policy }).model.days, 10);
  assert.equal(replay([...events, settings(5, { mode: 'frequent' })], { policy }).model.days, 30 / 7);
  const trip = [...events, settings(5, { mode: 'frequent' }), settings(6, { mode: 'relaxed' }), settings(7, { mode: 'balanced' })];
  assert.equal(replay(trip, { policy }).model.days, 10);
  const changed = [...events, settings(5, { mode: 'relaxed' }), complete(6, '2028-02-01', { mode: 'relaxed', initialDays: 14 })];
  const result = replay(changed, { policy }); assert.equal(result.validIntervalCount, 3); assert.equal(result.model.days, 20);
});

test('adaptive fixed release starts a fresh generation and necessary-only modes never acquire a one-day surrogate', () => {
  const events = every([60, 60, 60]);
  const fixed = [...events, settings(5, { fixedDays: 20 }), settings(6, { mode: 'relaxed' })];
  assert.equal(replay(fixed).model.days, 20);
  const released = [...fixed, settings(7, { fixedDays: null })];
  assert.equal(replay(released).model.days, 28); assert.equal(replay(released).validIntervalCount, 0);
  const dates = ['2028-01-01', '2028-01-11', '2028-01-21', '2028-01-31'];
  const newer = dates.map((day, i) => complete(8 + i, day, { mode: 'relaxed', initialDays: 28 }));
  assert.equal(replay([...released, ...newer.slice(0, 3)]).model.days, 28);
  assert.equal(replay([...released, ...newer]).model.days, 10);
  const policy = { ...baseline, initialDays: { frequent: 90, balanced: 180, relaxed: null } };
  const prior = every([180, 180, 180], { initialDays: 180 });
  assert.equal(replay([...prior, settings(5, { mode: 'relaxed' })], { policy }).model, null);
  const resumed = [...prior, settings(5, { mode: 'relaxed' }), complete(6, '2028-02-01', { mode: 'relaxed', initialDays: null }),
    settings(7, { mode: 'balanced' }), complete(8, '2028-03-01', { initialDays: 180 })];
  const result = replay(resumed, { policy }); assert.equal(result.model.days, 180); assert.equal(result.validIntervalCount, 3);
});

test('adaptive same-day units use the earliest active original and never advance twice for duplicate operations or rounds', () => {
  const events = every([60, 60, 60]); events.at(-1).displayedWindow = { revision: 'frozen', from: '2026-06-29', through: '2026-07-01' };
  const other = complete(5, events.at(-1).localDate); const result = replay([...events, other, { ...other }]);
  assert.equal(result.validUnitCount, 4); assert.equal(result.validIntervalCount, 3); assert.equal(result.model.days, 14);
  assert.equal(replay([...events, other, undo(6, events.at(-1))]).model.days, 60);
  const duplicateRound = complete(2, '2026-01-02', { roundId: events[0].roundId });
  const duplicate = replay([events[0], duplicateRound, undo(3, events[0])]);
  assert.equal(duplicate.validUnitCount, 0);
  assert.throws(() => replay([events[0], { ...events[0], localDate: '2026-01-02' }]), /同じ操作/);
  assert.deepEqual(replay(events), replay([...events].reverse()));
});

test('adaptive chronology uses saved civil days across travel and DST without rewriting UTC timestamps', () => {
  const events = ['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22'].map((day, i) => complete(i + 1, day,
    { timeZone: 'America/New_York', recordedAt: `${day}T14:00:00.000Z` }));
  assert.equal(replay(events).model.days, 7);
  const travel = [complete(1, '2026-01-10'), complete(2, '2026-01-09'), complete(3, '2026-01-12'), complete(4, '2026-01-13')];
  assert.equal(replay(travel).validIntervalCount, 3); assert.equal(replay(travel).model.days, 1);
  assert.equal(replay(travel).lastCompletedDate, '2026-01-13');
});

test('shared, seasonal, display and shared-origin records never train an individual model', () => {
  const events = every([60, 60, 60]);
  for (const kind of ['shared', 'seasonal', 'display']) {
    const result = replay(events, { policy: { ...baseline, kind } }); assert.equal(result.model, null); assert.equal(result.validIntervalCount, 0);
  }
  const result = replay(events.map(event => ({ ...event, origin: 'shared' })));
  assert.equal(result.model.days, 14); assert.equal(result.lastCompletedDate, null); assert.equal(result.validUnitCount, 0);
});

test('only saved causal prior forecasts count and Undo never backfills retrospective prediction wins', () => {
  const events = []; const forecasts = []; const originals = every([60, 60, 60, 60]);
  for (const event of originals) {
    events.push(event); const result = replay(events, { forecasts, capture: { afterOperationId: event.operationId,
      forRoundId: `round-${event.sequence + 1}`, createdAt: event.recordedAt } });
    if (result.forecast) forecasts.push(result.forecast);
  }
  const before = replay(events, { forecasts }); assert.equal(before.scores.length, 4);
  const after = replay([...events, undo(6, originals[1])], { forecasts });
  assert.equal(after.scores.length, 0); assert.equal(after.lastCompletedDate, originals.at(-1).localDate);
  assert.equal(forecasts.length, 5); assert.equal(after.forecast, null);
  assert.throws(() => replay(events, { capture: { afterOperationId: 'op-2', forRoundId: 'future', createdAt: events.at(-1).recordedAt } }), /過去/);
});

test('genuine month-end forecasts can earn adoption and early or late completion retains the scheduled calendar phase', () => {
  const policy = { ...baseline, initialDays: { frequent: 20, balanced: 30, relaxed: 45 } };
  const dates = ['2025-01-31', '2025-02-28', '2025-03-31', '2025-04-30', '2025-05-31', '2025-06-30', '2025-07-31', '2025-08-30', '2025-10-01'];
  const events = []; const forecasts = []; let result;
  for (const [i, day] of dates.entries()) {
    const event = complete(i + 1, day, { initialDays: 30, ruleDate: i === 7 ? '2025-08-31' : i === 8 ? '2025-09-30' : day,
      ...(i >= 7 ? { displayedWindow: { revision: `window-${i}`, from: addDays(day, -2), through: addDays(day, 2) } } : {}) });
    events.push(event); result = replay(events, { policy, forecasts, capture: { afterOperationId: event.operationId,
      forRoundId: `round-${event.sequence + 1}`, createdAt: event.recordedAt } });
    if (result.forecast) forecasts.push(result.forecast);
    if (i === 6) assert.equal(result.model.method, 'monthEnd');
    if (i === 7) assert.equal(result.forecast.dates.monthEnd, '2025-09-30');
  }
  assert.equal(result.forecast.dates.monthEnd, '2025-10-31');
  const roundTrip = replay([...events, settings(10, { mode: 'relaxed' }), settings(11, { mode: 'balanced' })], { policy, forecasts });
  assert.deepEqual(roundTrip.model, result.model);
  const month = { method: 'monthEnd', months: 1, anchor: '2026-01-31' };
  assert.equal(adaptiveModeConversionDays(month, '2026-02-01'), 28);
  assert.equal(adaptiveModeConversionDays(month, '2024-02-01'), 29);
  assert.equal(adaptiveModeConversionDays(month, '2026-01-31'), 28);
});

test('same-day originals carry their first genuine prediction to the next effective unit only while the actual round lineage survives', () => {
  const first = complete(1, '2026-01-01');
  const forecast = replay([first], { capture: { afterOperationId: first.operationId, forRoundId: 'round-2', createdAt: first.recordedAt } }).forecast;
  const second = complete(2, '2026-01-01', { recordedAt: '2026-01-01T13:00:00Z' });
  const third = complete(3, '2026-01-15');
  const result = replay([first, second, third], { forecasts: [forecast] });
  assert.equal(result.validUnitCount, 2); assert.equal(result.scores.length, 1); assert.equal(result.scores[0].completionId, third.completionId);
  assert.equal(replay([first, second, third, undo(4, second)], { forecasts: [forecast] }).scores.length, 0);
});

test('an inferred routine retains its recovery date when a late receipt closes the original window', () => {
  const dates = ['2023-09-07', '2023-09-10', '2023-09-13', '2023-09-17',
    '2023-09-20', '2023-09-27', '2023-10-01', '2023-10-11'];
  const events = dates.map((date, index) => complete(index + 1, date, {
    initialDays: null, regularity: 1, completedAt: `${date}T09:00:00Z`,
    ...(index === dates.length - 1 ? { recordedAt: '2023-10-14T10:00:00Z' } : {}),
  }));
  const last = events.at(-1);
  const state = replay(events, {
    policy: { ...baseline, initialDays: { frequent: null, balanced: null, relaxed: null }, learnFromHistory: true },
    capture: { afterOperationId: last.operationId, forRoundId: 'next', createdAt: last.recordedAt },
    learnCadence: () => ({ periodDays: 4, nextDate: '2023-10-12', selectDate: () => undefined }),
    recoverExpiredCadence: ({ window, recordedOn }) => {
      assert.deepEqual(window, { date: '2023-10-12', radius: 0 });
      assert.equal(recordedOn, '2023-10-14');
      return '2023-10-18';
    },
  });
  assert.equal(state.learnedBaseDate, '2023-10-18');
});

test('Undo reuses the pre-completion forecast for its restored revision, including journals with an older duplicate', () => {
  const first = complete(1, '2026-01-01');
  const actual = complete(2, '2026-01-15', { recordedAt: '2026-01-18T09:00:00Z', completedAt: '2026-01-15T00:00:00Z',
    cadenceChange: 1, regularity: 1, planRevision: 'frozen-plan', displayedDate: '2026-01-15' });
  const cancel = { ...undo(3, actual), recordedAt: '2026-01-18T10:00:00Z' };
  const again = { ...actual, sequence: 4, operationId: 'repeat', completionId: 'repeated-completion', recordedAt: '2026-01-18T11:00:00Z' };
  const capture = event => ({ afterOperationId: event.operationId, forRoundId: actual.roundId, createdAt: event.recordedAt });
  const original = replay([first], { capture: capture(first) }).forecast;
  const closed = replay([first, actual], { forecasts: [original] });
  assert.equal(closed.scores.length, 1);
  const reopened = replay([first, actual, cancel], { forecasts: [original], capture: capture(cancel) });
  assert.equal(reopened.forecast, null);
  const oldDuplicate = { ...original, id: 'legacy-undo-forecast', sourceOperationId: cancel.operationId,
    sourceSequence: cancel.sequence, sourceRevision: reopened.revision, createdAt: cancel.recordedAt };
  for (const forecasts of [[original], [original, oldDuplicate]]) {
    const redone = replay([first, actual, cancel, again], { forecasts });
    assert.deepEqual(redone.model, closed.model);
    assert.deepEqual(redone.scores.map(x => x.errors), closed.scores.map(x => x.errors));
  }
  // A restore without a trustworthy original can still issue a prospective forecast.
  assert.ok(replay([first, actual, cancel], { capture: capture(cancel) }).forecast);
  for (const changed of [
    { ...actual, displayedWindow: 'missing' },
    { ...actual, planRevision: undefined },
    { ...actual, origin: 'shared', cadenceChange: undefined, regularity: undefined },
    { ...actual, cadenceChange: false, regularity: undefined },
  ]) assert.ok(replay([first, changed, cancel], { forecasts: [original], capture: capture(cancel) }).forecast);
  const oldWindow = { ...actual, planRevision: undefined, displayedWindow: {
    from: '2026-01-13', through: '2026-01-17', revision: 'legacy-window-revision' } };
  assert.equal(replay([first, oldWindow, cancel], { forecasts: [original], capture: capture(cancel) }).forecast, null);
  const changedSettings = { ...settings(3, { mode: 'relaxed' }), recordedAt: '2026-01-18T10:00:00Z' };
  const laterUndo = { ...cancel, sequence: 4, operationId: 'later-undo', recordedAt: '2026-01-18T11:00:00Z' };
  assert.ok(replay([first, actual, changedSettings, laterUndo], { forecasts: [original], capture: capture(laterUndo) }).forecast);
});
