import { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View, useColorScheme } from 'react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import { SettingsCheckbox } from '../../components/settings-checkbox';
import { SettingsAction } from '../../components/settings-controls';
import { typography } from '../../components/planner-ui';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { expoLocalNotificationGateway } from '../../platform/notifications/expo-local-notification-gateway';
import { setCalendarDefaultReminder, setCalendarNotificationsEnabled } from '../../platform/storage/calendar-reminders';
import { SettingsRow } from '../settings/settings-navigation';
import { CustomCalendarReminder } from './calendar-reminder-field';
import { calendarReminderChoices, calendarReminderLabel } from './reminder-preferences';
import { useCalendarReminders } from './use-calendar-reminders';
import { NotificationPermissionRecovery, useDeviceNotificationPermission } from '../notifications/notification-permission-recovery';
const readCalendarPermission = () => expoLocalNotificationGateway.hasPermissionForChannel?.('calendar') ?? expoLocalNotificationGateway.hasPermission();

export function CalendarNotificationSettings({ database }: { database: SQLiteDatabase }) {
  const { settings, error: readError, loading, retry } = useCalendarReminders(database);
  const colors = plannerColorsForScheme(useColorScheme());
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const current = useRef<SQLiteDatabase | null>(database);
  const [openDeviceSettings, setOpenDeviceSettings] = useState<SQLiteDatabase | null>(null);
  const [defaultExpanded, setDefaultExpanded] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const devicePermission = useDeviceNotificationPermission(database, settings.enabled && !loading && !readError, readCalendarPermission);
  useEffect(() => { current.current = database; return () => { current.current = null; }; }, [database]);
  const save = async (setting: { enabled: boolean } | { defaultMinutes: number | null }, onSaved?: () => void) => {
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
      if (current.current === database) onSaved?.();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '通知設定を保存できませんでした。'); }
    finally { pending.current = false; setBusy(false); }
  };
  const disabled = busy || loading || Boolean(readError);
  const closeDefault = () => {
    setDefaultExpanded(false); setCustomOpen(false);
  };
  const chooseDefault = (defaultMinutes: number | null) => {
    if (defaultMinutes === settings.defaultMinutes) closeDefault();
    else void save({ defaultMinutes }, closeDefault);
  };
  return <View style={{ gap: 8 }}>
    <View style={{ paddingLeft: 15 }}><SettingsCheckbox label="カレンダー通知" accessibilityLabel="カレンダー通知を受け取る"
      value={settings.enabled} disabled={disabled} onValueChange={enabled => {
        if (!enabled) closeDefault();
        void save({ enabled });
      }} /></View>
    {settings.enabled ? <SettingsRow title="新しい予定の通知" summary={calendarReminderLabel(settings.defaultMinutes)}
      expanded={defaultExpanded} disabled={disabled} onPress={() => { setDefaultExpanded(!defaultExpanded); setCustomOpen(false); }} /> : null}
    {settings.enabled && defaultExpanded ? <View style={{ gap: 2, paddingLeft: 12 }}>
      {!customOpen ? calendarReminderChoices(settings.defaultMinutes).map(minutes => {
          const selected = minutes === settings.defaultMinutes;
          return <Pressable key={minutes ?? 'none'} accessibilityRole="radio" accessibilityLabel={calendarReminderLabel(minutes)}
            accessibilityState={{ checked: selected, disabled }} disabled={disabled} onPress={() => chooseDefault(minutes)}
            style={({ pressed }) => ({ minHeight: 44, paddingHorizontal: 15, flexDirection: 'row', alignItems: 'center', gap: 8,
              backgroundColor: selected || pressed ? colors.accentSoft : colors.surface })}>
            <Text style={{ ...typography.body, color: colors.ink, flex: 1 }}>{calendarReminderLabel(minutes)}</Text>
            {selected ? <Text aria-hidden style={{ ...typography.body, color: colors.accent }}>✓</Text> : null}
          </Pressable>;
        }) : null}
      <SettingsRow title="カスタム" expanded={customOpen} disabled={disabled} onPress={() => setCustomOpen(!customOpen)} />
      {customOpen ? <CustomCalendarReminder minutes={settings.defaultMinutes} onSave={chooseDefault} disabled={disabled} /> : null}
    </View> : null}
    {error || readError ? <Text accessibilityRole="alert" style={{ ...typography.caption, color: colors.warning }}>{error ?? readError}</Text> : null}
    {readError ? <SettingsAction title="通知設定を再読み込み" placement="page" compact disabled={busy} onPress={retry} /> : null}
    {devicePermission === false && !error ? <Text accessibilityLiveRegion="polite" style={{ ...typography.caption, color: colors.warning }}>端末の通知がオフです。</Text> : null}
    {permissionDenied || devicePermission === false ? <NotificationPermissionRecovery scope={database} disabled={disabled} checkPermission={readCalendarPermission}
      onAutomaticOpen={openDeviceSettings === database ? () => setOpenDeviceSettings(null) : undefined}
      onGranted={permissionDenied ? () => save({ enabled: true }) : undefined} /> : null}
  </View>;
}
