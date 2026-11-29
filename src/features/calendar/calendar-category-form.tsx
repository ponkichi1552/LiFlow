import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { Chevron } from '../../components/chevron';
import { FormTextInput } from '../../components/form-text-input';
import { palette, typography } from '../../components/planner-ui';
import { SettingsAction } from '../../components/settings-controls';
import { usePlannerBorderStyles } from '../../components/use-planner-border-styles';
import { CATEGORY_PRESETS } from './events';
import { calendarDisplayColor } from './event-appearance';

export type CalendarCategoryInput = { id?: string; revision: number; name: string; color: string };
const colorChannels = (color: string) => Array.from({ length: 3 }, (_, index) => String(parseInt(color.slice(1 + index * 2, 3 + index * 2), 16)));
const validChannels = (rgb: string[]) => rgb.every(value => value !== '' && Number(value) <= 255);

export function CalendarCategoryForm({ initial, busy, saveTitle = '分類を保存', onClose, onSave, heading }: {
  initial: CalendarCategoryInput; busy: boolean; saveTitle?: string; heading?: string;
  onClose?: () => void; onSave(value: CalendarCategoryInput): void;
}) {
  const styles = usePlannerBorderStyles(baseStyles);
  const dark = useColorScheme() === 'dark';
  const [value, setValue] = useState(initial); const latest = useRef(initial);
  const [custom, setCustom] = useState(false);
  const [rgb, setRgb] = useState(() => colorChannels(initial.color)); const latestRgb = useRef(rgb);
  const hasPreset = CATEGORY_PRESETS.some(color => color.toUpperCase() === value.color.toUpperCase());
  const update = (patch: Partial<CalendarCategoryInput>) => {
    latest.current = { ...latest.current, ...patch }; setValue(latest.current);
  };
  const updateRgb = (next: string[]) => { latestRgb.current = next; setRgb(next); };

  return <View style={styles.panel}>
    {heading ? <Text accessibilityRole="header" style={styles.heading}>{heading}</Text> : null}
    <FormTextInput accessibilityLabel="分類名" style={styles.input} value={value.name} placeholder="分類名" maxLength={40} editable={!busy} onChangeText={name => update({ name })} />
    <View style={styles.swatches}>{CATEGORY_PRESETS.map(color => <Pressable key={color} accessibilityRole="button" accessibilityLabel={`色 ${color}`}
      accessibilityState={{ selected: value.color.toUpperCase() === color.toUpperCase() }} disabled={busy}
      style={[styles.swatch, { backgroundColor: color }, value.color.toUpperCase() === color.toUpperCase() && styles.selected]}
      onPress={() => { update({ color }); updateRgb(colorChannels(color)); setCustom(false); }} />)}</View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: custom }} disabled={busy}
      onPress={() => { setCustom(!custom); updateRgb(colorChannels(latest.current.color)); }} style={styles.select}>
      <Text style={styles.action}>カスタムカラー</Text><Chevron direction={custom ? 'up' : 'down'} />
    </Pressable>
    {custom ? <View style={styles.row}>{['R', 'G', 'B'].map((name, i) => <View key={name} style={{ flex: 1, gap: 4 }}>
      <Text style={styles.caption}>{name}（0〜255）</Text>
      <FormTextInput accessibilityLabel={`カラー${name}`} style={[styles.input, { textAlign: 'center' }]} keyboardType="number-pad"
        value={rgb[i]} maxLength={3} editable={!busy} onChangeText={text => {
          const next = latestRgb.current.map((channel, index) => index === i ? text.normalize('NFKC').replace(/[^0-9]/g, '') : channel);
          updateRgb(next);
          if (validChannels(next)) update({ color: '#' + next.map(channel => Number(channel).toString(16).padStart(2, '0')).join('').toUpperCase() });
        }} />
    </View>)}</View> : null}
    {custom || !hasPreset ? <View style={[styles.preview, { borderColor: calendarDisplayColor(value.color, dark) }]}>
      <View style={[styles.previewColor, { backgroundColor: value.color }]} /><Text style={styles.value}>{value.name || 'プレビュー'} · {value.color}</Text>
    </View> : null}
    <View style={styles.row}>
      {onClose ? <SettingsAction title="閉じる" accessibilityLabel="分類の編集を閉じる" disabled={busy} onPress={onClose} /> : null}
      <SettingsAction title={saveTitle} intent="primary" disabled={busy || !value.name.trim() || custom && !validChannels(rgb)} onPress={() => {
        if (!busy && latest.current.name.trim() && (!custom || validChannels(latestRgb.current))) onSave(latest.current);
      }} />
    </View>
  </View>;
}

const baseStyles = StyleSheet.create({
  panel: { padding: 12, gap: 12, backgroundColor: palette.elevated, borderRadius: 14 },
  heading: { ...typography.label, color: palette.ink, fontWeight: '700' },
  input: { ...typography.body, color: palette.ink, backgroundColor: palette.surface, borderRadius: 10, paddingHorizontal: 12, minHeight: 48, minWidth: 0 },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  swatch: { width: 44, height: 44, borderRadius: 22, borderWidth: 2, borderColor: palette.border },
  selected: { borderColor: palette.ink, borderWidth: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  select: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderWidth: 1, borderColor: palette.inputBorder, borderRadius: 12, paddingHorizontal: 12, minHeight: 46 },
  action: { ...typography.body, color: palette.accent },
  caption: { ...typography.caption, color: palette.muted },
  preview: { minHeight: 42, borderWidth: 2, borderRadius: 10, padding: 8, flexDirection: 'row', alignItems: 'center', gap: 8 },
  previewColor: { width: 14, height: 14, borderRadius: 7 },
  value: { ...typography.body, color: palette.ink, flexShrink: 1 },
});
