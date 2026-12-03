import { useState } from 'react';
import { Keyboard, Pressable, Text, View, useColorScheme, useWindowDimensions } from 'react-native';
import { Chevron } from '../../components/chevron';
import { AppButton, typography } from '../../components/planner-ui';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { FormTextInput } from '../../components/form-text-input';
import { SettingsAction, SettingsLabel, SettingsSegments } from '../../components/settings-controls';
import { CalendarOptionPicker } from './calendar-option-picker';
import { calendarReminderChoices, calendarReminderLabel, MAX_CALENDAR_REMINDER_MINUTES } from './reminder-preferences';

const reminderUnits = [{ id: 'minute', label: '分' }, { id: 'hour', label: '時間' }, { id: 'day', label: '日' }] as const;
const minutesPerUnit = { minute: 1, hour: 60, day: 1440 };
export function CustomCalendarReminder({ minutes, onSave, disabled = false, inline = false }: {
  minutes: number | null; onSave(minutes: number): void; disabled?: boolean; inline?: boolean;
}) {
  const initial = minutes ?? 0;
  const [unit, setUnit] = useState<keyof typeof minutesPerUnit>(initial > 0 && initial % 1440 === 0 ? 'day' : initial > 0 && initial % 60 === 0 ? 'hour' : 'minute');
  const [amount, setAmount] = useState(() => initial > 0 ? String(initial / minutesPerUnit[unit]) : '');
  const [unitOpen, setUnitOpen] = useState(false);
  const next = Number(amount) * minutesPerUnit[unit];
  const valid = /^\d+$/.test(amount) && next > 0 && next <= MAX_CALENDAR_REMINDER_MINUTES;
  const colors = plannerColorsForScheme(useColorScheme());
  const { fontScale } = useWindowDimensions();
  const unitLabel = `${reminderUnits.find(option => option.id === unit)!.label}前`;
  const saveDisabled = !valid || disabled || inline && next === minutes;
  const apply = () => { if (!saveDisabled) { Keyboard.dismiss(); setUnitOpen(false); onSave(next); } };
  return <View style={{ paddingHorizontal: inline ? 0 : 16, paddingTop: inline ? 4 : 12, gap: 8 }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: inline ? 'space-between' : 'center', gap: 8 }}>
      {inline ? <SettingsLabel>カスタム</SettingsLabel> : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', maxWidth: '100%', borderColor: colors.inputBorder,
        borderWidth: 1, borderRadius: 10, backgroundColor: colors.surface, overflow: 'hidden' }}>
        <FormTextInput accessibilityLabel="通知までの時間" keyboardType="number-pad" value={amount} maxLength={5} editable={!disabled} selectTextOnFocus
          placeholder="—" placeholderTextColor={colors.muted}
          onChangeText={value => setAmount(value.normalize('NFKC').replace(/[^0-9]/g, ''))}
          style={{ ...typography.body, width: 58 + Math.max(0, fontScale - 1) * 42, textAlign: 'right', color: colors.ink,
            paddingHorizontal: 8, minHeight: 44 }} />
        <Pressable accessibilityRole="button" accessibilityLabel="通知の単位を選ぶ" accessibilityValue={{ text: unitLabel }}
          accessibilityState={{ expanded: unitOpen, disabled }} disabled={disabled} onPress={() => setUnitOpen(open => !open)}
          style={({ pressed }) => [{ minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingRight: 6, flexShrink: 1 },
            pressed && { backgroundColor: colors.accentSoft }]}>
          <Text style={{ ...typography.body, color: disabled ? colors.disabled : colors.ink }}>{unitLabel}</Text>
          <Chevron direction={unitOpen ? 'up' : 'down'} color={colors.accent} />
        </Pressable>
      </View>
      {inline && !saveDisabled ? <AppButton title="適用" variant="quiet" compact onPress={apply} /> : null}
    </View>
    {unitOpen ? <SettingsSegments<keyof typeof minutesPerUnit>
      options={reminderUnits.map(option => ({ ...option, label: `${option.label}前`, accessibilityLabel: option.label }))}
      value={unit} onValueChange={value => {
        setUnit(value);
        setUnitOpen(false);
      }} disabled={disabled} fullWidth tone="quiet" /> : null}
    {next > MAX_CALENDAR_REMINDER_MINUTES ? <Text accessibilityRole="alert" style={{ ...typography.caption, color: colors.warning }}>30日前まで指定できます。</Text> : null}
    {!inline ? <SettingsAction title="完了" intent="primary" onPress={apply} disabled={saveDisabled} /> : null}
  </View>;
}

export function CalendarReminderPicker({ title, minutes, onChange, onClose, commitOnClose }: {
  title: string; minutes: number | null; onChange(minutes: number | null): void; onClose(): void; commitOnClose?: boolean;
}) {
  const options = calendarReminderChoices(minutes).map(value => ({ value: value === null ? 'none' : String(value), label: calendarReminderLabel(value) }));
  options.push({ value: 'custom', label: 'カスタム' });
  return <CalendarOptionPicker title={title} value={minutes === null ? 'none' : String(minutes)} options={options} onClose={onClose}
    commitOnClose={commitOnClose} onSelect={next => onChange(next === 'none' ? null : Number(next))}
    renderCustom={close => <CustomCalendarReminder minutes={minutes} onSave={next => {
      onChange(next);
      close();
    }} />} />;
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
