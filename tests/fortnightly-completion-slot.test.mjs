import assert from 'node:assert/strict';
import test from 'node:test';
import { selectFortnightlySlot } from '../src/domain/scheduling/adaptive/recommendation/fortnightly-slot.mjs';

const dates = ['2026-01-01', '2026-01-15', '2026-01-29', '2026-02-12', '2026-02-26', '2026-03-05'];
const current = { dates, date: '2026-03-19', radius: 2, recordedOn: '2026-03-05', initialDays: 14 };

test('an additional record in the intervening week agrees with the next fortnightly and weekly slots', () => {
  assert.equal(selectFortnightlySlot(current), '2026-03-14');
  assert.equal(selectFortnightlySlot({ ...current, recordedOn: '2026-03-11' }), '2026-03-14');
  assert.equal(selectFortnightlySlot({ ...current, radius: 0 }), '2026-03-12');
});

test('the expected midpoint has to be a future, unambiguous and previously unsupported recommendation', () => {
  for (const input of [
    { initialDays: null }, { initialDays: 7 }, { dates: dates.slice(1) },
    { date: '2026-03-12' }, { recordedOn: '2026-03-12' }, { radius: 4 },
    { dates: [...dates.slice(0, -1), '2026-03-12'], recordedOn: '2026-03-12' },
    { dates: [...dates.slice(0, -1), '2026-03-06'], recordedOn: '2026-03-06', radius: 0 },
    { dates: ['2026-01-02','2026-01-18','2026-02-07','2026-02-11','2026-02-25','2026-03-05'] },
  ]) assert.equal(selectFortnightlySlot({ ...current, ...input }), undefined);
});
