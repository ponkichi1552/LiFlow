import assert from 'node:assert/strict';
import { OmFileReader } from 'npm:@openmeteo/file-reader@0.0.21';
import { fitOpenMeteoSnapshot, validOpenMeteoRain } from '../server/appliance-care-api/src/weather/open-meteo-rain.mjs';
import { openMeteoConditionAt, openMeteoConditionCode, openMeteoPointAndPreviousRain, splitOpenMeteoDetails, validOpenMeteoDetails } from '../server/appliance-care-api/src/weather/open-meteo-details.mjs';
import { japanWeatherDayStart } from '../server/appliance-care-api/src/weather/forecast-details.mjs';
import municipalities from '../server/appliance-care-api/src/weather/municipalities-data.json' with { type: 'json' };

// Exercise the actual Edge handler with offline Storage, PostgREST and weather transports.
let handle;
const serve = Deno.serve;
const getEnv = Deno.env.get;
const config = { SUPABASE_URL: 'https://fixture.invalid', SUPABASE_SERVICE_ROLE_KEY: 'fixture', LIFLOW_WEATHER_CRON_TOKEN: 'fixture' };
try {
  Deno.env.get = name => config[name];
  Deno.serve = listener => { handle = listener; };
  await import('../supabase/functions/weather-refresh/index.ts');
} finally { Deno.serve = serve; Deno.env.get = getEnv; }

async function withTransport(fetcher, run) {
  const original = globalThis.fetch;
  globalThis.fetch = fetcher;
  try { await run(); } finally { globalThis.fetch = original; }
}

Deno.test('scheduled cleanup respects the Storage delete limit and releases reservations after all writes', async () => {
  const paths = Array.from({ length: 2001 }, (_, i) => `met/${i}.json`);
  const removed = [];
  let released = false;
  await withTransport(async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/weather_claim')) return Response.json('lease');
    if (path.endsWith('/weather_prune')) return Response.json(paths);
    if (path.endsWith('/regular_l.xml')) return new Response('<feed/>');
    if (init.method === 'DELETE') {
      const { prefixes } = JSON.parse(init.body);
      if (prefixes.length > 1000) return new Response(null, { status: 400 });
      await Promise.resolve();
      assert.equal(released, false);
      removed.push(...prefixes);
      return Response.json([]);
    }
    if (path.endsWith('/weather_release_prune')) released = true;
    else assert.ok(path.endsWith('/weather_finish'), path);
    return new Response(null, { status: 204 });
  }, async () => {
    const reply = await handle(new Request('https://fixture.invalid/', { method: 'POST', headers: { 'x-weather-cron': 'fixture' } }));
    assert.equal(reply.status, 200);
    assert.equal(released, true);
    assert.deepEqual(removed.sort(), paths.sort());
  });
});

Deno.test('a failed details-only refresh keeps fresh rain and backs off without rewriting Storage', async () => {
  const stamp = Date.now();
  const issued = Math.floor(stamp / 10_800_000) * 10_800_000;
  const regionId = String(municipalities.regions[0][0]);
  const rain = { regionId, issued, checked: stamp, from: issued, values: [30] };
  let writes = 0, due;
  await withTransport(async (url, init) => {
    const path = new URL(url).pathname;
    if (path.includes('/authenticated/')) return Response.json(rain);
    if (path.endsWith('/weather_claim')) return Response.json('lease');
    if (path.endsWith('/weather_finish')) {
      due = Date.parse(JSON.parse(init.body).p_due);
      return new Response(null, { status: 204 });
    }
    if (path.includes('/storage/')) { writes++; return Response.json({}); }
    assert.ok(path.endsWith('/meta.json'), path);
    return new Response(null, { status: 503 });
  }, async () => {
    const reply = await handle(new Request(`https://fixture.invalid/?region=${regionId}&source=open-meteo&rain=0&details=1`, { method: 'POST' }));
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), rain);
    assert.deepEqual({ backedOff: due >= stamp + 15 * 60_000, writes }, { backedOff: true, writes: 0 });
  });
});

Deno.test('cleanup keeps reservations until a slower Storage batch finishes when another fails', async () => {
  const paths = Array.from({ length: 1001 }, (_, i) => `met/${i}.json`);
  let pending = false, completed = false, released = false;
  await withTransport(async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/weather_claim')) return Response.json('lease');
    if (path.endsWith('/weather_prune')) return Response.json(paths);
    if (path.endsWith('/regular_l.xml')) return new Response('<feed/>');
    if (init.method === 'DELETE') {
      const { prefixes } = JSON.parse(init.body);
      if (prefixes.length === 1000) return new Response(null, { status: 503 });
      pending = true;
      await new Promise(resolve => setTimeout(resolve, 0));
      completed = true;
      return Response.json([]);
    }
    if (path.endsWith('/weather_release_prune')) released = completed;
    else assert.ok(path.endsWith('/weather_finish'), path);
    return new Response(null, { status: 204 });
  }, async () => {
    const reply = await handle(new Request('https://fixture.invalid/', { method: 'POST', headers: { 'x-weather-cron': 'fixture' } }));
    assert.equal(reply.status, 503);
    assert.deepEqual({ pending, released }, { pending: true, released: true });
  });
});

Deno.test('failed rain refresh keeps usable detail data and removes obsolete rain samples', async () => {
  const stamp = Date.now();
  const period = 10_800_000;
  const issued = Math.floor(stamp / period) * period;
  const regionId = String(municipalities.regions[0][0]);
  const details = { issued, checked: stamp, from: Math.floor(stamp / 3_600_000) * 3_600_000,
    length: 1, series: { air_temperature: [16] } };
  const detailsOnly = { regionId, issued, checked: stamp, from: issued, values: [], details };
  for (const staleRain of [false, true]) {
    const previous = staleRain
      ? { ...detailsOnly, issued: issued - 86_400_000, checked: stamp - 86_400_000, from: issued - 86_400_000, values: [80] }
      : detailsOnly;
    const writes = [];
    let due;
    await withTransport(async (url, init) => {
      const path = new URL(url).pathname;
      if (path.includes('/authenticated/')) return Response.json(previous);
      if (path.endsWith('/weather_claim')) return Response.json('lease');
      if (path.endsWith('/weather_finish')) {
        due = Date.parse(JSON.parse(init.body).p_due);
        return new Response(null, { status: 204 });
      }
      if (path.includes('/storage/')) { writes.push(JSON.parse(init.body)); return Response.json({}); }
      assert.ok(path.endsWith('/meta.json'), path);
      return new Response(null, { status: 503 });
    }, async () => {
      const reply = await handle(new Request(`https://fixture.invalid/?region=${regionId}&source=open-meteo&rain=1&details=0`, { method: 'POST' }));
      assert.equal(reply.status, 200);
      assert.deepEqual(await reply.json(), detailsOnly);
      assert.deepEqual(writes, staleRain ? [detailsOnly] : []);
      assert.ok(due >= stamp + 15 * 60_000);
    });
  }
});


Deno.test('a fresh extended forecast is returned from the regional cache without another upstream request or lease', async () => {
  const stamp = Date.now();
  const issued = Math.floor(stamp / 10_800_000) * 10_800_000;
  const regionId = String(municipalities.regions[0][0]);
  const columns = { air_temperature: 11, apparent_air_temperature: 8, relative_humidity: 45, wind_speed: 1.5,
    air_pressure_at_sea_level: 1000, wind_speed_of_gust: 2 };
  const details = splitOpenMeteoDetails({ issued, checked: stamp, from: japanWeatherDayStart(stamp), length: 385,
    series: Object.fromEntries(Object.entries(columns).map(([name, value]) => [name, Array(385).fill(value)])) });
  const cached = { regionId, issued, checked: stamp, from: issued, values: [], details };
  const paths = [];
  await withTransport(async url => {
    paths.push(new URL(url).pathname);
    return Response.json(cached);
  }, async () => {
    const reply = await handle(new Request(`https://fixture.invalid/?region=${regionId}&source=open-meteo&rain=0&details=1`, { method: 'POST' }));
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), cached);
    assert.deepEqual(paths, [`/storage/v1/object/authenticated/weather-latest/open-meteo/${regionId}.json`]);
  });
});

Deno.test('GFS publishes the real hours on local day +16 and stops at the model end', async () => {
  const hour = 3_600_000;
  const stamp = Date.parse('2026-12-03T15:00:00+09:00');
  const midnight = japanWeatherDayStart(stamp);
  const issued = Date.parse('2026-12-03T09:00:00+09:00');
  const regionId = String(municipalities.regions[0][0]);
  const time = Date.now;
  const create = OmFileReader.create;
  const files = new Map();
  const samples = { temperature_2m: 12, precipitation: 0.8, snowfall_water_equivalent: 0.8, cloud_cover: 100 };
  try {
    Date.now = () => stamp;
    OmFileReader.create = async backend => {
      const { surface, name } = files.get(await backend.count());
      return {
        getDimensions: () => surface ? [1536, 3072, 481] : [721, 1440, 481],
        read: async ({ ranges: [, , span] }) => Array(span.end - span.start).fill(samples[name] ?? 1),
        dispose: async () => {},
      };
    };
    for (const endHour of [16 * 24 - 3, 16 * 24, 16 * 24 + 9]) {
      let stored;
      await withTransport(async (url, init) => {
        const path = new URL(url).pathname;
        if (path.includes('/authenticated/')) return new Response(null, { status: 404 });
        if (path.endsWith('/weather_claim')) return Response.json('lease');
        if (path.endsWith('/weather_finish')) return new Response(null, { status: 204 });
        if (path.includes('/storage/')) {
          stored = JSON.parse(init.body);
          return Response.json({});
        }
        if (path.endsWith('/meta.json')) {
          const json = JSON.stringify({ chunk_time_length: 481, temporal_resolution_seconds: 3600,
            last_run_initialisation_time: issued / 1000, data_end_time: (midnight + (endHour + 1) * hour) / 1000 });
          return new Response(json, { headers: { 'Content-Length': String(json.length) } });
        }
        assert.equal(init.method, 'HEAD');
        const size = 1024 + files.size;
        files.set(size, { surface: path.includes('gfs013/'), name: path.split('/').at(-2) });
        return new Response(null, { headers: { etag: '"fixture"', 'content-length': String(size) } });
      }, async () => {
        const reply = await handle(new Request(`https://fixture.invalid/?region=${regionId}&source=open-meteo&details=1&rain=0`, { method: 'POST' }));
        assert.equal(reply.status, 200);
        assert.deepEqual(await reply.json(), stored);
        assert.ok(validOpenMeteoRain(stored, regionId));
        const d = stored.details;
        assert.equal(d.later.length, Math.min(192, endHour + 1 - 193));
        assert.equal(d.lastDay?.length ?? 0, Math.max(0, endHour - 384));
        assert.equal(openMeteoConditionAt(d, midnight + endHour * hour), '雪');
        assert.equal(openMeteoPointAndPreviousRain(d, midnight + endHour * hour).details.air_temperature, 12);
        assert.equal(openMeteoConditionAt(d, midnight + (endHour + 1) * hour), null);
      });
    }
  } finally { Date.now = time; OmFileReader.create = create; }
});

Deno.test('regional conditions preserve missing phase, precipitation and cloud data including legacy caches', () => {
  assert.deepEqual([[10, 0, NaN], [65, 0, 0], [80, 0, 0], [NaN, 1, 0], [NaN, 1, 0.3], [NaN, 1, 1],
    [0, 1, NaN], [0, NaN, 0], [NaN, 0, 0], [0, 1, 2]].map(args => openMeteoConditionCode(...args)),
    ['s', 'p', 'c', 'r', 'm', 'n', '-', '-', '-', '-']);
  const from = japanWeatherDayStart(Date.now());
  const old = { from, issued: from, checked: from, length: 2, series: { precipitationMm: [0, 1], cloud_area_fraction: [90, 10] } };
  assert.ok(validOpenMeteoDetails(old));
  assert.equal(openMeteoConditionAt(old, from), 'くもり');
  assert.equal(openMeteoConditionAt(old, from + 3_600_000), null);
  assert.equal(validOpenMeteoDetails({ ...old, conditions: 'r' }), false);
  assert.equal(validOpenMeteoDetails({ ...old, conditions: 'rx' }), false);
  assert.equal(validOpenMeteoDetails({ ...old, lastDay: { ...old } }), false);
});

Deno.test('a full regional storage slot retains the final supplied hour and existing clients can read their prefixes', () => {
  const from = japanWeatherDayStart(Date.now());
  const length = 409;
  const columns = { air_temperature: -99.9, apparent_air_temperature: -99.9, dew_point_temperature: -99.9,
    relative_humidity: 99.9, wind_speed: 199.9, wind_from_direction: 359.9, wind_speed_of_gust: 199.9,
    air_pressure_at_sea_level: 1499.9, cloud_area_fraction: 99.9, cloud_area_fraction_low: 99.9,
    cloud_area_fraction_medium: 99.9, cloud_area_fraction_high: 99.9, ultraviolet_index_clear_sky: 49.9, precipitationMm: 999.9 };
  const details = splitOpenMeteoDetails({ from, issued: from, checked: from, length, conditions: 'r'.repeat(length),
    series: Object.fromEntries(Object.entries(columns).map(([key, sample]) => [key, Array(length).fill(sample)])) });
  const value = { from, issued: from, checked: from, regionId: 'fixture', details, values: Array(80).fill(99.9) };
  assert.ok(JSON.stringify(value).length > 31_000);
  const fitted = fitOpenMeteoSnapshot(value, 31_000);
  assert.ok(JSON.stringify(fitted).length <= 31_000);
  assert.ok(validOpenMeteoRain(fitted, 'fixture'));
  assert.equal(fitted.details.lastDay.length, 24);
  assert.equal(openMeteoConditionAt(fitted.details, from + (length - 1) * 3_600_000), '雨');
  assert.deepEqual(fitted.details.series, details.series);
  const { lastDay, ...twoBlocks } = fitted.details;
  const { later, ...oneBlock } = twoBlocks;
  assert.ok(validOpenMeteoDetails(oneBlock));
  assert.ok(validOpenMeteoDetails(twoBlocks));
  assert.equal(lastDay.series.air_temperature.length, 24);
});
