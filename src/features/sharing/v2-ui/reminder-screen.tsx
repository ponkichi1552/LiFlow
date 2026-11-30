import { SettingsAction } from '../../../components/settings-controls';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Text, View } from 'react-native';
import { AppButton, BackButton, Card, Page, ScreenHeading, SectionHeading, typography } from '../../../components/planner-ui';
import { CalendarField } from '../../calendar/calendar-field';
import { localDateFromDate } from '../../../domain/scheduling/local-date';
import type { V2ReminderRuntime } from '../v2/reminder-runtime';
import type { V2ReminderControl } from '../../../platform/storage/sharing-v2-reminders';
import { createV2ReminderEditor } from './reminder-editor';
import { useV2DraftLifecycle } from './use-draft-lifecycle';
import type { ReactNode } from 'react';
import { SettingsCheckbox } from '../../../components/settings-checkbox';
import { NotificationPermissionRecovery, useDeviceNotificationPermission } from '../../notifications/notification-permission-recovery';

import { readWithDisplayRetry } from '../../../platform/storage/planner-read-retry';

export function V2ReminderScreen({ load, onBack, notice, embedded = false, devicePermissionNoticeShown = false }: {
  load: () => Promise<V2ReminderRuntime>; onBack: () => void; notice?: ReactNode; embedded?: boolean; devicePermissionNoticeShown?: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  return <ReminderLoader key={attempt} load={load} onBack={onBack} reload={() => setAttempt(value => value + 1)} notice={notice}
    embedded={embedded} devicePermissionNoticeShown={devicePermissionNoticeShown} />;
}
function ReminderLoader({ load, onBack, reload, notice, embedded, devicePermissionNoticeShown }: {
  load: () => Promise<V2ReminderRuntime>; onBack: () => void; reload: () => void; notice?: ReactNode; embedded: boolean; devicePermissionNoticeShown: boolean;
}) {
  const [value, setValue] = useState<{ runtime: V2ReminderRuntime; saved: V2ReminderControl } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    return readWithDisplayRetry(async isCurrent => {
      const runtime = await load();
      return isCurrent() ? { runtime, saved: await runtime.store.read() } : null;
    },
      setValue, () => setFailed(true));
  }, [load]);
  if (value) return <ReminderEditor {...value} onBack={onBack} notice={notice} embedded={embedded} devicePermissionNoticeShown={devicePermissionNoticeShown} />;
  if (embedded) return <View>{failed ? <><Text accessibilityRole="alert" style={typography.caption}>共有家事の通知設定を読み込めませんでした。</Text>
    <SettingsAction title="通知設定を再読込" onPress={reload} /></> : <ActivityIndicator accessibilityLabel="共有家事の通知設定を確認中" />}</View>;
  return <Page header={<BackButton onPress={onBack} />}>{notice}<ScreenHeading title="このグループの通知" />
    {failed ? <Card><Text accessibilityRole="alert" style={typography.body}>通知設定を読み込めませんでした。</Text>
      <AppButton title="通知設定を再読込" onPress={reload} /></Card> : <ActivityIndicator />}</Page>;
}
function ReminderEditor({ runtime, saved, onBack, notice, embedded, devicePermissionNoticeShown }: {
  runtime: V2ReminderRuntime; saved: V2ReminderControl; onBack: () => void; notice?: ReactNode; embedded: boolean; devicePermissionNoticeShown: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const alive = useRef(true);
  const [message, setMessage] = useState<string | null>(null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [openDeviceSettings, setOpenDeviceSettings] = useState(false);
  const delivery = useRef<{ revision: number; retry: boolean; timer?: ReturnType<typeof setTimeout> }>({ revision: 0, retry: false });
  useEffect(() => {
    alive.current = true; const state = delivery.current;
    return () => { alive.current = false; clearTimeout(state.timer); };
  }, []);
  const updateDelivery = useCallback(async () => {
    const state = delivery.current; const revision = ++state.revision;
    clearTimeout(state.timer);
    const current = () => alive.current && state.revision === revision;
    async function reconcile(allowRetry: boolean) {
      try {
        const permitted = await runtime.permissionStatus(); const result = await runtime.synchronize();
        if (result.reservations?.failed) throw new Error('通知を予約できませんでした。');
        if (current()) { state.retry = false; setPermissionDenied(!permitted); setMessage(!permitted
          ? '端末の通知がオフです。' : result.skippedDates.length
          ? '地域の時刻が存在しない日は通知を省略します。' : null); }
      } catch {
        if (!current()) return;
        state.retry = true;
        setMessage(allowRetry ? null : '通知を予約できませんでした。');
        if (allowRetry) state.timer = setTimeout(() => {
          if (current() && AppState.currentState === 'active') void reconcile(false);
        }, 800);
      }
    }
    await reconcile(true);
  }, [runtime]);
  const [store] = useState(() => createV2ReminderEditor({ store: runtime.store, saved }));
  // Finish delivery of an accepted preference even if navigation unmounts this editor; alive guards UI feedback.
  useLayoutEffect(() => { store.setAfterSave(() => { void updateDelivery(); }); }, [store, updateDelivery]);
  const { snapshot: state, navigateAfterSave } = useV2DraftLifecycle(store);
  const devicePermission = useDeviceNotificationPermission(runtime, state.raw.enabled, runtime.permissionStatus);
  const showBlockedNotice = devicePermission === false && !permissionDenied && !devicePermissionNoticeShown;
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => { if (next === 'active' && delivery.current.retry) void updateDelivery(); });
    return () => subscription.remove();
  }, [updateDelivery]);
  async function toggle(enabled: boolean) {
    if (working.current) return; working.current = true; setBusy(true); setMessage(null);
    try {
      if (!await store.flush()) return;
      if (enabled && !await runtime.requestPermission(() => { if (alive.current) setOpenDeviceSettings(true); })) {
        if (alive.current) { setPermissionDenied(true); setMessage('通知が許可されていません。'); }
        return;
      }
      if (alive.current) setPermissionDenied(false);
      if (!alive.current) return;
      store.resumeNavigation();
      store.change({ enabled });
      await store.flush();
    } catch { if (alive.current) setMessage('通知の許可を確認できませんでした。'); }
    finally { store.resumeNavigation(); working.current = false; if (alive.current) setBusy(false); }
  }
  const change = (patch: Parameters<typeof store.change>[0]) => { if (!working.current) store.change(patch); };
  const Container = embedded ? View : Card;
  const content = <>{notice}
    {!embedded ? <ScreenHeading title="このグループの通知" description="この端末と本人だけの設定です。他のメンバーの通知設定は変わりません。" /> : null}
    {state.validation ? <Text accessibilityRole="alert" style={typography.caption}>{state.validation}</Text> : null}
    {state.status.error ? <Card><Text accessibilityRole="alert" style={typography.caption}>{state.status.error}</Text>
      <AppButton title="通知設定の保存を再試行" disabled={busy} onPress={() => { void store.flush(); }} /></Card> : null}

    <Container style={{ gap: 10 }}>{!embedded ? <SectionHeading title="共有家事のお知らせ" /> : null}
      <SettingsCheckbox label={embedded ? '共有家事の通知' : '通知を受け取る'}
        description={embedded ? '担当・未担当の家事を通知。この端末だけの設定です。' : '本人担当と担当未確定の共通家事を通知します。'}
        accessibilityLabel="このグループの通知を受け取る" value={state.raw.enabled} disabled={busy} onValueChange={value => void toggle(value)} />
      {!embedded ? <Text style={typography.caption}>時刻未設定の家事は日ごとの負荷だけを確認し、上限以上で通知します。</Text> : null}
      {state.raw.enabled ? <>
        <CalendarField label="共有家事の通知時刻" mode="time" date={localDateFromDate(new Date())} minute={Number(state.raw.hour) * 60 + Number(state.raw.minute)}
          disabled={busy} borderless commitOnDone="or-backdrop" onMinute={value => {
            change({ hour: String(Math.floor(value / 60)), minute: String(value % 60) });
            void store.flush();
          }} />
        <Text style={typography.caption}>グループの地域の時刻です。</Text>
      </> : null}
    </Container>
    {message ? <Text accessibilityRole="alert" style={typography.caption}>{message}</Text> : null}
    {showBlockedNotice ? <Text accessibilityLiveRegion="polite" style={typography.caption}>端末の通知がオフです。</Text> : null}
    {permissionDenied || showBlockedNotice ? <NotificationPermissionRecovery scope={runtime} disabled={busy} checkPermission={runtime.permissionStatus}
      onAutomaticOpen={openDeviceSettings ? () => setOpenDeviceSettings(false) : undefined}
      onGranted={state.raw.enabled ? () => updateDelivery() : permissionDenied ? () => toggle(true) : undefined} /> : null}
  </>;
  return embedded ? <View style={{ gap: 12 }}>{content}</View> : <Page keyboardAware header={<BackButton disabled={busy} onPress={() => { void navigateAfterSave(onBack); }} />}>{content}</Page>;
}
