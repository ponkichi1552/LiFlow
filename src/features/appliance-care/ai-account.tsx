import { bindApplianceAccount } from '../../platform/appliance-care/auth';
import { useEffect, useState } from 'react';
import { AppState, Text, View } from 'react-native';
import { AppButton, palette, typography } from '../../components/planner-ui';
import { SettingsAction } from '../../components/settings-controls';
import { isSharingConfigured } from '../../platform/sharing/firebase-services';
import { isSharingAppleSignInAvailable, observeSharingUser, signInSharingWithApple, signInSharingWithGoogle } from '../../platform/sharing/auth';
import type { GoogleSyncConnection } from '../../platform/google-tasks/google-sign-in-gateway';
import type { ApplianceCareUsage } from './api-contracts';

export function applianceAnalysisConfigured() {
  return isSharingConfigured() && Boolean(process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL?.trim());
}

/** Identity only: signing in here never creates or joins a sharing workspace. */
export function ApplianceAiAccount({ disabled, visible = true, onReady, usageOverride }: {
  disabled?: boolean; visible?: boolean; onReady?: (ready: boolean) => void; usageOverride?: ApplianceCareUsage;
}) {
  const configured = applianceAnalysisConfigured();
  const [name, setName] = useState<string | null>(null); const [apple, setApple] = useState(false);
  const [google, setGoogle] = useState<GoogleSyncConnection | null>(null);
  const [usage, setUsage] = useState<ApplianceCareUsage | null>(null);
  const resetsAt = usage?.resetsAt;
  const displayedUsage = usageOverride?.resetsAt === resetsAt ? usageOverride ?? usage : usage;
  const remaining = displayedUsage?.remaining ?? null;
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0); const [checking, setChecking] = useState(false);
  useEffect(() => {
    onReady?.(false);
    if (!configured) return;
    void isSharingAppleSignInAvailable().then(setApple).catch(() => undefined);
    let generation = 0;
    const stop = observeSharingUser(user => {
      const current = ++generation;
      setUsage(null);
      setError(null);
      onReady?.(false);
      setChecking(Boolean(user && !user.isAnonymous));
      setName(user && !user.isAnonymous ? user.email ?? 'ログイン済み' : null);
      if (!user || user.isAnonymous) return;
      void bindApplianceAccount(user.uid).then(next => { if (current === generation) {
        setUsage(next);
        setError(null);
        onReady?.(true);
      } })
        .catch(error => {
          if (current === generation) setError(error instanceof Error && 'code' in error && ['REINSTALL_ACCOUNT_LOCKED', 'DEVICE_VERIFICATION_TEMPORARY', 'SUBSCRIPTION_REQUIRED'].includes(String(error.code))
            ? error.message : '解析に接続できませんでした。');
        })
        .finally(() => { if (current === generation) setChecking(false); });
    });
    return () => { generation++; stop(); };
  }, [configured, onReady, retry]);
  useEffect(() => {
    if (!configured || !visible || name) return;
    let live = true;
    void import('../../platform/google-tasks/google-sign-in-gateway').then(module => module.readGoogleSyncConnection())
      .then(connection => { if (live) setGoogle(connection); }).catch(() => undefined);
    return () => { live = false; };
  }, [configured, visible, name]);
  useEffect(() => {
    if (!resetsAt) return;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active' && Date.parse(resetsAt) <= Date.now()) {
        setUsage(null); setRetry(value => value + 1);
      }
    });
    return () => subscription.remove();
  }, [resetsAt]);
  const login = async (provider: 'google' | 'apple') => {
    if (busy || disabled) return; setBusy(true); setError(null);
    try { await (provider === 'google' ? signInSharingWithGoogle(google ? { existingSubject: google.subject } : undefined) : signInSharingWithApple()); }
    catch (cause) {
      if (cause instanceof Error && cause.name === 'GoogleAuthorizationCancelledError') return;
      if (google && cause instanceof Error && ['GoogleSignInRequiredError', 'GoogleAccountMismatchError'].includes(cause.name)) setGoogle(null);
      setError(cause instanceof Error && /別のLiFlow/u.test(cause.message) ? cause.message : 'アカウントとの接続を確認してください。');
    }
    finally { setBusy(false); }
  };
  if (!configured || !visible) return null;
  return <View style={{ gap: 8 }}>
    {checking && !error ? <Text accessibilityLiveRegion="polite" style={[typography.caption, { color: palette.muted }]}>家電AIの利用を確認中…</Text> : null}
    {remaining !== null ? <Text style={[typography.caption, { color: palette.muted }]}>今月あと{remaining}回（月5回）</Text> : null}
    {!name ? <><AppButton title={google ? '連携中のGoogleで続ける' : 'Googleでログイン'} variant="secondary"
      accessibilityLabel={google ? `連携中のGoogleで続ける、${google.label}` : undefined} disabled={disabled || busy} onPress={() => void login('google')} />
      {apple ? <AppButton title="Appleでログイン" variant="secondary" disabled={disabled || busy} onPress={() => void login('apple')} /> : null}</> : null}
    {error ? <Text accessibilityRole="alert" style={[typography.caption, { color: palette.warning }]}>{error}</Text> : null}
    {error && name ? <SettingsAction title={checking ? '接続を確認しています…' : '接続を再確認'} placement="page" disabled={disabled || busy || checking}
      onPress={() => { if (!checking && !disabled && !busy) {
        setChecking(true);
        setRetry(value => value + 1);
      } }} /> : null}
  </View>;
}
