import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
const { adaptiveReferenceLimit, roundedAdaptiveDays, weightedIntervalMedian, finiteExponentialMean, fitAdaptiveModels,
  nearestMonthEnd, predictAdaptiveDate, adaptiveRepresentativeDays, chooseAdaptiveMethod } = await import('../src/domain/scheduling/adaptive/models.ts');
const { regularChoreCandidates } = await import('../src/domain/scheduling/adaptive/regular-models.ts');
const { addDays } = await import('../src/domain/scheduling/local-date.ts');
const { shorterCadenceBeforeDistantMonthEnd } = await import('../src/domain/scheduling/adaptive/personal-models.ts');
const { recommendPersonalCadence } = await import('../src/domain/scheduling/adaptive/recommendation.ts');
const { predictChoreDate } = await import('../src/domain/scheduling/adaptive/recommendation/predict.mjs');
const { selectCalibratedWindow } = await import('../src/domain/scheduling/adaptive/recommendation/calibrated-window.mjs');
const intervals = values => values.map((days, ordinal) => ({ days, ordinal }));
function fit(values, change = {}) {
  return fitAdaptiveModels({ intervals: intervals(values), currentEpochIntervals: intervals(values), currentEpochDates: [], previousRepresentativeDays: 14, ...change });
}

test('adaptive learning chooses its bounded reference count once from the previous rounded representative and does not clip long intervals to initial cadence', () => {
  assert.deepEqual([30, 30.99, 31, 90, 90.99, 91].map(adaptiveReferenceLimit), [8, 8, 6, 6, 6, 4]);
  for (const [previousRepresentativeDays, limit] of [[30, 8], [90, 6], [91, 4]]) {
    const recent = Array.from({ length: limit }, (_, i) => 91 + i);
    const numeric = values => fit(values, { previousRepresentativeDays }).filter(model => model.method === 'median' || model.method === 'exponential');
    assert.deepEqual(numeric([1000, 1000, ...recent]), numeric(recent), 'only the selected recent intervals contribute, using the previous representative');
  }
  assert.equal(roundedAdaptiveDays(0.99), 1); assert.equal(roundedAdaptiveDays(8.99), 8);
  assert.equal(fit([60, 60, 60])[0].days, 60); assert.equal(fit([14, 14, 180])[0].days, 14);
  assert.deepEqual(fit([60, 60]), []);
  assert.equal(fit([...Array(10).fill(7), ...Array(5).fill(180)], { previousRepresentativeDays: 91 })[0].days, 180);
  for (const value of [0, -1, NaN, Infinity]) assert.throws(() => adaptiveReferenceLimit(value));
});
test('adaptive weighted median handles exact half ties and finite exponential mean keeps the oldest and newest weights within 1 to 1.5', () => {
  assert.equal(weightedIntervalMedian([1, 9, 10, 2]), 5.5);
  const expected = (151 + Math.sqrt(1.5)) / (2.5 + Math.sqrt(1.5));
  assert.ok(Math.abs(finiteExponentialMean([1, 1, 100]) - expected) < 1e-12);
  assert.equal(finiteExponentialMean([60, 60, 60]), 60);
  assert.throws(() => weightedIntervalMedian([1, 0, 2]));
});
test('adaptive alternating models retain global interval parity through a moving reference window and do not create indistinguishable rounded phases', () => {
  const result = fit([7, 21, 7, 21, 7, 21, 7, 21], { previousRepresentativeDays: 91 });
  const model = result.find(value => value.method === 'alternating');
  assert.deepEqual(model, { method: 'alternating', even: 7, odd: 21, nextOrdinal: 8 });
  assert.equal(predictAdaptiveDate(model, '2026-11-01'), '2026-11-08'); assert.equal(adaptiveRepresentativeDays(model), 14);
  assert.equal(fit([7.1, 7.9, 7.1, 7.9]).some(value => value.method === 'alternating'), false);
  assert.equal(fit([7.1, 7.9, 7.1, 7.9], { retainingAlternating: true }).some(value => value.method === 'alternating'), true);
  assert.equal(fit([7, 21, 7]).some(value => value.method === 'alternating'), false);
});
test('a repeated sequence of five intervals remains eligible even when its intervals cluster around two weeks', () => {
  const dates = ['2024-01-01'];
  const gaps = [16, 16, 13, 13, 12];
  for (let index = 0; index < 14; index++) dates.push(addDays(dates.at(-1), gaps[index % gaps.length]));
  const baseline = addDays(dates.at(-1), 14);
  assert.equal(regularChoreCandidates(dates, baseline, 2).cycle, '2024-07-29');
});
test('the recommendation filter can reuse completed dates and starts over after an Undo or another chore', () => {
  const observed = ['2026-01-01', '2026-01-04', '2026-01-09', '2026-01-12', '2026-01-17', '2026-01-20'];
  for (const dates of [observed.slice(0, 4), observed, observed.slice(0, 5),
    [...observed.slice(0, 5), '2026-01-21'], ['2026-01-01', '2026-01-05', '2026-01-09']]) {
    const input = { dates, baseline: addDays(dates.at(-1), 4), radius: 0, initialDays: 4, scores: [] };
    const fresh = predictChoreDate(input);
    assert.deepEqual(recommendPersonalCadence(input), { date: fresh.date, alternatives: fresh.shadow });
  }
});
test('adaptive weekly candidates use only current-mode dates and choose the latest completed weekday on a weighted tie', () => {
  const model = fit([8, 7, 6], { currentEpochDates: ['2026-10-03', '2026-10-11', '2026-10-18', '2026-10-24'] }).find(value => value.method === 'weekly');
  assert.deepEqual(model, { method: 'weekly', weeks: 1, weekday: 6, anchor: '2026-10-24' });
  assert.equal(predictAdaptiveDate(model, '2026-11-11', '2026-10-24'), '2026-11-14');
  assert.equal(fit([14, 14, 14], { currentEpochDates: ['2026-10-01', '2026-10-15'] }).some(value => value.method === 'weekly'), false);
});
test('adaptive month-end candidates require three positive month gaps and retain the scheduled phase after early late and several-month-late completions', () => {
  assert.equal(nearestMonthEnd('2026-02-14'), '2026-01-31');
  assert.equal(nearestMonthEnd('2024-02-15'), '2024-02-29');
  const fitted = fit([29, 30, 31], { currentEpochDates: ['2026-01-31', '2026-03-01', '2026-03-31', '2026-05-01'] }).find(value => value.method === 'monthEnd');
  assert.deepEqual(fitted, { method: 'monthEnd', months: 1, anchor: '2026-04-30' });
  const model = { method: 'monthEnd', months: 1, anchor: '2026-11-30' };
  assert.equal(predictAdaptiveDate(model, '2026-11-29'), '2026-12-31');
  assert.equal(predictAdaptiveDate(model, '2026-12-01'), '2026-12-31');
  assert.equal(predictAdaptiveDate(model, '2027-03-06'), '2027-03-31');
  assert.equal(fit([1, 28, 1], { currentEpochDates: ['2026-01-30', '2026-01-31', '2026-02-28', '2026-03-01'] }).some(value => value.method === 'monthEnd'), false);
});
test('adaptive method comparisons use pairwise prior forecasts in the same epoch and require two wins and both exact improvement thresholds', () => {
  const scores = (current, candidate, epoch = 'epoch-a') => current.map((error, i) => ({ epoch, completionId: `c${i}`, errors: { median: error, exponential: candidate[i], weekly: candidate[i] } }));
  assert.equal(chooseAdaptiveMethod('median', scores([2.5, 2.5, 2.5], [2, 2, 2]), 'epoch-a', ['exponential', 'weekly']), 'exponential');
  assert.equal(chooseAdaptiveMethod('median', scores([0, 0, 0], [0, 0, 0]), 'epoch-a', ['exponential']), 'median');
  assert.equal(chooseAdaptiveMethod('median', scores([20, 1, 1], [1, 1, 1]), 'epoch-a', ['exponential']), 'median');
  assert.equal(chooseAdaptiveMethod('median', scores([2.5, 2.5, 2.5], [2, 2, 2]), 'different-epoch', ['exponential']), 'median');
  const common = scores([10, 10, 10], [1, 1, 1]);
  common.splice(1, 0, { epoch: 'epoch-a', completionId: 'no-exponential', errors: { median: 0, monthEnd: 0 } });
  assert.equal(chooseAdaptiveMethod('median', common, 'epoch-a', ['exponential', 'monthEnd']), 'exponential');
});


test('a fortnightly correction leaves a real month-end routine and already reached dates alone', () => {
  const fortnightly = Array.from({ length: 13 }, (_, index) => addDays('2025-02-02', index * 14));
  const distant = '2025-08-31';
  assert.equal(fortnightly.at(-1), '2025-07-20');
  assert.equal(shorterCadenceBeforeDistantMonthEnd(fortnightly, distant, distant, '2025-07-20'), '2025-08-03');
  assert.equal(shorterCadenceBeforeDistantMonthEnd(fortnightly, distant, distant, '2025-08-03'), undefined);
  assert.equal(shorterCadenceBeforeDistantMonthEnd(fortnightly, distant, distant, '2025-08-08'), undefined);
  const monthEnds = Array.from({ length: 14 }, (_, index) =>
    new Date(Date.UTC(2024, index + 2, 0)).toISOString().slice(0, 10));
  assert.equal(shorterCadenceBeforeDistantMonthEnd(monthEnds, '2025-05-31', '2025-05-31', monthEnds.at(-1)), undefined);
});

test('a newly recovered period keeps its date when the model only scored days already passed', () => {
  const dates = ['2026-01-01', '2026-01-04', '2026-01-07'];
  const window = { dates, date: '2026-01-15', recordedOn: '2026-01-12', radius: 0 };
  const day = value => Date.parse(value) / 86_400_000;
  const evidence = { last: day(dates.at(-1)), exact: [[day('2026-01-10'), .9], [day('2026-01-12'), .1]] };
  assert.equal(selectCalibratedWindow(window, evidence), undefined);
});
