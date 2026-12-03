import { sliceOpenMeteoBlock, validOpenMeteoDetails } from './open-meteo-details.mjs';

const hour = 3_600_000;
export const openMeteoRainPeriod = 3 * hour;

export function validOpenMeteoRain(value, regionId) {
  return Boolean(value && value.regionId === regionId && Number.isSafeInteger(value.issued)
    && Number.isSafeInteger(value.checked) && value.issued <= value.checked && Number.isSafeInteger(value.from)
    && value.from >= value.issued && value.from % openMeteoRainPeriod === 0 && Array.isArray(value.values)
    && value.values.length <= 80 && value.from + value.values.length * openMeteoRainPeriod <= value.issued + 240 * hour
    && value.values.every(row => row === null || Number.isFinite(row) && row >= 0 && row <= 100)
    && (value.details === undefined || validOpenMeteoDetails(value.details))
    && (value.values.some(row => row !== null) || value.details !== undefined));
}

export function openMeteoRainExpires(value) {
  return Math.min(value.checked + 6 * hour, value.issued + 24 * hour);
}

const storageBytes = value => new TextEncoder().encode(JSON.stringify(value)).length;

/** Preserve the forecast end before spending the remaining space on supplemental measurements. */
export function fitOpenMeteoSnapshot(value, limit) {
  if (!value.details?.later || storageBytes(value) <= limit) return value;
  const { later, lastDay, ...first } = value.details;
  const blocks = [later, ...(lastDay ? [lastDay] : [])].map(block => ({ ...block, series: { ...block.series } }));
  const snapshot = () => ({ ...value, details: { ...first, later: blocks[0], ...(lastDay ? { lastDay: blocks[1] } : {}) } });
  for (const metric of ['cloud_area_fraction_high', 'cloud_area_fraction_medium', 'cloud_area_fraction_low', 'dew_point_temperature']) {
    let changed = false;
    for (const block of blocks) {
      if (Object.hasOwn(block.series, metric) && Object.keys(block.series).length > 1) {
        delete block.series[metric];
        changed = true;
      }
    }
    if (changed) {
      const compact = snapshot();
      if (storageBytes(compact) <= limit) return compact;
    }
  }
  let best = { ...value, details: first };
  let low = 1;
  let high = blocks.reduce((sum, block) => sum + block.length, 0) - 1;
  while (low <= high) {
    const length = Math.floor((low + high) / 2);
    const second = sliceOpenMeteoBlock(blocks[0], 0, Math.min(length, later.length));
    const tail = lastDay && length > later.length ? sliceOpenMeteoBlock(blocks[1], 0, length - later.length) : null;
    const candidate = Object.keys(second.series).length ? { ...value, details: { ...first, later: second,
      ...(tail && Object.keys(tail.series).length ? { lastDay: tail } : {}) } } : best;
    if (storageBytes(candidate) <= limit) {
      best = candidate;
      low = length + 1;
    } else high = length - 1;
  }
  return best;
}
