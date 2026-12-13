import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { publicStoreFixture } from './helpers/appliance-public-store.mjs';
import { createFirestoreSubscriptionStore } from '../server/appliance-care-api/src/firestore-subscription-store.mjs';
import { createSubscriptionService, createSubscriptionSigner } from '../server/appliance-care-api/src/subscription-service.mjs';

async function queuedPurchases() {
  let time = Date.UTC(2026, 11, 13);
  const { firestore } = publicStoreFixture();
  const store = createFirestoreSubscriptionStore({ firestore, tokenKey: Buffer.alloc(32, 7) });
  const { privateKey } = generateKeyPairSync('ed25519');
  const signer = createSubscriptionSigner(privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const google = {
    verify: async proof => ({ store: 'google', purchaseId: proof, productId: 'monthly', status: 'active',
      expiresAt: time + 86_400_000, autoRenew: true, acknowledgementPending: true }),
    refresh: async record => record,
    acknowledge: async () => { throw new Error('synthetic provider outage'); },
  };
  const service = createSubscriptionService({ store, providers: { google }, signer, now: () => time });
  for (const userId of ['person-a', 'person-b']) {
    await assert.rejects(service.verify(userId, { store: 'google', proof: 'synthetic-' + userId }), /provider outage/);
  }
  time += 60_000;
  const due = () => store.dueAcknowledgements(time);
  const keys = await due();
  assert.equal(keys.length, 2);
  const acknowledged = [];
  google.acknowledge = async record => { acknowledged.push(record.key); };
  return { store, service, google, keys, acknowledged, due, advance(ms) { time += ms; } };
}

test('one unavailable purchase claim does not block the next acknowledgement in the batch', async () => {
  const h = await queuedPurchases();
  const [first, second] = h.keys;
  const claim = h.store.claimAcknowledgement;
  h.store.claimAcknowledgement = async (key, at) => {
    if (key === first) throw new Error('synthetic unavailable claim');
    return claim(key, at);
  };
  assert.deepEqual(await h.service.retryAcknowledgements(), { completed: 1, deferred: 0, failed: 1, overdue: 0 });
  assert.deepEqual(h.acknowledged, [second]);
  assert.deepEqual(await h.due(), [first]);
  h.store.claimAcknowledgement = claim;
  assert.equal((await h.service.retryAcknowledgements()).completed, 1);
  assert.deepEqual(h.acknowledged, [second, first]);
});

test('failed acknowledgement retries schedule backoff once per lease', async () => {
  const h = await queuedPurchases();
  const [first, second] = h.keys;
  const finish = h.store.finishAcknowledgement;
  const failures = [];
  h.store.finishAcknowledgement = async (claim, success, at) => {
    if (!success) failures.push(claim.key);
    return finish(claim, success, at);
  };
  const acknowledge = h.google.acknowledge;
  h.google.acknowledge = async record => {
    if (record.key === first) throw new Error('synthetic provider outage');
    await acknowledge(record);
  };
  assert.deepEqual(await h.service.retryAcknowledgements(), { completed: 1, deferred: 0, failed: 1, overdue: 0 });
  assert.deepEqual(failures, [first]);
  assert.deepEqual(h.acknowledged, [second]);
  assert.deepEqual(await h.due(), []);
  h.advance(60_000);
  assert.deepEqual(await h.due(), [first]);
});

test('a failed backoff write leaves the lease recoverable without delaying unrelated purchases', async () => {
  const h = await queuedPurchases();
  const [first, second] = h.keys;
  const refresh = h.google.refresh;
  h.google.refresh = async record => {
    if (record.key === first) throw new Error('synthetic refresh outage');
    return refresh(record);
  };
  const finish = h.store.finishAcknowledgement;
  h.store.finishAcknowledgement = async (claim, success, at) => {
    if (claim.key === first) throw new Error('synthetic unavailable backoff');
    return finish(claim, success, at);
  };
  assert.deepEqual(await h.service.retryAcknowledgements(), { completed: 1, deferred: 0, failed: 1, overdue: 0 });
  assert.deepEqual(h.acknowledged, [second]);
  h.store.finishAcknowledgement = finish;
  h.google.refresh = refresh;
  h.advance(119_999);
  assert.deepEqual(await h.due(), []);
  h.advance(1);
  assert.equal((await h.service.retryAcknowledgements()).completed, 1);
  assert.deepEqual(h.acknowledged, [second, first]);
});
