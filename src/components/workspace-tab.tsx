import { useContext, type ReactNode } from 'react';
import { WorkspaceContext } from '../contexts/workspace-context';
import { V2WorkspaceRoute } from '@/features/sharing/v2-ui/workspace-route';
import { Tabs, useLocalSearchParams } from 'expo-router';
import { usePlannerTabBarLayout } from './planner-tab-bar';
import { palette } from './planner-ui';
import { TabNavigationSwipe } from './tab-navigation-swipe';

/** The tab identity stays the same when joining or leaving a group. */
export function WorkspaceTab({ view, children }: {
  view: 'home' | 'calendar' | 'chores' | 'appliances'; children: ReactNode;
}) {
  const workspace = useContext(WorkspaceContext);
  const params = useLocalSearchParams<{ choreId?: string | string[] }>();
  const barLayout = usePlannerTabBarLayout();
  const shared = workspace?.active?.protocol === 2 || Boolean(workspace?.startupDisplay);
  const choreId = Array.isArray(params.choreId) ? params.choreId[0] : params.choreId;
  const guide = view === 'chores' && Boolean(choreId);
  const content = shared ? <><Tabs.Screen options={{ tabBarStyle: { ...barLayout, backgroundColor: palette.surface, borderTopColor: palette.border } }} />
    <V2WorkspaceRoute view={guide ? 'guide' : view} /></> : children;
  // Personal home enables swiping only once its normal tab bar is shown. Calendar owns its date gestures.
  if (view === 'calendar' || (view === 'home' && !shared)) return content;
  return <TabNavigationSwipe view={view} enabled={!guide}>{content}</TabNavigationSwipe>;
}
