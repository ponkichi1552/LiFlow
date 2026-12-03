import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';

const view = 'src/features/subscription/subscription-view.tsx';
const review = 'src/features/subscription/subscription-review.tsx';
const defaults = { signedIn: true, phase: 'locked', pending: false, storeBusy: false, accountBusy: false, checking: false,
  now: Date.UTC(2026, 10, 12), price: '€1,29', onRefresh() {}, onGoogle() {} };
const active = { status: 'active', store: 'apple', autoRenew: true, expiresAt: Date.UTC(2027, 0, 10) };
const missing = (screen, label) => assert.throws(() => screen.button(label), /missing button/u);

test('a monthly offer displays the localized store price and forwards purchase, restore, and both legal actions', async () => {
  const calls = [];
  const props = { ...defaults, onPurchase: () => calls.push('purchase'), onRestore: () => calls.push('restore'),
    onTerms: () => calls.push('terms'), onPrivacy: () => calls.push('privacy') };
  const screen = screenHarness(view, { exportName: 'SubscriptionView', props });
  assert.match(screen.text(), /€1,29/);
  assert.match(screen.text(), /毎月自動更新/);
  for (const label of ['月額プランを購入', '購入を復元', '利用規約', 'プライバシーポリシー']) await screen.press(label);
  assert.deepEqual(calls, ['purchase', 'restore', 'terms', 'privacy']);
  props.price = undefined; screen.render();
  assert.equal(screen.button('現在は購入できません').props.disabled, true);
  assert.equal(screen.button('購入を復元').props.disabled, false);
  props.storeBusy = true; screen.render();
  assert.equal(screen.button('購入情報を確認中…').props.disabled, true);
  assert.equal(screen.button('購入を復元').props.disabled, true);
});

test('billing recovery shows the verified access and routes to one appropriate action without offering duplicate purchases', async () => {
  const calls = [];
  const props = { ...defaults, onPurchase() {}, onManage: () => calls.push('manage'), onRefresh: () => calls.push('refresh') };
  const screen = screenHarness(view, { exportName: 'SubscriptionView', platform: 'ios', props });
  for (const [phase, entitlement, pending, expected, action] of [
    ['active', active, false, /次回更新日/, 'App Storeで契約を管理'],
    ['active', { ...active, store: 'google' }, false, /次回更新日/, 'Google Playで契約を管理'],
    ['active', { ...active, autoRenew: false }, false, /自動更新はオフ/, 'App Storeで契約を管理'],
    ['active', { ...active, status: 'grace' }, false, /猶予期間中/, 'App Storeで支払いを確認'],
    ['locked', { ...active, status: 'onHold' }, false, /支払い方法の確認が必要/, 'App Storeで支払いを確認'],
    ['locked', null, true, /支払いの確認待ち/, 'App Storeで契約を管理'],
    ['locked', { ...active, status: 'pending' }, false, /支払いの確認待ち/, 'App Storeで契約を管理'],
    ['locked', active, false, /再確認が必要/, '契約状態を確認'],
  ]) {
    Object.assign(props, { phase, entitlement, pending });
    screen.render();
    assert.match(screen.text(), expected);
    if (entitlement?.status === 'grace') {
      const until = new Date(entitlement.expiresAt).toLocaleString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
      const title = screen.nodes().find(node => node.props.accessibilityRole === 'header' && node.props.children === `${until}まで利用できます`);
      assert.ok(title);
      assert.ok(screen.text().indexOf(until) < screen.text().indexOf('猶予期間中'));
    }
    missing(screen, '月額プランを購入');
    await screen.press(action);
  }
  assert.deepEqual(calls, ['manage', 'manage', 'manage', 'manage', 'manage', 'manage', 'manage', 'refresh']);
  for (const status of ['expired', 'revoked', 'active']) {
    props.entitlement = { ...active, status, expiresAt: defaults.now - 1 }; screen.render();
    assert.match(screen.text(), /保持されています/);
    assert.equal(screen.button('月額プランを購入').props.disabled, false);
  }
});

test('the purchase and restore target stays visible while retrieving a price, including during recovery', async () => {
  const calls = [];
  const props = { ...defaults, accountLabel: 's•••e@example.invalid', price: undefined, priceStatus: 'loading',
    onRetryPrice: () => calls.push('price'), onRefresh: () => calls.push('contract'), onRestore: () => calls.push('restore') };
  const screen = screenHarness(view, { exportName: 'SubscriptionView', props });
  assert.match(screen.text(), /LiFlowアカウント\s+s•••e@example\.invalid/u);
  assert.equal(screen.button('料金を確認中…').props.disabled, true);
  missing(screen, '現在は購入できません');
  assert.equal(screen.button('購入を復元').props.disabled, false);
  props.priceStatus = 'failed'; screen.render();
  missing(screen, '料金を確認中…');
  await screen.press('料金を再取得'); await screen.press('購入を復元');
  assert.deepEqual(calls, ['price', 'restore']);
  props.signedIn = false; screen.render();
  assert.doesNotMatch(screen.text(), /example\.invalid/u);
  screen.unmount();
});

test('a signed-out subscriber can sign in and check an existing deletion receipt without invoking a purchase', async () => {
  const calls = [];
  const props = { ...defaults, phase: 'signedOut', signedIn: false, price: undefined, onGoogle: () => calls.push('google'),
    onApple: () => calls.push('apple'), onDelete: () => calls.push('receipt'), onPurchase: () => calls.push('purchase') };
  const screen = screenHarness(view, { exportName: 'SubscriptionView', platform: 'ios', props });
  await screen.press('Googleで続ける');
  await screen.press('Appleで続ける');
  await screen.press('削除の状態を確認');
  missing(screen, '購入を復元'); missing(screen, '月額プランを購入');
  assert.deepEqual(calls, ['google', 'apple', 'receipt']);
});

test('the subscription review exercises purchase, confirmation, logout and restoration entirely with in-memory state', async () => {
  let closed = 0;
  const screen = screenHarness(review, { exportName: 'SubscriptionReviewScreen', props: { scenario: 'payment-offer', onExit: () => closed++ } });
  await screen.press('月額プランを購入');
  assert.match(screen.text(), /支払いの確認待ち/);
  await screen.press('契約状態を確認');
  assert.match(screen.text(), /契約中/);
  await screen.press('ログアウト');
  await screen.press('Googleで続ける');
  await screen.press('購入を復元');
  assert.match(screen.text(), /確認用の購入を復元/);
  await screen.press('前の画面に戻る');
  assert.equal(closed, 1);
});

for (const platform of ['ios', 'android']) {
  test(`${platform} the subscription screen requires legal links and a store product, preserves restore and resets the previous account's purchase state`, async t => {
    const terms = 'https://example.invalid/terms', privacy = 'https://example.invalid/privacy';
    const previousTerms = process.env.EXPO_PUBLIC_LIFLOW_TERMS_URL;
    const previousPrivacy = process.env.EXPO_PUBLIC_LIFLOW_PRIVACY_URL;
    t.after(() => {
      if (previousTerms === undefined) delete process.env.EXPO_PUBLIC_LIFLOW_TERMS_URL;
      else process.env.EXPO_PUBLIC_LIFLOW_TERMS_URL = previousTerms;
      if (previousPrivacy === undefined) delete process.env.EXPO_PUBLIC_LIFLOW_PRIVACY_URL;
      else process.env.EXPO_PUBLIC_LIFLOW_PRIVACY_URL = previousPrivacy;
    });
    process.env.EXPO_PUBLIC_LIFLOW_TERMS_URL = terms;
    delete process.env.EXPO_PUBLIC_LIFLOW_PRIVACY_URL;
    const calls = [], links = [];
    const accountLabel = 'f•••t@example.invalid';
    let account = { userId: 'first', accountLabel, phase: 'locked', entitlement: null, error: null };
    const store = { product: { price: '£1.69' }, busy: false, pending: false, message: null };
    const runtime = {
      subscriptionSnapshot: () => account, subscribeSubscription: () => () => {}, startSubscriptions: async () => {},
      subscriptionCurrentTime: () => defaults.now, refreshSubscription: async options => calls.push(['check', options.force]),
    };
    const purchases = {
      observeSubscriptionPurchases: () => () => {}, subscriptionPurchaseSnapshot: () => store, startSubscriptionPurchases: async () => {},
      purchaseSubscription: async () => calls.push(['purchase', account.userId]), restoreSubscription: async () => calls.push(['restore', account.userId]),
      manageSubscription: async () => calls.push(['manage', account.userId]),
    };
    const screen = screenHarness('src/features/subscription/subscription-screen.tsx', {
      platform, exportName: 'SubscriptionScreen', effectDependencies: true, effect: callback => callback(), openURL: url => links.push(url),
      mocks: { '@/platform/subscription/runtime': runtime, '@/platform/subscription/purchases': purchases,
        '@/features/settings/account-deletion-screen': { AccountDeletionScreen: () => null },
        '@/platform/sharing/auth': { sharingAccountProviders: async () => [] },
        '@/platform/sharing/account-deletion-config': { accountDeletionEnabled: false } },
    });
    t.after(() => screen.unmount());
    await screen.flush();
    assert.ok(screen.text().includes(accountLabel));
    assert.match(screen.text(), /£1.69/);
    assert.equal(screen.button('現在は購入できません').props.disabled, true);
    await screen.press('購入を復元');
    missing(screen, 'プライバシーポリシー');
    process.env.EXPO_PUBLIC_LIFLOW_PRIVACY_URL = privacy; screen.render();
    await screen.press('月額プランを購入');
    await screen.press('利用規約'); await screen.press('プライバシーポリシー');
    assert.deepEqual(links, [terms, privacy]);
    account = { ...account, purchaseStores: { apple: false, google: false } }; screen.render();
    assert.equal(screen.button('現在は購入できません').props.disabled, true);
    assert.equal(screen.button('購入を復元').props.disabled, false);
    account = { ...account, phase: 'active', entitlement: { body: active } }; screen.render();
    await screen.press('App Storeで契約を管理'); await screen.press('契約状態を確認');
    Object.assign(store, { pending: true, message: 'first-account-pending' });
    account = { userId: null, phase: 'signedOut', entitlement: null, error: null }; screen.render();
    assert.doesNotMatch(screen.text(), /first-account-pending|£1.69/);
    assert.equal(screen.text().includes(accountLabel), false);
    missing(screen, '購入を復元'); missing(screen, 'App Storeで契約を管理');
    assert.deepEqual(calls, [['restore', 'first'], ['purchase', 'first'], ['manage', 'first'], ['check', true]]);
  });
}
