import { OmDataType, OmFileReader } from 'npm:@openmeteo/file-reader@0.0.21';
import { japanWeatherDayStart } from '../../../server/appliance-care-api/src/weather/forecast-details.mjs';

const upstream = 'https://openmeteo.s3.amazonaws.com/data/ncep_gefs025/';
const slot = 10_800;
const chunkLength = 481;
const chunkSpan = slot * chunkLength;
const supportedSpan = 240 * 3_600;
export async function fetchOpenMeteoRain(regionId: string, latitude: number, longitude: number, now: number) {
  const signal = AbortSignal.timeout(10_000);
  const request = (path: string, options: RequestInit = {}) => fetch(new URL(path, upstream), { ...options, redirect: 'error', signal });
  const metadata = await request('static/meta.json');
  const metadataSize = Number(metadata.headers.get('content-length'));
  if (!metadata.ok || metadataSize <= 0 || metadataSize > 8_192) { await metadata.body?.cancel(); return null; }
  const { chunk_time_length, temporal_resolution_seconds, last_run_initialisation_time, data_end_time } = await metadata.json();
  if (chunk_time_length !== chunkLength || temporal_resolution_seconds !== slot
    || !Number.isSafeInteger(last_run_initialisation_time) || !Number.isSafeInteger(data_end_time)) return null;
  const issued = last_run_initialisation_time * 1000;
  if (issued > now || now - issued > 86_400_000) return null;
  const from = Math.max(japanWeatherDayStart(now) / 1000, last_run_initialisation_time);
  // This GEFS 0.25° domain publishes native three-hour steps through +240 h.
  const through = Math.min(last_run_initialisation_time + supportedSpan, data_end_time - slot);
  if (through < from + slot) return null;
  const values: (number | null)[] = [];
  let bytes = 0;
  const y = Math.round((latitude + 90) / 0.25);
  const x = Math.round((longitude + 180) / 0.25);
  for (let end = from + slot; end <= through;) {
    const index = Math.floor(end / chunkSpan);
    const start = (end - index * chunkSpan) / slot;
    const stop = Math.min(chunkLength, start + Math.floor((through - end) / slot) + 1);
    const file = `precipitation_probability/chunk_${index}.om`;
    const head = await request(file, { method: 'HEAD' });
    const size = Number(head.headers.get('content-length'));
    const tag = head.headers.get('etag');
    if (!head.ok || !tag || !Number.isSafeInteger(size) || size < 24) return null;
    const reader = await OmFileReader.create({ count: async () => size, close: async () => {},
      async getBytes(offset, length) {
        bytes += length;
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0
          || offset + length > size || bytes > 128 * 1024) throw new Error('Invalid Open-Meteo read range');
        const response = await request(file, { headers: { Range: `bytes=${offset}-${offset + length - 1}`, 'If-Match': tag } });
        if (response.status !== 206 || Number(response.headers.get('content-length')) !== length
          || response.headers.get('content-range') !== `bytes ${offset}-${offset + length - 1}/${size}`) {
          await response.body?.cancel();
          throw new Error('Open-Meteo partial data unavailable');
        }
        const result = new Uint8Array(await response.arrayBuffer());
        if (result.length !== length) throw new Error('Incomplete Open-Meteo partial read');
        return result;
      },
    });
    try {
      if (reader.getDimensions().join(',') !== `721,1440,${chunkLength}`) return null;
      const result = await reader.read({ type: OmDataType.FloatArray, ranges: [{ start: y, end: y + 1 }, { start: x, end: x + 1 }, { start, end: stop }] });
      values.push(...Array.from(result, value => Number.isFinite(value) && value >= 0 && value <= 100 ? value : null));
    } finally { await reader.dispose(); }
    end += (stop - start) * slot;
  }
  return values.some(value => value !== null) ? { regionId, issued, checked: now, from: from * 1000, values } : null;
}
