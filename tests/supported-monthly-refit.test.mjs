import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from './helpers/sqlite.mjs';

const repository = await import('../src/platform/storage/repository.ts');
const { readAdaptivePersonalInside } = await import('../src/platform/storage/adaptive-personal-chores.ts');
const { createPersonalChoreDefinitions } = await import('../src/domain/chores/personal-catalog.ts');
const { saveCalendarEvent } = await import('../src/platform/storage/calendar-events.ts');
const { newEventDraft } = await import('../src/domain/calendar/events.ts');
const { addDays, daysBetween } = await import('../src/domain/scheduling/local-date.ts');
const { supportedRefit } = await import('../src/domain/scheduling/adaptive/recommendation/supported-monthly-refit.mjs');

const zone = 'Pacific/Honolulu';
const history = [
  ['2023-10-31', '2023-11-01T05:00:00.000Z'],
  ['2023-11-16', '2023-11-17T05:00:00.000Z'],
  ['2023-11-30', '2023-12-01T05:00:00.000Z'],
  ['2023-12-31', '2024-01-02T05:00:00.000Z'],
  ['2024-01-19', '2024-01-20T05:00:00.000Z'],
  ['2024-01-31', '2024-02-02T05:00:00.000Z'],
  ['2024-02-17', '2024-02-18T05:00:00.000Z'],
  ['2024-02-29', '2024-03-03T05:00:00.000Z'],
  ['2024-03-17', '2024-03-18T05:00:00.000Z'],
  ['2024-03-28', '2024-03-29T05:00:00.000Z'],
  ['2024-04-17', '2024-04-22T05:00:00.000Z'],
  ['2024-04-30', '2024-05-01T05:00:00.000Z'],
  ['2024-05-18', '2024-05-19T05:00:00.000Z'],
  ['2024-05-31', '2024-06-01T05:00:00.000Z'],
  ['2024-06-17', '2024-06-18T05:00:00.000Z'],
  ['2024-06-30', '2024-07-01T05:00:00.000Z'],
];
const innerDate = '2024-07-17';
const usualDate = '2024-07-18';
const scenarios = [
  { name: 'free preferred time', base: innerDate, day: innerDate },
  { name: 'an available day remains in the nominal five-day window', before: 1, base: innerDate, day: '2024-07-15' },
  { name: 'a newly booked window restores the original placement', after: 2, base: innerDate, day: innerDate },
];

test('a recurring elapsed interval protects a day lost by the proposed monthly window', () => {
  const dates = ['2024-01-17', '2024-01-31', '2024-02-17', '2024-02-29', '2024-03-17', '2024-03-28',
    '2024-04-17', '2024-04-30', '2024-05-17', '2024-05-31', '2024-06-17', '2024-06-30'];
  const options = { dates, ordinary: usualDate, adopted: usualDate, fitted: innerDate, issuedOn: '2024-06-30', radius: 2 };
  assert.equal(supportedRefit(options), innerDate);
  const recurringElapsed = dates.map(date => date === '2024-01-31' ? '2024-01-28' : date);
  assert.equal(supportedRefit({ ...options, dates: recurringElapsed }), undefined);
});

for (const scenario of scenarios) {
  test('twice-monthly refit — ' + scenario.name, async t => {
    const previousZone = process.env.TZ;
    process.env.TZ = zone;
    t.after(() => { if (previousZone === undefined) delete process.env.TZ; else process.env.TZ = previousZone; });
    const { database, connection } = createDatabase();
    t.after(() => connection.close());
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(history[0][1]) });
    await repository.initializeLocalDatabase(database);
    const chore = createPersonalChoreDefinitions(repository.LOCAL_HOUSEHOLD_ID)
      .find(item => item.frequencyDaysByMode.balanced === 14 && !item.weatherSensitive && !item.applianceId);
    assert.ok(chore);
    await repository.completeFirstSetup(database, { frequencyMode: 'balanced', restDays: [1, 2, 3, 4, 5, 6, 7],
      enabledChoreIds: [chore.id], previousDates: {}, weatherLocation: null });
    for (const [actual, issued] of history.slice(0, -1)) {
      t.mock.timers.setTime(Date.parse(issued));
      await repository.recordPersonalChore(database, chore.id, actual);
    }
    const [actual, issued] = history.at(-1);
    t.mock.timers.setTime(Date.parse(issued));
    async function bookWindow(radius) {
      for (let offset = -radius; offset <= radius; offset++) {
        await saveCalendarEvent(database, { expectedRevision: 0, value: {
          ...newEventDraft(addDays(innerDate, offset), zone), title: '検証用の終日予定', allDay: true,
        } });
      }
    }
    if (scenario.before) await bookWindow(scenario.before);
    const read = () => readAdaptivePersonalInside(database, chore.id);
    const before = await read();
    const receipt = await repository.recordPersonalChore(database, chore.id, actual);
    const published = await read();
    function assertPlan(plan, day, base) {
      assert.equal(plan.originalBaseDate, base);
      assert.equal(plan.recommendedDate, day);
      assert.equal(daysBetween(plan.displayedWindow.from, plan.displayedWindow.through) + 1, 5);
      assert.ok(plan.slot);
    }
    assertPlan(published.plan, scenario.day, scenario.base);
    assert.equal(published.plan.monthlyFallback.requireNominalWindow, true);
    if (scenario.after) {
      await bookWindow(scenario.after);
      await repository.loadPlannerSnapshot(database);
      const updated = await read();
      assert.equal(updated.plan.id, published.plan.id);
      assertPlan(updated.plan, '2024-07-20', usualDate);
      assert.equal(updated.plan.monthlyFallback, undefined);
    }

    assert.equal(await repository.undoCompletionReceipt(database, receipt), true);
    const restored = await read();
    assert.deepEqual(restored.plan, before.plan);
    assert.equal(restored.planRevision, before.planRevision);
  });
}
