import { Platform, StyleSheet, Text, View } from 'react-native';
import { AppButton, Page, palette, typography } from '../../components/planner-ui';
import { SettingsAction, SettingsLabel } from '../../components/settings-controls';
import { SettingsHeader } from '../../components/settings-header';
import { GroupSignInActions } from '../sharing/group-settings-status';
import type { SubscriptionEntitlement } from './entitlement';
import type { SubscriptionSnapshot } from '../../platform/subscription/runtime';
import type { PriceStatus } from '../../platform/subscription/purchases';

interface SubscriptionViewProps {
  signedIn: boolean;
  accountLabel?: string;
  phase: SubscriptionSnapshot['phase'];
  entitlement?: Pick<SubscriptionEntitlement, 'status' | 'expiresAt' | 'autoRenew' | 'store'>;
  now: number;
  price?: string;
  priceStatus?: PriceStatus;
  pending: boolean;
  storeBusy: boolean;
  accountBusy: boolean;
  checking: boolean;
  message?: string | null;
  onBack?(): void;
  onPurchase?(): void;
  onRetryPrice?(): void;
  onRestore?(): void;
  onManage?(): void;
  onRefresh(): void;
  onGoogle(): void;
  onApple?(): void;
  onLinkGoogle?(): void;
  onSignOut?(): void;
  onDelete?(): void;
  onTerms?(): void;
  onPrivacy?(): void;
}

function billingStatus({ signedIn, phase, entitlement, pending, now }: SubscriptionViewProps) {
  if (!signedIn) return 'signedOut';
  if (phase === 'active') return entitlement?.status === 'grace' ? 'grace' : 'active';
  if (entitlement?.status === 'onHold') return 'hold';
  if (pending || entitlement?.status === 'pending') return 'pending';
  if (entitlement?.status === 'active' || entitlement?.status === 'grace') {
    return entitlement.expiresAt > now ? 'recheck' : 'expired';
  }
  if (entitlement?.status === 'revoked') return 'revoked';
  if (entitlement?.status === 'expired') return 'expired';
  if (phase === 'checking') return 'checking';
  return 'offer';
}

export function SubscriptionView(props: SubscriptionViewProps) {
  const { entitlement, signedIn, price, onBack, storeBusy, accountBusy, checking } = props;
  const status = billingStatus(props);
  const canSubscribe = status === 'offer' || status === 'expired' || status === 'revoked';
  const manage = ['active', 'grace', 'hold', 'pending'].includes(status);
  const storeName = (entitlement?.store ?? (Platform.OS === 'ios' ? 'apple' : 'google')) === 'apple' ? 'App Store' : 'Google Play';
  const date = entitlement?.expiresAt ? new Date(entitlement.expiresAt).toLocaleString('ja-JP', {
    year: 'numeric', month: 'long', day: 'numeric',
    ...(status === 'grace' ? { hour: '2-digit', minute: '2-digit', hour12: false } as const : {}),
  }) : undefined;
  const statusTitle = {
    offer: 'LiFlow 個人プラン', signedOut: 'LiFlow 個人プラン', active: '契約中', grace: date ? `${date}まで利用できます` : '支払いの猶予期間中',
    expired: '契約の期限切れ', revoked: '契約の取り消し', hold: '支払い方法の確認が必要です',
    pending: '支払いの確認待ち', recheck: '契約の再確認が必要です', checking: '契約を確認中…',
  }[status];
  const statusDetail = {
    offer: null, signedOut: null,
    active: date ? `${entitlement?.autoRenew ? '次回更新日' : '利用期限'}　${date}` : null,
    grace: date ? '支払いの猶予期間中です。' : null,
    expired: date ? `${date}に利用期間が終了しました。` : null,
    revoked: '購入元のストアで契約が取り消されました。',
    hold: `${storeName}で支払い方法を更新してください。`,
    pending: `${storeName}で購入結果を確認できます。`,
    recheck: '通信できる場所で契約状態を確認してください。',
    checking: null,
  }[status];
  const priceShown = canSubscribe && Boolean(price);
  const planNameIsTitle = status === 'offer' || status === 'signedOut';
  const canRefresh = signedIn && status !== 'checking';
  const loadingPrice = canSubscribe && !price && props.priceStatus === 'loading';
  const failedPrice = canSubscribe && !price && props.priceStatus === 'failed';
  const purchaseAction = failedPrice ? props.onRetryPrice : price ? props.onPurchase : undefined;
  const purchaseTitle = storeBusy ? '購入情報を確認中…' : loadingPrice ? '料金を確認中…'
    : purchaseAction ? failedPrice ? '料金を再取得' : '月額プランを購入' : '現在は購入できません';
  return <Page onEdgeBack={onBack} header={<SettingsHeader title="契約と支払い" hideBack={!onBack} onBack={onBack} />} contentStyle={styles.page}>
    <View style={styles.plan}>
      <View style={styles.summary}>
        {!planNameIsTitle ? <Text style={styles.planLabel}>LiFlow 個人プラン</Text> : null}
        <Text accessibilityRole="header" style={[styles.title, status === 'hold' && styles.warning]}>{statusTitle}</Text>
        {statusDetail ? <Text style={styles.detail}>{statusDetail}</Text> : null}
        {priceShown ? <Text style={styles.price}>{price}<Text style={styles.period}> / 月</Text></Text> : null}
        {canSubscribe || !signedIn ? <Text style={styles.body}>家事・予定・家電のお手入れを管理・共有</Text> : null}
      </View>
      <View style={styles.purchase}>
        {signedIn ? <Text style={styles.detail}>{props.accountLabel ? `LiFlowアカウント　${props.accountLabel}` : 'LiFlowアカウント名を確認できません。'}</Text> : null}
        {canSubscribe || !signedIn ? <Text style={styles.note}>{!signedIn
          ? '月額・1人分。ログインすると料金の確認と購入・復元ができます。'
          : '1人分。解約するまで毎月自動更新。'}</Text> : null}
        {status === 'active' ? <Text style={styles.note}>{entitlement?.autoRenew ? '1か月ごとに自動更新' : '自動更新はオフです'}</Text> : null}
        {canSubscribe ? <SettingsAction title={purchaseTitle} intent="primary"
          disabled={!purchaseAction || storeBusy} onPress={() => purchaseAction?.()} /> : null}
        {!signedIn ? <GroupSignInActions busy={accountBusy} onGoogle={props.onGoogle} onApple={props.onApple} /> : null}
        {manage ? <SettingsAction title={status === 'hold' || status === 'grace' ? `${storeName}で支払いを確認` : `${storeName}で契約を管理`} intent="primary"
          disabled={!props.onManage || storeBusy || accountBusy} onPress={() => props.onManage?.()} /> : null}
        {status === 'recheck' ? <SettingsAction title={checking ? '契約状態を確認中…' : '契約状態を確認'} intent="primary"
          disabled={storeBusy || checking} onPress={props.onRefresh} /> : null}
        {props.message ? <Text accessibilityRole="alert" style={styles.feedback}>{props.message}</Text> : null}
      </View>
    </View>
    {signedIn ? <View style={styles.row}>
      <SettingsAction title="購入を復元" intent="auxiliary" disabled={storeBusy || !props.onRestore}
        onPress={() => props.onRestore?.()} style={styles.rowButton} />
      {canRefresh && status !== 'recheck' ? <SettingsAction title={checking ? '契約状態を確認中…' : '契約状態を確認'} intent="auxiliary"
        disabled={storeBusy || checking} onPress={props.onRefresh} style={styles.rowButton} /> : null}
    </View> : null}
    <View style={styles.terms}>
      <Text style={styles.note}>解約は購入元のストアで行ってください。アプリを削除しても契約は続きます。</Text>
      {status === 'expired' || status === 'revoked' ? <Text style={styles.note}>端末内のデータやGoogleカレンダーの予定は保持されています。</Text> : null}
      {props.onTerms || props.onPrivacy ? <View style={styles.links}>
        {props.onTerms ? <AppButton title="利用規約" variant="quiet" compact onPress={props.onTerms} /> : null}
        {props.onPrivacy ? <AppButton title="プライバシーポリシー" variant="quiet" compact onPress={props.onPrivacy} /> : null}
      </View> : null}
    </View>
    {props.onLinkGoogle || props.onSignOut || props.onDelete ? <View style={styles.account}>
      <SettingsLabel>アカウント</SettingsLabel>
      {props.onLinkGoogle ? <SettingsAction title="Android用にGoogleを連携" intent="auxiliary" disabled={accountBusy || storeBusy} onPress={props.onLinkGoogle} /> : null}
      {props.onSignOut ? <SettingsAction title="ログアウト" intent="auxiliary" disabled={accountBusy || storeBusy} onPress={props.onSignOut} /> : null}
      {props.onDelete ? <SettingsAction title={signedIn ? 'アカウントを削除' : '削除の状態を確認'} intent={signedIn ? 'destructive' : 'auxiliary'} disabled={accountBusy || storeBusy} onPress={props.onDelete} /> : null}
    </View> : null}
  </Page>;
}

const styles = StyleSheet.create({
  page: { gap: 12 },
  plan: { borderRadius: 16, backgroundColor: palette.elevated, padding: 16, gap: 14 },
  summary: { gap: 6 },
  planLabel: { ...typography.caption, color: palette.muted, fontWeight: '600' },
  title: { ...typography.section, color: palette.ink, fontWeight: '700' },
  warning: { color: palette.warning },
  detail: { ...typography.body, color: palette.ink },
  price: { ...typography.title, color: palette.ink, fontWeight: '700' },
  period: { ...typography.label, color: palette.muted, fontWeight: '500' },
  body: { ...typography.label, color: palette.ink },
  purchase: { gap: 8 },
  note: { ...typography.caption, color: palette.muted },
  feedback: { ...typography.caption, color: palette.ink, fontWeight: '600' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  rowButton: { flexBasis: 134, flexGrow: 1, minWidth: 0 },
  terms: { gap: 4 },
  links: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 8 },
  account: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.border, paddingTop: 14, gap: 8 },
});
