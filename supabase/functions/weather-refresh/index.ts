import municipalities from '../../../server/appliance-care-api/src/weather/municipalities-data.json' with { type: 'json' };
import areaMapping from '../../../server/appliance-care-api/src/weather/jma-areas.json' with { type: 'json' };
import { parseDetailedMetForecast, retainMetForecastDay } from '../../../server/appliance-care-api/src/weather/forecast-details.mjs';
import type { MetForecast } from '../../../server/appliance-care-api/src/weather/forecast.d.mts';
import { retainJmaForecastDay, validJmaForecast } from '../../../server/appliance-care-api/src/weather/jma-forecast.mjs';
import type { JmaBulletin } from '../../../server/appliance-care-api/src/weather/jma-forecast.d.mts';
import { openMeteoRainExpires, validOpenMeteoRain } from '../../../server/appliance-care-api/src/weather/open-meteo-rain.mjs';
import type { OpenMeteoRain } from '../../../server/appliance-care-api/src/weather/open-meteo-rain.d.mts';
import { bulletinLinks, feedUrl, parseBulletin } from './jma.ts';

const origin = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const cronToken = Deno.env.get('LIFLOW_WEATHER_CRON_TOKEN');
const bucket = 'weather-latest';
const objectLimit = 192_000;
const supplementalObjectLimit = 2_048;
const day = 86_400_000;
const storage = `${origin}/storage/v1/object`;
const regions = new Map(municipalities.regions.map(row => [String(row[0]), { lat: Number(row[6]), lon: Number(row[7]) }]));
const offices = new Set(Object.values(areaMapping).map(value => value[0]));
// One fixed latest object per source and municipality or forecast office.
if ((regions.size + 2 * offices.size) * objectLimit + regions.size * supplementalObjectLimit > 400_000_000) throw new Error('Weather storage budget exceeded');

type MetCache = {
  schemaVersion: 1; regionId: string; revision: string; checkedAt: string; fetchedAt: string;
  expiresAt: string | null; lastModified: string | null; forecast: MetForecast;
};
const auth = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
const jsonHeaders = { ...auth, 'Content-Type': 'application/json' };
const reply = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });

async function limitedText(response: Response, maximum: number) {
  if (!response.ok || !response.body || Number(response.headers.get('Content-Length')) > maximum) {
    await response.body?.cancel();
    throw new Error('Upstream response unavailable');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maximum) throw new Error('Upstream response too large');
      parts.push(decoder.decode(value, { stream: true }));
    }
    return parts.join('') + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
}
function external(url: string | URL, headers?: HeadersInit) {
  return fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(12_000) });
}
async function database<T>(name: string, args: object): Promise<T> {
  const response = await fetch(`${origin}/rest/v1/rpc/${name}`, { method: 'POST', headers: jsonHeaders,
    body: JSON.stringify(args), signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error('Weather lease unavailable');
  return response.status === 204 ? undefined as T : response.json();
}
async function readObject<T>(path: string): Promise<T | null> {
  const response = await fetch(`${storage}/authenticated/${bucket}/${path}`, { headers: auth, signal: AbortSignal.timeout(8_000) });
  if (response.status === 404 || response.status === 400 && (await response.text()).includes('not found')) return null;
  if (!response.ok) throw new Error('Weather snapshot unavailable');
  return response.json();
}
async function writeObject(path: string, value: object, limit = objectLimit) {
  const body = JSON.stringify(value);
  if (new TextEncoder().encode(body).length > limit) throw new Error('Weather object exceeds slot allowance');
  const response = await fetch(`${storage}/${bucket}/${path}`, { method: 'POST',
    headers: { ...jsonHeaders, 'x-upsert': 'true', 'Cache-Control': 'max-age=120' },
    body, signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error('Weather snapshot write failed');
  await response.body?.cancel();
}

async function requestOpenMeteo(id: string, region: { lat: number; lon: number }) {
  const path = `open-meteo/${id}.json`;
  const previous = await readObject<OpenMeteoRain>(path);
  const stamp = Date.now();
  if (validOpenMeteoRain(previous, id) && stamp < openMeteoRainExpires(previous)) return reply(previous);
  const key = `open-meteo:${id}`;
  const lease = await database<string | null>('weather_claim', { p_region: key });
  if (!lease) return reply({ code: 'weather_pending' }, 202);
  let due = stamp + 15 * 60_000;
  try {
    const { fetchOpenMeteoRain } = await import('./open-meteo.ts');
    const value = await fetchOpenMeteoRain(id, region.lat, region.lon, stamp);
    if (!value || !validOpenMeteoRain(value, id)) return reply({ code: 'weather_unavailable' }, 503);
    await writeObject(path, value, supplementalObjectLimit);
    due = openMeteoRainExpires(value);
    return reply(value);
  } finally {
    await database('weather_finish', { p_region: key, p_lease: lease, p_due: new Date(due).toISOString() });
  }
}

async function requestMet(id: string, region: { lat: number; lon: number }) {
  const path = `met/${id}.json`;
  const previous = await readObject<MetCache>(path);
  const stamp = Date.now();
  if (previous && stamp < Math.max(Date.parse(previous.checkedAt) + day, Date.parse(previous.expiresAt ?? '') || 0)) return reply(previous);
  const lease = await database<string | null>('weather_claim', { p_region: id });
  if (!lease) return previous ? reply(previous) : reply({ code: 'weather_pending' }, 202);
  let due = stamp + 5 * 60_000;
  try {
    const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete');
    url.searchParams.set('lat', (Math.trunc(region.lat * 10000) / 10000).toFixed(4));
    url.searchParams.set('lon', (Math.trunc(region.lon * 10000) / 10000).toFixed(4));
    const response = await external(url, { 'User-Agent': 'LiFlow/1.0 (https://github.com/ponkichi1552/LiFlow)',
      Accept: 'application/json', ...(previous?.lastModified ? { 'If-Modified-Since': previous.lastModified } : {}) });
    if (response.status === 403 || response.status === 429) {
      const retry = response.headers.get('Retry-After') ?? '';
      const retryAt = /^\d+$/u.test(retry) ? stamp + 1000 * Number(retry) : Date.parse(retry);
      const blockedUntil = Math.max(stamp + 60 * 60_000, Number.isFinite(retryAt) ? retryAt : 0);
      await database('weather_pause_met', { p_due: new Date(blockedUntil).toISOString() });
      await response.body?.cancel();
      return previous ? reply(previous) : reply({ code: 'weather_pending' }, 202);
    }
    const same = response.status === 304 && previous;
    const incoming = same ? previous.forecast : parseDetailedMetForecast(JSON.parse(await limitedText(response, 512 * 1024)));
    const forecast = retainMetForecastDay(incoming, previous?.forecast, stamp);
    if (Date.parse(forecast.generatedAt) > Date.now() || previous && Date.parse(forecast.generatedAt) < Date.parse(previous.forecast.generatedAt)) {
      return previous ? reply(previous) : reply({ code: 'weather_pending' }, 202);
    }
    const expires = Date.parse(response.headers.get('Expires') ?? '');
    const modified = response.headers.get('Last-Modified');
    const checkedAt = new Date().toISOString();
    const revision = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([forecast, checkedAt]))))
      .reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), '');
    const value: MetCache = { schemaVersion: 1, regionId: id, revision, forecast, checkedAt,
      fetchedAt: same ? previous.fetchedAt : checkedAt,
      expiresAt: Number.isFinite(expires) ? new Date(expires).toISOString() : same ? previous.expiresAt : null,
      lastModified: modified && Number.isFinite(Date.parse(modified)) ? modified : same ? previous.lastModified : null };
    await writeObject(path, value);
    due = Math.max(stamp + day, Number.isFinite(expires) ? expires : 0);
    return reply(value);
  } finally {
    await database('weather_finish', { p_region: id, p_lease: lease, p_due: new Date(due).toISOString() });
  }
}

async function removeObjects(paths: string[]) {
  if (paths.length === 0) return;
  const response = await fetch(`${storage}/${bucket}`, { method: 'DELETE', headers: jsonHeaders,
    body: JSON.stringify({ prefixes: paths }), signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error('Weather storage deletion failed');
  await response.body?.cancel();
}

async function cleanup() {
  const lease = crypto.randomUUID();
  const paths = await database<string[]>('weather_prune', { p_lease: lease });
  try {
    await removeObjects(paths);
  } finally {
    await database('weather_release_prune', { p_lease: lease });
  }
}

async function refreshJma(office: string | null) {
  const atom = await limitedText(await external(feedUrl), 10_000_000);
  const links = bulletinLinks(atom, office ? new Set([office]) : offices);
  let updated = 0;
  let failures = 0;
  for (let offset = 0; offset < links.length; offset += 6) {
    const results = await Promise.allSettled(links.slice(offset, offset + 6).map(async ({ office, kind, url }) => {
      const path = `jma/${office}-${kind}.json`;
      const previous = await readObject<JmaBulletin & { url: string }>(path);
      if (previous?.url === url && (kind === 'weekly' || previous.points && previous.periods)) {
        const current = retainJmaForecastDay(previous, null, Date.now());
        if (current !== previous) await writeObject(path, current);
        return;
      }
      const value = parseBulletin(await limitedText(await external(url), 384_000), kind);
      if (!value || !validJmaForecast({ office, short: kind === 'short' ? value : null, weekly: kind === 'weekly' ? value : null })) return;
      if (value.issued > Date.now() || previous && previous.issued > value.issued) return;
      if (value.issued < Date.now() - (kind === 'short' ? day : 36 * 3_600_000)) return;
      await writeObject(path, retainJmaForecastDay({ ...value, url }, previous, Date.now()));
      updated++;
    }));
    failures += results.filter(result => result.status === 'rejected').length;
  }
  if (!office) {
    await cleanup();
  }
  return reply({ updated, failures }, failures > 0 ? 503 : 200);
}

Deno.serve(async request => {
  if (request.method !== 'POST') return reply({ code: 'method_not_allowed' }, 405);
  const url = new URL(request.url);
  try {
    if (cronToken && request.headers.get('x-weather-cron') === cronToken) {
      const office = url.searchParams.get('office');
      if (office && !offices.has(office)) return reply({ code: 'unknown_area' }, 404);
      // Only the scheduler can read the national feed or delete expired files.
      const lease = await database<string | null>('weather_claim', { p_region: '!jma' });
      if (!lease) return reply({ code: 'weather_pending' }, 202);
      try { return await refreshJma(office); }
      finally { await database('weather_finish', { p_region: '!jma', p_lease: lease, p_due: new Date().toISOString() }); }
    }
    const id = url.searchParams.get('region') ?? '';
    const region = regions.get(id);
    if (region && url.searchParams.get('source') === 'open-meteo') return await requestOpenMeteo(id, region);
    return region ? await requestMet(id, region) : reply({ code: 'unknown_region' }, 404);
  } catch {
    return reply({ code: 'weather_unavailable' }, 503);
  }
});
