import { readWithDisplayRetry } from '@/platform/storage/planner-read-retry';
import { GroupManagementLinks } from './group-management-links';
import { GroupRequestSections } from './group-request-sections';
import { groupReviewSummary } from './group-admin-review';
import { useOptionalWorkspaceDisplay } from '@/features/sharing/v2-ui/workspace-data';
import { GroupJoinWaiting, groupSignInCancelled, GroupSettingsStatusRows, GroupSignInActions, GroupSyncStatus } from './group-settings-status';
import { supportsHistoryOnlyCompletions } from '@/features/sharing/v2/payload-schema';
import { FormTextInput as TextInput } from '../../components/form-text-input';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Share, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { AppButton, Card, Page, palette, typography } from '@/components/planner-ui';
import { AccordionSection } from '@/components/accordion-section';
import { ChoreSettingsSources } from '@/features/settings/chore-settings-sources';
import { useWorkspace } from '@/hooks/use-workspace';
import { enableSharingSession, createV2SharingWorkspace, copyV2SharingWorkspace, openSharedWorkspace, requestSharingWorkspace, sharingFailureMessage, sharingSessionUser, subscribeSharingChanges } from '@/platform/sharing/workspaces';
import { GroupCreationForm } from '@/features/sharing/group-creation-form';
import { sharingCreationProtocol } from '@/features/sharing/rollout';
import type { SharedWorkspace } from '@/platform/sharing/workspaces';
import type { SharedWorkspaceOverview } from '@/platform/sharing/workspace-types';
import { isSharingConfigured } from '@/platform/sharing/firebase-services';
import { isSharingAppleSignInAvailable, signInSharingWithApple, signInSharingWithGoogle, startSharingOnDevice } from '@/platform/sharing/auth';
import { sharingInvitationQr } from '@/features/sharing/invitation-qr';
import { parseSharedInvitation, sharedJoinVerificationCode } from '@/features/sharing/invitations';
import type { SharedJoinRequest, SignedSharedInvitation } from '@/features/sharing/invitations';
import { LegacyMigrationPanel } from '@/features/sharing/v2/legacy-migration-panel';
import { V2RecoveryPanel } from '@/features/sharing/v2/recovery-panel';
import { SettingsHeader, SettingsList, SettingsRow } from '@/features/settings/settings-navigation';
import { SettingsAction, SettingsGroup, SettingsSegments } from '@/components/settings-controls';
import { sharingRestoreDestination, groupSettingsDestination, groupSettingsSection, groupSettingsTitles, type GroupSettingsSection } from './group-settings-sections';
import { plannerColorsForScheme } from '@/components/planner-theme';
import { SHARING_HELP_PARAGRAPHS } from '@/features/help/help-content';
import { memberLabelWithSelf, v2MemberLabels } from './v2-ui/member-labels';

export default function SharingScreen({ detailOnly = false }: { detailOnly?: boolean }) {
  const context = useWorkspace();
  const params = useLocalSearchParams<{ groupId?: string; section?: string; entry?: string }>();
  const section = groupSettingsSection(params.section);
  const colors = plannerColorsForScheme(useColorScheme());
  const [invitation, setInvitation] = useState({ userId: context.userId, value: '' });
  const link = invitation.userId === context.userId ? invitation.value : '';
  const setLink = (value: string) => setInvitation({ userId: context.userId, value });
  const [entryMode, setEntryMode] = useState<'join' | 'create'>('join');
  const [expanded, setExpanded] = useState<string | null>(params.entry === 'restore' ? 'restore' : null);
  const [previousEntry, setPreviousEntry] = useState(params.entry);
  if (previousEntry !== params.entry) {
    setPreviousEntry(params.entry);
    setExpanded(params.entry === 'restore' ? 'restore' : null);
  }
  const group = context.group?.userId === context.userId ? context.group : null;
  const selectedId = typeof params.groupId === 'string' ? params.groupId : group?.groupId ?? null;
  const [opened, setOpened] = useState<{ workspace: SharedWorkspace; revision: string } | null>(null);
  const [openAttempt, setOpenAttempt] = useState(0);
  const [appleAvailable, setAppleAvailable] = useState(false); const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const visit = useRef(0);
  useFocusEffect(useCallback(() => () => { visit.current++; }, []));
  const alive = useRef(true);
  const [message, setMessage] = useState<string | null>(null);
  const currentUserId = useRef(context.userId);
  useLayoutEffect(() => { currentUserId.current = context.userId; }, [context.userId]);
  const creationProtocol = sharingCreationProtocol();
  const selectedRecord = group?.groupId === selectedId ? group : null;
  const canOpenSelected = detailOnly && Boolean(selectedRecord);
  const selectedRevision = JSON.stringify([selectedRecord?.status, selectedRecord?.localGeneration, selectedRecord?.rosterArchive?.at(-1)?.body.revision]);
  const selected = selectedRecord && opened?.revision === selectedRevision ? opened.workspace : null;
  const run = async (work: () => Promise<void>) => {
    if (inFlight.current) return false; inFlight.current = true; setBusy(true); setMessage(null);
    let workFinished = false;
    try { await work(); workFinished = true; await context.refreshSharing(); return true; }
    catch (cause) {
      if (alive.current && !groupSignInCancelled(cause)) setMessage(userMessage(cause));
      return workFinished;
    }
    finally { inFlight.current = false; if (alive.current) setBusy(false); }
  };
  useEffect(() => {
    alive.current = true;
    if (!detailOnly && isSharingConfigured()) void enableSharingSession().then(context.refreshSharing).catch(() => undefined);
    if (!detailOnly) void isSharingAppleSignInAvailable().then(setAppleAvailable).catch(() => undefined);
    return () => { alive.current = false; };
  }, [context.refreshSharing, detailOnly]);
  useEffect(() => {
    let current = true;
    if (canOpenSelected && selectedId && context.userId) void openSharedWorkspace({ userId: context.userId, groupId: selectedId })
      .then((workspace) => { if (current) setOpened({ workspace, revision: selectedRevision }); }).catch((cause) => { if (current) setMessage(userMessage(cause)); });
    return () => { current = false; };
  }, [canOpenSelected, context.userId, selectedId, selectedRevision, openAttempt]);
  if (detailOnly) return <Page keyboardAware header={<SettingsHeader title={section ? groupSettingsTitles[section] : 'グループ設定'} wrapTitle={section === 'requests'} onBack={() => {
    if (router.canGoBack()) router.back();
    else if (section && selectedId) router.replace({ pathname: '/sharing/group/[groupId]', params: { groupId: selectedId } });
    else router.replace('/sharing');
  }} />} contentStyle={styles.settingsPage}>

    {message ? <Text accessibilityRole="alert" style={styles.error}>{message}</Text> : null}
    {context.ready === false ? <ActivityIndicator accessibilityLabel="アカウントを確認中" color={palette.accentControl} />
      : !context.userId ? <Card><Text style={styles.body}>以前のグループは、連携したアカウントで復元できます。</Text><AppButton title="以前のグループの復元へ" onPress={() => router.replace(sharingRestoreDestination)} /></Card>
      : selected && selected.groupId === selectedId && selected.userId === context.userId ? <GroupDetail key={`${selected.userId}:${selected.groupId}:${selected.identity.deviceId}:${selected.protocol}:${selectedRevision}:${section ?? 'index'}`} workspace={selected} section={section} run={run} busy={busy} />
      : !selectedRecord ? <Card><Text style={styles.body}>現在の所属グループを確認してください。</Text><AppButton title="共有グループへ" onPress={() => router.replace('/sharing')} /></Card>
        : message ? <SettingsAction title="グループ設定を再読込" placement="page" onPress={() => {
          setMessage(null);
          setOpenAttempt(attempt => attempt + 1);
        }} />
        : <ActivityIndicator color={palette.accentControl} />}
  </Page>;
  const sharingHelp = <AccordionSection plain title="共有について" expanded={expanded === 'help'} onToggle={() => setExpanded(expanded === 'help' ? null : 'help')}>
    {SHARING_HELP_PARAGRAPHS.map(paragraph => <Text key={paragraph} style={styles.body}>{paragraph}</Text>)}
  </AccordionSection>;
  const ownerForAction = async () => {
    if (!alive.current || currentUserId.current !== context.userId) throw new Error('共有する利用者が変わりました。もう一度お試しください。');
    const owner = context.userId ?? (await startSharingOnDevice()).uid;
    if (!alive.current || currentUserId.current !== null && currentUserId.current !== owner) throw new Error('共有する利用者が変わりました。もう一度お試しください。');
    return owner;
  };
  const stillOwnsEntry = async (owner: string) => {
    if (!alive.current || currentUserId.current === owner) return alive.current;
    if (context.userId || currentUserId.current) return false;
    const user = await sharingSessionUser();
    return alive.current && (!currentUserId.current || currentUserId.current === owner) && user?.uid === owner;
  };
  return <Page keyboardAware header={<SettingsHeader title="共有グループ" onBack={() => {
    visit.current++;
    if (router.canGoBack()) router.back(); else router.replace('/');
  }} />} contentStyle={styles.entryPage}>
    {!isSharingConfigured() ? <Text accessibilityRole="alert" style={styles.error}>このビルドは共有先が未設定です。</Text> : context.ready === false ?
      <ActivityIndicator accessibilityLabel="参加状態を確認中" color={palette.accentControl} /> : <>
      {group ? <Card>
        <Text style={styles.label}>{group.displayName}</Text>
        <Text style={styles.caption}>{group.status === 'joining' ? '管理者の承認待ち' : group.status === 'creating' ? '端末に保存済み · 共有先への作成待ち' : '参加中'}</Text>
        <AppButton title="グループを管理" compact variant="secondary" onPress={() => {
          visit.current++;
          router.push({ pathname: '/sharing/group/[groupId]', params: { groupId: group.groupId } });
        }} />
      </Card> : <>
        {context.restoration === 'waiting' || context.restoration === 'failed' ? <Text style={styles.caption} accessibilityRole={context.restoration === 'failed' ? 'alert' : undefined}>
          {context.restoration === 'waiting' ? 'グループを復元中です。以前の端末が接続すると自動で参加します。' : 'グループの復元を再試行します。以前の端末も接続してください。'}</Text> : null}
      <View style={styles.entryTabs}><SettingsSegments<'join' | 'create'> wide options={[{ id: 'join', label: '参加する' }, { id: 'create', label: '作成する' }]}
        value={entryMode} onValueChange={setEntryMode} disabled={busy} /></View>
      <View accessibilityElementsHidden={entryMode !== 'create'} importantForAccessibility={entryMode !== 'create' ? 'no-hide-descendants' : 'auto'} style={entryMode !== 'create' ? styles.hiddenEntry : styles.entryForm}>
        <GroupCreationForm key={context.anonymous ? 'device' : context.userId ?? 'device'} protocol={creationProtocol} busy={busy || entryMode !== 'create'} onCreate={(name, kind) => run(async () => {
          if (!kind) return;
          const origin = visit.current;
          const owner = await ownerForAction();
          const workspace = await createV2SharingWorkspace(name, kind, { userId: owner });
          if (await stillOwnsEntry(owner) && visit.current === origin) {
            setExpanded(null);
            router.push({ pathname: '/sharing/group/[groupId]', params: { groupId: workspace.groupId } });
          }
        })} />
      </View>
      <View accessibilityElementsHidden={entryMode !== 'join'} importantForAccessibility={entryMode !== 'join' ? 'no-hide-descendants' : 'auto'} style={entryMode !== 'join' ? styles.hiddenEntry : styles.entryForm}>
        <TextInput style={[styles.input, styles.multiline, { borderColor: colors.inputBorder, backgroundColor: colors.elevated, color: colors.ink }]} multiline value={link} onChangeText={setLink} autoCapitalize="none" autoCorrect={false}
          placeholder="招待コードを貼り付け" accessibilityLabel="招待コード" editable={!busy && entryMode === 'join'} />
        <Text style={styles.caption}>グループの管理者が承認すると参加できます。</Text>
        <AppButton title="参加を申請" disabled={busy || entryMode !== 'join' || !link.trim()} onPress={() => void run(async () => {
          if (!context.userId) parseSharedInvitation(link.trim(), Date.now());
          const origin = visit.current;
          const owner = await ownerForAction();
          const workspace = await requestSharingWorkspace(link, owner);
          if (await stillOwnsEntry(owner) && visit.current === origin) {
            setLink('');
            setExpanded(null);
            router.push({ pathname: '/sharing/group/[groupId]', params: { groupId: workspace.groupId } });
          }
        })} />
      </View>
      {!context.userId ? <AccordionSection plain title="以前のグループの復元" expanded={expanded === 'restore'} onToggle={() => setExpanded(expanded === 'restore' ? null : 'restore')}>
        <GroupSignInActions busy={busy} onGoogle={() => void run(async () => { await signInSharingWithGoogle(); })}
          onApple={appleAvailable ? () => void run(async () => { await signInSharingWithApple(); }) : undefined} />
      </AccordionSection> : null}
      </>}
    </>}
    {!context.userId ? sharingHelp : null}
    {busy ? <ActivityIndicator color={palette.accentControl} /> : null}
    {message ? <Text accessibilityRole="alert" style={styles.error}>{message}</Text> : null}
  </Page>;
}

export function GroupDetail({ workspace, run, busy, section }: { workspace: SharedWorkspace; run: (work: () => Promise<void>) => Promise<boolean>; busy: boolean; section?: GroupSettingsSection }) {
  const context = useWorkspace();
  const display = useOptionalWorkspaceDisplay();
  const colors = plannerColorsForScheme(useColorScheme());
  const [detail, setDetail] = useState<{ record: Awaited<ReturnType<SharedWorkspace['record']>>; pending: number | null;
    snapshot: SharedWorkspaceOverview | null; openError: string | null } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [requests, setRequests] = useState<{ invitation: SignedSharedInvitation; request: SharedJoinRequest }[]>([]);
  const [invalidRequests, setInvalidRequests] = useState<{ invitation: SignedSharedInvitation; userId: string }[]>([]);
  const [requestCursors, setRequestCursors] = useState<{ invitation: SignedSharedInvitation; after: string }[]>([]);
  const [requestRead, setRequestRead] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle');
  const [requestError, setRequestError] = useState<string | null>(null);
  const [requestAttempt, setRequestAttempt] = useState(0);
  const [openInvitations, setOpenInvitations] = useState<{ invitation: SignedSharedInvitation; createdAtMs: number | null }[]>([]);
  const manager = workspace.manager;
  const [invite, setInvite] = useState<Awaited<ReturnType<NonNullable<SharedWorkspace['manager']>['createInvitation']>> | null>(null);
  const [failedQr, setFailedQr] = useState<string | null>(null);
  const [shareError, setShareError] = useState(false);
  const [linkRecovery, setLinkRecovery] = useState(false);
  const [appleRecovery, setAppleRecovery] = useState(false);
  useEffect(() => {
    if (!linkRecovery || !context.anonymous) return;
    let live = true;
    void isSharingAppleSignInAvailable().then(value => { if (live) setAppleRecovery(value); }).catch(() => undefined);
    return () => { live = false; };
  }, [linkRecovery, context.anonymous]);
  const [clock, setClock] = useState(() => Date.now());
  const membersOpen = section === 'members';
  const currentWorkspace = useRef<SharedWorkspace | null>(workspace);
  const visit = useRef(0);
  useEffect(() => {
    currentWorkspace.current = workspace;
    return () => { currentWorkspace.current = null; };
  }, [workspace]);
  const loadState = useRef<{ workspace: SharedWorkspace; pending: Promise<NonNullable<typeof detail>> | null; again: boolean }>({ workspace, pending: null, again: false });
  const sectionReadsOwnModel = section === 'chores' || section === 'requests' || section === 'review';
  const load = useCallback((): Promise<NonNullable<typeof detail>> => {
    const state = loadState.current.workspace === workspace ? loadState.current : (loadState.current = { workspace, pending: null, again: false });
    if (state.pending) { state.again = true; return state.pending; }
    const read = async () => {
      let next: NonNullable<typeof detail>;
      do {
        state.again = false;
        const record = await workspace.record();
        const hasSharedData = record.status === 'active' || record.status === 'creating';
        next = { record, pending: null, snapshot: null, openError: null };
        // These sections verify and read their own model. Opening them never
        // needs the settings index's pending count or a second schedule.
        if (!sectionReadsOwnModel || !hasSharedData || workspace.protocol !== 2) {
          if (currentWorkspace.current === workspace && !section) {
            const initial = next;
            setDetail(previous => previous?.record.status === record.status ? previous : initial);
          }
          const [checkpoint, overview] = await Promise.all([workspace.checkpoint(), (async () => {
            try { return { snapshot: hasSharedData ? await workspace.readOverview() : null, openError: null }; }
            catch (cause) { return { snapshot: null, openError: userMessage(cause) }; }
          })()]);
          next = { record, pending: checkpoint.pendingCount, ...overview };
        }
        if (state.again && currentWorkspace.current === workspace) setDetail(next);
      } while (state.again && currentWorkspace.current === workspace);
      return next;
    };
    const task = read(); state.pending = task;
    void task.finally(() => { if (state.pending === task) state.pending = null; }).catch(() => undefined);
    return task;
  }, [workspace, section, sectionReadsOwnModel]);
  const refresh = useCallback(async () => {
    const next = await load();
    if (currentWorkspace.current === workspace) {
    setDetail(next);
    setLoadError(null);
  }
  }, [load, workspace]);
  useFocusEffect(useCallback(() => {
    let cancel: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      cancel?.();
      cancel = readWithDisplayRetry(load, next => {
        setDetail(next);
        setLoadError(null);
      }, () => setLoadError('グループ設定を読み込めませんでした。'));
    };
    read();
    const unsubscribe = subscribeSharingChanges((scope) => { if (scope?.userId === workspace.userId && scope.groupId === workspace.groupId) {
      clearTimeout(timer);
      timer = setTimeout(read, 80);
    } });
    return () => { visit.current++; cancel?.(); clearTimeout(timer); unsubscribe(); };
  }, [load, workspace]));
  useEffect(() => {
    const latestExpiry = invite?.invitation.body.expiresAt ?? 0;
    const expiresAt = openInvitations.reduce((nearest, entry) => {
      const expiry = entry.invitation.body.expiresAt;
      return expiry > clock ? Math.min(nearest, expiry) : nearest;
    }, latestExpiry > clock ? latestExpiry : Infinity);
    if (Number.isFinite(expiresAt)) {
      const timer = setTimeout(() => setClock(Date.now()), Math.max(1, expiresAt - Date.now()));
      return () => clearTimeout(timer);
    }
  }, [clock, invite, openInvitations]);
  const preparedQr = useMemo(() => {
    try { return invite ? sharingInvitationQr(invite.url) : null; } catch { return null; }
  }, [invite]);
  const activeInvite = invite && invite.invitation.body.expiresAt > clock ? invite : null;
  const qr = activeInvite ? preparedQr : null;
  const roster = workspace.roster();
  const isOwner = roster?.body.ownerDeviceId === workspace.identity.deviceId;
  const isAdmin = roster?.body.ownerUserId === workspace.userId;
  const reviewModel = !section && isAdmin && display?.workspace === workspace ? display.peek()?.model : undefined;
  const reviewSummary = useMemo(() => reviewModel ? groupReviewSummary(reviewModel) : undefined, [reviewModel]);
  const readRequests = useCallback(async (sources: readonly { invitation: SignedSharedInvitation; after?: string }[]) => {
    if (!isOwner) return { next: [], invalid: [], cursors: [] };
    const next: { invitation: SignedSharedInvitation; request: SharedJoinRequest }[] = [];
    const invalid: typeof invalidRequests = []; const cursors: typeof requestCursors = [];
    for (let offset = 0; offset < sources.length; offset += 4) {
      const pages = await Promise.all(sources.slice(offset, offset + 4).map(async item => ({ invitation: item.invitation,
        result: await workspace.cloud.listJoinRequests(item.invitation, item.after) })));
      for (const { invitation, result } of pages) {
        next.push(...result.requests.map(request => ({ invitation, request })));
        invalid.push(...result.invalidUserIds.map(userId => ({ invitation, userId })));
        if (result.nextCursor) cursors.push({ invitation, after: result.nextCursor });
      }
    }
    return { next, invalid, cursors };
  }, [isOwner, workspace]);
  useEffect(() => {
    if (!membersOpen || !isOwner || detail?.record.status !== 'active') return;
    return readWithDisplayRetry(async isCurrent => {
      const entries = await workspace.cloud.listInvitations(workspace.groupId, { activeAtMs: Date.now() });
      if (!isCurrent()) return null;
      const now = Date.now();
      const active = entries.filter(entry => entry.status === 'open' && entry.invitation.body.expiresAt > now);
      return { now, active, ...await readRequests(active) };
    }, result => {
      if (!result) return;
      const { now, active, next, invalid, cursors } = result;
      setOpenInvitations(active);
      setClock(now);
      setRequests(next);
      setInvalidRequests(invalid);
      setRequestCursors(cursors);
      setRequestError(null);
      setRequestRead('loaded');
    }, () => { setRequestError('参加申請を読み込めませんでした。'); setRequestRead('error'); });
  }, [membersOpen, isOwner, detail?.record.status, readRequests, requestAttempt, workspace]);
  const reloadRequests = () => {
    setRequestRead('loading');
    setRequestError(null);
    setRequestAttempt(value => value + 1);
  };
  if (workspace.protocol === 'migration') return <LegacyMigrationPanel workspace={workspace} run={run} busy={busy} />;
  if (!detail) return loadError ? <Card><Text accessibilityRole="alert" style={styles.error}>{loadError}</Text>
    <SettingsAction title="もう一度読み込む" placement="page" onPress={() => {
      setLoadError(null);
      void refresh().catch(() => { if (currentWorkspace.current === workspace) setLoadError('グループ設定を読み込めませんでした。'); });
    }} />
  </Card> : <Card><ActivityIndicator color={palette.accentControl} /></Card>;
  const { record, snapshot } = detail;
  const choreSettingsAvailable = workspace.protocol === 2 && (record.status === 'active' || record.status === 'creating');
  const mayShowSyncError = section === 'sync' || !snapshot && !section;
  const syncError = mayShowSyncError && record.lastErrorCode
    ? record.lastErrorCode === 'sharing/key-version-changed'
      ? isOwner ? '共有の更新には管理者端末の同期が必要です。' : '管理者に更新を依頼してください。'
      : sharingFailureMessage({ code: record.lastErrorCode }) : null;
  const displayErrors = new Set([loadError, detail.openError, syncError].filter((value): value is string => Boolean(value)));
  const joinEnded = record.status === 'joining' && (record.lastErrorCode === 'sharing/invitation-rejected' || record.lastErrorCode === 'sharing/invitation-ended');
  const memberName = v2MemberLabels(snapshot?.members.map(member => ({ userId: member.id, displayName: member.displayName })) ?? []);
  const deviceName = (id: string) => `端末 ${id.slice(-8)}`;
  const open = (target: Parameters<typeof router.push>[0]) => {
    visit.current++;
    router.push(target);
  };
  return <>
    {[...displayErrors].map(message => <Text key={message} accessibilityRole="alert" style={styles.error}>{message}</Text>)}
    {loadError ? <SettingsAction title="もう一度読み込む" placement="page" onPress={() => {
      void refresh().catch(() => { if (currentWorkspace.current === workspace) setLoadError('グループ設定を読み込めませんでした。'); });
    }} /> : null}
    {record.status === 'joining' && record.join && !joinEnded ? <GroupJoinWaiting code={sharedJoinVerificationCode(record.join.request)} /> : null}
    {!section ? <SettingsList>
      {choreSettingsAvailable ? <SettingsRow title={groupSettingsTitles.chores} onPress={() => open(groupSettingsDestination(workspace.groupId, 'chores'))} /> : null}
      {snapshot || manager && record.status === 'active' ? <SettingsRow title={groupSettingsTitles.members} summary={roster ? `${roster.body.members.length}人` : undefined} onPress={() => open(groupSettingsDestination(workspace.groupId, 'members'))} /> : null}
      {workspace.protocol === 2 && ['active', 'creating'].includes(record.status) ? <GroupManagementLinks section="common" onSelect={open} /> : null}
      <GroupSettingsStatusRows active={workspace.protocol === 2 && record.status === 'active'} admin={isAdmin}
        pending={detail.pending ?? undefined} held={snapshot?.recoverySummary?.heldChanges} syncFailed={Boolean(snapshot && record.lastErrorCode)} reviewSummary={reviewSummary}
        onOpen={target => open(groupSettingsDestination(workspace.groupId, target))} />
      {workspace.protocol === 2 && record.status === 'active' && !record.copyOrigin && !record.v2Migration
        ? <SettingsRow title="新しいグループへ引き継ぐ" disabled={busy} onPress={() => {
          const name = `${record.displayName.slice(0, 96)}（新）`;
          Alert.alert('新しいグループへ引き継ぐ', '家事・予定・設定・実施履歴をコピーします。元のグループは残ります。', [
            { text: 'キャンセル', style: 'cancel' },
            { text: '引き継ぐ', onPress: () => void run(async () => {
              if (currentWorkspace.current !== workspace) return;
              const origin = visit.current;
              const copied = await copyV2SharingWorkspace(workspace, name);
              if (visit.current === origin && currentWorkspace.current === workspace) router.replace({ pathname: '/sharing/group/[groupId]', params: { groupId: copied.groupId, section: 'members' } });
            }) },
          ]);
        }} /> : null}
    </SettingsList> : null}
    {section === 'chores' && choreSettingsAvailable ? <>
      <ChoreSettingsSources first="group" group={workspace} />
    </> : null}
    {section === 'requests' && workspace.protocol === 2 && record.status === 'active' ? <GroupRequestSections workspace={workspace} busy={busy} run={run} /> : null}
    {section === 'review' && workspace.protocol === 2 && record.status === 'active' ? isAdmin
      ? <GroupRequestSections workspace={workspace} busy={busy} run={run} reviewOnly />
      : <Text style={styles.body}>この設定は管理者が開けます。</Text> : null}
    {membersOpen && snapshot ? <>
      <SettingsGroup title="メンバー">
      {roster?.body.members.map((member) => <View key={member.userId} style={[styles.member, { borderBottomColor: colors.border }]}>
        <View style={styles.memberHeader}>
          <Text style={styles.memberName}>{memberLabelWithSelf(memberName(member.userId), member.userId === workspace.userId)}</Text>
          {member.userId === roster.body.ownerUserId ? <Text style={styles.caption}>管理者</Text> : null}
        </View>
        {member.devices.length > 1 || member.userId === workspace.userId ? <Text style={styles.caption}>{member.devices.map(device =>
          `${deviceName(device.identity.deviceId)}${device.identity.deviceId === workspace.identity.deviceId ? '（この端末）' : ''}`).join(' · ')}</Text> : null}
        {isOwner && manager && (member.devices.some(device => device.identity.deviceId !== workspace.identity.deviceId) || member.userId !== roster.body.ownerUserId) ? <View style={styles.buttons}>
        {isOwner && manager ? member.devices.filter((device) => device.identity.deviceId !== workspace.identity.deviceId).map(device => <SettingsAction key={device.identity.deviceId}
          title={`${member.devices.length > 1 ? `${deviceName(device.identity.deviceId)}へ` : 'このメンバーへ'}管理者権限を引き継ぐ`}
          accessibilityLabel={`${memberName(member.userId)}の${deviceName(device.identity.deviceId)}に管理者権限を引き継ぐ`} compact disabled={busy}
          onPress={() => Alert.alert('管理者権限を引き継ぎますか？', `${memberName(member.userId)}の${deviceName(device.identity.deviceId)}が管理者端末になります。`, [{ text: 'キャンセル', style: 'cancel' },
            { text: '引き継ぐ', onPress: () => void run(async () => {
              await manager.transferOwnership({ userId: member.userId, deviceId: device.identity.deviceId });
              await refresh();
            }) }])} />) : null}
        {isOwner && manager && member.userId !== roster.body.ownerUserId ? <SettingsAction title="このメンバーを除名" accessibilityLabel={`${memberName(member.userId)}を除名`} compact intent="destructive" disabled={busy}
          onPress={() => Alert.alert(`${memberName(member.userId)}を除名しますか？`, '今後の共有データへアクセスできなくなります。すでに相手の端末に保存された内容は消去できません。', [{ text: 'キャンセル', style: 'cancel' },
            { text: '除名する', style: 'destructive', onPress: () => void run(async () => {
              await manager.removeMembers([member.userId]);
              await refresh();
            }) }])} /> : null}
        {isOwner && manager && member.devices.length > 1 ? member.devices.filter((device) => device.identity.deviceId !== workspace.identity.deviceId).map(device => <SettingsAction key={`remove:${device.identity.deviceId}`}
          title={`${deviceName(device.identity.deviceId)}の参加を解除`} accessibilityLabel={`${memberName(member.userId)}の${deviceName(device.identity.deviceId)}の参加を解除`} compact intent="destructive" disabled={busy}
          onPress={() => Alert.alert(`${memberName(member.userId)}の${deviceName(device.identity.deviceId)}を解除しますか？`, 'ほかの端末は引き続き使えます。解除した端末の保存済みデータは消去できません。', [{ text: 'キャンセル', style: 'cancel' },
            { text: '解除する', style: 'destructive', onPress: () => void run(async () => {
              await manager.removeDevice(device.identity.deviceId);
              await refresh();
            }) }])} />) : null}
        </View> : null}
      </View>)}
      </SettingsGroup>
    {isOwner && manager && record.status === 'active' ? <>
      <SettingsGroup title="参加申請" action={<SettingsAction title={requestError ? '再試行' : '再読込'} accessibilityLabel={requestError ? '参加申請を再試行' : '参加申請を再読込'} placement="page" disabled={busy || requestRead === 'loading'} onPress={reloadRequests} />}>
      {requestRead === 'idle' || requestRead === 'loading' ? <ActivityIndicator accessibilityLabel="参加申請を確認中" color={palette.accentControl} /> : null}
      {requestError ? <Text accessibilityRole="alert" style={styles.error}>{requestError}</Text> : null}
      {requestRead === 'loaded' && !requests.length && !invalidRequests.length && !requestCursors.length ? <Text style={styles.caption}>申請はありません。</Text> : null}
      {requestCursors.length ? <SettingsAction title="参加申請の続きを取得" compact disabled={busy || requestRead !== 'loaded'} onPress={() => void run(async () => {
        const page = await readRequests(requestCursors);
        if (currentWorkspace.current !== workspace) return;
        setRequests(previous => [...new Map([...previous, ...page.next].map(item => [`${item.invitation.body.inviteId}:${item.request.body.userId}`, item])).values()]);
        setInvalidRequests(previous => [...new Map([...previous, ...page.invalid].map(item => [`${item.invitation.body.inviteId}:${item.userId}`, item])).values()]);
        setRequestCursors(page.cursors);
      })} /> : null}
      {invalidRequests.length ? <View><Text accessibilityRole="alert" style={styles.caption}>確認できない参加申請：{invalidRequests.length}件</Text>
        <SettingsAction title="確認できない申請を削除" intent="destructive" compact disabled={busy || requestRead !== 'loaded'} onPress={() => void run(async () => {
          const batch = invalidRequests.slice(0, 100);
          for (let offset = 0; offset < batch.length; offset += 4) {
            const slice = batch.slice(offset, offset + 4);
            const results = await Promise.allSettled(slice.map(item => workspace.cloud.withdrawOrRejectJoinRequest(item.invitation.body.inviteId, item.userId)));
            if (currentWorkspace.current !== workspace) return;
            const done = new Set(slice.filter((_, index) => results[index].status === 'fulfilled'));
            setInvalidRequests(previous => previous.filter(row => !done.has(row)));
            const failure = results.find(result => result.status === 'rejected');
            if (failure?.status === 'rejected') throw failure.reason;
          }
        })} /></View> : null}
      {requests.length ? <Text style={styles.caption}>相手の端末と確認番号を照合してください。</Text> : null}
      {requests.map(({ invitation, request }) => <Card key={`${invitation.body.inviteId}:${request.body.userId}`}>
        <Text selectable style={styles.verification}>{sharedJoinVerificationCode(request)}</Text>
        <SettingsAction title="この端末の参加を承認" intent="primary" disabled={busy || requestRead !== 'loaded'} onPress={() => void run(async () => {
          await manager.approve(invitation, request);
          reloadRequests();
          await refresh();
        })} />
        <SettingsAction title="申請を拒否" intent="destructive" disabled={busy || requestRead !== 'loaded'} onPress={() => void run(async () => {
          await workspace.cloud.withdrawOrRejectJoinRequest(invitation.body.inviteId, request.body.userId);
          reloadRequests();
        })} />
      </Card>)}
      </SettingsGroup>
      <SettingsGroup title="招待コード">
      <SettingsAction title="メンバーを招待" accessibilityLabel="招待コードとQRを作る" placement="page" compact={false} disabled={busy} onPress={() => void run(async () => {
        const next = await manager.createInvitation();
        if (currentWorkspace.current !== workspace) return;
        const now = Date.now();
        setInvite(next); setClock(now); setShareError(false);
        setOpenInvitations(previous => [{ invitation: next.invitation, createdAtMs: now }, ...previous.filter(entry => entry.invitation.body.inviteId !== next.invitation.body.inviteId)]);
        reloadRequests();
      })} />
      {invite ? <>
        {activeInvite ? qr && failedQr !== qr.uri
          ? <Image source={{ uri: qr.uri }} style={styles.qr} contentFit="contain" cachePolicy="none" onError={() => setFailedQr(qr.uri)} accessibilityLabel="共有グループの招待QRコード" />
          : null
          : <Text style={styles.error}>この招待は期限が切れています。</Text>}
        {activeInvite ? <Text style={styles.caption}>信頼する相手にだけ渡してください。</Text> : null}
        {activeInvite ? <SettingsAction placement="page" title="招待コードを共有" disabled={busy} onPress={() => {
          if (Date.now() >= activeInvite.invitation.body.expiresAt) { setClock(Date.now()); return; }
          setShareError(false);
          void Share.share({ message: activeInvite.url }).catch(() => { if (currentWorkspace.current === workspace) setShareError(true); });
        }} /> : null}
        {shareError && activeInvite ? <Text accessibilityRole="alert" style={styles.error}>招待コードを共有できませんでした。</Text> : null}
      </> : null}
      {openInvitations.filter(entry => entry.invitation.body.expiresAt > clock).map(({ invitation, createdAtMs }) => {
        const { inviteId, expiresAt } = invitation.body;
        const label = `招待 ${inviteId.slice(-6)}`;
        const dateLabel = (value: number) => new Date(value).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        return <View key={inviteId} style={styles.invitationRow}>
          <View style={styles.invitationText}><Text style={styles.label}>{label}</Text>
            <Text style={styles.caption}>{createdAtMs != null ? `${dateLabel(createdAtMs)}に発行 · ` : ''}{dateLabel(expiresAt)}まで</Text></View>
          <SettingsAction title="取り消す" accessibilityLabel={`${label}を取り消す`} intent="destructive" disabled={busy}
            onPress={() => Alert.alert(`${label}を取り消しますか？`, 'このコードで新しい参加申請はできなくなります。', [
              { text: 'キャンセル', style: 'cancel' }, { text: '取り消す', style: 'destructive', onPress: () => void run(async () => {
                await workspace.cloud.revokeInvitation(inviteId);
                if (currentWorkspace.current !== workspace) return;
                setOpenInvitations(previous => previous.filter(entry => entry.invitation.body.inviteId !== inviteId));
                setInvite(previous => previous?.invitation.body.inviteId === inviteId ? null : previous);
                reloadRequests();
              }) },
            ])} />
        </View>;
      })}
      </SettingsGroup>
    </> : null}
    </> : null}
    {section === 'sync' ? <View style={styles.syncBody}>
      {context.anonymous && record.status === 'active' ? <AccordionSection plain title="機種変更に備える" expanded={linkRecovery} onToggle={() => setLinkRecovery(value => !value)}>
        <GroupSignInActions busy={busy} onGoogle={() => void run(async () => { await signInSharingWithGoogle(); })}
          onApple={appleRecovery ? () => void run(async () => { await signInSharingWithApple(); }) : undefined} />
      </AccordionSection> : null}
      <GroupSyncStatus pending={detail.pending ?? undefined} held={snapshot?.recoverySummary?.heldChanges} lastSyncAt={record.lastSuccessfulSyncAt}
        disabled={busy || ['left', 'removed'].includes(record.status)} onSync={() => void run(async () => {
          await workspace.sync({ force: true, budgetMs: 120_000 });
          await refresh();
        })} />
    {workspace.protocol === 2 && record.status === 'active' ? <>
    {workspace.protocol === 2 && roster && !supportsHistoryOnlyCompletions(roster.body.schedulerVersion) ? <Card>
      <Text style={styles.body}>共有機能の更新があります。家事・設定・履歴を保持して、管理者が更新できます。全メンバーのアプリを先に更新してください。</Text>
      {isOwner && manager ? <SettingsAction title="共有グループを互換更新" intent="primary" disabled={busy} onPress={() => Alert.alert('共有グループを更新しますか？',
        '全メンバーのアプリ更新後に進めてください。旧版のアプリは更新後のグループを同期できません。保存済みデータは保持します。',
        [{ text: 'キャンセル', style: 'cancel' }, { text: '更新する', onPress: () => void run(async () => {
          await manager.upgradeScheduler();
          await refresh();
        }) }])} /> : null}
    </Card> : null}
    {isOwner && workspace.session.recovery.enabled ? <View style={{ gap: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingTop: 14 }}><V2RecoveryPanel embedded groupId={workspace.groupId} recovery={workspace.session.recovery}
      isOwner={isOwner} busy={busy} run={run} devices={roster?.body.members.flatMap(member => member.devices.map(device => ({ deviceId: device.identity.deviceId,
        displayName: snapshot?.members.find(item => item.id === member.userId)?.displayName ?? 'メンバー' }))) ?? []} /></View> : null}
    </> : null}
    </View> : null}
    {(!section && record.status === 'joining' && record.join) || membersOpen && manager ? <View style={styles.exit}>
      {record.status === 'joining' && record.join ? <SettingsAction title={joinEnded ? '別の招待で参加' : '参加申請を取り消す'} intent={joinEnded ? 'primary' : 'destructive'} disabled={busy} onPress={() => void run(async () => {
        const origin = visit.current;
        await workspace.cancelJoinRequest();
        await context.refreshSharing();
        if (visit.current === origin) router.replace('/sharing');
      })} /> : manager ? <SettingsAction title="グループから退出" compact intent="destructive" disabled={busy || detail.pending === null || ['left', 'removed'].includes(record.status)}
        onPress={() => Alert.alert('グループから退出しますか？', detail.pending ? `未送信の変更が${detail.pending}件あります。退出後は送信できません。端末内の記録は保持します。` : '共有データの取得と送信を終了します。',
          [{ text: 'キャンセル', style: 'cancel' }, { text: '退出する', style: 'destructive', onPress: () => void run(async () => {
            const origin = visit.current;
            await manager.leave();
            await context.refreshSharing();
            if (visit.current === origin) router.replace('/sharing');
          }) }])} /> : null}
    </View> : null}
  </>;
}

function userMessage(error: unknown): string {
  return error instanceof Error && /[ぁ-んァ-ヶ一-龯]/u.test(error.message) ? error.message : sharingFailureMessage(error);
}
const styles = StyleSheet.create({
  settingsPage: { paddingTop: 14 },
  syncBody: { gap: 12 },
  entryPage: { paddingTop: 16, gap: 20 }, entryIntro: { gap: 6 }, entryForm: { gap: 12 },
  invitationRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  invitationText: { flex: 1, minWidth: 0, gap: 2 },
  entryTabs: { alignItems: 'center' }, hiddenEntry: { display: 'none' },
  body: { ...typography.body, color: palette.ink }, label: { ...typography.subheading, fontWeight: '700', color: palette.ink },
  caption: { ...typography.caption, color: palette.muted }, error: { ...typography.label, color: palette.warning },
  input: { ...typography.body, minHeight: 48, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderColor: palette.border, borderRadius: 12, color: palette.ink },
  multiline: { minHeight: 90, maxHeight: 160, textAlignVertical: 'top' }, buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  exit: { marginTop: 16 },
  member: { gap: 7, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  memberHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  memberName: { ...typography.body, color: palette.ink, fontWeight: '500', flex: 1, minWidth: 0 },
  candidate: { gap: 8, padding: 12, backgroundColor: palette.accentSoft, borderRadius: 12 },
  verification: { ...typography.section, fontWeight: '700', color: palette.ink, fontVariant: ['tabular-nums'], letterSpacing: 1.5 },
  qr: { width: '100%', maxWidth: 330, aspectRatio: 1, alignSelf: 'center', backgroundColor: '#FFFFFF' },
});
