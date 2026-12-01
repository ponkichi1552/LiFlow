import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

const issuer = 'https://appleid.apple.com';
const base64url = /^[A-Za-z0-9_-]+$/u;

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

export function createAppleAccountRevocation({ clientId, teamId, keyId, privateKey, fetchImpl = fetch, now = Date.now }) {
  if (!/^[A-Za-z0-9.-]{3,200}$/u.test(clientId ?? '') || !/^[A-Z0-9]{10}$/u.test(teamId ?? '') || !/^[A-Z0-9]{10}$/u.test(keyId ?? '')) {
    throw new Error('Invalid Apple revocation client configuration');
  }
  const signingKey = createPrivateKey(privateKey);
  if (signingKey.asymmetricKeyType !== 'ec' || signingKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('Invalid Apple revocation signing key');
  }
  async function request(path, form) {
    const response = await fetchImpl(issuer + path, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5000),
      ...(form && { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) }) });
    if (response.redirected || response.url && response.url !== issuer + path) throw new Error('Invalid Apple response origin');
    return response;
  }
  return async (code, subject) => {
    const iat = Math.floor(now() / 1000);
    const message = `${encode({ alg: 'ES256', kid: keyId })}.${encode({ iss: teamId, iat, exp: iat + 300, aud: issuer, sub: clientId })}`;
    const clientSecret = `${message}.${sign('sha256', Buffer.from(message), { key: signingKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
    const credentials = { client_id: clientId, client_secret: clientSecret };
    const result = await readJson(await request('/auth/token', { ...credentials, grant_type: 'authorization_code', code }));
    if (typeof result.id_token !== 'string' || result.id_token.length > 16_000 || typeof result.refresh_token !== 'string'
      || !/^[\x21-\x7e]{1,8192}$/u.test(result.refresh_token)) throw new Error('Invalid Apple token exchange');

    const parts = result.id_token.split('.');
    if (parts.length !== 3 || !base64url.test(parts[2])) throw new Error('Invalid Apple identity token');
    const header = decode(parts[0]);
    const claims = decode(parts[1]);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || claims.iss !== issuer || claims.aud !== clientId
      || !subject || claims.sub !== subject || !Number.isSafeInteger(claims.exp) || claims.exp <= iat
      || !Number.isSafeInteger(claims.iat) || claims.iat > iat + 30 || claims.iat < iat - 300) throw new Error('Invalid Apple identity claims');
    const jwks = await readJson(await request('/auth/keys'));
    const keys = jwks.keys?.filter(key => key.kid === header.kid && key.kty === 'RSA' && key.alg === 'RS256' && key.use === 'sig');
    if (keys?.length !== 1 || !verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`),
      createPublicKey({ key: keys[0], format: 'jwk' }), Buffer.from(parts[2], 'base64url'))) throw new Error('Invalid Apple identity signature');

    const response = await request('/auth/revoke', { ...credentials, token: result.refresh_token, token_type_hint: 'refresh_token' });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) throw new Error('Apple revocation failed');
  };
}
