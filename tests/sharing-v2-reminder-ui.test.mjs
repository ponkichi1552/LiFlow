import './helpers/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createV2ReminderEditor } from '../src/features/sharing/v2-ui/reminder-editor.ts';
import { loadNativeModule } from './helpers/native-module.mjs';
import { readFileSync } from 'node:fs';

function fixture() {
  const state = { revision: 0, preferences: { enabled: false, hour: 9, minute: 0 }, groupRevision: 'group-revision' };
  let permissions = 0, syncs = 0; const writes = []; let permitted = true;
  const runtime = { store: { async read() { return structuredClone(state); }, async save(revision, value) {
    assert.equal(revision, state.revision); writes.push(structuredClone(value));
    if (JSON.stringify(value) !== JSON.stringify(state.preferences)) { state.revision++; state.preferences = structuredClone(value); }
    return structuredClone(state);
  } }, async requestPermission() {
    permissions++;
    return permitted;
  }, async permissionStatus() { return permitted; }, async synchronize() {
    syncs++;
    return { skippedDates: [] };
  } };
  return { runtime, state, writes, permissions: () => permissions, syncs: () => syncs, permit(value) { permitted = value; } };
}
async function open(h, platform, load = async () => h.runtime, embedded = false) {
  const effects = []; const layoutEffects = []; let backs = 0;
  const props = { load, embedded, devicePermissionNoticeShown: false, onBack() { backs++; } };
  const screen = screenHarness('src/features/sharing/v2-ui/reminder-screen.tsx', { exportName: 'V2ReminderScreen', platform,
    props, mocks: { '../../calendar/calendar-field': { CalendarField: props => ({ type: 'CalendarField', props }) } }, effect: callback => effects.push(callback), layoutEffect: callback => layoutEffects.push(callback) });
  const close = effects.shift()(); for (let i = 0; i < 10; i++) await screen.flush(); for (const apply of layoutEffects) apply();
  return { screen, props, effects, close, backs: () => backs };
}
const flush = async screen => { for (let i = 0; i < 10; i++) await screen.flush(); };
const clock = screen => screen.nodes().find(node => node.type === 'CalendarField');
for (const platform of ['ios', 'android']) {
  test(`${platform} embedded shared reminders reuse the existing device permission notice`, async () => {
    const h = fixture(); h.state.preferences.enabled = true; h.permit(false);
    const ui = await open(h, platform, undefined, true);
    const cleanups = ui.effects.splice(0).map(effect => effect());
    try {
      await flush(ui.screen);
      assert.match(ui.screen.text(), /端末の通知がオフ/u);
      ui.screen.button('端末の設定を開く');
      ui.props.devicePermissionNoticeShown = true; ui.screen.render();
      assert.doesNotMatch(ui.screen.text(), /端末の通知がオフ|端末の設定を開く/u);
      assert.ok(clock(ui.screen));
      assert.equal(h.state.preferences.enabled, true);
      assert.deepEqual(h.writes, []);
    } finally { for (const close of cleanups) close?.(); ui.screen.unmount(); }
  });

  test(`${platform} embedded v2 reminders retain permission denial and save recovery without another page`, async () => {
    const h = fixture(); h.permit(false);
    const save = h.runtime.store.save; let fail = true;
    h.runtime.store.save = async (...args) => { if (fail) throw new Error('synthetic save failure'); return save(...args); };
    const ui = await open(h, platform, undefined, true);
    try {
      assert.equal(h.permissions(), 0); assert.equal(h.syncs(), 0); assert.equal(h.writes.length, 0);
      assert.equal(ui.screen.nodes().some(node => node.props.accessibilityLabel === '前の画面に戻る'), false);
      const toggle = () => ui.screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === 'このグループの通知を受け取る');
      toggle().props.onPress(); await flush(ui.screen); assert.equal(h.permissions(), 1); assert.equal(h.state.preferences.enabled, false);
      h.permit(true); toggle().props.onPress(); await flush(ui.screen); assert.equal(h.permissions(), 2); assert.equal(h.writes.length, 0);
      ui.screen.button('通知設定の保存を再試行'); fail = false;
      await ui.screen.press('通知設定の保存を再試行'); await flush(ui.screen);
      assert.equal(h.state.preferences.enabled, true); assert.equal(h.permissions(), 2); assert.equal(h.syncs(), 1);
      clock(ui.screen).props.onMinute(10 * 60); await flush(ui.screen);
      assert.equal(h.state.preferences.hour, 10); assert.equal(h.permissions(), 2);
    } finally { ui.screen.unmount(); }
  });

  test(`${platform} normal v2 notification route fences stale UI writes after the selected workspace changes`, async () => {
    const h = fixture();
    const active = { protocol: 2, userId: 'owner', groupId: 'group-a', identity: { deviceId: 'device' }, reminders: async () => h.runtime };
    const context = { ready: true, active, userId: 'owner' }; const effects = []; let load;
    const screen = screenHarness('src/app/group-v2/notifications.tsx', { platform, layoutEffect: callback => effects.push(callback), mocks: {
      '../../hooks/use-workspace': { useWorkspace: () => context }, '../../features/sharing/v2-ui/reminder-screen': { V2ReminderScreen: props => {
        load = props.load;
        return null;
      } },
    } });
    effects.shift()(); const session = await load(); await session.store.read();
    context.active = { ...active, groupId: 'group-b' }; screen.render(); effects.at(-1)();
    await assert.rejects(session.store.save(0, { enabled: true, hour: 10, minute: 0 }), /参加状態が変わり/u); assert.equal(h.writes.length, 0);
  });
  test(`${platform} normal notification route does not open settings for personal v1 or foreign-account scopes`, () => {
    for (const active of [null, { protocol: 1 }, { protocol: 2, userId: 'foreign', identity: { deviceId: 'other' } }]) {
      let opened = 0; const context = { ready: true, active, userId: 'owner' };
      const screen = screenHarness('src/app/group-v2/notifications.tsx', { platform, mocks: {
        '../../hooks/use-workspace': { useWorkspace: () => context }, '../../features/sharing/v2-ui/reminder-screen': { V2ReminderScreen: () => {
          opened++;
          return null;
        } },
      } });
      assert.match(screen.text(), /通知を設定する共有グループ/u);
      assert.equal(opened, 0);
      assert.equal(screen.nodes().some(node => node.props.accessibilityRole === 'checkbox'), false);
    }
  });
  test(`${platform} v2 reminder QA route is unavailable in release before any identity database or notification permission opens`, () => {
    const previous = globalThis.__DEV__; globalThis.__DEV__ = false; let opens = 0;
    try {
      const screen = screenHarness('src/app/development/v2-reminder-preview.tsx', { platform,
        mocks: { '../../platform/sharing/v2-reminder-preview': { createV2ReminderPreview: async () => {
          opens++;
          throw new Error('must not open');
        } } } });
      assert.match(screen.text(), /開発ビルド専用/u);
      assert.equal(opens, 0);
      assert.equal(screen.nodes().some(row => row.props.accessibilityRole === 'checkbox' || row.type === 'TextInput'), false);
    } finally { if (previous === undefined) delete globalThis.__DEV__; else globalThis.__DEV__ = previous; }
  });
  test(`${platform} v2 reminders UI requests permission only on enable and valid time edits autosave`, async () => {
    const h = fixture(); const save = h.runtime.store.save;
    let resolveSave;
    const pending = new Promise(resolve => { resolveSave = resolve; });
    h.runtime.store.save = async (...args) => { await pending; return save(...args); };
    const ui = await open(h, platform);
    assert.equal(h.permissions(), 0); assert.equal(h.writes.length, 0);
    assert.equal(ui.screen.nodes().find(node => node.props.accessibilityRole === 'checkbox').props.accessibilityState.checked, false);
    const page = ui.screen.nodes().find(node => node.type === 'ScrollView');
    assert.equal(page.props.automaticallyAdjustKeyboardInsets, true);
    assert.equal(page.props.keyboardDismissMode, 'on-drag');
    assert.equal(clock(ui.screen), undefined, 'an OFF reminder must not show time settings');
    ui.screen.nodes().find(node => node.props.accessibilityRole === 'checkbox').props.onPress(); await flush(ui.screen);
    assert.equal(h.writes.length, 0);
    assert.doesNotMatch(ui.screen.text(), /未保存の入力|この端末に保存中/u);
    resolveSave(); await flush(ui.screen);
    assert.equal(h.permissions(), 1); assert.equal(h.state.preferences.enabled, true);
    assert.equal(clock(ui.screen).props.commitOnDone, 'or-backdrop');
    clock(ui.screen).props.onMinute(18 * 60 + 5); await flush(ui.screen);
    assert.deepEqual(h.state.preferences, { enabled: true, hour: 18, minute: 5 });
    assert.equal(h.permissions(), 1); assert.equal(h.syncs(), 2);
    assert.throws(() => ui.screen.button('通知を今すぐ更新'), /missing button/u);
    assert.doesNotMatch(ui.screen.text(), /この端末に保存|この端末の通知へ反映/u);
    ui.close?.();
  });
  test(`${platform} v2 invalid reminder times remain visible while editing and are discarded automatically on departure`, async () => {
    const h = fixture(); const ui = await open(h, platform);
    ui.screen.nodes().find(node => node.props.accessibilityRole === 'checkbox').props.onPress(); await flush(ui.screen);
    const accepted = h.writes.length;
    clock(ui.screen).props.onMinute(24 * 60); await flush(ui.screen);
    assert.equal(h.writes.length, accepted); assert.equal(clock(ui.screen).props.minute, 1440);
    await ui.screen.press('前の画面に戻る'); await flush(ui.screen); assert.equal(ui.backs(), 1);
    assert.equal(clock(ui.screen).props.minute, h.state.preferences.hour * 60 + h.state.preferences.minute);
    assert.equal(h.writes.length, accepted); ui.close?.();

  });
  test(`${platform} a temporary shared reminder scheduling failure retries without another preference write`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const h = fixture();
    const synchronize = h.runtime.synchronize;
    h.runtime.synchronize = async () => {
      const result = await synchronize();
      return h.syncs() === 1 ? { ...result, reservations: { failed: 1 } } : result;
    };
    const ui = await open(h, platform);
    try {
      ui.screen.nodes().find(node => node.props.accessibilityRole === 'checkbox').props.onPress();
      await flush(ui.screen);
      assert.equal(h.writes.length, 1);
      assert.equal(h.syncs(), 1);
      assert.doesNotMatch(ui.screen.text(), /自動で再試行|通知を予約できません/u);
      t.mock.timers.tick(800);
      await flush(ui.screen);
      assert.equal(h.syncs(), 2);
      assert.equal(h.writes.length, 1);
      assert.doesNotMatch(ui.screen.text(), /自動で再試行/u);
      assert.throws(() => ui.screen.button('通知を今すぐ更新'), /missing button/u);
    } finally { ui.close?.(); ui.screen.unmount(); }
  });
  test(`${platform} v2 denied permission leaves notification preferences off and does not fabricate a successful save`, async () => {
    const h = fixture(); h.permit(false); const ui = await open(h, platform);
    ui.screen.nodes().find(node => node.props.accessibilityRole === 'checkbox').props.onPress(); await flush(ui.screen);
    assert.equal(h.state.preferences.enabled, false); assert.equal(h.writes.length, 0); assert.match(ui.screen.text(), /通知が許可されていません/u); ui.close?.();
  });
  test(`${platform} v2 reminder read failure keeps Back and retry available without permission or saves`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const h = fixture(); const ui = await open(h, platform, async () => { throw new Error('storage unavailable'); });
    for (const delay of [400, 1_200, 3_000]) { t.mock.timers.tick(delay); await ui.screen.flush(); }
    assert.match(ui.screen.text(), /通知設定を読み込めませんでした/u); ui.screen.button('通知設定を再読込'); await ui.screen.press('前の画面に戻る'); assert.equal(ui.backs(), 1);
    assert.equal(h.writes.length, 0); assert.equal(h.permissions(), 0); ui.close?.();
  });
}

test('v2 reminder editor retains incomplete input while editing and discards it on departure', async () => {
  const h = fixture();
  let release;
  let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  const save = h.runtime.store.save;
  const store = { ...h.runtime.store, async save(...args) { entered(); await wait; return save(...args); } };
  const editor = createV2ReminderEditor({ store, saved: await store.read(), delayMs: 10_000 });
  editor.change({ hour: '18' });
  const pending = editor.flush();
  await ready;
  editor.change({ minute: '' });
  release();
  assert.equal(await pending, false);
  assert.equal(editor.getSnapshot().raw.minute, '');
  assert.equal(h.state.preferences.minute, 0);
  let navigate = 0; assert.equal(await editor.navigateAfterSave(() => navigate++), true); assert.equal(navigate, 1);
  assert.equal(editor.getSnapshot().raw.minute, '0'); editor.resumeNavigation();
  editor.change({ minute: '25' }); assert.equal(await editor.flush(), true); assert.equal(h.state.preferences.minute, 25);
});

test('v2 reminder QA service rejects release calls before Native device identity or database access', async () => {
  const previous = globalThis.__DEV__; globalThis.__DEV__ = false;
  try {
    const source = readFileSync(new URL('../src/platform/sharing/v2-reminder-preview.ts', import.meta.url), 'utf8');
    const mocks = Object.fromEntries([...source.matchAll(/from ['"]([^'"]+)['"]/gu)].map(match => [match[1], {}]));
    const api = loadNativeModule('src/platform/sharing/v2-reminder-preview.ts', mocks);
    await assert.rejects(api.createV2ReminderPreview(), /開発ビルド専用/u);
  } finally { if (previous === undefined) delete globalThis.__DEV__; else globalThis.__DEV__ = previous; }
});

for (const platform of ['ios', 'android']) test(`${platform} Back during a pending shared permission request never enables notifications from a departed editor`, async t => {
  const h = fixture(), gate = Promise.withResolvers(); let requests = 0;
  h.runtime.requestPermission = async () => { requests++; return gate.promise; };
  const ui = await open(h, platform);
  t.after(() => { gate.resolve(false); ui.close?.(); ui.screen.unmount(); });
  const toggle = () => ui.screen.nodes().find(node => node.props.accessibilityLabel === 'このグループの通知を受け取る');
  toggle().props.onPress(); await flush(ui.screen);
  assert.equal(requests, 1); assert.equal(toggle().props.accessibilityState.disabled, true);
  await ui.screen.press('前の画面に戻る'); assert.equal(ui.backs(), 1);
  gate.resolve(true); await flush(ui.screen);
  assert.deepEqual(h.writes, []); assert.equal(h.state.preferences.enabled, false);
});
