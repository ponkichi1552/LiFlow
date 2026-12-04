import './helpers/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { homeUpcomingTasks } from '../src/features/planner/home-presentation.ts';
import { completionHistoryDay } from '../src/features/planner/history-selection.ts';
import { createDateTaskSelector, selectDateTasks } from '../src/domain/scheduling/date-tasks.ts';
const chore = { id: 'chore', householdId: 'home', enabled: true };
const homeDay = (entries, completions, chores, day, zone = 'UTC') =>
  createDateTaskSelector(entries, completions, chores, completion => completionHistoryDay(completion, zone))(day, 3, true);

test('completion-only calendar and Home day cards retain their frozen recording day after region changes', () => {
  const completed = { id: 'done', choreId: chore.id, householdId: chore.householdId, outcome: 'completed',
    completedAt: '2026-11-07T03:30:00Z', completedLocalDate: '2026-11-06' };
  for (const zone of ['America/Los_Angeles', 'Asia/Tokyo']) {
    assert.equal(homeDay([], [completed], [chore], '2026-11-06', zone)[0]?.suggestedDate, '2026-11-06');
    assert.deepEqual(homeDay([], [completed], [chore], '2026-11-07', zone), []);
  }
  assert.equal(selectDateTasks([], [completed], '2026-11-06', 0, [chore])[0]?.suggestedDate, '2026-11-06');
});

test('Home upcoming excludes completed rounds in linear time and Home day preserves legacy precedence', () => {
  let reads = 0;
  const chores = Array.from({ length: 800 }, (_, n) => ({ ...chore, id: `chore-${n}` }));
  const entries = chores.map((row, n) => ({ id: `entry-${n}`, householdId: 'home', choreId: row.id,
    suggestedDate: '2026-11-08', windowStart: '2026-11-08', windowEnd: '2026-11-08' }));
  const completions = entries.map((entry, n) => ({ id: `done-${n}`, householdId: 'home', choreId: entry.choreId, scheduleEntryId: entry.id,
    completedAt: '2026-11-08T09:00:00Z', get outcome() { reads++; return 'completed'; } }));
  assert.deepEqual(homeUpcomingTasks(entries, completions, '2026-11-08', '2026-11-08', chores), []);
  const result = homeDay(entries, completions, chores, '2026-11-08');
  assert.equal(result.length, 800);
  assert.ok(result.every((row, n) => row.completion.id === `done-${n}`));
  assert.ok(reads < 5000, `completion reads: ${reads}`);
  const legacy = { id: 'legacy', householdId: 'home', choreId: entries[0].choreId, outcome: 'completed',
    completedAt: '2026-11-08T08:00:00Z', completedLocalDate: '2026-11-08' };
  const later = { ...completions[0], completedLocalDate: '2026-11-09' };
  assert.equal(homeDay(entries.slice(0, 1), [legacy, later], chores, '2026-11-08')[0].completion.id, 'legacy');
  assert.deepEqual(homeUpcomingTasks(entries.slice(0, 1), [legacy], '2026-11-08', '2026-11-08', chores), []);
});

test('Home day keeps orphan completions while upcoming excludes records on their frozen dates', () => {
  const day = '2026-11-22';
  const orphanChore = { ...chore, id: 'orphan' };
  const entry = { id: 'planned', choreId: chore.id, householdId: 'home', suggestedDate: '2026-11-24',
    windowStart: day, windowEnd: '2026-11-24' };
  const records = [entry, { ...entry, id: 'retired-entry', choreId: orphanChore.id }].map(row => ({
    id: `record-${row.id}`, scheduleEntryId: row.id, choreId: row.choreId, householdId: row.householdId,
    outcome: 'completed', scheduledDate: day, completedLocalDate: day, completedAt: '2026-11-21T12:00:00Z',
  }));
  const chores = [chore, orphanChore];
  assert.deepEqual(homeUpcomingTasks([entry], records, day, entry.suggestedDate, chores), []);
  assert.deepEqual(homeDay([entry], records, chores, entry.suggestedDate), []);
  const result = homeDay([entry], records, chores, day);
  assert.deepEqual(result.map(row => [row.suggestedDate, row.entry?.id, row.completion.id]),
    [[entry.suggestedDate, entry.id, records[0].id], [day, undefined, records[1].id]]);
});
