import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Text, useColorScheme } from 'react-native';
import { Page, typography } from '../../components/planner-ui';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { SettingsAction, SettingsGroup, SettingsStatus } from '../../components/settings-controls';
import { SettingsHeader } from '../../components/settings-header';
import { accountDeletionEnabled } from '../../platform/sharing/account-deletion-config';
import type { AccountDeletionState } from '../../platform/sharing/account-deletion-api';
import type { AccountDeletionGroupChoice, openAccountDeletion } from '../../platform/sharing/account-deletion';

type DeletionSession = Awaited<ReturnType<typeof openAccountDeletion>>;
type Successor = Awaited<ReturnType<DeletionSession['successors']>>[number];
const blockedMessages: Record<string, string> = {
  group_review_required: '共有グループの状態を確認する必要があります。',
  restore_active: '共有データの復旧が終わってから削除できます。',
  billing_review_required: '購入の状態を確認する必要があります。',
  analysis_review_required: '説明書の解析が終わってから削除できます。',
  apple_revocation_required: 'Appleで本人確認できる端末から手続きしてください。',
};
const handoverMessages: Record<string, string> = {
  'sharing/cloud-changed': 'この端末に最新の共有データがありません。',
  group_rekey_required: '共有鍵を更新してから引き継げます。',
  request_too_large: '共有履歴がこの手続きで扱える容量を超えています。',
};

export function AccountDeletionScreen({ userId, onBack }: { userId: string | null; onBack(): void }) {
  const colors = plannerColorsForScheme(useColorScheme());
  const [status, setStatus] = useState<AccountDeletionState | null>(null);
  const [successors, setSuccessors] = useState<Successor[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const operation = useRef<symbol | null>(null);
  const run = useCallback(async (choice: AccountDeletionGroupChoice | 'request' | 'read') => {
    if (!accountDeletionEnabled || operation.current) return;
    const key = Symbol(); operation.current = key;
    const current = () => operation.current === key;
    setBusy(true); setMessage(null);
    try {
      const runtime = await import('../../platform/sharing/account-deletion');
      if (!current()) return;
      if (!userId) {
        const receipt = await runtime.readSavedAccountDeletionReceipt();
        if (!receipt) {
          if (current()) setStatus(null);
          return;
        }
        const receiptStatus = await runtime.refreshAccountDeletionReceipt(receipt);
        if (current()) setStatus({ status: receiptStatus });
        return;
      }
      const session = await runtime.openAccountDeletion(userId);
      if (!current()) return;
      if (choice === 'read') {
        const next = await session.read();
        if (!current()) return;
        setStatus(next); setSuccessors([]);
        try {
          const candidates = await session.successors(next);
          if (current()) setSuccessors(candidates);
        } catch {
          if (current()) setMessage('引き継ぐ相手を確認できませんでした。');
        }
      } else {
        const next = await session.request(choice === 'request' ? undefined : choice);
        if (current()) { setStatus(next); setSuccessors([]); }
      }
    } catch (error) {
      if (current()) {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
        const handoverMessage = typeof choice === 'object' && choice.kind === 'transfer' ? handoverMessages[code] : undefined;
        setStatus(null); setSuccessors([]);
        setMessage(choice === 'read' ? '削除の状態を確認できませんでした。'
          : handoverMessage ?? '手続きの結果を確認できませんでした。');
      }
    } finally {
      if (current()) { operation.current = null; setBusy(false); }
    }
  }, [userId]);

  useEffect(() => {
    let mounted = true;
    void Promise.resolve().then(() => { if (mounted) return run('read'); });
    return () => { mounted = false; operation.current = null; };
  }, [run]);

  const confirm = (choice: AccountDeletionGroupChoice | 'request', detail: string) => {
    Alert.alert('アカウントを削除しますか？', detail, [
      { text: 'キャンセル', style: 'cancel' },
      { text: '削除する', style: 'destructive', onPress: () => void run(choice) },
    ]);
  };
  const absent = !status && !busy && !message;
  const ownerGroup = status?.status === 'blocked' && status.groupAction === 'owner' ? status.groupId : undefined;
  const memberGroup = status?.status === 'blocked' && status.groupAction === 'member' ? status.groupId : undefined;
  const confirmed = status?.status === 'pending' || status?.status === 'completed';
  return <Page header={<SettingsHeader title={userId ? "アカウントを削除" : "削除の状態"} onBack={onBack} />} onEdgeBack={onBack} contentStyle={{ gap: 14 }}>
    {busy && !status ? <ActivityIndicator accessibilityLabel="削除の状態を確認中" color={colors.accentControl} /> : null}
    {absent ? <SettingsStatus>{accountDeletionEnabled ? 'この端末に確認できる削除申請はありません。' : '現在、このビルドでは退会受付を利用できません。'}</SettingsStatus> : null}
    {confirmed ? <SettingsStatus>{status.status === 'completed' ? 'アカウントを削除しました。' : '削除を受け付けました。'}</SettingsStatus> : null}
    {message ? <Text accessibilityRole="alert" style={{ ...typography.body, color: colors.warning }}>{message}</Text> : null}
    {message || status?.status === 'pending' || status?.status === 'blocked' && !ownerGroup && !memberGroup ? <SettingsAction title="削除の状態を確認"
      placement="page" disabled={busy} onPress={() => void run('read')} /> : null}
    {status && !confirmed ? <Text style={{ ...typography.body, color: colors.ink }}>月額契約の解約は購入したストアで行ってください。</Text> : null}
    {status?.status === 'ready' ? <SettingsAction title="アカウントを削除" intent="destructive" disabled={busy}
      onPress={() => confirm('request', status.retainsSharedHistory ? 'アカウントデータを削除します。共有グループの履歴は残ります。' : 'LiFlowに保存されたアカウントデータを削除します。')} /> : null}
    {memberGroup ? <SettingsAction title="グループを退出して削除" intent="destructive" disabled={busy}
      onPress={() => confirm({ kind: 'leave', groupId: memberGroup }, '共有グループから退出し、アカウントを削除します。共有履歴は残ります。')} /> : null}
    {ownerGroup ? <>
      {successors.length ? <SettingsGroup title="引き継ぐ相手を選ぶ">
        {successors.map(successor => <SettingsAction key={successor.deviceId} title={successor.label} disabled={busy}
          onPress={() => confirm({ kind: 'transfer', groupId: ownerGroup, successor }, `${successor.label}に管理者を引き継ぎ、アカウントを削除します。共有履歴は残ります。`)} />)}
      </SettingsGroup> : null}
      <SettingsAction title="グループを削除して退会" intent="destructive" disabled={busy}
        onPress={() => confirm({ kind: 'close', groupId: ownerGroup }, '共有グループが全員に使えなくなります。LiFlowのアカウントも削除します。')} />
    </> : null}
    {status?.status === 'blocked' && !ownerGroup && !memberGroup ? <SettingsStatus>
      {blockedMessages[status.reason ?? ''] ?? '現在、削除を受け付けられません。'}
    </SettingsStatus> : null}
  </Page>;
}
