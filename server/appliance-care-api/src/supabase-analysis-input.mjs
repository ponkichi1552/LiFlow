import { randomUUID } from 'node:crypto';
import { ANALYSIS_TIMEOUT_MS } from './analysis-delivery-contract.mjs';
import { MAX_MANUAL_UPLOAD_BYTES, MIN_MANUAL_UPLOAD_BYTES } from './manual-upload-contract.mjs';
import { PublicApiError } from './public-access.mjs';

const bucket = 'manual-analysis-inputs';
const objectName = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.bin$/u;
const stagingWindowMs = 120_000;
export const analysisInputRetentionMs = ANALYSIS_TIMEOUT_MS + stagingWindowMs + 300_000;
const unavailable = () => new PublicApiError(503, 'TEMPORARY_NETWORK_ERROR', '説明書を一時保存できませんでした。しばらくしてからお試しください。');

export function createSupabaseAnalysisInputStore(env = process.env, fetchImpl = fetch) {
  const { APPLIANCE_CARE_INPUT_SUPABASE_URL: url, APPLIANCE_CARE_INPUT_SUPABASE_SECRET: secret } = env;
  if (!url && !secret) return undefined;
  if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co\/?$/u.test(url ?? '') || !/^sb_secret_[A-Za-z0-9_-]+$/u.test(secret ?? '')) {
    throw new Error('Invalid private analysis storage configuration');
  }
  const endpoint = new URL('/storage/v1/object/', url).href;
  const headers = { apikey: secret };

  async function request(path, options) {
    try {
      return await fetchImpl(endpoint + path, { ...options, headers: { ...headers, ...options?.headers },
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20_000) });
    } catch { throw unavailable(); }
  }

  async function remove(names) {
    if (!names.length) return;
    if (!names.every(name => typeof name === 'string' && objectName.test(name))) throw new Error('Invalid analysis input object');
    const response = await request(bucket, { method: 'DELETE', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefixes: names }) });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) throw unavailable();
  }

  return {
    identity: endpoint + bucket,
    async put(bytes) {
      if (!Buffer.isBuffer(bytes) || bytes.length < MIN_MANUAL_UPLOAD_BYTES || bytes.length > MAX_MANUAL_UPLOAD_BYTES) throw unavailable();
      const name = randomUUID() + '.bin';
      const response = await request(`${bucket}/${name}`, { method: 'POST', body: bytes,
        headers: { 'content-type': 'application/octet-stream', 'cache-control': 'max-age=0', 'x-upsert': 'false' } });
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok) throw unavailable();
      return name;
    },
    async read(name, bytes) {
      if (typeof name !== 'string' || !objectName.test(name) || !Number.isSafeInteger(bytes)
        || bytes < MIN_MANUAL_UPLOAD_BYTES || bytes > MAX_MANUAL_UPLOAD_BYTES) throw new Error('Invalid analysis input object');
      const response = await request(`authenticated/${bucket}/${name}`);
      const length = response.headers.get('content-length');
      if (!response.ok || length !== null && Number(length) !== bytes) {
        await response.body?.cancel().catch(() => undefined);
        throw unavailable();
      }
      const input = Buffer.from(await response.arrayBuffer());
      if (input.length !== bytes) throw unavailable();
      return input;
    },
    remove: name => remove([name]),
    async prune(now) {
      const response = await request('list/' + bucket, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prefix: '', sortBy: { column: 'created_at', order: 'asc' }, limit: 100 }) });
      if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw unavailable(); }
      const rows = await response.json();
      if (!Array.isArray(rows)) throw unavailable();
      const expired = rows.filter(row => objectName.test(row?.name ?? '')
        && Date.parse(row.created_at) < now - analysisInputRetentionMs).map(row => row.name);
      await remove(expired);
      return expired.length;
    },
  };
}

export function analysisInputStagingExpiresAt(at) { return at + stagingWindowMs; }
