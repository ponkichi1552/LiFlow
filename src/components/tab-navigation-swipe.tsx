import { useNavigation, useRouter } from 'expo-router';
import type { ReactNode } from 'react';
import { NavigationSwipeSurface } from './navigation-swipe-surface';

export const workspaceTabRoutes = { home: 'index', calendar: 'explore', chores: 'guide', appliances: 'manual' } as const;
const tabs = [
  { view: 'home', path: '/(tabs)' },
  { view: 'calendar', path: '/(tabs)/explore' },
  { view: 'chores', path: '/(tabs)/guide' },
  { view: 'appliances', path: '/(tabs)/manual' },
] as const;

/** Use the same routes as the tab bar, including before the nested appliance stack hydrates. */
export function TabNavigationSwipe({ view, enabled = true, children }: {
  view: keyof typeof workspaceTabRoutes; enabled?: boolean; children: ReactNode;
}) {
  const navigation = useNavigation();
  const router = useRouter();
  const index = tabs.findIndex(tab => tab.view === view);
  const adjacent = (delta: number) => {
    const target = tabs[index + delta];
    if (!target) return undefined;
    return () => {
      if (navigation?.isFocused?.() !== false) router.navigate(target.path);
    };
  };
  return <NavigationSwipeSurface enabled={enabled} testID={`tab-swipe-${view}`} onPrevious={adjacent(-1)} onNext={adjacent(1)}>
    {children}
  </NavigationSwipeSurface>;
}
