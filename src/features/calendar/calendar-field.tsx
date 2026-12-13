import { useRef, useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { SymbolView } from 'expo-symbols';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { palette, typography } from '../../components/planner-ui';
import { SettingsSegments } from '../../components/settings-controls';
import { parseLocalDate } from '../../domain/scheduling/local-date';
import type { LocalDate } from '../../domain/shared/types';
import { minuteLabel } from './events';
import { plannerColorsForScheme, plannerPressColorsForScheme } from '../../components/planner-theme';
import { CalendarTextAction } from './calendar-sheet-header';

/** Pick civil fields in a neutral clock; the event's own timezone validates actual instants later. */
export function CalendarField({ label, date, minute, mode, onDate, onMinute, disabled = false, hideLabel = false, inlineLabel = false, displayValue, commitOnDone = false, borderless = false, empty = false, minimumDate, maximumDate, fullWidth = false, automaticDate }: {
  label: string; date: LocalDate; minute: number; mode: 'date' | 'time'; onDate?: (date: LocalDate) => void; onMinute?: (minute: number) => void;
  disabled?: boolean; hideLabel?: boolean; inlineLabel?: boolean; displayValue?: string; commitOnDone?: boolean | 'or-backdrop'; borderless?: boolean; empty?: boolean;
  minimumDate?: LocalDate; maximumDate?: LocalDate; fullWidth?: boolean;
  /** When automatic, date is only the wheel's initial position (today). */
  automaticDate?: { active: boolean; onSelect(): void };
}) {
  const [open, setOpen] = useState(false);
  const scheme = useColorScheme();
  const parsed = parseLocalDate(date);
  const insets = useSafeAreaInsets();
  const [pickedValue, setPickedValue] = useState<Date | null>(null);
  const pickerSession = useRef<{ value: Date | null; selected: boolean } | null>(null);
  const colors = plannerColorsForScheme(scheme);
  const pressColors = plannerPressColorsForScheme(scheme);
  const value = new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate(), mode === 'date' ? 12 : Math.floor(minute / 60), mode === 'date' ? 0 : minute % 60));
  const dateBounds = mode === 'date' ? {
    minimumDate: minimumDate ? new Date(`${minimumDate}T12:00:00Z`) : undefined,
    maximumDate: maximumDate ? new Date(`${maximumDate}T12:00:00Z`) : undefined,
  } : {};
  const accept = (picked?: Date) => { if (!picked || disabled || !Number.isFinite(picked.getTime())) return;
    if (mode === 'date') onDate?.(picked.toISOString().slice(0, 10) as LocalDate); else onMinute?.(picked.getUTCHours() * 60 + picked.getUTCMinutes()); };
  const choose = (picked: Date | null) => {
    if (!pickerSession.current || disabled) return;
    pickerSession.current = { value: picked, selected: true };
    setPickedValue(picked);
  };
  const finishPicker = (from: 'done' | 'backdrop') => {
    const session = pickerSession.current;
    if (!session) return;
    pickerSession.current = null;
    setOpen(false);
    if (commitOnDone && (from === 'done' || (commitOnDone === 'or-backdrop' && session.selected))) {
      if (session.value) accept(session.value);
      else if (!disabled && session.selected) automaticDate?.onSelect();
    }
    else if (!commitOnDone && from === 'done' && displayValue !== undefined) accept(value);
  };
  const fieldValue = automaticDate?.active ? '自動' : displayValue ?? (mode === 'date' ? date.replaceAll('-', '/') : minuteLabel(minute));
  return <View style={[styles.wrap, !fullWidth && styles.inline]}>{!hideLabel && !inlineLabel ? <Text style={styles.label}>{label}</Text> : null}
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}を選択`} accessibilityValue={{ text: empty ? '未指定' : fieldValue }} disabled={disabled} onPress={() => {
      if (Platform.OS === 'android') DateTimePickerAndroid.open({ value, mode, is24Hour: true, timeZoneName: 'UTC', ...dateBounds,
        ...(mode === 'time' ? { minuteInterval: 5 as const, display: 'spinner' as const } : {}),
        ...(automaticDate ? { neutralButton: { label: automaticDate.active ? '今日' : '自動' },
          onNeutralButtonPress: () => automaticDate.active ? accept(value) : automaticDate.onSelect() } : {}),
        onValueChange: (_event, picked) => {
          // Android also confirms the default date on an untouched dialog.
          if (automaticDate?.active && Number.isFinite(picked?.getTime()) && picked.toISOString().slice(0, 10) === date) return;
          accept(picked);
        } });
      else {
        pickerSession.current = { value: automaticDate?.active ? null : value, selected: false };
        setPickedValue(pickerSession.current.value);
        setOpen(true);
      }
    }} style={({ pressed }) => [styles.button, { borderColor: colors.inputBorder }, borderless && { borderWidth: 0, backgroundColor: colors.surface },
      pressed && !disabled && { backgroundColor: pressColors.tinted }]}><Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.8} style={[styles.value, { color: empty ? colors.muted : colors.ink }]}>{inlineLabel ? `${label}：` : ''}{empty ? '--:--' : fieldValue}</Text>
      <SymbolView name={mode === 'date' ? { ios: 'calendar', android: 'calendar_month' } : { ios: 'clock', android: 'schedule' }} size={19} tintColor={colors.accent} /></Pressable>
    {open && Platform.OS === 'ios' ? <Modal transparent animationType="fade" onRequestClose={() => finishPicker('backdrop')}>
      <View style={styles.pickerOverlay}>
        <Pressable accessibilityRole="button" accessibilityLabel="日時選択を閉じる" onPress={() => finishPicker('backdrop')} style={StyleSheet.absoluteFill} />
        <View style={[styles.pickerPanel, { paddingBottom: Math.max(12, insets.bottom) }]}>
          <View style={[styles.pickerHeader, { borderColor: colors.border }]}><View style={styles.actionSlot} /><Text style={styles.pickerTitle}>{label}</Text><CalendarTextAction title="完了" label={`${label}の選択を完了`} onPress={() => finishPicker('done')} /></View>
          {automaticDate ? <View style={styles.dateMode}>
            <SettingsSegments fullWidth disabled={disabled} options={[{ id: 'auto', label: '自動', accessibilityLabel: `${label}を自動にする` }, { id: 'manual', label: '日付を指定' }]}
              value={pickedValue ? 'manual' : 'auto'} onValueChange={id => choose(id === 'auto' ? null : pickedValue ?? value)} />
          </View> : null}
          <DateTimePicker value={commitOnDone ? pickedValue ?? value : value} mode={mode} timeZoneName="UTC" display="spinner" minuteInterval={mode === 'time' ? 5 : 1} locale="ja-JP" disabled={disabled} themeVariant={scheme === 'dark' ? 'dark' : 'light'} {...dateBounds}
            onValueChange={(_event, picked) => {
              if (!pickerSession.current || !picked || !Number.isFinite(picked.getTime())) return;
              if (!commitOnDone) { accept(picked); return; }
              choose(picked);
            }} style={styles.picker} />
        </View>
      </View>
    </Modal> : null}
  </View>;
}
const styles = StyleSheet.create({ wrap: { gap: 5 }, inline: { flex: 1 }, label: { ...typography.caption, color: palette.muted },
  button: { borderWidth: 1, borderColor: palette.inputBorder, borderRadius: 12, minHeight: 46, paddingHorizontal: 12, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 8 },
  value: { ...typography.body, color: palette.ink, flex: 1 },
  pickerOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: palette.overlay },
  pickerPanel: { backgroundColor: palette.elevated, borderTopLeftRadius: 20, borderTopRightRadius: 20, overflow: 'hidden' },
  // Keep the native wheel's measured width; stretching its host leaves the wheels at the leading edge.
  picker: { height: 200, alignSelf: 'center', maxWidth: '100%' },
  dateMode: { paddingHorizontal: 16, paddingTop: 8 },
  pickerHeader: { minHeight: 48, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.border },
  pickerTitle: { ...typography.body, color: palette.ink, fontWeight: '700', flex: 1, textAlign: 'center' },
  actionSlot: { width: 64 },
});
