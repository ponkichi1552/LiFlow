import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccountDeletionApi, readAccountDeletionReceipt } from '../src/platform/sharing/account-deletion-api.ts';

const url = 'https://account-device.example/';
const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });

test('account deletion posts the reauthenticated proof only for the intentional deletion request and checks the receipt', async () => {
  const token = '0'.repeat(64), requests = [];
  const api = createAccountDeletionApi({ url, assertCurrent() {}, getToken: async () => 'synthetic-token',
    fetch: async (target, options) => {
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer synthetic-token');
      requests.push([new URL(target).pathname, JSON.parse(options.body)]);
      return requests.length === 1 ? json({ status: 'ready', appleAuthorizationRequired: true }) : json({ status: 'pending', receiptToken: token });
    } });
  assert.equal((await api.read()).status, 'ready');
  assert.deepEqual(await api.request('synthetic-apple-code'), { status: 'pending', receiptToken: token });
  assert.deepEqual(requests, [['/v1/account-deletion/status', {}], ['/v1/account-deletion/request', { appleAuthorizationCode: 'synthetic-apple-code' }]]);
  const badReceipt = createAccountDeletionApi({ url, assertCurrent() {}, getToken: async () => 'synthetic-token', fetch: async () => json({ status: 'pending', receiptToken: 'invalid' }) });
  await assert.rejects(badReceipt.request(), { code: 'invalid_response' });
});

test('account deletion receipt can be checked after sign-out without sending Firebase credentials', async () => {
  const receipt = 'a'.repeat(64);
  assert.equal(await readAccountDeletionReceipt(url, receipt, async (target, options) => {
    assert.equal(target, `${url}v1/account-deletion/receipt`);
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { receiptToken: receipt });
    return json({ status: 'completed' });
  }), 'completed');
  await assert.rejects(readAccountDeletionReceipt('http://example.com', receipt, async () => { throw new Error('should not be called'); }), { code: 'invalid_receipt' });
  await assert.rejects(readAccountDeletionReceipt(url, receipt, async () => json({ status: 'ready' })), { code: 'invalid_response' });
});
