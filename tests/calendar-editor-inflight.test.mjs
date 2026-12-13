import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
import { calendarOccurrenceDraft } from '../src/features/calendar/direct-actions.ts';
import { newEventDraft, projectCalendarEvents } from '../src/features/calendar/events.ts';

test('editing notes skips unrelated clock, reminder and suggestion work while later changes still refresh the editor', async t => {
  const events = await import('../src/features/calendar/events.ts');
  const reminders = await import('../src/features/calendar/reminder-preferences.ts');
  const initial = { eventId: 'fixture', revision: 1, scope: 'series', exceptionRevision: 0, anchorDate: null,
    value: { ...newEventDraft('2026-11-07', 'Asia/Tokyo'), title: '予定' } };
  const rule = { scope: 'personal', eventId: initial.eventId, anchorDate: null, minutes: 60 };
  let settings = { enabled: true, rules: [rule] };
  let validations = 0, lookups = 0, suggestions = 0;
  const ui = screenHarness('src/features/calendar/calendar-editor.tsx', { exportName: 'CalendarEditor', platform: 'ios',
    mocks: {
      './events': { ...events, validateEventDraft(...args) { validations++; return events.validateEventDraft(...args); } },
      '../../platform/storage/calendar-reminders': { ...reminders,
        calendarReminderMinutes(...args) { lookups++; return reminders.calendarReminderMinutes(...args); } },
      './use-calendar-reminders': { useCalendarReminders: () => ({ settings, loading: false }) },
    },
    props: { initial, local: { database: {}, snapshot: { events: [], exceptions: [], categories: [] } },
      chores: [{ id: 'floor', get name() { suggestions++; return '床掃除'; }, onOpen() {} }], onClose() {}, onSaved() {} },
  }); t.after(() => ui.unmount());
  assert.equal(ui.button('予定の通知を選択').props.accessibilityValue.text, '1時間前');
  const before = { validations, lookups };
  for (let i = 1; i <= 8; i++) await ui.change('予定のメモ', 'あ'.repeat(i));
  assert.deepEqual({ validations, lookups, suggestions }, { ...before, suggestions: 0 });
  settings = { ...settings, rules: [{ ...rule, minutes: 10 }] };
  await ui.flush();
  assert.equal(ui.button('予定の通知を選択').props.accessibilityValue.text, '10分前');
  await ui.press('終了を選択');
  ui.nodes().find(row => row.type === 'DateTimePicker').props.onValueChange({}, new Date('2026-11-07T08:30:00Z'));
  await ui.press('終了の選択を完了');
  assert.match(ui.text(), /終了は開始より後/);
  assert.equal(ui.button('予定を保存').props.disabled, true);
});

for (const platform of ['ios', 'android']) test(`${platform} an in-flight calendar save cannot navigate through an existing chore suggestion`, async () => {
  let release; let entered; let opened = 0; let closed = 0; let saved = 0;
  const gate = new Promise(resolve => { release = resolve; }); const started = new Promise(resolve => { entered = resolve; });
  const screen = screenHarness('src/features/calendar/calendar-editor.tsx', { exportName: 'CalendarEditor', platform, props: {
    initial: { eventId: null, anchorDate: null, revision: 0, exceptionRevision: 0, reminderMinutes: null, scope: 'series', value: { ...newEventDraft('2026-11-07', 'Asia/Tokyo'), title: '床掃除' } },
    local: { database: {}, snapshot: { events: [], exceptions: [], categories: [], drafts: [] }, refresh: async () => {},
      saveEvent: async () => { entered(); await gate; } },
    chores: [{ id: 'floor', name: '床掃除', onOpen: () => { opened++; } }], onClose: () => { closed++; }, onSaved: () => { saved++; },
  } });
  try {
    screen.button('予定を保存').props.onPress(); await started; screen.render();
    const suggestion = screen.button('床掃除の説明を見る');
    if (!suggestion.props.disabled) await suggestion.props.onPress();
    assert.equal(opened, 0, 'a second action cannot move away while the first save still owns its completion callback');
    assert.equal(closed, 0); release(); await screen.flush(); assert.equal(saved, 1);
  } finally { release(); await screen.flush(); screen.unmount(); }
});

for (const platform of ['ios', 'android']) test(`${platform} immediate read-only reminder save keeps the last choice on that occurrence only`, async t => {
  const { initializeLocalDatabase } = await import('../src/platform/storage/repository.ts');
  const { readLocalCalendar, saveCalendarEvent } = await import('../src/platform/storage/calendar-events.ts');
  const { readCalendarReminders } = await import('../src/platform/storage/calendar-reminders.ts');
  const { database, connection } = createDatabase(); t.after(() => connection.close());
  await initializeLocalDatabase(database);
  const eventId = await saveCalendarEvent(database, { expectedRevision: 0, reminderMinutes: 60,
    value: { ...newEventDraft('2026-11-01', 'Asia/Tokyo'), title: '定例', recurrence: 'weekly' } });
  const snapshot = await readLocalCalendar(database), day = '2026-11-15';
  const [event] = projectCalendarEvents(snapshot.events, snapshot.exceptions, day, day);
  const saved = [];
  const ui = screenHarness('src/features/calendar/calendar-editor.tsx', { exportName: 'CalendarEditor', platform,
    effect: fn => fn(), effectDependencies: true, props: { initial: calendarOccurrenceDraft(event, true),
      local: { database, snapshot, canEditEvent: () => false, refresh: async () => {} },
      onSaved(date) { saved.push(date); }, onClose() {} },
  }); t.after(() => ui.unmount());
  for (let i = 0; i < 10 && ui.button('予定の通知を選択').props.disabled; i++) await ui.flush();
  assert.equal(ui.button('予定の通知を選択').props.accessibilityValue.text, '1時間前');
  for (const [index, minutes] of [10, null].entries()) {
    await ui.press('予定の通知を選択');
    const save = ui.button('予定の通知を保存').props.onPress;
    if (platform === 'ios') {
      ui.nodes().find(row => row.type === 'NativePicker').props.onValueChange(minutes === null ? 'none' : String(minutes));
      ui.button('予定の通知の選択を完了').props.onPress();
    } else ui.button(minutes === null ? '通知なし' : '10分前').props.onPress();
    save(); save();
    for (let i = 0; i < 20 && saved.length <= index; i++) await ui.flush();
    assert.equal(saved.length, index + 1);
    assert.equal(saved[index], day);
    const { rules } = await readCalendarReminders(database);
    assert.equal(rules.length, 2);
    assert.equal(rules.find(rule => rule.eventId === eventId && rule.anchorDate === day).minutes, minutes);
    assert.equal(rules.find(rule => rule.eventId === eventId && !rule.anchorDate).minutes, 60);
  }
  assert.deepEqual(await readLocalCalendar(database), snapshot);
});
