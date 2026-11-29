import { useState } from 'react';
import { Pressable, Text, View, useColorScheme } from 'react-native';
import { Chevron } from '../../components/chevron';
import { typography } from '../../components/planner-ui';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { FormTextInput } from '../../components/form-text-input';
import { SettingsAction, SettingsSegments } from '../../components/settings-controls';
import { CalendarOptionPicker } from './calendar-option-picker';
import { calendarReminderChoices, calendarReminderLabel, MAX_CALENDAR_REMINDER_MINUTES } from './reminder-preferences';

const reminderUnits = [{ id: 'minute', label: '分' }, { id: 'hour', label: '時間' }, { id: 'day', label: '日' }] as const;
const minutesPerUnit = { minute: 1, hour: 60, day: 1440 };
export function CustomCalendarReminder({ minutes, onSave, disabled = false }: { minutes: number | null; onSave(minutes: number): void; disabled?: boolean }) {
  const initial = minutes || 10;
  const [unit, setUnit] = useState<keyof typeof minutesPerUnit>(initial % 1440 === 0 ? 'day' : initial % 60 === 0 ? 'hour' : 'minute');
  const [amount, setAmount] = useState(() => String(initial / minutesPerUnit[unit]));
  const next = Number(amount) * minutesPerUnit[unit];
  const valid = /^\d+$/.test(amount) && next > 0 && next <= MAX_CALENDAR_REMINDER_MINUTES;
  const colors = plannerColorsForScheme(useColorScheme());
  return <View style={{ paddingHorizontal: 16, paddingTop: 12, gap: 10 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <FormTextInput accessibilityLabel="通知までの時間" keyboardType="number-pad" value={amount} maxLength={5} editable={!disabled}
        onChangeText={value => setAmount(value.normalize('NFKC').replace(/[^0-9]/g, ''))}
        style={{ ...typography.body, flex: 1, color: colors.ink, backgroundColor: colors.surface, borderColor: colors.inputBorder, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, minHeight: 46 }} />
      <SettingsSegments<keyof typeof minutesPerUnit> options={reminderUnits} value={unit} onValueChange={setUnit} disabled={disabled} />
      <Text style={{ ...typography.body, color: colors.ink }}>前</Text>
    </View>
    {next > MAX_CALENDAR_REMINDER_MINUTES ? <Text accessibilityRole="alert" style={{ ...typography.caption, color: colors.warning }}>30日前まで指定できます。</Text> : null}
    <SettingsAction title="完了" intent="primary" onPress={() => { if (valid && !disabled) onSave(next); }} disabled={!valid || disabled} />
  </View>;
}

export function CalendarReminderPicker({ title, minutes, onChange, onClose, commitOnClose }: {
  title: string; minutes: number | null; onChange(minutes: number | null): void; onClose(): void; commitOnClose?: boolean;
}) {
  const options = calendarReminderChoices(minutes).map(value => ({ value: value === null ? 'none' : String(value), label: calendarReminderLabel(value) }));
  options.push({ value: 'custom', label: 'カスタム' });
  return <CalendarOptionPicker title={title} value={minutes === null ? 'none' : String(minutes)} options={options} onClose={onClose}
    commitOnClose={commitOnClose} onSelect={next => onChange(next === 'none' ? null : Number(next))}
    renderCustom={close => <CustomCalendarReminder minutes={minutes} onSave={next => { onChange(next); close(); }} />} />;
}
export function CalendarReminderField({ minutes, disabled, enabled, onChange }: { minutes: number | null; disabled?: boolean; enabled: boolean; onChange(minutes: number | null): void }) {
  const [open, setOpen] = useState(false); const colors = plannerColorsForScheme(useColorScheme());
  const label = calendarReminderLabel(minutes);
  return <View><Pressable accessibilityRole="button" accessibilityLabel="予定の通知を選択" accessibilityValue={{ text: label }} disabled={disabled} onPress={() => setOpen(true)}
    style={{ minHeight: 60, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
    <View style={{ width: 76 }}><Text style={{ ...typography.body, color: colors.ink }}>通知</Text>{!enabled ? <Text style={{ ...typography.caption, color: colors.muted }}>全体オフ</Text> : null}</View>
    <View style={{ flex: 1, minHeight: 44, backgroundColor: colors.surface, borderRadius: 10, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8 }}><Text style={{ ...typography.body, color: colors.ink, flex: 1 }}>{label}</Text><Chevron direction="down" /></View>
  </Pressable>{open ? <CalendarReminderPicker title="予定の通知" minutes={minutes} onChange={onChange} onClose={() => setOpen(false)} commitOnClose /> : null}</View>;
}
