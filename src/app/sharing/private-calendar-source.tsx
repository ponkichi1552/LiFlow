import { useCallback } from 'react';
import { sharingRestoreDestination } from '../../features/sharing/group-settings-sections';
import { useRouter } from 'expo-router';
import { Text } from 'react-native';
import { AppButton, Card, Page, typography } from '../../components/planner-ui';
import { SettingsHeader } from '../../components/settings-header';
import { useWorkspace } from '../../hooks/use-workspace';
import { PrivateCalendarSourceScreen } from '../../features/sharing/private-calendar/source-screen';
import { openPrivateCalendarRuntime } from '../../platform/sharing/private-calendar-runtime';

export default function PrivateCalendarSourceRoute() {
  const { ready, userId } = useWorkspace(); const router = useRouter();
  const loadRuntime = useCallback(async () => {
    if (!userId) throw new Error('本人用アカウントを確認してください。');
    return openPrivateCalendarRuntime(userId);
  }, [userId]);
  const onBack = () => router.canGoBack() ? router.back() : router.replace(ready && userId ? '/sharing/private-calendar' : '/sharing');
  if (!ready || !userId) return <Page header={<SettingsHeader title="空き時間の端末間同期" wrapTitle onBack={onBack} />}>
    <Card><Text style={typography.body}>{ready ? '本人用カレンダーを設定するには、以前のアカウントで復元してください。' : '共有の状態を確認中…'}</Text>{ready ? <AppButton title="以前のグループの復元へ" onPress={() => router.replace(sharingRestoreDestination)} /> : null}</Card></Page>;
  return <PrivateCalendarSourceScreen key={userId} loadRuntime={loadRuntime} onBack={onBack}
    onDevices={() => router.push('/sharing/private-calendar')} />;
}
