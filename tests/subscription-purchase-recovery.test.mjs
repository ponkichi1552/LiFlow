import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as purchaseFlow from '../src/features/subscription/purchase-flow.ts';
import { loadNativeModule } from './helpers/native-module.mjs';
import { screenHarness } from './helpers/screen-harness.mjs';

async function fixture(platform, run, applicationId = 'app.current.build') {
  const fields = ['EXPO_PUBLIC_APPLE_SUBSCRIPTION_PRODUCT_ID', 'EXPO_PUBLIC_GOOGLE_SUBSCRIPTION_PRODUCT_ID', 'EXPO_PUBLIC_GOOGLE_SUBSCRIPTION_BASE_PLAN_ID'];
  const old = fields.map(key => process.env[key]); fields.forEach(key => { process.env[key] = 'monthly'; });
  const state = { userId: 'person-a', phase: 'locked', purchaseStores: { apple: true, google: true },
    account: { appAccountToken: '12345678-1234-1234-1234-123456789012', obfuscatedAccountId: 'a'.repeat(64) } };
  let catalogueWait;
  let restores = 0;
  let applyCertificate = () => {};
  let catalogueFailures = 0; let queries = 0; let available = []; let request = async () => {}; let verify = async () => ({ body: {
    userId: 'person-a', status: 'active', checkedAt: Date.now(), expiresAt: Date.now() + 60_000, validUntil: Date.now() + 60_000 } });
  const updated = []; const removed = []; const finished = []; let accepted = 0; const requests = []; const opened = [];
  const product = platform === 'ios' ? { id: 'monthly', type: 'subs', platform, displayPrice: '¥90', subscriptionPeriodUnitIOS: 'month', subscriptionPeriodNumberIOS: '1', typeIOS: 'auto-renewable-subscription' }
    : { id: 'monthly', type: 'subs', platform, subscriptionOffers: [{ basePlanIdAndroid: 'monthly', offerTokenAndroid: 'offer', pricingPhasesAndroid: { pricingPhaseList: [{ billingPeriod: 'P1M', recurrenceMode: 1, formattedPrice: '¥90' }] } }] };
  try {
    const api = loadNativeModule('src/platform/subscription/purchases.ts', {
      'expo-application': { applicationId },
      'react-native': { Platform: { OS: platform }, Linking: { openURL: async url => { opened.push(url); } } }, '../../features/subscription/purchase-flow': purchaseFlow,
      './runtime': { subscriptionSnapshot: () => state, subscriptionCurrentTime: () => state.clock ?? Date.now(), acceptSubscription: async certificate => { accepted++; applyCertificate(certificate); },
        subscriptionRequest: async (path, evidence) => path === 'status' ? {} : verify(evidence) },
      'expo-iap': { initConnection: async () => true, purchaseUpdatedListener: fn => { updated.push(fn); return { remove() { removed.push(fn); } }; },
        purchaseErrorListener: () => ({ remove() {} }), ErrorCode: {},
        fetchProducts: async () => { queries++; await catalogueWait; if (catalogueFailures-- > 0) throw new Error('catalogue offline'); return [product]; },
        getAvailablePurchases: async () => available, requestPurchase: async value => { requests.push(value); await request(value); },
        restorePurchases: async () => { restores++; }, finishTransaction: async value => { finished.push(value.purchase.id); } },
    });
    const receipt = { id: 'receipt-a', productId: 'monthly', store: platform === 'ios' ? 'apple' : 'google', storeId: platform === 'ios' ? 'apple' : 'play', purchaseState: 'purchased', purchaseToken: 'synthetic-paid-proof' };
    await run({ api, state, updated, removed, receipt, requests, finished, opened, accepted: () => accepted, queries: () => queries, restores: () => restores,
      waitForCatalogue: promise => { catalogueWait = promise; },
      onAccept: apply => { applyCertificate = apply; },
      failCatalogue: count => { catalogueFailures = count; }, setAvailable: value => { available = value; }, setRequest: fn => { request = fn; }, setVerify: fn => { verify = fn; } });
  } finally { fields.forEach((key, i) => { if (old[i] === undefined) delete process.env[key]; else process.env[key] = old[i]; }); }
}

test('audit100 restoring the paid SKU is not blocked by thirty two unrelated store purchases', () => fixture('android', async h => {
  h.setAvailable([...Array.from({ length: 32 }, (_, i) => ({ ...h.receipt, id: `other-${i}`, productId: 'unrelated' })), h.receipt]);
  await h.api.startSubscriptionPurchases('person-a');
  assert.equal(h.accepted(), 1); assert.deepEqual(h.finished, [h.receipt.id]);
}));

test('audit100 store verification uses the authenticated subscription clock after a wall clock correction', () => fixture('ios', async h => {
  const at = Date.now(); const originalNow = Date.now;
  h.state.clock = at;
  h.setVerify(async () => ({ body: { userId: 'person-a', status: 'active', checkedAt: at, expiresAt: at + 60_000, validUntil: at + 60_000 } }));
  try {
    await h.api.startSubscriptionPurchases('person-a');
    Date.now = () => at + 365 * 86400_000;
    h.updated[0](h.receipt); await new Promise(setImmediate); await new Promise(setImmediate);
    assert.equal(h.accepted(), 1); assert.deepEqual(h.finished, [h.receipt.id]);
  } finally { Date.now = originalNow; }
}));

test('audit100 an expired finished purchase is verified again before reporting a restored grant', async () => {
  let at = 1000; let checks = 0; let accepts = 0;
  const flow = purchaseFlow.createSubscriptionPurchaseFlow({ userId: 'person-a', productId: 'monthly', currentUserId: () => 'person-a', now: () => at,
    verify: async () => {
      checks++;
      return { body: { userId: 'person-a', status: 'active', checkedAt: at, expiresAt: at + 1000, validUntil: at + 1000 } };
    },
    accept: async () => { accepts++; }, finish: async () => {} });
  const receipt = { id: 'same-token', productId: 'monthly', store: 'google', proof: 'synthetic-proof', state: 'purchased' };
  assert.equal(await flow.process(receipt), 'granted'); at = 2001;
  assert.equal(await flow.process(receipt), 'granted');
  assert.equal(checks, 2); assert.equal(accepts, 2);
});

for (const platform of ['ios', 'android']) {
  test(`${platform} restore reports an unavailable product configuration without leaving the store busy`, () => fixture(platform, async h => {
    delete process.env[platform === 'ios' ? 'EXPO_PUBLIC_APPLE_SUBSCRIPTION_PRODUCT_ID' : 'EXPO_PUBLIC_GOOGLE_SUBSCRIPTION_PRODUCT_ID'];
    await h.api.restoreSubscription();
    assert.equal(h.api.subscriptionPurchaseSnapshot().busy, false);
    assert.match(h.api.subscriptionPurchaseSnapshot().message, /復元/);
    assert.equal(h.restores(), 0);
    assert.equal(h.requests.length, 0);
  }));
  test(`${platform} the subscription route restores a paid purchase while the price is still loading`, () => fixture(platform, async h => {
    let releaseCatalogue;
    let accountChecks = 0;
    h.onAccept(certificate => { h.state.entitlement = certificate; h.state.phase = 'active'; });
    h.waitForCatalogue(new Promise(resolve => { releaseCatalogue = resolve; }));
    const runtime = {
      subscribeSubscription: () => () => {}, subscriptionSnapshot: () => h.state,
      startSubscriptions: async () => {}, refreshSubscription: async () => { accountChecks++; }, subscriptionCurrentTime: Date.now,
    };
    const screen = screenHarness('src/app/subscription.tsx', {
      platform, effectDependencies: true, effect: callback => callback(),
      mocks: { '@/platform/subscription/runtime': runtime, '@/platform/subscription/purchases': h.api,
        '@/platform/sharing/auth': { sharingAccountProviders: async () => [] },
        '@/platform/sharing/account-deletion-config': { accountDeletionEnabled: false },
        '@/features/settings/account-deletion-screen': { AccountDeletionScreen: () => null } },
    });
    try {
      await screen.flush();
      assert.equal(h.queries(), 1);
      assert.equal(h.accepted(), 0);
      // The transaction is visible after the startup scan, when the user requests restoration.
      h.setAvailable([h.receipt]);
      await screen.press('購入を復元');
      assert.equal(h.restores(), 1, 'the price lookup must not delay native restore');
      assert.equal(h.accepted(), 1);
      assert.deepEqual(h.finished, [h.receipt.id]);
      assert.equal(h.api.subscriptionPurchaseSnapshot().product, null);
      assert.equal(h.api.subscriptionPurchaseSnapshot().busy, false);
      assert.equal(h.requests.length, 0);
      assert.match(screen.text(), /契約中|まで利用可能/);
      await screen.press('契約状態を確認');
      assert.equal(accountChecks, 1);
      assert.equal(screen.button('契約状態を確認').props.disabled, false, 'a completed account check is ready even while pricing is loading');
    } finally {
      releaseCatalogue();
      await screen.flush();
      screen.unmount();
    }
  }));
  test(`${platform} a store sheet without a result releases restore while preventing a duplicate purchase`, () => fixture(platform, async h => {
    await h.api.purchaseSubscription();
    assert.equal(h.api.subscriptionPurchaseSnapshot().busy, false);
    assert.equal(h.api.subscriptionPurchaseSnapshot().pending, true);
    await h.api.purchaseSubscription();
    assert.equal(h.requests.length, 1);
    await h.api.restoreSubscription();
    assert.equal(h.api.subscriptionPurchaseSnapshot().pending, false);
    await h.api.purchaseSubscription();
    assert.equal(h.requests.length, 2);
  }));
  test(`${platform} an unavailable verification service prevents showing the native payment sheet`, () => fixture(platform, async h => {
    h.state.purchaseStores[platform === 'ios' ? 'apple' : 'google'] = false;
    await h.api.purchaseSubscription();
    assert.equal(h.api.subscriptionPurchaseSnapshot().busy, false);
    assert.equal(h.requests.length, 0);
  }));
  test(`${platform} pending billing uses the device store until the confirmed purchase store is known`, () => fixture(platform, async h => {
    await h.api.manageSubscription();
    const appleOnDevice = platform === 'ios';
    assert.equal(new URL(h.opened[0]).hostname, appleOnDevice ? 'apps.apple.com' : 'play.google.com');
    h.state.entitlement = { body: { store: appleOnDevice ? 'google' : 'apple' } };
    await h.api.manageSubscription();
    assert.equal(new URL(h.opened[1]).hostname, appleOnDevice ? 'play.google.com' : 'apps.apple.com');
    const playLink = new URL(appleOnDevice ? h.opened[1] : h.opened[0]);
    assert.equal(playLink.searchParams.get('package'), appleOnDevice ? null : 'app.current.build');
    assert.equal(playLink.searchParams.get('sku'), appleOnDevice ? null : 'monthly');
  }));
  test(`${platform} a recovered store catalogue can be fetched again without signing out or losing the purchase observer`, () => fixture(platform, async h => {
    h.failCatalogue(1);
    const loading = h.api.startSubscriptionPurchases('person-a');
    assert.equal(h.api.subscriptionPurchaseSnapshot().priceStatus, 'loading');
    await loading;
    assert.equal(h.api.subscriptionPurchaseSnapshot().product, null);
    assert.equal(h.api.subscriptionPurchaseSnapshot().priceStatus, 'failed');
    await h.api.recoverSubscriptionPurchases('person-a');
    assert.equal(h.api.subscriptionPurchaseSnapshot().product.price, '¥90');
    assert.equal(h.api.subscriptionPurchaseSnapshot().priceStatus, 'ready');
    assert.equal(h.queries(), 2); assert.equal(h.updated.length, 1);
  }));
  test(`${platform} a failed purchase from a previous login cannot clear the current accounts in-flight action`, () => fixture(platform, async h => {
    await h.api.startSubscriptionPurchases('person-a'); let failOld;
    h.setRequest(() => new Promise((_, reject) => { failOld = reject; }));
    const oldPurchase = h.api.purchaseSubscription(); await new Promise(setImmediate);
    h.state.userId = 'person-b'; await h.api.startSubscriptionPurchases('person-b');
    let releaseNew; h.setRequest(() => new Promise(resolve => { releaseNew = resolve; }));
    const currentPurchase = h.api.purchaseSubscription(); await new Promise(setImmediate);
    assert.equal(h.api.subscriptionPurchaseSnapshot().busy, true);
    const currentState = { ...h.api.subscriptionPurchaseSnapshot() };
    failOld(new Error('late store failure')); await oldPurchase;
    assert.deepEqual(h.api.subscriptionPurchaseSnapshot(), currentState);
    releaseNew(); await currentPurchase;
  }));
  test(`${platform} a purchase callback cannot resume after signing out and back into the same account`, () => fixture(platform, async h => {
    await h.api.startSubscriptionPurchases('person-a'); let release;
    h.setVerify(() => new Promise(resolve => { release = resolve; }));
    h.updated[0](h.receipt); await new Promise(setImmediate);
    h.state.userId = 'person-b'; await h.api.startSubscriptionPurchases('person-b');
    h.state.userId = 'person-a'; await h.api.startSubscriptionPurchases('person-a');
    const replacement = { ...h.api.subscriptionPurchaseSnapshot() };
    release({ body: { userId: 'person-a', status: 'active', checkedAt: Date.now(), expiresAt: Date.now() + 60_000, validUntil: Date.now() + 60_000 } });
    await new Promise(setImmediate);
    assert.equal(h.accepted(), 0); assert.deepEqual(h.finished, []);
    assert.deepEqual(h.api.subscriptionPurchaseSnapshot(), replacement);
  }));
}

test('Google Play management uses the verified purchase SKU and falls back to subscriptions when metadata is missing', async () => {
  await fixture('android', async h => {
    h.state.entitlement = { body: { store: 'google', productId: 'verified-monthly' } };
    await h.api.manageSubscription();
    assert.equal(new URL(h.opened[0]).searchParams.get('sku'), 'verified-monthly');
  });
  await fixture('android', async h => {
    await h.api.manageSubscription();
    assert.equal(h.opened[0], 'https://play.google.com/store/account/subscriptions');
  }, null);
});
