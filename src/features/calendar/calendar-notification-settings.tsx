import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import { SettingsCheckbox } from '../../components/settings-checkbox';
import { SettingsAction, SettingsLabel } from '../../components/settings-controls';
import { SettingsRow } from '../settings/settings-navigation';
import { typography } from '../../components/planner-ui';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { expoLocalNotificationGateway } from '../../platform/notifications/expo-local-notification-gateway';
import { setCalendarDefaultReminder, setCalendarNotificationsEnabled } from '../../platform/storage/calendar-reminders';
import { CustomCalendarReminder } from './calendar-reminder-field';
import { calendarReminderChoices, calendarReminderLabel } from './reminder-preferences';
import { useCalendarReminders } from './use-calendar-reminders';
import { NotificationPermissionRecovery, useDeviceNotificationPermission } from '../notifications/notification-permission-recovery';
const readCalendarPermission = () => expoLocalNotificationGateway.hasPermissionForChannel?.('calendar') ?? expoLocalNotificationGateway.hasPermission();

export function CalendarNotificationSettings({ database }: { database: SQLiteDatabase }) {
  const { settings, error: readError, loading, retry } = useCalendarReminders(database);
  const colors = plannerColorsForScheme(useColorScheme());
  const [busy, setBusy] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const current = useRef<SQLiteDatabase | null>(database);
  const [openDeviceSettings, setOpenDeviceSettings] = useState<SQLiteDatabase | null>(null);
  const devicePermission = useDeviceNotificationPermission(database, settings.enabled && !loading && !readError, readCalendarPermission);
  useEffect(() => {
    current.current = database;
    return () => { current.current = null; };
  }, [database]);
  const save = async (setting: { enabled: boolean } | { defaultMinutes: number | null }) => {
    if (pending.current) return; pending.current = true; setBusy(true); setError(null);
    try {
      if ('enabled' in setting && setting.enabled && !await expoLocalNotificationGateway.requestPermission(() => {
        if (current.current === database) setOpenDeviceSettings(database);
      })) {
        if (current.current === database) { setPermissionDenied(true); setError('端末の通知がオフです。'); }
        return;
      }
      if (current.current !== database) return;
      if ('enabled' in setting) {
        await setCalendarNotificationsEnabled(database, setting.enabled);
        if (current.current === database) setPermissionDenied(false);
      } else await setCalendarDefaultReminder(database, setting.defaultMinutes);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '通知設定を保存できませんでした。'); }
    finally { pending.current = false; setBusy(false); }
  };
  const disabled = busy || loading || Boolean(readError);
  const presets = calendarReminderChoices(null);
  const customMinutes = presets.includes(settings.defaultMinutes) ? null : settings.defaultMinutes;
  const chooseDefault = (defaultMinutes: number | null) => {
    setCustomOpen(false);
    if (defaultMinutes !== settings.defaultMinutes) void save({ defaultMinutes });
  };
  return <View style={{ gap: 10 }}>
    <SettingsCheckbox label="カレンダー通知" accessibilityLabel="カレンダー通知を受け取る"
      value={settings.enabled} disabled={disabled} onValueChange={enabled => {
        setCustomOpen(false);
        void save({ enabled });
      }} />
    {settings.enabled ? <View style={{ gap: 6 }}>
      <SettingsLabel>新しい予定の通知</SettingsLabel>
      <View>{presets.map(minutes => {
          const selected = minutes === settings.defaultMinutes;
          return <Pressable key={minutes ?? 'none'} accessibilityRole="radio" accessibilityLabel={calendarReminderLabel(minutes)}
            accessibilityState={{ checked: selected, disabled }} disabled={disabled} onPress={() => chooseDefault(minutes)}
            style={({ pressed }) => [styles.choice, { borderBottomColor: colors.border,
              backgroundColor: pressed ? colors.accentSoft : 'transparent' }]}>
            <Text style={{ ...typography.body, color: colors.ink, flex: 1 }}>{calendarReminderLabel(minutes)}</Text>
            {selected ? <Text aria-hidden style={{ ...typography.body, color: colors.accent }}>✓</Text> : null}
          </Pressable>;
        })}</View>
      <SettingsRow title="カスタム" summary={customMinutes === null ? '時間を選ぶ' : calendarReminderLabel(customMinutes)}
        expanded={customOpen} disabled={disabled} onPress={() => setCustomOpen(open => !open)} />
      {customOpen ? <CustomCalendarReminder key={customMinutes ?? 'none'} minutes={customMinutes}
        onSave={chooseDefault} disabled={disabled} /> : null}
    </View> : null}
    {error || readError ? <Text accessibilityRole="alert" style={{ ...typography.caption, color: colors.warning }}>{error ?? readError}</Text> : null}
    {readError ? <SettingsAction title="通知設定を再読み込み" placement="page" compact disabled={busy} onPress={retry} /> : null}
    {devicePermission === false && !error ? <Text accessibilityLiveRegion="polite" style={{ ...typography.caption, color: colors.warning }}>端末の通知がオフです。</Text> : null}
    {permissionDenied || devicePermission === false ? <NotificationPermissionRecovery scope={database} disabled={disabled} checkPermission={readCalendarPermission}
      onAutomaticOpen={openDeviceSettings === database ? () => setOpenDeviceSettings(null) : undefined}
      onGranted={permissionDenied ? () => save({ enabled: true }) : undefined} /> : null}
  </View>;
}

const styles = StyleSheet.create({
  choice: { minHeight: 44, paddingHorizontal: 12, paddingVertical: 8, flexDirection: 'row',
    alignItems: 'center', gap: 8, borderBottomWidth: StyleSheet.hairlineWidth },
});
