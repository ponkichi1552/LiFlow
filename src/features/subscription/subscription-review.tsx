import { useState } from 'react';
import { Platform } from 'react-native';
import { SubscriptionView } from './subscription-view';
import type { SubscriptionEntitlement } from './entitlement';

export const subscriptionReviewScenarios = [
  { id: 'payment-offer', label: '月額プランの購入（サンプル価格）' },
  { id: 'payment-signed-out', label: 'ログイン前の購入・復元' },
  { id: 'payment-active', label: '契約中・自動更新オン' },
  { id: 'payment-renewal-off', label: '契約中・自動更新オフ' },
  { id: 'payment-expired', label: '利用期限が過ぎた契約' },
  { id: 'payment-pending', label: '購入結果の確認待ち' },
  { id: 'payment-hold', label: '支払い方法のエラー' },
  { id: 'payment-grace', label: '支払いの猶予期間' },
  { id: 'payment-recheck', label: '通信して契約を再確認' },
  { id: 'payment-unavailable', label: 'ストア価格を取得できない' },
  { id: 'payment-loading', label: '料金の確認中' },
] as const;

type Scenario = typeof subscriptionReviewScenarios[number]['id'];
type ReviewEntitlement = Pick<SubscriptionEntitlement, 'status' | 'expiresAt' | 'autoRenew' | 'store'>;
const reviewTime = new Date(2026, 11, 2, 12).getTime();
const renewalDate = new Date(2027, 0, 2, 12).getTime();
const expiredDate = new Date(2026, 11, 1, 12).getTime();
const reviewPrice = '¥90';

function entitlementFor(scenario: Scenario): ReviewEntitlement | undefined {
  const status = {
    'payment-offer': null, 'payment-signed-out': null, 'payment-unavailable': null, 'payment-loading': null, 'payment-active': 'active',
    'payment-renewal-off': 'active', 'payment-expired': 'expired', 'payment-pending': 'pending',
    'payment-hold': 'onHold', 'payment-grace': 'grace', 'payment-recheck': 'active',
  }[scenario] as ReviewEntitlement['status'] | null;
  if (!status) return;
  return { status, autoRenew: scenario !== 'payment-renewal-off', expiresAt: status === 'expired' ? expiredDate : renewalDate,
    store: Platform.OS === 'ios' ? 'apple' : 'google' };
}

export function SubscriptionReviewScreen({ scenario, onExit }: { scenario: string; onExit?(): void }) {
  const [current, setCurrent] = useState<Scenario>(() => subscriptionReviewScenarios.find(item => item.id === scenario)?.id ?? 'payment-offer');
  const [message, setMessage] = useState<string | null>(null);
  const signedIn = current !== 'payment-signed-out';
  const active = current === 'payment-active' || current === 'payment-renewal-off' || current === 'payment-grace';
  const loading = current === 'payment-loading';
  const available = current !== 'payment-unavailable' && !loading;
  const show = (next: Scenario, feedback: string | null = null) => { setCurrent(next); setMessage(feedback); };
  return <SubscriptionView signedIn={signedIn} accountLabel={signedIn ? 's•••e@example.com' : undefined}
    phase={signedIn ? active ? 'active' : 'locked' : 'signedOut'}
    entitlement={entitlementFor(current)} now={reviewTime} pending={current === 'payment-pending'}
    price={available && signedIn ? reviewPrice : undefined} priceStatus={loading ? 'loading' : available ? 'ready' : 'failed'} storeBusy={false} accountBusy={false} checking={false}
    message={message ?? (current === 'payment-unavailable' ? '新しい購入の価格を確認できません。購入済みの場合は復元できます。' : null)}
    onBack={onExit} onRefresh={() => {
      if (current === 'payment-pending' || current === 'payment-recheck') show('payment-active');
      else if (!available) show('payment-offer'); else setMessage('確認用の契約状態を更新しました。');
    }}
    onGoogle={() => show('payment-offer')} onApple={Platform.OS === 'ios' ? () => show('payment-offer') : undefined}
    onRetryPrice={() => show('payment-offer')}
    onPurchase={available ? () => show('payment-pending', '確認用の購入です。実際の請求はありません。') : undefined}
    onRestore={() => show('payment-active', '確認用の購入を復元しました。')}
    onManage={() => setMessage('確認用の画面です。実際の契約管理は購入元のストアで行います。')}
    onTerms={() => setMessage('確認用の画面です。公開版では利用規約を開きます。')}
    onPrivacy={() => setMessage('確認用の画面です。公開版ではプライバシーポリシーを開きます。')}
    onSignOut={signedIn ? () => show('payment-signed-out') : undefined} />;
}
