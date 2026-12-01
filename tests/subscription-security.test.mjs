import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createRequire } from 'node:module';
import { publicStoreFixture } from './helpers/appliance-public-store.mjs';
import { createFirestoreSubscriptionStore } from '../server/appliance-care-api/src/firestore-subscription-store.mjs';
import { createSubscriptionService, createSubscriptionSigner, newSubscriptionAccount, subscriptionHash, subscriptionRetirementDueAt } from '../server/appliance-care-api/src/subscription-service.mjs';
import { createAppleSubscriptionProvider, createGoogleSubscriptionProvider } from '../server/appliance-care-api/src/subscription-providers.mjs';
import { createSubscriptionHttp } from '../server/appliance-care-api/src/subscription-http.mjs';
import { createApplianceCareHttpServer, startApplianceCareHttpServer } from '../server/appliance-care-api/src/http-server.mjs';
import { createPublicApiAccess } from '../server/appliance-care-api/src/public-access.mjs';
import { verifySubscriptionEntitlement, hasSubscriptionAccess } from '../src/features/subscription/entitlement.ts';
import { createSubscriptionPurchaseFlow } from '../src/features/subscription/purchase-flow.ts';

const at = Date.UTC(2026, 10, 1); const month = 30 * 24 * 60 * 60_000;
function signer() {
  const { privateKey } = generateKeyPairSync('ed25519');
  return createSubscriptionSigner(privateKey.export({ type: 'pkcs8', format: 'pem' }));
}
function setup() {
  const fixture = publicStoreFixture();
  fixture.records.set('serviceConfiguration/billing', { enforced: true });
  const store = createFirestoreSubscriptionStore({ firestore: fixture.firestore, tokenKey: Buffer.alloc(32, 7) });
  const signing = signer(); let clock = at; let providerStatus = 'active'; let acknowledgements = 0;
  const providers = Object.fromEntries(['apple', 'google'].map(name => [name, {
    verify: async proof => ({ store: name, purchaseId: proof, proof, productId: 'liflow.monthly', status: providerStatus, expiresAt: at + month, autoRenew: false }),
    refresh: async record => ({ ...record, status: providerStatus }), acknowledge: async () => { acknowledgements++; },
  }]));
  const service = createSubscriptionService({ store, providers, signer: signing, now: () => clock });
  return { fixture, store, signing, service, providers, clock: value => { clock = value; }, status: value => { providerStatus = value; }, acknowledgements: () => acknowledgements };
}

test('recent server subscription reads reuse verified state without extending expiry and a manual check still observes a fresh revocation', async () => {
  const h = setup(); const first = await h.service.verify('person-a', { store: 'google', proof: 'synthetic-private-purchase-token' });
  let reads = 0; const original = h.providers.google.refresh; h.providers.google.refresh = async (...args) => { reads++; return original(...args); };
  for (let i = 0; i < 20; i++) assert.deepEqual((await h.service.status('person-a')).entitlement.body, first.entitlement.body);
  assert.equal(reads, 0);
  h.clock(at + 5 * 60_000); const renewed = await h.service.status('person-a'); assert.equal(reads, 1);
  assert.equal(renewed.entitlement.body.expiresAt, first.entitlement.body.expiresAt);
  h.status('revoked');
  const revoked = await h.service.status('person-a', true);
  assert.equal(reads, 2);
  assert.equal(revoked.entitlement.body.status, 'revoked');
  assert.equal((await h.service.status('person-a')).entitlement.body.status, 'revoked'); assert.equal(reads, 2);
});

test('subscription uses the longest verified access when a different store has a longer paid period', async () => {
  const h = setup();
  const verifyApple = h.providers.apple.verify;
  h.providers.apple.verify = async proof => ({ ...await verifyApple(proof), expiresAt: at + 2 * month });
  await h.service.verify('person-a', { store: 'apple', proof: 'synthetic-apple-original' });
  h.providers.apple.refresh = async () => { throw new Error('Store temporarily unavailable'); };
  const secondCheck = at + 24 * 60 * 60_000 - 60_000;
  h.clock(secondCheck);
  const result = await h.service.verify('person-a', { store: 'google', proof: 'synthetic-google-purchase' });
  assert.equal(result.entitlement.body.store, 'google');
  assert.equal(result.entitlement.body.validUntil, secondCheck + 24 * 60 * 60_000);
  h.clock(secondCheck + 61_000);
  await h.service.assertActive('person-a');
});

test('subscription certificates verify real Ed25519 across server and mobile and reject tampering accounts keys replay and expired access', async () => {
  const h = setup(); const result = await h.service.verify('person-a', { store: 'apple', proof: 'original-transaction-a' });
  const options = { userId: 'person-a', publicKey: h.signing.publicKey, now: at };
  const verified = verifySubscriptionEntitlement(result.entitlement, options);
  assert.equal(hasSubscriptionAccess(verified.body, at), true);
  assert.equal(hasSubscriptionAccess(verified.body, verified.body.validUntil), false);
  assert.equal(hasSubscriptionAccess(verified.body, at - 60_001), false);
  for (const field of Object.keys(verified.body)) {
    const changed = structuredClone(verified); changed.body[field] = typeof changed.body[field] === 'number' ? changed.body[field] + 1 : 'forged';
    assert.throws(() => verifySubscriptionEntitlement(changed, options), /契約情報/);
  }
  assert.throws(() => verifySubscriptionEntitlement(verified, { ...options, userId: 'person-b' }));
  assert.throws(() => verifySubscriptionEntitlement(verified, { ...options, publicKey: signer().publicKey }));
  assert.throws(() => verifySubscriptionEntitlement(verified, { ...options, lastRevision: verified.body.revision + 1 }));
  assert.throws(() => verifySubscriptionEntitlement(verified, { ...options, lastCheckedAt: at + 1 }));
  const extended = h.signing.sign({ ...verified.body, validUntil: at + 2 * 24 * 60 * 60_000 });
  assert.throws(() => verifySubscriptionEntitlement(extended, options), 'even a signed incompatible offline interval is rejected');
  assert.equal(h.acknowledgements(), 1);
});

test('subscription ownership survives restart encrypted tokens cannot be rebound and cancelled paid time remains usable until expiry', async () => {
  const h = setup(); await h.service.verify('person-a', { store: 'google', proof: 'synthetic-private-purchase-token' });
  const saved = JSON.stringify([...h.fixture.records.values()]);
  assert.equal(saved.includes('synthetic-private-purchase-token'), false);
  assert.equal(saved.includes('original-transaction-a'), false);
  const restarted = createSubscriptionService({ store: createFirestoreSubscriptionStore({ firestore: h.fixture.firestore, tokenKey: Buffer.alloc(32, 7) }),
    providers: h.providers, signer: h.signing, now: () => at });
  assert.equal((await restarted.refresh('person-a')).entitlement.body.status, 'active');
  await assert.rejects(restarted.verify('person-b', { store: 'google', proof: 'synthetic-private-purchase-token' }), error => error.code === 'PURCHASE_ALREADY_BOUND');
  await h.service.assertActive('person-a');
  h.clock(at + month); const expired = await h.service.refresh('person-a');
  assert.equal(expired.entitlement.body.status, 'expired');
  assert.equal(h.acknowledgements(), 2, 'an expired confirmation must not acknowledge another purchase');
  await assert.rejects(h.service.assertActive('person-a'), error => error.code === 'SUBSCRIPTION_REQUIRED');
  assert.ok(h.fixture.records.size > 0, 'expiry preserves ownership and user data');
});
test('stored subscription proofs reject shortened GCM tags even when the shortened prefix authenticates in Node', async () => {
  const h = setup(); await h.service.verify('person-a', { store: 'google', proof: 'synthetic-private-purchase-token' });
  const [path, saved] = [...h.fixture.records].find(([path]) => path.startsWith('billingPurchases/'));
  const original = structuredClone(saved); const tag = Buffer.from(original.encryptedProof.tag, 'base64'); assert.equal(tag.length, 16);
  for (const length of [4, 8, 12, 13, 14, 15, 17]) {
    const changed = structuredClone(original);
    changed.encryptedProof.tag = (length <= 16 ? tag.subarray(0, length) : Buffer.concat([tag, Buffer.alloc(1)])).toString('base64');
    h.fixture.records.set(path, changed); await assert.rejects(h.store.purchases('person-a'));
  }
  h.fixture.records.set(path, original); assert.equal((await h.store.purchases('person-a'))[0].proof, 'synthetic-private-purchase-token');
});

test('subscription pending hold grace revocation and provider failure never invent a grant or finish a purchase', async () => {
  for (const status of ['pending', 'onHold', 'grace', 'revoked', 'expired']) {
    const h = setup(); h.status(status); const value = await h.service.verify('person-a', { store: 'apple', proof: 'original-transaction-a' });
    assert.equal(value.entitlement.body.status, status);
    assert.equal(hasSubscriptionAccess(value.entitlement.body, at), status === 'grace');
    assert.equal(h.acknowledgements(), status === 'grace' ? 1 : 0);
  }
  const h = setup(); const before = await h.service.verify('person-a', { store: 'apple', proof: 'original-transaction-a' });
  h.providers.apple.refresh = async () => { throw new Error('provider unavailable'); };
  await assert.rejects(h.service.refresh('person-a'));
  assert.deepEqual(await h.store.entitlement('person-a'), before.entitlement.body);
  h.clock(at + 24 * 60 * 60_000); await assert.rejects(h.service.assertActive('person-a'));
});

test('subscription concurrent stale confirmation cannot overwrite a newer refund or revocation', async () => {
  const h = setup(); await h.service.verify('person-a', { store: 'apple', proof: 'original-transaction-a' });
  const stale = await h.store.begin('person-a'); const fresh = await h.store.begin('person-a');
  const records = await h.store.purchases('person-a');
  await h.store.commit('person-a', fresh.generation, records, () => ({ schemaVersion: 1, userId: 'person-a', revision: fresh.account.revision + 1,
    status: 'revoked', store: 'apple', productId: 'liflow.monthly', checkedAt: at, expiresAt: at + month, validUntil: 0, autoRenew: false }), at);
  await assert.rejects(h.store.commit('person-a', stale.generation, records, () => assert.fail('stale callback must not grant'), at), error => error.code === 'SUBSCRIPTION_RETRY_REQUIRED');
  assert.equal((await h.store.entitlement('person-a')).status, 'revoked');
});

test('a permanently expired Google token cannot block a fresh verified purchase and its ownership stays bound', async () => {
  const h = setup(); const oldToken = 'permanently-expired-purchase-token'; const newToken = 'fresh-purchase-token';
  h.status('expired'); await h.service.verify('person-a', { store: 'google', proof: oldToken });
  h.clock(at + month + 61 * 86400_000); h.status('active');
  h.providers.google.refresh = async () => { throw new Error('expired tokens are no longer queryable'); };
  const oldVerify = h.providers.google.verify;
  h.providers.google.verify = async (...args) => ({ ...await oldVerify(...args), expiresAt: at + month + 90 * 86400_000 });
  const result = await h.service.verify('person-a', { store: 'google', proof: newToken });
  assert.equal(result.entitlement.body.status, 'active');
  assert.deepEqual((await h.store.purchases('person-a')).map(record => record.purchaseId), [newToken]);
  h.providers.google.verify = async (...args) => ({ ...await oldVerify(...args), expiresAt: at + month + 90 * 86400_000 });
  await assert.rejects(h.service.verify('person-b', { store: 'google', proof: oldToken }), error => error.code === 'PURCHASE_ALREADY_BOUND');
});

test('dormancy tracks verified Google expiry after the purchase proof is no longer queryable', async () => {
  const h = setup(); const proof = 'synthetic-dormancy-google'; const user = 'person-a';
  const endedAt = at + month;
  const due = subscriptionRetirementDueAt(endedAt);
  const key = `google-${subscriptionHash(proof)}`;
  assert.equal(subscriptionRetirementDueAt(Date.UTC(2026, 7, 31, 12)), Date.UTC(2027, 1, 28, 12));
  assert.equal(subscriptionRetirementDueAt(Date.UTC(2027, 7, 31, 12)), Date.UTC(2028, 1, 29, 12));
  await h.service.verify(user, { store: 'google', proof });
  h.clock(endedAt);
  await h.service.refresh(user);
  assert.equal((await h.store.entitlement(user)).status, 'expired');
  assert.equal((await h.store.account(user)).verifiedEntitlementEndedAt, null, 'elapsed cached entitlement lacks provider terminal status');

  h.status('expired');
  await h.service.refresh(user);
  const first = await h.store.account(user);
  assert.equal(first.verifiedEntitlementEndedAt, endedAt);
  assert.equal(first.accountRetirementEligibleAt, due);
  assert.equal(first.verifiedEntitlementEndGeneration, first.generation);
  h.clock(endedAt + 60 * 86400_000 + 1);
  h.providers.google.refresh = () => assert.fail('an overdue terminal Google token is never sent back to Play');
  assert.deepEqual(await h.service.refreshDormancyChecks(), { checked: 1, deferred: 0 });
  assert.deepEqual(h.fixture.records.get(`billingPurchases/${key}`), { userId: user, store: 'google', terminalExpiresAt: endedAt });
  h.clock(due);
  assert.deepEqual(await h.service.refreshDormancyChecks(), { checked: 1, deferred: 0 });
  const fresh = await h.store.account(user);
  assert.equal(fresh.verifiedEntitlementEndedAt, endedAt);
  assert.equal(fresh.verifiedEntitlementEndCheckedAt, due);
  assert.equal(fresh.verifiedEntitlementEndGeneration, fresh.generation);
});

test('dormancy rechecks Apple after six months and clears eligibility when access renews', async () => {
  const h = setup(); const proof = 'synthetic-dormancy-apple'; const user = 'person-a';
  const endedAt = at + month;
  const due = subscriptionRetirementDueAt(endedAt);
  const verified = h.providers.apple.verify;
  h.providers.apple.verify = async (...args) => ({ ...await verified(...args), appleEnvironment: 'Production' });
  await h.service.verify(user, { store: 'apple', proof });
  h.clock(endedAt); h.status('expired');
  const originalRefresh = h.providers.apple.refresh;
  await h.service.refresh(user);
  const expired = await h.store.account(user);
  assert.equal(expired.verifiedEntitlementEndedAt, endedAt);
  h.clock(endedAt + 61 * 86400_000);
  await h.service.refresh(user);
  const key = `apple-${subscriptionHash(proof)}`;
  assert.deepEqual((await h.store.account(user)).dormancyApplePurchaseKeys, [key]);
  assert.ok(h.fixture.records.get(`billingPurchases/${key}`).encryptedProof);

  h.clock(due); h.providers.apple.refresh = () => { throw new Error('Store unavailable'); };
  assert.deepEqual(await h.service.refreshDormancyChecks(), { checked: 0, deferred: 1 });
  const deferred = await h.store.account(user);
  assert.notEqual(deferred.verifiedEntitlementEndGeneration, deferred.generation);
  assert.equal(deferred.nextDormancyCheckAt, due + 86400_000);

  h.clock(deferred.nextDormancyCheckAt); h.status('active');
  const renewedExpiry = deferred.nextDormancyCheckAt + month;
  h.providers.apple.refresh = async (...args) => ({ ...await originalRefresh(...args), expiresAt: renewedExpiry });
  assert.deepEqual(await h.service.refreshDormancyChecks(), { checked: 1, deferred: 0 });
  const renewed = await h.store.account(user);
  assert.equal(renewed.verifiedEntitlementEndedAt, null);
  assert.equal(renewed.accountRetirementEligibleAt, null);
  assert.deepEqual(renewed.purchaseKeys, [key]);
  assert.equal((await h.store.entitlement(user)).status, 'active');
});

test('dormancy withholds eligibility for unproven histories and temporary or sandbox states', async () => {
  const h = setup(); const user = 'person-a'; const end = at + month;
  const proof = 'synthetic-dormancy-mixed';
  await h.service.verify(user, { store: 'google', proof });
  h.clock(end);
  h.providers.google.refresh = async record => ({ ...record, status: 'expired', autoRenew: false, retired: true });
  await h.service.refresh(user);
  assert.equal((await h.store.account(user)).dormancyHistoryKnown, false, '410 without an earlier terminal confirmation is incomplete');
  assert.equal((await h.store.account(user)).verifiedEntitlementEndedAt, null);

  const other = setup();
  other.clock(end); other.status('expired');
  const verified = other.providers.apple.verify;
  other.fixture.records.set('serviceConfiguration/billing', { enforced: true, appleSandboxUserIds: [user] });
  other.providers.apple.verify = async (...args) => ({ ...await verified(...args), appleEnvironment: 'Sandbox' });
  await other.service.verify(user, { store: 'apple', proof });
  assert.equal((await other.store.account(user)).accountRetirementEligibleAt, null);
  assert.equal((await other.store.account(user)).nextDormancyCheckAt, null);

  const legacy = setup();
  await legacy.service.status(user);
  const account = legacy.fixture.records.get(`billingAccounts/${user}`);
  delete account.dormancyHistoryKnown;
  legacy.fixture.records.set(`billingPurchases/apple-${subscriptionHash('legacy-unqueryable-purchase')}`, { userId: user, store: 'apple' });
  legacy.clock(end); legacy.status('expired');
  await legacy.service.verify(user, { store: 'google', proof });
  assert.equal((await legacy.store.account(user)).accountRetirementEligibleAt, null);
});

test('retirement prevents billing writes and an unlinked purchase hash still denies reuse', async () => {
  const h = setup(); const user = 'person-a'; const proof = 'synthetic-retired-purchase';
  await h.service.verify(user, { store: 'google', proof });
  const attempt = await h.store.begin(user);
  const records = await h.store.purchases(user);
  const [{ key }] = records;
  const retirement = `accountRetirements/${user}`;
  h.fixture.records.set(retirement, { stage: 'queued' });
  await assert.rejects(h.store.commit(user, attempt.generation, records, () => assert.fail('cannot rewrite after retirement'), at), { code: 'ACCOUNT_RETIRING' });
  await assert.rejects(h.service.status(user), { code: 'ACCOUNT_RETIRING' });
  await h.service.reconcile('google', proof, 'a'.repeat(64));
  assert.equal(h.fixture.records.has(`billingNotifications/${key}`), false);

  h.fixture.records.set(`billingPurchases/${key}`, { detachedAt: at });
  await assert.rejects(h.service.verify('person-b', { store: 'google', proof }), { code: 'PURCHASE_ALREADY_BOUND' });
  await h.service.reconcile('google', proof, 'b'.repeat(64));
  assert.deepEqual(h.fixture.records.get(`billingPurchases/${key}`), { detachedAt: at });
  assert.equal(h.fixture.records.has(`billingNotifications/${key}`), false);
  assert.notEqual(newSubscriptionAccount(user).obfuscatedAccountId, newSubscriptionAccount(user).obfuscatedAccountId);
});

test('Apple detached purchase rebinding requires a signed new purchase for the current account after retirement', async () => {
  const h = setup(); const user = 'new-person'; const purchaseId = '12345';
  const key = `apple-${subscriptionHash(purchaseId)}`;
  const bundleId = 'jp.jphacks.tkb2633'; const productId = 'liflow.monthly';
  const detachedAt = at;
  h.clock(at + 2000);
  h.fixture.records.set(`billingPurchases/${key}`, { detachedAt });
  const { account } = await h.service.status(user);
  const activeRenewal = { bundleId, productId, environment: 'Production', type: 'Auto-Renewable Subscription',
    inAppOwnershipType: 'PURCHASED', originalTransactionId: purchaseId, appAccountToken: account.appAccountToken,
    expiresDate: at + month, transactionReason: 'RENEWAL', signedDate: at + 1500, purchaseDate: at + 1500 };
  const signed = new Map([
    ['active-renewal', activeRenewal],
    ['stale-purchase', { ...activeRenewal, transactionReason: 'PURCHASE', purchaseDate: detachedAt }],
    ['wrong-account-purchase', { ...activeRenewal, transactionReason: 'PURCHASE', appAccountToken: 'old-account-token' }],
    ['verified-new-purchase', { ...activeRenewal, transactionReason: 'PURCHASE', purchaseDate: at + 1000 }],
  ]);
  h.providers.apple = createAppleSubscriptionProvider({ bundleId, productId, environment: 'Production',
    client: { async getAllSubscriptionStatuses() {
      return { bundleId, environment: 'Production', data: [{ lastTransactions: [{ originalTransactionId: purchaseId,
        status: 1, signedTransactionInfo: 'active-renewal' }] }] };
    } }, verifier: { async verifyAndDecodeTransaction(proof) {
      if (!signed.has(proof)) throw new Error('unverified signed transaction');
      return signed.get(proof);
    } } });
  for (const proof of ['active-renewal', 'stale-purchase']) {
    await assert.rejects(h.service.verify(user, { store: 'apple', proof }), { code: 'PURCHASE_ALREADY_BOUND' });
  }
  await assert.rejects(h.service.verify(user, { store: 'apple', proof: 'wrong-account-purchase' }), { code: 'PURCHASE_NOT_OWNED' });
  await assert.rejects(h.service.verify(user, { store: 'apple', proof: 'untrusted-proof' }), /unverified signed transaction/u);
  assert.deepEqual(h.fixture.records.get(`billingPurchases/${key}`), { detachedAt });
  const outcome = await h.service.verify(user, { store: 'apple', proof: 'verified-new-purchase' });
  assert.equal(outcome.entitlement.body.status, 'active');
  assert.equal(await h.store.owner(key), user);
  assert.equal(Object.hasOwn(h.fixture.records.get(`billingPurchases/${key}`), 'detachedAt'), false);
});

test('a notification stays pending when its exact purchase cannot be refreshed', async () => {
  const h = setup();
  const oldGoogle = 'old-expired-google-purchase';
  const apple = 'notified-apple-purchase';
  h.status('expired');
  await h.service.verify('person-a', { store: 'google', proof: oldGoogle });
  h.status('active');
  await h.service.verify('person-a', { store: 'apple', proof: apple });
  h.clock(at + month + 61 * 86400_000);
  const key = (await h.store.purchases('person-a')).find(row => row.store === 'apple').key;
  const event = 'a'.repeat(64);
  const provider = h.providers.apple.refresh;
  h.providers.apple.refresh = async () => { throw new Error('notified provider temporarily unavailable'); };
  await assert.rejects(h.service.reconcile('apple', apple, event), /temporarily unavailable/);
  assert.equal(await h.store.pendingNotification(key, at + month + 61 * 86400_000), event);
  h.providers.apple.refresh = provider;
  await h.service.reconcile('apple', apple, event);
  assert.equal(await h.store.pendingNotification(key, at + month + 61 * 86400_000), null);
});

test('invalid purchase evidence is rejected before changing a durable subscription verification generation', async () => {
  const h = setup(); await h.service.verify('person-a', { store: 'google', proof: 'synthetic-private-purchase-token' });
  const before = await h.store.account('person-a');
  for (const evidence of [null, [], {}, { store: 'google', proof: 'short' }, { store: 'google', proof: 'valid-proof', userId: 'person-b' }]) {
    await assert.rejects(h.service.verify('person-a', evidence), error => error.code === 'INVALID_PURCHASE');
    assert.deepEqual(await h.store.account('person-a'), before);
  }
});

test('Google terminal token responses retire refresh pointers while transient or unrecognized errors preserve them', async () => {
  const account = newSubscriptionAccount('person-a'); let status = 410; let reason = 'subscriptionNoLongerAvailable';
  const provider = createGoogleSubscriptionProvider({ packageName: 'jp.jphacks.tkb2633', productId: 'monthly', basePlanId: 'month',
    request: async () => { throw { response: { status, data: { error: { errors: [{ reason }] } } } }; } });
  const record = { store: 'google', purchaseId: 'synthetic-token', proof: 'synthetic-token', productId: 'monthly', status: 'active', expiresAt: at - 100, autoRenew: true };
  const retired = await provider.refresh(record, account);
  assert.equal(retired.status, 'expired'); assert.equal(retired.retired, true); assert.equal(retired.autoRenew, false);
  for (const failure of [[503, 'subscriptionNoLongerAvailable'], [410, 'unknown'], [403, 'userInsufficientPermission']]) {
    [status, reason] = failure; await assert.rejects(provider.refresh(record, account));
  }
  status = 410; reason = 'purchaseTokenNoLongerValid'; await assert.rejects(provider.verify('unbound-token', account));
});

test('signed Apple TEST notifications need no transaction but never change an entitlement or bypass application checks', async () => {
  let transactionReads = 0; let fail = false;
  const event = { notificationType: 'TEST', data: { bundleId: 'jp.jphacks.tkb2633', environment: 'Production' } };
  const provider = createAppleSubscriptionProvider({ bundleId: 'jp.jphacks.tkb2633', productId: 'monthly', environment: 'Production', client: {},
    verifier: { verifyAndDecodeNotification: async () => { if (fail) throw new Error('forged signature'); return event; },
      verifyAndDecodeTransaction: async () => { transactionReads++; assert.fail('TEST does not carry a purchase'); } } });
  assert.equal(await provider.notification({ signedPayload: 'signed-test' }), null); assert.equal(transactionReads, 0);
  fail = true; await assert.rejects(provider.notification({ signedPayload: 'forged-test' })); fail = false;
  event.data.environment = 'Sandbox';
  await assert.rejects(provider.notification({ signedPayload: 'signed-test' }));
  event.data.environment = 'Production';
  event.data.bundleId = 'another.app';
  await assert.rejects(provider.notification({ signedPayload: 'signed-test' }));
  event.data.bundleId = 'jp.jphacks.tkb2633';
  event.notificationType = 'REFUND'; await assert.rejects(provider.notification({ signedPayload: 'signed-refund' }));
});

test('Google subscription adapter uses authoritative v2 expiry account and base plan and acknowledges only after durable verification', async () => {
  const account = newSubscriptionAccount('person-a'); const calls = [];
  const data = { externalAccountIdentifiers: { obfuscatedExternalAccountId: account.obfuscatedAccountId },
    subscriptionState: 'SUBSCRIPTION_STATE_CANCELED', acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
    lineItems: [{ productId: 'monthly', expiryTime: new Date(at + month).toISOString(), offerDetails: { basePlanId: 'month' }, autoRenewingPlan: { autoRenewEnabled: false } }] };
  const provider = createGoogleSubscriptionProvider({ packageName: 'jp.jphacks.tkb2633', productId: 'monthly', basePlanId: 'month', request: async request => {
    calls.push(request);
    return { data };
  } });
  const result = await provider.verify('synthetic-token', account); assert.equal(result.status, 'active'); assert.equal(result.autoRenew, false);
  assert.equal(result.expiresAt, at + month); assert.match(calls[0].url, /subscriptionsv2\/tokens\//); assert.equal(calls.length, 1);
  await provider.acknowledge(result); assert.match(calls[1].url, /:acknowledge$/);
  await provider.verify('opaque+token/with:=padding', account);
  assert.match(calls.at(-1).url, /opaque%2Btoken%2Fwith%3A%3Dpadding$/);
  await assert.rejects(provider.verify('synthetic-token', newSubscriptionAccount('person-b')), error => error.code === 'PURCHASE_NOT_OWNED');
  for (const state of ['ACTIVE', 'IN_GRACE_PERIOD', 'ON_HOLD', 'PAUSED', 'PENDING', 'EXPIRED', 'PENDING_PURCHASE_CANCELED']) {
    data.subscriptionState = `SUBSCRIPTION_STATE_${state}`; const value = await provider.verify('synthetic-token', account);
    assert.ok(['active', 'grace', 'onHold', 'pending', 'expired'].includes(value.status));
  }
  data.lineItems[0].offerDetails.basePlanId = 'unapproved-year'; await assert.rejects(provider.verify('synthetic-token', account));
  data.lineItems[0].offerDetails.basePlanId = 'month'; data.testPurchase = {};
  await assert.rejects(provider.verify('synthetic-token', account), 'production does not accept license-test purchases by accident');
  delete data.testPurchase; data.subscriptionState = 'SUBSCRIPTION_STATE_ACTIVE'; delete data.acknowledgementState;
  await assert.rejects(provider.verify('synthetic-token', account), 'missing acknowledgement state is not treated as acknowledged');
});

test('a Google pending purchase cancellation without expiry is terminal and never grants access or retires a different account binding', async () => {
  const account = newSubscriptionAccount('person-a');
  const data = { externalAccountIdentifiers: { obfuscatedExternalAccountId: account.obfuscatedAccountId },
    subscriptionState: 'SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED', lineItems: [{ productId: 'monthly', offerDetails: { basePlanId: 'month' } }] };
  const provider = createGoogleSubscriptionProvider({ packageName: 'jp.jphacks.tkb2633', productId: 'monthly', basePlanId: 'month', request: async () => ({ data }) });
  const result = await provider.verify('cancelled-pending-token', account);
  assert.equal(result.status, 'expired'); assert.equal(result.expiresAt, 0); assert.equal(result.autoRenew, false);
  await assert.rejects(provider.verify('cancelled-pending-token', newSubscriptionAccount('person-b')));
  data.subscriptionState = 'SUBSCRIPTION_STATE_ACTIVE'; data.acknowledgementState = 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED';
  await assert.rejects(provider.verify('cancelled-pending-token', account), 'active records still require an authoritative expiry');
});

test('Apple subscription adapter verifies current signed transactions account bundle environment and grace rather than a stale client expiry', async () => {
  const account = newSubscriptionAccount('person-a'); let status = 4;
  const transaction = { originalTransactionId: '1234', bundleId: 'jp.jphacks.tkb2633', productId: 'monthly', environment: 'Production',
    appAccountToken: account.appAccountToken, inAppOwnershipType: 'PURCHASED', type: 'Auto-Renewable Subscription', expiresDate: at - 1, signedDate: at };
  const renewal = { originalTransactionId: '1234', productId: 'monthly', environment: 'Production', gracePeriodExpiresDate: at + month, autoRenewStatus: 1 };
  let calls = 0;
  const provider = createAppleSubscriptionProvider({ bundleId: transaction.bundleId, productId: 'monthly', environment: 'Production',
    verifier: { verifyAndDecodeTransaction: async value => {
      assert.ok(['client-jws', 'current-jws'].includes(value));
      return transaction;
    }, verifyAndDecodeRenewalInfo: async () => renewal },
    client: { getAllSubscriptionStatuses: async original => { assert.equal(original, '1234');
        calls++;
        return { bundleId: transaction.bundleId, environment: transaction.environment,
      data: [{ lastTransactions: [{ originalTransactionId: '1234', status, signedTransactionInfo: 'current-jws', signedRenewalInfo: 'renewal-jws' }] }] }; } } });
  const active = await provider.verify('client-jws', account);
  assert.equal(active.status, 'grace');
  assert.equal(active.expiresAt, at + month);
  assert.equal(calls, 1);
  status = 5; assert.equal((await provider.refresh(active, account)).status, 'revoked');
  await assert.rejects(provider.verify('client-jws', newSubscriptionAccount('person-b')));
  transaction.environment = 'Sandbox'; await assert.rejects(provider.verify('client-jws', account));
});

test('official Apple verifier refuses malformed and forged JWS without a successful purchase grant', async () => {
  const require = createRequire(new URL('../server/appliance-care-api/package.json', import.meta.url));
  const { SignedDataVerifier, Environment } = require('@apple/app-store-server-library');
  const verifier = new SignedDataVerifier([], false, Environment.PRODUCTION, 'jp.jphacks.tkb2633', 123);
  for (const value of ['', 'not-a-jws', 'eyJhbGciOiJub25lIn0.eyJleHBpcmVzRGF0ZSI6OTk5OTk5OTk5OTk5OX0.forged']) await assert.rejects(verifier.verifyAndDecodeTransaction(value));
});

test('mobile subscription flow deduplicates callbacks keeps pending unfinished retries failures and rejects an account switch', async () => {
  const h = setup(); const signed = (await h.service.verify('person-a', { store: 'apple', proof: 'original-transaction-a' })).entitlement;
  let user = 'person-a'; let verifies = 0; let accepts = 0; let finishes = 0; let fail = true; let resolve;
  const pause = new Promise(done => { resolve = done; });
  const flow = createSubscriptionPurchaseFlow({ userId: 'person-a', productId: 'liflow.monthly', currentUserId: () => user, now: () => at,
    verify: async () => { verifies++; await pause; if (fail) throw new Error('offline'); return signed; },
    accept: async () => { accepts++; }, finish: async () => { finishes++; } });
  const purchase = { id: 'tx-a', productId: 'liflow.monthly', store: 'apple', proof: 'original-transaction-a', state: 'purchased' };
  assert.equal(await flow.process({ ...purchase, state: 'pending' }), 'pending'); assert.equal(verifies, 0);
  const first = flow.process(purchase); const duplicate = flow.process(purchase); assert.equal(first, duplicate); resolve();
  await assert.rejects(first); assert.equal(finishes, 0); assert.equal(accepts, 0);
  fail = false; assert.equal(await flow.process(purchase), 'granted'); await flow.process(purchase);
  assert.deepEqual([verifies, accepts, finishes], [2, 1, 1]);
  user = 'person-b'; assert.throws(() => flow.process(purchase), /アカウント/);
});

test('subscription HTTP requires provider identity rejects body UID and never spends AI quota when no entitlement exists', async () => {
  const h = setup(); let admission = 0; let revokedCheck;
  const subscriptions = createSubscriptionHttp({ service: h.service, providers: h.providers,
    verifyIdToken: async (token, revoked) => {
      revokedCheck = revoked;
      if (token !== 'synthetic-valid') throw new Error('bad token');
      return { uid: 'person-a', firebase: { sign_in_provider: 'google.com' } };
    } });
  const server = createApplianceCareHttpServer({ dependencies: {}, subscriptionAccess: subscriptions,
    publicAccess: { authenticate: async () => ({ uid: 'person-a' }), store: { ...publicStoreFixture().store, usage: async () => { admission++; } } } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/subscriptions/status`)).status, 401);
    const status = await fetch(`${base}/api/subscriptions/status`, { headers: { authorization: 'Bearer synthetic-valid' } });
    assert.equal(status.status, 200); assert.equal((await status.json()).entitlement.body.status, 'none'); assert.equal(revokedCheck, true);
    assert.equal((await fetch(`${base}/api/subscriptions/verify`, { method: 'POST', headers: { authorization: 'Bearer synthetic-valid', 'content-type': 'application/json' },
      body: JSON.stringify({ store: 'apple', proof: 'original-transaction-a', userId: 'person-b' }) })).status, 400);
    assert.equal((await fetch(`${base}/api/appliance-care/usage`)).status, 402); assert.equal(admission, 0);
    assert.equal((await fetch(`${base}/api/subscriptions/notifications/google`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 503);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('unpaid AI requests stop before native attestation and a paid request checks its entitlement only once', async () => {
  const calls = []; let active = false;
  const access = createPublicApiAccess({ store: publicStoreFixture().store,
    subscriptions: { service: { assertActive: async () => { calls.push('subscription'); if (!active) throw new Error('unpaid'); } } },
    verifyIdToken: async () => { calls.push('identity'); return { uid: 'person-a', firebase: { sign_in_provider: 'google.com' } }; },
    verifyDevice: async () => {
      calls.push('device');
      return { deviceId: 'a'.repeat(64), installationId: 'synthetic-installation-0001', reinstallProtection: 'verified' };
    } });
  await assert.rejects(access.authenticate({ headers: { authorization: 'Bearer synthetic-token' } }));
  assert.deepEqual(calls, ['identity', 'subscription']); calls.length = 0; active = true;
  assert.equal((await access.authenticate({ headers: { authorization: 'Bearer synthetic-token' } })).uid, 'person-a');
  assert.deepEqual(calls, ['identity', 'subscription', 'device']);
});

test('public billing and restore remain available when AI attestation is unavailable while every analysis endpoint stays closed', async () => {
  const h = setup(); let work = 0; const old = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
  const subscriptions = createSubscriptionHttp({ service: h.service, providers: h.providers,
    verifyIdToken: async () => ({ uid: 'person-a', firebase: { sign_in_provider: 'google.com' } }) });
  let server;
  try {
    const access = createPublicApiAccess({ store: publicStoreFixture().store, subscriptions, verifyIdToken: async () => assert.fail('AI identity must not be used in billing-only mode') });
    server = startApplianceCareHttpServer({ host: '127.0.0.1', port: 0, publicAccess: access, billingOnly: true, aiConfigured: false,
      dependencies: { analyzeUploaded: async () => { work++; throw new Error('must not analyze'); } } });
  } finally { if (old === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = old; }
  await once(server, 'listening'); const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/subscriptions/status`, { headers: { authorization: 'Bearer synthetic-token' } })).status, 200);
    for (const path of ['jobs', 'analyze', 'usage']) {
      const response = await fetch(`${base}/api/appliance-care/${path}`, { method: path === 'usage' ? 'GET' : 'POST' });
      assert.equal(response.status, 503);
      const body = await response.json();
      assert.equal(body.status, 'error');
      assert.equal(body.code, 'DEVICE_VERIFICATION_UNAVAILABLE');
    }
    assert.equal(work, 0);
  } finally { await new Promise(resolve => server.close(resolve)); }
});


function acknowledgementFixture() {
  const h = setup(); let acknowledged = false; let failOnce = true; let calls = 0;
  const verify = h.providers.google.verify;
  h.providers.google.verify = async (...args) => ({ ...await verify(...args), acknowledgementPending: !acknowledged });
  h.providers.google.refresh = async record => ({ ...record, acknowledgementPending: !acknowledged });
  h.providers.google.acknowledge = async () => {
    calls++;
    if (failOnce) {
    failOnce = false;
    throw new Error('synthetic acknowledgement disconnected');
  }
    acknowledged = true;
  };
  const restart = () => createSubscriptionService({ store: createFirestoreSubscriptionStore({ firestore: h.fixture.firestore, tokenKey: Buffer.alloc(32, 7) }), providers: h.providers, signer: h.signing, now: () => h.time });
  h.time = at;
  return { ...h, restart, clock(value) { h.time = value; h.clock(value); }, calls: () => calls,
    acknowledgeRemotely: () => { acknowledged = true; }, pending: () => [...h.fixture.records.keys()].filter(key => key.startsWith('billingAcknowledgements/')) };
}

test('a durable Google acknowledgement retries after server restart without client reconnection and never exposes a purchase proof', async () => {
  const h = acknowledgementFixture();
  await assert.rejects(h.service.verify('person-a', { store: 'google', proof: 'synthetic-queued-private-token' }), /disconnected/);
  assert.equal(h.pending().length, 1); assert.equal(h.calls(), 1);
  assert.equal(JSON.stringify([...h.fixture.records.values()]).includes('synthetic-queued-private-token'), false);
  assert.equal((await h.service.status('person-a')).entitlement.body.status, 'active');
  assert.equal(h.calls(), 1, 'cached status is not required to drain the queue');
  h.clock(at + 60_000);
  assert.deepEqual(await h.restart().retryAcknowledgements(), { completed: 1, deferred: 0, failed: 0, overdue: 0 });
  assert.equal(h.calls(), 2); assert.equal(h.pending().length, 0);
  assert.equal((await h.restart().retryAcknowledgements()).completed, 0);
  await h.restart().refresh('person-a'); assert.equal(h.calls(), 2, 'already acknowledged renewals do not call acknowledge');
});

test('an acknowledgement accepted before a lost reply is observed before retry and never acknowledged twice', async () => {
  const h = acknowledgementFixture();
  h.providers.google.acknowledge = async () => { h.acknowledgeRemotely(); throw new Error('synthetic lost acknowledgement reply'); };
  await assert.rejects(h.service.verify('person-a', { store: 'google', proof: 'synthetic-lost-ack-token' }), /lost/);
  h.clock(at + 60_000); let retry = 0;
  h.providers.google.acknowledge = async () => { retry++; };
  assert.equal((await h.restart().retryAcknowledgements()).completed, 1);
  assert.equal(retry, 0); assert.equal(h.pending().length, 0);
});

test('acknowledgement leases survive process loss prevent concurrent retry and reject stale receipts', async () => {
  const h = acknowledgementFixture();
  await assert.rejects(h.service.verify('person-a', { store: 'google', proof: 'synthetic-leased-token' }));
  h.clock(at + 60_000); const key = h.pending()[0].split('/')[1];
  const claim = await h.store.claimAcknowledgement(key, at + 60_000);
  assert.ok(claim); assert.equal(await h.store.claimAcknowledgement(key, at + 60_000), null);
  assert.equal((await h.restart().retryAcknowledgements()).completed, 0);
  h.clock(at + 181_000);
  const results = await Promise.all([h.restart().retryAcknowledgements(), h.restart().retryAcknowledgements()]);
  assert.equal(results.reduce((sum, item) => sum + item.completed, 0), 1);
  assert.equal(h.calls(), 2); assert.equal(await h.store.finishAcknowledgement(claim, true, at + 181_000), false);
  assert.equal(h.pending().length, 0);
});

test('a revoked queued purchase is reconciled before acknowledgement and cannot grant or acknowledge an invalid purchase', async () => {
  const h = acknowledgementFixture();
  await assert.rejects(h.service.verify('person-a', { store: 'google', proof: 'synthetic-revoked-token' }));
  h.clock(at + 60_000); h.providers.google.refresh = async record => ({ ...record, status: 'revoked', acknowledgementPending: true });
  assert.equal((await h.restart().retryAcknowledgements()).completed, 1);
  assert.equal(h.calls(), 1); assert.equal(h.pending().length, 0);
  await assert.rejects(h.service.assertActive('person-a'), error => error.code === 'SUBSCRIPTION_REQUIRED');
});
