import { Tabs, type NavigationState } from 'expo-router';
import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { Platform, StyleSheet, View, useColorScheme, type Animated, type ColorValue } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { typography } from '@/components/planner-ui';
import { usePlannerTabBarLayout } from './planner-tab-bar';
import { plannerColorsForScheme } from './planner-theme';
import { PersonalApplianceLibraryProvider } from '@/features/appliance-care/personal-appliance-library';

function slideTabBody({ current }: { current: { progress: Animated.Value } }) {
  // Keep the displayed body opaque while it moves. The default shift fades
  // both scenes and exposes the empty background during a switch.
  return { sceneStyle: { transform: [{ translateX: current.progress.interpolate({
    inputRange: [-1, 0, 1], outputRange: [-24, 0, 24],
  }) }] } };
}

function tabIcon(name: SymbolViewProps['name']) {
  function TabIcon({ color, focused }: { color: ColorValue; focused: boolean; size: number }) {
    const colors = plannerColorsForScheme(useColorScheme());
    return (
      <View style={[styles.iconWrap, focused && { backgroundColor: colors.accentSoft }]}>
        <SymbolView name={name} size={20} tintColor={color} weight="regular" />
      </View>
    );
  }
  return TabIcon;
}

export default function AppTabs() {
  const barLayout = usePlannerTabBarLayout();
  const colors = plannerColorsForScheme(useColorScheme());
  const reduceMotion = useReducedMotion();
  return (
    <PersonalApplianceLibraryProvider><Tabs screenListeners={({ navigation }) => ({
      transitionEnd: ({ target }) => {
        const state: NavigationState = navigation.getState();
        const active = state.routes[state.index];
        const guide = state.routes.find(route => route.name === 'guide');
        if (!guide || !guide.params || !('choreId' in guide.params) || !guide.params.choreId
          || active.key !== target || active.key === guide.key) return;
        // Keep the outgoing guide visible until the tab's slide has finished.
        navigation.dispatch({ type: 'SET_PARAMS', target: state.key, source: guide.key,
          payload: { params: { choreId: undefined, source: undefined, returnTo: undefined } } });
      },
    })} screenOptions={({ navigation }) => {
      // A guide is a detail over the tab's list. A tab slide must not expose that
      // list while the detail is cleared, or leave a strip of the old tab visible.
      const guide = (navigation.getState() as NavigationState).routes.find(route => route.name === 'guide');
      const detail = guide?.params && 'choreId' in guide.params && Boolean(guide.params.choreId);
      const animate = !reduceMotion && !detail && Platform.OS !== 'web';
      return {
        headerShown: false,
        animation: animate ? 'shift' : 'none',
        transitionSpec: { animation: 'timing', config: { duration: animate ? 150 : 0 } },
        sceneStyleInterpolator: animate ? slideTabBody : undefined,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: { ...barLayout, backgroundColor: colors.surface, borderTopColor: colors.border },
        tabBarLabelStyle: { fontSize: typography.tab.fontSize, lineHeight: typography.tab.lineHeight, fontWeight: '600' },
        tabBarIconStyle: { height: 24 },
      };
    }}>
      <Tabs.Screen name="index" options={{ title: 'ホーム', tabBarIcon: tabIcon({ ios: 'house', android: 'house' }) }} />
      <Tabs.Screen name="explore" options={{ title: 'カレンダー', tabBarIcon: tabIcon({ ios: 'calendar', android: 'calendar_month' }) }} />
      <Tabs.Screen name="guide" options={{ title: '家事', tabBarIcon: tabIcon({ ios: 'checklist', android: 'checklist' }) }} />
      <Tabs.Screen name="manual" options={{ title: '家電', tabBarIcon: tabIcon({ ios: 'robotic.vacuum', android: 'vacuum' }) }} />
    </Tabs></PersonalApplianceLibraryProvider>
  );
}

const styles = StyleSheet.create({
  iconWrap: { width: 42, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
});
