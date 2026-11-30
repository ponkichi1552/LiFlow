import { Tabs } from 'expo-router';
import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { StyleSheet, View, useColorScheme, type ColorValue } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { typography } from '@/components/planner-ui';
import { plannerTabBarLayout } from './planner-tab-bar';
import { plannerColorsForScheme } from './planner-theme';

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
  const insets = useSafeAreaInsets();
  const colors = plannerColorsForScheme(useColorScheme());
  const reduceMotion = useReducedMotion();
  return (
    <Tabs screenOptions={{
      headerShown: false,
      animation: reduceMotion ? 'none' : 'shift',
      transitionSpec: { animation: 'timing', config: { duration: reduceMotion ? 0 : 150 } },
      tabBarActiveTintColor: colors.accent,
      tabBarInactiveTintColor: colors.muted,
      tabBarStyle: { ...plannerTabBarLayout(insets.bottom), backgroundColor: colors.surface, borderTopColor: colors.border, borderTopWidth: 1 },
      tabBarLabelStyle: { fontSize: typography.tab.fontSize, lineHeight: typography.tab.lineHeight, fontWeight: '600' },
      tabBarItemStyle: { paddingBottom: 4 },
    }}>
      <Tabs.Screen name="index" options={{ title: 'ホーム', tabBarIcon: tabIcon({ ios: 'house', android: 'house' }) }} />
      <Tabs.Screen name="explore" options={{ title: 'カレンダー', tabBarIcon: tabIcon({ ios: 'calendar', android: 'calendar_month' }) }} />
      <Tabs.Screen name="guide" options={{ title: '家事', tabBarIcon: tabIcon({ ios: 'checklist', android: 'checklist' }) }} />
      <Tabs.Screen name="manual" options={{ title: '家電', tabBarIcon: tabIcon({ ios: 'robotic.vacuum', android: 'vacuum' }) }} />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  iconWrap: { width: 48, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
});
