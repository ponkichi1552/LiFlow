import { Stack } from 'expo-router';
import { useWorkspace } from '../hooks/use-workspace';
import { uiReviewBuild } from '../features/development/ui-review/enabled';

/** All workspaces use the same tabs; group data stays in its own repository. */
export function WorkspaceNavigator() {
  const { active, startupDisplay } = useWorkspace();
  const v2 = active?.protocol === 2 || Boolean(startupDisplay);
  return <Stack screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
    <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
    <Stack.Protected guard={!v2} redirectTo="/">
      <Stack.Screen name="chores" options={{ headerShown: false, animationTypeForReplace: 'pop' }} />
      <Stack.Screen name="waste" options={{ headerShown: false }} />
    </Stack.Protected>
    <Stack.Protected guard={v2} redirectTo="/sharing"><Stack.Screen name="group-v2" options={{ headerShown: false }} /></Stack.Protected>
    <Stack.Screen name="settings" options={({ route }) => ({ gestureEnabled: (route.params as { section?: string } | undefined)?.section === 'personal-setup' })} />
    <Stack.Screen name="settings/calendar" options={{ gestureEnabled: false }} />
    <Stack.Screen name="settings/add-chore" options={{ headerShown: false }} />
    <Stack.Screen name="settings/chore/[id]" options={{ headerShown: false, animation: 'none' }} />
    <Stack.Screen name="settings/chore-date" options={{ headerShown: false }} />
    <Stack.Screen name="calendar-chore-date" options={{ headerShown: false, presentation: 'formSheet', sheetAllowedDetents: 'fitToContents', sheetGrabberVisible: true }} />
    <Stack.Screen name="settings/chore-options" options={{ headerShown: false }} />
    <Stack.Screen name="history" />
    <Stack.Screen name="weather-forecast" options={{ gestureEnabled: false }} />
    <Stack.Screen name="help" options={{ headerShown: false }} />
    <Stack.Screen name="development/ui-review" options={{ animation: uiReviewBuild ? 'none' : 'slide_from_right', gestureEnabled: !uiReviewBuild }} />
    <Stack.Screen name="calendar-repeat" options={{ headerShown: false }} />
    <Stack.Screen name="widget-calendar" options={{ animation: 'none' }} />
    <Stack.Screen name="sharing" options={{ headerShown: false }} />
  </Stack>;
}
