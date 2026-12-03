import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays } from '../src/domain/scheduling/local-date.ts';
import { createDateTaskSelector } from '../src/domain/scheduling/date-tasks.ts';
import { dateTaskRevision } from '../src/domain/scheduling/date-task-reference.ts';
import { completionHistoryDay } from '../src/features/planner/history-selection.ts';
import { projectV2PrivateTasks, privateOverlayCalendarRows } from '../src/features/sharing/v2-ui/private-overlay.ts';

const today = '2026-12-04';
const householdId = 'local-household';
const owner = 'test-owner';
const zone = 'Asia/Tokyo';

function fixture(seed) {
  let state = seed;
  const integer = n => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state * n / 2 ** 32);
  };
  const chores = Array.from({ length: 6 }, (_, i) => ({ id: 'chore-' + i, householdId, name: '家事' + i,
    load: ['light', 'normal', 'heavy'][integer(3)], enabled: i !== 4, archived: i === 5,
    frequencyDaysByMode: { balanced: 7 } }));
  const scheduleEntries = Array.from({ length: integer(15) }, (_, i) => {
    const suggestedDate = addDays(today, integer(15) - 7), chore = chores[integer(chores.length - 1)];
    return { id: 'round-' + i, choreId: chore.id, householdId, cycleBaseDate: suggestedDate, suggestedDate,
      windowStart: addDays(suggestedDate, -integer(3)), windowEnd: addDays(suggestedDate, integer(3)), status: 'scheduled' };
  });
  const completions = Array.from({ length: integer(15) }, (_, i) => {
    const existing = scheduleEntries[integer(scheduleEntries.length || 1)];
    const suggestedDate = existing?.suggestedDate ?? addDays(today, integer(15) - 7);
    const date = addDays(suggestedDate, integer(5) - 2);
    return { id: 'done-' + i, choreId: existing?.choreId ?? chores[integer(chores.length)].id,
      householdId, outcome: integer(4) ? 'completed' : 'incomplete', completedAt: date + 'T18:30:00Z',
      completedLocalDate: integer(2) ? date : undefined, scheduledDate: suggestedDate,
      scheduledWindowStart: existing?.windowStart, scheduledWindowEnd: existing?.windowEnd,
      scheduleEntryId: integer(2) ? existing?.id : undefined };
  });
  return { household: { id: householdId }, settings: { setupCompleted: true, frequencyMode: 'balanced' },
    chores, scheduleEntries, completions };
}

function check(snapshot) {
  const range = { from: addDays(today, -4), through: addDays(today, 4) };
  const view = projectV2PrivateTasks({ snapshot, today, timeZone: zone, ownerUserId: owner }, owner, range);
  const active = snapshot.chores.filter(chore => chore.enabled && !chore.archived);
  const windowView = createDateTaskSelector(snapshot.scheduleEntries, snapshot.completions, active);
  const ownerDay = row => completionHistoryDay(row, zone);
  const historyView = createDateTaskSelector(snapshot.scheduleEntries, snapshot.completions, active, ownerDay);
  const revisions = tasks => tasks.map(dateTaskRevision).sort();
  const actualRevisions = rows => rows.map(row => row.revision).sort();
  assert.deepEqual(actualRevisions(view.home), revisions(historyView(today, 3, true)));
  for (let date = range.from; date <= range.through; date = addDays(date, 1)) {
    const grace = date === today ? 3 : 0;
    const tasks = windowView(date, grace, grace > 0);
    assert.deepEqual(actualRevisions(view.byDate.get(date) ?? []), revisions(tasks), 'window ' + date);
    assert.equal(view.counts.get(date) ?? 0, tasks.filter(task => !task.completed).length, 'count ' + date);
    const visible = historyView(date, grace, grace > 0)
      .filter(task => (task.completed ? ownerDay(task.completion) : task.suggestedDate) === date);
    assert.deepEqual(actualRevisions(privateOverlayCalendarRows(view, date)), revisions(visible), 'actual ' + date);
  }
}

test('private Home and Calendar agree with direct day selectors for generated histories and sparse windows', () => {
  for (let seed = 0x1f24; seed < 0x1f24 + 96; seed++) {
    let input = fixture(seed);
    try { check(input); } catch {
      // Minimize retained records while preserving the failure. The seed reproduces the complete input.
      for (const key of ['scheduleEntries', 'completions', 'chores']) {
        for (let i = input[key].length - 1; i >= 0; i--) {
          const candidate = { ...input, [key]: input[key].filter((_, j) => j !== i) };
          try { check(candidate); } catch { input = candidate; }
        }
      }
      try { check(input); } catch (error) {
        assert.fail('seed ' + seed + ', reduced fixture ' + JSON.stringify(input) + '\n' + error.message);
      }
    }
  }
});
