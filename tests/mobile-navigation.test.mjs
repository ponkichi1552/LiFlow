import { navigationSurface, swipeNavigation } from './helpers/navigation-swipe.mjs';
import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
import { localDateFromDate } from '../src/domain/scheduling/local-date.ts';

const repository = await import('../src/platform/storage/repository.ts');

for (const platform of ['ios', 'android']) {
  test(`${platform} the configured personal home opens navigation before the planner snapshot arrives`, async () => {
    const h = createDatabase();
    const workspace = { ready: true, active: null, group: null, startupDisplay: null, error: null, restoration: null };
    const trips = [];
    const layout = [];
    let reveal = 0;
    let snapshot;
    const screen = () => screenHarness('src/app/(tabs)/index.tsx', { database: h.database, platform, snapshot: () => snapshot,
      navigate: (...args) => trips.push(args), layoutEffect: callback => layout.push(callback),
      mocks: { '@/contexts/workspace-context': { WorkspaceContext: { _currentValue: workspace } },
        '@/platform/storage/repository': { initializedPersonalHousehold: repository.initializedPersonalHousehold },
        '@/platform/diagnostics/startup-splash': { finishStartupDisplay: () => { reveal++; } },
        '../platform/diagnostics/startup-splash': { finishStartupDisplay: () => { reveal++; } },
      },
    });
    try {
      await repository.initializeLocalDatabase(h.database);
      const fresh = screen();
      assert.equal(fresh.nodes().find(node => node.type === 'TabsScreen').props.options.tabBarStyle.display, 'none');
      assert.ok(!fresh.nodes().some(node => node.props.accessibilityLabel === 'ヘルプを開く'));
      fresh.unmount();
      layout.length = 0;
      await repository.completeFirstSetup(h.database, { frequencyMode: 'balanced', restDays: [], enabledChoreIds: [], previousDates: {} });

      const home = screen();
      for (const callback of layout.splice(0)) callback();
      assert.equal(reveal, 1, 'the Home page releases the splash while its planner read is outstanding');
      assert.match(home.text(), /家事を読み込んでいます/u);
      assert.doesNotMatch(home.text(), /今日の家事はありません/u);
      assert.notEqual(home.nodes().find(node => node.type === 'TabsScreen').props.options.tabBarStyle.display, 'none');
      for (const name of ['ヘルプを開く', '設定を開く', 'グループを開く']) await home.press(name);
      assert.deepEqual(trips, [['push', '/help'], ['push', '/settings'], ['push', '/sharing']]);

      snapshot = await repository.loadPlannerSnapshot(h.database, localDateFromDate(new Date()));
      home.render();
      assert.doesNotMatch(home.text(), /家事を読み込んでいます/u);
      await home.press('設定を開く');
      assert.deepEqual(trips.at(-1), ['push', '/settings']);
      home.unmount();

      snapshot = undefined;
      workspace.restoration = 'waiting';
      const restoring = screen();
      assert.equal(restoring.nodes().find(node => node.type === 'TabsScreen').props.options.tabBarStyle.display, 'none');
      assert.ok(!restoring.nodes().some(node => node.props.accessibilityLabel === 'ヘルプを開く'));
      restoring.unmount();
    } finally { h.connection.close(); }
  });

  test(`${platform} a direct personal tab link reveals navigation while its body is loading`, () => {
    for (const route of ['src/app/(tabs)/explore.tsx', 'src/app/(tabs)/guide.tsx', 'src/app/(tabs)/manual/index.tsx']) {
      let releases = 0;
      const finishStartupDisplay = () => { releases++; };
      const screen = screenHarness(route, { platform, mocks: {
        '../platform/diagnostics/startup-splash': { finishStartupDisplay },
        '@/platform/diagnostics/startup-splash': { finishStartupDisplay },
        '@/features/calendar/use-local-calendar': { useLocalCalendar: () => undefined },
        '@/hooks/use-workspace': { useWorkspace: () => ({ userId: null }) },
      } });
      try {
        if (route.includes('/manual/')) {
          assert.match(screen.text(), /家電一覧/u, route);
          assert.doesNotMatch(screen.text(), /読み込んでいます|登録した家電はありません/u, route);
        } else assert.match(screen.text(), /読み込んでいます/u, route);
        const surface = screen.nodes().find(node => node.props.onLayout === finishStartupDisplay);
        assert.ok(surface, route);
        surface.props.onLayout();
        assert.equal(releases, 1, route);
      } finally { screen.unmount(); }
    }
  });

  test(`${platform} a directly opened shared detail releases the splash and accepts Back before its first read`, async () => {
    for (const view of ['details', 'configuration', 'round', 'waste', 'appliance']) {
      let releases = 0;
      let backs = 0;
      const finishStartupDisplay = () => { releases++; };
      const screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', {
        exportName: 'V2GroupScreen', platform, props: {
          purpose: 'workspace', view, loadSession: () => new Promise(() => {}),
          onBack: () => { backs++; }, onConfiguration() {}, onHistory() {},
        },
        layoutEffect: callback => callback(),
        mocks: { '../../../platform/diagnostics/startup-splash': { finishStartupDisplay } },
      });
      try {
        assert.ok(releases > 0, view);
        await screen.press('前の画面に戻る');
        assert.equal(backs, 1, view);
      } finally { screen.unmount(); }
    }
  });
}

test('mobile back controls return to the previous route across screens', async () => {
  const h = createDatabase();
  try {
    await repository.initializeLocalDatabase(h.database);
    const snapshot = await repository.loadPlannerSnapshot(h.database, localDateFromDate(new Date()));
    for (const route of ['src/app/help.tsx', 'src/app/history.tsx', 'src/app/waste.tsx',
      'src/app/chores/index.tsx', 'src/app/chores/[id].tsx', 'src/app/settings.tsx',
      'src/app/(tabs)/manual/appliance-care.tsx']) {
      const calls = [];
      const screen = screenHarness(route, {
        database: h.database, snapshot: () => snapshot, params: { id: snapshot.chores[0].id },
        navigate: (...args) => calls.push(args),
        mocks: { '@/features/google-sync/background-task': {},
          '@/features/appliance-care/api-client': {},
          '@/hooks/use-workspace': { useWorkspace: () => ({ userId: null }) },
          '@/features/google-sync/google-oauth-config': { getGoogleSyncOAuthConfig: () => ({ configured: false }) },
          '@/platform/google-tasks/google-sign-in-gateway': {},
        },
      });
      await screen.press('前の画面に戻る');
      assert.deepEqual(calls, [['back']], `${route}: previous route`);
    }
  } finally { h.connection.close(); }
});

test('the outgoing chore guide keeps its detail until the destination tab finishes animating', () => {
  const screen = screenHarness('src/components/app-tabs.tsx');
  const navigator = screen.nodes().find(node => node.props.screenListeners);
  const routes = [{ name: 'index', key: 'home' }, { name: 'guide', key: 'guide', params: { choreId: 'laundry', returnTo: 'home', scheduleId: 'laundry-round', scheduleDate: '2026-12-03' } }];
  const calls = [];
  const state = { key: 'tabs', routes, index: 1 };
  const navigation = { getState: () => state, dispatch: action => calls.push(action) };
  const options = navigator.props.screenOptions;
  const tabs = navigator.props.children;
  const { transitionEnd } = navigator.props.screenListeners({ navigation });
  for (const name of ['index', 'guide']) {
    const tab = tabs.find(child => child.props.name === name);
    assert.equal(tab.props.options.animation, 'none');
    assert.equal(tab.props.options.sceneStyleInterpolator, undefined);
    assert.equal(tab.props.options.transitionSpec, undefined);
  }
  transitionEnd({ target: 'guide' });
  assert.deepEqual(calls, []);
  state.index = 0;
  transitionEnd({ target: 'guide' });
  assert.deepEqual(calls, []);
  transitionEnd({ target: 'home' });
  assert.deepEqual(calls, [{ type: 'SET_PARAMS', target: 'tabs', source: 'guide',
    payload: { params: { choreId: undefined, source: undefined, returnTo: undefined, scheduleId: undefined, scheduleDate: undefined } } }]);
  Object.assign(routes[1].params, calls[0].payload.params);
  assert.equal(options.animation, 'shift');
  assert.ok(options.transitionSpec.config.duration > 0);
  const control = options.sceneStyleInterpolator({
    current: { progress: { interpolate: spec => spec.outputRange } },
  });
  assert.deepEqual(control.sceneStyle, { transform: [{ translateX: [-24, 0, 24] }] });
});

test('swiping right on the inline chore guide invokes the same back action once', () => {
  for (const platform of ['ios', 'android']) {
    let returned = 0;
    const guide = screenHarness('src/features/chores/chore-library.tsx', {
      platform, exportName: 'ChoreLibraryPane',
      props: { library: '家事一覧', detail: '家事の説明', onDetailBack: () => { returned++; } },
    });
    try {
      swipeNavigation(navigationSurface(guide), 56);
      assert.equal(returned, 1, platform);
    } finally { guide.unmount(); }
  }
});

for (const platform of ['ios', 'android']) test(`${platform} nested stacks only swipe back from a focused ordinary page with history`, () => {
  let backs = 0;
  let focused = true;
  let canGoBack = false;
  const navigation = { isFocused: () => focused, canGoBack: () => canGoBack, goBack: () => { backs++; } };
  const props = { children: '詳細', navigation, options: {} };
  const page = screenHarness('src/components/stack-swipe-layout.tsx', { platform, exportName: 'stackSwipeLayout', props });
  const horizontal = () => navigationSurface(page);
  try {
    props.options = { gestureEnabled: false }; page.render();
    assert.equal(horizontal(), undefined, 'a screen with its own gesture owns the interaction');
    props.options = { presentation: 'formSheet' }; page.render();
    assert.equal(horizontal(), undefined, 'a sheet keeps its own dismiss behavior');
    props.options = {}; page.render();
    const swipe = () => swipeNavigation(horizontal(), 56);
    swipe();
    assert.equal(backs, 0);
    canGoBack = true;
    swipe();
    assert.equal(backs, 1);
    focused = false;
    swipe();
    focused = true;
    canGoBack = false;
    swipe();
    assert.equal(backs, 1);
  } finally { page.unmount(); }
});

test('mobile onboarding back control retains selections when moving backward and forward', async () => {
  const h = createDatabase();
  try {
    await repository.initializeLocalDatabase(h.database);
    const snapshot = await repository.loadPlannerSnapshot(h.database, localDateFromDate(new Date()));
    let splashRevealed = 0;
    const screen = screenHarness('src/features/onboarding/first-run-setup.tsx', {
      exportName: 'FirstRunSetup', database: h.database, props: { snapshot, onComplete: async () => {} },
      mocks: { '@/platform/diagnostics/startup-splash': { finishStartupDisplay: () => { splashRevealed++; } } },
    });
    const initialSurface = screen.nodes().find(node => node.props.onLayout && !node.props.horizontal);
    assert.ok(initialSurface, 'first-run screen exposes its ready surface');
    initialSurface.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 700 } } });
    assert.equal(splashRevealed, 1, 'first-run screen reveals itself from the native splash');
    const firstPage = screen.text();
    await screen.press('次へ');
    assert.ok(screen.text().includes('休日'));
    await screen.press('戻る');
    assert.equal(screen.text(), firstPage);
    await screen.press('次へ');
    assert.ok(screen.text().includes('休日'));
  } finally { h.connection.close(); }
});

for (const platform of ['ios', 'android']) test(`${platform} a loading detail route shows its Back action before data while an explicitly gated route holds the splash`, async () => {
  let reveals = 0, backs = 0;
  const props = { title: '履歴', message: '読み込み中', error: null, onBack: () => { backs++; }, startupReady: false };
  const finishStartupDisplay = () => { reveals++; };
  const screen = screenHarness('src/components/planner-load-state.tsx', { platform, exportName: 'PlannerLoadState', props,
    effectDependencies: true, layoutEffect: fn => fn(), mocks: {
      '@/platform/diagnostics/startup-splash': { finishStartupDisplay }, '../platform/diagnostics/startup-splash': { finishStartupDisplay },
    } });
  try {
    assert.equal(reveals, 0); delete props.startupReady; screen.render(); assert.ok(reveals > 0);
    await screen.press('前の画面に戻る'); assert.equal(backs, 1);
  } finally { screen.unmount(); }
});

for (const platform of ['ios', 'android']) test(`${platform} changing the review scenario keeps the stack gesture wrapper mounted`, () => {
  const navigation = { isFocused: () => true, canGoBack: () => true, goBack: () => {} };
  const props = { route: { name: 'development/ui-review' }, children: '確認用の画面', navigation, options: {} };
  const page = screenHarness('src/components/stack-swipe-layout.tsx', { platform, exportName: 'stackSwipeLayout', props });
  try {
    const before = navigationSurface(page);
    props.options = { gestureEnabled: false };
    page.render();
    const after = navigationSurface(page);
    assert.equal(after.type, before.type);
    assert.equal(after.props.gesture?.enabled ?? after.props.scrollEnabled, false);
    assert.equal(page.text(), '確認用の画面');
  } finally { page.unmount(); }
});

for (const platform of ['ios', 'android']) test(`${platform} load retry ignores a second tap before render and recovers from rejection`, async t => {
  let calls = 0;
  const first = Promise.withResolvers();
  const props = { message: '読み込み中', error: '読み込めませんでした',
    retry: async () => { if (++calls === 1) await first.promise; } };
  const screen = screenHarness('src/components/planner-load-state.tsx', { platform, exportName: 'PlannerLoadState', props });
  t.after(() => screen.unmount());
  const retry = screen.button('もう一度読み込む').props.onPress;
  retry(); retry();
  await screen.flush();
  assert.equal(calls, 1);
  assert.match(screen.text(), /再読み込み中/);
  first.reject(new Error('synthetic error'));
  await screen.flush();
  await screen.press('もう一度読み込む');
  assert.equal(calls, 2);
});
