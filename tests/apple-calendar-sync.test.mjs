import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from './helpers/sqlite.mjs';
const { initializeLocalDatabase } = await import('../src/platform/storage/repository.ts');
const { readLocalCalendar, saveCalendarEvent, deleteCalendarEvent } = await import(
  '../src/platform/storage/calendar-events.ts'
);
const { createAppleCalendarSync } = await import('../src/platform/apple-calendar/sync.ts');
const { newEventDraft } = await import('../src/domain/calendar/events.ts');
const { googleEventBody } = await import('../src/features/calendar/google-event-mapping.ts');
const { initializePersonalGoogleCalendar } = await import('../src/platform/storage/personal-google-calendar.ts');
const { listPersonalGoogleItems } = await import('../src/platform/storage/personal-google-store.ts');

const day = '2026-12-07',
  clock = () => Date.parse(day + 'T02:00:00Z');
const icloud = { source: 'icloud-account', sourceName: 'iCloud', id: 'private', name: '自分', writable: true };
const google = { ...icloud, source: 'google-account', sourceName: 'Google', id: 'same-name-google' };
function draft(title, extra = {}) {
  return { ...newEventDraft(day, 'Asia/Tokyo'), title, ...extra };
}
async function setup(t) {
  const { database, connection, writes: databaseWrites } = createDatabase();
  t.after(() => connection.close());
  await initializeLocalDatabase(database);
  const events = new Map();
  const calls = [];
  let permissions = true;
  let serial = 0;
  const put = (id, value, calendar = icloud, marker = '') => {
    const previous = events.get(id);
    const e = {
      item: id,
      external: 'external-' + id,
      marker,
      source: calendar.source,
      calendar: calendar.id,
      writable: calendar.writable,
      body: googleEventBody(value),
      zone: 'Asia/Tokyo',
      version: String(++serial),
      cancelled: false,
      ...(previous ? { marker: previous.marker } : {}),
    };
    events.set(id, e);
    return e;
  };
  const gateway = {
    async requestAccess() {
      return permissions;
    },
    async listCalendars() {
      if (!permissions) throw Error('permission');
      return [icloud, google];
    },
    async readPage(source, calendar, from, to) {
      if (!permissions) throw Error('permission');
      return {
        events: [...events.values()].filter(
          (e) => e.source === source && e.calendar === calendar && clock() >= from && clock() < to
        ),
        next: -1,
      };
    },
    async resolve(source, calendar, item) {
      const e = events.get(item);
      return e?.source === source && e.calendar === calendar ? e : null;
    },
    async writeEvent(source, calendar, item, external, version, marker, body) {
      if (!permissions) throw Error('permission');
      assert.equal(source, icloud.source);
      assert.equal(calendar, icloud.id);
      const id = item || 'created-' + ++serial;
      if (item) assert.equal(events.get(item)?.version, version);
      calls.push({ id, body });
      if (!body) {
        events.delete(id);
        return { removed: true };
      }
      const e = {
        item: id,
        external: external || 'external-' + id,
        source,
        calendar,
        marker,
        version: String(++serial),
        zone: 'Asia/Tokyo',
        writable: true,
        cancelled: false,
        body: JSON.parse(body),
      };
      events.set(id, e);
      return e;
    },
  };
  const runtime = () => createAppleCalendarSync(database, gateway, async () => 'local', clock);
  const sync = runtime();
  return {
    database,
    connection,
    databaseWrites,
    events,
    calls,
    put,
    gateway,
    runtime,
    sync,
    deny() {
      permissions = false;
    },
    enable() {
      permissions = true;
    },
    async visible() {
      return (await readLocalCalendar(database)).events;
    },
  };
}

test('personal calendar editor synchronizes two distinct same-title events through the explicitly selected source and resumes after restart', async (t) => {
  const h = await setup(t);
  h.put('from-apple', draft('同じ名前'));
  h.put('not-selected', draft('別のアカウント'), google);
  const local = await saveCalendarEvent(h.database, { expectedRevision: 0, value: draft('同じ名前') });
  assert.deepEqual(await h.sync.prepare(), [icloud]);
  await h.sync.configure([icloud], icloud.id);
  await h.sync.sync();
  const rows = await h.visible();
  assert.equal(rows.length, 2);
  assert.equal(h.calls.length, 1);
  const imported = rows.find((row) => row.id !== local);
  assert.equal(imported.title, '同じ名前');
  await saveCalendarEvent(h.database, { id: imported.id, expectedRevision: imported.revision, value: draft('LiFlowから編集') });
  await h.runtime().sync();
  assert.equal(h.events.get('from-apple').body.summary, 'LiFlowから編集');
  h.put('from-apple', draft('Appleから編集', { allDay: true, recurrence: 'weekly' }));
  h.sync.requestRecent();
  await h.sync.sync();
  const edited = (await h.visible()).find((x) => x.id === imported.id);
  assert.equal(edited.title, 'Appleから編集');
  assert.equal(edited.recurrence, 'weekly');
  assert.equal(edited.untilDate, null);
  h.deny();
  await assert.rejects(h.sync.sync(), /permission/);
  assert.equal((await h.visible()).length, 2);
  h.enable();
  await deleteCalendarEvent(h.database, { id: edited.id, expectedRevision: edited.revision });
  await h.sync.sync();
  assert.equal(h.events.has('from-apple'), false);
  await h.sync.configure([], null);
  assert.deepEqual(
    (await h.visible()).map((x) => x.id),
    [local]
  );
});

test('concurrent edits keep both versions for an explicit decision and an empty window never deletes a retained item', async (t) => {
  const h = await setup(t);
  h.put('first', draft('最初'));
  await h.sync.configure([icloud], icloud.id);
  await h.sync.sync();
  const local = (await h.visible())[0];
  await saveCalendarEvent(h.database, { id: local.id, expectedRevision: local.revision, value: draft('端末で編集') });
  h.put('first', draft('Appleで編集'));
  h.sync.requestRecent();
  await h.sync.sync();
  assert.equal((await h.visible())[0].title, '端末で編集');
  assert.equal(h.events.get('first').body.summary, 'Appleで編集');
  assert.equal((await h.sync.conflicts()).length, 1);
  await h.sync.acceptApple(local.id);
  assert.equal((await h.visible())[0].title, 'Appleで編集');
  h.events.delete('first');
  h.sync.requestRecent();
  await h.sync.sync();
  assert.equal((await h.visible())[0].title, 'Appleで編集');
  assert.equal(h.calls.length, 0);
});

test('Google discovery does not acquire Apple imports or reservations and Apple does not acquire existing Google links', async (t) => {
  const h = await setup(t);
  await initializePersonalGoogleCalendar(h.database);
  const local = await saveCalendarEvent(h.database, { expectedRevision: 0, value: draft('Googleで管理') });
  h.connection
    .prepare("INSERT INTO calendar_google_links(subject,calendar_id,google_id,event_id) VALUES('g','gc','gid',?)")
    .run(local);
  h.put('apple', draft('Appleで管理'));
  await h.sync.configure([icloud], icloud.id);
  await h.sync.sync();
  const work = await listPersonalGoogleItems(h.database, {
    subject: 'g',
    calendars: [{ id: 'gc', accessRole: 'owner' }],
    targetCalendarId: 'gc',
  });
  assert.ok(work.every((item) => item.eventId === local));
  assert.equal(h.calls.length, 0);
  assert.equal(h.connection.prepare('SELECT count(*) AS n FROM calendar_apple_links').get().n, 1);
});

test('only a confirmed cancellation or an explicit missing-item confirmation deletes a local appointment', async (t) => {
  const h = await setup(t);
  h.put('a', draft('予定A'));
  h.put('b', draft('予定B'));
  await h.sync.configure([icloud], icloud.id);
  await h.sync.sync();
  const b = (await h.visible()).find((e) => e.title === '予定B');
  h.events.get('a').cancelled = true;
  h.events.delete('b');
  h.sync.requestRecent();
  await h.sync.sync();
  assert.deepEqual(
    (await h.visible()).map((e) => e.title),
    ['予定B']
  );
  assert.equal((await h.sync.conflicts())[0].event_id, b.id);
  h.deny();
  const resolve = h.gateway.resolve;
  h.gateway.resolve = async () => {
    throw Error('permission');
  };
  await assert.rejects(h.sync.confirmMissing(b.id), /permission/);
  assert.equal((await h.visible()).length, 1);
  h.enable();
  h.gateway.resolve = resolve;
  await h.sync.confirmMissing(b.id);
  assert.equal((await h.visible()).length, 0);
});

test('read-only iCloud selections remain view-only through the normal event editor', async (t) => {
  const h = await setup(t);
  const cal = { ...icloud, id: 'readonly', writable: false };
  h.gateway.listCalendars = async () => [cal];
  h.put('r', draft('閲覧'), cal);
  await assert.rejects(h.sync.configure([cal], cal.id));
  await h.sync.configure([cal], null);
  await h.sync.sync();
  const event = (await h.visible())[0];
  assert.equal(event.readOnly, true);
  await assert.rejects(
    saveCalendarEvent(h.database, { id: event.id, expectedRevision: event.revision, value: draft('変更') }),
    /Appleカレンダー/
  );
  assert.equal(h.calls.length, 0);
});

test('a weekly series and one moved occurrence synchronize through the selected original slot', async (t) => {
  const h = await setup(t);
  const value = draft('毎週', { recurrence: 'weekly', allDay: true });
  h.put('series', value);
  await h.sync.configure([icloud], icloud.id);
  await h.sync.sync();
  const local = (await h.visible())[0];
  const anchor = '2026-12-14',
    override = draft('今回だけ変更', { startDate: '2026-12-15', endDate: '2026-12-15', allDay: true });
  const occurrence = {
    ...h.events.get('series'),
    body: googleEventBody({ ...value, startDate: anchor, endDate: anchor }, true),
  };
  h.gateway.resolveOccurrence = async (source, cal, item, external, original) => {
    assert.equal(original, anchor);
    return occurrence;
  };
  const changed = [];
  h.gateway.writeOccurrence = async (source, cal, item, external, original, expected, version, body) => {
    changed.push(original);
    Object.assign(occurrence, { item: 'one', external: 'one-id', body: JSON.parse(body), version: 'detached-2' });
    return occurrence;
  };
  await saveCalendarEvent(h.database, {
    id: local.id,
    expectedRevision: local.revision,
    scope: 'one',
    anchorDate: anchor,
    expectedExceptionRevision: 0,
    value: override,
  });
  await h.sync.sync();
  assert.deepEqual(changed, [anchor]);
  assert.equal(occurrence.body.start.date, '2026-12-15');
  assert.equal(h.events.get('series').body.recurrence[0], 'RRULE:FREQ=WEEKLY;INTERVAL=1');
  occurrence.body.summary = 'Appleで再編集';
  occurrence.version = 'detached-3';
  h.gateway.readPage = async () => ({
    events: [h.events.get('series'), { ...occurrence, parent: 'series', anchor }], next: -1,
  });
  h.sync.requestRecent();
  await h.sync.sync();
  assert.equal((await readLocalCalendar(h.database)).exceptions[0].override.title, 'Appleで再編集');
  assert.deepEqual(changed, [anchor]);
});

async function competingOccurrence(t, { remove = false, moved = false } = {}) {
  const h = await setup(t);
  const master = h.put('series', draft('毎週', { recurrence: 'weekly', allDay: true }));
  await h.sync.configure([icloud], icloud.id);
  await h.sync.sync();
  const local = (await h.visible())[0];
  const anchor = '2026-12-14';
  const change = (title) => draft(title, { startDate: anchor, endDate: anchor, allDay: true });
  const input = { id: local.id, expectedRevision: local.revision, anchorDate: anchor };
  const edit = (title, expectedExceptionRevision) => saveCalendarEvent(h.database, {
    ...input, scope: 'one', expectedExceptionRevision, value: change(title),
  });
  if (remove) await deleteCalendarEvent(h.database, input);
  else await edit('端末の変更', 0);
  const movedDate = moved ? '2026-12-28' : anchor;
  const remote = {
    ...master, parent: master.item, item: 'detached', external: 'detached-external', anchor, version: 'other-1',
    body: googleEventBody({ ...change('Appleの変更'), startDate: movedDate, endDate: movedDate }, true),
  };
  const writes = [], lookups = [];
  h.gateway.readPage = async () => ({ events: [master, remote], next: -1 });
  h.gateway.resolveOccurrence = async (source, calendar, item, external, original, expected) => {
    assert.deepEqual([source, calendar, item, external, original], [master.source, master.calendar, master.item, master.external, anchor]);
    lookups.push(expected);
    if (moved && remote.version === 'other-1' && expected !== Date.parse(movedDate + 'T12:00:00Z')) return null;
    return remote;
  };
  h.gateway.writeOccurrence = async (source, calendar, item, external, original, expected, version, body) => {
    assert.deepEqual([item, original, version], [master.item, anchor, remote.version]);
    if (moved) assert.equal(expected, Date.parse(movedDate + 'T12:00:00Z'));
    writes.push(body);
    if (!body) return { removed: true };
    Object.assign(remote, { body: JSON.parse(body), version: 'saved' });
    return remote;
  };
  h.sync.requestRecent();
  await h.sync.sync();
  const exception = async () => (await readLocalCalendar(h.database)).exceptions.find((row) => row.anchorDate === anchor);
  return { ...h, remote, local, anchor, writes, lookups, edit, exception };
}

test('first simultaneous edits of one Apple occurrence survive sync and can be resolved in either direction from Settings', async (t) => {
  const { screenHarness } = await import('./helpers/screen-harness.mjs');
  for (const chooseLocal of [false, true]) {
    const h = await competingOccurrence(t, { moved: true });
    assert.equal((await h.exception()).override.title, '端末の変更');
    assert.equal(h.remote.body.summary, 'Appleの変更');
    assert.equal(h.writes.length, 0);
    const runtime = h.runtime();
    h.databaseWrites.length = 0;
    await runtime.sync();
    assert.equal(h.databaseWrites.filter(({ sql }) => /UPDATE calendar_apple_links/.test(sql)).length, 0);
    assert.equal(h.lookups.length, 0);
    assert.deepEqual((await runtime.conflicts()).map((row) => row.anchor), [h.anchor]);
    const screen = screenHarness('src/features/calendar/apple-calendar-settings.tsx', {
      platform: 'ios',
      exportName: 'AppleCalendarSettings',
      props: { database: h.database },
      effect: (fn) => fn(),
      effectDependencies: true,
      mocks: { '../../platform/apple-calendar/runtime': { appleCalendarRuntime: () => runtime } },
    });
    t.after(() => screen.unmount());
    const flush = async () => {
      await new Promise((resolve) => setImmediate(resolve));
      await screen.flush();
    };
    await flush();
    assert.match(screen.text(), /2026-12-14/);
    await screen.press(chooseLocal ? 'LiFlow側の内容を使う' : 'Apple側の内容を使う');
    await flush();
    await runtime.sync();
    await runtime.sync();
    const title = chooseLocal ? '端末の変更' : 'Appleの変更';
    assert.equal((await h.exception()).override.title, title);
    assert.equal((await h.exception()).override.startDate, chooseLocal ? h.anchor : '2026-12-28');
    assert.equal(h.remote.body.summary, title);
    assert.equal(h.writes.length, Number(chooseLocal));
    assert.deepEqual(await runtime.conflicts(), []);
    assert.equal((await h.visible())[0].title, '毎週');
    assert.equal(h.calls.length, 0);
  }
});

test('a locally cancelled Apple occurrence stays cancelled until the competing Apple edit is explicitly accepted', async (t) => {
  const h = await competingOccurrence(t, { remove: true });
  assert.equal((await h.exception()).override, null);
  assert.equal(h.writes.length, 0);
  await h.sync.acceptApple(h.local.id, h.anchor);
  assert.equal((await h.exception()).override.title, 'Appleの変更');
  assert.deepEqual(await h.sync.conflicts(), []);
});

test('an edit made during Apple conflict resolution invalidates the pending decision', async (t) => {
  const h = await competingOccurrence(t);
  const resolve = h.gateway.resolveOccurrence;
  h.gateway.resolveOccurrence = async (...args) => {
    await h.edit('選択後の編集', 1);
    return resolve(...args);
  };
  await assert.rejects(h.sync.acceptApple(h.local.id, h.anchor), /予定が変わりました/);
  assert.equal((await h.exception()).override.title, '選択後の編集');
  assert.equal(h.remote.body.summary, 'Appleの変更');
  assert.equal((await h.sync.conflicts()).length, 1);
});

test('a series edit during the Apple occurrence lookup defers the stale write until the next pass', async (t) => {
  const h = await competingOccurrence(t);
  await h.sync.preferLocal(h.local.id, h.anchor);
  const resolve = h.gateway.resolveOccurrence;
  h.gateway.resolveOccurrence = async (...args) => {
    h.gateway.resolveOccurrence = resolve;
    await saveCalendarEvent(h.database, {
      id: h.local.id, expectedRevision: h.local.revision, value: draft('新しい毎週', { recurrence: 'weekly', allDay: true }),
    });
    return resolve(...args);
  };
  await h.sync.sync();
  assert.equal(h.writes.length, 0);
  await h.sync.sync();
  assert.equal(h.writes.length, 1);
  assert.equal(h.remote.body.summary, '端末の変更');
});

test('shared opt-in exports a confirmed group item once and never imports its Apple edits into personal or shared storage', async (t) => {
  const h = await setup(t);
  const { createAppleSharedExport } = await import('../src/platform/apple-calendar/shared.ts');
  const rows = [
    { sourceId: 'group-appointment', revision: '1', value: draft('家族の予定') },
    { sourceId: 'pending', revision: 'x', value: null, blocked: 'receipt' },
  ];
  let reads = 0;
  const shared = createAppleSharedExport(
    {
      owner: 'qa',
      group: 'qa-group',
      local: (work) => work(h.database),
      assertAccess: async () => {},
      readItems: async () => {
        reads++;
        return rows;
      },
    },
    h.gateway
  );
  await shared.sync();
  assert.equal(reads, 0);
  await assert.rejects(shared.configure(google));
  await shared.configure(icloud);
  await shared.sync();
  assert.equal(h.calls.length, 1);
  const created = [...h.events.values()][0];
  assert.equal(created.body.summary, '家族の予定');
  h.put(created.item, draft('Apple側で編集'));
  await shared.sync();
  assert.equal(rows[0].value.title, '家族の予定');
  assert.equal(h.calls.length, 1);
  await h.sync.configure([icloud], icloud.id);
  await h.sync.sync();
  assert.deepEqual(await h.visible(), []);
  rows[0] = { ...rows[0], value: draft('グループで編集'), revision: '2' };
  await shared.sync();
  assert.equal(h.events.get(created.item).body.summary, 'グループで編集');
  const savedGroup = await shared.readControl();
  h.connection.prepare('UPDATE apple_group_target SET value=? WHERE singleton=1').run(JSON.stringify({ ...savedGroup, target: google }));
  assert.equal((await shared.readControl()).target, null);
  await shared.sync();
  assert.equal(h.calls.length, 2);
  await shared.configure(null);
  rows[0] = { ...rows[0], revision: '3', value: null };
  await shared.sync();
  assert.equal(h.events.size, 1);
});

test('the Apple picker rejects other CalDAV providers and ambiguous iCloud source IDs', async (t) => {
  const h = await setup(t);
  const school = { ...google, sourceName: 'Gmail', name: '学校' };
  const holidays = { ...school, id: 'holidays', name: '祝日', writable: false };
  const nested = { ...icloud, id: 'school-calendar', name: '学校' };
  const namedGoogle = { ...icloud, id: 'google-name', name: 'Google', writable: false };
  const unknown = ['Google', 'Google Workspace', 'G Suite', 'googlemail.com', 'test@gmail.com', '学校', 'iCloud (仕事)']
    .map((sourceName) => ({ ...google, source: sourceName, id: sourceName, sourceName }));
  let list = [school, holidays, ...unknown, icloud, nested, namedGoogle];
  h.gateway.listCalendars = async () => list;
  assert.deepEqual(await h.sync.prepare(), [icloud, nested, namedGoogle]);
  for (const cal of [school, holidays, ...unknown]) await assert.rejects(h.sync.configure([cal], null));
  await h.sync.configure([icloud], null);
  list = [...list, { ...icloud, source: 'other-source', sourceName: '  ICLOUD  ', id: 'other-cal' }];
  assert.deepEqual(await h.sync.prepare(), []);
  assert.ok(await h.sync.connectionIssue(await h.sync.readControl()));
  await assert.rejects(h.sync.sync());
  assert.deepEqual(h.calls, []);
  list = [icloud];
  assert.deepEqual(await h.sync.prepare(), [icloud]);
  assert.equal(await h.sync.connectionIssue(await h.sync.readControl()), '');
});

test('a build 209 mixed selection keeps iCloud events and releases a Gmail write target for regular Google sync', async (t) => {
  const h = await setup(t);
  const gmail = { ...google, sourceName: 'Gmail' };
  h.put('real-icloud', draft('iCloudの予定'));
  h.put('not-icloud', draft('Gmailの予定'), gmail);
  await h.sync.configure([icloud], null);
  await h.sync.sync();
  const before = await h.sync.readControl();
  const stale = { ...before, target: gmail.id, selected: [gmail, icloud], calendarIndex: 1, offset: 96 };
  h.connection.prepare('UPDATE calendar_apple_control SET value=? WHERE owner=?').run(JSON.stringify(stale), stale.owner);
  const migrated = await h.runtime().readControl();
  assert.deepEqual(migrated.selected, [icloud]);
  assert.equal(migrated.target, null);
  assert.equal(migrated.offset, 0);
  assert.equal(migrated.calendarIndex, 0);
  await initializePersonalGoogleCalendar(h.database);
  const gc = {
    subject: 'g', enabled: true, selectedCalendarIds: ['gc'], targetCalendarId: 'gc',
    calendars: [{ id: 'gc', accessRole: 'owner' }],
  };
  const fresh = await saveCalendarEvent(h.database, { expectedRevision: 0, value: draft('新規Google予定') });
  assert.deepEqual((await listPersonalGoogleItems(h.database, gc)).map((item) => item.eventId), [fresh]);
  await h.runtime().sync();
  assert.equal(h.calls.length, 0);
  assert.deepEqual((await h.visible()).map((event) => event.title).sort(), ['iCloudの予定', '新規Google予定'].sort());
});

test('the iOS account connection control asks for access on selection and applies the chosen source and destination', async (t) => {
  const h = await setup(t);
  let grants = 0;
  h.gateway.requestAccess = async () => {
    grants++;
    return true;
  };
  const { screenHarness } = await import('./helpers/screen-harness.mjs');
  const screen = screenHarness('src/features/calendar/apple-calendar-settings.tsx', {
    platform: 'ios',
    exportName: 'AppleCalendarSettings',
    props: { database: h.database },
    mocks: { '../../platform/apple-calendar/runtime': { appleCalendarRuntime: () => h.sync } },
  });
  t.after(() => screen.unmount());
  const flush = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    await screen.flush();
  };
  h.gateway.listCalendars = async () => [icloud, { ...google, sourceName: 'Gmail', name: '学校' }];
  assert.equal(grants, 0);
  await screen.press('iCloudのカレンダーを選ぶ');
  await flush();
  assert.equal(grants, 1);
  assert.equal(screen.nodes().some((x) => x.props.accessibilityRole === 'checkbox' && x.props.accessibilityLabel === '学校'), false);
  const check = () =>
    screen.nodes().filter((x) => x.props.accessibilityRole === 'checkbox' && x.props.accessibilityLabel === '自分');
  check()[0].props.onPress();
  await flush();
  check().at(-1).props.onPress();
  await flush();
  await screen.press('選んだカレンダーを接続');
  await flush();
  const c = await h.sync.readControl();
  assert.deepEqual(
    c.selected.map((v) => v.source),
    [icloud.source]
  );
  assert.equal(c.target, icloud.id);
});

test('a selected Apple output owns a fresh local appointment while existing Google links keep their route', async (t) => {
  const h = await setup(t);
  await initializePersonalGoogleCalendar(h.database);
  const gc = {
    subject: 'g',
    enabled: true,
    ownerUid: null,
    targetCalendarId: 'gc',
    calendars: [{ id: 'gc', accessRole: 'owner' }],
  };
  h.connection
    .prepare('INSERT OR REPLACE INTO calendar_google_control(singleton,control_json) VALUES(1,?)')
    .run(JSON.stringify(gc));
  const local = await saveCalendarEvent(h.database, { expectedRevision: 0, value: draft('新規') });
  await h.sync.configure([icloud], icloud.id);
  assert.deepEqual(await listPersonalGoogleItems(h.database, gc), []);
  await h.sync.sync();
  assert.equal(h.calls.length, 1);
  assert.equal(h.connection.prepare('SELECT event_id FROM calendar_apple_links').get().event_id, local);
});

test('an EventKit identifier rollover can rebind by a unique external identifier and never merges a same-title event', async (t) => {
  const h = await setup(t);
  h.put('old', draft('同名'));
  await h.sync.configure([icloud], null);
  await h.sync.sync();
  const original = (await h.visible())[0];
  const old = h.events.get('old');
  h.events.delete('old');
  h.events.set('changed', { ...old, item: 'changed', version: 'changed', body: googleEventBody(draft('移動後')) });
  const plain = h.gateway.resolve;
  h.gateway.resolve = async (s, c, i, e) =>
    (await plain(s, c, i, e)) ??
    [...h.events.values()].find((x) => x.source === s && x.calendar === c && x.external === e) ??
    null;
  h.put('other', draft('同名'));
  h.sync.requestRecent();
  await h.sync.sync();
  const rows = await h.visible();
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.id === original.id).title, '移動後');
});

test('a provider-only repeat rule retains one read-only series with verified occurrence dates', async (t) => {
  const h = await setup(t);
  const master = h.put('series', draft('全4回', { recurrence: 'weekly', allDay: true }));
  master.body.recurrence = ['RRULE:FREQ=WEEKLY;COUNT=4'];
  const occurrence = {
    ...master,
    parent: master.item,
    anchor: '2026-12-14',
    expanded: true,
    body: googleEventBody(draft('全4回', { startDate: '2026-12-14', endDate: '2026-12-14', allDay: true }), true),
  };
  h.gateway.readPage = async () => ({ events: [master, occurrence], next: -1 });
  await h.sync.configure([icloud], null);
  await h.sync.sync();
  const result = await readLocalCalendar(h.database);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].readOnly, true);
  assert.equal(result.exceptions[0].anchorDate, '2026-12-14');
  assert.equal(result.exceptions[0].detached, true);
});

test('a missing Apple event can be retained locally and a later reappearance never overwrites that choice', async (t) => {
  const h = await setup(t);
  h.put('lost', draft('残す'));
  await h.sync.configure([icloud], icloud.id);
  await h.sync.sync();
  const event = (await h.visible())[0];
  h.events.delete('lost');
  h.sync.requestRecent();
  await h.sync.sync();
  await h.sync.keepLocalOnly(event.id);
  await saveCalendarEvent(h.database, { id: event.id, expectedRevision: event.revision, value: draft('手元で変更') });
  h.put('lost', draft('Apple側で復旧'));
  h.sync.requestRecent();
  await h.sync.sync();
  assert.equal((await h.visible())[0].title, '手元で変更');
  assert.equal(h.calls.length, 0);
});

test('long all-day appointments retain their actual exclusive end and are visible beyond the editor maximum', async (t) => {
  const h = await setup(t);
  const remote = h.put('long', draft('長い予定', { allDay: true }));
  remote.body.start = { date: '2024-01-01' };
  remote.body.end = { date: '2027-01-01' };
  await h.sync.configure([icloud], null);
  await h.sync.sync();
  const result = await readLocalCalendar(h.database, { from: '2026-12-07', through: '2026-12-08' });
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].startDate, '2024-01-01');
  assert.equal(result.events[0].endDate, '2026-12-31');
  assert.equal(result.events[0].readOnly, true);
});
test('foreground and EventKit notifications schedule the current window after display and never grant access in the background', async (t) => {
  const h = await setup(t);
  await h.sync.configure([icloud], null);
  const { screenHarness } = await import('./helpers/screen-harness.mjs');
  let signal, foreground, ready;
  const pending = new Promise((resolve) => {
    ready = resolve;
  });
  const state = {
    currentState: 'active',
    addEventListener: (name, fn) => {
      foreground = fn;
      return { remove() {} };
    },
  };
  const calls = [];
  const runtime = {
    readControl: () => h.sync.readControl(),
    requestRecent() {
      calls.push('recent');
    },
    sync: async () => {
      calls.push('sync');
      return { more: false };
    },
  };
  const screen = screenHarness('tests/fixtures/apple-calendar-observer.tsx', {
    props: { database: h.database, ready: () => pending },
    platform: 'ios',
    effectDependencies: true,
    effect: (fn) => fn(),
    mocks: {
      'react-native': { Text: 'Text', AppState: state, Platform: { OS: 'ios' } },
      '../../platform/apple-calendar/runtime': {
        appleCalendarRuntime: () => runtime,
        observeAppleCalendar: (fn) => {
          signal = fn;
          return { remove() {} };
        },
      },
      '../planner/initial-display-gate': { waitForInitialFrame: async () => {} },
    },
  });
  t.after(() => screen.unmount());
  const pause = () => new Promise((r) => setTimeout(r, 520));
  assert.match(screen.text(), /予定を操作できます/);
  await pause();
  assert.deepEqual(calls, []);
  ready();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(calls, ['recent', 'sync']);
  signal();
  signal();
  await pause();
  assert.deepEqual(calls, ['recent', 'sync', 'recent', 'sync']);
  state.currentState = 'background';
  foreground('background');
  signal();
  await pause();
  assert.equal(calls.length, 4);
  state.currentState = 'active';
  foreground('active');
  await pause();
  assert.equal(calls.length, 6);
});
