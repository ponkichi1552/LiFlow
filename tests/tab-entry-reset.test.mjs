import test from 'node:test';
import assert from 'node:assert/strict';
import { screenHarness } from './helpers/screen-harness.mjs';
import { selectCalendarView, openCalendarDay } from './helpers/calendar-ui.mjs';

for (const platform of ['ios', 'android']) {
  test(`${platform} leaving either workspace retains calendar presentation and clears only guide routing without treating a settings overlay as another tab`, () => {
    const layout = screenHarness('src/app/(tabs)/_layout.tsx', { platform });
    const navigator = layout.nodes().find(node => node.props.screenListeners);
    try {
      for (const joined of [false, true]) for (const view of ['calendar', 'chores']) {
        const guideParams = view === 'chores' ? {
          choreId: 'laundry', source: joined ? 'shared' : 'personal', returnTo: 'home',
          scheduleId: 'round', scheduleDate: '2026-12-10',
        } : {};
        const calendarParams = { calendarDate: '2026-12-10', calendarMinute: '720' };
        const calendar = { key: 'calendar-key', name: 'explore', params: calendarParams };
        const guide = { key: 'guide-key', name: 'guide', params: guideParams };
        const home = { key: 'home-key', name: 'index' };
        const state = { key: 'main-tabs', type: 'tab', index: view === 'calendar' ? 1 : 2, routes: [home, calendar, guide] };
        const workspace = screenHarness('src/components/workspace-tab.tsx', {
          platform, exportName: 'WorkspaceTab', params: view === 'calendar' ? calendarParams : guideParams,
          props: { view, children: 'personal' }, mocks: {
            '../contexts/workspace-context': { WorkspaceContext: { _currentValue: joined ? { active: { protocol: 2 } } : null } },
            '@/features/sharing/v2-ui/workspace-route': { V2WorkspaceRoute: ({ view }) => view },
          },
        });
        try {
          const before = joined ? (view === 'chores' ? 'guide' : 'calendar') : 'personal';
          assert.equal(workspace.text(), before);
          const actions = [];
          const { transitionEnd } = navigator.props.screenListeners({ navigation: {
            getState: () => state,
            dispatch: action => {
              actions.push(action);
              assert.equal(action.type, 'SET_PARAMS');
              assert.equal(action.target, state.key);
              assert.equal(action.source, guide.key);
              Object.assign(guideParams, action.payload.params);
            },
          } });
          transitionEnd({ target: 'settings-stack-route' });
          assert.equal(actions.length, 0, 'a stack overlay leaves both tabs as they were');
          const outgoing = state.routes[state.index];
          state.index = 0;
          transitionEnd({ target: outgoing.key });
          assert.equal(actions.length, 0, 'the outgoing scene cannot clear its detail early');
          transitionEnd({ target: home.key });
          transitionEnd({ target: home.key });
          assert.equal(actions.length, view === 'chores' ? 1 : 0);
          if (view === 'chores') assert.deepEqual(guideParams, {
            choreId: undefined, source: undefined, returnTo: undefined, scheduleId: undefined, scheduleDate: undefined,
          });
          assert.deepEqual(calendar.params, { calendarDate: '2026-12-10', calendarMinute: '720' });
          workspace.render();
          assert.equal(workspace.text(), joined ? view : 'personal');
        } finally { workspace.unmount(); }
      }
    } finally { layout.unmount(); }
  });
  test(`${platform} month dates reopen the remembered day format and year overview distinguishes this month and today`, async () => {
    for (const mode of ['1日表示', '2日表示', 'リスト表示']) {
      const screen = screenHarness('src/features/calendar/planner-calendar.tsx', { platform, exportName: 'PlannerCalendar', props: {
        today: '2026-11-01', timeZone: 'Asia/Tokyo', dayInfo: () => ({ loaded: true, total: 1 }), renderChores: () => null,
      } });
      await selectCalendarView(screen, mode); await screen.press('月表示に戻る'); await openCalendarDay(screen, '2026-11-01', { chores: false });
      assert.equal(screen.button('カレンダーの表示を選択').props.accessibilityValue.text, mode.replace('表示', ''));
      assert.ok(screen.nodes().some(node => node.props.testID === (mode === 'リスト表示' ? 'calendar-agenda' : 'calendar-timeline')));
      await screen.press('月表示に戻る'); await screen.press('年表示に戻る');
      const current = screen.button('2026年11月を表示'); assert.match(current.props.accessibilityHint, /今月/u);
      assert.ok(current.props.style.some(part => part?.borderColor && part?.backgroundColor));
      await screen.press('2026年11月を表示'); assert.ok(screen.nodes().some(node => node.props.testID === 'calendar-weeks'));
      assert.ok(screen.button('予定を追加'));
      screen.unmount();
    }
  });
}
