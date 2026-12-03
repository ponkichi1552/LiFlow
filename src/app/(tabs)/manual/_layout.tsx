import { Stack } from 'expo-router';
import { stackSwipeLayout, stackSwipeOptions } from '@/components/stack-swipe-layout';

export const unstable_settings = { anchor: 'index' };

export default function ManualLayout() {
  return <Stack screenLayout={stackSwipeLayout} screenOptions={{ ...stackSwipeOptions, headerShown: false, animation: 'slide_from_right', animationTypeForReplace: 'pop' }}>
    <Stack.Screen name="index" options={{ gestureEnabled: false }} />
    <Stack.Screen name="appliance-care" options={{ gestureEnabled: false }} />
    <Stack.Screen name="appliances/[id]/index" options={{ gestureEnabled: false }} />
  </Stack>;
}
