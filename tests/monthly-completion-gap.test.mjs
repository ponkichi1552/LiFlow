import assert from 'node:assert/strict';
import test from 'node:test';
import { retainMonthlyPattern } from '../src/domain/scheduling/adaptive/recommendation/retain-monthly-pattern.mjs';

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
