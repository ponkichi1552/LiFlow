import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from './helpers/sqlite.mjs';
import { screenHarness } from './helpers/screen-harness.mjs';

const repository = await import('../src/platform/storage/repository.ts');
const { readAdaptivePersonalInside } = await import('../src/platform/storage/adaptive-personal-chores.ts');
const { saveCalendarEvent } = await import('../src/platform/storage/calendar-events.ts');
const { newEventDraft } = await import('../src/domain/calendar/events.ts');

const zone = 'Asia/Tokyo';
const now = date => Date.parse(date + 'T12:00:00+09:00');
const blockedDates = ['2022-06-29', '2022-06-30', '2022-07-01'];
const originalDay = '2022-06-29';
const lastWeekday = '2022-06-30';
const oldFreeDay = '2022-06-28';

const cases = [
  { name: 'keeps the inferred last weekday', first: '2022-04-29' },
  { name: 'retains the original working slot if the new range is booked', first: '2022-04-29', block: 'before' },
  { name: 'restores the original working slot and learning date after bookings', first: '2022-04-29', block: 'after' },
  { name: 'preserves the display when month-end history does not confirm a weekday', first: '2022-04-30', ordinary: true },
];

for (const platform of ['ios', 'android']) {
  for (const scenario of cases) {
    test(platform + ' ' + scenario.name, async t => {
      const previousZone = process.env.TZ;
      process.env.TZ = zone;
      t.after(() => { if (previousZone === undefined) delete process.env.TZ; else process.env.TZ = previousZone; });
      const { database, connection } = createDatabase();
      t.after(() => connection.close());

      t.mock.timers.enable({ apis: ['Date'], now: now(scenario.first) });
      await repository.initializeLocalDatabase(database);
      await repository.completeFirstSetup(database, {
        frequencyMode: 'balanced', restDays: [1, 2, 3, 4, 5, 6, 7], enabledChoreIds: [], previousDates: {}, weatherLocation: null,
      });
      const chore = await repository.addPersonalChore(database, { name: '月末の検証家事', learnCadenceFromHistory: true });
      await repository.recordPersonalChore(database, chore.id, scenario.first);
      t.mock.timers.setTime(now('2022-05-31'));

      const book = date => saveCalendarEvent(database, { expectedRevision: 0, value: {
        ...newEventDraft(date, zone), title: '検証用の終日予定', startMinute: 0, endMinute: 1439,
      } });
      if (scenario.block === 'before') for (const date of blockedDates) await book(date);
      const read = () => readAdaptivePersonalInside(database, chore.id);
      let snapshot = await repository.loadPlannerSnapshot(database);
      const before = await read();
      const screen = screenHarness('src/features/planner/record-chore-screen.tsx', {
        platform, exportName: 'RecordChoreScreen', props: { onBack() {} },
        mocks: {
          '@/hooks/use-planner-data': { usePlannerData: () => ({ database, snapshot,
            refresh: async () => { snapshot = await repository.loadPlannerSnapshot(database); } }) },
          '@/features/google-sync/coordinator': { syncGoogleTasksAfterLocalCompletion() {} },
          '@/platform/storage/repository': repository,
        },
      });
      t.after(() => screen.unmount());
      await screen.change('家事名を検索', chore.name);
      const box = () => screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === chore.name);
      assert.equal(box().props.accessibilityState.checked, false);
      box().props.onPress();
      await screen.flush();
      assert.equal(box().props.accessibilityState.checked, true);

      const assertPlacement = (view, basis, date) => {
        const entry = snapshot.scheduleEntries.find(item => item.id === view.plan.id);
        assert.equal(view.state.learnedBaseDate, basis);
        assert.equal(view.plan.originalBaseDate, basis);
        assert.equal(view.plan.displayedWindow, null);
        assert.ok(view.plan.slot);
        assert.equal(entry.suggestedDate, date);
        assert.equal(entry.windowStart, date);
        assert.equal(entry.windowEnd, date);
      };
      const firstPlan = await read();
      if (scenario.ordinary) {
        assertPlacement(firstPlan, lastWeekday, lastWeekday);
      } else if (scenario.block === 'before') {
        assertPlacement(firstPlan, originalDay, oldFreeDay);
      } else {
        assertPlacement(firstPlan, lastWeekday, lastWeekday);
      }

      if (scenario.block === 'after') {
        for (const date of blockedDates) {
          await book(date);
          snapshot = await repository.loadPlannerSnapshot(database);
        }
        const replanned = await read();
        assert.equal(replanned.plan.id, firstPlan.plan.id);
        assertPlacement(replanned, originalDay, oldFreeDay);
        assert.equal(replanned.plan.monthlyFallback, undefined);
        snapshot = await repository.loadPlannerSnapshot(database);
        assert.deepEqual(await read(), replanned);
      }
      box().props.onPress();
      await screen.flush();
      assert.equal(box().props.accessibilityState.checked, false);
      const restored = await read();
      assert.deepEqual(restored.plan, before.plan);
      assert.equal(restored.planRevision, before.planRevision);
    });
  }
}
