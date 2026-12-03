import type { ComponentProps } from 'react';
import { Platform } from 'react-native';
import { Stack } from 'expo-router';
import { NavigationSwipeSurface } from './navigation-swipe-surface';

type StackSwipeLayoutProps = Parameters<NonNullable<ComponentProps<typeof Stack>['screenLayout']>>[0];

export const stackSwipeOptions = { fullScreenGestureEnabled: false } as const;

/** The page body uses the same gesture on both platforms. iOS retains its native edge pop. */
export function stackSwipeLayout({ children, navigation, options, route }: StackSwipeLayoutProps) {
  const enabled = options.gestureEnabled !== false;
  // The weather preview turns the parent gesture off while it owns horizontal movement.
  // Retain the same wrapper so that changing the option retains the preview's local state.
  const contentCanGoBack = Platform.OS !== 'web' && (enabled || route?.name === 'development/ui-review')
    && (options.presentation === undefined || options.presentation === 'card');
  if (!contentCanGoBack) return children;
  // A descriptor is rendered before its new route is committed to history.
  return <NavigationSwipeSurface enabled={enabled} onPrevious={() => {
    if (navigation.isFocused() && navigation.canGoBack()) navigation.goBack();
  }}>{children}</NavigationSwipeSurface>;
}
