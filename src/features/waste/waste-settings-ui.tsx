import type { PropsWithChildren } from 'react';
import { StyleSheet, Text, View, useColorScheme } from 'react-native';
import { typography } from '../../components/planner-typography';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { AppButton } from '../../components/planner-ui';
import { WasteTypeIcon } from '../../components/waste-type-icon';
import { formatJapaneseDate } from '../../domain/scheduling/local-date';
import type { WasteScheduleInput } from './contracts';
import { wasteScheduleDescription } from './schedule-policy';
import { useWasteTypeColor } from './use-waste-type-color';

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
export function WasteRuleItem({ rule, rules, onEdit, onDelete, disabled }: {
  rule: WasteScheduleInput; rules: readonly WasteScheduleInput[]; onEdit(): void; onDelete(): void; disabled?: boolean;
}) {
  const wasteTypeColor = useWasteTypeColor();
  const colors = plannerColorsForScheme(useColorScheme());
  let cadence = wasteScheduleDescription(rule);
  if (rule.anchorDate && rules.some(other => other.id !== rule.id && other.label === rule.label
    && other.anchorDate !== rule.anchorDate && wasteScheduleDescription(other) === cadence)) {
    cadence += `・基準日 ${formatJapaneseDate(rule.anchorDate)}`;
  }
  const target = `「${rule.label}」の収集日（${cadence}）`;
  return <WasteSettingsItem><View style={styles.rule}>
    <View style={styles.ruleCopy}>
      <View style={styles.ruleName}>
        <WasteTypeIcon label={rule.label} size={20} />
        <Text style={[typography.label, { flexShrink: 1, color: wasteTypeColor(rule.label), fontWeight: '600' }]}>{rule.label}</Text>
      </View>
      <Text style={[typography.caption, { color: colors.muted }]}>{cadence}</Text>
    </View>
    <View style={styles.ruleActions}>
      <WasteSettingsAction title="編集" accessibilityLabel={`${target}を編集`} onPress={onEdit} disabled={disabled} />
      <WasteSettingsAction title="削除" accessibilityLabel={`${target}を削除`} onPress={onDelete} danger disabled={disabled} />
    </View>
  </View></WasteSettingsItem>;
}
const styles = StyleSheet.create({
  heading: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 4 },
  item: { paddingVertical: 12, borderBottomWidth: 1, gap: 8 },
  rule: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  ruleCopy: { flex: 1, minWidth: 120, gap: 4 },
  ruleName: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  ruleActions: { flexDirection: 'row', gap: 6 },
});
