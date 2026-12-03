import { SettingsAction, SettingsStatus } from '../../../components/settings-controls';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ActivityIndicator, Text, View, useColorScheme } from 'react-native';
import { BackButton, Card, Page, ScreenHeading, SectionHeading, typography } from '../../../components/planner-ui';
import { plannerColorsForScheme } from '../../../components/planner-theme';
import { useAccountOperation } from '../../settings/account-operation';
import type { V2GoogleTaskRuntime, V2GoogleConnectionReview } from '../v2/google-tasks-runtime';
import type { V2GoogleControl } from '../../../platform/storage/sharing-v2-google-tasks';
import type { GoogleSyncRunResult } from '../../google-sync/coordinator';
import { SettingsCheckbox } from '../../../components/settings-checkbox';
import { useGoogleConnection } from '../../settings/google-connection';

import { readWithDisplayRetry } from '../../../platform/storage/planner-read-retry';

export type V2GoogleTaskUiRuntime = Pick<V2GoogleTaskRuntime, 'readControl' | 'reviewConnection' | 'connect' | 'pause' | 'synchronize'>;
export function V2GoogleTasksScreen({ load, onBack, notice, embedded = false }: { load(): Promise<V2GoogleTaskUiRuntime>; onBack(): void; notice?: ReactNode; embedded?: boolean }) {
  const [attempt, setAttempt] = useState(0);
  return <Loader key={attempt} load={load} onBack={onBack} notice={notice} embedded={embedded} retry={() => setAttempt(value => value + 1)} />;
}
function Loader({ load, onBack, notice, retry, embedded }: { load(): Promise<V2GoogleTaskUiRuntime>; onBack(): void; notice?: ReactNode; retry(): void; embedded: boolean }) {
  const [value, setValue] = useState<{ runtime: V2GoogleTaskUiRuntime; control: V2GoogleControl } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    return readWithDisplayRetry(async isCurrent => {
      const runtime = await load();
      return isCurrent() ? { runtime, control: await runtime.readControl() } : null;
    },
      setValue, () => setFailed(true));
  }, [load]);
  if (value) return <Connection {...value} onBack={onBack} notice={notice} embedded={embedded} />;
  if (embedded) return <View style={{ gap: 8 }}>{failed ? <><Text accessibilityRole="alert" style={typography.caption}>共有家事の接続状態を読み込めませんでした。</Text>
    <SettingsAction placement={embedded ? 'panel' : 'page'} title="Google連携を再読込" compact onPress={retry} /></> : <ActivityIndicator accessibilityLabel="共有家事の接続状態を確認中" />}</View>;
  return <Page header={<BackButton onPress={onBack} />}>{notice}<ScreenHeading title="共有家事とGoogle Tasks" />
    {failed ? <Card><Text accessibilityRole="alert" style={typography.body}>接続設定を読み込めませんでした。</Text>
      <SettingsAction placement={embedded ? 'panel' : 'page'} title="Google連携を再読込" onPress={retry} /></Card> : <ActivityIndicator />}</Page>;
}
function resultMessage(result: GoogleSyncRunResult) {
  if (result.kind === 'success' && result.foregroundRequired) return 'Googleの予定一覧の再取得が必要です。アプリを表示したまま、今すぐ同期を押してください。';
  if (result.kind === 'success') return result.skipped ? '今回は同期を見送りました。接続状態と再試行時刻を確認してください。'
    : `同期しました。追加${result.created ?? 0}件・更新${result.updated ?? 0}件・完了と取消の取込${result.imported ?? 0}件。`;
  if (result.kind === 'retry') return '同期待ち';
  if (result.kind === 'authRequired') return 'Googleの再認証が必要です。';
  return '同期できませんでした。';
}
function Connection({ runtime, control: initial, onBack, notice, embedded }: { runtime: V2GoogleTaskUiRuntime; control: V2GoogleControl; onBack(): void; notice?: ReactNode; embedded: boolean }) {
  const accountOperation = useAccountOperation(), colors = plannerColorsForScheme(useColorScheme());
  const connection = useGoogleConnection();
  const [control, setControl] = useState(initial);
  const [review, setReview] = useState<V2GoogleConnectionReview | null>(null);
  const [busy, setBusy] = useState<'review' | 'connect' | 'sync' | 'pause' | null>(null);
  const working = useRef<typeof busy>(null);
  const accountLease = useRef<{ version: number; release(): void } | null>(null);
  const alive = useRef(true);
  const generation = useRef(0);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    const epoch = generation;
    alive.current = true;
    return () => {
    alive.current = false;
    epoch.current++;
  };
  }, []);
  async function perform(kind: NonNullable<typeof busy>, work: () => Promise<string>, allowDuringSync = false) {
    if (working.current && !(allowDuringSync && working.current === 'sync')) return;
    if (!working.current && accountOperation && !accountOperation.acquire()) return;
    const version = ++generation.current;
    if (accountOperation) accountLease.current = { version, release: accountOperation.release };
    working.current = kind; setBusy(kind); setMessage(null);
    try {
      const result = await work();
      if (!alive.current || generation.current !== version) return;
      const current = await runtime.readControl();
      if (alive.current && generation.current === version) {
        setControl(current);
        setMessage(result === '同期待ち' && current.state?.status === 'retryPending' ? null : result);
      }
    } catch { if (alive.current && generation.current === version) setMessage('Google連携を更新できませんでした。'); }
    finally {
      // An unmounted panel still owns its pending operation; release only when that operation settles.
      if (accountLease.current?.version === version) {
        accountLease.current.release();
        accountLease.current = null;
      }
      if (generation.current === version) { working.current = null; if (alive.current) setBusy(null); }
    }
  }
  const state = control.state; const connected = state?.enabled === true && !state.disconnected;
  const needsAuth = connected && state?.status === 'authRequired';
  const when = (value?: string) => value ? new Date(value).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '未実施';
  const blocked = accountOperation?.busy === true && busy === null;
  const disabled = busy !== null || blocked;
  const connectionStatus = needsAuth ? '再認証が必要' : connected ? '連携中' : state?.disconnected ? '接続を解除済み' : state ? '一時停止中' : '未接続';
  const backgroundSync = () => {
    const version = generation.current;
    void runtime.synchronize({ force: true }).then(async () => {
      if (!alive.current || generation.current !== version) return;
      const next = await runtime.readControl();
      if (alive.current && generation.current === version) setControl(next);
    }).catch(() => { if (alive.current && generation.current === version) setMessage('同期待ち'); });
  };
  const Container = embedded ? View : Card;
  const content = <>{notice}
    {!embedded ? <ScreenHeading title="共有家事とGoogle Tasks" description="共有家事を自分のGoogle Tasksへ同期します。個人の家事の連携設定は別に保存されます。" /> : null}
    <Container style={{ gap: 10 }}>{embedded ? connection
      ? <SettingsCheckbox label="共有の家事" accessibilityLabel="共有家事をGoogle Tasksと同期" value={connected} disabled={disabled || !connection.ready && !connected}
        onValueChange={enabled => { void perform(enabled ? 'connect' : 'pause', async () => {
          if (!enabled) { await runtime.pause(control.revision); return '共有家事の同期を停止しました。'; }
          const selected = await runtime.reviewConnection();
          if (selected.subject !== connection.account?.subject) throw new Error('Googleアカウントが変わりました。');
          await runtime.connect(selected); backgroundSync(); return '共有家事の同期を有効にしました。';
        }); }} />
      : <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <Text accessibilityRole="header" style={{ ...typography.control, color: colors.ink, fontWeight: '700', flex: 1 }}>共有の家事</Text>
        <SettingsStatus>{connectionStatus}</SettingsStatus>
      </View> : <SectionHeading title={connectionStatus} />}
      {control.label && !connection ? <Text style={typography.body}>{control.label}</Text> : null}
      <Text style={typography.caption}>{embedded ? '共有家事を自分のGoogle Tasksへ同期します。' : '本人の家事名・推奨日・完了状態を、確認したGoogleアカウントの専用リストへ送ります。グループへGoogleの識別子やトークンは共有しません。'}</Text>
      {!embedded ? <Text style={typography.caption}>新しい家事は14日先まで、通信は100件以下ずつです。連携済みの家事は、予定日が先へ移動しても同じGoogleタスクを更新します。時刻の指定はLiFlowで確認してください。</Text> : null}
      {!embedded || connected ? <Text style={typography.caption}>完了と取消は双方向に反映します。取消対象は本人が記録した完了だけです。別のメンバーの実施をGoogleから取り消すことはありません。</Text> : null}
      {state ? <Text style={typography.caption}>最終同期：{when(state.lastSuccessfulSyncAt)}{state.status === 'retryPending' ? ' · 同期待ち' : state.status === 'error' ? ' · 同期エラー' : ''}</Text> : null}
      {needsAuth && connection ? <Text accessibilityRole="alert" style={[typography.caption, { color: colors.warning }]}>Googleの再認証が必要です。</Text> : null}
      {!connection || (needsAuth && connection.ready) ? <SettingsAction intent={needsAuth && !review ? 'primary' : 'normal'} placement={embedded ? 'panel' : 'page'} title="Googleアカウントを確認" compact={embedded} disabled={disabled} onPress={() => { void perform('review', async () => {
        const selected = await runtime.reviewConnection();
        if (connection && selected.subject !== connection.account?.subject) throw new Error('Googleアカウントが変わりました。');
        if (alive.current) setReview(selected); return '表示したアカウントを確認して、連携を開始してください。';
      }); }} /> : null}
      {review ? <Card><Text style={typography.label}>{review.label}</Text><SettingsAction placement={embedded ? 'panel' : 'page'} title="このアカウントで連携" compact={embedded} disabled={disabled} onPress={() => { const selected = { ...review };
        void perform('connect', async () => {
        await runtime.connect(selected);
        if (alive.current) setReview(null);
        return resultMessage(await runtime.synchronize({ force: true }));
      }); }} /></Card> : null}
      {state && !needsAuth ? <SettingsAction intent="auxiliary" placement={embedded ? 'panel' : 'page'} title="共有家事を今すぐ同期" compact={embedded} disabled={!connected || disabled} onPress={() => { void perform('sync', async () => resultMessage(await runtime.synchronize({ force: true }))); }} /> : null}
      {connected && !connection ? <SettingsAction placement={embedded ? 'panel' : 'page'} title="Google連携を一時停止" compact={embedded} disabled={blocked || busy !== null && busy !== 'sync'} onPress={() => { void perform('pause', async () => {
        await runtime.pause(control.revision); return 'このグループのGoogle連携を一時停止しました。対応するタスクと履歴は保持しています。';
      }, true); }} /> : null}
      {state && !state.disconnected && !connection ? <SettingsAction intent="destructive" placement={embedded ? 'panel' : 'page'} title="このグループのGoogle接続を解除" compact={embedded} disabled={blocked || busy !== null && busy !== 'sync'} onPress={() => { void perform('pause', async () => {
        await runtime.pause(control.revision, true);
        return 'このグループの接続を解除しました。他の連携とGoogleタスク・履歴は保持しています。';
      }, true); }} /> : null}
    </Container>
    {message ? <Text accessibilityRole="alert" style={typography.body}>{message}</Text> : null}
  </>;
  return embedded ? <View style={{ gap: 10, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 14 }}>{content}</View>
    : <Page header={<BackButton onPress={onBack} />}>{content}</Page>;
}
