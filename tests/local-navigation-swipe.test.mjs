import { navigationSurface, swipeNavigation } from './helpers/navigation-swipe.mjs';
import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
import { fixture, seeds, now, groupId } from './helpers/sharing-v2-repository-fixture.mjs';
import { createV2GroupController } from '../src/features/sharing/v2/controller.ts';
import { createV2ScreenSession } from '../src/features/sharing/v2-ui/screen-session.ts';
const { initializeLocalDatabase, loadPlannerSnapshot } = await import('../src/platform/storage/repository.ts');

function swipeRight(screen) { swipeNavigation(navigationSurface(screen), 56); }

for (const platform of ['ios', 'android']) {
  test(`${platform} onboarding swipes one step at a time and holds the current page while saving`, async t => {
    const db = createDatabase(); t.after(() => db.connection.close());
    await initializeLocalDatabase(db.database);
    const snapshot = await loadPlannerSnapshot(db.database, '2026-11-14');
    let complete = 0, exits = 0, release;
    const screen = screenHarness('src/features/onboarding/first-run-setup.tsx', { platform, exportName: 'FirstRunSetupForm',
      props: { snapshot, onExit: () => { exits++; }, persist: () => new Promise(resolve => { release = resolve; }), onComplete: async () => { complete++; } } });
    t.after(() => screen.unmount());
    const initial = screen.text();
    await screen.press('次へ');
    const rhythm = screen.text();
    await screen.press('前回の実施');
    swipeRight(screen); await screen.flush(); assert.equal(screen.text(), rhythm);
    swipeRight(screen); await screen.flush(); assert.equal(screen.text(), initial);
    swipeRight(screen); assert.equal(exits, 1);
    await screen.press('次へ');
    screen.button('設定して始める').props.onPress();
    swipeRight(screen); await screen.flush();
    assert.equal(complete, 0); assert.equal(exits, 1);
    assert.ok(screen.text().includes('休日'), 'the rhythm page remains mounted');
    release(); await screen.flush(); assert.equal(complete, 1);
  });

  test(`${platform} a personal date save and a simultaneous swipe leave the route exactly once`, async t => {
    const nav = []; let release;
    const screen = screenHarness('src/app/settings/chore-date.tsx', { platform, params: { choreId: 'chore', entryId: 'round' },
      effectDependencies: true, effect: fn => fn(), navigate: method => nav.push(method), mocks: {
        '../../hooks/use-planner-data': { usePlannerData: () => ({ snapshot: { scheduleEntries: [{ choreId: 'chore', id: 'round', suggestedDate: '2026-11-14' }], chores: [] }, refresh: async () => {} }) },
        '../../platform/storage/repository': { readPersonalChoreDate: async () => ({ roundId: 'round', planRevision: 1, definition: { name: '清掃' } }),
          movePersonalChoreDate: () => new Promise(resolve => { release = resolve; }) },
      } });
    t.after(() => screen.unmount()); await screen.flush();
    screen.button('今回の予定日を保存').props.onPress();
    swipeRight(screen); assert.deepEqual(nav, []);
    await screen.flush(); swipeRight(screen); assert.deepEqual(nav, []);
    release(); await screen.flush(); assert.deepEqual(nav, ['back']);
  });

  test(`${platform} swiping a reopened shared chore picker restores the draft before leaving`, async t => {
    let exits = 0;
    const model = { plan: { members: [], chores: [], range: { asOfDate: '2026-11-14' }, groupId: 'group', timeZone: 'Asia/Tokyo' }, configurations: [], viewerUserId: 'a', adminUserId: 'a' };
    const screen = screenHarness('src/features/sharing/v2-ui/add-chore.tsx', { platform, exportName: 'V2AddChore',
      props: { model, actions: {}, busy: false, run: fn => fn(), calendarDate: '2026-11-14', onCreated() {}, onBack: () => { exits++; } } });
    t.after(() => screen.unmount());
    swipeRight(screen); assert.equal(exits, 1, 'an initial picker can return to the parent');
    await screen.press('新しい家事を作る'); await screen.change('追加する家事の名前', '玄関');
    await screen.press('既存の家事を選ぶ');
    swipeRight(screen); await screen.flush();
    assert.equal(exits, 1);
    assert.equal(screen.nodes().find(node => node.props.accessibilityLabel === '追加する家事の名前').props.value, '玄関');
    swipeRight(screen); assert.equal(exits, 2, 'the editor uses its existing exit action');
  });

  test(`${platform} swiping inside detached shared settings returns through the current view before leaving`, async t => {
    const nav = [];
    let view;
    const workspace = { userId: 'a', groupId: 'group', protocol: 2, record: async () => {} };
    const screen = screenHarness('src/features/settings/group-chore-settings-screen.tsx', { platform, exportName: 'SelectedGroupChoreSettings',
      props: { ...workspace, choreId: 'chore', initialView: 'history', initialWorkspace: workspace }, navigate: method => nav.push(method),
      mocks: { '../sharing/v2-ui/group-screen': { readOptionsForView: () => ({}), V2GroupScreen: props => { view = props; return props.view; } } } });
    t.after(() => screen.unmount());
    view.onDetails(); await screen.flush(); view.onConfiguration(); await screen.flush();
    assert.equal(view.view, 'configuration');
    swipeRight(screen); await screen.flush(); assert.equal(view.view, 'details');
    swipeRight(screen); await screen.flush(); assert.equal(view.view, 'history');
    assert.deepEqual(nav, []); swipeRight(screen); assert.deepEqual(nav, ['back']);
  });
}

test('a detached shared settings swipe returns immediately and preserves its queued change', async t => {
  const f = await fixture(); const d = await f.device(); t.after(() => d.connection.close());
  await d.repository.commit(seeds());
  let id = 0;
  const controller = createV2GroupController(d.repository, { makeId: () => `swipe-${++id}`, now, sync: async () => {} });
  const session = createV2ScreenSession({ controller, groupId, userId: 'owner', now });
  const options = { management: true, choreSettings: true };
  const model = await session.readModel(options);
  const workspace = { userId: 'owner', groupId, protocol: 2, record: async () => {} };
  const display = { workspace, peek: () => ({ session, model }), loadSession: async () => session };
  const nav = [];
  const screen = screenHarness('src/features/settings/group-chore-settings-screen.tsx', { exportName: 'SelectedGroupChoreSettings',
    props: { userId: 'owner', groupId, initialWorkspace: workspace, choreId: 'floor' },
    layoutEffect: fn => fn(), effectDependencies: true, navigate: method => nav.push(method),
    mocks: { '../sharing/v2-ui/workspace-data': { useOptionalWorkspaceDisplay: () => display } } });
  t.after(() => screen.unmount());
  await screen.change('共有家事の周期', '17');
  swipeRight(screen);
  assert.deepEqual(nav, ['back'], 'the settings book dispatches the save without holding the user');
  for (let i = 0; i < 12; i++) await screen.flush();
  const saved = (await session.readModel(options)).configurations.find(row => row.choreId === 'floor');
  assert.equal(saved.configuration.intervalDays, 17);
});
