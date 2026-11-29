import type { PropsWithChildren } from 'react';
import { StyleSheet, Text, View, useColorScheme } from 'react-native';
import { typography } from '../../components/planner-typography';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { AppButton } from '../../components/planner-ui';

/** Settings rows share one quiet divider instead of enclosing every saved rule in a card. */
export function WasteSettingsItem({ children }: PropsWithChildren) {
  const colors = plannerColorsForScheme(useColorScheme());
  return <View style={[styles.item, { borderBottomColor: colors.border }]}>{children}</View>;
}
export function WasteSettingsHeading({ title, count }: { title: string; count: string }) {
  const colors = plannerColorsForScheme(useColorScheme());
  return <View style={styles.heading}><Text accessibilityRole="header" style={[typography.label, { color: colors.ink, fontWeight: '600' }]}>{title}</Text>
    <Text style={[typography.label, { color: colors.ink, fontWeight: '600' }]}>{count}</Text></View>;
}
export function WasteRegistrationHeading({ count }: { count: number }) {
  const colors = plannerColorsForScheme(useColorScheme());
  return count ? <WasteSettingsHeading title="登録済み" count={`${count}種類`} />
    : <Text style={[typography.caption, { color: colors.muted }]}>未登録</Text>;
}
export function WasteSettingsAction({ danger = false, quiet = false, ...props }: {
  title: string; onPress(): void; disabled?: boolean; danger?: boolean; quiet?: boolean; accessibilityLabel?: string;
}) {
  return <AppButton {...props} compact variant={danger ? 'dangerText' : quiet ? 'quiet' : 'neutral'} />;
}
const styles = StyleSheet.create({
  heading: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 4 },
  item: { paddingVertical: 12, borderBottomWidth: 1, gap: 8 },
});
