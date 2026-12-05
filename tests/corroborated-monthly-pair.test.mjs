import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createDatabase} from './helpers/sqlite.mjs';
import {corroboratedMonthlyPair} from '../src/domain/scheduling/adaptive/recommendation/corroborated-monthly-pair.mjs';
const repo = await import('../src/platform/storage/repository.ts');
const {readAdaptivePersonalInside} = await import('../src/platform/storage/adaptive-personal-chores.ts');
const {createPersonalChoreDefinitions} = await import('../src/domain/chores/personal-catalog.ts');
const {saveCalendarEvent} = await import('../src/platform/storage/calendar-events.ts');
const {newEventDraft} = await import('../src/domain/calendar/events.ts');
const {addDays} = await import('../src/domain/scheduling/local-date.ts');

const zone = 'Pacific/Honolulu';
const records = [
  ['2023-09-02','2023-09-05'], ['2023-09-30','2023-10-03'], ['2023-10-14','2023-10-15'], ['2023-10-30','2023-10-31'],
  ['2023-11-11','2023-11-12'], ['2023-11-25','2023-11-28'], ['2023-12-23','2023-12-26'], ['2024-01-18','2024-01-23'],
  ['2024-02-17','2024-02-20'], ['2024-03-02','2024-03-05'], ['2024-03-16','2024-03-19'], ['2024-04-13','2024-04-16'],
  ['2024-05-11','2024-05-14'], ['2024-05-25','2024-05-28'], ['2024-06-08','2024-06-11'],
];
const timestamp = date => Date.parse(date + 'T05:00:00Z');

test('calendar pairs preserve an independently supported fortnightly window', () => {
  const dates = ['2024-01-27','2024-02-23','2024-03-10','2024-03-26','2024-04-07',
    '2024-04-21','2024-05-05','2024-05-19','2024-06-02','2024-06-16','2024-07-02'];
  assert.equal(corroboratedMonthlyPair({dates,ordinary:'2024-07-14',radius:2,issuedOn:'2024-07-08',initialDays:14}), undefined);
  const recover = {dates:records.map(([actual]) => actual),ordinary:'2024-07-19',radius:2,issuedOn:'2024-06-10',initialDays:14};
  assert.equal(corroboratedMonthlyPair(recover),'2024-06-23');
  assert.equal(corroboratedMonthlyPair({...recover, radius:0}),undefined);
});

for (const reserve of ['none','before','after']) {
  test('complete and undo a fortnightly chore, calendar reservation ' + reserve, async t => {
    const previousZone = process.env.TZ;
    process.env.TZ = zone;
    t.after(() => { if (previousZone === undefined) delete process.env.TZ; else process.env.TZ = previousZone; });
    const {database,connection} = createDatabase();
    t.after(() => connection.close());
    t.mock.timers.enable({apis:['Date'],now:timestamp(records[0][1])});
    await repo.initializeLocalDatabase(database);
    const chore = createPersonalChoreDefinitions(repo.LOCAL_HOUSEHOLD_ID)
      .find(item => item.frequencyDaysByMode.balanced === 14 && !item.weatherSensitive);
    await repo.completeFirstSetup(database,{frequencyMode:'balanced',restDays:[1,2,3,4,5,6,7],
      enabledChoreIds:[chore.id],previousDates:{},weatherLocation:null});
    const read = () => readAdaptivePersonalInside(database,chore.id);
    async function bookJuneWindow() {
      for (let offset=-3; offset<=3; offset++) {
        const date = addDays('2024-06-23',offset);
        await saveCalendarEvent(database,{expectedRevision:0,value:{...newEventDraft(date,zone),
          title:'家事の時間帯を予約',startMinute:0,endMinute:1439}});
      }
      await repo.loadPlannerSnapshot(database);
    }
    function assertPlan(plan,date) {
      assert.equal(plan.recommendedDate,date);
      assert.deepEqual(plan.displayedWindow,{from:addDays(date,-2),through:addDays(date,2)});
      assert.ok(plan.slot);
    }
    for (const [actual,received] of records.slice(0,-1)) {
      t.mock.timers.setTime(timestamp(received));
      await repo.recordPersonalChore(database,chore.id,actual);
    }
    const [actual,received] = records.at(-1);
    t.mock.timers.setTime(timestamp(received));
    if (reserve === 'before') await bookJuneWindow();
    const before = await read();
    const receipt = await repo.recordPersonalChore(database,chore.id,actual);
    const issued = await read();
    assertPlan(issued.plan,reserve === 'before'?'2024-07-19':'2024-06-23');
    if (reserve === 'after') {
      await bookJuneWindow();
      const replacement = await read();
      assert.equal(replacement.plan.id,issued.plan.id);
      assertPlan(replacement.plan,'2024-07-19');
    }
    assert.equal(await repo.undoCompletionReceipt(database,receipt),true);
    const restored = await read();
    assert.deepEqual(restored.plan,before.plan);
    assert.equal(restored.planRevision,before.planRevision);
  });
}
