import { OmDataType, OmFileReader } from 'npm:@openmeteo/file-reader@0.0.21';
import { japanWeatherDayStart } from '../../../server/appliance-care-api/src/weather/forecast-details.mjs';
import { forecastDetailDays, openMeteoConditionCode, splitOpenMeteoDetails, validOpenMeteoDetailValue } from '../../../server/appliance-care-api/src/weather/open-meteo-details.mjs';
import type { OpenMeteoDetails } from '../../../server/appliance-care-api/src/weather/open-meteo-details.d.mts';

const hour = 3600;
const day = 24 * hour;
const gfsRunInterval = 6 * hour;
const chunkLength = 481;
const grid025 = { width: 1440, height: 721, dx: 0.25, dy: 0.25 };
// The published grid uses the coordinate transform in Open-Meteo's GfsDomain.
const grid013 = { width: 3072, height: 1536, dx: 360 / 3072, dy: 0.11714935 };

async function forecastReader(model: string, step: number, grid: typeof grid025,
  latitude: number, longitude: number, now: number, signal: AbortSignal) {
  const upstream = `https://openmeteo.s3.amazonaws.com/data/${model}/`;
  const request = (path: string, options: RequestInit = {}) => fetch(new URL(path, upstream), { ...options, redirect: 'error', signal });
  const metadata = await request('static/meta.json');
  const metadataSize = Number(metadata.headers.get('content-length'));
  if (!metadata.ok || metadataSize <= 0 || metadataSize > 8192) {
    await metadata.body?.cancel();
    return null;
  }
  const { chunk_time_length, temporal_resolution_seconds, last_run_initialisation_time, data_end_time } = await metadata.json();
  if (chunk_time_length !== chunkLength || temporal_resolution_seconds !== step
    || !Number.isSafeInteger(last_run_initialisation_time) || !Number.isSafeInteger(data_end_time)) return null;
  const issued = Number(last_run_initialisation_time);
  if (issued * 1000 > now || now - issued * 1000 > day * 1000) return null;
  const y = Math.round(latitude / grid.dy + (grid.height - 1) / 2);
  const x = Math.round((longitude + 180) / grid.dx) % grid.width;
  const chunkSpan = step * chunkLength;
  let bytes = 0;

  async function read(variable: string, from: number, through: number, byteLimit: number) {
    const values: number[] = [];
    for (let time = from; time <= through;) {
      const index = Math.floor(time / chunkSpan);
      const start = (time - index * chunkSpan) / step;
      const stop = Math.min(chunkLength, start + Math.floor((through - time) / step) + 1);
      const file = `${variable}/chunk_${index}.om`;
      const head = await request(file, { method: 'HEAD' });
      const size = Number(head.headers.get('content-length'));
      const tag = head.headers.get('etag');
      if (!head.ok || !tag || !Number.isSafeInteger(size) || size < 24) throw new Error('Missing Open-Meteo data file');
      const reader = await OmFileReader.create({ count: async () => size, close: async () => {},
        async getBytes(offset, length) {
          bytes += length;
          if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0
            || offset + length > size || bytes > byteLimit) throw new Error('Invalid Open-Meteo read range');
          const response = await request(file, { headers: { Range: `bytes=${offset}-${offset + length - 1}`, 'If-Match': tag } });
          if (response.status !== 206 || Number(response.headers.get('content-length')) !== length
            || response.headers.get('content-range') !== `bytes ${offset}-${offset + length - 1}/${size}`) {
            await response.body?.cancel();
            throw new Error('Open-Meteo partial data unavailable');
          }
          const result = await response.arrayBuffer();
          if (result.byteLength !== length) throw new Error('Incomplete Open-Meteo partial read');
          return new Uint8Array(result);
        },
      });
      try {
        if (reader.getDimensions().join(',') !== `${grid.height},${grid.width},${chunkLength}`) throw new Error('Unexpected Open-Meteo grid');
        const result = await reader.read({ type: OmDataType.FloatArray,
          ranges: [{ start: y, end: y + 1 }, { start: x, end: x + 1 }, { start, end: stop }] });
        values.push(...result);
      } finally { await reader.dispose(); }
      time += (stop - start) * step;
    }
    return values;
  }
  return { issued, end: Number(data_end_time), read };
}

export async function fetchOpenMeteoRain(regionId: string, latitude: number, longitude: number, now: number) {
  const step = 3 * hour;
  const reader = await forecastReader('ncep_gefs025', step, grid025, latitude, longitude, now, AbortSignal.timeout(10_000));
  if (!reader) return null;
  const from = Math.max(japanWeatherDayStart(now) / 1000, reader.issued);
  const through = Math.min(reader.issued + 240 * hour, reader.end - step);
  if (through < from + step) return null;
  const raw = await reader.read('precipitation_probability', from + step, through, 128 * 1024);
  const values = raw.map(value => Number.isFinite(value) && value >= 0 && value <= 100 ? value : null);
  return values.some(value => value !== null) ? { regionId, issued: reader.issued * 1000, checked: now, from: from * 1000, values } : null;
}

const measurements = {
  temperature_2m: 'air_temperature',
  relative_humidity_2m: 'relative_humidity',
  cloud_cover: 'cloud_area_fraction',
  cloud_cover_low: 'cloud_area_fraction_low',
  cloud_cover_mid: 'cloud_area_fraction_medium',
  cloud_cover_high: 'cloud_area_fraction_high',
  uv_index_clear_sky: 'ultraviolet_index_clear_sky',
  precipitation: 'precipitationMm',
};

export async function fetchOpenMeteoDetails(latitude: number, longitude: number, now: number): Promise<OpenMeteoDetails | null> {
  const signal = AbortSignal.timeout(10_000);
  const [surface, pressure] = await Promise.all([
    forecastReader('ncep_gfs013', hour, grid013, latitude, longitude, now, signal),
    forecastReader('ncep_gfs025', hour, grid025, latitude, longitude, now, signal).catch(() => null),
  ]);
  if (!surface) return null;
  const from = japanWeatherDayStart(now) / 1000;
  const through = Math.min(from + (forecastDetailDays + 1) * day, surface.end - hour);
  const length = (through - from) / hour + 1;
  if (length < 1) return null;

  async function readSeries(reader: NonNullable<typeof surface>, name: string, byteLimit: number) {
    const last = Math.min(through, reader.end - hour);
    const read = () => reader.read(name, from, last, byteLimit);
    try { return await read(); }
    catch { return signal.aborted ? [] : read().catch(() => []); }
  }
  const names = [...Object.keys(measurements), 'wind_u_component_10m', 'wind_v_component_10m', 'shortwave_radiation', 'snowfall_water_equivalent'];
  const inputs = await Promise.all(names.map(name => readSeries(surface, name, 512 * 1024)));
  const raw = new Map(names.map((name, i) => [name, inputs[i]]));
  const series: OpenMeteoDetails['series'] = {};
  function add(metric: string, valueAt: (index: number) => number) {
    const values = Array.from({ length }, (_, i) => {
      const value = valueAt(i);
      return validOpenMeteoDetailValue(metric, value) ? Number(value.toFixed(1)) : null;
    });
    if (values.some(value => value !== null)) series[metric] = values;
  }
  const field = (name: string, index: number) => raw.get(name)?.[index] ?? NaN;
  for (const [source, metric] of Object.entries(measurements)) add(metric, i => field(source, i));
  let issued = surface.issued;
  // The two GFS grids publish separately. Their readings share a validity time even if one run arrived earlier.
  if (pressure && Math.abs(pressure.issued - surface.issued) <= gfsRunInterval) {
    const [seaLevelPressure, gusts] = await Promise.all([
      readSeries(pressure, 'pressure_msl', 128 * 1024),
      readSeries(pressure, 'wind_gusts_10m', 128 * 1024),
    ]);
    add('air_pressure_at_sea_level', i => seaLevelPressure[i]);
    add('wind_speed_of_gust', i => gusts[i]);
    if (series.air_pressure_at_sea_level || series.wind_speed_of_gust) issued = Math.min(issued, pressure.issued);
  }
  const wind = (i: number) => Math.hypot(field('wind_u_component_10m', i), field('wind_v_component_10m', i));
  add('wind_speed', wind);
  add('wind_from_direction', i => wind(i) > 0
    ? (Math.atan2(field('wind_u_component_10m', i), field('wind_v_component_10m', i)) * 180 / Math.PI + 180) % 360 : NaN);
  const vapourPressure = (temperature: number, humidity: number) =>
    humidity / 100 * 6.105 * Math.exp(17.27 * temperature / (237.7 + temperature));
  add('dew_point_temperature', i => {
    const vapour = vapourPressure(field('temperature_2m', i), field('relative_humidity_2m', i));
    const log = Math.log(vapour / 6.105);
    return 237.7 * log / (17.27 - log);
  });
  add('apparent_air_temperature', i => {
    const temperature = field('temperature_2m', i);
    const vapour = vapourPressure(temperature, field('relative_humidity_2m', i));
    const windAtTwoMetres = 0.75 * wind(i);
    const absorbed = Math.max(0, 0.1 * (field('shortwave_radiation', i) - 550));
    return temperature + 0.348 * vapour - 0.7 * windAtTwoMetres + 0.7 * absorbed / (10 + windAtTwoMetres) - 4.25;
  });
  const conditions = Array.from({ length }, (_, i) => openMeteoConditionCode(
    field('cloud_cover', i), field('precipitation', i), field('snowfall_water_equivalent', i))).join('');
  return Object.keys(series).length ? splitOpenMeteoDetails({ issued: issued * 1000, checked: now, from: from * 1000, length, series,
    ...(/[^-]/u.test(conditions) ? { conditions } : {}) }) : null;
}
