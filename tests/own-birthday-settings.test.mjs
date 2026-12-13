import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from './helpers/sqlite.mjs';
import { screenHarness } from './helpers/screen-harness.mjs';
import { newEventDraft, projectCalendarEvents } from '../src/features/calendar/events.ts';
import { calendarSlotDraft } from '../src/features/calendar/direct-actions.ts';
import { registerSharedRepositoryAdapter } from '../src/platform/storage/shared-repository-adapter.ts';
const { initializeLocalDatabase } = await import('../src/platform/storage/repository.ts');
const { OWN_BIRTHDAY_EVENT_ID, deleteCalendarEvent, readLocalCalendar, saveCalendarEvent, saveOwnBirthday } = await import('../src/platform/storage/calendar-events.ts');

async function fixture(t) { const h = createDatabase(); t.after(() => h.connection.close()); await initializeLocalDatabase(h.database); return h; }
const flush = async ui => { for (let i = 0; i < 15; i++) await ui.flush(); };
test('own birthday date replaces one annual nonblocking event while preserving other birthdays', async t => {
  const h = await fixture(t);
  const other = { ...newEventDraft('2001-04-02', 'Asia/Tokyo', true), title: '友人の誕生日', notes: '残すメモ' };
  const otherId = await saveCalendarEvent(h.database, { value: other, expectedRevision: 0 });
  await saveOwnBirthday(h.database, { date: '2000-02-29', timeZone: 'Asia/Tokyo', expectedRevision: 0 });
  await saveOwnBirthday(h.database, { date: '2000-03-01', timeZone: 'Asia/Tokyo', expectedRevision: 1 });
  const saved = await readLocalCalendar(h.database); const own = saved.events.find(row => row.id === OWN_BIRTHDAY_EVENT_ID);
  assert.equal(saved.events.length, 2); assert.deepEqual(saved.events.find(row => row.id === otherId), { ...other, id: otherId, revision: 1 });
  assert.equal(own.startDate, '2000-03-01'); assert.equal(own.revision, 2); assert.equal(own.title, '誕生日');
  assert.equal(own.allDay, true); assert.equal(own.birthday, true); assert.equal(own.recurrence, 'yearly'); assert.equal(own.notes, '');
  assert.equal(projectCalendarEvents([own], [], '2027-03-01', '2027-03-01').length, 1);
  await assert.rejects(saveOwnBirthday(h.database, { date: '2000-05-01', timeZone: 'Asia/Tokyo', expectedRevision: 1 }), /別の画面/);
});
test('own birthday registration rejects concurrent copies and restores a cleared date without resetting revisions', async t => {
  const h = await fixture(t); const input = { date: '2000-02-29', timeZone: 'Asia/Tokyo', expectedRevision: 0 };
  const result = await Promise.allSettled([saveOwnBirthday(h.database, input), saveOwnBirthday(h.database, input)]);
  assert.equal(result.filter(row => row.status === 'fulfilled').length, 1);
  await deleteCalendarEvent(h.database, { id: OWN_BIRTHDAY_EVENT_ID, expectedRevision: 1 });
  await assert.rejects(saveCalendarEvent(h.database, { id: OWN_BIRTHDAY_EVENT_ID, expectedRevision: 0, value: { ...newEventDraft(input.date, input.timeZone, true), title: '一般予定からの復活' } }), /別の画面/);
  await saveOwnBirthday(h.database, input);
  const saved = (await readLocalCalendar(h.database)).events;
  assert.equal(saved.length, 1); assert.equal(saved[0].id, OWN_BIRTHDAY_EVENT_ID); assert.equal(saved[0].revision, 3);
  const stop = registerSharedRepositoryAdapter(h.database, { groupId: 'group', userId: 'owner', readSnapshot() {}, mutate() {} });
  t.after(stop); await assert.rejects(saveOwnBirthday(h.database, { ...input, expectedRevision: 3 }), /個人/);
});
for (const platform of ['ios', 'android']) test(`${platform} own birthday settings save only the committed date and expose no other peoples inputs`, async t => {
  const h = await fixture(t); let snapshot = await readLocalCalendar(h.database); let nativePicker;
  const local = { database: h.database, snapshot, loading: false, error: null, refresh: async () => {
    snapshot = await readLocalCalendar(h.database);
    local.snapshot = snapshot;
  } };
  const ui = screenHarness('src/features/calendar/birthday-settings.tsx', { exportName: 'BirthdaySettings', platform,
    layoutEffect: fn => fn(), effectDependencies: true, props: { database: h.database, today: '2026-11-09', timeZone: 'Asia/Tokyo' },
    datePicker: value => { nativePicker = value; }, mocks: { './use-local-calendar': { useLocalCalendar: () => local } } });
  t.after(() => ui.unmount());
  assert.equal(ui.nodes().some(row => row.type === 'TextInput'), false);
  await ui.press('自分の誕生日を選択');
  if (platform === 'ios') {
    const finish = ui.nodes().find(row => row.props.accessibilityLabel === '自分の誕生日の選択を完了').props.onPress;
    ui.nodes().find(row => row.type === 'DateTimePicker').props.onValueChange({}, new Date('2000-02-29T12:00:00Z'));
    assert.equal((await readLocalCalendar(h.database)).events.length, 0);
    finish();
  } else nativePicker.onValueChange({}, new Date('2000-02-29T12:00:00Z'));
  await flush(ui); assert.equal((await readLocalCalendar(h.database)).events[0].startDate, '2000-02-29');
  await ui.press('自分の誕生日を選択');
  if (platform === 'ios') await ui.press('日時選択を閉じる');
  else nativePicker.onValueChange({ type: 'dismissed' }, undefined);
  await flush(ui); assert.equal((await readLocalCalendar(h.database)).events[0].revision, 1);
});
test('calendar birthday classification registers another persons named annual event without changing the settings date', async t => {
  const h = await fixture(t); await saveOwnBirthday(h.database, { date: '2000-02-29', timeZone: 'Asia/Tokyo', expectedRevision: 0 });
  const local = { database: h.database, snapshot: await readLocalCalendar(h.database), loading: false, error: null, refresh: async () => {} };
  const ui = screenHarness('src/features/calendar/calendar-editor.tsx', { exportName: 'CalendarEditor',
    props: { initial: { eventId: null, revision: 0, exceptionRevision: 0, anchorDate: null, scope: 'series', value: newEventDraft('2026-04-02', 'Asia/Tokyo') }, local, onClose() {}, onSaved() {} } });
  t.after(() => ui.unmount()); await ui.change('予定名', '友人の誕生日'); await ui.press('分類を選択'); await ui.press('誕生日の分類を選択');
  await ui.press('予定を保存'); await flush(ui);
  const rows = (await readLocalCalendar(h.database)).events;
  assert.equal(rows.length, 2); const other = rows.find(row => row.id !== OWN_BIRTHDAY_EVENT_ID);
  assert.equal(other.title, '友人の誕生日'); assert.equal(other.birthday, true); assert.equal(other.allDay, true); assert.equal(other.recurrence, 'yearly');
  assert.equal(rows.find(row => row.id === OWN_BIRTHDAY_EVENT_ID).startDate, '2000-02-29');
});

async function appointmentEditor(t, platform, initial, binding = {}) {
  const { database } = await fixture(t);
  const local = { database, snapshot: await readLocalCalendar(database), ...binding,
    refresh: async () => { local.snapshot = await readLocalCalendar(database); } };
  const ui = screenHarness('src/features/calendar/calendar-editor.tsx', { exportName: 'CalendarEditor', platform,
    props: { initial, local, onClose() {}, onSaved() {} } });
  t.after(() => ui.unmount());
  const choose = async name => { await ui.press('分類を選択'); await ui.press(`${name}の分類を選択`); };
  const toggle = async label => {
    const box = ui.nodes().find(row => row.props.accessibilityRole === 'checkbox' && row.props.accessibilityLabel === label);
    assert.ok(box && !box.props.disabled, label);
    box.props.onPress(); await ui.flush();
  };
  const save = async () => {
    assert.equal((await readLocalCalendar(database)).events.length, 0);
    await ui.press('予定を保存'); await flush(ui);
    const { events } = await readLocalCalendar(database);
    assert.equal(events.length, 1);
    const { id, revision, ...value } = events[0];
    assert.ok(id); assert.equal(revision, 1);
    return value;
  };
  return { ui, choose, toggle, save, database };
}

for (const platform of ['ios', 'android']) test(`${platform} correcting a birthday category saves the original timed one-off appointment`, async t => {
  const initial = calendarSlotDraft('2026-04-02', 815, 'Asia/Tokyo');
  const { ui, choose, save } = await appointmentEditor(t, platform, initial);
  await ui.change('予定名', '通院'); await choose('誕生日'); await choose('私用');
  assert.deepEqual(await save(), { ...initial.value, title: '通院', categoryId: 'personal' });
  assert.equal(ui.button('開始を選択').props.accessibilityValue.text, '13:35');
  assert.equal(ui.button('繰り返しを選択').props.accessibilityValue.text, '繰り返さない');
});

test('birthday correction keeps manual weekly rules, overnight duration and edits made in birthday mode', async t => {
  const initial = calendarSlotDraft('2026-04-02', 815, 'Asia/Tokyo');
  const { ui, choose, toggle, save } = await appointmentEditor(t, 'ios', initial);
  const pick = async (label, date) => {
    await ui.press(`${label}を選択`);
    ui.nodes().find(row => row.type === 'DateTimePicker').props.onValueChange({}, new Date(date));
    await ui.press(`${label}の選択を完了`);
  };
  await pick('開始', '2026-04-02T23:30:00Z');
  await ui.press('繰り返しを選択');
  ui.nodes().find(row => row.type === 'NativePicker').props.onValueChange('weekly');
  await ui.press('繰り返しの選択を完了'); await toggle('繰り返しに終了日を設定');
  await choose('誕生日'); await choose('誕生日');
  await pick('誕生日', '2026-04-09T12:00:00Z');
  await ui.change('予定名', '移動'); await ui.change('予定のメモ', '乗り換えあり');
  await choose('仕事');
  assert.deepEqual(await save(), { ...initial.value, title: '移動', notes: '乗り換えあり', categoryId: 'work',
    startDate: '2026-04-09', endDate: '2026-04-10', startMinute: 1410, endMinute: 30, recurrence: 'weekly', untilDate: '2027-04-02' });
});

test('correcting birthday never resets a user-selected yearly all-day schedule or its end date', async t => {
  const initial = calendarSlotDraft('2026-04-02', 815, 'Asia/Tokyo');
  const { ui, choose, toggle, save } = await appointmentEditor(t, 'android', initial);
  await ui.change('予定名', '休暇'); await toggle('終日');
  await ui.press('繰り返しを選択'); await ui.press('毎年'); await toggle('繰り返しに終了日を設定');
  await choose('誕生日'); await choose('私用');
  assert.deepEqual(await save(), { ...initial.value, title: '休暇', categoryId: 'personal', allDay: true, recurrence: 'yearly', untilDate: '2027-04-02' });
});

test('adding a new category while correcting a birthday restores the custom rule and original duration', async t => {
  const initial = calendarSlotDraft('2026-04-02', 1410, 'Asia/Tokyo');
  initial.value = { ...initial.value, title: '移動', recurrence: 'custom', customRecurrence: { unit: 'week', interval: 2, weekdays: [1, 4] } };
  const { ui, choose, save, database } = await appointmentEditor(t, 'android', initial);
  await choose('誕生日'); await ui.press('分類を選択'); await ui.press('分類を追加');
  await ui.change('分類名', '出張'); await ui.press('分類を保存'); await flush(ui);
  const category = (await readLocalCalendar(database)).categories.find(row => row.name === '出張');
  assert.deepEqual(await save(), { ...initial.value, categoryId: category.id });
});

test('a failed birthday save leaves the original schedule editable and a retry uses the latest choices', async t => {
  const submitted = [], initial = calendarSlotDraft('2026-04-02', 1410, 'Asia/Tokyo');
  initial.value = { ...initial.value, title: '移動', recurrence: 'weekly', untilDate: '2026-06-02' };
  const { ui, choose } = await appointmentEditor(t, 'android', initial, { saveEvent: async draft => {
    submitted.push(draft.value);
    if (submitted.length === 1) throw new Error('test save failed');
  } });
  await choose('誕生日'); await ui.press('予定を保存'); await flush(ui);
  assert.deepEqual(submitted[0], { ...initial.value, categoryId: 'birthday', birthday: true, allDay: true,
    endDate: initial.value.startDate, recurrence: 'yearly', untilDate: null, customRecurrence: undefined });
  await choose('私用');
  assert.equal(ui.button('繰り返しを選択').props.accessibilityValue.text, '毎週');
  await ui.press('繰り返しを選択'); await ui.press('隔週');
  await ui.press('予定を保存'); await flush(ui);
  assert.deepEqual(submitted[1], { ...initial.value, categoryId: 'personal', recurrence: 'biweekly', customRecurrence: undefined });
});

for (const kind of ['existing', 'group']) test(`birthday is only a category for an ordinary ${kind} appointment`, async t => {
  const submitted = [], initial = calendarSlotDraft('2026-04-02', 1410, 'Asia/Tokyo');
  initial.value = { ...initial.value, title: '会食', recurrence: 'weekly' };
  if (kind === 'existing') Object.assign(initial, { eventId: 'stored', revision: 1 });
  else Object.assign(initial, { audience: 'group', groupId: 'test-group' });
  const { ui, choose } = await appointmentEditor(t, 'android', initial, { saveEvent: async draft => submitted.push(draft) });
  await choose('誕生日'); await ui.press('予定を保存'); await flush(ui);
  assert.deepEqual(submitted.map(row => row.value), [{ ...initial.value, categoryId: 'birthday' }]);
});
