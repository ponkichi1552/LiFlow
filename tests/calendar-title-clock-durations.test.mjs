import './helpers/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { newEventDraft } from '../src/domain/calendar/events.ts';
import { calendarTitleLabel, createTitleDateTimeInput, parseTitleDateTime } from '../src/features/calendar/title-datetime.ts';
import { googleEventBody } from '../src/features/calendar/google-event-mapping.ts';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
const { initializeLocalDatabase } = await import('../src/platform/storage/repository.ts');
const { readLocalCalendar } = await import('../src/platform/storage/calendar-events.ts');

const today = '2026-12-12', selected = '2026-12-19';
const examples = [
  ['来週の金曜 19時から2時間 食事', '2026-12-18', 1140, '2026-12-18', 1260, '食事'],
  ['明日15時半から90分 面談', '2026-12-13', 930, '2026-12-13', 1020, '面談'],
  ['明日23時から翌1時 夜勤', '2026-12-13', 1380, '2026-12-14', 60, '夜勤'],
];
const period = event => [event.startDate, event.startMinute, event.endDate, event.endMinute];
const draft = () => newEventDraft(selected, 'Asia/Tokyo');

test('calendar title clock durations and explicit overnight ranges preserve civil boundaries and original names', () => {
  for (const [title, start, minute, end, endMinute, label] of [
    ...examples,
    ['明日正午から1時 ランチ', '2026-12-13', 720, '2026-12-13', 780, 'ランチ'],
    ['明日10時から 1 時間 15 分 打合せ', '2026-12-13', 600, '2026-12-13', 675, '打合せ'],
    ['来週 の 金曜日 正午から45分 昼食', '2026-12-18', 720, '2026-12-18', 765, '昼食'],
    ['明日午後3時から翌14時まで 当直', '2026-12-13', 900, '2026-12-14', 840, '当直'],
    ['今月の２０日 午後三時から一時間半の面接', '2026-12-20', 900, '2026-12-20', 990, '面接'],
    ['12月31日23:45から1時間30分間 年越し', '2026-12-31', 1425, '2027-01-01', 75, '年越し'],
    ['毎月31日 夜11時から翌日午前1時まで 点検', '2026-12-31', 1380, '2027-01-01', 60, '点検'],
    ['毎週月・水 18:30から約45分ほど 運動', '2026-12-14', 1110, '2026-12-14', 1155, '運動'],
    ['🍜第１研究室 23時30分から30分', selected, 1410, '2026-12-20', 0, '🍜第１研究室'],
    ['明日午後3時〜翌4時まで 当番', '2026-12-13', 900, '2026-12-14', 240, '当番'],
    ['明日18時から19時まで 会議', '2026-12-13', 1080, '2026-12-13', 1140, '会議'],
    ['2028年2月28日23時から2時間 受付', '2028-02-28', 1380, '2028-02-29', 60, '受付'],
  ]) {
    const initial = draft();
    const value = createTitleDateTimeInput(initial, today).change(initial, title, true);
    assert.deepEqual(period(value), [start, minute, end, endMinute], title);
    assert.equal(value.allDay, false);
    assert.equal(value.title, title);
    assert.equal(calendarTitleLabel(title, today), label, title);
    assert.equal(calendarTitleLabel(title, today, false), title);
    assert.equal(googleEventBody(value, false, true).summary, label, title);
    assert.equal(googleEventBody(value, false, false).summary, title);
  }
});

test('calendar title conflicting or negated times and incomplete durations never partially change the draft or label', () => {
  for (const title of [
    '明日11時間 作業', '明日から90分 面談', '明日15時から0分', '明日15時から-30分', '明日15時から1.5時間',
    '明日15時から1時間60分', '明日15時から1時間半後', '明日15時から90分以内', '明日15時から1時間か2時間',
    '明日15時から30分または45分', '明日15時から90分ではなく面談', '明日15時ではなく夕方',
    '明日15時じゃない 面談', '明日15時から翌25時', '明日15時から翌24時', '明日23時から翌日',
    '毎週月曜15時以外 面談', '毎週火曜19時から20時か21時', '明日15時から1時間から2日間',
    '来週の金曜19時から2時間では無く 食事', '明日15時から2時間過ぎ 出発',
    '明日15時から90分おき 面談', '明日15時から1時間ごと 勤務', '明日から1週間ではなく旅行',
    '明日15時まで 面談', '明日15時から16:5 面談', '明日正午から30分おきに確認',
    '明日15時から90分と16時', '明日15時から90分後に出発', '今月32日19時から会議',
  ]) {
    assert.equal(parseTitleDateTime(title, today, selected), null, title);
    assert.equal(calendarTitleLabel(title, today), title);
    const initial = draft();
    assert.deepEqual(createTitleDateTimeInput(initial, today).change(initial, title, true), { ...initial, title });
  }
});

test('calendar title duration follows a manually shifted start and leaves manually selected end fields intact', () => {
  const initial = draft(), input = createTitleDateTimeInput(initial, today);
  const title = '明日15時半から90分 面談';
  const inferred = input.change(initial, title, true);
  assert.deepEqual(input.change(inferred, '面談', true), { ...initial, title: '面談' });
  input.manual('startMinute');
  const moved = input.change({ ...initial, startMinute: 1380 }, title, true);
  assert.deepEqual(period(moved), ['2026-12-13', 1380, '2026-12-14', 30]);
  input.manual('endMinute'); input.manual('endDate');
  assert.deepEqual(input.change(moved, '明日15時から2時間 面談', true), { ...moved, title: '明日15時から2時間 面談' });
});

for (const platform of ['ios', 'android']) test(`${platform} calendar editor saves duration and next-day title inputs and shows the inferred times`, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-12T03:00:00Z') });
  const db = createDatabase(); t.after(() => db.connection.close()); await initializeLocalDatabase(db.database);
  const time = minute => [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':');
  for (const [title, start, minute, end, endMinute, label] of examples) {
    const initial = { eventId: null, anchorDate: null, revision: 0, exceptionRevision: 0, scope: 'series', value: draft() };
    const local = { database: db.database, snapshot: await readLocalCalendar(db.database), refresh: async () => {} };
    const ui = screenHarness('src/features/calendar/calendar-editor.tsx', { exportName: 'CalendarEditor', platform,
      props: { initial, local, onClose() {}, onSaved() {} } });
    try {
      await ui.change('予定名', title);
      for (const [field, expected] of [['開始日', start.replaceAll('-', '/')], ['終了日', end.replaceAll('-', '/')],
        ['開始', time(minute)], ['終了', time(endMinute)]]) {
        assert.equal(ui.button(`${field}を選択`).props.accessibilityValue.text, expected, title);
      }
      await ui.press('予定を保存');
      for (let i = 0; i < 20; i++) await ui.flush();
      const value = (await readLocalCalendar(db.database)).events.find(row => row.title === title);
      assert.ok(value, ui.text());
      assert.deepEqual(period(value), [start, minute, end, endMinute]);
      assert.equal(value.recurrence, 'none');
      assert.equal(calendarTitleLabel(value.title, value.startDate), label);
    } finally { ui.unmount(); }
  }
});
