import { Stack } from 'expo-router';
import { mealDemoEnabled } from '../features/recipes/enabled';
import { useWorkspace } from '../hooks/use-workspace';
import { uiReviewBuild } from '../features/development/ui-review/enabled';
import { stackSwipeLayout, stackSwipeOptions } from './stack-swipe-layout';

/** All workspaces use the same tabs; group data stays in its own repository. */
export function WorkspaceNavigator() {
  const { active, startupDisplay } = useWorkspace();
  const v2 = active?.protocol === 2 || Boolean(startupDisplay);
  return <Stack screenLayout={stackSwipeLayout} screenOptions={{ ...stackSwipeOptions, headerShown: false, animation: 'slide_from_right' }}>
    <Stack.Screen name="(tabs)" options={{ gestureEnabled: false }} />
    <Stack.Protected guard={!v2} redirectTo="/">
      <Stack.Screen name="chores" options={{ headerShown: false, animationTypeForReplace: 'pop', gestureEnabled: false }} />
      <Stack.Screen name="waste" options={{ headerShown: false }} />
    </Stack.Protected>
    <Stack.Protected guard={v2} redirectTo="/sharing"><Stack.Screen name="group-v2" options={{ headerShown: false, gestureEnabled: false }} /></Stack.Protected>
    <Stack.Screen name="settings" options={{ gestureEnabled: false }} />
    <Stack.Screen name="settings/calendar" options={{ gestureEnabled: false }} />
    <Stack.Screen name="settings/add-chore" options={{ headerShown: false }} />
    <Stack.Screen name="settings/chore/[id]" options={{ headerShown: false, animation: 'none' }} />
    <Stack.Screen name="settings/chore-date" options={{ gestureEnabled: false }} />
    <Stack.Screen name="calendar-chore-date" options={{ headerShown: false, presentation: 'formSheet', sheetAllowedDetents: 'fitToContents', sheetGrabberVisible: true }} />
    <Stack.Screen name="settings/chore-options" options={{ headerShown: false }} />
    <Stack.Screen name="history" />
    <Stack.Screen name="subscription" options={{ gestureEnabled: false }} />
    <Stack.Screen name="weather-forecast" options={{ gestureEnabled: false }} />
    <Stack.Protected guard={mealDemoEnabled} redirectTo="/">
      <Stack.Screen name="recipes/index" />
      <Stack.Screen name="recipes/[id]" />
      <Stack.Screen name="recipes/preferences" />
    </Stack.Protected>
    <Stack.Screen name="help" options={{ headerShown: false }} />
    <Stack.Screen name="development/ui-review" options={{ animation: uiReviewBuild ? 'none' : 'slide_from_right', gestureEnabled: !uiReviewBuild }} />
    <Stack.Screen name="widget-calendar" options={{ animation: 'none' }} />
    <Stack.Screen name="sharing" options={{ headerShown: false }} />
    <Stack.Screen name="sharing/chore-settings/[id]" options={{ gestureEnabled: false }} />
  </Stack>;
}
