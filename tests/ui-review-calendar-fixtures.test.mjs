import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { layoutCalendarChores, selectCalendarView } from './helpers/calendar-ui.mjs';

const filename = 'src/features/development/ui-review/calendar-review.tsx';
const make = (scenario, options) => screenHarness(filename, { exportName: 'CalendarReview', props: { scenario }, ...options });
const controls = (ui, label) => ui.nodes().filter(node => node.props.accessibilityLabel === label);
const sourceHints = (ui, label) => controls(ui, label).map(node => node.props.accessibilityHint);
const descendants = node => (node.children ?? []).flatMap(child => typeof child === 'object' ? [child, ...descendants(child)] : []);
const mirror = '洗面所の鏡を拭くの予定日を変更';
const filter = 'リビングと寝室のエアコンのフィルターと吹き出し口を順番に掃除する';

for (const platform of ['ios', 'android']) test(`${platform} adjacent overnight chore rounds keep separate dates and preview their full title when it fits`, async t => {
  const ui = make('week', platform === 'android'
    ? { platform, width: 1080 / 2.625, fontScale: 1.15, pixelRatio: 2.625 } : { platform, width: 390 });
  t.after(() => ui.unmount());
  const title = '洗濯乾燥機のフィルターを確認する';
  for (const date of ['27', '28']) {
    const entry = controls(ui, `${title}を編集`).find(node => node.props.accessibilityValue.text.startsWith(`11月${date}日、23:45`));
    assert.ok(entry, `separate starting occurrence on November ${date}`);
    assert.match(entry.props.accessibilityValue.text, /00:05$/u);
    const label = descendants(entry).find(node => node.type === 'Text' && node.props.ellipsizeMode === 'clip' && node.props.importantForAccessibility !== 'no-hide-descendants');
    assert.equal(label.children.join(''), title);
    const type = Object.assign({}, ...[label.props.style].flat(Infinity).filter(Boolean));
    const cell = ui.nodes().find(node => node.props.testID?.startsWith('calendar-movable-chore-time:') && descendants(node).includes(entry));
    assert.ok(cell);
    const geometry = Object.assign({}, ...[cell.props.style].flat(Infinity).filter(Boolean));
    const innerWidth = geometry.width - geometry.borderLeftWidth - (geometry.paddingLeft ?? geometry.paddingHorizontal) - geometry.paddingHorizontal;
    assert.ok(label.props.numberOfLines * Math.floor(innerWidth / type.fontSize) >= [...title].length,
      'the full title fits in the measured bounds of its own date');
    entry.props.onPress();
    await ui.flush();
    assert.ok(ui.button('詳細を閉じる'));
    assert.match(ui.text(), /23:45/u);
    assert.equal(ui.button('開始日を選択').props.accessibilityValue.text, `2026/11/${date}`);
    assert.equal(ui.button('終了日を選択').props.accessibilityValue.text, `2026/11/${Number(date) + 1}`);
    await ui.press('詳細を閉じる');
  }
});

for (const platform of ['ios', 'android']) test(`${platform} calendar offers one tap to review a deferred personal change in every calendar view`, async t => {
  const ui = make('google-conflict', { platform });
  t.after(() => ui.unmount());
  const entry = '個人予定の変更を確認（1件）';
  assert.doesNotMatch(ui.text(), /予定の変更を選ぶ/);
  for (const mode of ['1日表示', '2日表示', '3日表示', '7日表示', 'リスト表示']) {
    await selectCalendarView(ui, mode);
    ui.button(entry);
  }
  await ui.press(entry);
  assert.match(ui.text(), /予定の変更を選ぶ.*図書館で読書会.*09:00〜10:00.*11:00〜12:00/u);
  await ui.press('あとで確認');
  assert.doesNotMatch(ui.text(), /予定の変更を選ぶ/);
  await ui.press(entry);
  await ui.press('Googleを採用');
  assert.equal(controls(ui, entry).length, 0);
  assert.doesNotMatch(ui.text(), /予定の変更を選ぶ/);
});

test('month and seven day calendars show each collection icon and name on one line', t => {
  for (const scenario of ['month', 'week']) {
    const ui = make(scenario);
    t.after(() => ui.unmount());
    for (const [name, display, glyph] of [['燃えるごみ', '可燃', 'flame'], ['古紙', '古紙', 'doc.text'],
      ['びん・缶', 'びん・缶', null], ['陶磁器・ガラス', '割れ物', null]]) {
      const label = controls(ui, name).find(node => node.type === 'Text');
      assert.equal(label?.props.numberOfLines, 1, `${scenario}: ${name} stays on one line`);
      assert.equal(label.children.join(''), display);
      const group = ui.nodes().find(node => node.children?.includes(label));
      assert.ok(group?.children.some(node => glyph === null ? node.type === 'Svg' : node.type === 'SymbolView' && node.props.name.ios === glyph),
        `${scenario}: ${name} keeps its icon`);
    }
  }
});

for (const scenario of ['three', 'week']) test(`${scenario} uses the selected date color on a birthday that is today`, async t => {
  const ui = make(scenario);
  t.after(() => ui.unmount());
  const date = day => ui.nodes().find(node => node.props.accessibilityRole === 'button'
    && node.props.accessibilityLabel?.startsWith(`2026年11月${day}日`) && node.props.accessibilityState?.selected !== undefined);
  const dateColor = day => {
    const number = descendants(date(day)).find(node => node.type === 'Text' && node.children.join('') === `${day}`);
    return Object.assign({}, ...[number.props.style].flat(Infinity).filter(Boolean)).color;
  };
  assert.equal(date(23).props.accessibilityState.selected, true);
  const birthdaySelected = dateColor(23);
  await ui.press(date(24).props.accessibilityLabel);
  assert.equal(date(24).props.accessibilityState.selected, true);
  assert.equal(dateColor(24), birthdaySelected);
  assert.notEqual(dateColor(23), birthdaySelected);
  await ui.press(date(23).props.accessibilityLabel);
  assert.equal(dateColor(23), birthdaySelected);
});

test('three review opens mixed-source chores and reschedules only the selected fixture occurrence', async t => {
  const ui = make('three');
  t.after(() => ui.unmount());
  assert.equal(ui.button('2026年11月23日の家事を閉じる').props.accessibilityState.expanded, true);
  await layoutCalendarChores(ui, '2026-11-23');
  assert.deepEqual(sourceHints(ui, mirror).map(hint => hint.split('。')[0]).sort(), ['個人の家事', '共有の家事']);

  const edit = `${filter}の予定日を変更`;
  const contents = descendants(ui.button(edit));
  const texts = contents.filter(node => node.type === 'Text');
  const measurement = texts.find(node => node.props.onTextLayout);
  const title = texts.find(node => node !== measurement);
  assert.equal(title.children.join(''), filter);
  assert.equal(title.props.numberOfLines, 2);
  assert.equal(title.props.ellipsizeMode, 'clip');
  assert.equal(measurement.props.importantForAccessibility, 'no-hide-descendants');
  assert.equal(measurement.props.numberOfLines, 3, 'the third line is measured outside the two-line preview');
  assert.equal(contents.some(node => node.type === 'SymbolView' || node.type === 'Svg' || node.props.accessibilityRole === 'button'), false);
  measurement.props.onTextLayout({ nativeEvent: { lines: [{}, {}] } });
  ui.render();
  assert.equal(descendants(ui.button(edit)).some(node => node.type === 'Svg'), false);
  measurement.props.onTextLayout({ nativeEvent: { lines: [{}, {}, {}] } });
  ui.render();
  assert.ok(descendants(ui.button(edit)).some(node => node.type === 'LinearGradient'), 'only overflowing names fade');
  await ui.press('2026年11月25日の家事を開く');
  await layoutCalendarChores(ui, '2026-11-25', 220);
  const guide = ui.button('玄関の靴をそろえるの説明を開く');
  assert.ok(!descendants(guide).some(node => node.type === 'SymbolView'));
  await ui.press('2026年11月25日の家事を閉じる');
  await ui.press(edit);
  await ui.press('2026/11/24を選択');
  await ui.press('今回の予定日を保存');
  assert.equal(controls(ui, edit).length, 0);
  await ui.press('2026年11月24日の家事を開く');
  await layoutCalendarChores(ui, '2026-11-24', 264);
  assert.equal(controls(ui, edit).length, 1);
  await ui.press('2026年11月24日の家事を閉じる');
  assert.equal(controls(ui, edit).length, 0);

  const fresh = make('three');
  t.after(() => fresh.unmount());
  await layoutCalendarChores(fresh, '2026-11-23');
  assert.equal(controls(fresh, edit).length, 1);
});

for (const platform of ['ios', 'android']) test(`${platform} week review shows the full chore names and completion status in a date popover`, async t => {
  const ui = make('week', { platform });
  t.after(() => ui.unmount());
  const label = '2026年11月23日の家事一覧';
  assert.equal(ui.button(label).props.accessibilityState.expanded, false);
  assert.match(ui.button(label).props.accessibilityValue.text, /9件/);
  await ui.press(label);
  assert.ok(ui.text().includes(filter));
  assert.ok(ui.nodes().some(node => node.props.testID === 'calendar-week-chore-popover'));
  assert.equal(ui.nodes().some(node => node.type === 'Modal'), false);
  const rows = ui.nodes().find(node => node.props.testID === 'calendar-chore-popover-rows');
  assert.ok(rows);
  assert.ok(!descendants(rows).includes(ui.button('家事一覧を閉じる')));
  assert.ok(!descendants(rows).some(node => node.props?.accessibilityRole === 'header'));
  const names = ui.nodes().map(node => node.props.accessibilityLabel).filter(Boolean);
  assert.ok(names.includes('洗面所の鏡を拭く、個人、未完了'));
  assert.ok(names.includes('洗面所の鏡を拭く、共有、未完了'));
  assert.ok(names.some(name => name.endsWith('、完了')));
  assert.equal(ui.nodes().some(node => node.props.testID === 'calendar-fixed-chores'), false);
  await ui.press('家事一覧を閉じる');
  assert.ok(!ui.text().includes(filter));
});

for (const platform of ['ios', 'android']) test(`${platform} the personal fixture uses the app date controls and applies only the saved sample change`, async t => {
  let picker;
  const ui = make('three', { platform, datePicker: value => { picker = value; } });
  const timed = make('overlap', { platform });
  t.after(() => { ui.unmount(); timed.unmount(); });
  await layoutCalendarChores(ui, '2026-11-23');
  const changeDate = '洗濯物を畳んで明日の着替えをそろえるの予定日を変更';
  await ui.press(changeDate);
  assert.equal(ui.button('今回の予定日を保存').props.disabled, true);
  const newDate = new Date('2026-11-26T00:00:00Z');
  if (platform === 'ios') {
    const wheel = ui.nodes().find(node => node.type === 'DateTimePicker');
    assert.equal(wheel.props.display, 'spinner');
    wheel.props.onValueChange({}, newDate);
  } else {
    await ui.press('今回の予定日を選択');
    picker.onValueChange({}, newDate);
  }
  await ui.flush();
  await ui.press('今回の予定日を保存');
  assert.equal(controls(ui, changeDate).length, 0);

  await timed.press('洗濯乾燥機のフィルターを確認するを編集');
  assert.match(timed.text(), /日時を変更/u);
  for (const field of ['開始日', '開始時刻', '終了日', '終了時刻']) timed.button(`${field}を選択`);
  assert.match(timed.text(), /23:45/u);
  assert.match(timed.text(), /00:05/u);
  assert.equal(timed.button('今回の予定日時を保存').props.disabled, true);
});

test('calendar review searches fixture memos, inspects personal and shared events, and keeps device preferences isolated', async t => {
  const access = [];
  const ui = make('list', { platform: 'android', navigate: method => access.push(method),
    mocks: { 'expo-sqlite/kv-store': { __esModule: true, default: {
      getItemSync: key => { access.push(key); return null; }, setItemSync: key => access.push(key),
    } } } });
  t.after(() => ui.unmount());
  assert.match(ui.text(), /勤労感謝の日/u);
  assert.match(ui.text(), /古紙/u);
  assert.ok(ui.nodes().some(node => node.props.accessibilityRole === 'header' && node.props.accessibilityLabel?.endsWith('自分の誕生日')));
  assert.equal(controls(ui, '自分の誕生日を編集').length, 0);
  await ui.press('家族の旅行と帰省を編集');
  assert.match(ui.text(), /共有 · 家族の予定/u);
  assert.match(ui.text(), /11月22日.*11月25日.*終日/u);
  await ui.press('詳細を閉じる');
  await ui.press('予定を検索する');
  await ui.change('予定を検索', '筆記具');
  await ui.press('検索語を消去');
  assert.equal(controls(ui, '予定を検索')[0].props.value, '');
  assert.equal(controls(ui, '検索語を消去').length, 0);
  await ui.change('予定を検索', '筆記具');
  const result = ui.nodes().find(node => node.props.accessibilityLabel?.includes('写真展') && node.props.accessibilityLabel.endsWith('の検索結果を開く'));
  assert.ok(result);
  await ui.press(result.props.accessibilityLabel);
  const appointment = ui.nodes().find(node => node.props.accessibilityLabel?.includes('写真展') && node.props.accessibilityLabel.endsWith('を編集'));
  assert.ok(appointment);
  await ui.press(appointment.props.accessibilityLabel);
  assert.match(ui.text(), /個人 · 学校/u);
  assert.match(ui.text(), /午後のワークショップ用の用紙と筆記具/u);
  await ui.press('詳細を閉じる');
  await ui.press('カレンダーの表示を選択');
  assert.equal(controls(ui, '予定名の日時表現を省略').length, 0);
  await ui.press('表示の選択を閉じる');
  assert.deepEqual(access, []);
});

test('partial calendar shows only available chores and empty calendar has no fixture results', async t => {
  const partial = make('partial');
  const empty = make('empty');
  t.after(() => { partial.unmount(); empty.unmount(); });
  await layoutCalendarChores(partial, '2026-11-23');
  assert.match(partial.text(), /個人家事は未取得/u);
  assert.deepEqual(sourceHints(partial, mirror).map(hint => hint.split('。')[0]), ['共有の家事']);
  await partial.press('2026年11月24日の家事を開く');
  await layoutCalendarChores(partial, '2026-11-24', 220);
  assert.ok(sourceHints(partial, mirror).some(hint => hint.startsWith('個人の家事')));
  assert.match(partial.text(), /この日の個人家事は未取得/u);
  await partial.press('2026年11月23日の家事を閉じる');
  assert.doesNotMatch(partial.text(), /この日の個人家事は未取得/u);
  assert.match(empty.text(), /予定なし/u);
  assert.equal(empty.nodes().some(node => node.props.accessibilityLabel?.includes('日の家事を開く')), false);
  await empty.press('予定を検索する');
  await empty.change('予定を検索', '洗面所');
  assert.match(empty.text(), /一致する予定・家事はありません/u);
});

test('the midnight overlap review can open each of the three continuing entries and return with one back action', async t => {
  let exits = 0;
  const ui = make('overlap', { props: { scenario: 'overlap', onExit: () => { exits++; } } });
  t.after(() => ui.unmount());
  assert.equal(ui.button('2026年11月23日の家事を開く').props.accessibilityState.expanded, false);
  assert.ok(ui.nodes().some(node => node.props.testID === 'calendar-duration-review-exhibition:2026-11-23'),
    'a late conflict during the same long event does not force daytime labels into side-by-side cards');
  assert.ok(!ui.nodes().some(node => node.props.testID === 'calendar-duration-review-reading:2026-11-23'),
    'the standalone reading title uses one frame beside the ongoing rail');
  ui.button('朝の連絡を編集');
  ui.button('荷物の受け取りを編集');
  for (const name of ['夜行列車で移動', '前夜から翌々朝までのキャンプ当番', '洗濯乾燥機のフィルターを確認する']) {
    assert.ok(ui.button(`${name}を編集`));
    await ui.press(`${name}を編集`);
    assert.ok(ui.button('詳細を閉じる'));
    await ui.press('詳細を閉じる');
  }
  await ui.press('UI確認用データ一覧へ戻る');
  assert.equal(exits, 1);
});
