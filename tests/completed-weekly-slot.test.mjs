import './helpers/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from './helpers/sqlite.mjs';

const repository = await import('../src/platform/storage/repository.ts');
const { readAdaptivePersonalInside } = await import('../src/platform/storage/adaptive-personal-chores.ts');
const { createPersonalChoreDefinitions } = await import('../src/domain/chores/personal-catalog.ts');
const { newEventDraft } = await import('../src/domain/calendar/events.ts');
const { saveCalendarEvent } = await import('../src/platform/storage/calendar-events.ts');
const { addDays } = await import('../src/domain/scheduling/local-date.ts');

test('weekly completions near the next weekday keep a usable round across calendar changes and Undo', async t => {
  const zone = 'Asia/Tokyo';
  const previousZone = process.env.TZ;
  process.env.TZ = zone;
  t.after(() => { if (previousZone === undefined) delete process.env.TZ; else process.env.TZ = previousZone; });
  const now = day => Date.parse(day + 'T19:00:00+09:00');
  const { database, connection } = createDatabase();
  t.after(() => connection.close());
  t.mock.timers.enable({ apis: ['Date'], now: now('2023-04-04') });
  await repository.initializeLocalDatabase(database);
  const chore = createPersonalChoreDefinitions(repository.LOCAL_HOUSEHOLD_ID)
    .find(definition => definition.frequencyDaysByMode.balanced === 7 && !definition.weatherSensitive);
  await repository.completeFirstSetup(database, { frequencyMode: 'balanced', restDays: [1, 2, 3, 4, 5, 6, 7],
    enabledChoreIds: [chore.id], previousDates: {}, weatherLocation: null });
  const read = () => readAdaptivePersonalInside(database, chore.id);
  for (let week = 0; week < 7; week++) {
    const day = addDays('2023-04-04', week * 7);
    t.mock.timers.setTime(now(day));
    await repository.recordPersonalChore(database, chore.id, day);
  }
  const before = await read();
  assert.equal(before.plan.recommendedDate, '2023-05-23');
  t.mock.timers.setTime(now('2023-05-29'));
  const receipt = await repository.recordPersonalChore(database, chore.id, '2023-05-29');
  const next = await read();
  assert.equal(next.plan.recommendedDate, '2023-06-06');
  assert.equal(next.plan.displayedWindow, null);
  assert.ok(next.plan.slot);
  for (let offset = -3; offset <= 3; offset++) {
    const date = addDays('2023-06-06', offset);
    await saveCalendarEvent(database, { expectedRevision: 0, value: {
      ...newEventDraft(date, zone), title: '終日予定', startMinute: 0, endMinute: 1439,
    } });
  }
  await repository.loadPlannerSnapshot(database);
  const booked = await read();
  assert.equal(booked.plan.id, next.plan.id);
  assert.equal(booked.plan.originalBaseDate, '2023-05-30');
  assert.equal(booked.plan.recommendedDate, '2023-05-31');
  assert.equal(booked.plan.displayedWindow, null);
  assert.ok(booked.plan.slot);
  assert.equal(await repository.undoCompletionReceipt(database, receipt), true);
  const undone = await read();
  assert.equal(undone.planRevision, before.planRevision);
  assert.deepEqual(undone.plan, before.plan);
});
