import { useCallback, useLayoutEffect, useRef } from 'react';
import { Text } from 'react-native';
import { sharingRestoreDestination } from '../../features/sharing/group-settings-sections';
import { useRouter } from 'expo-router';
import { AppButton, BackButton, Card, Page, typography } from '../../components/planner-ui';
import { useWorkspace } from '../../hooks/use-workspace';
import { usePlannerData } from '../../hooks/use-planner-data';
import { PrivatePreferenceScreen } from '../../features/sharing/private-planner/preference-screen';
import { nativePrivatePlannerPreferences } from '../../platform/sharing/private-calendar-secrets';
import { getDeviceTimeZone } from '../../features/google-sync/calendar-availability';
import type { Weekday } from '../../domain/shared/types';
import { readPersonalScheduleSettings } from '../../platform/storage/personal-schedule-settings';
import { openPrivateCalendarRuntime } from '../../platform/sharing/private-calendar-runtime';

export default function PersonalPreferencesRoute() {
  const { ready, userId } = useWorkspace();
  const { database, snapshot } = usePlannerData({ personal: true });
  const router = useRouter();
  const latest = useRef({ userId, database, settings: snapshot?.settings });
  useLayoutEffect(() => {
    latest.current = { userId, database, settings: snapshot?.settings };
    return () => { latest.current = { userId: null, database, settings: undefined }; };
  }, [userId, database, snapshot?.settings]);
  const load = useCallback(async () => {
    if (!userId || latest.current.userId !== userId || latest.current.database !== database) throw new Error('本人用アカウントを確認してください。');
    const settings = latest.current.settings ?? await readPersonalScheduleSettings(database);
    if (latest.current.userId !== userId || latest.current.database !== database) throw new Error('本人用アカウントを確認してください。');
    const runtime = openPrivateCalendarRuntime(userId);
    return { store: nativePrivatePlannerPreferences(userId), defaults: { timeZone: getDeviceTimeZone(),
      restDays: settings.restDays as Weekday[], loadLimits: { heavyDailyLimit: settings.heavyDailyLimit, normalDailyLimit: settings.normalDailyLimit }, allowedBands: [] },
      ...(runtime.plannerSync ? { sync: { engine: runtime.plannerSync, synchronize: runtime.syncPlannerPreferences,
        onConfigure: () => router.push('/sharing/private-calendar') } } : {}) };
  }, [userId, database, router]);
  const onBack = () => router.canGoBack() ? router.back() : router.replace('/settings');
  if (!ready || !userId) return <Page header={<BackButton onPress={onBack} />}><Card><Text style={typography.body}>{ready ? '本人の設定を開くには、以前のアカウントで復元してください。' : '共有の状態を確認中…'}</Text>
    {ready ? <AppButton title="以前のグループの復元へ" onPress={() => router.replace(sharingRestoreDestination)} /> : null}</Card></Page>;
  return <PrivatePreferenceScreen syncOnly key={userId} load={load} onBack={onBack} />;
}
