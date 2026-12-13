import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { generateKeyPairSync } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createFirestoreEntitlementReader, createFirestoreSubscriptionStore } from '../server/appliance-care-api/src/firestore-subscription-store.mjs';
import { createAppleSubscriptionProvider } from '../server/appliance-care-api/src/subscription-providers.mjs';
import { createSubscriptionService, createSubscriptionSigner, subscriptionHash } from '../server/appliance-care-api/src/subscription-service.mjs';
import { createSubscriptionHttp } from '../server/appliance-care-api/src/subscription-http.mjs';
import { publicStoreFixture } from './helpers/appliance-public-store.mjs';

const require = createRequire(new URL('../server/appliance-care-api/package.json', import.meta.url));
const { VerificationException, VerificationStatus } = require('@apple/app-store-server-library');
const bundleId = 'jp.jphacks.tkb2633';
const productId = 'liflow.monthly';
const purchaseId = '12345';
const reviewUser = 'app-review-user';
const standardUser = 'standard-user';
const policyPath = 'serviceConfiguration/billing';

function fixture({ separateAppliancePolicy = false } = {}) {
  const { records, firestore } = publicStoreFixture();
  records.set(policyPath, { enforced: true, appleSandboxUserIds: [reviewUser] });
  const store = createFirestoreSubscriptionStore({ firestore, tokenKey: Buffer.alloc(32, 7), separateAppliancePolicy });
  const { privateKey } = generateKeyPairSync('ed25519');
  const signer = createSubscriptionSigner(privateKey.export({ format: 'pem', type: 'pkcs8' }));
  const verifications = [];
  const lookups = [];
  const accountTokens = {};
  const statuses = { Production: 1, Sandbox: 1 };
  const now = Date.now();

  function provider(environment, sandboxProvider) {
    return createAppleSubscriptionProvider({ bundleId, productId, environment, sandboxProvider,
      verifier: {
        async verifyAndDecodeTransaction(proof) {
          verifications.push([environment, proof]);
          const sourceEnvironment = proof.split('-')[0];
          if (sourceEnvironment === 'Unavailable') throw new Error('Store verification unavailable');
          if (sourceEnvironment !== environment) throw new VerificationException(VerificationStatus.INVALID_ENVIRONMENT);
          return { bundleId, productId, environment, originalTransactionId: purchaseId,
            appAccountToken: accountTokens[environment], type: 'Auto-Renewable Subscription', inAppOwnershipType: 'PURCHASED',
            expiresDate: now + (environment === 'Sandbox' ? 120_000 : 60_000), signedDate: now };
        },
        async verifyAndDecodeNotification(proof) {
          if (!proof.startsWith(`${environment}-`)) throw new VerificationException(VerificationStatus.INVALID_ENVIRONMENT);
          return { notificationType: 'REFUND', data: { bundleId, environment, signedTransactionInfo: `${environment}-current` } };
        },
      },
      client: { async getAllSubscriptionStatuses(id) {
        assert.equal(id, purchaseId);
        lookups.push(environment);
        return { bundleId, environment, data: [{ lastTransactions: [{ originalTransactionId: purchaseId,
          status: statuses[environment], signedTransactionInfo: `${environment}-current` }] }] };
      } },
    });
  }

  const sandbox = provider('Sandbox');
  const providers = { apple: provider('Production', sandbox) };
  const restart = () => createSubscriptionService({ store, providers, signer, now: () => now });
  return { store, records, firestore, service: restart(), restart, verifications, lookups, accountTokens, statuses, providers, sandbox };
}

test('the independent appliance policy requires a verified receipt and preserves sharing preview', async () => {
  const h = fixture({ separateAppliancePolicy: true });
  const worker = createFirestoreEntitlementReader({ firestore: h.firestore, separateAppliancePolicy: true });
  const appliancePolicy = 'serviceConfiguration/applianceBilling';
  const sharingPreview = { enforced: false, allowPreview: true };
  h.records.set(policyPath, sharingPreview);
  await assert.rejects(h.store.ready(), /Paid Firestore access/);
  await assert.rejects(worker.ready(), /Paid Firestore access/);
  h.records.set(appliancePolicy, { enforced: true, appleSandboxUserIds: [reviewUser] });
  await h.store.ready();
  await worker.ready();
  await assert.rejects(h.service.assertActive(reviewUser), error => error.code === 'SUBSCRIPTION_REQUIRED');
  await assert.rejects(worker.assertActive(reviewUser), error => error.code === 'SUBSCRIPTION_REQUIRED');

  h.accountTokens.Sandbox = (await h.service.status(reviewUser)).account.appAccountToken;
  await h.service.verify(reviewUser, { store: 'apple', proof: 'Sandbox-client' });
  await h.service.assertActive(reviewUser);
  await worker.assertActive(reviewUser);
  assert.deepEqual(h.records.get(policyPath), sharingPreview);
  assert.equal((await h.store.account(reviewUser)).nextDormancyCheckAt, null);

  h.accountTokens.Production = (await h.service.status(standardUser)).account.appAccountToken;
  await h.service.verify(standardUser, { store: 'apple', proof: 'Production-client' });
  await worker.assertActive(standardUser);
  assert.equal((await h.store.account(standardUser)).nextDormancyCheckAt, null);
  h.records.set(appliancePolicy, { enforced: true, appleSandboxUserIds: [] });
  await assert.rejects(h.service.assertActive(reviewUser), error => error.code === 'SUBSCRIPTION_REQUIRED');
  await assert.rejects(worker.assertActive(reviewUser), error => error.code === 'SUBSCRIPTION_REQUIRED');
  await worker.assertActive(standardUser);
});

test('Apple StoreKit routes confirmed Sandbox purchases only for explicitly allowed Firebase accounts', async () => {
  const h = fixture();
  const standard = await h.service.status(standardUser);
  h.accountTokens.Sandbox = standard.account.appAccountToken;
  await assert.rejects(h.service.verify(standardUser, { store: 'apple', proof: 'Sandbox-client' }), error => error.code === 'PURCHASE_NOT_OWNED');
  assert.deepEqual(h.verifications, [['Production', 'Sandbox-client']]);
  assert.deepEqual(h.lookups, []);
  assert.deepEqual(await h.store.purchases(standardUser), []);
  await assert.rejects(h.service.verify(reviewUser, { store: 'apple', proof: 'Unavailable-client' }), /verification unavailable/);
  assert.deepEqual(h.verifications.at(-1), ['Production', 'Unavailable-client']);
  assert.equal(h.verifications.length, 2);
  await assert.rejects(h.service.verify(reviewUser, { store: 'apple', proof: 'Sandbox-client' }), error => error.code === 'PURCHASE_NOT_OWNED');
  h.accountTokens.Sandbox = (await h.service.status(reviewUser)).account.appAccountToken;
  const result = await h.service.verify(reviewUser, { store: 'apple', proof: 'Sandbox-client' });
  assert.equal(result.entitlement.body.status, 'active');
  assert.equal(Object.hasOwn(result.entitlement.body, 'appleEnvironment'), false);
  assert.equal((await h.store.entitlement(reviewUser)).appleEnvironment, 'Sandbox');

  const worker = createFirestoreEntitlementReader({ firestore: h.firestore });
  await h.service.assertActive(reviewUser);
  await worker.assertActive(reviewUser);
  const restarted = h.restart();
  await restarted.refresh(reviewUser);
  assert.deepEqual(h.lookups, ['Sandbox', 'Sandbox']);
  h.records.set(policyPath, { enforced: true, appleSandboxUserIds: [] });
  await assert.rejects(restarted.assertActive(reviewUser), error => error.code === 'SUBSCRIPTION_REQUIRED');
  await assert.rejects(worker.assertActive(reviewUser), error => error.code === 'SUBSCRIPTION_REQUIRED');
  assert.equal((await restarted.status(reviewUser)).entitlement.body.status, 'none');
  assert.deepEqual(h.lookups, ['Sandbox', 'Sandbox']);
});

async function readSubscriptionStatus(h, query = '') {
  const http = createSubscriptionHttp({ service: h.service, providers: h.providers,
    verifyIdToken: async () => ({ uid: standardUser, firebase: { sign_in_provider: 'apple.com' } }) });
  const request = { method: 'GET', headers: { authorization: 'Bearer synthetic' } };
  let body;
  await http.handle(request, { writeHead: code => assert.equal(code, 200), end: value => { body = JSON.parse(value); } },
    new URL('http://localhost/api/subscriptions/status' + query));
  return body.entitlement.body;
}

test('a refund committed between subscription status reads replaces the earlier cached grant', async () => {
  const h = fixture();
  h.accountTokens.Production = (await h.service.status(standardUser)).account.appAccountToken;
  const grant = await h.service.verify(standardUser, { store: 'apple', proof: 'Production-client' });
  const account = h.store.account;
  h.store.account = async userId => {
    h.statuses.Production = 5;
    await h.service.reconcile('apple', purchaseId, subscriptionHash('synthetic-refund'));
    return account(userId);
  };
  const current = await readSubscriptionStatus(h);
  assert.equal(current.status, 'revoked');
  assert.equal(current.revision, grant.entitlement.body.revision + 1);
  assert.deepEqual(h.lookups, ['Production', 'Production']);
});

test('manual subscription refresh skips cache reads and still checks account retirement', async () => {
  const h = fixture();
  h.accountTokens.Production = (await h.service.status(standardUser)).account.appAccountToken;
  await h.service.verify(standardUser, { store: 'apple', proof: 'Production-client' });
  let reads = 0;
  for (const name of ['entitlement', 'account']) {
    const read = h.store[name];
    h.store[name] = async userId => { reads++; return read(userId); };
  }
  h.statuses.Production = 5;
  assert.equal((await readSubscriptionStatus(h, '?refresh=true')).status, 'revoked');
  assert.equal(reads, 0);
  h.records.set('accountRetirements/' + standardUser, { stage: 'pending' });
  await assert.rejects(readSubscriptionStatus(h, '?refresh=true'), { code: 'ACCOUNT_RETIRING' });
  assert.deepEqual(h.lookups, ['Production', 'Production']);
});

test('Apple Sandbox notices require the signed review account token and reconcile only their environment', async () => {
  const h = fixture();
  const subscriptions = createSubscriptionHttp({ service: h.service, providers: h.providers, appleSandboxProvider: h.sandbox });
  const sandboxUrl = new URL('http://localhost/api/subscriptions/notifications/apple-sandbox');
  const productionUrl = new URL('http://localhost/api/subscriptions/notifications/apple');
  async function notify(url, signedPayload) {
    const request = { method: 'POST', headers: { 'content-type': 'application/json' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ signedPayload })); } };
    let status;
    const response = { writeHead: code => { status = code; }, end() {} };
    await subscriptions.handle(request, response, url);
    assert.equal(status, 200);
  }

  h.accountTokens.Production = (await h.service.status(standardUser)).account.appAccountToken;
  await h.service.verify(standardUser, { store: 'apple', proof: 'Production-client' });
  const [production] = await h.store.purchases(standardUser);
  assert.equal(production.appleEnvironment, 'Production');
  assert.equal(production.key, `apple-${subscriptionHash(purchaseId)}`);
  h.accountTokens.Sandbox = h.accountTokens.Production;
  await notify(sandboxUrl, 'Sandbox-notice');
  assert.equal([...h.records.keys()].some(path => path.startsWith('billingNotifications/')), false);

  h.accountTokens.Sandbox = (await h.service.status(reviewUser)).account.appAccountToken.toUpperCase();
  await assert.rejects(notify(productionUrl, 'Sandbox-notice'));
  await assert.rejects(notify(sandboxUrl, 'Production-notice'));
  await notify(sandboxUrl, 'Sandbox-notice');
  const sandboxKey = `apple-${subscriptionHash(`Sandbox:${purchaseId}`)}`;
  assert.equal(h.records.get(`billingNotifications/${sandboxKey}`).pending, true);
  await h.service.verify(reviewUser, { store: 'apple', proof: 'Sandbox-client' });
  assert.equal((await h.store.purchases(reviewUser))[0].key, sandboxKey);
  assert.equal(h.records.get(`billingNotifications/${sandboxKey}`).pending, false);

  h.statuses.Sandbox = 5;
  await notify(sandboxUrl, 'Sandbox-refund');
  assert.equal((await h.store.entitlement(reviewUser)).status, 'revoked');
  assert.equal((await h.store.entitlement(standardUser)).status, 'active');
  assert.deepEqual(h.lookups, ['Production', 'Sandbox', 'Sandbox', 'Sandbox']);
});

test('Apple Sandbox cannot override an existing paid entitlement or activate after concurrent allowlist removal', async () => {
  const h = fixture();
  h.accountTokens.Sandbox = h.accountTokens.Production = (await h.service.status(reviewUser)).account.appAccountToken;
  await h.service.verify(reviewUser, { store: 'apple', proof: 'Production-client' });
  await h.service.verify(reviewUser, { store: 'apple', proof: 'Sandbox-client' });
  assert.equal((await h.store.entitlement(reviewUser)).appleEnvironment, 'Production');

  const other = fixture();
  other.accountTokens.Sandbox = (await other.service.status(reviewUser)).account.appAccountToken;
  const verify = other.providers.apple.verify;
  other.providers.apple.verify = async (...args) => {
    const result = await verify(...args);
    other.records.set(policyPath, { enforced: true, appleSandboxUserIds: [] });
    return result;
  };
  const result = await other.service.verify(reviewUser, { store: 'apple', proof: 'Sandbox-client' });
  assert.equal(result.entitlement.body.status, 'none');
  await assert.rejects(other.service.assertActive(reviewUser), error => error.code === 'SUBSCRIPTION_REQUIRED');
});

test('Apple Sandbox purchases cannot exhaust the paid purchase index', async () => {
  const h = fixture();
  const expiresAt = Date.now() + 60_000;
  const purchase = proof => ({ store: 'apple', purchaseId: proof, proof, productId, status: 'active', expiresAt, autoRenew: true,
    ...(proof.startsWith('legacy-') ? {} : { appleEnvironment: proof.startsWith('sandbox-') ? 'Sandbox' : 'Production' }) });
  h.providers.apple.verify = async proof => purchase(proof);
  h.providers.apple.refresh = async record => purchase(record.proof);
  const verify = (proof, service = h.service) => service.verify(reviewUser, { store: 'apple', proof });
  const requiresReview = error => error.code === 'SUBSCRIPTION_REVIEW_REQUIRED';

  for (let i = 0; i < 8; i++) await verify(`sandbox-purchase-${i}`);
  await assert.rejects(verify('sandbox-purchase-8'), requiresReview);
  h.records.set(policyPath, { enforced: true, appleSandboxUserIds: [] });
  const restarted = h.restart();
  assert.equal((await verify('paid-purchase-0', restarted)).entitlement.body.status, 'active');
  assert.equal((await h.store.entitlement(reviewUser)).appleEnvironment, 'Production');

  await verify('legacy-paid-purchase');
  for (let i = 2; i < 8; i++) await verify(`paid-purchase-${i}`);
  await assert.rejects(verify('paid-purchase-8'), requiresReview);
  assert.equal((await restarted.refresh(reviewUser)).entitlement.body.status, 'active');
  const saved = await h.store.purchases(reviewUser);
  assert.equal(saved.length, 16);
  assert.equal(saved.filter(record => record.appleEnvironment === 'Sandbox').length, 8);
  assert.equal(await h.store.owner(`apple-${subscriptionHash('Sandbox:sandbox-purchase-0')}`), reviewUser);
  assert.equal(await h.store.owner(`apple-${subscriptionHash('legacy-paid-purchase')}`), reviewUser);
});
