import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

const issuer = 'https://appleid.apple.com';
const base64url = /^[A-Za-z0-9_-]+$/u;
const clientIdPattern = /^[A-Za-z0-9.-]{3,200}$/u;
const maxTokenLength = 16_000;

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function decode(value) {
  if (!base64url.test(value)) throw new Error('Invalid Apple token encoding');
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

async function readJson(response) {
  if (!response.ok || !response.body) throw new Error('Apple request failed');
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 64_000) throw new Error('Invalid Apple response size');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function appleRequest(fetchImpl, path, form) {
  const response = await fetchImpl(issuer + path, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5000),
    ...(form && { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) }) });
  if (response.redirected || response.url && response.url !== issuer + path) throw new Error('Invalid Apple response origin');
  return response;
}

function parseAppleToken(token) {
  if (typeof token !== 'string' || token.length > maxTokenLength) throw new Error('Invalid Apple token');
  const parts = token.split('.');
  if (parts.length !== 3 || !base64url.test(parts[2])) throw new Error('Invalid Apple token');
  const header = decode(parts[0]);
  const claims = decode(parts[1]);
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/u.test(header.kid)
    || header.crit !== undefined || claims?.iss !== issuer) throw new Error('Invalid Apple token');
  return { parts, header, claims };
}

async function appleKeys(fetchImpl) {
  const { keys } = await readJson(await appleRequest(fetchImpl, '/auth/keys'));
  if (!Array.isArray(keys) || !keys.length) throw new Error('Invalid Apple key set');
  return keys;
}

function verifyAppleSignature({ parts, header }, keys) {
  const matching = keys.filter(key => key.kid === header.kid && key.kty === 'RSA' && key.alg === 'RS256' && key.use === 'sig');
  return matching.length === 1 && verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`),
    createPublicKey({ key: matching[0], format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
}

export function createAppleAccountRevocation({ clientId, teamId, keyId, privateKey, fetchImpl = fetch, now = Date.now }) {
  if (!clientIdPattern.test(clientId ?? '') || !/^[A-Z0-9]{10}$/u.test(teamId ?? '') || !/^[A-Z0-9]{10}$/u.test(keyId ?? '')) {
    throw new Error('Invalid Apple revocation client configuration');
  }
  const signingKey = createPrivateKey(privateKey);
  if (signingKey.asymmetricKeyType !== 'ec' || signingKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('Invalid Apple revocation signing key');
  }
  return async (code, subject) => {
    const iat = Math.floor(now() / 1000);
    const message = `${encode({ alg: 'ES256', kid: keyId })}.${encode({ iss: teamId, iat, exp: iat + 300, aud: issuer, sub: clientId })}`;
    const clientSecret = `${message}.${sign('sha256', Buffer.from(message), { key: signingKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
    const credentials = { client_id: clientId, client_secret: clientSecret };
    const result = await readJson(await appleRequest(fetchImpl, '/auth/token', { ...credentials, grant_type: 'authorization_code', code }));
    if (typeof result.refresh_token !== 'string'
      || !/^[\x21-\x7e]{1,8192}$/u.test(result.refresh_token)) throw new Error('Invalid Apple token exchange');

    const token = parseAppleToken(result.id_token);
    const { claims } = token;
    if (claims.aud !== clientId
      || !subject || claims.sub !== subject || !Number.isSafeInteger(claims.exp) || claims.exp <= iat
      || !Number.isSafeInteger(claims.iat) || claims.iat > iat + 30 || claims.iat < iat - 300) throw new Error('Invalid Apple identity claims');
    if (!verifyAppleSignature(token, await appleKeys(fetchImpl))) throw new Error('Invalid Apple identity signature');

    const response = await appleRequest(fetchImpl, '/auth/revoke', { ...credentials, token: result.refresh_token, token_type_hint: 'refresh_token' });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) throw new Error('Apple revocation failed');
  };
}

export class InvalidAppleAccountNotification extends Error {}

export function createAppleAccountNotificationVerifier({ audience, fetchImpl = fetch, now = Date.now }) {
  if (typeof audience !== 'string' || !clientIdPattern.test(audience)) throw new Error('Invalid Apple account notification audience');
  let cachedKeys;
  let cachedUntil = 0;
  let inFlight;

  async function currentKeys(at) {
    if (cachedUntil > at) return cachedKeys;
    inFlight ??= appleKeys(fetchImpl).then(keys => {
      cachedKeys = keys;
      cachedUntil = now() + 60_000;
      return keys;
    }).finally(() => { inFlight = undefined; });
    return inFlight;
  }

  return async payload => {
    const at = now();
    let token;
    let event;
    let eventAt;
    try {
      token = parseAppleToken(payload);
      const { aud, iat, exp, jti, events } = token.claims;
      const issuedAt = Math.floor(at / 1000);
      if (aud !== audience || !Number.isSafeInteger(iat) || iat > issuedAt || iat <= issuedAt - 86_400
        || exp !== undefined && (!Number.isSafeInteger(exp) || exp <= issuedAt)
        || typeof jti !== 'string' || !/^[\x21-\x7e]{1,255}$/u.test(jti)) throw new Error();
      // Apple notifications use an object or a JSON-encoded object and report Unix time.
      event = typeof events === 'string' ? JSON.parse(events) : events;
      if (!event || Array.isArray(event) || typeof event.type !== 'string' || typeof event.sub !== 'string'
        || !/^[\x21-\x7e]{1,255}$/u.test(event.sub) || !Number.isSafeInteger(event.event_time) || event.event_time <= 0) throw new Error();
      eventAt = event.event_time >= 1e12 ? event.event_time : event.event_time * 1000;
      if (eventAt > at || eventAt >= (iat + 1) * 1000) throw new Error();
    } catch {
      throw new InvalidAppleAccountNotification();
    }
    if (!verifyAppleSignature(token, await currentKeys(at))) throw new InvalidAppleAccountNotification();

    // Revoking app consent can be followed by fresh authorization. Permanent Apple Account
    // deletion makes the Apple user identifier itself invalid.
    return event.type === 'account-deleted' ? { subject: event.sub, eventAt, audience } : null;
  };
}
