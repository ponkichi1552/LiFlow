import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { SettingsCheckbox } from '../../components/settings-checkbox';
import { SettingsAction, SettingsStatus } from '../../components/settings-controls';
import { palette, typography } from '../../components/planner-ui';
import type { GoogleSyncState } from '../google-sync/contracts';
import { useGoogleConnection } from './google-connection';

export interface PersonalTasksProps {
  state: GoogleSyncState | null; busy: boolean; loaded: boolean; error?: string | null; shared: boolean;
  onToggle(enabled: boolean, selectedSubject?: string): void; onSync(): void;
  calendarOptions?(connected: boolean): ReactNode;
}
export function AccountPersonalGoogleTasks({ state, busy, loaded, error, shared, onToggle, onSync, calendarOptions }: PersonalTasksProps) {
  const connection = useGoogleConnection();
  const enabled = state?.enabled === true && !state.disconnected;
  const connected = connection?.ready && connection.account?.subject === state?.accountSubject;
  const needsReconnect = !connected || state?.status === 'authRequired';
  const disabled = busy || connection?.busy || !loaded;
  return <View style={{ gap: 10 }}>
    <SettingsCheckbox label={shared ? '個人の家事' : '家事の同期'} accessibilityLabel="Google Tasksの自動同期"
      description={!enabled && connection?.ready ? '家事名・予定日・完了状態をGoogle Tasksへ送ります。' : undefined}
      value={enabled} disabled={disabled || !connection?.ready && !enabled}
      onValueChange={value => onToggle(value, value ? connection?.account?.subject : state?.accountSubject)} />
    {calendarOptions?.(!needsReconnect && !connection?.busy)}
    {enabled && !needsReconnect && ['syncing', 'retryPending', 'error'].includes(state.status) ? <SettingsStatus>{state.status === 'syncing' ? '同期中…'
      : state.status === 'retryPending' ? '再試行待ち' : state.status === 'error' ? '同期エラー' : '有効'}</SettingsStatus> : null}
    {enabled && (!needsReconnect || connection?.ready) ? <SettingsAction intent={needsReconnect ? 'normal' : 'auxiliary'} placement="panel"
      title={needsReconnect ? 'Googleに再接続' : '今すぐ同期'} disabled={disabled} onPress={() => {
        if (needsReconnect) void connection?.reconnect().then(account => { if (account) onToggle(true, account.subject); });
        else onSync();
      }} /> : null}
    {error ? <Text accessibilityRole="alert" style={{ ...typography.caption, color: palette.warning }}>{error}</Text> : null}
  </View>;
}
