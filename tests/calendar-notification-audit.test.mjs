import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { newEventDraft, projectCalendarEvents } from '../src/domain/calendar/events.ts';
import { calendarNotificationRequests, CALENDAR_NOTIFICATION_PREFIX } from '../src/features/calendar/calendar-notifications.ts';
import { calendarReminderMinutes, calendarReminderScope } from '../src/features/calendar/reminder-preferences.ts';
import { sharedDocumentDigest } from '../src/features/sharing/crypto.ts';
import { screenHarness } from './helpers/screen-harness.mjs';
import { loadNativeModule } from './helpers/native-module.mjs';
import { readWithDisplayRetry } from '../src/platform/storage/planner-read-retry.ts';

const event = (id, date, timeZone, fields = {}) => ({ ...newEventDraft(date, timeZone), id, revision: 1, title: id, ...fields });
const ready = () => Promise.resolve();

test('passive reminder reads yield to the first plan while edits and a departure take effect immediately', async () => {
  for (const next of ['display', 'edit', 'unmount', 'settings']) {
    const frame = Promise.withResolvers(), reads = [], shown = [];
    let changed, unmount;
    const db = {};
    const { useCalendarReminders } = loadNativeModule('src/features/calendar/use-calendar-reminders.tsx', {
      react: { useState: value => [value, result => { if (result?.settings) shown.push(result.settings); }],
        useCallback: fn => fn, useEffect: fn => { unmount = fn(); } },
      '../../platform/storage/calendar-reminders': {
        subscribeCalendarReminders: (_db, fn) => { changed = fn; return () => { changed = undefined; }; },
        readCalendarReminders: async database => { reads.push(database); return { enabled: true }; },
      },
      '../../platform/storage/planner-read-retry': { readWithDisplayRetry },
    });
    useCalendarReminders(db, next === 'settings' ? undefined : () => frame.promise);
    assert.deepEqual(reads, next === 'settings' ? [db] : []);
    if (next === 'edit') { changed(); assert.deepEqual(reads, [db]); }
    if (next === 'unmount') unmount();
    frame.resolve(); await new Promise(setImmediate);
    assert.deepEqual(reads, next === 'unmount' ? [] : [db]);
    assert.deepEqual(shown, next === 'unmount' ? [] : [{ enabled: true }]);
    if (next !== 'unmount') unmount();
  }
});

test('calendar day-before notices use the previous civil day and all-day reminders use the real start of a midnight gap', () => {
  const first = event('spring', '2026-03-09', 'America/New_York', { startMinute: 30, endMinute: 60 });
  const second = event('midnight-gap', '2018-11-04', 'America/Sao_Paulo', { allDay: true });
  const reminders = (source, minutes, now) => calendarNotificationRequests({
    enabled: true, rules: [{ scope: 'personal', eventId: source.id, anchorDate: null, minutes }],
  }, [{ scope: 'personal', events: [source], exceptions: [] }], Date.parse(now)).map(row => row.fireAt);
  assert.deepEqual(reminders(first, 1440, '2026-03-07T00:00:00Z'), ['2026-03-08T05:30:00.000Z']);
  assert.deepEqual(reminders(second, 0, '2018-11-03T00:00:00Z'), ['2018-11-04T03:00:00.000Z']);
  assert.deepEqual(reminders(second, 1440, '2018-11-02T00:00:00Z'), ['2018-11-03T03:00:00.000Z']);
  const skipped = event('skipped-date', '2011-12-30', 'Pacific/Apia', { allDay: true });
  assert.deepEqual(reminders(skipped, 1440, '2011-12-28T00:00:00Z'), []);
  const timedGap = event('timed-gap', '2026-03-09', 'America/New_York', { startMinute: 150, endMinute: 180 });
  assert.deepEqual(reminders(timedGap, 1440, '2026-03-07T00:00:00Z'), ['2026-03-08T06:30:00.000Z']);
  const timedFold = event('timed-fold', '2026-11-02', 'America/New_York', { startMinute: 90, endMinute: 120 });
  assert.deepEqual(reminders(timedFold, 1440, '2026-10-31T00:00:00Z'), ['2026-11-01T06:30:00.000Z']);
});

test('calendar notification search keeps the same 32 earliest keys without expanding all dense recurrence days', () => {
  const from = '2026-11-19', end = '2027-01-19', now = Date.parse(`${from}T00:00:00Z`);
  const scope = calendarReminderScope('test-account', 'test-group');
  let projections = 0;
  const events = Array.from({ length: 60 }, (_, index) => ({
    ...event(`dense-${index}`, from, 'UTC', { recurrence: 'daily', startMinute: 400 + index % 7, endMinute: 700 }),
    get title() { projections++; return `dense ${index}`; },
  }));
  const exceptions = [{ eventId: 'dense-4', anchorDate: from, revision: 1, override: null }, {
    eventId: 'dense-12', anchorDate: '2026-12-30', revision: 1,
    override: event('override', '2026-11-20', 'UTC', { startMinute: 90, endMinute: 100 }),
  }];
  const settings = { enabled: true, rules: events.flatMap((row, index) => [
    { scope, eventId: row.id, anchorDate: null, minutes: [0, 10, 60, 1440][index % 4] },
    { scope, eventId: row.id, anchorDate: '2026-11-20', minutes: index % 7 === 0 ? null : 10 },
  ]) };
  const reference = projectCalendarEvents(events, exceptions, from, end).flatMap(row => {
    const minutes = calendarReminderMinutes(settings, scope, row.eventId, row.anchorDate);
    const at = minutes === null ? 0 : Date.parse(row.startDate) + (row.startMinute - minutes) * 60000;
    return at > now ? [[at, CALENDAR_NOTIFICATION_PREFIX + sharedDocumentDigest([scope, row.eventId, row.anchorDate])]] : [];
  }).sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])).slice(0, 32);
  projections = 0;
  const actual = calendarNotificationRequests(settings, [{ scope, events, exceptions }], now).map(row => [Date.parse(row.fireAt), row.key]);
  assert.deepEqual(actual, reference);
  assert.ok(projections < events.length * 15, `projected ${projections} daily occurrences for 32 reminders`);
});

for (const platform of ['ios', 'android']) {
  test(`${platform} calendar reconciliation keeps existing notices through only the current shared workspace restoration`, async t => {
    const scope = calendarReminderScope('viewer', 'shared'), foreign = calendarReminderScope('other', 'shared');
    const record = { groupId: 'shared', userId: 'viewer', status: 'active' };
    const active = { protocol: 2, groupId: 'shared', userId: 'viewer', record: async () => record };
    const pending = scope => ({
      key: CALENDAR_NOTIFICATION_PREFIX + sharedDocumentDigest([scope, 'meeting', '2026-11-20']),
      data: { kind: 'calendar-event', scope, eventId: 'meeting', anchorDate: '2026-11-20' },
      title: '予定', body: '予定', fireAt: '2026-11-20T01:00:00Z',
    });
    const own = pending(scope), other = pending(foreign);
    const list = new Map([[own.key, own], [other.key, other]]);
    const gateway = { maximumScheduledRequests: 32, hasPermission: async () => true, getScheduledRequests: async () => [...list.values()],
      schedule: async row => { list.set(row.key, row); return row.key; }, cancel: async key => { list.delete(key); } };
    const personal = { snapshot: { events: [], exceptions: [] }, loading: false, error: null };
    const reminder = { settings: { enabled: true, rules: [scope, foreign].map(scope => ({ scope, eventId: 'meeting', anchorDate: null, minutes: 10 })) } };
    const workspace = { ready: true, userId: 'viewer', active: null, group: record, restoration: 'waiting' };
    let prepared;
    const display = { peek: () => prepared, subscribe: () => () => {} };
    const screen = screenHarness('src/features/calendar/calendar-notification-bridge.tsx', { exportName: 'CalendarNotificationBridge', platform,
      effectDependencies: true, effect: fn => fn(), layoutEffect: fn => fn(), mocks: {
        '../../hooks/use-planner-data': { usePlannerData: () => ({ database: {}, waitForInitialRead: ready }) },
        '../planner/initial-display-gate': { waitForInitialFrame: ready },
        '../../hooks/use-workspace': { useWorkspace: () => workspace },
        './use-local-calendar': { useLocalCalendar: () => personal },
        './use-calendar-reminders': { useCalendarReminders: () => reminder },
        '../sharing/v2-ui/workspace-data': { useWorkspaceDisplay: () => display },
        '../../platform/notifications/expo-local-notification-gateway': { expoLocalNotificationGateway: gateway },
        'expo-notifications': { addNotificationResponseReceivedListener: () => ({ remove() {} }), getLastNotificationResponse: () => null },
      } });
    t.after(() => screen.unmount());
    for (let i = 0; i < 12; i++) await screen.flush();
    assert.deepEqual([...list.keys()], [own.key], 'restoring known scope keeps only its own prior notification');
    workspace.active = active; workspace.restoration = null;
    for (let i = 0; i < 12; i++) await screen.flush();
    assert.deepEqual([...list.keys()], [own.key], 'a verified membership without display data still preserves that reminder');
    prepared = { model: { viewerUserId: 'viewer', plan: { groupId: 'shared', timeZone: 'UTC' }, calendar: [] } };
    for (let i = 0; i < 12; i++) await screen.flush();
    assert.deepEqual([...list.keys()], [], 'a definitive empty calendar deletes its old reminder');
    list.set(own.key, own); workspace.userId = 'other'; workspace.group = null; workspace.active = null; workspace.restoration = 'waiting';
    for (let i = 0; i < 12; i++) await screen.flush();
    assert.deepEqual([...list.keys()], [], 'restoring a different account must remove prior account notification metadata');
  });
}

test('a large local history schedules from its own notification horizon and resolves a previously delivered day outside the visible month', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-19T00:00:00Z') });
  const calendar = { database: {}, historyLimited: true, snapshot: { events: [], exceptions: [] }, loading: false, error: null };
  const upcoming = event('upcoming', '2026-12-01', 'UTC');
  const old = event('prior', '2026-05-09', 'UTC');
  const moved = { eventId: old.id, anchorDate: old.startDate, revision: 2, override: event('moved', '2026-09-14', 'UTC') };
  const workspace = { ready: true, userId: null, active: null, group: null };
  const prefs = { settings: { enabled: true, rules: [{ scope: 'personal', eventId: upcoming.id, anchorDate: null, minutes: 10 }] } };
  const display = { peek: () => undefined, subscribe: () => () => {} };
  const scheduled = new Map(), reads = [], navigations = [];
  const frame = Promise.withResolvers();
  let receive;
  const screen = screenHarness('src/features/calendar/calendar-notification-bridge.tsx', { exportName: 'CalendarNotificationBridge',
    effectDependencies: true, effect: fn => fn(), layoutEffect: fn => fn(), mocks: {
      'expo-router': { router: { navigate: value => navigations.push(value) } },
      'expo-notifications': { addNotificationResponseReceivedListener: callback => { receive = callback; return { remove() {} }; },
        getLastNotificationResponse: () => null },
      '../../hooks/use-planner-data': { usePlannerData: () => ({ database: calendar.database, waitForInitialRead: ready }) },
      '../planner/initial-display-gate': { waitForInitialFrame: () => frame.promise },
      '../../hooks/use-workspace': { useWorkspace: () => workspace },
      './use-local-calendar': { useLocalCalendar: () => calendar },
      './use-calendar-reminders': { useCalendarReminders: () => prefs },
      '../sharing/v2-ui/workspace-data': { useWorkspaceDisplay: () => display },
      '../../platform/storage/calendar-events': {
        subscribeLocalCalendar: () => () => {},
        async readLocalCalendarEventSource(database, range, target) {
          assert.equal(database, calendar.database);
          reads.push(range ?? target);
          if (target) return { events: [old], exceptions: [moved] };
          return { events: [old, upcoming].filter(row => row.startDate >= range.from && row.startDate <= range.through), exceptions: [] };
        },
      },
      '../../platform/notifications/expo-local-notification-gateway': { expoLocalNotificationGateway: {
        hasPermission: async () => true, getScheduledRequests: async () => [...scheduled.values()],
        schedule: async request => { scheduled.set(request.key, request); return request.key; }, cancel: async key => { scheduled.delete(key); },
      } },
    } });
  t.after(() => screen.unmount());
  await screen.flush();
  assert.deepEqual(reads, [], 'the automatic calendar range must yield to the first display');
  const response = { actionIdentifier: 'default', notification: { request: { identifier: 'old-reminder', content: { data: {
    kind: 'calendar-event', scope: 'personal', eventId: 'prior', anchorDate: old.startDate, date: old.startDate,
  } } } } };
  receive(response); receive(response);
  for (let i = 0; i < 12; i++) await screen.flush();
  assert.equal(navigations.length, 1);
  assert.equal(navigations[0].params.calendarDate, '2026-09-14');
  assert.deepEqual(reads, [{ eventId: old.id, anchorDate: old.startDate }]);
  frame.resolve();
  for (let i = 0; i < 12; i++) await screen.flush();
  assert.deepEqual([...scheduled.values()].map(row => row.data.eventId), ['upcoming']);
  assert.deepEqual(reads.slice(1), [{ from: '2026-11-17', through: '2027-01-22' }]);
});

for (const platform of ['ios', 'android']) test(`${platform} replacement reminders navigate once per delivery and never clear a newer tap`, async t => {
  const date = '2026-11-19', timeZone = 'UTC';
  const value = event('rescheduled', date, timeZone);
  let calendarRequests = 0;
  const personal = { snapshot: { events: [value], exceptions: [] }, loading: true, ensureRead() { calendarRequests++; } };
  let planner = null;
  const workspace = { ready: true, userId: null, active: null, group: null };
  const prefs = { settings: { enabled: false, rules: [] } };
  const display = { peek: () => undefined, subscribe: () => () => {} };
  const navigations = [];
  let receive, last, cleared = 0;
  const localRead = Promise.withResolvers(), frame = Promise.withResolvers();
  const waitForInitialRead = () => localRead.promise;
  let frameRequests = 0, enumerations = 0;
  const response = (at, scheduled = true) => ({ actionIdentifier: 'default', notification: { date: Date.parse(at), request: {
    identifier: 'same-occurrence', content: { data: { kind: 'calendar-event', scope: 'personal', eventId: value.id,
      anchorDate: date, date, ...(scheduled ? { __houseworkFireAt: at } : {}) } } } } });
  const first = response('2026-11-19T08:00:00Z');
  last = first;
  const screen = screenHarness('src/features/calendar/calendar-notification-bridge.tsx', { platform, exportName: 'CalendarNotificationBridge',
    effectDependencies: true, effect: fn => fn(), layoutEffect: fn => fn(), mocks: {
      'expo-router': { router: { navigate: value => navigations.push(value.params) } },
      'expo-notifications': {
        addNotificationResponseReceivedListener: callback => { receive = callback; return { remove() {} }; },
        getLastNotificationResponse: () => last,
        clearLastNotificationResponse: () => { last = null; cleared++; },
      },
      '../../hooks/use-planner-data': { usePlannerData: () => ({ snapshot: planner, waitForInitialRead }) },
      '../planner/initial-display-gate': { waitForInitialFrame: () => { frameRequests++; return frame.promise; } },
      '../../hooks/use-workspace': { useWorkspace: () => workspace },
      './use-local-calendar': { useLocalCalendar: () => personal },
      './use-calendar-reminders': { useCalendarReminders: () => prefs },
      '../sharing/v2-ui/workspace-data': { useWorkspaceDisplay: () => display },
      '../../platform/notifications/expo-local-notification-gateway': { expoLocalNotificationGateway: {
        hasPermission: async () => false, getScheduledRequests: async () => { enumerations++; return []; },
      } },
    } });
  t.after(() => screen.unmount());
  await screen.flush();
  assert.equal(calendarRequests, 1, 'a cold tap requests the calendar even before the planner time zone is ready');
  receive({ notification: { request: { content: { data: { kind: 'daily-housework-digest' } } } } });
  assert.equal(calendarRequests, 1);
  receive(first); assert.equal(calendarRequests, 2, 'an incoming tap wakes the deferred calendar read');
  assert.equal(navigations.length, 0); assert.equal(cleared, 0);
  planner = { timeZone }; personal.loading = false; screen.render(); await screen.flush();
  receive(first);
  assert.equal(navigations.length, 1);

  const replacement = response('2026-11-19T09:00:00Z');
  const latest = response('2026-11-19T10:00:00Z', false);
  last = latest;
  receive(replacement);
  receive(replacement);
  assert.equal(last, latest);
  receive(latest);
  receive(latest);
  assert.equal(cleared, 2);
  assert.deepEqual(navigations.map(params => params.calendarDate), [date, date, date]);
  assert.equal(new Set(navigations.map(params => params.calendarJump)).size, 3);
  assert.equal(frameRequests, 0, 'taps navigate while the local planner is still loading');
  assert.equal(enumerations, 0);
  localRead.resolve(); await screen.flush();
  assert.equal(frameRequests, 1);
  assert.equal(enumerations, 0, 'native queue work leaves the first frame available');
  frame.resolve(); await screen.flush();
  assert.equal(enumerations, 1);
});
