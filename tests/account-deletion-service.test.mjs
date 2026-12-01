import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { accountBillingDeletionAllowed, sixMonthsAfter } from '../server/account-device-api/src/account-deletion.mjs';
import { createAppleAccountNotificationVerifier, createAppleAccountRevocation, InvalidAppleAccountNotification } from '../server/account-device-api/src/account-deletion-apple.mjs';

const ended = Date.parse('2026-08-31T15:00:00Z');
const now = Date.parse('2027-02-28T15:00:00Z');

test('automatic account deletion uses six calendar months and fresh verified terminal history', () => {
  assert.equal(sixMonthsAfter(ended), now);
  assert.equal(sixMonthsAfter(Date.parse('2023-08-31T15:00:00Z')), Date.parse('2024-02-29T15:00:00Z'));
  const account = { userId: 'person', generation: 3, revision: 3, purchaseKeys: [], dormancyHistoryKnown: true,
    verifiedEntitlementEndedAt: ended, verifiedEntitlementEndCheckedAt: now - 2000, verifiedEntitlementEndGeneration: 3,
    accountRetirementEligibleAt: now };
  const state = { uid: 'person', at: now, type: 'automatic', mode: 'paid', purchase: true, account,
    entitlement: { schemaVersion: 1, userId: 'person', revision: 3, status: 'none', store: null, productId: null, autoRenew: false, expiresAt: 0, validUntil: 0 } };
  assert.equal(accountBillingDeletionAllowed(state), true);
  for (const override of [{ at: now - 1 }, { mode: 'preview' }, { purchase: false }, { acknowledgement: true },
    { policy: { appleSandboxUserIds: ['person'] } }, { entitlement: { ...state.entitlement, status: 'active' } },
    { account: { ...account, generation: 4 } }, { account: { ...account, verifiedEntitlementEndCheckedAt: now - 16 * 60_000 } },
    { account: { ...account, dormancyHistoryKnown: false } }]) assert.equal(accountBillingDeletionAllowed({ ...state, ...override }), false);
});

test('manual account deletion accepts bound active access and rejects in-flight or unverifiable purchase state', () => {
  const account = { userId: 'person', generation: 3, lastCommittedGeneration: 3, revision: 2, purchaseKeys: ['bound'] };
  const entitlement = { schemaVersion: 1, userId: 'person', revision: 2, status: 'active', store: 'apple', autoRenew: true,
    expiresAt: now + 100000, validUntil: now + 50000 };
  const state = { uid: 'person', at: now, type: 'manual', mode: 'paid', purchase: true, account, entitlement };
  assert.equal(accountBillingDeletionAllowed(state), true);
  assert.equal(accountBillingDeletionAllowed({ ...state, account: { ...account, generation: 4 } }), false);
  assert.equal(accountBillingDeletionAllowed({ ...state, entitlement: { ...entitlement, validUntil: now } }), false);
  assert.equal(accountBillingDeletionAllowed({ ...state, entitlement: { ...entitlement, appleEnvironment: 'Sandbox' } }), false);
  assert.equal(accountBillingDeletionAllowed({ ...state, acknowledgement: true }), false);
  assert.equal(accountBillingDeletionAllowed({ uid: 'person', mode: 'preview', type: 'manual', at: now }), true);
});

test('Apple account deletion revokes only a fresh Apple token for the exact Firebase-linked subject', async () => {
  const client = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const provider = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const issuer = 'https://appleid.apple.com';
  const clientId = 'com.example.synthetic';
  const iat = Math.floor(now / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${encode({ alg: 'RS256', kid: 'synthetic-apple-key' })}.${encode({ iss: issuer, aud: clientId,
    iat, exp: iat + 300, sub: 'provider-subject' })}`;
  const signature = sign('RSA-SHA256', Buffer.from(body), provider.privateKey).toString('base64url');
  const jwk = { ...provider.publicKey.export({ format: 'jwk' }), alg: 'RS256', use: 'sig', kid: 'synthetic-apple-key' };
  const paths = [];
  const revoke = createAppleAccountRevocation({ clientId, teamId: 'TEAM123456', keyId: 'TEST123456',
    privateKey: client.privateKey.export({ type: 'pkcs8', format: 'pem' }), now: () => now,
    fetchImpl: async (url, options) => {
      assert.equal(options.redirect, 'error');
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === '/auth/token') return Response.json({ id_token: `${body}.${signature}`, refresh_token: 'test-refresh' });
      if (path === '/auth/keys') return Response.json({ keys: [jwk] });
      assert.equal(options.body.get('token'), 'test-refresh');
      assert.equal(options.body.get('token_type_hint'), 'refresh_token');
      return new Response(null, { status: 200 });
    } });
  await assert.rejects(revoke('test-code', 'different-user'));
  assert.deepEqual(paths.splice(0), ['/auth/token']);
  await revoke('test-code', 'provider-subject');
  assert.deepEqual(paths, ['/auth/token', '/auth/keys', '/auth/revoke']);
});

test('Apple notification proof requires a signed, current permanent deletion for the configured audience', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const issuer = 'https://appleid.apple.com';
  const audience = 'com.example.synthetic';
  const iat = Math.floor(now / 1000);
  const event = { type: 'account-deleted', sub: 'synthetic-subject', event_time: iat - 10 };
  const claims = { iss: issuer, aud: audience, iat, jti: 'synthetic-event', events: event };
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  function signed(payload = claims, header = { alg: 'RS256', kid: 'apple-fixture' }) {
    const body = `${encode(header)}.${encode(payload)}`;
    return `${body}.${sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
  }
  let keyRequests = 0;
  const verify = createAppleAccountNotificationVerifier({ audience, now: () => now, fetchImpl: async (url, options) => {
    keyRequests++;
    assert.equal(url, `${issuer}/auth/keys`);
    assert.equal(options.redirect, 'error');
    return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'apple-fixture', alg: 'RS256', use: 'sig' }] });
  } });

  const expected = { subject: event.sub, audience, eventAt: event.event_time * 1000 };
  assert.deepEqual(await verify(signed()), expected);
  assert.deepEqual(await verify(signed({ ...claims, events: JSON.stringify({ ...event, event_time: expected.eventAt }) })), expected);
  for (const type of ['consent-revoked', 'email-enabled', 'email-disabled']) {
    assert.equal(await verify(signed({ ...claims, events: { ...event, type } })), null);
  }
  const modified = signed().split('.');
  modified[1] = encode({ ...claims, events: { ...event, sub: 'different-subject' } });
  for (const invalid of [modified.join('.'), signed({ ...claims, aud: 'different.example' }),
    signed({ ...claims, iat: iat - 86_400 }), signed({ ...claims, exp: iat }),
    signed({ ...claims, iat: iat + 1 }), signed({ ...claims, events: { ...event, event_time: iat + 1 } }),
    signed({ ...claims, events: [event] }), signed(claims, { alg: 'none', kid: 'apple-fixture' }),
    signed(claims, { alg: 'RS256', kid: 'untrusted-key' })]) {
    await assert.rejects(verify(invalid), InvalidAppleAccountNotification);
  }
  assert.equal(keyRequests, 1);
});
