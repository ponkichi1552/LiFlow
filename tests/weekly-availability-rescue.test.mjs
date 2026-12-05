import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from './helpers/sqlite.mjs';
import { screenHarness } from './helpers/screen-harness.mjs';

const repository = await import('../src/platform/storage/repository.ts');
const { readAdaptivePersonalInside } = await import('../src/platform/storage/adaptive-personal-chores.ts');
const { deleteCalendarEvent, saveCalendarEvent } = await import('../src/platform/storage/calendar-events.ts');
const { createPersonalChoreDefinitions } = await import('../src/domain/chores/personal-catalog.ts');
const { newEventDraft } = await import('../src/domain/calendar/events.ts');
const { personalChoreUsesWeather } = await import('../src/features/weather/chore-weather.ts');
const { placeAdaptiveRounds } = await import('../src/domain/scheduling/adaptive/placement.ts');

const zone = 'Asia/Tokyo';
const history = ['2026-01-05', '2026-01-12', '2026-01-19', '2026-01-26', '2026-02-02', '2026-02-09'];
const now = date => Date.parse(date + 'T19:00:00+09:00');
const ordinary = '2026-02-16';
const nearer = '2026-02-13';
const farther = '2026-02-20';
const scenarios = [
  { name: 'calendar booked', date: farther, start: '18:00', unblock: 'near' },
  { name: 'near available', date: nearer, start: '18:00', nearOpen: true },
  { name: 'reserved by another chore on the nearer date', date: farther, start: '18:00', nearOpen: true,
    reservation: { date: nearer, endMinute: 1200 } },
  { name: 'another chore reserves the first 20 minutes', date: farther, start: '18:20',
    reservation: { date: farther, endMinute: 1100 } },
  { name: 'another chore fills the alternate date', date: ordinary, reservation: { date: farther, endMinute: 1200 } },
  { name: 'empty bands without explicit zero', date: ordinary, closedMinutes: undefined },
  { name: 'configured budget below duration', date: ordinary, openMinutes: 10 },
  { name: 'calendar full', date: ordinary, farBooked: true, unblock: 'far' },
  { name: 'nearer date is tomorrow', date: ordinary, receipt: '2026-02-12' },
];

test('weekly fallback preserves the rule date and existing appointments across weekday and slot combinations', () => {
  const dayMs = 86_400_000;
  const first = Date.parse('2026-05-01');
  const dateAt = offset => new Date(first + offset * dayMs).toISOString().slice(0, 10);
  const spanAt = (offset, startMinute, endMinute) => ({
    start: first + offset * dayMs + startMinute * 60_000,
    end: first + offset * dayMs + endMinute * 60_000,
  });
  for (let base = 10; base <= 16; base++) {
    for (let distance = 1; distance <= 3; distance++) {
      for (const direction of [-1, 1]) {
        const near = base + direction * distance;
        const far = near - direction * 7;
        const days = Array.from({ length: 28 }, (_, offset) => {
          const open = (offset - near) % 7 === 0;
          return { date: dateAt(offset), bounds: spanAt(offset, 0, 1440), allowed: open ? [spanAt(offset, 1080, 1200)] : [],
            holiday: open, maximumMinutes: open ? 120 : 0, heavyLimit: 1, normalLimit: 2 };
        });
        const task = { id: 'round', choreId: 'chore', baseDate: dateAt(base), periodDays: 7, minutes: 20, load: 'normal',
          purpose: 'nextRound', fixedDaily: false, lastCompletedDate: dateAt(1), searchNearbyIfBlocked: true, searchWeeklyIfBooked: true };
        const ordinaryReservation = { roundId: 'prior', date: dateAt(far), minutes: 20, load: 'normal', slot: spanAt(far, 1080, 1100) };
        for (const bookedFar of [false, true]) {
          const today = dateAt(base - 8);
          const input = { tasks: [task], days, today, now: Date.parse(today), holidaysConfigured: true,
            busy: [spanAt(near, 1080, 1200), ...(bookedFar ? [spanAt(far, 1100, 1200)] : [])], fixedLoads: [ordinaryReservation] };
          const [plan] = placeAdaptiveRounds(input);
          assert.equal(plan.originalBaseDate, task.baseDate);
          assert.equal(plan.recommendedDate, bookedFar ? task.baseDate : dateAt(far));
          assert.equal(plan.displayedWindow, null);
          assert.deepEqual(plan.slot, bookedFar ? null : spanAt(far, 1100, 1120));
        }
      }
    }
  }
});

for (const platform of ['ios', 'android']) {
  for (const scenario of scenarios) {
    test(platform + ' places a weekly chore only in a real open slot — ' + scenario.name, async t => {
      process.env.TZ = zone;
      const { database: db, connection } = createDatabase();
      t.after(() => connection.close());
      t.mock.timers.enable({ apis: ['Date'], now: now(history[0]) });
      await repository.initializeLocalDatabase(db);
      const chore = createPersonalChoreDefinitions(repository.LOCAL_HOUSEHOLD_ID).find(item => item.frequencyDaysByMode.balanced === 7
        && !personalChoreUsesWeather(item) && item.userWindowRadiusDays === undefined && item.estimatedMinutes === 20 && !item.applianceId);
      assert.ok(chore);
      await repository.completeFirstSetup(db, {
        frequencyMode: 'balanced', restDays: [5], enabledChoreIds: [chore.id], previousDates: {}, weatherLocation: null,
      });
      for (const date of history.slice(0, -1)) {
        t.mock.timers.setTime(now(date));
        await repository.recordPersonalChore(db, chore.id, date);
      }
      t.mock.timers.setTime(now(scenario.receipt ?? history.at(-1)));
      const previousPrefs = await repository.loadPersonalPlacementPreferences(db);
      const closedMinutes = 'closedMinutes' in scenario ? scenario.closedMinutes : 0;
      await repository.savePersonalPlacementPreferences(db, { ...previousPrefs, dayTypes: {
        workday: { maximumMinutes: closedMinutes, allowedBands: [] },
        holiday: { maximumMinutes: scenario.openMinutes ?? 90, allowedBands: [{ startMinute: 1080, endMinute: 1200 }] },
      } }, previousPrefs);
      const book = date => saveCalendarEvent(db, { expectedRevision: 0, value: {
        ...newEventDraft(date, zone), title: '検証予定', startMinute: 0, endMinute: 1439,
      } });
      const nearEvent = scenario.nearOpen ? undefined : await book(nearer);
      const farEvent = scenario.farBooked ? await book(farther) : undefined;
      let neighbor;
      let priorNeighbor;
      if (scenario.reservation) {
        neighbor = await repository.registerPersonalCalendarChore(db, {
          operationId: 'calendar-intent.weekly-capacity-neighbor', name: '時間を指定した家事', date: scenario.reservation.date, repeat: false,
          timing: { allDay: false, startMinute: 1080, endMinute: scenario.reservation.endMinute, endDayOffset: 0, timeZone: zone },
        });
        priorNeighbor = (await readAdaptivePersonalInside(db, neighbor.id)).plan;
        assert.ok(priorNeighbor.slot);
      }
      const read = () => readAdaptivePersonalInside(db, chore.id);
      let snapshot = await repository.loadPlannerSnapshot(db);
      const prior = await read();
      let nativePicker;
      const screen = screenHarness('src/features/planner/record-chore-screen.tsx', {
        exportName: 'RecordChoreScreen', platform, datePicker: params => { nativePicker = params; }, props: { onBack() {} },
        mocks: {
          '@/hooks/use-planner-data': { usePlannerData: () => ({ database: db, snapshot,
            refresh: async () => { snapshot = await repository.loadPlannerSnapshot(db); } }) },
          '@/features/google-sync/coordinator': { syncGoogleTasksAfterLocalCompletion() {} },
          '@/platform/storage/repository': repository,
        },
      });
      t.after(() => screen.unmount());
      await screen.change('家事名を検索', chore.name);
      if (scenario.receipt) {
        await screen.press('実施日を選択');
        const picker = platform === 'ios' ? screen.nodes().find(node => node.type === 'DateTimePicker').props : nativePicker;
        picker.onValueChange({ type: 'set' }, new Date('2026-02-09T12:00:00+09:00'));
        await screen.flush();
        if (platform === 'ios') await screen.press('実施日の選択を完了');
      }
      const box = () => screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === chore.name);
      assert.equal(box().props.accessibilityState.checked, false);
      box().props.onPress();
      await screen.flush();
      assert.equal(box().props.accessibilityState.checked, true);

      const assertPlacement = (plan, date, start) => {
        const entry = snapshot.scheduleEntries.find(row => row.id === plan.id);
        assert.equal(plan.originalBaseDate, ordinary);
        assert.equal(entry.suggestedDate, date);
        assert.equal(entry.windowStart, date);
        assert.equal(entry.windowEnd, date);
        assert.deepEqual(plan.slot, start ? {
          start: Date.parse(date + 'T' + start + ':00+09:00'),
          end: Date.parse(date + 'T' + start + ':00+09:00') + 20 * 60_000,
        } : null);
      };
      const after = await read();
      assertPlacement(after.plan, scenario.date, scenario.start);
      if (scenario.unblock) {
        const useNear = scenario.unblock === 'near';
        await deleteCalendarEvent(db, { id: useNear ? nearEvent : farEvent, expectedRevision: 1 });
        snapshot = await repository.loadPlannerSnapshot(db);
        const replanned = await read();
        assert.equal(replanned.plan.id, after.plan.id);
        assertPlacement(replanned.plan, useNear ? nearer : farther, '18:00');
      }
      if (neighbor) assert.deepEqual((await readAdaptivePersonalInside(db, neighbor.id)).plan, priorNeighbor);

      box().props.onPress();
      await screen.flush();
      assert.equal(box().props.accessibilityState.checked, false);
      const restored = await read();
      assert.deepEqual(restored.plan, prior.plan);
      assert.equal(restored.planRevision, prior.planRevision);
      if (neighbor) assert.deepEqual((await readAdaptivePersonalInside(db, neighbor.id)).plan, priorNeighbor);
    });
  }
}
