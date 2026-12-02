import assert from 'node:assert/strict';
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
