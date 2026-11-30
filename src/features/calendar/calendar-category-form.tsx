import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { FormTextInput } from '../../components/form-text-input';
import { palette, typography } from '../../components/planner-ui';
import { SettingsAction } from '../../components/settings-controls';
import { usePlannerBorderStyles } from '../../components/use-planner-border-styles';
import { CATEGORY_PRESETS } from './events';
import { SettingsRow } from '../settings/settings-navigation';

export type CalendarCategoryInput = { id?: string; revision: number; name: string; color: string };
const colorChannels = (color: string) => Array.from({ length: 3 }, (_, index) => String(parseInt(color.slice(1 + index * 2, 3 + index * 2), 16)));
const validChannels = (rgb: string[]) => rgb.every(value => value !== '' && Number(value) <= 255);
const presetRows = [CATEGORY_PRESETS.slice(0, 4), CATEGORY_PRESETS.slice(4)];

export function CalendarCategoryForm({ initial, busy, saveTitle = '分類を保存', onClose, onSave, heading }: {
  initial: CalendarCategoryInput; busy: boolean; saveTitle?: string; heading?: string;
  onClose?: () => void; onSave(value: CalendarCategoryInput): void;
}) {
  const styles = usePlannerBorderStyles(baseStyles);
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
    <View style={styles.palette}>{presetRows.map(row => <View key={row[0]} style={styles.swatchRow}>
      {row.map(color => {
        const selected = value.color.toUpperCase() === color.toUpperCase();
        return <Pressable key={color} accessibilityRole="button" accessibilityLabel={`色 ${color}`}
          accessibilityState={{ selected, disabled: busy }} disabled={busy}
          style={({ pressed }) => [styles.swatchTarget, pressed && styles.pressed]}
          onPress={() => { update({ color }); updateRgb(colorChannels(color)); setCustom(false); }}>
          <View aria-hidden style={[styles.swatchRing, selected && styles.selected]}>
            <View style={[styles.swatch, { backgroundColor: color }]} />
          </View>
        </Pressable>;
      })}
    </View>)}</View>
    <SettingsRow title="カスタムカラー" expanded={custom} disabled={busy}
      leading={hasPreset ? undefined : <View aria-hidden style={[styles.customSwatch, { backgroundColor: value.color }]} />}
      summary={hasPreset ? undefined : value.color}
      onPress={() => { setCustom(!custom); updateRgb(colorChannels(latest.current.color)); }} />
    {custom ? <View style={styles.row}>{['R', 'G', 'B'].map((name, i) => <View key={name} style={{ flex: 1, gap: 4 }}>
      <Text style={styles.caption}>{name}（0〜255）</Text>
      <FormTextInput accessibilityLabel={`カラー${name}`} style={[styles.input, { textAlign: 'center' }]} keyboardType="number-pad"
        value={rgb[i]} maxLength={3} editable={!busy} onChangeText={text => {
          const next = latestRgb.current.map((channel, index) => index === i ? text.normalize('NFKC').replace(/[^0-9]/g, '') : channel);
          updateRgb(next);
          if (validChannels(next)) update({ color: '#' + next.map(channel => Number(channel).toString(16).padStart(2, '0')).join('').toUpperCase() });
        }} />
    </View>)}</View> : null}
    <View style={styles.row}>
      {onClose ? <SettingsAction title="閉じる" accessibilityLabel="分類の編集を閉じる" disabled={busy} onPress={onClose} /> : null}
      <SettingsAction title={saveTitle} style={styles.save} intent="primary" disabled={busy || !value.name.trim() || custom && !validChannels(rgb)} onPress={() => {
        if (!busy && latest.current.name.trim() && (!custom || validChannels(latestRgb.current))) onSave(latest.current);
      }} />
    </View>
  </View>;
}

const baseStyles = StyleSheet.create({
  panel: { padding: 12, gap: 12, backgroundColor: palette.elevated, borderRadius: 14 },
  heading: { ...typography.label, color: palette.ink, fontWeight: '700' },
  input: { ...typography.body, color: palette.ink, backgroundColor: palette.surface, borderRadius: 10, paddingHorizontal: 12, minHeight: 48, minWidth: 0 },
  palette: { width: '100%', maxWidth: 320, alignSelf: 'center' },
  swatchRow: { flexDirection: 'row' },
  swatchTarget: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  pressed: { backgroundColor: palette.accentSoft },
  swatchRing: { width: 34, height: 34, borderRadius: 17, borderWidth: 2, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  swatch: { width: 26, height: 26, borderRadius: 13, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.border },
  selected: { borderColor: palette.ink },
  customSwatch: { width: 16, height: 16, borderRadius: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  save: { flex: 1 },
  caption: { ...typography.caption, color: palette.muted },
});
