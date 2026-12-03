import { Stack } from 'expo-router';
import { stackSwipeLayout, stackSwipeOptions } from '@/components/stack-swipe-layout';

export default function V2WorkspaceLayout() {
  return <Stack screenLayout={stackSwipeLayout} screenOptions={{ ...stackSwipeOptions, headerShown: false, animation: 'slide_from_right' }}>
    <Stack.Screen name="calendar" options={{ gestureEnabled: false }} />
    <Stack.Screen name="add-chore" options={{ gestureEnabled: false }} />
  </Stack>;
}
