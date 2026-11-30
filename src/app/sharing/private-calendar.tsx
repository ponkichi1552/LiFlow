import { useCallback } from 'react';
import { sharingRestoreDestination } from '../../features/sharing/group-settings-sections';
import { useRouter } from 'expo-router';
import { Share, Text } from 'react-native';
import { AppButton, Card, Page, typography } from '../../components/planner-ui';
import { SettingsHeader } from '../../components/settings-header';
import { useWorkspace } from '../../hooks/use-workspace';
import { PrivateCalendarDeviceScreen } from '../../features/sharing/private-calendar/device-screen';
import { openPrivateCalendarDevices } from '../../platform/sharing/private-calendar-devices';

export default function PrivateCalendarDevicesRoute() {
  const { userId, ready } = useWorkspace(); const router = useRouter();
  const loadSession = useCallback(async () => {
    if (!userId) throw new Error('本人用アカウントを確認してください。');
    return openPrivateCalendarDevices(userId);
  }, [userId]);
  const onBack = () => router.canGoBack() ? router.back() : router.replace('/sharing');
  if (!ready || !userId) return <Page header={<SettingsHeader title="同期する端末" onBack={onBack} />}>
    <Card><Text style={typography.body}>{ready ? '本人の端末を管理するには、以前のアカウントで復元してください。' : '共有の状態を確認中…'}</Text>{ready ? <AppButton title="以前のグループの復元へ" onPress={() => router.replace(sharingRestoreDestination)} /> : null}</Card></Page>;
  return <PrivateCalendarDeviceScreen key={userId} loadSession={loadSession} onBack={onBack}
    onShare={async value => { await Share.share({ message: typeof value === 'string' ? value : JSON.stringify(value) }); }} />;
}
