import { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { typography } from './planner-typography';
import { plannerColorsForScheme } from './planner-theme';

const minimumDayWidth = 44;
const dayGap = 5;

/** Reuse the same weekday targets for waste collection and calendar recurrence. */
export function WeekdayChoices({ options, selected, onToggle, disabled = false, tone = 'accent', wrap = false }: {
  options: readonly { id: number; label: string; accessibilityLabel?: string }[];
  selected: readonly number[]; onToggle(id: number): void; disabled?: boolean; tone?: 'accent' | 'quiet'; wrap?: boolean | 'auto';
}) {
  const colors = plannerColorsForScheme(useColorScheme());
  const [needsWrap, setNeedsWrap] = useState(true);
  const wrapped = wrap === 'auto' ? needsWrap : wrap;
  const quiet = tone === 'quiet';
  return <View style={[styles.days, wrapped && styles.wrappedDays]} onLayout={wrap === 'auto' ? event => {
    setNeedsWrap(event.nativeEvent.layout.width < options.length * minimumDayWidth + (options.length - 1) * dayGap);
  } : undefined}>{options.map(day => {
    const active = selected.includes(day.id);
    const filled = quiet && active && !disabled;
    const borderColor = disabled || quiet && !active ? colors.inputBorder : colors.accent;
    const backgroundColor = filled ? colors.accent : active ? disabled ? colors.elevated : colors.accentSoft : colors.surface;
    const color = disabled ? colors.disabled : filled ? colors.accentInk : quiet ? colors.ink : colors.accent;
    return <Pressable key={day.id} accessibilityRole="button" accessibilityLabel={day.accessibilityLabel ?? `${day.label}曜`}
      accessibilityState={{ selected: active, disabled }} disabled={disabled} onPress={() => { if (!disabled) onToggle(day.id); }}
      style={({ pressed }) => [styles.day, quiet && styles.quietDay, wrapped && styles.wrappedDay,
        { borderColor, backgroundColor }, pressed && !disabled && { opacity: .7 }]}>
      <Text style={[styles.label, { color }]}>{day.label}</Text>
    </Pressable>;
  })}</View>;
}
const styles = StyleSheet.create({
  days: { flexDirection: 'row', gap: dayGap },
  wrappedDays: { flexWrap: 'wrap' },
  day: { flex: 1, minHeight: 44, borderWidth: 1, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  quietDay: { minWidth: minimumDayWidth, paddingVertical: 5 },
  wrappedDay: { flex: 0, flexBasis: '23%', minWidth: minimumDayWidth },
  label: { ...typography.label, fontWeight: '700' },
});
