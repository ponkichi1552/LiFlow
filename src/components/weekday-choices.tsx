import { Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { typography } from './planner-typography';
import { plannerColorsForScheme } from './planner-theme';

/** Reuse the same weekday targets for waste collection and calendar recurrence. */
export function WeekdayChoices({ options, selected, onToggle, disabled = false, tone = 'accent', wrap = false }: {
  options: readonly { id: number; label: string; accessibilityLabel?: string }[];
  selected: readonly number[]; onToggle(id: number): void; disabled?: boolean; tone?: 'accent' | 'quiet'; wrap?: boolean;
}) {
  const colors = plannerColorsForScheme(useColorScheme());
  const quiet = tone === 'quiet';
  return <View style={[styles.days, wrap && styles.wrappedDays]}>{options.map(day => {
    const active = selected.includes(day.id);
    const filled = quiet && active && !disabled;
    const borderColor = disabled || quiet && !active ? colors.inputBorder : colors.accent;
    const backgroundColor = filled ? colors.accent : active ? disabled ? colors.elevated : colors.accentSoft : colors.surface;
    const color = disabled ? colors.disabled : filled ? colors.accentInk : quiet ? colors.ink : colors.accent;
    return <Pressable key={day.id} accessibilityRole="button" accessibilityLabel={day.accessibilityLabel ?? `${day.label}曜`}
      accessibilityState={{ selected: active, disabled }} disabled={disabled} onPress={() => { if (!disabled) onToggle(day.id); }}
      style={({ pressed }) => [styles.day, quiet && styles.quietDay, wrap && styles.wrappedDay,
        { borderColor, backgroundColor }, pressed && !disabled && { opacity: .7 }]}>
      <Text style={[styles.label, { color }]}>{day.label}</Text>
    </Pressable>;
  })}</View>;
}
const styles = StyleSheet.create({
  days: { flexDirection: 'row', gap: 5 },
  wrappedDays: { flexWrap: 'wrap' },
  day: { flex: 1, minHeight: 44, borderWidth: 1, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  quietDay: { minWidth: 44, paddingVertical: 5 },
  wrappedDay: { flex: 0, flexBasis: '23%' },
  label: { ...typography.label, fontWeight: '700' },
});
