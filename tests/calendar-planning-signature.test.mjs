import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from './helpers/sqlite.mjs';
import { newEventDraft } from '../src/features/calendar/events.ts';
const { initializeLocalDatabase, loadPlannerSnapshot, completeFirstSetup, readCalendarPlanningSignatures, readCalendarPlanningClock,
  plannerGenerationRange, setCalendarAvailabilityEnabled, loadCalendarAvailabilityState, commitCalendarAvailabilitySuccess,
  hasFreshCalendarCoverage } = await import('../src/platform/storage/repository.ts');
const { readLocalCalendar, saveCalendarEvent } = await import('../src/platform/storage/calendar-events.ts');
const { refreshCalendarWithDependencies, refreshGoogleCalendarAvailability } = await import('../src/features/google-sync/calendar-coordinator.ts');
const { bindAdaptiveOwnerReader, setNativeAdaptiveOwnerReader } = await import('../src/platform/storage/adaptive-owner-inputs.ts');
const { setNativeCalendarPlanningTimeZoneReader } = await import('../src/platform/storage/calendar-planning-clock.ts');
const { aggregateBusyMinutes, createCalendarQueryRange } = await import('../src/features/google-sync/calendar-availability.ts');

test('unchanged local busy events and Google availability use the same signature as the applied planner', async t => {
  const h = createDatabase(); t.after(() => h.connection.close()); const now = new Date('2026-11-01T01:00:00Z'); const today = '2026-11-01';
  await initializeLocalDatabase(h.database); const initial = await loadPlannerSnapshot(h.database, today, now, 'Asia/Tokyo');
  await completeFirstSetup(h.database, { frequencyMode: 'balanced', restDays: [], enabledChoreIds: [initial.chores[0].id], previousDates: {}, weatherLocation: null });
  await readLocalCalendar(h.database);
  const value = { ...newEventDraft(today, 'Asia/Tokyo'), title: '検査用の予定' };
  const id = await saveCalendarEvent(h.database, { expectedRevision: 0, value });
  await loadPlannerSnapshot(h.database, today, now, 'Asia/Tokyo');
  let regenerations = 0;
  const port = { loadState: async () => ({ enabled: true, status: 'idle', lastSuccessfulSyncAt: now.toISOString() }),
    hasFreshCoverage: async () => true, saveState: async () => assert.fail('fresh cache'), getAccessToken: async () => assert.fail('fresh cache'),
    client: {}, commitSuccess: async () => assert.fail('fresh cache'),
    readPlanningSignatures: () => readCalendarPlanningSignatures(h.database, now, 'Asia/Tokyo'),
    regeneratePlanner: async () => { regenerations++; await loadPlannerSnapshot(h.database, today, now, 'Asia/Tokyo'); return true; } };
  const options = { now, range: { from: today, through: today, timeZone: 'Asia/Tokyo' } };
  for (let n = 0; n < 3; n++) assert.equal((await refreshCalendarWithDependencies(port, options)).plannerChanged, false);
  assert.equal(regenerations, 0);
  await saveCalendarEvent(h.database, { id, expectedRevision: 1, value: { ...value, startMinute: 660, endMinute: 810 } });
  assert.equal((await refreshCalendarWithDependencies(port, options)).plannerChanged, true);
  assert.equal(regenerations, 1); assert.equal((await refreshCalendarWithDependencies(port, options)).plannerChanged, false);
});

test('FreeBusy refresh uses the saved owner day across the date boundary and reuses its DST-aware coverage', async t => {
  const { database, connection } = createDatabase();
  t.after(() => connection.close());
  const now = new Date('2026-11-02T06:30:00Z');
  const device = { today: '2026-11-02', timeZone: 'Asia/Tokyo' };
  const timeZone = 'America/Los_Angeles';
  const ownerUserId = 'fixture';
  t.after(bindAdaptiveOwnerReader(database, async () => ({ ownerUserId, common: null, assertCurrent() {},
    preferences: { schemaVersion: 1, ownerUserId, revision: 1, timeZone, restDays: [], allowedBands: [],
      loadLimits: { heavyDailyLimit: 1, normalDailyLimit: 2 } } })));
  await initializeLocalDatabase(database);
  const first = await loadPlannerSnapshot(database, device.today, now, device.timeZone);
  await completeFirstSetup(database, { frequencyMode: 'balanced', restDays: [], enabledChoreIds: [first.chores[0].id],
    previousDates: {}, weatherLocation: null });
  await setCalendarAvailabilityEnabled(database, true, now);
  const state = { ...await loadCalendarAvailabilityState(database), lastSuccessfulSyncAt: now.toISOString() };
  const { today, timeZone: ownerZone } = await readCalendarPlanningClock(database, now, device);
  assert.deepEqual({ today, timeZone: ownerZone }, { today: '2026-11-01', timeZone });
  const window = plannerGenerationRange(today);
  const range = createCalendarQueryRange(window.from, window.through, ownerZone);
  assert.equal(range.timeMin, '2026-11-01T07:00:00.000Z');
  const busy = [{ start: '2026-11-02T04:00:00Z', end: '2026-11-02T08:00:00Z' }];
  const previous = plannerGenerationRange(device.today);
  await commitCalendarAvailabilitySuccess(database, aggregateBusyMinutes(busy,
    createCalendarQueryRange(previous.from, previous.through, device.timeZone), now.toISOString()), state);
  assert.equal(await hasFreshCalendarCoverage(database, range, now), false);
  const days = aggregateBusyMinutes(busy, range, now.toISOString());
  assert.equal(days[0].busyMinutes, 240);
  await commitCalendarAvailabilitySuccess(database, days, state);
  await loadPlannerSnapshot(database, device.today, now, device.timeZone);

  const signatures = await readCalendarPlanningSignatures(database, now, device.timeZone, device.today);
  assert.match(signatures.current, /2026-11-01/u);
  assert.equal(signatures.applied, signatures.current);
  const before = await loadCalendarAvailabilityState(database);
  for (let n = 0; n < 3; n++) {
    assert.deepEqual(await refreshGoogleCalendarAvailability(database, { now, today: device.today, force: false }), { plannerChanged: false });
    assert.deepEqual(await loadCalendarAvailabilityState(database), before);
  }
});

test('checking the Calendar clock reads personal preferences without building the shared plan', async t => {
  const { database, connection } = createDatabase();
  t.after(() => connection.close());
  const now = new Date('2026-11-02T06:30:00Z');
  const device = { today: '2026-11-02', timeZone: 'Asia/Tokyo' };
  const fullReader = async () => assert.fail('a Calendar clock read needs no shared projection');
  let savedZone = 'America/Los_Angeles';
  setNativeAdaptiveOwnerReader(fullReader);
  setNativeCalendarPlanningTimeZoneReader(fullReader, async () => savedZone);
  t.after(() => setNativeAdaptiveOwnerReader(async () => null));
  await initializeLocalDatabase(database);
  assert.deepEqual(await readCalendarPlanningClock(database, now, device), { today: '2026-11-01', timeZone: savedZone });
  savedZone = 'America/New_York';
  assert.deepEqual(await readCalendarPlanningClock(database, now, device), { today: '2026-11-02', timeZone: savedZone });
  savedZone = undefined;
  assert.deepEqual(await readCalendarPlanningClock(database, now, device), device);
});
