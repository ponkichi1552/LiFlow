import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from './helpers/sqlite.mjs';

const repository = await import('../src/platform/storage/repository.ts');
const { readAdaptivePersonalInside } = await import('../src/platform/storage/adaptive-personal-chores.ts');
const { createPersonalChoreDefinitions } = await import('../src/domain/chores/personal-catalog.ts');
const { saveCalendarEvent } = await import('../src/platform/storage/calendar-events.ts');
const { newEventDraft } = await import('../src/domain/calendar/events.ts');

const zone = 'Europe/Zurich';
const now = date => Date.parse(date + 'T19:00:00+02:00');
const changed = '2023-06-18';
const ordinary = '2023-06-17';
const recorded = [
  ['2023-04-09', '2023-04-10'], ['2023-04-16', '2023-04-17'], ['2023-04-23', '2023-04-24'],
  ['2023-04-30', '2023-05-01'], ['2023-05-07', '2023-05-08'], ['2023-05-14', '2023-05-15'],
  ['2023-05-20', '2023-05-22'], ['2023-05-28', '2023-05-29'],
];

for (const booking of ['none', 'before', 'after']) {
  test('an observed weekly return keeps the nominal date or the original available slot — ' + booking, async t => {
    const previousZone = process.env.TZ;
    process.env.TZ = zone;
    t.after(() => { if (previousZone === undefined) delete process.env.TZ; else process.env.TZ = previousZone; });
    const { database, connection } = createDatabase();
    t.after(() => connection.close());
    t.mock.timers.enable({ apis: ['Date'], now: now(recorded[0][0]) });
    await repository.initializeLocalDatabase(database);
    const chore = createPersonalChoreDefinitions(repository.LOCAL_HOUSEHOLD_ID)
      .find(item => item.frequencyDaysByMode.balanced === 7 && !item.weatherSensitive && !item.applianceId);
    assert.ok(chore);
    await repository.completeFirstSetup(database, { frequencyMode: 'balanced', restDays: [1, 2, 3, 4, 5, 6, 7],
      enabledChoreIds: [chore.id], previousDates: {}, weatherLocation: null });
    for (const [actual, received] of recorded) {
      t.mock.timers.setTime(now(received));
      await repository.recordPersonalChore(database, chore.id, actual);
    }
    t.mock.timers.setTime(now('2023-06-12'));
    const book = () => saveCalendarEvent(database, { expectedRevision: 0, value: {
      ...newEventDraft(changed, zone), title: '検証用の終日予定', allDay: true,
    } });
    if (booking === 'before') await book();
    const read = () => readAdaptivePersonalInside(database, chore.id);
    const before = await read();
    const receipt = await repository.recordPersonalChore(database, chore.id, '2023-06-10');
    const issued = await read();
    const expected = booking === 'before' ? ordinary : changed;
    assert.equal(issued.plan.originalBaseDate, expected);
    assert.equal(issued.plan.recommendedDate, expected);
    assert.equal(issued.plan.displayedWindow, null);
    assert.ok(issued.plan.slot);
    assert.equal(issued.plan.monthlyFallback?.requireNominalWindow, booking === 'before' ? undefined : true);
    if (booking === 'after') {
      await book();
      await repository.loadPlannerSnapshot(database);
      const replanned = await read();
      assert.equal(replanned.plan.id, issued.plan.id);
      assert.equal(replanned.plan.originalBaseDate, ordinary);
      assert.equal(replanned.plan.recommendedDate, ordinary);
      assert.equal(replanned.plan.displayedWindow, null);
      assert.ok(replanned.plan.slot);
      assert.equal(replanned.plan.monthlyFallback, undefined);
    }
    assert.equal(await repository.undoCompletionReceipt(database, receipt), true);
    const undone = await read();
    assert.deepEqual(undone.plan, before.plan);
    assert.equal(undone.planRevision, before.planRevision);
  });
}
