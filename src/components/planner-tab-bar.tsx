import { Platform, StyleSheet, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { typography } from './planner-ui';

export function usePlannerTabBarLayout() {
  const { bottom } = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const extraLabelHeight = Platform.OS === 'ios' ? 0 : Math.ceil(Math.max(0, fontScale - 1) * typography.tab.lineHeight);
  return { height: 56 + extraLabelHeight + bottom, paddingBottom: bottom, borderTopWidth: StyleSheet.hairlineWidth };
}
