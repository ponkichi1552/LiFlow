import assert from 'node:assert/strict';
import test from 'node:test';
import { coverMonthEnd, retainMonthlyPattern } from '../src/domain/scheduling/adaptive/recommendation/retain-monthly-pattern.mjs';

const example = {
  dates: [
    '2023-02-05', '2023-03-05', '2023-04-02', '2023-05-07', '2023-06-04', '2023-07-02',
    '2023-08-05', '2023-09-03', '2023-11-05', '2023-12-03', '2024-01-08', '2024-02-04',
  ],
  date: '2024-03-11', recordedOn: '2024-02-04', initialDays: 30, radius: 3,
};

test('a missing month does not erase an established monthly weekday', () => {
  assert.equal(retainMonthlyPattern(example), '2024-03-06');
  assert.equal(retainMonthlyPattern({ ...example, date: '2024-03-06' }), undefined);
  assert.equal(retainMonthlyPattern({ ...example, initialDays: null }), undefined);
  assert.equal(retainMonthlyPattern({ ...example, recordedOn: '2024-03-08' }), undefined);
});

test('the previous monthly weekday does not override a new weekday after a missed month', () => {
  const dates = [
    '2023-01-01', '2023-02-05', '2023-03-05', '2023-04-02', '2023-05-07', '2023-06-04',
    '2023-07-02', '2023-08-06', '2023-10-02', '2023-11-06', '2023-12-04',
  ];
  assert.equal(retainMonthlyPattern({
    dates, date: '2024-01-01', recordedOn: '2023-12-04', initialDays: 30, radius: 2,
  }), undefined);
});

test('a monthly gap does not move a recommendation into another month', () => {
  const dates = [
    '2025-01-31', '2025-02-28', '2025-03-31', '2025-04-30', '2025-05-31',
    '2025-07-31', '2025-08-31',
  ];
  assert.equal(retainMonthlyPattern({
    dates, date: '2025-10-01', recordedOn: '2025-08-31', initialDays: 30, radius: 0,
  }), undefined);
});

const input = {
  dates: ['2023-09-29', '2023-10-31', '2023-11-30', '2023-12-29', '2024-01-31',
    '2024-02-29', '2024-03-29', '2024-04-30', '2024-05-31', '2024-06-28', '2024-07-31', '2024-08-29'],
  ordinary: '2024-10-01', issuedOn: '2024-08-29', initialDays: 30, radius: 3, alternatives: [['2024-09-30']],
};

test('keeps the last weekday and the observed preceding workday within the same width', () => {
  assert.equal(coverMonthEnd(input), '2024-09-30');
  assert.equal(coverMonthEnd({ ...input, issuedOn: '2024-09-27' }), undefined);
  assert.equal(coverMonthEnd({ ...input, alternatives: [] }), undefined);
  assert.equal(coverMonthEnd({ ...input, ordinary: '2024-09-30' }), undefined);
});

test('missing months and different day patterns keep the current prediction', () => {
  assert.equal(coverMonthEnd({ ...input, dates: input.dates.filter(date => date !== '2024-05-31') }), undefined);
  assert.equal(coverMonthEnd({ ...input, dates: [...input.dates.slice(0, -1), '2024-08-24'] }), undefined);
  assert.equal(coverMonthEnd({ ...input, radius: 0 }), undefined);
});

test('a regular elapsed interval moved forward over a weekend retains its current prediction', () => {
  const dates = ['2020-06-30', '2020-07-30', '2020-08-31', '2020-09-30', '2020-10-30',
    '2020-11-30', '2020-12-30', '2021-01-29'];
  const request = { dates, ordinary: '2021-03-01', issuedOn: '2021-01-29', initialDays: 30 };
  assert.equal(coverMonthEnd({ ...request, radius: 2, alternatives: [['2021-02-27']] }), undefined);
  assert.equal(coverMonthEnd({ ...request, radius: 3, alternatives: [['2021-02-28']] }), undefined);
});
