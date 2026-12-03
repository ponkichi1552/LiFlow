import assert from 'node:assert/strict';
import { formatJapaneseDate } from '../../src/domain/scheduling/local-date.ts';

/** Model an actual native scroll, date tap and optional expansion on the real screen. */
export async function scrollCalendarToDate(screen, date) {
  let list = screen.nodes().find(node => node.props.testID === 'calendar-weeks');
  if (!list) { await screen.press('月表示に戻る'); list = screen.nodes().find(node => node.props.testID === 'calendar-weeks'); }
  assert.ok(list, 'the month must have its native virtualized week list');
  let index = list.props.data.findIndex(row => row.days.includes(date));
  while (index < 0) {
    const before = list.props.data;
    list.props.onScrollBeginDrag();
    const backwards = date < before[0].days.find(Boolean);
    if (backwards) list.props.onStartReached(); else list.props.onEndReached();
    screen.render();
    list = screen.nodes().find(node => node.props.testID === 'calendar-weeks');
    const after = list.props.data;
    assert.ok(backwards ? after[0].id < before[0].id : after.at(-1).id > before.at(-1).id, `date outside scrollable calendar: ${date}`);
    index = list.props.data.findIndex(row => row.days.includes(date));
  }
  list.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: list.props.getItemLayout(list.props.data, index).offset } } }); screen.render();
}
export async function selectCalendarView(screen, label) {
  await screen.press('カレンダーの表示を選択'); await screen.press(label);
}
export function calendarChoreScroll(screen, day) {
  const column = screen.nodes().find(node => node.props.testID === `calendar-chore-column:${day}`);
  const label = `${formatJapaneseDate(day, { year: true })}の家事一覧`;
  const search = node => {
    if (!node || typeof node !== 'object') return undefined;
    if (node.props.accessibilityLabel === label) return node;
    for (const child of node.children ?? []) {
      const match = search(child);
      if (match) return match;
    }
  };
  return search(column);
}
export async function layoutCalendarChores(screen, day, height = 396) {
  const scroll = calendarChoreScroll(screen, day);
  assert.ok(scroll, `missing native chore list for ${day}`);
  scroll.props.onContentSizeChange(100, height);
  await screen.flush();
}
export function scrollCalendarMonthWheel(screen, unit, value) {
  const list = screen.nodes().find(node => node.props.testID === `calendar-${unit}-wheel`);
  assert.ok(list);
  const index = list.props.data.indexOf(value);
  assert.ok(index > 0, `missing ${unit} ${value}`);
  const event = { nativeEvent: { contentOffset: { x: 0, y: list.props.getItemLayout(list.props.data, index - 1).offset } } };
  list.props.onScrollBeginDrag(event);
  list.props.onScroll(event);
  list.props.onMomentumScrollEnd(event);
}
export async function jumpCalendarMonth(screen, year, month) {
  await screen.press('表示する年と月を選択');
  scrollCalendarMonthWheel(screen, 'year', year);
  scrollCalendarMonthWheel(screen, 'month', month);
  await screen.flush();
  await screen.press(`${year}年${month}月へ移動`);
}
export async function openCalendarDay(screen, date, { chores = true } = {}) {
  await scrollCalendarToDate(screen, date);
  const label = formatJapaneseDate(date, { year: true });
  const day = screen.nodes().find(node => node.props.accessibilityRole === 'button' && (node.props.accessibilityLabel === label || node.props.accessibilityLabel?.startsWith(`${label}、`)));
  assert.ok(day, `missing visible calendar date ${date}`); await day.props.onPress(); await screen.flush();
  const expand = `${formatJapaneseDate(date, { year: true })}の家事を開く`;
  if (chores && screen.nodes().some(node => node.props.accessibilityLabel === expand)) {
    await screen.press(expand);
    if (calendarChoreScroll(screen, date)) await layoutCalendarChores(screen, date);
  }
}
export async function moveCalendarMonth(screen, direction) {
  const list = screen.nodes().find(node => node.props.testID === 'calendar-weeks'); assert.ok(list);
  list.props.onAccessibilityAction({ nativeEvent: { actionName: direction > 0 ? 'increment' : 'decrement' } }); await screen.flush();
}
