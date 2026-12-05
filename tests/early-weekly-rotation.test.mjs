import './helpers/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from './helpers/sqlite.mjs';
const repository = await import('../src/platform/storage/repository.ts');
const { readAdaptivePersonalInside } = await import('../src/platform/storage/adaptive-personal-chores.ts');
const { addDays } = await import('../src/domain/scheduling/local-date.ts');
const { newEventDraft } = await import('../src/domain/calendar/events.ts');
const { saveCalendarEvent } = await import('../src/platform/storage/calendar-events.ts');

// Each offset is a completion followed by the number of days until it was recorded.
const history = [
  [0, 4], [3, 1], [8, 3], [11, 0], [17, 0], [27, 5], [32, 0], [40, 0], [42, 4], [51, 0],
  [56, 4], [59, 1], [64, 0], [68, 6], [72, 2], [75, 6], [83, 5], [92, 0], [95, 0], [98, 4],
  [104, 5], [107, 2], [112, 4], [115, 1], [120, 3], [123, 0], [131, 6], [136, 1], [139, 5], [144, 0],
];
test('an early completion keeps the confirmed rotation and restores the saved weekday if its slot fills', async t => {
  const zone = 'Pacific/Honolulu';
  const originalZone = process.env.TZ;
  process.env.TZ = zone;
  t.after(() => { if (originalZone === undefined) delete process.env.TZ; else process.env.TZ = originalZone; });
  const start = '2023-11-09';
  const evening = day => Date.parse(day + 'T19:00:00-10:00');
  const { database, connection } = createDatabase();
  t.after(() => connection.close());
  t.mock.timers.enable({ apis: ['Date'], now: evening(addDays(start, 4)) });
  await repository.initializeLocalDatabase(database);
  await repository.completeFirstSetup(database, { frequencyMode: 'balanced', restDays: [1, 2, 3, 4, 5, 6, 7],
    enabledChoreIds: [], previousDates: {}, weatherLocation: null });
  const chore = await repository.addPersonalChore(database, { name: '交代で行う家事', intervalDays: 4 });
  const read = () => readAdaptivePersonalInside(database, chore.id);
  for (const [offset, delay] of history) {
    const day = addDays(start, offset);
    t.mock.timers.setTime(evening(addDays(day, delay)));
    await repository.recordPersonalChore(database, chore.id, day);
  }
  const before = await read();
  t.mock.timers.setTime(evening('2024-04-09'));
  const receipt = await repository.recordPersonalChore(database, chore.id, '2024-04-09');
  const accepted = await read();
  assert.equal(accepted.state.model.method, 'weekly');
  assert.equal(accepted.plan.recommendedDate, '2024-04-12');
  assert.equal(accepted.plan.displayedWindow, null);
  assert.ok(accepted.plan.slot);
  for (let offset = -2; offset <= 2; offset++) {
    await saveCalendarEvent(database, { expectedRevision: 0, value: {
      ...newEventDraft(addDays('2024-04-12', offset), zone), title: '終日予定', startMinute: 0, endMinute: 1439,
    } });
  }
  await repository.loadPlannerSnapshot(database);
  const restoredWeek = await read();
  assert.equal(restoredWeek.plan.id, accepted.plan.id);
  assert.equal(restoredWeek.plan.recommendedDate, '2024-04-22');
  assert.equal(restoredWeek.plan.displayedWindow, null);
  assert.ok(restoredWeek.plan.slot);
  assert.equal(await repository.undoCompletionReceipt(database, receipt), true);
  const undone = await read();
  assert.equal(undone.planRevision, before.planRevision);
  assert.deepEqual(undone.plan, before.plan);

  // A later manual date belongs to this occurrence even when geometry changes again.
  await repository.recordPersonalChore(database, chore.id, '2024-04-09');
  const automatic = await read();
  const current = await repository.readPersonalChoreDate(database, chore.id, automatic.plan.id);
  await repository.movePersonalChoreDate(database, { operationId: 'calendar-intent.keep-manual-rotation',
    choreId: chore.id, roundId: current.roundId, planRevision: current.planRevision, definition: current.signature,
    date: '2024-04-17', recordedAt: new Date().toISOString() });
  await saveCalendarEvent(database, { expectedRevision: 0, value: {
    ...newEventDraft('2024-04-16', zone), title: '日付変更後の予定', startMinute: 0, endMinute: 1439,
  } });
  await repository.loadPlannerSnapshot(database);
  const manual = await read();
  assert.equal(manual.plan.id, automatic.plan.id);
  assert.equal(manual.plan.manualDate, '2024-04-17');
  assert.equal(manual.plan.recommendedDate, '2024-04-17');
  assert.equal(manual.plan.monthlyFallback, undefined);
});
