import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarPreviewTitleLayout, calendarWeekTitleLayout } from '../src/features/calendar/event-preview-title-layout.ts';
import { calendarWeekDays, calendarWeekLabel } from '../src/features/calendar/week-layout.ts';
import { createCalendarDisplayStore, CALENDAR_IDLE_RESET_MS } from '../src/features/calendar/display-store.ts';
import { addDays, daysBetween, formatJapaneseDate } from '../src/domain/scheduling/local-date.ts';
import { CATEGORY_PRESETS, INITIAL_CATEGORIES, UNCATEGORIZED_CALENDAR_CATEGORY, newEventDraft } from '../src/features/calendar/events.ts';
import { calendarEventAppearance } from '../src/features/calendar/event-appearance.ts';
import { screenHarness } from './helpers/screen-harness.mjs';
import { layoutCalendarChores, openCalendarDay, selectCalendarView } from './helpers/calendar-ui.mjs';

test('calendar weeks retain the month weekday order across months years leap days and DST dates', () => {
  for (const date of ['2026-11-15', '2026-11-14', '2027-01-01', '2028-02-29', '2026-03-08', '2026-11-01']) {
    const days = calendarWeekDays(date);
    assert.equal(days.length, 7); assert.ok(days.includes(date));
    assert.equal(new Date(`${days[0]}T00:00:00Z`).getUTCDay(), 0);
    for (let i = 1; i < 7; i++) assert.equal(daysBetween(days[i - 1], days[i]), 1);
    assert.equal(calendarWeekDays(addDays(date, 7))[0], addDays(days[0], 7));
  }
  assert.match(calendarWeekLabel('2027-01-01'), /2026年12月27日.*2027年1月2日/u);
  assert.match(calendarWeekLabel('2026-11-14'), /11月8日.*14日/u);
});
test('weekly display remains process local and resets to month after the approved idle interval', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); let now = 0;
  const store = createCalendarDisplayStore(() => now); t.after(() => store.dispose());
  store.select('week'); assert.equal(store.getSnapshot().view, 'week'); assert.equal(store.getSnapshot().detail, 'week');
  store.leave(); now = CALENDAR_IDLE_RESET_MS - 1; store.enter(); assert.equal(store.getSnapshot().view, 'week');
  store.leave(); now += CALENDAR_IDLE_RESET_MS; store.enter(); assert.equal(store.getSnapshot().view, 'month');
  const fresh = createCalendarDisplayStore(); assert.equal(fresh.getSnapshot().view, 'month'); fresh.dispose();
});

const day = '2026-11-11';
const event = (extra = {}) => ({ ...newEventDraft(day, 'Asia/Tokyo'), id: 'appointment', revision: 2, title: '会議', startMinute: 600, endMinute: 660, ...extra });
const binding = (extra = {}) => ({ database: {}, loading: false, error: null, snapshot: { events: [event()], exceptions: [], categories: [], drafts: [] }, refresh: async () => {}, ...extra });
const find = (ui, id) => { const node = ui.nodes().find(node => node.props.testID === id); assert.ok(node, id); return node; };
const contains = (node, child) => node === child || (node.children ?? []).some(value => typeof value === 'object' && contains(value, child));
test('a narrow week preview gives up extra characters before the requested reading size', () => {
  const title = '洗濯乾燥機のフィルターを点検';
  for (const scale of [1, 1.4]) {
    const preferred = 13 * scale, minimum = 12 * scale;
    const short = calendarPreviewTitleLayout(title, 32, 32 * scale, preferred, 16 * scale, minimum);
    assert.equal(short.fits, false);
    assert.ok(short.fontSize >= minimum && short.lineHeight * short.lines <= 32 * scale);
    const longer = calendarPreviewTitleLayout(title, 52 * scale, 48 * scale, preferred, 16 * scale, minimum);
    assert.equal(longer.fits, true);
    assert.ok(longer.fontSize >= minimum && longer.lineHeight * longer.lines <= 48 * scale);
  }
});

test('weekly title fitting keeps enlarged text unless a moderate adjustment completes the actual name', () => {
  const name = '洗濯乾燥機のフィルターを確認する';
  const density = 420 / 160, scale = 1.15, width = 1080 / density / 7 - 7;
  const standard = calendarWeekTitleLayout('会議', width, 54, scale, density);
  const fitted = calendarWeekTitleLayout(name, width, 54, scale, density);
  const stillTooLong = calendarWeekTitleLayout(name.repeat(4), width, 54, scale, density);
  assert.ok(standard.fits && fitted.fits);
  assert.ok(fitted.fontSize < standard.fontSize && fitted.lineHeight * fitted.lines <= 54);
  assert.equal(fitted.lineHeight * density, Math.round(fitted.lineHeight * density));
  assert.equal(stillTooLong.fits, false);
  assert.ok(stillTooLong.fontSize > fitted.fontSize);
  assert.ok(calendarWeekTitleLayout(name, width, 54, 1.5, density).fontSize > stillTooLong.fontSize);
});

for (const platform of ['ios', 'android']) test(`${platform} narrow weekly cards fit their own width and open the original appointment`, async t => {
  const fontScale = 1.4;
  const rows = [
    event({ id: 'time', title: '来客' }),
    event({ id: 'one-day', title: '休暇', allDay: true }),
    event({ id: 'two-days', title: '旅行', allDay: true, endDate: addDays(day, 1) }),
    event({ id: 'long-name', title: '洗濯乾燥機のフィルターを確認する', startMinute: 900, endMinute: 920 }),
  ];
  const opened = [];
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    width: 280, fontScale, layoutEffect: effect => effect(), props: {
      today: day, timeZone: 'Asia/Tokyo', dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null,
      local: binding({ snapshot: { events: rows, exceptions: [], categories: [], drafts: [] },
        prepareDraft: draft => { opened.push(draft); return draft; } }),
    } });
  t.after(() => ui.unmount());
  await selectCalendarView(ui, '7日表示');
  find(ui, 'calendar-week').props.onLayout({ nativeEvent: { layout: { width: 280 } } });
  await ui.flush();
  function renderedSize(title) {
    const text = ui.nodes().find(node => node.type === 'Text' && node.children.includes(title) && node.props.importantForAccessibility !== 'no-hide-descendants');
    assert.ok(text, title);
    const size = Object.assign({}, ...text.props.style.flat(Infinity)).fontSize;
    return text.props.allowFontScaling === false ? size : size * fontScale;
  }
  assert.ok(renderedSize('来客') < renderedSize('旅行'));
  assert.ok(renderedSize('休暇') < renderedSize('旅行'));
  for (const row of rows) {
    await ui.press(`${row.title}を編集`);
    assert.equal(opened.at(-1).value.title, row.title);
    await ui.press('閉じる');
  }
});

test('the weekly opening keeps now and the first real appointment visible together only when both fit', async t => {
  async function position(first, hasEvent, now = 180) {
    const calls = [];
    let recenter;
    const props = {
      date: day, currentDay: day, currentMinute: now, defaultMinute: first, height: 540,
      dragging: false, activeDay: null, hourHeight: 72,
      timelineColumns: new Map([[day, { groups: hasEvent ? [[{ start: first, top: first, bottom: first + 30 }]] : [] }]]),
      renderHeading: () => null, renderDay: () => null, onChangeWeek() {},
      onReady(action) { recenter = action; }, onScroll() {},
    };
    const ui = screenHarness('src/features/calendar/calendar-week.tsx', { exportName: 'CalendarWeek', props, layoutEffect: effect => effect() });
    t.after(() => ui.unmount());
    const scroll = find(ui, 'calendar-week-time-scroll');
    scroll.props.ref.current = { scrollTo: value => calls.push(value.y) };
    scroll.props.onLayout({ nativeEvent: { layout: { height: 540 } } });
    await ui.flush();
    const opening = calls.at(-1);
    recenter();
    return { opening, today: calls.at(-1) };
  }
  const morning = await position(480, true);
  assert.ok(morning.opening > morning.today);
  assert.ok(180 / 60 * 72 >= morning.opening && 480 / 60 * 72 < morning.opening + 540);
  const nightOnly = await position(1320, true);
  assert.ok(22 * 72 >= nightOnly.opening && 22 * 72 < nightOnly.opening + 540, 'a week with a single late appointment opens on that appointment');
  for (const now of [2 * 60, 23 * 60 + 50]) for (const hasEvent of [true, false]) {
    const late = await position(540, hasEvent, now);
    assert.ok(9 * 72 >= late.opening && 9 * 72 < late.opening + 540, 'opening the week at night shows the first appointment or the morning of an empty week');
    assert.ok(now / 60 * 72 >= late.today && now / 60 * 72 < late.today + 540, 'the Today button still jumps to the current time');
  }
});

for (const platform of ['ios', 'android']) test(`${platform} day and week appointments occupy a separate touch area from Today and Undo`, async t => {
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform, layoutEffect: effect => effect(),
    props: { today: day, timeZone: 'Asia/Tokyo', local: binding(), preview: { currentMinute: 23 * 60 + 50 },
      dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null } });
  t.after(() => ui.unmount());
  for (const mode of ['1日表示', '2日表示', '3日表示', '7日表示']) {
    await selectCalendarView(ui, mode);
    const viewport = find(ui, 'calendar-viewport');
    const actions = find(ui, 'calendar-action-dock');
    assert.ok(contains(viewport, ui.button('会議を編集')));
    assert.ok(contains(actions, ui.button('今日')));
    assert.equal(contains(viewport, actions), false, 'the controls cannot intercept a visible appointment at the bottom of the timetable');
  }
  const times = [], scroll = find(ui, 'calendar-week-time-scroll');
  scroll.props.ref.current = { scrollTo: value => times.push(value.y) };
  scroll.props.onLayout({ nativeEvent: { layout: { height: 440 } } });
  await ui.flush();
  const clock = find(ui, `calendar-week-time:${day}`);
  const hourHeight = clock.children[1].props.style.at(-1).top - clock.children[0].props.style.at(-1).top;
  const opening = times.at(-1);
  assert.ok(opening <= 10 * hourHeight && opening + 440 >= 10 * hourHeight, 'the ordinary view menu opens on the saved morning meeting at night');
  await ui.press('会議を編集');
  await ui.press('閉じる');
  assert.deepEqual(times, [opening], 'closing the meeting preserves the week scroll position');
});

for (const platform of ['ios', 'android']) test(`${platform} weekly chore counts open the month-style list for only the selected date`, async t => {
  const next = addDays(day, 1);
  const selected = [];
  const label = value => formatJapaneseDate(value, { year: true });
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    width: 350, fontScale: 1.25, layoutEffect: effect => effect(), props: {
      today: day, timeZone: 'Asia/Tokyo', local: binding(), dayInfo: () => ({ loaded: true, total: 9 }),
      renderChores: (date, mode) => `家事一覧 ${date} ${mode}`, onSelectDate: date => selected.push(date),
    } });
  t.after(() => ui.unmount());
  await selectCalendarView(ui, '7日表示');
  const count = date => `${label(date)}の家事一覧`;
  await ui.press(count(next));
  assert.ok(ui.button('家事一覧を閉じる'));
  assert.ok(ui.text().includes(`家事一覧 ${next} month`));
  assert.ok(!ui.text().includes(`家事一覧 ${day} month`));
  assert.equal(ui.nodes().some(node => node.props.testID === 'calendar-fixed-chores'), false);
  assert.deepEqual(selected, []);
  await ui.press('家事一覧を閉じる');
  assert.equal(ui.button(count(next)).props.accessibilityState.expanded, false);
  await ui.press(count(day));
  assert.ok(ui.text().includes(`家事一覧 ${day} month`));
  await ui.press('家事一覧を閉じる');
  assert.equal(ui.button('カレンダーの表示を選択').props.accessibilityValue.text, '7日');
});

for (const platform of ['ios', 'android']) test(`${platform} weekly chores switch dates without dismissing a native modal`, async t => {
  const next = addDays(day, 1);
  const third = addDays(day, 2);
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    layoutEffect: effect => effect(), props: { today: day, timeZone: 'Asia/Tokyo', local: binding(), dayInfo: () => ({ loaded: true, total: 9 }),
      renderChores: date => `CHORES:${date}` } });
  t.after(() => ui.unmount());
  await selectCalendarView(ui, '7日表示');
  const label = date => `${formatJapaneseDate(date, { year: true })}の家事一覧`;
  const presses = new Map([day, next, third].map(date => [date, ui.button(label(date)).props]));
  const { ref } = presses.get(day);
  ref.current = { measureInWindow: callback => callback(70, 402, 51, 36) };
  await ui.press(label(day));
  const overlay = find(ui, 'calendar-week-chore-popover');
  overlay.props.ref.current = { measureInWindow: callback => callback(10, 72, 390, 740) };
  overlay.props.onLayout({ nativeEvent: { layout: { width: 390, height: 740 } } });
  await ui.flush();
  const outside = find(ui, 'month-chores-outside');
  const below = find(ui, 'calendar-week-chores-below');
  assert.equal(outside.props.style.at(-1).height, 330);
  assert.equal(below.props.style.at(-1).top, 366);
  assert.equal(ui.nodes().some(node => node.type === 'Modal'), false);

  const withOnly = date => {
    assert.ok(ui.text().includes(`CHORES:${date}`));
    for (const other of [day, next, third].filter(value => value !== date)) assert.ok(!ui.text().includes(`CHORES:${other}`));
  };
  for (let round = 0; round < 4; round++) {
    presses.get(next).onPress();
    await ui.flush();
    withOnly(next);
    ui.button('家事一覧を閉じる').props.onPress();
    presses.get(third).onPress();
    await ui.flush();
    withOnly(third);
    presses.get(day).onPress();
    await ui.flush();
    withOnly(day);
  }
  presses.get(day).onPress();
  await ui.flush();
  assert.ok(!ui.text().includes('CHORES:'));
  await ui.press(label(next));
  find(ui, 'month-chores-outside').props.onPress();
  await ui.flush();
  assert.equal(ui.button(label(next)).props.accessibilityState.expanded, false);
});

for (const platform of ['ios', 'android']) test(`${platform} overlapping appointments keep their real duration and each of three simultaneous labels can be opened`, async t => {
  const names = ['短い予定', '夜間の作業', '長い予定'];
  const parts = [625, 740, 840].map((endMinute, index) => event({ id: `overlap-${index}`, title: names[index], endMinute }));
  parts.push(event({ id: 'later', title: '途中の別件', startMinute: 827, endMinute: 835 }));
  const staggered = [[900, 975], [920, 965], [935, 990]].map(([startMinute, endMinute], index) =>
    event({ id: `staggered-${index}`, title: `午後の予定 ${index + 1}`, startMinute, endMinute }));
  parts.push(...staggered);
  const tight = [1025, 1030].map((endMinute, index) =>
    event({ id: `tight-${index}`, title: `短い連絡 ${index + 1}`, startMinute: 1020, endMinute, categoryId: 'work' }));
  parts.push(...tight);
  parts.push(event({ id: 'five-minutes', title: '荷物を渡す', startMinute: 1080, endMinute: 1085 }),
    event({ id: 'ten-minutes', title: '電話をかける', startMinute: 1140, endMinute: 1150 }),
    event({ id: 'solo-long', title: '単独で読書する', startMinute: 1200, endMinute: 1260 }));
  const opened = [];
  const local = binding({ snapshot: { events: parts, exceptions: [], categories: [...INITIAL_CATEGORIES], drafts: [] },
    prepareDraft: draft => { opened.push(draft); return draft; } });
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform, layoutEffect: effect => effect(),
    props: { today: day, timeZone: 'Asia/Tokyo', local, dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null } });
  t.after(() => ui.unmount());
  const style = node => Object.assign({}, ...node.props.style.flat(Infinity).filter(Boolean));
  const visibleText = node => node.props?.importantForAccessibility === 'no-hide-descendants' ? ''
    : (node.children ?? []).flatMap(child => typeof child === 'object' ? visibleText(child) : [child]).filter(Boolean).join(' ');
  for (const mode of ['3日表示', '7日表示']) {
    await selectCalendarView(ui, mode);
    if (mode === '7日表示') {
      find(ui, 'calendar-week').props.onLayout({ nativeEvent: { layout: { width: 390 } } });
      await ui.flush();
    }
    const rails = names.map((_name, index) => style(find(ui, `calendar-duration-overlap-${index}:${day}`)));
    const eventNodes = names.map((_name, index) => find(ui, `calendar-movable-overlap-${index}:${day}`));
    const cards = eventNodes.map(style);
    assert.deepEqual(rails.map(rail => rail.top), [rails[0].top, rails[0].top, rails[0].top]);
    assert.ok(rails[0].height < rails[1].height && rails[1].height < rails[2].height);
    for (const [i, rail] of rails.entries()) {
      assert.equal(cards[i].left, rail.left + rail.width, 'each label sits directly against its own duration rail');
      assert.ok(cards[i].top >= rail.top && cards[i].top + cards[i].height <= rail.top + rail.height + 1e-6);
    }
    assert.equal(cards[0].top, rails[0].top);
    assert.ok(cards.every((card, index) => !index || card.top >= cards[index - 1].top + cards[index - 1].height));
    assert.deepEqual(cards.map(card => card.left + card.width), Array(3).fill(cards[0].left + cards[0].width));
    assert.equal(visibleText(eventNodes[0]).trim(), names[0]);
    assert.match(visibleText(eventNodes[1]), /10:00/u);
    assert.ok(cards[0].height < cards[1].height);
    assert.equal(ui.button(`${names[0]}を編集`).props.accessibilityValue.text, (mode === '7日表示' ? `${formatJapaneseDate(day)}、` : '') + '10:00〜10:25');
    const later = style(find(ui, `calendar-movable-later:${day}`));
    assert.ok(later.borderLeftWidth > 0, 'a lone title beside an earlier rail uses a single background and edge');
    assert.ok(later.left > rails[2].left + rails[2].width, 'another appointment’s rail stays visually separate');
    for (const entry of staggered) {
      const rail = style(find(ui, `calendar-duration-${entry.id}:${day}`));
      const label = style(find(ui, `calendar-movable-${entry.id}:${day}`));
      assert.equal(label.left, rail.left + rail.width);
      assert.ok(label.top >= rail.top && label.top + label.height <= rail.top + rail.height + 1e-6,
        'the full title background sits beside its own duration rail');
    }
    assert.equal(visibleText(find(ui, `calendar-movable-staggered-0:${day}`)).trim(), staggered[0].title,
      'omit the leading clock when the next labels would detach');
    const sameHeight = mode === '3日表示' ? tight.map(row => style(find(ui, `calendar-movable-${row.id}:${day}`))) : [];
    if (sameHeight.length) {
      assert.equal(sameHeight[0].top, sameHeight[1].top, 'unplaceable titles start together in separate readable lanes');
      assert.notEqual(sameHeight[0].left, sameHeight[1].left);
    } else {
      const tightRails = tight.map(row => style(find(ui, `calendar-duration-${row.id}:${day}`)));
      assert.equal(tightRails[0].top, tightRails[1].top);
      assert.notEqual(tightRails[0].left, tightRails[1].left);
    }
    const five = style(find(ui, `calendar-movable-five-minutes:${day}`));
    const ten = style(find(ui, `calendar-movable-ten-minutes:${day}`));
    const solo = style(find(ui, `calendar-movable-solo-long:${day}`));
    const displayedHour = ten.top - five.top;
    assert.equal(later.top, 827 / 60 * displayedHour);
    assert.equal(five.top, displayedHour * 18, 'the minimum length does not change the start position');
    assert.ok(five.height > displayedHour * 5 / 60 && Math.abs(five.height - ten.height) < .0001,
      'very short appointments use the same visible minimum');
    assert.equal(solo.height, displayedHour, 'the background of a single long appointment follows its duration');
    assert.ok([...sameHeight, five, ten, solo].every(frame => frame.borderLeftWidth > 0 && frame.backgroundColor));
    for (const id of [...(sameHeight.length ? tight.map(row => row.id) : []), 'five-minutes', 'ten-minutes', 'solo-long']) {
      assert.ok(!ui.nodes().some(node => node.props.testID === `calendar-duration-${id}:${day}`),
        'one attached edge and its background share the same frame');
    }
    assert.equal(ui.button('荷物を渡すを編集').props.accessibilityValue.text, (mode === '7日表示' ? `${formatJapaneseDate(day)}、` : '') + '18:00〜18:05');
    if (sameHeight.length) await ui.press('短い連絡 2を編集');
    else {
      await ui.press(`${formatJapaneseDate(day)} 17:00、重なった予定2件を開く`);
      await ui.press('短い連絡 2、17:00〜17:10');
    }
    assert.equal(opened.at(-1).value.startMinute, 1020);
    await ui.press('閉じる');
    for (const [index, name] of names.entries()) {
      await ui.press(`${name}を編集`);
      assert.equal(opened.at(-1).eventId, `overlap-${index}`);
      assert.equal(opened.at(-1).value.startMinute, 600);
      await ui.press('閉じる');
    }
  }
});

for (const platform of ['ios', 'android']) test(`${platform} time grids show the overnight continuation with a midnight scale and keep the real end editable`, async t => {
  const next = addDays(day, 1);
  const long = event({ id: 'night', title: '夜行列車', startMinute: 23 * 60, endDate: next, endMinute: 6 * 60 + 40 });
  const short = event({ id: 'few-minutes-overnight', title: '洗濯乾燥機のフィルターを確認する', startDate: next, startMinute: 23 * 60 + 45, endDate: addDays(next, 1), endMinute: 5 });
  const opened = [];
  const local = binding({ snapshot: { events: [long, short], exceptions: [], categories: [], drafts: [] },
    prepareDraft: draft => { opened.push(draft); return draft; } });
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform, layoutEffect: effect => effect(),
    props: { today: day, timeZone: 'Asia/Tokyo', local, dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null } });
  t.after(() => ui.unmount());
  const style = node => Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean));
  for (const mode of ['1日表示', '2日表示', '3日表示', '7日表示']) {
    await selectCalendarView(ui, mode);
    const card = style(find(ui, `calendar-movable-night:${day}`));
    const displayedHour = card.top / 23;
    let midnight = displayedHour * 24;
    if (mode !== '7日表示') {
      const hour = find(ui, 'calendar-hour-24');
      const rule = style(find(ui, `calendar-midnight-rule:${day}`));
      assert.equal(rule.position, 'absolute', 'the line follows the hour coordinate, independent of the text height');
      assert.equal(style(hour).top, rule.top);
      midnight = rule.top;
      assert.match(ui.text(), /24:00/u);
    }
    assert.equal(card.top + card.height - midnight, displayedHour / 2, 'only the first half hour appears past midnight');
    if (mode === '1日表示') {
      await ui.press(`${formatJapaneseDate(next, { year: true, weekday: true })}を表示`);
    }
    {
      const shortNode = find(ui, `calendar-movable-few-minutes-overnight:${next}`);
      const shortCard = style(shortNode);
      const duration = style(find(ui, `calendar-duration-few-minutes-overnight:${next}`));
      const inside = node => (node.children ?? []).flatMap(child => typeof child === 'object' ? [child, ...inside(child)] : []);
      assert.equal(shortCard.overflow, 'hidden');
      assert.ok(!inside(shortNode).some(node => node.props.testID === 'calendar-timed-label-outline'), 'the name stays inside the card anchored at its start');
      assert.ok(inside(shortNode).some(node => node.type === 'Text' && node.children.includes(short.title)));
      assert.equal(duration.top, 0);
      assert.equal(shortCard.borderLeftWidth, 0, 'only the duration layer paints the start');
      assert.ok(Math.abs(shortCard.top + duration.top - 23.75 * displayedHour) < 1e-6, 'the duration rail starts exactly at 23:45');
      assert.ok(Math.abs(shortCard.top + duration.top + duration.height - midnight - displayedHour / 12) < 1e-6,
        'the colored duration ends exactly at 00:05');
      assert.ok(shortCard.top + shortCard.height >= midnight + displayedHour / 12 - 1e-6, 'the label fits past the midnight line');
      assert.ok(shortCard.top + shortCard.height <= midnight + displayedHour / 2 + 1e-6, 'the card never extends past 00:30');
    }
    if (mode === '1日表示') await ui.press('今日');
    assert.doesNotMatch(ui.text(), /24:30/u);
    const slot = ui.button(`2026年11月11日の空き時間に予定を追加`);
    const before = opened.length;
    slot.props.onLongPress({ nativeEvent: { locationY: displayedHour * 24.25 } });
    await ui.flush();
    assert.equal(opened.length, before, 'the continuation is not an empty slot on the starting day');
    await ui.press('夜行列車を編集');
    assert.deepEqual([opened.at(-1).value.endDate, opened.at(-1).value.endMinute], [next, long.endMinute]);
    await ui.press('閉じる');
  }
});

test('only overlapping uncategorized events borrow unused colors in calendar time grids', async t => {
  const reserved = { id: 'custom.orange', name: '勉強', color: CATEGORY_PRESETS[3], revision: 1 };
  const categories = [...INITIAL_CATEGORIES, reserved];
  const rows = [
    event({ id: 'work', categoryId: 'work' }),
    event({ id: 'uncategorized-a', startMinute: 612, endMinute: 635, categoryId: UNCATEGORIZED_CALENDAR_CATEGORY.id }),
    event({ id: 'uncategorized-b', startMinute: 615, endMinute: 640, categoryId: UNCATEGORIZED_CALENDAR_CATEGORY.id }),
    event({ id: 'adjacent-a', startMinute: 725, endMinute: 730, categoryId: UNCATEGORIZED_CALENDAR_CATEGORY.id }),
    event({ id: 'adjacent-b', startMinute: 730, endMinute: 735, categoryId: UNCATEGORIZED_CALENDAR_CATEGORY.id }),
  ];
  const local = binding({ snapshot: { events: rows, exceptions: [], categories, drafts: [] } });
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform: 'ios', layoutEffect: effect => effect(),
    props: { today: day, timeZone: 'Asia/Tokyo', local, dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null } });
  t.after(() => ui.unmount());
  const lightAccent = color => calendarEventAppearance(color, false).accent;
  const neutral = lightAccent(UNCATEGORIZED_CALENDAR_CATEGORY.color);
  await selectCalendarView(ui, '1日表示');
  const accent = id => Object.assign({}, ...find(ui, `calendar-movable-${id}:${day}`).props.style.flat(Infinity).filter(Boolean)).borderLeftColor;
  const used = categories.map(category => lightAccent(category.color));
  assert.equal(accent('work'), lightAccent(categories.find(category => category.id === 'work').color));
  const a = accent('uncategorized-a');
  const b = accent('uncategorized-b');
  assert.ok(![...used, neutral].includes(a));
  assert.ok(![...used, neutral, a].includes(b));
  assert.equal(accent('adjacent-a'), neutral);
  assert.equal(accent('adjacent-b'), neutral);
  assert.deepEqual(rows.map(row => row.categoryId), ['work', ...Array(4).fill(UNCATEGORIZED_CALENDAR_CATEGORY.id)]);
});

for (const platform of ['ios', 'android']) test(`${platform} a dense cluster keeps every event accessible and can switch to its one-day timeline`, async t => {
  const parts = [620, 630, 660, 680, 720].map((endMinute, index) => event({ id: `dense-${index}`, title: `重なる予定 ${index + 1}`, endMinute }));
  const opened = [];
  const local = binding({ snapshot: { events: parts, exceptions: [], categories: [], drafts: [] },
    prepareDraft: draft => { opened.push(draft); return draft; } });
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform, layoutEffect: effect => effect(),
    props: { today: day, timeZone: 'Asia/Tokyo', local, dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null } });
  t.after(() => ui.unmount());
  await selectCalendarView(ui, '3日表示');
  const group = `${formatJapaneseDate(day)} 10:00、重なった予定${parts.length}件を開く`;
  await ui.press(group);
  await ui.press('重なる予定 5、10:00〜12:00');
  assert.equal(opened.at(-1).eventId, 'dense-4');
  await ui.press('閉じる');
  await ui.press(group);
  await ui.press('この日を1日表示');
  for (const entry of parts) assert.ok(ui.button(`${entry.title}を編集`));
});

for (const platform of ['ios', 'android']) test(`${platform} three day calendars keep opened chores in their day column outside the timeline`, async t => {
  const next = addDays(day, 1); const name = 'エアコンのフィルターと吹き出し口の掃除';
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    layoutEffect: effect => effect(), props: { today: day, timeZone: 'Asia/Tokyo', local: binding(),
      dayInfo: date => ({ loaded: true, total: date === day || date === next ? 1 : 0 }),
      renderChores: date => `${name} ${date}` } });
  t.after(() => ui.unmount());
  const label = (date, suffix) => `${formatJapaneseDate(date, { year: true })}の家事${suffix}`;
  const descendants = node => [node, ...(node.children ?? []).flatMap(child => typeof child === 'object' ? descendants(child) : [child])];
  const checkColumn = (open, closed) => {
    const column = find(ui, `calendar-chore-column:${open}`);
    assert.ok(descendants(column).includes(`${name} ${open}`));
    const closedColumn = ui.nodes().find(node => node.props.testID === `calendar-chore-column:${closed}`);
    assert.ok(!closedColumn || !descendants(closedColumn).includes(`${name} ${closed}`));
  };
  await selectCalendarView(ui, '3日表示');
  const divider = date => ui.nodes().find(node => node.props.testID === `calendar-chore-divider:${date}`);
  assert.equal(divider(day).props.pointerEvents, 'none');
  assert.ok(divider(next));
  const empty = addDays(day, 2);
  assert.equal(ui.nodes().some(node => node.props.accessibilityLabel === label(empty, 'を開く')), false);
  assert.equal(divider(empty), undefined);
  await ui.press(label(day, 'を開く'));
  await layoutCalendarChores(ui, day, 4 * 44);
  const pane = find(ui, 'calendar-fixed-chores');
  assert.equal(descendants(find(ui, 'calendar-timeline')).some(node => node === pane), false);
  assert.equal(descendants(pane).filter(node => node.props?.accessibilityLabel?.endsWith('の家事一覧')).length, 1);
  checkColumn(day, next);
  await ui.press(label(next, 'を開く'));
  await layoutCalendarChores(ui, next, 44);
  assert.ok(ui.text().includes(`${name} ${day}`));
  assert.ok(ui.text().includes(`${name} ${next}`));
  assert.equal(ui.button(label(day, 'を閉じる')).props.accessibilityState.expanded, true);
  const list = date => ui.nodes().find(node => node.props.accessibilityLabel === label(date, '一覧'));
  list(day).props.onContentSizeChange(105, 4 * 44);
  await ui.flush();
  assert.equal(list(day).props.showsVerticalScrollIndicator, false, 'four rows fit when the day still has room for the timeline');
  assert.equal(list(day).props.scrollEnabled, false, 'a fully visible list does not scroll into empty space');
  list(day).props.onContentSizeChange(105, 660);
  list(next).props.onContentSizeChange(105, 44);
  await ui.flush();
  assert.ok(divider(day), 'the boundary stays visible while that day is open');
  assert.equal(list(day).props.scrollEnabled, true);
  assert.equal(list(day).props.bounces, false, 'a fling past the final chore keeps the list visible');
  assert.equal(list(day).props.showsVerticalScrollIndicator, true);
  assert.equal(list(next).props.showsVerticalScrollIndicator, false);
  assert.equal(ui.nodes().some(node => node.props.accessibilityLabel?.startsWith(label(day, '一覧の'))), false);
  const visibleChoreHeight = () => Object.assign({}, ...find(ui, `calendar-chore-column:${day}`).props.style.flat().filter(Boolean)).height;
  const viewport = find(ui, 'calendar-viewport');
  const oldChoreHeight = visibleChoreHeight();
  viewport.props.onLayout({ nativeEvent: { layout: { height: 400 } } });
  await ui.flush();
  assert.ok(visibleChoreHeight() < oldChoreHeight, 'a smaller content viewport caps a long chore list above the controls');
  viewport.props.onLayout({ nativeEvent: { layout: { height: 600 } } });
  await ui.flush();
  await ui.press(label(next, 'を閉じる'));
  checkColumn(day, next);
  await ui.press(label(day, 'を閉じる'));
  assert.equal(ui.nodes().some(node => node.props.testID === 'calendar-fixed-chores'), false);
});
for (const platform of ['ios', 'android']) test(`${platform} one and two day timelines recover readable names beside a long appointment`, async t => {
  const rows = [
    event({ id: 'continuing', title: '前夜からの作業', startDate: addDays(day, -1), startMinute: 19 * 60, endDate: addDays(day, 1), endMinute: 7 * 60 }),
    event({ id: 'exhibition', title: 'まちの写真展', startMinute: 600, endMinute: 675 }),
    event({ id: 'meeting', title: 'オンライン編集会議', startMinute: 620, endMinute: 665 }),
    event({ id: 'visit', title: '台所の設備点検', startMinute: 635, endMinute: 690 }),
    event({ id: 'lunch', title: '昼休みの散歩', startMinute: 730, endMinute: 750 }),
    event({ id: 'reading', title: '読書会・会場変更', startMinute: 900, endMinute: 960 }),
  ];
  const opened = [];
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    layoutEffect: effect => effect(), props: { today: day, timeZone: 'Asia/Tokyo', dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null,
      local: binding({ snapshot: { events: rows, exceptions: [], drafts: [], categories: [] }, prepareDraft: draft => {
        opened.push(draft);
        return draft;
      } }) } });
  t.after(() => ui.unmount());
  const frame = node => Object.assign({}, ...node.props.style.flat(Infinity).filter(Boolean));
  for (const [mode, columns] of [['1日表示', 1], ['2日表示', 2]]) {
    await selectCalendarView(ui, mode);
    const clock = find(ui, 'calendar-now-clock');
    assert.match(clock.props.accessibilityLabel, /^現在 /u);
    const rail = find(ui, `calendar-duration-continuing:${rows[0].startDate}`);
    assert.equal(frame(rail).top, 0);
    const hourHeight = frame(find(ui, 'calendar-hour-11')).top - frame(find(ui, 'calendar-hour-10')).top;
    assert.ok(Math.abs(frame(rail).height - hourHeight * 24.5) < 1e-6);
    for (const item of rows.slice(1)) {
      const card = find(ui, `calendar-movable-${item.id}:${day}`);
      const nodes = ui.nodes();
      assert.ok(nodes.indexOf(find(ui, 'calendar-now-rule')) < nodes.indexOf(card), 'current time does not paint over names');
      assert.ok(frame(card).width > (390 - 44) / columns / 2);
      await ui.press(`${item.title}を編集`);
      assert.equal(opened.at(-1).eventId, item.id);
      await ui.press('閉じる');
    }
    rail.props.onPress(); await ui.flush();
    assert.equal(opened.at(-1).eventId, 'continuing');
    await ui.press('閉じる');
  }
});

for (const platform of ['ios', 'android']) test(`${platform} adjacent timed cards share the lane boundary and keep a complete leading edge for short events`, async t => {
  const rows = [event({ id: 'reading-hour', title: '図書館で読書会', startMinute: 540, endMinute: 600 }),
    event({ id: 'return-books', title: '返却する本をまとめる', startMinute: 555, endMinute: 570 })];
  const opened = [];
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    layoutEffect: effect => effect(), props: { today: day, timeZone: 'Asia/Tokyo', dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null,
      local: binding({ snapshot: { events: rows, exceptions: [], drafts: [], categories: [] }, prepareDraft: draft => {
        opened.push(draft);
        return draft;
      } }) } });
  t.after(() => ui.unmount());
  await selectCalendarView(ui, '1日表示');
  const frame = node => Object.assign({}, ...node.props.style.flat(Infinity).filter(Boolean));
  const [long, short] = rows.map(row => frame(find(ui, `calendar-movable-${row.id}:${day}`)));
  assert.equal(parseFloat(long.left) + parseFloat(long.width), parseFloat(short.left));
  assert.ok(short.borderLeftWidth > 0, 'the short card uses a single shape for its colored edge and background');
  assert.equal(ui.nodes().some(node => node.props.testID === `calendar-duration-return-books:${day}`), false);
  const hour = frame(find(ui, 'calendar-hour-10')).top - frame(find(ui, 'calendar-hour-9')).top;
  assert.ok(Math.abs(short.top - long.top - hour / 4) < 1e-6, 'the second event still starts exactly 15 minutes later');
  for (const row of rows) {
    await ui.press(`${row.title}を編集`);
    assert.equal(opened.at(-1).eventId, row.id);
    await ui.press('閉じる');
  }
});

for (const platform of ['ios', 'android']) test(`${platform} short overlaps after midnight only narrow their own labels`, async t => {
  const windows = [[0, 400], [0, 420], [0, 5], [65, 110], [75, 100]];
  const rows = windows.map(([start, end], index) => event({
    id: `midnight-${index}`, title: `深夜の予定 ${index + 1}`, startMinute: start, endMinute: end,
  }));
  const local = binding({ snapshot: { events: rows, exceptions: [], categories: [], drafts: [] } });
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    width: 360, layoutEffect: effect => effect(), props: {
      today: day, timeZone: 'Asia/Tokyo', local, dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null,
    } });
  t.after(() => ui.unmount());
  const style = node => Object.assign({}, ...node.props.style.flat(Infinity).filter(Boolean));
  for (const mode of ['3日表示', '7日表示']) {
    await selectCalendarView(ui, mode);
    if (mode === '7日表示') {
      find(ui, 'calendar-week').props.onLayout({ nativeEvent: { layout: { width: 360 } } });
      await ui.flush();
    }
    const [first, second, short] = rows.slice(0, 3).map(row => style(find(ui, `calendar-movable-${row.id}:${day}`)));
    const cluster = ui.nodes().find(node => node.props.accessibilityLabel === `${formatJapaneseDate(day)} 01:05、重なった予定2件を開く`);
    const collisionCards = cluster ? [style(cluster)] : rows.slice(3).map(row => style(find(ui, `calendar-movable-${row.id}:${day}`)));
    for (const [index, label] of [first, second].entries()) {
      const rail = style(find(ui, `calendar-duration-${rows[index].id}:${day}`));
      assert.equal(rail.top, 0);
      assert.equal(label.left, rail.left + rail.width);
      if (mode === '3日表示') assert.ok(collisionCards.every(card => label.width > card.width));
      assert.ok(label.top >= rail.top && label.top + label.height <= rail.top + rail.height);
      assert.ok([short, ...collisionCards].every(card => label.top >= card.top + card.height || label.top + label.height <= card.top));
    }
    if (collisionCards.length === 2) {
      const [a, b] = collisionCards;
      assert.ok(a.left !== b.left || a.top + a.height <= b.top || b.top + b.height <= a.top);
      for (const row of rows.slice(3)) assert.ok(ui.button(`${row.title}を編集`));
    }
    for (const row of rows.slice(0, 3)) assert.ok(ui.button(`${row.title}を編集`));
  }
});

for (const platform of ['ios', 'android']) test(`${platform} cramped timeline columns reveal every title without altering the duration rails`, async t => {
  const entries = [[600, 675], [620, 665], [635, 690]].map(([startMinute, endMinute], index) =>
    event({ id: `scaled-${index}`, title: ['まちの写真展', 'オンライン編集会議', '台所の設備点検'][index], startMinute, endMinute }));
  const open = [];
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    width: 411, fontScale: 1.15, layoutEffect: effect => effect(), props: {
      today: day, timeZone: 'Asia/Tokyo', dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null,
      local: binding({ snapshot: { events: entries, exceptions: [], drafts: [], categories: [] }, prepareDraft: draft => {
        open.push(draft);
        return draft;
      } }),
    } });
  t.after(() => ui.unmount());
  await selectCalendarView(ui, '3日表示');
  const label = `${formatJapaneseDate(day)} 10:00、重なった予定3件を開く`;
  assert.ok(ui.button(label));
  const flat = node => Object.assign({}, ...node.props.style.flat(Infinity).filter(Boolean));
  for (const item of entries) {
    const rail = flat(find(ui, `calendar-duration-${item.id}:${day}`));
    const hourHeight = flat(find(ui, 'calendar-hour-11')).top - flat(find(ui, 'calendar-hour-10')).top;
    assert.ok(Math.abs(rail.top - item.startMinute / 60 * hourHeight) < 1e-6);
    await ui.press(label);
    const match = ui.nodes().find(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.startsWith(`${item.title}、`));
    assert.ok(match);
    await ui.press(match.props.accessibilityLabel);
    assert.equal(open.at(-1).eventId, item.id);
    assert.equal(open.at(-1).value.startMinute, item.startMinute);
    await ui.press('閉じる');
  }
});

for (const platform of ['ios', 'android']) test(`${platform} only committed day swipes animate and reduce motion keeps them instant`, async t => {
  for (const reduceMotion of [false, true]) {
    const timings = [], selected = [];
    const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
      reduceMotion, onTiming: (value, config) => timings.push({ value, config }), layoutEffect: effect => effect(),
      props: { selectedDate: day, today: day, timeZone: 'Asia/Tokyo', local: binding(), dayInfo: () => ({ loaded: true, total: 0 }),
        renderChores: () => null, onSelectDate: date => selected.push(date) } });
    t.after(() => ui.unmount());
    const swipe = async (translationX, translationY, canceled) => {
      const gesture = ui.nodes().find(node => node.type === 'NativeGestureDetector').props.gesture;
      gesture.onActivate({ x: 200, translationX: 0, numberOfPointers: 1 });
      gesture.onDeactivate({ translationX, translationY, canceled });
      await ui.flush();
    };
    for (const mode of ['1日表示', '2日表示', '3日表示']) {
      await selectCalendarView(ui, mode);
      timings.length = 0; selected.length = 0;
      await swipe(-90, 0, true);
      await swipe(-26, 0, false);
      assert.deepEqual(timings, []);
      assert.deepEqual(selected, []);
      await swipe(-90, 0, false);
      await swipe(90, 0, false);
      assert.deepEqual(selected, [addDays(day, 1), day]);
      assert.equal(timings.length, reduceMotion ? 0 : 2);
      assert.ok(timings.every(({ value, config }) => value === 0 && config.reduceMotion === 'system'));
    }
  }
});

for (const platform of ['ios', 'android']) test(`${platform} the selected holiday uses the same date color as any selected day`, async t => {
  const regular = '2026-11-22', holiday = '2026-11-23';
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    layoutEffect: effect => effect(), props: { today: regular, timeZone: 'Asia/Tokyo', local: binding(),
      dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null } });
  t.after(() => ui.unmount());
  await selectCalendarView(ui, '3日表示');
  const label = day => `${formatJapaneseDate(day, { year: true, weekday: true })}を表示${day === holiday ? '、祝日：勤労感謝の日' : ''}`;
  const color = node => Object.assign({}, ...node.props.style.flat(Infinity).filter(Boolean)).color;
  const number = day => color(ui.button(label(day)).children[1].children[0]);
  const heading = day => color(find(ui, `calendar-time-heading-${day}`));
  const regularSelected = number(regular);
  const selectedHeading = heading(regular);
  assert.notEqual(number(holiday), regularSelected);
  assert.notEqual(heading(holiday), selectedHeading);
  await ui.press(label(holiday));
  assert.equal(number(holiday), regularSelected);
  assert.equal(heading(holiday), selectedHeading);
  assert.match(ui.text(), /勤労感謝の日/u);
});

for (const platform of ['ios', 'android']) test(`${platform} tapping the last visible day selects it without moving the three day range or its timeline`, async t => {
  const start = '2026-11-23', last = '2026-11-25';
  const selected = [], drafts = [];
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform, layoutEffect: effect => effect(),
    props: { today: start, timeZone: 'Asia/Tokyo', dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null,
      onSelectDate: date => selected.push(date), local: binding({ prepareDraft: draft => { drafts.push(draft); return draft; } }) } });
  t.after(() => ui.unmount());
  await selectCalendarView(ui, '3日表示');
  const headers = () => ui.nodes().flatMap(node => node.props.testID?.startsWith('calendar-time-heading-')
    ? [node.props.testID.slice('calendar-time-heading-'.length)] : []);
  const timeline = find(ui, 'calendar-timeline').props.ref;
  assert.deepEqual(headers(), [start, '2026-11-24', last]);
  await ui.press('2026年11月25日（水）を表示');
  assert.deepEqual(headers(), [start, '2026-11-24', last]);
  assert.equal(find(ui, 'calendar-timeline').props.ref, timeline);
  assert.equal(ui.button('2026年11月25日（水）を表示').props.accessibilityValue.text, '選択日');
  await ui.press('予定を追加');
  assert.equal(drafts.at(-1).value.startDate, last);
  await ui.press('閉じる');
  const gesture = ui.nodes().find(node => node.type === 'NativeGestureDetector').props.gesture;
  gesture.onActivate({ x: 200, translationX: 0, numberOfPointers: 1 });
  gesture.onDeactivate({ translationX: -90, translationY: 0, canceled: false });
  await ui.flush();
  assert.deepEqual(headers(), ['2026-11-24', last, '2026-11-26']);
  assert.deepEqual(selected, [last, '2026-11-26']);
});

for (const platform of ['ios', 'android']) test(`${platform} the two day timeline keeps its range when selecting an already visible day across months`, async t => {
  const first = '2026-11-30', second = '2026-12-01';
  const firstLabel = '2026年11月30日（月）を表示';
  const secondLabel = '2026年12月1日（火）を表示';
  const selections = [];
  const props = { today: first, selectedDate: first, timeZone: 'Asia/Tokyo', local: binding(), dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null,
    onSelectDate: date => { selections.push(date); props.selectedDate = date; } };
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    effect: effect => effect(), layoutEffect: effect => effect(), effectDependencies: true, props });
  t.after(() => ui.unmount());
  await selectCalendarView(ui, '2日表示');
  const offsets = [];
  const ref = find(ui, 'calendar-timeline').props.ref;
  ref.current = { scrollToOffset: value => offsets.push(value.offset) };
  find(ui, 'calendar-timeline').props.onLayout({ nativeEvent: { layout: { height: 350 } } });
  find(ui, 'calendar-timeline-days').props.onLayout({ nativeEvent: { layout: { height: 12 } } });
  find(ui, 'calendar-timeline').props.onContentSizeChange();
  await ui.flush();
  assert.equal(offsets.length, 1);
  const previousOffsets = [...offsets];
  const checkRange = () => {
    find(ui, `calendar-time-heading-${first}`);
    find(ui, `calendar-time-heading-${second}`);
    assert.deepEqual(offsets, previousOffsets);
  };
  await ui.press(secondLabel);
  checkRange();
  assert.equal(ui.button(secondLabel).props.accessibilityValue.text, '選択日');
  assert.deepEqual(selections, [second]);
  props.selectedDate = first;
  ui.render();
  await ui.flush();
  checkRange();
  assert.match(ui.button(firstLabel).props.accessibilityValue.text, /選択日/u);
  props.selectedDate = second;
  ui.render();
  await ui.flush();
  checkRange();
  assert.equal(ui.button(secondLabel).props.accessibilityValue.text, '選択日');
  assert.deepEqual(selections, [second]);
});

for (const platform of ['ios', 'android']) test(`${platform} compact multi-day all-day labels stay anchored when chores open below them`, async t => {
  const middle = addDays(day, 1), right = addDays(day, 2);
  const rows = [event({ id: 'spanning', title: '家族の旅行', allDay: true, endDate: right }),
    event({ id: 'one', title: '文化祭', allDay: true, startDate: middle, endDate: middle })];
  const local = binding({ snapshot: { events: rows, exceptions: [], categories: [], drafts: [] } });
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    layoutEffect: effect => effect(), props: { today: day, timeZone: 'Asia/Tokyo', local,
      dayInfo: () => ({ loaded: true, total: 1 }), renderChores: date => `${date}の家事` } });
  t.after(() => ui.unmount());
  const style = node => Object.assign({}, ...[typeof node.props.style === 'function' ? node.props.style({ pressed: false }) : node.props.style].flat(Infinity).filter(Boolean));
  const titleStart = title => ui.button(`${title}を編集`).children.find(node => node.props.testID === 'calendar-all-day-title').props.style.left;
  const openOrClose = (date, open) => ui.press(`${formatJapaneseDate(date, { year: true })}の家事を${open ? '開く' : '閉じる'}`);
  for (const mode of ['3日表示', '7日表示']) {
    await selectCalendarView(ui, mode);
    const bar = () => style(ui.button('家族の旅行を編集'));
    const original = bar();
    const leftStart = titleStart('家族の旅行');
    const singleStart = titleStart(rows[1].title);
    for (const date of [middle, day, right]) {
      if (mode === '7日表示') {
        await ui.press(`${formatJapaneseDate(date, { year: true })}の家事一覧`);
        assert.ok(ui.text().includes(`${date}の家事`));
        await ui.press('家事一覧を閉じる');
      }
      else await openOrClose(date, true);
      assert.equal(titleStart('家族の旅行'), leftStart);
      assert.equal(titleStart(rows[1].title), singleStart);
      assert.equal(bar().left, original.left);
      assert.equal(bar().width, original.width);
    }
    if (mode === '3日表示') for (const date of [day, middle, right]) await openOrClose(date, false);
  }
});

for (const platform of ['ios', 'android']) test(`${platform} weekly all-day rows and clock stay aligned when a chore list opens`, async t => {
  const middle = addDays(day, 1), right = addDays(day, 2), empty = addDays(day, 3), adjacent = addDays(day, -1);
  const dates = [adjacent, day, middle, right, empty];
  const rows = [
    event({ id: 'trip', title: '家族の旅行', allDay: true, endDate: right }),
    event({ id: 'festival', title: '文化祭', allDay: true, startDate: middle, endDate: middle }),
    event({ id: 'holiday', title: '休暇', allDay: true, startDate: adjacent, endDate: adjacent }),
    event({ id: 'night', title: '深夜便', startDate: empty, endDate: empty, startMinute: 5, endMinute: 20 }),
  ];
  const opened = [];
  let scrollY = 0;
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    layoutEffect: effect => effect(), nativeScrollOffset: () => scrollY, props: {
      today: day, timeZone: 'Asia/Tokyo', dayInfo: date => ({ loaded: true, total: date === adjacent ? 0 : 9 }), renderChores: date => `${date}の家事`,
      local: binding({ snapshot: { events: rows, exceptions: [], categories: [], drafts: [] },
        prepareDraft: draft => { opened.push(draft); return draft; } }),
    } });
  t.after(() => ui.unmount());
  await selectCalendarView(ui, '7日表示');
  const style = node => Object.assign({}, ...[typeof node.props.style === 'function' ? node.props.style({ pressed: false }) : node.props.style].flat(Infinity).filter(Boolean));
  const insets = () => dates.map(date => style(find(ui, `calendar-week-time:${date}`)).transform[0].translateY);
  const band = () => ui.button('家族の旅行を編集');
  const titleStart = () => band().children.find(node => node.props.testID === 'calendar-all-day-title').props.style.left;
  const bar = style(band()), title = titleStart();
  const before = insets();
  assert.ok(before[0] > 0);
  assert.deepEqual(before, dates.map(() => before[0]), 'dates with different all-day events or no chores share the same clock origin');
  const label = date => `${formatJapaneseDate(date, { year: true })}の家事一覧`;
  assert.equal(ui.nodes().some(node => node.props.accessibilityLabel === label(adjacent)), false);
  const allDayBand = find(ui, 'calendar-fixed-all-day');
  assert.equal(before[4], style(allDayBand).height + style(ui.button(label(empty))).minHeight);
  for (const date of [day, empty]) {
    await ui.press(label(date));
    assert.ok(ui.text().includes(`${date}の家事`));
    await ui.press('家事一覧を閉じる');
    assert.deepEqual(insets(), before, 'opening a chore list preserves the complete time grid');
    assert.equal(ui.nodes().some(node => node.props.testID === 'calendar-fixed-chores'), false);
    assert.equal(style(band()).left, bar.left);
    assert.equal(style(band()).width, bar.width);
    assert.equal(titleStart(), title);
  }
  await ui.press('深夜便を編集');
  assert.equal(opened.at(-1).value.startMinute, 5);
  await ui.press('閉じる');
  await ui.press('家族の旅行を編集');
  assert.equal(opened.at(-1).eventId, 'trip');
  await ui.press('閉じる');
  scrollY = 300;
  ui.render();
  assert.deepEqual(insets(), dates.map(() => 0), 'clock rows align once scrolled past the opening hours');
});

for (const platform of ['ios', 'android']) test(`${platform} a weekly timed drag respects local panels near midnight`, async t => {
  const source = addDays(day, 1);
  const rows = [event({ id: 'night', title: '深夜の連絡', startDate: source, endDate: source, startMinute: 7, endMinute: 30 })];
  const writes = [];
  const local = binding({ snapshot: { events: rows, exceptions: [], categories: [], drafts: [] },
    saveEvent: async draft => { writes.push(draft); } });
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    layoutEffect: effect => effect(), props: { today: day, timeZone: 'Asia/Tokyo', local,
      dayInfo: date => ({ loaded: true, total: date === day ? 4 : 0 }), renderChores: date => `${date}の家事` } });
  t.after(() => ui.unmount());
  await selectCalendarView(ui, '7日表示');
  find(ui, 'calendar-week').props.onLayout({ nativeEvent: { layout: { width: 350 } } });
  const label = `${formatJapaneseDate(day, { year: true })}の家事一覧`;
  await ui.press(label);
  await ui.press('家事一覧を閉じる');
  const surface = () => find(ui, `calendar-movable-night:${source}`);
  const timeColumn = find(ui, `calendar-week-time:${day}`);
  const hourHeight = timeColumn.children[1].props.style.at(-1).top;
  const begin = async () => {
    const press = ui.button('深夜の連絡を編集').props;
    const touch = { nativeEvent: { pageX: 210, pageY: 10 } };
    press.onPressIn(touch);
    press.onLongPress(touch);
    await ui.flush();
    surface().props.onPanResponderGrant();
  };
  const gesture = { dx: 0, dy: 0, numberActiveTouches: 1 };
  const point = dy => ({ nativeEvent: { pageX: 160, pageY: 10 + dy } });
  await begin();
  surface().props.onPanResponderRelease(point(-hourHeight), gesture);
  await ui.flush();
  assert.equal(writes.length, 0, 'a drop above the timeline must never round into a hidden midnight slot');
  await begin();
  const inset = date => Object.assign({}, ...find(ui, `calendar-week-time:${date}`).props.style.flat(Infinity).filter(Boolean)).transform[0].translateY;
  const move = point(inset(day) - inset(source) + hourHeight / 6);
  surface().props.onPanResponderMove(move, gesture);
  await ui.flush();
  assert.match(ui.text(), /11\/11 00:17/u);
  surface().props.onPanResponderRelease(move, gesture);
  await ui.flush();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].value.startDate, day);
  assert.equal(writes[0].value.startMinute, 17);
});

for (const platform of ['ios', 'android']) test(`${platform} all-day panels align while a full chore list stays in its own day column in two and three day mode`, async t => {
  const next = addDays(day, 1);
  const allDay = event({ id: 'first-day-all-day', allDay: true, title: '初日の終日予定' });
  const rows = Array.from({ length: 9 }, (_, index) => `検査用の家事 ${index + 1}`);
  let y = 0;
  const ui = screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    layoutEffect: effect => effect(), nativeScrollOffset: () => y, props: {
      today: day, timeZone: 'Asia/Tokyo', dayInfo: date => ({ loaded: true, total: date === day ? rows.length : 0 }),
      renderChores: () => rows, local: binding({ snapshot: { events: [allDay], exceptions: [], categories: [], drafts: [] } }),
    } });
  t.after(() => ui.unmount());
  const style = node => Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean));
  const offset = date => style(find(ui, `calendar-detail-time:${date}`)).transform[0].translateY;
  const label = `${formatJapaneseDate(day, { year: true })}の家事`;
  for (const mode of ['2日表示', '3日表示']) {
    y = 0; await selectCalendarView(ui, mode);
    const bandHeight = style(find(ui, 'calendar-fixed-all-day')).height;
    const withOwnToggle = offset(day);
    assert.ok(bandHeight > 0);
    assert.equal(offset(next), bandHeight);
    assert.equal(style(find(ui, 'calendar-timeline-days')).height ?? 0, 0, 'the shared all-day band must not add a second copy of its height to the scroll content');
    await ui.press(`${label}を開く`);
    await layoutCalendarChores(ui, day, 396);
    assert.equal(style(find(ui, `calendar-chore-column:${day}`)).height, 396, 'space available for a full chore list must be used');
    assert.equal(offset(day), withOwnToggle + 396);
    assert.equal(offset(next), bandHeight);
    assert.match(ui.text(), /検査用の家事 9/u);
    y = 120; ui.render();
    assert.equal(offset(day), offset(next), 'the two clock grids align after scrolling below the opening hours');
    await ui.press(`${label}を閉じる`);
  }
});

for (const [platform, ...testNames] of [
  ['ios', 'ios week mode shows seven dated timeline columns and navigates by complete weeks without writing events', 'ios seven day mode retains seven aligned columns with horizontal rules and puts clocks inside appointments', 'ios three day mode keeps all three dates selected across a week boundary and slides by one day', 'ios weekly empty slot uses that weekday and clock and does not save until the normal save action', 'ios week drag uses the existing move authority and undo and releases both scroll directions', 'ios week mode preserves all-day metadata unknown chores and timed chore actions without allowing protected drags'],
  ['android', 'android week mode shows seven dated timeline columns and navigates by complete weeks without writing events', 'android seven day mode retains seven aligned columns with horizontal rules and puts clocks inside appointments', 'android three day mode keeps all three dates selected across a week boundary and slides by one day', 'android weekly empty slot uses that weekday and clock and does not save until the normal save action', 'android week drag uses the existing move authority and undo and releases both scroll directions', 'android week mode preserves all-day metadata unknown chores and timed chore actions without allowing protected drags']
]) {
  const make = (local, options = {}) => screenHarness('src/features/calendar/planner-calendar.tsx', { exportName: 'PlannerCalendar', platform,
    layoutEffect: effect => effect(), ...options, props: { today: day, selectedDate: day, timeZone: 'Asia/Tokyo', local,
      dayInfo: () => ({ loaded: true, total: 0 }), renderChores: () => null, ...options.props } });
  test(testNames[0], async t => {
    const writes = [], selected = [], local = binding({ saveEvent: async draft => writes.push(draft) });
    const before = structuredClone(local.snapshot);
    const ui = make(local, { props: { onSelectDate: date => selected.push(date) } }); t.after(() => ui.unmount());
    await selectCalendarView(ui, '7日表示'); find(ui, 'calendar-week');
    assert.equal(ui.nodes().filter(node => node.props.accessibilityLabel?.endsWith('の空き時間に予定を追加')).length, 7);
    assert.equal(ui.button('カレンダーの表示を選択').props.accessibilityValue.text, '7日');
    ui.button('会議を編集'); await ui.press('次の7日間'); assert.equal(selected.at(-1), '2026-11-18');
    await ui.press('前の7日間'); assert.equal(selected.at(-1), day); await ui.press('今日');
    assert.deepEqual(writes, []); assert.deepEqual(local.snapshot, before);
    await ui.press('月表示に戻る'); find(ui, 'calendar-weeks');
  });
  test(testNames[1], async t => {
    const calls = []; let recenter;
    const props = { date: day, currentMinute: null, defaultMinute: 540, dragging: false, activeDay: null, hourHeight: 60, timelineColumns: new Map(),
      onChangeWeek() {}, onReady: value => { recenter = value; }, onScroll() {}, renderHeading: date => date, renderSummary: () => null, renderDay: (day, days, width) => `${day}:${days.length}:${width}` };
    const ui = screenHarness('src/features/calendar/calendar-week.tsx', { exportName: 'CalendarWeek', platform, layoutEffect: effect => effect(), props });
    t.after(() => ui.unmount());
    find(ui, 'calendar-week-time-scroll').props.ref.current = { scrollTo: value => calls.push(value) };
    recenter(18 * 60); assert.equal(calls.length, 0, 'a destination received before layout must wait');
    find(ui, 'calendar-week').props.onLayout({ nativeEvent: { layout: { width: 350 } } }); await ui.flush();
    find(ui, 'calendar-week-time-scroll').props.onLayout({ nativeEvent: { layout: { height: 400 } } }); await ui.flush();
    assert.ok(calls.at(-1).y > 12 * 60); assert.match(ui.text(), /2026-11-11:7:50/u);
    assert.equal(ui.nodes().some(node => node.props.horizontal), false);
    assert.equal(find(ui, 'calendar-week-heading').children.filter(row => typeof row === 'object').length, 7);
    const rows = ui.nodes().filter(node => node.type === 'View' && node.props.pointerEvents === 'none');
    assert.ok(rows.length >= 25, 'time rows retain their horizontal boundaries');
    assert.equal(ui.nodes().filter(node => node.props.testID?.startsWith('calendar-week-hour-')).length, 25);
    assert.match(ui.text(), /09:00.*24:00/us);
    const before = calls.length; ui.render(); assert.equal(calls.length, before, 'repaint must retain the current scroll');
    props.rangeStart = addDays(calendarWeekDays(day)[0], 1); ui.render();
    assert.equal(calls.length, before, 'shifting the seven dates should keep the same vertical scroll position');
    recenter(9 * 60); assert.equal(calls.length, before + 1, 'an explicit jump still recenters the time');
  });
  test(`${platform} week grid puts each hour on the closest free central rule, clear of short cards and continuations`, async t => {
    const [,,left, center, right] = calendarWeekDays(day);
    const appointments = [
      event({ id: 'short', startMinute: 585, endMinute: 590, startDate: center, endDate: center }),
      event({ id: 'left', startMinute: 635, endMinute: 695, startDate: left, endDate: left }),
      event({ id: 'center', startMinute: 630, endMinute: 750, startDate: center, endDate: center }),
      event({ id: 'right', startMinute: 690, endMinute: 750, startDate: right, endDate: right }),
      event({ id: 'left-noon', startMinute: 710, endMinute: 750, startDate: left, endDate: left }),
      event({ id: 'overnight', startMinute: 1380, endMinute: 40, startDate: center, endDate: right }),
    ];
    const ui = make(binding({ snapshot: { events: appointments, exceptions: [], categories: [], drafts: [] } }));
    t.after(() => ui.unmount());
    await selectCalendarView(ui, '7日表示');
    find(ui, 'calendar-week').props.onLayout({ nativeEvent: { layout: { width: 350 } } }); await ui.flush();
    const labels = date => {
      const children = find(ui, `calendar-week-time:${date}`).children;
      return children.flatMap(node => node?.children ?? []).map(node => node?.props?.testID);
    };
    assert.ok(labels(center).includes('calendar-week-hour-9'));
    assert.ok(labels(left).includes('calendar-week-hour-10'), 'a five-minute event still occupies its minimum displayed height');
    assert.ok(labels(right).includes('calendar-week-hour-11'));
    assert.equal(ui.nodes().some(node => node.props.testID === 'calendar-week-hour-12'), false, 'all three central columns are occupied');
    assert.ok(labels(left).includes('calendar-week-hour-24'), 'the overnight preview still occupies midnight');
    assert.equal(ui.nodes().some(node => node.props.testID === 'calendar-week-hour-25'), false);
  });
  test(`${platform} swiping shifts all seven visible days by one and keeps the selected day in its column`, async t => {
    const dates = [], tabs = [];
    const display = createCalendarDisplayStore();
    t.after(() => display.dispose());
    const ui = make(binding(), { props: { selectedDate: '2026-12-31', onSelectDate: date => dates.push(date), onNavigate: tab => tabs.push(tab), preview: { preferences: { display }, currentMinute: 0 } } });
    t.after(() => ui.unmount());
    await selectCalendarView(ui, '7日表示');
    const days = () => ui.nodes().filter(node => node.props.testID?.startsWith('calendar-week-time:'))
      .map(node => node.props.testID.slice(-10));
    assert.deepEqual(days().filter((_, index) => index % 6 === 0), ['2026-12-27', '2027-01-02']);
    const pan = async (dx, dy = 0, canceled = false) => {
      const gesture = ui.nodes().find(node => node.type === 'NativeGestureDetector').props.gesture;
      assert.equal(gesture.enabled, true);
      gesture.onActivate({ x: 370, translationX: 0, numberOfPointers: 1 });
      gesture.onDeactivate({ translationX: dx, translationY: dy, canceled });
      await ui.flush();
    };
    await pan(-100);
    assert.equal(dates.at(-1), '2027-01-01');
    assert.deepEqual(days().filter((_, index) => index % 6 === 0), ['2026-12-28', '2027-01-03']);
    assert.match(ui.text(), /2026年12月28日〜2027年1月3日/u);
    const after = [...dates];
    await pan(0, -100); await pan(-100, 0, true);
    assert.deepEqual(dates, after);
    await pan(100);
    assert.equal(dates.at(-1), '2026-12-31');
    assert.equal(days()[0], '2026-12-27');
    assert.deepEqual(tabs, []);
    display.select('month'); await ui.flush();
    await openCalendarDay(ui, '2026-12-14', { chores: false });
    assert.equal(days()[0], '2026-12-13', 'opening a different day after the display reset starts a new week');
  });
  test(testNames[2], async t => {
    const selected = [], ui = make(binding(), { props: { selectedDate: '2026-11-14', onSelectDate: date => selected.push(date) } });
    t.after(() => ui.unmount());
    await selectCalendarView(ui, '3日表示');
    assert.equal(ui.nodes().filter(node => node.props.accessibilityLabel?.endsWith('の空き時間に予定を追加')).length, 3);
    const dates = ui.nodes().filter(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.includes('を表示') && node.props.accessibilityState?.selected);
    assert.equal(dates.length, 3); assert.ok(dates.some(node => node.props.accessibilityValue.text.includes('表示中の3日目')));
    const gesture = ui.nodes().find(node => node.type === 'NativeGestureDetector').props.gesture;
    gesture.onActivate({ x: 200, translationX: 0, numberOfPointers: 1 });
    gesture.onDeactivate({ translationX: -100, translationY: 0, canceled: false });
    await ui.flush();
    assert.equal(selected.at(-1), '2026-11-15');
    await selectCalendarView(ui, '7日表示'); find(ui, 'calendar-week');
  });
  test(testNames[3], async t => {
    const writes = []; const ui = make(binding({ saveEvent: async draft => writes.push(draft) })); t.after(() => ui.unmount());
    await selectCalendarView(ui, '7日表示');
    const slot = ui.nodes().find(node => node.props.accessibilityLabel === '2026年11月13日の空き時間に予定を追加');
    assert.ok(slot); slot.props.onLongPress({ nativeEvent: { locationY: 0 } }); await ui.flush(); assert.equal(writes.length, 0);
    await ui.change('予定名', '深夜の予定'); await ui.press('予定を保存');
    assert.equal(writes.length, 1); assert.equal(writes[0].value.startDate, '2026-11-13'); assert.equal(writes[0].value.startMinute, 0);
  });
  test(testNames[4], async t => {
    const writes = [], local = binding({ saveEvent: async draft => {
      writes.push(draft);
      local.snapshot = { ...local.snapshot, events: [{ ...local.snapshot.events[0], ...draft.value, revision: local.snapshot.events[0].revision + 1 }] };
    } });
    const ui = make(local);
    t.after(() => ui.unmount());
    await selectCalendarView(ui, '7日表示'); const card = () => ui.nodes().find(node => node.props.testID?.startsWith('calendar-movable-'));
    find(ui, 'calendar-week').props.onLayout({ nativeEvent: { layout: { width: 350 } } }); await ui.flush();
    ui.button('会議を編集').props.onLongPress(); await ui.flush(); card().props.onPanResponderGrant();
    assert.equal(find(ui, 'calendar-week-time-scroll').props.scrollEnabled, false);
    // Clock labels are centered on their rules and may be drawn in a different column.
    const cardStyle = Object.assign({}, ...card().props.style.flat(Infinity).filter(Boolean));
    const displayedHour = cardStyle.top * 60 / local.snapshot.events[0].startMinute;
    card().props.onPanResponderRelease(null, { dx: 1000, dy: displayedHour }); await ui.flush();
    assert.equal(writes.length, 1); assert.equal(writes[0].value.startDate, '2026-11-14'); assert.equal(writes[0].value.startMinute, 660);
    assert.equal(find(ui, 'calendar-week-time-scroll').props.scrollEnabled, true);
    assert.ok(contains(find(ui, 'calendar-action-dock'), ui.button('移動を元に戻す')), 'Undo stays alongside Today after the real drag commits');
    await ui.press('移動を元に戻す');
    assert.equal(writes.length, 2);
    assert.equal(writes[1].value.startDate, day);
    assert.equal(writes[1].value.startMinute, 600);
    assert.equal(local.snapshot.events[0].startDate, day);
  });
  test(testNames[5], async t => {
    let opened = 0;
    const ui = make(binding({ snapshot: { events: [event({ readOnly: true }), event({ id: 'all', title: '旅行', allDay: true }), event({ id: 'birthday', title: '誕生日', birthday: true, allDay: true })], exceptions: [], categories: [], drafts: [] } }), { props: {
      dayInfo: date => ({ loaded: date !== day, total: date === day ? undefined : 1 }), renderChores: date => `家事:${date}`,
      timedChores: [{ id: 'chore', name: '時刻付き家事', start: Date.parse(`${day}T12:00:00+09:00`), end: Date.parse(`${day}T12:30:00+09:00`), onOpen: () => opened++ }],
    } }); t.after(() => ui.unmount());
    await selectCalendarView(ui, '7日表示');
    assert.match(ui.text(), /未取得/u);
    assert.match(ui.button('旅行を編集').props.accessibilityHint, /終日/u);
    ui.button('誕生日を編集');
    assert.equal(ui.button('会議を編集').props.onLongPress, undefined);
    await ui.press('時刻付き家事を編集'); assert.equal(opened, 1);
    assert.equal(ui.button('時刻付き家事を編集').props.onLongPress, undefined);
    await ui.press('2026年11月10日の家事一覧'); assert.match(ui.text(), /家事:2026-11-10/u);
  });
}
