import { Stack } from 'expo-router';
import { stackSwipeLayout, stackSwipeOptions } from '@/components/stack-swipe-layout';

export default function ChoresLayout() {
  return <Stack screenLayout={stackSwipeLayout} screenOptions={{ ...stackSwipeOptions, headerShown: false, animation: 'slide_from_right' }}>
    <Stack.Screen name="[id]" options={({ route }) => ({ gestureEnabled: (route.params as { source?: string } | undefined)?.source !== 'shared' })} />
  </Stack>;
}
