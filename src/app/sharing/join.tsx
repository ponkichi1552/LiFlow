import { router } from 'expo-router';
import { useLinkingURL } from 'expo-linking';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { AppButton, Page, palette, typography } from '@/components/planner-ui';
import { parseSharedInvitation } from '@/features/sharing/invitations';
import { requestSharingWorkspace, enableSharingSession, isWorkspaceCopyInvitation, sharingFailureMessage, sharingSessionUser } from '@/platform/sharing/workspaces';
import { isSharingAppleSignInAvailable, signInSharingWithApple, signInSharingWithGoogle } from '@/platform/sharing/auth';
import { useWorkspace } from '@/hooks/use-workspace';
import { SettingsHeader } from '@/features/settings/settings-navigation';

const isInvitationURL = (value: string | null): value is string => Boolean(value?.startsWith('houseworkplanner://sharing/join'));
type SignInMethod = 'google' | 'apple';
function validInvitation(link: string) {
  try { parseSharedInvitation(link, Date.now()); return true; } catch { return false; }
}

/** Fragment secrets are consumed locally and never copied into Router query parameters. */
export default function SharingJoinScreen() {
  const url = useLinkingURL(); const workspace = useWorkspace();
  // An authentication callback can replace Linking's latest URL. Keep the invitation locally.
  const [invitationURL, setInvitationURL] = useState(() => isInvitationURL(url) ? url : null);
  const [openedAt] = useState(() => Date.now());
  if (isInvitationURL(url) && url !== invitationURL) setInvitationURL(url);
  const [failure, setFailure] = useState<{ url: string; message: string; retry: boolean } | null>(null);
  const [appleAvailable, setAppleAvailable] = useState(false);
  const [busy, setBusy] = useState(false); const inFlight = useRef<{ url: string } | null>(null);
  const attempted = useRef<string | null>(null); const context = useRef(workspace); const target = useRef(invitationURL);
  const alive = useRef(true);
  useLayoutEffect(() => { context.current = workspace; target.current = invitationURL; }, [workspace, invitationURL]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // Display validation is stable; the async operation checks the actual clock before login and submission.
  const groupId = useMemo(() => { try { return invitationURL ? parseSharedInvitation(invitationURL, openedAt).invitation.body.groupId : null; } catch { return null; } }, [invitationURL, openedAt]);
  const group = workspace.group;
  const blockingGroup = workspace.ready && workspace.userId && group?.userId === workspace.userId
    && groupId && group.groupId !== groupId && ['active', 'creating', 'joining'].includes(group.status) ? group : null;
  const blocked = Boolean(blockingGroup);
  const sourceId = blockingGroup?.status === 'active' ? blockingGroup.groupId : null;
  const lookup = sourceId && groupId && workspace.userId ? JSON.stringify([workspace.userId, sourceId, groupId]) : null;
  const [copy, setCopy] = useState<{ lookup: string; eligible: boolean } | null>(null);
  const copyEligible = Boolean(lookup && copy?.lookup === lookup && copy.eligible);
  useEffect(() => {
    const owner = workspace.userId;
    if (!lookup || !owner || !sourceId || !groupId) return;
    let current = true;
    void isWorkspaceCopyInvitation(owner, sourceId, groupId).then(eligible => { if (current) setCopy({ lookup, eligible }); },
      () => { if (current) setCopy({ lookup, eligible: false }); });
    return () => { current = false; };
  }, [lookup, workspace.userId, sourceId, groupId]);
  const needsSignIn = Boolean(workspace.ready && !workspace.userId && groupId && !blocked);
  useEffect(() => {
    if (!needsSignIn) return;
    let visible = true;
    void isSharingAppleSignInAvailable().then(available => { if (visible) setAppleAvailable(available); }).catch(() => {});
    return () => { visible = false; };
  }, [needsSignIn]);
  const join = useCallback(async (link: string, method?: SignInMethod, confirmCopy = false) => {
    if (!alive.current || inFlight.current || !context.current.ready) return;
    const initialOwner = context.current.userId;
    if (!initialOwner && !method) return;
    const operation = { url: link }; inFlight.current = operation; setBusy(true); setFailure(null);
    attempted.current = link;
    const ownsScreen = () => alive.current && inFlight.current === operation && target.current === link;
    const current = async (owner: string) => {
      if (!ownsScreen()) return false;
      const user = await sharingSessionUser();
      if (!ownsScreen()) return false;
      if (user?.uid !== owner) throw new Error('ログイン中のアカウントが変わりました。もう一度お試しください。');
      return true;
    };
    try {
      const destination = parseSharedInvitation(link, Date.now()).invitation.body.groupId;
      const user = await sharingSessionUser();
      if (!ownsScreen()) return;
      if (initialOwner ? user?.uid !== initialOwner : Boolean(user)) throw new Error('ログイン中のアカウントが変わりました。もう一度お試しください。');
      const owner = user?.uid ?? (await (method === 'apple' ? signInSharingWithApple() : signInSharingWithGoogle())).uid;
      if (!await current(owner)) return;
      // Consent can outlive the invitation. Never submit a link that expired during login.
      parseSharedInvitation(link, Date.now());
      await enableSharingSession();
      if (!await current(owner)) return;
      const existing = context.current.group;
      if (existing && existing.userId === owner && ['active', 'creating', 'joining'].includes(existing.status)) {
        if (existing.groupId === destination) { router.replace({ pathname: '/sharing/group/[groupId]', params: { groupId: existing.groupId } }); return; }
        if (!confirmCopy || existing.status !== 'active') throw new Error('現在のグループから退出するか、参加申請を取り消してから参加してください。');
      }
      const group = await requestSharingWorkspace(link, owner);
      if (!await current(owner)) return;
      await context.current.refreshSharing();
      if (!await current(owner)) return;
      router.replace({ pathname: '/sharing/group/[groupId]', params: { groupId: group.groupId } });
    } catch (cause) {
      if (!ownsScreen()) return;
      const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
      if (code === 'ERR_REQUEST_CANCELED' || cause instanceof Error && cause.name === 'GoogleAuthorizationCancelledError') return;
      const invalid = !validInvitation(link) || ['sharing/invitation-rejected', 'sharing/invitation-ended'].includes(code);
      setFailure({ url: link, message: invalid ? '新しい招待リンクが必要です。'
        : code ? sharingFailureMessage(cause) : '参加を申請できませんでした。', retry: !invalid });
    }
    finally { if (inFlight.current === operation) inFlight.current = null; if (alive.current) setBusy(false); }
  }, []);
  useEffect(() => {
    if (!workspace.ready || !workspace.userId || !invitationURL || !groupId || blocked || busy || attempted.current === invitationURL) return;
    void join(invitationURL);
  }, [workspace.ready, workspace.userId, invitationURL, groupId, blocked, busy, join]);
  const currentFailure = failure?.url === invitationURL ? failure : null;
  const message = currentFailure?.message;
  return <Page header={<SettingsHeader title="グループに参加" onBack={() => router.canGoBack() ? router.back() : router.replace('/')} />}>
    {blocked ? copyEligible && invitationURL ? <>
      {message ? <Text accessibilityRole="alert" style={[typography.body, { color: palette.warning }]}>{message}</Text> : null}
      <Text style={typography.body}>元のグループを残して、新しいグループへ参加します。</Text>
      {currentFailure?.retry !== false ? <AppButton title="引き継ぎ先に参加" disabled={busy} onPress={() => void join(invitationURL, undefined, true)} /> : null}
    </> : lookup && copy?.lookup !== lookup ? <ActivityIndicator accessibilityLabel="招待を確認中" color={palette.accent} />
      : <Text style={typography.body}>参加できるグループは一つです。現在のグループから退出するか、申請を取り消してから参加してください。</Text>
      : !groupId ? <Text accessibilityRole="alert" style={typography.body}>管理者から新しい招待リンクを受け取ってください。</Text>
      : !workspace.ready || busy ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}><ActivityIndicator color={palette.accent} />
        <Text style={typography.body}>{!workspace.ready ? 'ログイン状態を確認しています…' : '参加を申請しています…'}</Text></View>
      : <>
        {message ? <Text accessibilityRole="alert" style={[typography.body, { color: palette.warning }]}>{message}</Text> : null}
        {needsSignIn && invitationURL && currentFailure?.retry !== false ? <>
          <Text style={typography.body}>参加に使うアカウントでログインしてください。</Text>
          <AppButton title="Googleで続ける" onPress={() => void join(invitationURL, 'google')} />
          {appleAvailable ? <AppButton title="Appleで続ける" variant="secondary" onPress={() => void join(invitationURL, 'apple')} /> : null}
        </> : currentFailure?.retry ? <AppButton title="再試行" onPress={() => { if (invitationURL) void join(invitationURL); }} /> : null}
      </>}
    {!busy ? <AppButton title={blockingGroup ? '現在のグループを開く' : 'グループ画面へ'} compact variant="quiet"
      onPress={() => router.replace(blockingGroup
        ? { pathname: '/sharing/group/[groupId]', params: { groupId: blockingGroup.groupId } } : '/sharing')} /> : null}
  </Page>;
}
