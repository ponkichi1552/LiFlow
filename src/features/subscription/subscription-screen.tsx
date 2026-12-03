import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { AccountDeletionScreen } from '../settings/account-deletion-screen';
import { accountDeletionEnabled } from '../../platform/sharing/account-deletion-config';
import { subscriptionSnapshot, subscribeSubscription, refreshSubscription, startSubscriptions, subscriptionCurrentTime } from '../../platform/subscription/runtime';
import type { SubscriptionSnapshot } from '../../platform/subscription/runtime';
import { SubscriptionView } from './subscription-view';

type Purchases = typeof import('../../platform/subscription/purchases');
const empty = { product: null, priceStatus: 'unavailable' as const, busy: false, pending: false, message: null };
const emptySnapshot = () => empty;
const observeEmpty = () => () => undefined;

export function SubscriptionScreen({ onBack }: { onBack?: () => void }) {
  const subscription = useSyncExternalStore(subscribeSubscription, subscriptionSnapshot, subscriptionSnapshot);
  const [deletionOpen, setDeletionOpen] = useState(false);
  const [hasDeletionReceipt, setHasDeletionReceipt] = useState(false);
  useEffect(() => {
    void startSubscriptions();
    const listener = AppState.addEventListener('change', next => { if (next === 'active') void refreshSubscription(); });
    return () => listener.remove();
  }, []);
  useEffect(() => {
    if (!accountDeletionEnabled || subscription.userId || deletionOpen) return;
    let mounted = true;
    void import('../../platform/sharing/account-deletion').then(module => module.readSavedAccountDeletionReceipt())
      .then(receipt => { if (mounted) setHasDeletionReceipt(Boolean(receipt)); }).catch(() => undefined);
    return () => { mounted = false; };
  }, [deletionOpen, subscription.userId]);
  if (deletionOpen) return <AccountDeletionScreen key={subscription.userId ?? 'receipt'} userId={subscription.userId} onBack={() => setDeletionOpen(false)} />;
  return <SubscriptionAccount key={subscription.userId ?? 'signed-out'} subscription={subscription} onBack={onBack}
    onDelete={accountDeletionEnabled && (subscription.userId || hasDeletionReceipt) ? () => setDeletionOpen(true) : undefined} />;
}

function SubscriptionAccount({ subscription, onBack, onDelete }: { subscription: SubscriptionSnapshot; onBack?(): void; onDelete?(): void }) {
  const userId = subscription.userId;
  const [purchases, setPurchases] = useState<Purchases | null>();
  const [message, setMessage] = useState<string | null>(null);
  const [accountBusy, setAccountBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [canLinkGoogle, setCanLinkGoogle] = useState(false);
  const store = useSyncExternalStore(purchases?.observeSubscriptionPurchases ?? observeEmpty,
    purchases?.subscriptionPurchaseSnapshot ?? emptySnapshot, purchases?.subscriptionPurchaseSnapshot ?? emptySnapshot);
  useEffect(() => {
    if (!userId) return;
    let live = true;
    if (Platform.OS === 'ios') void import('../../platform/sharing/auth').then(async auth => {
      const providers = await auth.sharingAccountProviders(userId);
      if (live) setCanLinkGoogle(providers.includes('apple.com') && !providers.includes('google.com'));
    }).catch(() => undefined);
    void import('../../platform/subscription/purchases').then(async module => {
      if (!live) return;
      const ready = module.startSubscriptionPurchases(userId);
      setPurchases(module);
      await ready.catch(() => {
        if (live && !module.subscriptionPurchaseSnapshot().message) setMessage('ストアでの購入・復元は準備中です。');
      });
    }).catch(() => { if (live) {
      setPurchases(previous => previous ?? null);
      setMessage('ストアでの購入・復元は準備中です。');
    } });
    return () => { live = false; };
  }, [userId]);

  const login = async (apple: boolean) => {
    if (accountBusy) return;
    setAccountBusy(true); setMessage(null);
    try {
      const auth = await import('../../platform/sharing/auth');
      if (apple) await auth.signInSharingWithApple(); else await auth.signInSharingWithGoogle();
    }
    catch { setMessage('ログインを完了できませんでした。'); } finally { setAccountBusy(false); }
  };
  const linkGoogle = async () => {
    if (accountBusy) return;
    setAccountBusy(true); setMessage(null);
    try {
      await (await import('../../platform/sharing/auth')).linkSharingWithGoogle();
      setCanLinkGoogle(false);
      setMessage('Androidでも同じGoogleでログインできます。');
    }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Googleとの紐づけを完了できませんでした。'); }
    finally { setAccountBusy(false); }
  };
  const signOut = async () => {
    if (!userId || accountBusy || store.busy) return;
    setAccountBusy(true); setMessage(null);
    try { await (await import('../google-sync/account-switch')).signOutGoogleAccountFromSubscription(userId); }
    catch { setMessage('ログアウトを完了できませんでした。'); }
    finally { setAccountBusy(false); }
  };
  const refresh = async () => {
    if (checking || !userId) return;
    setChecking(true); setMessage(null);
    try {
      const work = refreshSubscription({ force: true });
      if (!store.product && purchases) void purchases.startSubscriptionPurchases(userId).catch(() => undefined);
      await work;
    } finally { setChecking(false); }
  };
  const legalLink = (url: string | undefined) => url ? () => {
    void Linking.openURL(url).catch(() => setMessage('リンクを開けませんでした。'));
  } : undefined;
  const onTerms = legalLink(process.env.EXPO_PUBLIC_LIFLOW_TERMS_URL);
  const onPrivacy = legalLink(process.env.EXPO_PUBLIC_LIFLOW_PRIVACY_URL);
  const storeEnabled = subscription.purchaseStores?.[Platform.OS === 'ios' ? 'apple' : 'google'] !== false;
  const canPurchase = storeEnabled && onTerms && onPrivacy && store.product && purchases;
  const priceStatus = storeEnabled && onTerms && onPrivacy ? purchases === undefined ? 'loading' : store.priceStatus : 'unavailable';
  return <SubscriptionView signedIn={Boolean(userId)} accountLabel={subscription.accountLabel} phase={subscription.phase} entitlement={subscription.entitlement?.body}
    now={subscriptionCurrentTime()} pending={store.pending} price={store.product?.price} priceStatus={priceStatus} storeBusy={store.busy}
    accountBusy={accountBusy} checking={checking} message={message ?? store.message ?? subscription.error}
    onBack={onBack} onRefresh={() => void refresh()} onGoogle={() => void login(false)}
    onRetryPrice={purchases && userId ? () => {
      setMessage(null);
      void purchases.startSubscriptionPurchases(userId).catch(() => setMessage('ストアに接続できませんでした。'));
    } : undefined}
    onApple={Platform.OS === 'ios' && process.env.EXPO_PUBLIC_APPLE_SHARING_ENABLED === 'true' ? () => void login(true) : undefined}
    onPurchase={canPurchase ? () => { setMessage(null); void purchases.purchaseSubscription().catch(() => setMessage('購入結果を確認できませんでした。')); } : undefined}
    onRestore={purchases ? () => { setMessage(null); void purchases.restoreSubscription().catch(() => setMessage('購入を復元できませんでした。')); } : undefined}
    onManage={purchases ? () => { setMessage(null); void purchases.manageSubscription().catch(() => setMessage('購入元のストアで契約を確認してください。')); } : undefined}
    onLinkGoogle={canLinkGoogle ? () => void linkGoogle() : undefined}
    onSignOut={userId ? () => void signOut() : undefined} onDelete={onDelete} onTerms={onTerms} onPrivacy={onPrivacy} />;
}
