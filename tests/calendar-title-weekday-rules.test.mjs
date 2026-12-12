import './helpers/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarTitleLabel, createTitleDateTimeInput, parseTitleDateTime } from '../src/features/calendar/title-datetime.ts';
import { newEventDraft, projectCalendarEvents } from '../src/domain/calendar/events.ts';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
const storage = await import('../src/platform/storage/calendar-events.ts');
const { initializeLocalDatabase } = await import('../src/platform/storage/repository.ts');
const today = '2026-11-15', selected = '2026-11-20';
const parse = (title, base = today) => parseTitleDateTime(title, base, selected);
const nth = (ordinal, weekday) => ({ unit: 'month', interval: 1, on: 'weekday', ordinal, weekday });
const cases = [
  ['毎週月水金 7:30 ランニング', 'ランニング', 450, 'custom', { unit: 'week', interval: 1, weekdays: [1, 3, 5] },
    ['2026-11-16', '2026-11-18', '2026-11-20', '2026-11-23']],
  ['隔週火曜の19時からジム', 'ジム', 1140, 'biweekly', undefined, ['2026-11-17', '2026-12-01', '2026-12-15']],
  ['毎月第二火曜１８時半に会議', '会議', 1110, 'custom', nth(2, 2), ['2026-12-08', '2027-01-12', '2027-02-09']],
  ['毎月の最終金曜日18時に飲み会', '飲み会', 1080, 'custom', nth(-1, 5), ['2026-11-27', '2026-12-25', '2027-01-29']],
  ['来月の最終金曜日18時に集合', '集合', 1080, 'none', undefined, ['2026-12-25']],
];

test('title weekday rules keep the original, shorten only the recognized part, and restore automatic fields', () => {
  for (const [title, label, minute, recurrence, rule, dates] of cases) {
    const initial = newEventDraft(selected, 'Asia/Tokyo'), input = createTitleDateTimeInput(initial, today);
    const value = input.change(initial, title, true);
    assert.equal(value.title, title);
    assert.equal(value.startDate, dates[0], title);
    assert.equal(value.startMinute, minute, title);
    assert.equal(value.recurrence, recurrence, title);
    assert.deepEqual(value.customRecurrence, rule, title);
    assert.equal(calendarTitleLabel(title, today), label);
    assert.deepEqual(input.change(value, label, true), { ...initial, title: label });
  }
});

test('all compact weekday combinations map only the intended weekdays, including Sunday', () => {
  for (let mask = 1; mask < 128; mask++) {
    const weekdays = [0, 1, 2, 3, 4, 5, 6].filter(day => mask & (1 << day));
    const days = weekdays.map(day => '日月火水木金土'[day]).join('');
    const title = '毎週' + days + '朝7時';
    const result = parse(title);
    assert.equal(result.date, '2026-11-' + (15 + weekdays[0]), title);
    assert.equal(result.minute, 420, title);
    if (weekdays.length === 1) assert.equal(result.recurrence, 'weekly', title);
    else assert.deepEqual(result.customRecurrence, { unit: 'week', interval: 1, weekdays }, title);
  }
});

test('ordinal weekdays handle leap days, absent fifth occurrences, explicit dates and year boundaries', () => {
  assert.deepEqual(parse('来月の最後の木曜', '2028-01-31'), { date: '2028-02-24' });
  assert.deepEqual(parse('来月の第５火曜', '2028-01-31'), { date: '2028-02-29' });
  assert.deepEqual(parse('再来月の第1日曜日'), { date: '2027-01-03' });
  assert.deepEqual(parse('毎月第5火曜日', '2027-02-01'), { date: '2027-03-30', recurrence: 'custom', customRecurrence: nth(5, 2) });
  assert.equal(parse('12月8日から毎月第2火曜').date, '2026-12-08');
  assert.equal(parse('12月1日から隔週火曜日').date, '2026-12-01');
  assert.deepEqual(parse('毎週土日24時').customRecurrence, { unit: 'week', interval: 1, weekdays: [0, 1] });
});

test('unsupported monthly rules, ambiguous weekday lists and incompatible anchors do not partially prefill', () => {
  for (const title of ['毎月末 15時 振込', '毎月第2・第4火曜18時半', '毎月第2火曜と第4火曜18時', '毎月第2火曜・木曜',
    '毎月第6火曜18時', '毎月第2火曜24時', '来月の第5金曜日18時', '今月の第6火曜', '来月の第2・第4火曜日',
    '毎週火の用心', '毎週日の出 7時', '毎週月水金のうち1日', '毎週月水金、祝日以外', '毎月第2火曜、最終日',
    '毎週火鍋 18時', '毎週水泳 10時', '毎週月水金以外', '毎週月水金、', '隔週火曜か木曜19時', '隔週火曜日',
    '隔週火曜と毎週水曜19時', '12月1日から毎月第2火曜', '12月2日から隔週火曜19時']) {
    assert.equal(parse(title), null, title);
    assert.equal(calendarTitleLabel(title, today), title);
  }
});

for (const platform of ['ios', 'android']) {
  test(platform + ' editor saves compact, biweekly and ordinal weekday titles and projects their actual dates', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-15T03:00:00Z') });
    const h = createDatabase();
    t.after(() => h.connection.close());
    await initializeLocalDatabase(h.database);
    for (const [title, , minute, recurrence, rule, dates] of cases) {
      const initial = { eventId: null, anchorDate: null, revision: 0, exceptionRevision: 0, scope: 'series', value: newEventDraft(selected, 'Asia/Tokyo') };
      const local = { database: h.database, snapshot: await storage.readLocalCalendar(h.database), refresh: async () => {} };
      const ui = screenHarness('src/features/calendar/calendar-editor.tsx', { exportName: 'CalendarEditor', platform,
        props: { initial, local, onClose() {}, onSaved() {} } });
      try {
        await ui.change('予定名', title);
        assert.equal(ui.button('開始日を選択').props.accessibilityValue.text, dates[0].replaceAll('-', '/'), title);
        await ui.press('予定を保存');
        for (let i = 0; i < 16; i++) await ui.flush();
        const state = await storage.readLocalCalendar(h.database);
        const event = state.events.find(row => row.title === title);
        assert.equal(event?.startMinute, minute, title);
        assert.equal(event.recurrence, recurrence, title);
        assert.deepEqual(event.customRecurrence, rule, title);
        assert.deepEqual(projectCalendarEvents([event], [], today, recurrence === 'none' ? '2027-02-28' : dates.at(-1)).map(row => row.startDate), dates);
      } finally { ui.unmount(); }
    }
  });
}

test('weekday anchors and quoted names preserve intent without guessing deadlines or flexible days', () => {
  const reference = '2026-12-12';
  const parse = title => parseTitleDateTime(title, reference, reference);
  for (const title of ['金曜までに家賃を振り込む', '来週どこかで美容院', '『金曜ロードショー』の録画を確認', '明日18時か19時にご飯']) {
    assert.equal(parse(title), null);
    assert.equal(calendarTitleLabel(title, reference), title);
  }
  assert.deepEqual(parse('来週水曜から隔週で資源ごみ'), { date: '2026-12-16', recurrence: 'biweekly' });
  assert.equal(calendarTitleLabel('来週水曜から隔週で資源ごみ', reference), '資源ごみ');
  assert.equal(calendarTitleLabel('明日18:30に歯医者', reference), '歯医者');
  assert.equal(calendarTitleLabel('明日「金曜ロードショー」の録画を確認', reference), '「金曜ロードショー」の録画を確認');
});
