import { ActivityIndicator, Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { AppleAuthenticationButton, AppleAuthenticationButtonStyle, AppleAuthenticationButtonType } from 'expo-apple-authentication';
import { useFonts } from 'expo-font';
import { Card, palette, typography } from '../../components/planner-ui';
import { SettingsAction } from '../../components/settings-controls';
import { SettingsRow } from '../settings/settings-navigation';
import { groupSettingsTitles, type GroupSettingsSection } from './group-settings-sections';

const googleBrandFont = { LiFlowGoogleButton: require('../../../assets/branding/google-button-medium.ttf') };
const googleBrandMark = require('../../../assets/branding/google-sign-in-g.png');

export function groupSignInCancelled(cause: unknown) {
  if (!cause || typeof cause !== 'object') return false;
  return ('code' in cause && cause.code === 'ERR_REQUEST_CANCELED')
    || ('name' in cause && cause.name === 'GoogleAuthorizationCancelledError');
}

export function GroupSettingsStatusRows({ active, admin, busy, pending, held, syncFailed, reviewSummary, onOpen }: {
  active: boolean;
  admin: boolean;
  busy: boolean;
  pending: number;
  held?: number;
  syncFailed?: boolean;
  reviewSummary?: string;
  onOpen(section: GroupSettingsSection): void;
}) {
  const status = syncFailed ? '同期に失敗' : held ? `確認待ち ${held}件` : pending ? `未送信 ${pending}件` : undefined;
  return <>
    {active ? <SettingsRow title={groupSettingsTitles.requests} disabled={busy} onPress={() => onOpen('requests')} /> : null}
    {active && admin ? <SettingsRow title={groupSettingsTitles.review} summary={reviewSummary} disabled={busy} onPress={() => onOpen('review')} /> : null}
    <SettingsRow title={groupSettingsTitles.sync} summary={status} disabled={busy} onPress={() => onOpen('sync')} />
  </>;
}

export function GroupJoinWaiting({ code }: { code: string }) {
  return <Card>
    <Text style={styles.label}>参加の承認待ち</Text>
    <Text style={styles.caption}>管理者の画面と確認番号を照合してください。</Text>
    <Text selectable style={styles.verification}>{code}</Text>
  </Card>;
}

export function GroupSignInActions({ checking = false, busy, onGoogle, onApple }: {
  checking?: boolean; busy: boolean; onGoogle(): void; onApple?(): void;
}) {
  const [brandFontLoaded] = useFonts(googleBrandFont);
  if (checking) return <ActivityIndicator accessibilityLabel="アカウントを確認中" color={palette.accent} />;
  return <View style={styles.signIn}>
    <Pressable accessibilityRole="button" accessibilityLabel="Googleで続ける" accessibilityState={{ disabled: busy }}
      disabled={busy} onPress={onGoogle} style={({ pressed }) => [styles.providerButton, styles.googleButton,
        pressed && styles.googlePressed, busy && styles.providerDisabled]}>
      <Image source={googleBrandMark} resizeMode="contain" style={styles.googleMark} aria-hidden />
      <Text style={[styles.googleLabel, brandFontLoaded && { fontFamily: 'LiFlowGoogleButton', fontWeight: 'normal' }]}>Googleで続ける</Text>
    </Pressable>
    {onApple && Platform.OS === 'ios' ? <AppleAuthenticationButton buttonType={AppleAuthenticationButtonType.CONTINUE}
      buttonStyle={AppleAuthenticationButtonStyle.WHITE_OUTLINE}
      accessibilityRole="button" accessibilityLabel="Appleで続ける" accessibilityState={{ disabled: busy }}
      pointerEvents={busy ? 'none' : 'auto'} onPress={() => { if (!busy) onApple(); }} cornerRadius={8}
      style={[styles.providerButton, busy && styles.providerDisabled]} /> : null}
  </View>;
}

export function GroupSyncStatus({ pending, held, lastSyncAt, disabled, onSync }: {
  pending: number; held?: number; lastSyncAt?: number | null; disabled: boolean; onSync(): void;
}) {
  return <View style={styles.syncBody}>
    {pending ? <Text style={styles.body}>未送信：{pending}件</Text> : null}
    {held ? <Text accessibilityRole="alert" style={styles.error}>確認待ちの変更が{held}件あります。</Text> : null}
    {lastSyncAt ? <Text style={styles.caption}>最終同期：{new Date(lastSyncAt).toLocaleString('ja-JP')}</Text> : null}
    <SettingsAction title="今すぐ同期" intent="auxiliary" compact disabled={disabled} onPress={onSync} />
  </View>;
}

const styles = StyleSheet.create({
  syncBody: { gap: 12 },
  signIn: { gap: 12, width: '100%', maxWidth: 312, alignSelf: 'center' },
  providerButton: { width: '100%', height: 48 },
  providerDisabled: { opacity: 0.55 },
  googleButton: { backgroundColor: '#FFFFFF', borderColor: '#747775', borderRadius: 8, borderWidth: 1,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, gap: 12 },
  googlePressed: { backgroundColor: '#F2F2F2' },
  googleMark: { width: 18, height: 18 },
  googleLabel: { color: '#1F1F1F', fontSize: 14, lineHeight: 20, fontWeight: '500', flexShrink: 1 },
  body: { ...typography.body, color: palette.ink },
  label: { ...typography.subheading, fontWeight: '700', color: palette.ink },
  caption: { ...typography.caption, color: palette.muted },
  error: { ...typography.caption, color: palette.warning },
  verification: { ...typography.section, fontWeight: '700', color: palette.ink, fontVariant: ['tabular-nums'], letterSpacing: 1.5 },
});
