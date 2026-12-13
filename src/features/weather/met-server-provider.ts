import type { WeatherLocation } from '../../domain/shared/types';
import { resolveWeatherMunicipality } from './municipality-search';
import { weatherCacheFreshness } from '../../../server/appliance-care-api/src/weather/forecast.mjs';
import { japanWeatherDayStart, retainMetForecastDay, validDetailedMetForecast } from '../../../server/appliance-care-api/src/weather/forecast-details.mjs';
import areaMapping from '../../../server/appliance-care-api/src/weather/jma-areas.json' with { type: 'json' };
import { jmaBulletins, retainJmaForecastDay, selectJmaForecast, validJmaForecast } from '../../../server/appliance-care-api/src/weather/jma-forecast.mjs';
import type { JmaForecast } from '../../../server/appliance-care-api/src/weather/jma-forecast.mjs';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { MetForecast } from '../../../server/appliance-care-api/src/weather/forecast.mjs';
import { openMeteoDetailsExpires } from '../../../server/appliance-care-api/src/weather/open-meteo-details.mjs';
import { openMeteoRainExpires, validOpenMeteoRain, type OpenMeteoRain } from '../../../server/appliance-care-api/src/weather/open-meteo-rain.mjs';

export interface RegionalWeatherCache {
  schemaVersion: 1; regionId: string; revision: string; fetchedAt: string; checkedAt: string;
  expiresAt: string | null; lastModified: string | null; forecast: MetForecast;
  jma?: JmaForecast | null;
  openMeteo?: OpenMeteoRain | null;
  metRevision?: string;
  metAvailable?: false;
}
/** Display measurements never affect the laundry planner or its persisted input signature. */
export function weatherPlanningIntervals(forecast: MetForecast) {
  return forecast.intervals.map(({ start, end, precipitationMm, precipitationProbability, symbol }) =>
    ({ start, end, precipitationMm, precipitationProbability, symbol }));
}
export function isRegionalWeatherCache(value: unknown, regionId: string): value is RegionalWeatherCache {
  if (!value || typeof value !== 'object') return false;
  const row = value as RegionalWeatherCache;
  return row.schemaVersion === 1 && row.regionId === regionId && /^[a-f0-9]{64}$/u.test(row.revision)
    && typeof row.fetchedAt === 'string' && Number.isFinite(Date.parse(row.fetchedAt))
    && typeof row.checkedAt === 'string' && Number.isFinite(Date.parse(row.checkedAt))
    && (row.expiresAt === null || typeof row.expiresAt === 'string' && Number.isFinite(Date.parse(row.expiresAt)))
    && (row.lastModified === null || typeof row.lastModified === 'string' && row.lastModified.length <= 100 && Number.isFinite(Date.parse(row.lastModified)))
    && (row.jma == null || validJmaForecast(row.jma))
    && (row.openMeteo == null || validOpenMeteoRain(row.openMeteo, regionId))
    && (row.metRevision === undefined || /^[a-f0-9]{64}$/u.test(row.metRevision))
    && (row.metAvailable === false
      ? Boolean(row.jma || row.openMeteo) && row.forecast?.transformVersion === 1 && Array.isArray(row.forecast.intervals)
        && row.forecast.intervals.length === 0 && Number.isFinite(Date.parse(row.forecast.generatedAt))
      : row.metAvailable === undefined && validDetailedMetForecast(row.forecast));
}
function copyCache(value: RegionalWeatherCache | null): RegionalWeatherCache | null {
  return value ? { schemaVersion: 1, regionId: value.regionId, revision: value.revision, fetchedAt: value.fetchedAt, checkedAt: value.checkedAt,
    expiresAt: value.expiresAt, lastModified: value.lastModified,
    ...(value.jma ? { jma: JSON.parse(JSON.stringify(value.jma)) as JmaForecast } : {}),
    ...(value.openMeteo ? { openMeteo: JSON.parse(JSON.stringify(value.openMeteo)) as OpenMeteoRain } : {}),
    ...(value.metRevision ? { metRevision: value.metRevision } : {}),
    ...(value.metAvailable === false ? { metAvailable: false } : {}), forecast: { transformVersion: value.forecast.transformVersion,
      generatedAt: value.forecast.generatedAt, from: value.forecast.from, through: value.forecast.through,
      intervals: value.forecast.intervals.map(row => ({ start: row.start, end: row.end, precipitationMm: row.precipitationMm,
        precipitationProbability: row.precipitationProbability, symbol: row.symbol, ...(row.details ? { details: { ...row.details } } : {}) })),
      ...(value.forecast.points ? { points: value.forecast.points.map(row => ({ time: row.time, details: { ...row.details } })) } : {}) } } : null;
}
function newestCache(a: RegionalWeatherCache | null, b: RegionalWeatherCache | null) {
  return copyCache(!a || b && Date.parse(b.checkedAt) > Date.parse(a.checkedAt) ? b : a);
}
const MAX_FORECAST_BYTES = 512 * 1024;
async function forecastJson(response: Response, signal: AbortSignal): Promise<unknown> {
  // Streaming is optional on native Fetch implementations. The text fallback
  // still enforces the actual UTF-8 payload limit before parsing JSON.
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (signal.aborted || text.length > MAX_FORECAST_BYTES || new TextEncoder().encode(text).length > MAX_FORECAST_BYTES) throw new Error('Forecast body too large or expired');
    return JSON.parse(text);
  }
  const parts: Uint8Array[] = []; let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw new Error('Forecast expired');
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_FORECAST_BYTES) throw new Error('Forecast body too large');
      parts.push(value);
    }
    const body = new Uint8Array(bytes); let offset = 0;
    for (const part of parts) { body.set(part, offset); offset += part.byteLength; }
    return JSON.parse(new TextDecoder().decode(body));
  } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
}
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
interface ProviderOptions { baseUrl?: string; supabaseUrl?: string; fetcher?: FetchLike; now?: () => number; timeoutMs?: number }
const GOOGLE_WEATHER_HOST = /(^|\.)(run\.app|cloudfunctions\.net|appspot\.com|cloud\.goog|googleapis\.com|firebaseapp\.com|web\.app|googleusercontent\.com)\.?$/iu;

async function fetchSelfHostedWeather(url: string, init: RequestInit): Promise<Response> {
  const certificate = process.env.EXPO_PUBLIC_WEATHER_SELF_HOST_TLS_CERT?.trim();
  if (!certificate) return (await import('expo/fetch')).fetch(url, init);
  const { requireOptionalNativeModule } = await import('expo');
  const transport = requireOptionalNativeModule<{
    get(address: string, certificate: string, etag: string | null): Promise<{ status: number; body?: string }>;
  }>('LiFlowWeatherTransport');
  if (!transport || init.signal?.aborted) throw new Error('Self-hosted weather transport unavailable');
  const response = await transport.get(url, certificate, new Headers(init.headers).get('If-None-Match'));
  return new Response(response.body ?? null, { status: response.status });
}

const jmaAreas = areaMapping as Record<string, readonly string[]>;
const DAY = 86_400_000;

function hasRain(value: OpenMeteoRain, at: number) {
  return value.checked <= at && openMeteoRainExpires(value) > at && value.values.some(sample => sample !== null);
}

function hasDetails(value: OpenMeteoRain, at: number) {
  return value.details && value.details.checked <= at && openMeteoDetailsExpires(value.details) > at;
}

export function weatherDisplaySources(cache: RegionalWeatherCache, now: number) {
  const met = cache.metAvailable !== false && weatherCacheFreshness(cache, now).display ? cache.forecast : null;
  const { short, weekly } = jmaBulletins(cache.jma, now);
  const openMeteo = cache.openMeteo && hasRain(cache.openMeteo, now) ? cache.openMeteo : null;
  const detail = cache.openMeteo?.details;
  const openMeteoDetails = detail && detail.checked <= now && openMeteoDetailsExpires(detail) > now ? detail : null;
  const expires = Math.min(
    met ? Math.min(Date.parse(cache.checkedAt), Date.parse(met.generatedAt)) + 3 * DAY + 1 : Infinity,
    short ? short.issued + DAY + 1 : Infinity,
    weekly ? weekly.issued + 1.5 * DAY + 1 : Infinity,
    openMeteo ? openMeteoRainExpires(openMeteo) : Infinity,
    openMeteoDetails ? openMeteoDetailsExpires(openMeteoDetails) : Infinity,
  );
  return { met, short, weekly, openMeteo, openMeteoDetails, expires };
}

// Rain and hourly measurements are refreshed independently even when a single object carries both.
function mergeSupplement(saved: OpenMeteoRain | null, incoming: OpenMeteoRain, at: number) {
  if (!saved) return incoming;
  const newer = (next: { issued: number; checked: number }, prior: typeof next) =>
    next.issued > prior.issued || next.issued === prior.issued && next.checked >= prior.checked;
  const rain = hasRain(incoming, at) && (!hasRain(saved, at) || newer(incoming, saved)) ? incoming : saved;
  const details = incoming.details && hasDetails(incoming, at)
    && (!saved.details || !hasDetails(saved, at) || newer(incoming.details, saved.details)) ? incoming.details : saved.details;
  return details && rain.details !== details ? { ...rain, details } : rain;
}

function selectMet(incoming: RegionalWeatherCache | null, saved: RegionalWeatherCache | null, at: number) {
  if (!incoming || incoming.metAvailable === false || !weatherCacheFreshness(incoming, at).display) return saved;
  if (!saved || saved.metAvailable === false || !weatherCacheFreshness(saved, at).display) return incoming;
  const generated = Date.parse(incoming.forecast.generatedAt) - Date.parse(saved.forecast.generatedAt);
  return generated < 0 || generated === 0 && Date.parse(incoming.checkedAt) < Date.parse(saved.checkedAt) ? saved : incoming;
}

function mergeJma(office: string, next: Pick<JmaForecast, 'short' | 'weekly'>, saved: RegionalWeatherCache | null, at: number) {
  const latest = (key: 'short' | 'weekly') => {
    const incoming = next[key];
    const previous = saved?.jma?.[key];
    if (incoming && incoming.issued <= at && (!previous || previous.issued > at || incoming.issued >= previous.issued)) {
      return retainJmaForecastDay(incoming, previous, at);
    }
    return previous ? retainJmaForecastDay(previous, null, at) : null;
  };
  const short = latest('short');
  const weekly = latest('weekly');
  return short || weekly ? { office, short, weekly } : null;
}

function regionalForecast(regionId: string, met: RegionalWeatherCache | null, jma: JmaForecast | null, openMeteo: OpenMeteoRain | null,
  saved: RegionalWeatherCache | null, at: number): RegionalWeatherCache | null {
  if (!met || met.metAvailable === false || !weatherCacheFreshness(met, at).display) {
    const current = jmaBulletins(jma, at);
    const issued = Math.max(current.short?.issued ?? 0, current.weekly?.issued ?? 0,
      openMeteo && hasRain(openMeteo, at) ? openMeteo.issued : 0,
      openMeteo?.details && hasDetails(openMeteo, at) ? openMeteo.details.issued : 0);
    if (!issued) return saved;
    const stamp = new Date(issued).toISOString();
    const revision = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([jma, openMeteo]))));
    return { schemaVersion: 1, regionId, revision, checkedAt: stamp, fetchedAt: stamp,
      expiresAt: null, lastModified: null, metAvailable: false, jma, openMeteo,
      forecast: { transformVersion: 1, generatedAt: stamp, from: stamp,
        through: new Date(issued + 8 * DAY).toISOString(), intervals: [] } };
  }
  const metRevision = met.metRevision ?? met.revision;
  const forecast = retainMetForecastDay(met.forecast, saved?.forecast, at);
  const revision = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([metRevision, jma, openMeteo, forecast.from]))));
  return { ...met, forecast, jma, openMeteo, metRevision, revision };
}

/** Another refresh may have committed a newer bulletin while this response was in flight. */
export function mergeRegionalWeather(value: RegionalWeatherCache, saved: RegionalWeatherCache, at: number) {
  if (value.regionId !== saved.regionId) return saved;
  const jma = value.jma ? mergeJma(value.jma.office, value.jma, saved, at) : saved.jma ?? null;
  const supplement = value.openMeteo ? mergeSupplement(saved.openMeteo ?? null, value.openMeteo, at) : saved.openMeteo ?? null;
  return regionalForecast(saved.regionId, selectMet(value, saved, at), jma, supplement, saved, at) ?? saved;
}

function officialRainHasGap(forecast: JmaForecast | null, now: number) {
  const { short, weekly } = jmaBulletins(forecast, now);
  const today = japanWeatherDayStart(now);
  const periods = [...short?.rain ?? [], ...weekly?.rain ?? []];
  return [0, 1, 2, 3, 4, 5, 6].some(offset => {
    const from = today + offset * DAY;
    return !periods.some(row => row.start >= from && row.start < from + DAY && row.end > now);
  });
}

export function supabaseWeatherUrl() {
  return process.env.EXPO_PUBLIC_WEATHER_SUPABASE_URL?.trim();
}

export class MetServerForecastProvider {
  private readonly pending = new Map<string, Promise<RegionalWeatherCache | null>>();
  private readonly attempts = new Map<string, { at: number; retryAt: number; value: RegionalWeatherCache | null }>();
  private readonly options: ProviderOptions;
  constructor(options: ProviderOptions = {}) { this.options = options; }
  /** Called by the existing lifecycle refresh, never by a display/cache read. */
  async refresh(location: WeatherLocation, cached: RegionalWeatherCache | null, includeDetails = false): Promise<RegionalWeatherCache | null> {
    const region = resolveWeatherMunicipality(location); if (!region) return null;
    const saved = cached && isRegionalWeatherCache(cached, region.id) ? copyCache(cached) : null;
    const now = this.options.now?.() ?? Date.now();
    const supabase = this.options.supabaseUrl ?? (this.options.baseUrl === undefined ? supabaseWeatherUrl() : undefined);
    const configured = supabase ?? this.options.baseUrl ?? process.env.EXPO_PUBLIC_WEATHER_SELF_HOST_URL;
    let base: URL;
    try { base = new URL(configured?.trim() ?? ''); } catch { return saved; }
    if (base.protocol !== 'https:' || GOOGLE_WEATHER_HOST.test(base.hostname) || base.username || base.password || base.search || base.hash) return saved;
    if (supabase && (!/^[a-z0-9]{20}\.supabase\.co$/u.test(base.hostname) || base.port || base.pathname !== '/')) return saved;
    const key = `${base.href}:${region.id}:${includeDetails ? 'details' : 'summary'}`;
    const prior = this.attempts.get(key);
    const reuse = (value: RegionalWeatherCache | null) => {
      if (!supabase || !saved || !value || saved.revision === value.revision) return newestCache(value, saved);
      return copyCache(mergeRegionalWeather(value, saved, this.options.now?.() ?? Date.now()));
    };
    if (prior && now >= prior.at && now < prior.retryAt) return reuse(prior.value);
    const existing = this.pending.get(key); if (existing) return reuse(await existing);
    const endpoint = new URL(base);
    endpoint.pathname = `${base.pathname.replace(/\/+$/u, '')}/v1/weather/regions/${region.id}`;
    const fetching = supabase ? this.requestSupabase(base, region, saved, now, includeDetails) : this.request(endpoint.href, region.id, saved);
    const request = fetching.then(value => {
      const stamp = this.options.now?.() ?? Date.now();
      const sources = supabase && value ? weatherDisplaySources(value, stamp) : null;
      const ready = value && weatherCacheFreshness(value, stamp).placement
        && (!supabase || !includeDetails || sources?.openMeteoDetails);
      const retryAt = Math.min(stamp + (ready ? 15 * 60_000 : 60_000), sources?.expires ?? Infinity);
      this.attempts.set(key, { at: stamp, retryAt, value });
      if (this.attempts.size > 8) this.attempts.delete(this.attempts.keys().next().value!);
      return value;
    }).finally(() => { if (this.pending.get(key) === request) this.pending.delete(key); });
    this.pending.set(key, request); return copyCache(await request);
  }
  private async requestSupabase(base: URL, region: { id: string; name: string }, cached: RegionalWeatherCache | null, now: number, includeDetails: boolean) {
    const controller = new AbortController();
    const fetchJson = async (path: string, method: string): Promise<unknown> => {
      const url = new URL(path, base).href;
      try {
        const fetcher = this.options.fetcher ?? (await import('expo/fetch')).fetch;
        if (controller.signal.aborted) return null;
        const response = await fetcher(url, { method, signal: controller.signal, redirect: 'error', headers: { Accept: 'application/json' } });
        if (controller.signal.aborted || response.status !== 200 || response.redirected || response.url && response.url !== url
          || Number(response.headers.get('content-length')) > MAX_FORECAST_BYTES) return null;
        return await forecastJson(response, controller.signal);
      } catch { return null; }
    };
    // A single deadline bounds the batch. An unresponsive transport loses only its own feed.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>(resolve => { timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, this.options.timeoutMs ?? 15_000); });
    const getJson = (path: string, method = 'GET') => controller.signal.aborted
      ? null : Promise.race([fetchJson(path, method), deadline]);
    const prefix = '/storage/v1/object/public/weather-latest';
    const [office, area] = jmaAreas[region.id] ?? [];
    const clock = () => this.options.now?.() ?? Date.now();
    const refreshMet = async () => {
      if (cached?.metRevision && cached.metAvailable !== false && now < Date.parse(cached.checkedAt) + DAY && weatherCacheFreshness(cached, now).display) return cached;
      const snapshot = await getJson(`${prefix}/met/${region.id}.json`);
      const at = clock();
      const met = isRegionalWeatherCache(snapshot, region.id) ? selectMet(snapshot, cached, at) : cached;
      if (met && met.metAvailable !== false && at < Date.parse(met.checkedAt) + DAY && weatherCacheFreshness(met, at).display) return met;
      const refreshed = await getJson(`/functions/v1/weather-refresh?region=${encodeURIComponent(region.id)}`, 'POST');
      return isRegionalWeatherCache(refreshed, region.id) ? selectMet(refreshed, met, clock()) : met;
    };
    const refreshDisplay = async () => {
      let openMeteo = cached?.openMeteo ?? null;
      const snapshotPath = `${prefix}/open-meteo/${region.id}.json`;
      // Detail always needs hourly readings. Only summary rain depends on the official bulletins.
      const detailsNeeded = includeDetails && (!openMeteo || !hasDetails(openMeteo, now));
      const [short, weekly, supplement] = await Promise.all([
        office ? getJson(`${prefix}/jma/${office}-short.json`) : null,
        office ? getJson(`${prefix}/jma/${office}-weekly.json`) : null,
        detailsNeeded ? getJson(snapshotPath) : null,
      ]);
      const at = clock();
      const jma = mergeJma(office, {
        short: selectJmaForecast({ office, short, weekly: null }, office, area, region.name)?.short ?? null,
        weekly: selectJmaForecast({ office, short: null, weekly }, office, area, region.name)?.weekly ?? null,
      }, cached, at);
      const wantsRain = officialRainHasGap(jma, at);
      const sufficient = (value: OpenMeteoRain | null, stamp = clock()) =>
        value && (!wantsRain || hasRain(value, stamp)) && (!includeDetails || hasDetails(value, stamp));
      const adopt = (value: unknown) => {
        if (validOpenMeteoRain(value, region.id)) openMeteo = mergeSupplement(openMeteo, value, clock());
      };
      if (detailsNeeded) adopt(supplement);
      else if ((wantsRain || includeDetails) && !sufficient(openMeteo)) adopt(await getJson(snapshotPath));
      if ((wantsRain || includeDetails) && !sufficient(openMeteo)) {
        const query = new URLSearchParams({ region: region.id, source: 'open-meteo' });
        if (includeDetails && (!openMeteo || !hasDetails(openMeteo, clock()))) query.set('details', '1');
        if (!wantsRain) query.set('rain', '0');
        adopt(await getJson(`/functions/v1/weather-refresh?${query}`, 'POST'));
      }
      return { jma, openMeteo };
    };
    try {
      const [met, { jma, openMeteo }] = await Promise.all([refreshMet(), refreshDisplay()]);
      if (met === cached && !jma && !openMeteo) return cached;
      return regionalForecast(region.id, met, jma, openMeteo, cached, clock());
    } catch { return cached; }
    finally { clearTimeout(timer); }
  }
  private async request(url: string, regionId: string, cached: RegionalWeatherCache | null) {
    const controller = new AbortController();
    const work = (async () => {
      const response = await (this.options.fetcher ?? fetchSelfHostedWeather)(url, { signal: controller.signal, redirect: 'error',
        headers: { Accept: 'application/json', ...(cached ? { 'If-None-Match': `"${cached.revision}"` } : {}) } });
      if (controller.signal.aborted || response.redirected || (response.url && response.url !== url)) return cached;
      if (response.status === 304) return cached;
      if (response.status !== 200 || Number(response.headers.get('content-length') ?? 0) > MAX_FORECAST_BYTES) return cached;
      const value: unknown = await forecastJson(response, controller.signal);
      if (controller.signal.aborted || !isRegionalWeatherCache(value, regionId)) return cached;
      return newestCache(value, cached);
    })();
    return this.withDeadline(work, controller, cached);
  }
  private async withDeadline(work: Promise<RegionalWeatherCache | null>, controller: AbortController, cached: RegionalWeatherCache | null) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<RegionalWeatherCache | null>(resolve => { timer = setTimeout(() => {
      controller.abort();
      resolve(cached);
    }, this.options.timeoutMs ?? 15_000); });
    try { return await Promise.race([work.catch(() => cached), deadline]); }
    finally { clearTimeout(timer); }
  }
}
export { weatherCacheFreshness };
