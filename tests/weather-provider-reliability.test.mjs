import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { readFileSync } from 'node:fs';
import { env } from 'node:process';
import { parseMetForecast } from '../server/appliance-care-api/src/weather/forecast.mjs';
import { weatherCacheRevision } from '../server/appliance-care-api/src/weather/regional-store.mjs';
const data = JSON.parse(readFileSync(new URL('../server/appliance-care-api/src/weather/municipalities-data.json', import.meta.url), 'utf8'));
const providerApi = await import('../src/features/weather/met-server-provider.ts');
const { MetServerForecastProvider } = providerApi;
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
  for (const name of [weatherUrl, legacyUrl, applianceUrl, 'EXPO_PUBLIC_WEATHER_SUPABASE_URL']) {
    const value = env[name];
    t.after(() => { if (value === undefined) delete env[name]; else env[name] = value; });
  }
  delete env.EXPO_PUBLIC_WEATHER_SUPABASE_URL;
  delete env[weatherUrl];
  env[legacyUrl] = 'https://weather-test.run.app';
  env[applianceUrl] = 'https://appliance-test.example';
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

  env[weatherUrl] = 'https://weather.liflow.invalid';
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
const supabaseUrl = 'https://abcdefghijklmnopqrst.supabase.co';
const hour = 3_600_000;
const regionId = location.municipalityId;
const readings = (issued, temperature) => ({ issued, checked: issued, from: start, length: 1, series: { air_temperature: [temperature] } });
const supplement = (issued, values, details) => ({ regionId, issued, checked: issued, from: start, values, details });

test('Supabase fills only missing weather feeds without reverting newer saved MET, rain or temperature', async () => {
  const saved = cache(regionId, start);
  const older = cache(regionId, start - hour);
  older.forecast.generatedAt = older.checkedAt;
  const reply = supplement(start - hour, [80], readings(start - hour, 11));
  for (const [local, rain, temperature] of [
    [supplement(start, [0]), 0, 11],
    [supplement(start, [], readings(start, 24)), 80, 24],
  ]) {
    const provider = new MetServerForecastProvider({ supabaseUrl, now: () => start,
      fetcher: async url => url.includes('/met/') ? Response.json(older)
        : url.includes('/open-meteo/') ? Response.json(reply) : new Response(null, { status: 404 }) });
    const result = await provider.refresh(location, { ...saved, openMeteo: local }, true);
    assert.equal(result.checkedAt, saved.checkedAt);
    assert.deepEqual(result.openMeteo.values, [rain]);
    assert.deepEqual(result.openMeteo.details.series.air_temperature, [temperature]);
  }
});

test('joining and reusing a Supabase request keeps newer supplemental measurements despite identical MET timestamps', async () => {
  const met = cache(regionId, start);
  const remote = supplement(start - hour, [80], readings(start - hour, 11));
  const local = { ...met, openMeteo: supplement(start, [], readings(start, 24)) };
  let calls = 0;
  const provider = new MetServerForecastProvider({ supabaseUrl, now: () => start, fetcher: async url => {
    calls++;
    if (url.includes('/met/')) return Response.json(met);
    if (url.includes('/open-meteo/')) return Response.json(remote);
    return new Response(null, { status: 404 });
  } });
  const first = provider.refresh(location, null, true);
  const joined = provider.refresh(location, local, true);
  assert.deepEqual((await first).openMeteo, remote);
  const count = calls;
  for (const result of [await joined, await provider.refresh(location, local, true)]) {
    assert.deepEqual(result.openMeteo.values, [80]);
    assert.deepEqual(result.openMeteo.details.series.air_temperature, [24]);
    assert.notEqual(result.revision, (await first).revision);
  }
  assert.equal(calls, count);
});

test('a stalled MET read cannot block independent detail requests or discard completed forecasts at the deadline', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
  const remote = supplement(start, [0], readings(start, 0));
  const called = [];
  const provider = new MetServerForecastProvider({ supabaseUrl, fetcher: async url => {
    called.push(new URL(url).pathname);
    if (url.includes('/met/')) return new Promise(() => {});
    if (url.includes('/open-meteo/')) return Response.json(remote);
    return new Response(null, { status: 404 });
  } });
  const request = provider.refresh(location, null, true);
  await new Promise(setImmediate);
  const started = called.some(path => path.includes('/open-meteo/'));
  t.mock.timers.tick(15_000);
  const result = await request;
  assert.ok(started, 'the required details start without waiting for MET');
  assert.deepEqual(result.openMeteo, remote);
  assert.equal(result.metAvailable, false);
  assert.equal(called.some(path => path.includes('/functions/')), false);
});

test('fresh MET does not throttle an hourly supplement past its own expiry', async () => {
  let now = start;
  let calls = 0;
  const provider = new MetServerForecastProvider({ supabaseUrl, now: () => now, fetcher: async url => {
    if (url.includes('/met/')) return Response.json(cache(regionId, start));
    if (url.includes('/open-meteo/')) {
      calls++;
      return Response.json(supplement(start, [0], calls === 1 ? readings(start - 6 * hour + 1000, 0) : readings(start, 8)));
    }
    return new Response(null, { status: 404 });
  } });
  const first = await provider.refresh(location, null, true);
  now += 999;
  await provider.refresh(location, first, true);
  assert.equal(calls, 1);
  now++;
  const second = await provider.refresh(location, first, true);
  assert.equal(calls, 2);
  assert.deepEqual(second.openMeteo.details.series.air_temperature, [8]);
});

function forecastPreview(t, refresh, storage) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
  const ui = screenHarness('src/features/weather/use-selected-forecast.ts', {
    props: { city: municipalityById(regionId), database: storage ? {} : undefined },
    effectDependencies: true, focusDependencies: true, effect: callback => callback(),
    transformSource: (path, source) => path.endsWith('use-selected-forecast.ts') ? source + `
      import { createElement } from 'react';
      import { WeatherForecastScreen } from './weather-forecast-screen';
      export default function Preview({ city, database }) {
        const forecast = useSelectedForecast(database, city, !!database);
        return createElement(WeatherForecastScreen, { ...forecast, region: city.label, onBack() {} });
      }
    ` : source,
    mocks: { './met-server-provider': { ...providerApi, supabaseWeatherUrl: () => supabaseUrl,
      MetServerForecastProvider: class { refresh = refresh; } },
      '../../platform/storage/regional-weather': storage },
  });
  t.after(() => ui.unmount());
  return ui;
}

test('home weather detail does not display or save a late response over a newer committed forecast', async t => {
  let latest = null;
  let finish;
  const saved = [];
  const ui = forecastPreview(t, () => new Promise(resolve => { finish = resolve; }), {
    readRegionalWeatherForDisplay: async () => latest,
    peekRegionalWeather: () => latest,
    saveRegionalWeatherInside: async (_db, value) => { saved.push(value); return false; },
  });
  await ui.flush();
  latest = { ...cache(regionId, start), revision: 'a'.repeat(64), openMeteo: supplement(start, [0], readings(start, 24)) };
  finish({ ...cache(regionId, start), openMeteo: supplement(start - hour, [80], readings(start - hour, 11)) });
  await ui.flush();
  ui.button('09:00、晴れ、24度');
  assert.ok(saved.every(value => value.openMeteo.details.series.air_temperature[0] === 24));
});

test('the active city preview drops expired readings before its refresh completes and retains the remaining forecast', async t => {
  const weather = temperature => ({ ...cache(regionId, start),
    openMeteo: supplement(start, [0], readings(temperature === 0 ? start - 6 * hour + 1000 : start, temperature)) });
  let finish;
  let calls = 0;
  const ui = forecastPreview(t, async () => ++calls === 1 ? weather(0) : new Promise(resolve => { finish = resolve; }));
  await ui.flush();
  await ui.press('09:00、晴れ、0度');
  t.mock.timers.tick(999);
  await ui.flush();
  ui.button('09:00、晴れ、0度');
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  await ui.flush();
  ui.button('09:00、晴れ');
  assert.equal(calls, 2);
  finish(weather(8));
  await ui.flush();
  ui.button('09:00、晴れ、8度');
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
