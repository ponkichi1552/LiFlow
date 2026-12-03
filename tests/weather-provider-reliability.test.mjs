import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { parseMetForecast } from '../server/appliance-care-api/src/weather/forecast.mjs';
import { weatherCacheRevision } from '../server/appliance-care-api/src/weather/regional-store.mjs';
const data = JSON.parse(readFileSync(new URL('../server/appliance-care-api/src/weather/municipalities-data.json', import.meta.url), 'utf8'));
const { MetServerForecastProvider } = await import('../src/features/weather/met-server-provider.ts');
const { searchJapaneseMunicipalities, municipalityWeatherLocation, municipalityById } = await import('../src/features/weather/municipality-search.ts');
const start = Date.parse('2026-11-05T00:00:00Z');
const location = municipalityWeatherLocation(searchJapaneseMunicipalities('横浜市')[0], '横浜市');
function cache(regionId, checkedAt) {
  const forecast = parseMetForecast({ properties: { meta: { updated_at: new Date(start).toISOString() }, timeseries: [{ time: new Date(start).toISOString(),
    data: { next_1_hours: { summary: { symbol_code: 'clearsky_day' }, details: { precipitation_amount: 0 } } } }] } });
  const value = { schemaVersion: 1, regionId, checkedAt: new Date(checkedAt).toISOString(), fetchedAt: new Date(checkedAt).toISOString(), expiresAt: null, lastModified: null, forecast };
  return { ...value, revision: weatherCacheRevision(value) };
}
test('weather only uses an explicit self-hosted HTTPS URL and refuses Google endpoints and redirects', async (t) => {
  const weatherUrl = 'EXPO_PUBLIC_WEATHER_SELF_HOST_URL';
  const legacyUrl = 'EXPO_PUBLIC_WEATHER_API_URL';
  const applianceUrl = 'EXPO_PUBLIC_APPLIANCE_CARE_API_URL';
  for (const name of [weatherUrl, legacyUrl, applianceUrl]) {
    const value = process.env[name];
    t.after(() => { if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  }
  delete process.env[weatherUrl];
  process.env[legacyUrl] = 'https://weather-test.run.app';
  process.env[applianceUrl] = 'https://appliance-test.example';
  const old = cache(location.municipalityId, start - 60_000);
  const fresh = cache(location.municipalityId, start);
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, redirect: init.redirect });
    return new Response(JSON.stringify(fresh));
  };
  assert.deepEqual(await new MetServerForecastProvider({ fetcher }).refresh(location, old), old);
  for (const host of ['weather-test.run.app.', 'weather.cloudfunctions.net', 'weather.appspot.com', 'backend.googleapis.com']) {
    assert.deepEqual(await new MetServerForecastProvider({ baseUrl: `https://${host}`, fetcher }).refresh(location, old), old);
  }
  assert.equal(calls.length, 0);

  process.env[weatherUrl] = 'https://weather.liflow.invalid';
  assert.deepEqual(await new MetServerForecastProvider({ fetcher }).refresh(location, old), fresh);
  assert.deepEqual(calls, [{ url: `https://weather.liflow.invalid/v1/weather/regions/${location.municipalityId}`, redirect: 'error' }]);
  const redirected = new Response(JSON.stringify(fresh));
  Object.defineProperty(redirected, 'redirected', { value: true });
  const provider = new MetServerForecastProvider({ fetcher: async () => redirected });
  assert.deepEqual(await provider.refresh(location, old), old);
});
test('a forecast path stays on the configured server and an older response keeps the saved forecast', async () => {
  const saved = cache(location.municipalityId, start);
  const older = cache(location.municipalityId, start - 60_000);
  let endpoint;
  const provider = new MetServerForecastProvider({ baseUrl: 'https://weather.liflow.invalid//gateway',
    fetcher: async url => {
      endpoint = new URL(url);
      return new Response(JSON.stringify(older));
    } });
  assert.deepEqual(await provider.refresh(location, saved), saved);
  assert.equal(endpoint.origin, 'https://weather.liflow.invalid');
  assert.equal(endpoint.pathname, `//gateway/v1/weather/regions/${location.municipalityId}`);
});
test('forecast throttling and joined reads retain a newer durable forecast instead of returning an older attempt cache',async()=>{
  let stamp=start;let resolve;let calls=0;
  const old=cache(location.municipalityId,start-37*3_600_000);const newer=cache(location.municipalityId,start);
  const provider=new MetServerForecastProvider({baseUrl:'https://weather.liflow.invalid',now:()=>stamp,
    fetcher:()=>{calls++;return new Promise(done=>{resolve=done;});}});
  const first=provider.refresh(location,old);await Promise.resolve();
  const joined=provider.refresh(location,newer);resolve(new Response(null,{status:304}));
  assert.deepEqual(await first,old);
  assert.deepEqual(await joined,newer,'a parallel lifecycle already saved a newer valid forecast');
  stamp++;assert.deepEqual(await provider.refresh(location,newer),newer);assert.equal(calls,1);
});
test('a stalled Supabase weather read returns the saved forecast on deadline and the next refresh recovers', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
  for (const phase of ['headers', 'body']) {
    const saved = cache(location.municipalityId, start - 60_000);
    const fresh = cache(location.municipalityId, start);
    const called = [];
    let release;
    let recovery = false;
    const provider = new MetServerForecastProvider({ supabaseUrl: 'https://abcdefghijklmnopqrst.supabase.co',
      fetcher: async (url, init) => {
        called.push([new URL(url).pathname, init.method]);
        if (!url.includes('/met/')) return new Response(null, { status: 404 });
        if (recovery) return Response.json(fresh);
        const delayed = new Promise(done => { release = done; });
        return phase === 'headers' ? delayed : { status: 200, headers: new Headers(), text: () => delayed };
      } });
    let delivered;
    const first = provider.refresh(location, saved).then(value => { delivered = value; });
    await new Promise(setImmediate);
    assert.equal(typeof release, 'function');
    t.mock.timers.tick(15_000);
    await new Promise(setImmediate);
    const onDeadline = delivered;
    const beforeLateResponse = called.length;
    release(phase === 'headers' ? Response.json(fresh) : JSON.stringify(fresh));
    await first;
    await new Promise(setImmediate);
    assert.deepEqual(onDeadline, saved, phase);
    assert.equal(called.length, beforeLateResponse, 'a late result must not start a refresh POST');
    recovery = true;
    t.mock.timers.tick(15 * 60_000);
    const next = await provider.refresh(location, saved);
    assert.equal(next.checkedAt, fresh.checkedAt);
    assert.equal(called.filter(([path]) => path.includes('/met/')).length, 2);
  }
});

test('a regional forecast body cannot bypass its byte limit by omitting or understating Content-Length',async()=>{
  const old=cache(location.municipalityId,start-1000);const incoming={...cache(location.municipalityId,start),extra:'x'.repeat(513*1024)};
  for(const headers of [{},{'content-length':'1'}]){
    const provider=new MetServerForecastProvider({baseUrl:'https://weather.liflow.invalid',now:()=>start,
      fetcher:async()=>new Response(JSON.stringify(incoming),{headers})});
    assert.deepEqual(await provider.refresh(location,old),old,'oversized untrusted HTTP data is not accepted as a new forecast');
  }
});
test('forecast caching expires at the boundary and invalidates data from a clock rollback', async () => {
  let clock = start; let calls = 0;
  const provider = new MetServerForecastProvider({ baseUrl: 'https://weather.liflow.invalid', now: () => clock,
    fetcher: async () => { calls++; return new Response(JSON.stringify(cache(location.municipalityId, clock))); } });
  await provider.refresh(location, null); clock += 15 * 60_000 - 1; await provider.refresh(location, null); assert.equal(calls, 1);
  clock++; await provider.refresh(location, null); assert.equal(calls, 2);
  clock -= 1000; await provider.refresh(location, null); assert.equal(calls, 3);
});
test('changing locations bounds retained public forecast keys instead of retaining every past search', async () => {
  let clock = start; let calls = 0;
  const provider = new MetServerForecastProvider({ baseUrl: 'https://weather.liflow.invalid', now: () => clock,
    fetcher: async url => { calls++; return new Response(JSON.stringify(cache(new URL(url).pathname.split('/').at(-1), clock))); } });
  for (const row of data.regions.slice(0, 80)) {
    clock += 15 * 60_000; await provider.refresh(municipalityWeatherLocation(municipalityById(row[0]), row[3]), null);
  }
  assert.equal(calls, 80); assert.ok(provider.attempts.size <= 8);
});
for (const count of [1, 100, 500]) test(`${count} simultaneous forecast requests share failure and retry without sharing mutable results`, async () => {
  let clock = start; let calls = 0; let fail = true;
  const provider = new MetServerForecastProvider({ baseUrl: 'https://weather.liflow.invalid', now: () => clock,
    fetcher: async () => {
      calls++;
      if (fail) throw new Error('offline');
      return new Response(JSON.stringify(cache(location.municipalityId, clock)));
    } });
  const failed = await Promise.all(Array.from({ length: count }, () => provider.refresh(location, null)));
  assert.ok(failed.every(value => value === null)); assert.equal(calls, 1);
  fail = false; clock += 60_000;
  const results = await Promise.all(Array.from({ length: count }, () => provider.refresh(location, null))); assert.equal(calls, 2);
  results[0].forecast.intervals[0].precipitationMm = 99;
  assert.equal((await provider.refresh(location, null)).forecast.intervals[0].precipitationMm, 0);
  if (count > 1) assert.equal(results[1].forecast.intervals[0].precipitationMm, 0);
  assert.equal(provider.pending.size, 0);
});
for (const [input, expected] of [['おおさかし', '大阪市'], ['ｵｵｻｶｼ', '大阪市'], ['さっぽろし', '札幌市'], ['キョウトシ', '京都市'],
  ['よこはまし', '横浜市'], ['ハママツシ', '浜松市'], ['ちゃたんちょう', '中頭郡北谷町'], ['しんじゅくく', '新宿区'], ['にっこうし', '日光市']]) {
  test(`offline municipality kana search retains ${input} as ${expected} and filters non-municipal results`, () => {
    assert.equal(searchJapaneseMunicipalities(input)[0].name, expected);
  });
}
