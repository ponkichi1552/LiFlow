import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { loadNativeModule } from './helpers/native-module.mjs';

// Resolve the compiler from the installed SDK; npm may keep its dependency nested under expo.
const requireExpo = createRequire(import.meta.resolve('expo/package.json'));
const { transformSync } = requireExpo('@babel/core');
const { widgetsPlugin } = requireExpo('babel-preset-expo/build/plugins/widgets-plugin.js');

function loadWidgetLayout(platform, clock = Date, name = 'NextChoreWidget') {
  const filename = new URL(`../src/platform/widgets/${name}.${platform}.tsx`, import.meta.url);
  const { ast } = transformSync(readFileSync(filename, 'utf8'), {
    filename: filename.pathname,
    babelrc: false,
    configFile: false,
    ast: true,
    code: false,
    plugins: [
      ['@babel/plugin-transform-typescript', { isTSX: true }],
      ['@babel/plugin-transform-react-jsx', { runtime: 'automatic' }],
      widgetsPlugin,
    ],
  });
  const declaration = ast.program.body
    .filter((node) => node.type === 'VariableDeclaration')
    .flatMap((node) => node.declarations)
    .find((node) => node.id.name === name);
  assert.equal(declaration?.init.type, 'TemplateLiteral');
  const layout = declaration.init.quasis[0].value.cooked;
  const jsx = (type, props, key) => ({ type, props, key });
  const globals = { _jsx: jsx, _jsxs: jsx, _Fragment: 'Fragment', Date: clock, shapes: { rectangle: () => ({}) } };
  for (const component of ['Button', 'Column', 'HStack', 'Image', 'Rectangle', 'Row', 'Spacer', 'Text', 'VStack', 'ZStack']) {
    globals[component] = component;
  }
  for (const modifier of ['background', 'border', 'buttonStyle', 'containerBackground', 'fillMaxWidth', 'font', 'height', 'width',
    'foregroundStyle', 'lineLimit', 'padding', 'paddingAll', 'accessibilityHidden', 'accessibilityLabel', 'contentShape',
    'cornerRadius', 'fixedSize', 'frame', 'offset', 'privacySensitive', 'strikethrough', 'widgetURL']) {
    globals[modifier] = (...args) => ({ modifier, args });
  }
  // Native widget execution receives only the serialized function and SDK globals.
  return runInNewContext(`(${layout})`, globals);
}

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.props?.children)];
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('widget links focus the selected date in the ordinary calendar regardless of old view hints', () => {
  const destinations = [];
  let params;
  const { default: route } = loadNativeModule('src/app/widget-calendar.tsx', {
    'expo-router': {
      router: { replace: destination => destinations.push(destination) },
      useLocalSearchParams: () => params,
    },
    react: { useEffect: run => run() },
    '../domain/scheduling/local-date': {
      localDateFromDate: () => '2026-12-02',
      parseLocalDate: value => { if (value !== '2026-12-03') throw new Error('invalid date'); },
    },
  });
  params = { date: '2026-12-03', view: 'day' };
  route();
  params = { date: 'invalid' };
  route();
  assert.deepEqual(destinations.map(({ pathname, params: { calendarJump, ...fields } }) => {
    assert.match(calendarJump, /^widget:\d+$/u);
    return { pathname, ...fields };
  }), [
    { pathname: '/(tabs)/explore', calendarDate: '2026-12-03', calendarMinute: '' },
    { pathname: '/(tabs)/explore', calendarDate: '2026-12-02', calendarMinute: '' },
  ]);
});

test('the small iOS chore widget fits two tasks and shows a recent check when room remains', () => {
  const layout = loadWidgetLayout('ios');
  const props = {
    chores: [{ id: 'overdue', name: '期限を過ぎた長い家事名', completed: false, entry: { status: 'overdue' } },
      { id: 'later', name: 'ほかの家事', completed: false }, { id: 'hidden', name: 'さらに次の家事', completed: false }],
    pendingCount: 5, pendingWidgetCompletionIds: [], remainingCount: 3,
  };
  const env = { widgetFamily: 'systemSmall', colorScheme: 'dark' };
  const render = input => nodes(layout(input, env));
  const text = tree => tree.filter(row => row.type === 'Text').map(row => row.props.children);
  const tree = render(props);
  assert.ok(text(tree).includes('残り5件'));
  assert.ok(text(tree).includes('期限超過'));
  assert.ok(text(tree).includes('ほかの家事'));
  assert.ok(!text(tree).includes('さらに次の家事'));
  const action = tree.find(row => row.type === 'Button');
  assert.equal(action.props.target, 'complete:overdue');
  const update = plain(action.props.onPress());
  assert.equal(update.pendingCount, 4);
  assert.deepEqual(update.pendingWidgetCompletionIds, ['overdue']);
  const checked = render({ ...props, ...update });
  assert.ok(text(checked).includes('残り4件'));
  assert.ok(text(checked).includes('さらに次の家事'));
  assert.ok(!text(checked).includes('期限を過ぎた長い家事名'));
  const nextAction = checked.find(row => row.type === 'Button');
  assert.equal(nextAction.props.target, 'complete:later');
  const second = render({ ...props, ...update, ...plain(nextAction.props.onPress()) });
  assert.ok(second.some(row => row.type === 'Image' && row.props.systemName === 'checkmark.square.fill'));
  assert.ok(text(second).includes('さらに次の家事'));
});

test('the Android chore widget shows priority and remaining count and updates it after a single tap', () => {
  const layout = loadWidgetLayout('android');
  const props = { chores: [{ id: 'late', name: 'フィルターの掃除', entry: { status: 'overdue' }, completed: false },
    { id: 'next', name: '次の家事', completed: false }],
    pendingCount: 3, pendingWidgetCompletionIds: [], remainingCount: 2 };
  const render = input => nodes(layout(input, { colorScheme: 'dark' }));
  const tree = render(props);
  const short = nodes(layout(props, { contentHeight: 64 }));
  assert.equal(short.filter(node => node.type === 'Button').length, 1);
  assert.ok(short.some(node => node.type === 'Text' && node.props.children === '残り3件'));
  assert.ok(tree.some(node => node.type === 'Text' && node.props.children === '期限超過' && node.props.color === '#FF9C9C'));
  assert.ok(tree.some(node => node.type === 'Text' && node.props.children === '残り3件'));
  const update = tree.find(node => node.type === 'Button').props.onClick();
  assert.equal(update.pendingCount, 2);
  const updated = render({ ...props, ...update });
  assert.ok(!updated.some(node => node.type === 'Text' && node.props.children === '期限超過'));
  assert.ok(updated.some(node => node.type === 'Text' && node.props.children === '☑'));
});

test('the iOS calendar widget opens its displayed day and hides expired titles', () => {
  let now = 99;
  class Clock extends Date { static now() { return now; } }
  const layout = loadWidgetLayout('ios', Clock, 'TodayCalendarWidget');
  const next = { time: '22:30', endTime: '23:20', title: 'サンプル予定', colors: { light: { backgroundColor: '#EFE5F5', accent: '#8049AC' } } };
  const second = { time: '終日', title: '資料提出' };
  const third = { time: '23:00', title: '三番目の予定' };
  const props = { date: '2026-12-01', dateLabel: '12月1日（火）', rows: [next, second, third, { time: '23:30', title: '四番目の予定' }],
    day: { start: 480, end: 1440, allDay: second, allDayCount: 1, timed: [{ ...next, start: 1350, end: 1400, lane: 0 }], hidden: 0 },
    compactRows: [next, second, third], nextRemaining: 1, remaining: 0, contentUntil: 101, accessUntil: 100 };
  const route = view => view.props.modifiers.find(modifier => modifier.modifier === 'widgetURL').args[0];
  const labels = view => nodes(view).filter(row => row.type === 'Text').map(row => row.props.children);
  const small = layout(props, { widgetFamily: 'systemSmall' });
  assert.equal(route(small), 'houseworkplanner:///widget-calendar?date=2026-12-01');
  assert.ok(!nodes(small).some(row => row.props?.systemName === 'chevron.right'));
  assert.ok(labels(small).includes('サンプル予定'));
  assert.ok(!labels(small).includes('ほか1件'));
  assert.ok(labels(small).includes('資料提出'));
  assert.ok(labels(small).includes('三番目の予定'));
  assert.ok(!labels(small).includes('四番目の予定'));
  assert.ok(labels(small).includes('22:30–23:20'));
  assert.ok(nodes(small).some(row => row.type === 'Rectangle' && row.props.modifiers.some(modifier =>
    modifier.modifier === 'foregroundStyle' && modifier.args[0] === '#8049AC')));
  const medium = layout(props, { widgetFamily: 'systemMedium' });
  assert.ok(labels(medium).includes('三番目の予定'));
  assert.ok(labels(medium).includes('22:30–23:20'));
  assert.ok(labels(medium).includes('終日'));
  const large = layout(props, { widgetFamily: 'systemLarge' });
  assert.equal(route(large), route(small));
  assert.ok(!labels(large).includes('8:00'));
  assert.ok(labels(large).includes('22:00'));
  assert.ok(labels(large).includes('22:30–23:20'));
  assert.ok(nodes(large).some(row => row.props?.modifiers?.some(modifier =>
    modifier.modifier === 'background' && modifier.args[0] === '#EFE5F5')));
  const previousPreference = layout(props, { widgetFamily: 'systemMedium', configuration: { display: 'date' } });
  assert.ok(labels(previousPreference).includes('22:30–23:20'));
  assert.ok(labels(layout({ ...props, compactRows: undefined, next }, { widgetFamily: 'systemSmall' })).includes(next.title));
  now = 100;
  const expired = layout(props, { widgetFamily: 'systemMedium' });
  assert.equal(route(expired), 'houseworkplanner:///widget-calendar');
  assert.ok(labels(expired).includes('アプリで契約を確認'));
  assert.ok(!labels(expired).includes('サンプル予定'));
});

for (const platform of ['android', 'ios']) {
  test(`${platform} shows the next scheduled chore after today is done and hides it for an expired snapshot`, () => {
    const layout = loadWidgetLayout(platform);
    const props = { chores: [{ id: 'today', name: '今日の洗濯', completed: true }], pendingCount: 0,
      upcomingChore: { dateLabel: '12月5日（土）', heading: '12月5日の家事', name: '次の洗濯', estimatedMinutes: 15 }, pendingWidgetCompletionIds: [] };
    const render = data => nodes(layout(data, { widgetFamily: 'systemSmall', contentHeight: 65 }));
    const labels = view => view.filter(node => node.type === 'Text').map(node => node.props.children);
    assert.ok(labels(render(props)).includes('12月5日の家事'));
    assert.ok(labels(render(props)).includes('次の洗濯'));
    assert.ok(!labels(render(props)).includes('12月5日（土）'));
    assert.ok(!labels(render(props)).includes('今日は完了'));
    if (platform === 'ios') {
      assert.ok(labels(render(props)).includes('約15分'));
      assert.ok(render(props)[0].props.modifiers.some(modifier => modifier.modifier === 'containerBackground' &&
        modifier.args[0] === '#E4F7FC'));
    }
    assert.ok(!render(props).some(node => node.type === 'Button'));
    assert.ok(!labels(render({ ...props, contentStale: true })).includes('次の洗濯'));
  });

  test(`${platform} a widget never labels yesterday as today or accepts its delayed button after local midnight`, () => {
    let now = new Date(2026, 10, 5, 23, 59, 59).getTime();
    class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
    const layout = loadWidgetLayout(platform, Clock);
    const props = { chores: [{ id: 'old', name: '昨日の家事', completed: false }], pendingWidgetCompletionIds: ['before-midnight'],
      remainingCount: 0, displayDate: '2026-11-05', contentUntil: new Date(2026, 10, 6).getTime() };
    const button = nodes(layout(props)).find(node => node.type === 'Button'); assert.ok(button);
    now += 2000;
    const stale = nodes(layout(props)); assert.equal(stale.filter(node => node.type === 'Button').length, 0);
    assert.ok(stale.some(node => node.type === 'Text' && node.props.children === 'アプリで更新'));
    assert.ok(!stale.some(node => node.type === 'Text' && node.props.children === '昨日の家事'));
    const late = (button.props.onClick ?? button.props.onPress)();
    assert.equal(late.contentStale, true); assert.deepEqual(plain(late.pendingWidgetCompletionIds), ['before-midnight']);
    const refreshed = nodes(layout({ ...props, displayDate: '2026-11-06', contentUntil: new Date(2026, 10, 7).getTime() }));
    assert.equal(refreshed.filter(node => node.type === 'Button').length, 1);
    // A device time-zone change can change the calendar date before the old absolute deadline.
    assert.equal(nodes(layout({ ...props, displayDate: '2026-11-05', contentUntil: now + 86400_000 })).filter(node => node.type === 'Button').length, 0);
  });
  test(`${platform} expired widget snapshots hide chores and reject a late completion without discarding earlier pending actions`, () => {
    const layout = loadWidgetLayout(platform);
    const props = { chores: [{ id: 'late', name: '非公開の家事', completed: false }], pendingWidgetCompletionIds: ['earlier'], remainingCount: 1, updatedAt: '', accessUntil: Date.now() - 1 };
    const expired = nodes(layout(props));
    assert.equal(expired.filter(node => node.type === 'Button').length, 0);
    assert.ok(!expired.filter(node => node.type === 'Text').some(node => node.props.children === '非公開の家事'));
    props.accessUntil = Date.now() + 60_000;
    const button = nodes(layout(props)).find(node => node.type === 'Button');
    props.accessUntil = 0;
    const result = (button.props.onClick ?? button.props.onPress)();
    assert.deepEqual(plain(result.pendingWidgetCompletionIds), ['earlier']);
    assert.equal(result.subscriptionLocked, true); assert.deepEqual(plain(result.chores), []);
  });
  test(`${platform} widget renders chores in its isolated runtime`, () => {
    const layout = loadWidgetLayout(platform);
    const tree = layout({
      chores: [
        { id: 'pending', name: 'エアコンのフィルターを掃除する', completed: false },
        { id: 'done', name: '洗濯をする', completed: true },
      ],
      pendingWidgetCompletionIds: [],
      remainingCount: 2,
      updatedAt: '2026-10-24T03:00:00.000Z',
    });
    const rendered = nodes(tree);
    const text = rendered.filter((node) => node.type === 'Text').map((node) => node.props.children);
    assert.ok(text.includes('エアコンのフィルターを掃除する'));
    assert.ok(!text.includes('洗濯をする'));
    const buttons = rendered.filter((node) => node.type === 'Button');
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].props.target, 'complete:pending');
  });

  test(`${platform} widget completion updates the row and preserves pending actions`, () => {
    const layout = loadWidgetLayout(platform);
    const props = {
      chores: [
        { id: 'first', name: '一つ目の家事', completed: true },
        { id: 'second', name: '二つ目の家事', completed: false },
      ],
      pendingWidgetCompletionIds: ['first'],
      remainingCount: 1,
      updatedAt: '2026-10-24T03:00:00.000Z',
    };
    const button = nodes(layout(props)).find((node) => node.type === 'Button');
    const updated = (button.props.onClick ?? button.props.onPress)();
    assert.deepEqual(plain(updated.chores), [
      { id: 'first', name: '一つ目の家事', completed: true },
      { id: 'second', name: '二つ目の家事', completed: true },
    ]);
    assert.deepEqual(plain(updated.pendingWidgetCompletionIds), ['first', 'second']);
    assert.equal(props.chores[1].completed, false);
    assert.equal(nodes(layout({ ...props, ...updated })).filter((node) => node.type === 'Button').length, 0);
    const complete = nodes(layout({ ...props, ...updated, pendingCount: 0 }));
    assert.ok(complete.some(node => node.type === 'Text' && node.props.children === 'すべて完了'));
    assert.ok(!complete.some(node => node.type === 'Text' && node.props.children === '一つ目の家事'));
  });

  test(`${platform} widget renders the empty state before any snapshot is published`, () => {
    const layout = loadWidgetLayout(platform);
    const tree = layout({});
    assert.ok(nodes(tree).some((node) => node.type === 'Text' && node.props.children === '今日の家事なし'));
    assert.equal(nodes(tree).filter((node) => node.type === 'Button').length, 0);
  });
}

for (const platform of ['android', 'ios']) test(`${platform} an explicit owner timezone uses its published midnight and keeps legacy device-date checks separate`, () => {
  let now = Date.parse('2026-11-05T01:00:00Z');
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const layout = loadWidgetLayout(platform, Clock);
  const props = { chores: [{ id: 'owner', name: '本人の今日', completed: false }], pendingWidgetCompletionIds: [], remainingCount: 0,
    displayDate: '2026-11-04', displayTimeZone: 'Pacific/Honolulu', contentUntil: Date.parse('2026-11-05T10:00:00Z') };
  const button = nodes(layout(props)).find(node => node.type === 'Button'); assert.ok(button);
  assert.equal((button.props.onClick ?? button.props.onPress)().chores[0].completed, true);
  now = props.contentUntil;
  assert.equal(nodes(layout(props)).filter(node => node.type === 'Button').length, 0);
  assert.equal((button.props.onClick ?? button.props.onPress)().contentStale, true);
  assert.equal(nodes(layout({ ...props, contentUntil: NaN })).filter(node => node.type === 'Button').length, 0);
});

test('the iOS large calendar widget keeps short consecutive appointments readable', () => {
  const layout = loadWidgetLayout('ios', Date, 'TodayCalendarWidget');
  const timed = [
    { title: '短い予定1', start: 540, end: 545, lane: 0, time: '9:00' },
    { title: '短い予定2', start: 550, end: 555, lane: 0, time: '9:10' },
    { title: '短い予定3', start: 560, end: 565, lane: 0, time: '9:20' },
  ];
  const view = layout({ date: '2026-12-02', day: { start: 480, end: 1200, allDayCount: 0, hidden: 0, timed } },
    { widgetFamily: 'systemLarge' });
  const labels = nodes(view).filter(node => node.type === 'Text').map(node => node.props.children);
  for (const value of ['短い予定1', '短い予定2', '短い予定3', '9:00–9:05', '9:20–9:25']) {
    assert.ok(labels.includes(value), value);
  }
});

for (const platform of ['android', 'ios']) test(`${platform} widget brings forward queued chores after repeated single-tap completions`, () => {
  const layout = loadWidgetLayout(platform);
  let props = { chores: Array.from({ length: 5 }, (_, i) => ({ id: `row-${i}`, name: `家事${i}`, completed: false })),
    pendingCount: 5, remainingCount: 0, pendingWidgetCompletionIds: [] };
  for (let i = 0; i < 5; i++) {
    const action = nodes(layout(props, { widgetFamily: 'systemSmall' })).find(node => node.type === 'Button');
    assert.equal(action.props.target, `complete:row-${i}`);
    props = { ...props, ...(action.props.onClick ?? action.props.onPress)() };
    assert.equal(props.pendingCount, 4 - i);
  }
  assert.ok(nodes(layout(props)).some(node => node.type === 'Text' && node.props.children === 'すべて完了'));
});

test('the iOS large calendar widget shows the longest gap between visible appointments', () => {
  const layout = loadWidgetLayout('ios', Date, 'TodayCalendarWidget');
  const timed = [
    { title: '長い予定', start: 540, end: 660, lane: 0, split: true, time: '9:00' },
    { title: '同時刻の予定', start: 600, end: 630, lane: 1, split: true, time: '10:00' },
    { title: '午後の予定', start: 780, end: 840, lane: 0, time: '13:00' },
  ];
  const render = hidden => nodes(layout({ date: '2026-12-02', day: { start: 480, end: 1200, allDayCount: 0, hidden, timed } },
    { widgetFamily: 'systemLarge' })).filter(node => node.type === 'Text').map(node => node.props.children);
  assert.ok(render(0).includes('予定の合間'));
  assert.ok(render(0).includes('11:00–13:00'));
  assert.ok(!render(1).includes('予定の合間'));
});

test('the medium iOS chore widget shows estimated minutes for pending rows', () => {
  const layout = loadWidgetLayout('ios');
  const props = { chores: [{ id: 'current', name: '冷蔵庫の清掃', estimatedMinutes: 20, completed: false },
    { id: 'old', name: '朝の洗濯', estimatedMinutes: 15, completed: true }], pendingCount: 1, pendingWidgetCompletionIds: [] };
  const labels = family => nodes(layout(props, { widgetFamily: family })).filter(node => node.type === 'Text').map(node => node.props.children);
  assert.ok(labels('systemMedium').includes('約20分'));
  assert.ok(!labels('systemMedium').includes('朝の洗濯'));
  assert.ok(!labels('systemSmall').includes('約20分'));
});

test('the medium iOS chore widget offers four distinct completion targets and promotes the next chore', () => {
  const layout = loadWidgetLayout('ios');
  const chores = ['台所の掃除', '冷蔵庫の掃除', '洗濯', 'ごみ出し', 'お風呂の掃除']
    .map((name, index) => ({ id: String(index + 1), name, completed: false }));
  const props = { chores, pendingCount: 5, pendingWidgetCompletionIds: [] };
  const buttons = (data, widgetFamily) => nodes(layout(data, { widgetFamily })).filter(node => node.type === 'Button');
  const targets = (data, widgetFamily) => Array.from(buttons(data, widgetFamily), button => button.props.target);
  assert.deepEqual(targets(props, 'systemSmall'), ['complete:1', 'complete:2']);
  assert.deepEqual(targets(props, 'systemMedium'), ['complete:1', 'complete:2', 'complete:3', 'complete:4']);
  const update = plain(buttons(props, 'systemMedium')[2].props.onPress());
  assert.deepEqual(update.pendingWidgetCompletionIds, ['3']);
  assert.deepEqual(targets({ ...props, ...update }, 'systemMedium'), ['complete:1', 'complete:2', 'complete:4', 'complete:5']);
});
