import type { ReactNode } from 'react';
import { StyleSheet, Text, View, useColorScheme } from 'react-native';
import { typography } from '../../components/planner-ui';
import { SettingsHeader } from '../../components/settings-header';
import { FormTextInput } from '../../components/form-text-input';
import { NumberInputField } from '../../components/number-input-field';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { SettingsLabel } from '../../components/settings-controls';

export function ChoreAddHeader({ onBack, disabled = false }: { onBack(): void; disabled?: boolean }) {
  return <SettingsHeader title="家事を追加" onBack={onBack} backDisabled={disabled} />;
}
export function CustomChoreFields({ name, interval, onName, onInterval, disabled = false, cadenceField, optionalCycle = false }: {
  name: string; interval: string; onName(value: string): void; onInterval(value: string): void; disabled?: boolean; cadenceField?: ReactNode; optionalCycle?: boolean;
}) {
  const colors = plannerColorsForScheme(useColorScheme());
  return <>
    <View style={styles.nameField}>
      <SettingsLabel>家事名（必須）</SettingsLabel>
      <FormTextInput accessibilityLabel="追加する家事の名前" accessibilityHint="必須項目です"
        value={name} maxLength={500} editable={!disabled}
        onChangeText={onName} returnKeyType="next" style={[styles.input, { borderColor: colors.inputBorder, color: colors.ink, backgroundColor: colors.background }]} />
    </View>
    {cadenceField ?? <View style={[styles.row, { borderBottomColor: colors.border }]}><Text style={[typography.body, { color: colors.ink }]}>{optionalCycle ? '周期（任意）' : '周期'}</Text>
      <NumberInputField borderless accessibilityLabel="追加する家事の周期" value={interval} editable={!disabled} onChangeText={onInterval} /></View>}
  </>;
}
const styles = StyleSheet.create({
  nameField: { paddingTop: 10, gap: 6 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, minHeight: 48, marginBottom: 2 },
  row: { minHeight: 60, paddingVertical: 6, borderBottomWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
});
