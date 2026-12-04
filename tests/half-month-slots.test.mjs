import assert from 'node:assert/strict';
import test from 'node:test';
import { selectHalfMonthSlot } from '../src/domain/scheduling/adaptive/recommendation/half-month-slots.mjs';

function recordedSlots(first, second, missing = () => false) {
  return Array.from({ length: 6 }, (_, index) => {
    const month = 7 + index;
    return [first(month), second(month)].filter((_, slot) => !missing(index, slot));
  }).flat();
}

const date = (month, day) => new Date(Date.UTC(2024, month, day)).toISOString().slice(0, 10);
const monthEnd = month => date(month + 1, 0);
const options = dates => ({ dates, initialDays: 15, radius: 2, recordedOn: dates.at(-1), date: '2025-03-31' });

test('a distant date can move to either missing slot independently of the order of prior records', () => {
  const missingEarly = (index, slot) => index === 4 && slot === 0;
  const dates = recordedSlots(month => date(month, 16), monthEnd, missingEarly);
  assert.equal(selectHalfMonthSlot(options(dates)), '2025-02-16');
  const midMonth = recordedSlots(month => date(month, 5), month => date(month, 19), missingEarly);
  assert.equal(selectHalfMonthSlot(options(midMonth)), '2025-02-05');
});

test('the original date is retained when two calendar interpretations exceed the current width', () => {
  const dates = recordedSlots(month => date(month + 1, -16), monthEnd);
  assert.equal(selectHalfMonthSlot({ ...options(dates), radius: 1 }), undefined);
  assert.equal(selectHalfMonthSlot(options(dates)), '2025-02-13');
});

test('several late-month-only records do not restore an obsolete early-month slot', () => {
  const dates = recordedSlots(month => date(month, 16), monthEnd, (index, slot) => index >= 4 && slot === 0);
  assert.equal(selectHalfMonthSlot(options(dates)), undefined);
});
