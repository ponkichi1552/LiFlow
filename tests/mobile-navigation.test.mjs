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
        assert.match(screen.text(), /読み込んでいます/u, route);
        const surface = screen.nodes().find(node => node.props.onLayout === finishStartupDisplay);
        assert.ok(surface, route);
        surface.props.onLayout();
        assert.equal(releases, 1, route);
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
    const initialSurface = screen.nodes().find(node => node.props.onLayout);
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
