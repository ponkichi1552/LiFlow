import { japanWeatherDayStart } from './forecast-details.mjs';

export const openMeteoHour = 3_600_000;
const day = 24 * openMeteoHour;
export const forecastDetailDays = 16;
const firstBlockHours = 8 * 24 + 1;
const secondBlockHours = forecastDetailDays * 24 + 1 - firstBlockHours;
const conditions = { s: '晴れ', p: '晴れ時々くもり', c: 'くもり', r: '雨', n: '雪', m: 'みぞれ' };
const temperature = [-100, 100];
const percent = [0, 100];
const wind = [0, 200];

export const openMeteoDetailRanges = {
  air_temperature: temperature,
  apparent_air_temperature: temperature,
  relative_humidity: percent,
  wind_speed: wind,
  wind_from_direction: [0, 360],
  wind_speed_of_gust: wind,
  air_pressure_at_sea_level: [0, 1500],
  cloud_area_fraction: percent,
  cloud_area_fraction_low: percent,
  cloud_area_fraction_medium: percent,
  cloud_area_fraction_high: percent,
  dew_point_temperature: temperature,
  ultraviolet_index_clear_sky: [0, 50],
  precipitationMm: [0, 1000],
};

export function validOpenMeteoDetailValue(metric, value) {
  if (!Object.hasOwn(openMeteoDetailRanges, metric)) return false;
  const [min, max] = openMeteoDetailRanges[metric];
  return Number.isFinite(value) && value >= min && value <= max;
}

// Broad model-based conditions. Rain and snow use preceding-hour water equivalents (mm).
// Cloud bands follow Open-Meteo's interpretation of total cloud cover.
export function openMeteoConditionCode(cloud, precipitation, snowfallWater) {
  if (!validOpenMeteoDetailValue('precipitationMm', precipitation)) return '-';
  const total = Math.round(precipitation * 10);
  if (total === 0) {
    if (!validOpenMeteoDetailValue('cloud_area_fraction', cloud)) return '-';
    return cloud < 50 ? 's' : cloud < 80 ? 'p' : 'c';
  }
  if (!validOpenMeteoDetailValue('precipitationMm', snowfallWater)) return '-';
  const snow = Math.round(snowfallWater * 10);
  if (snow > total) return '-';
  return snow === 0 ? 'r' : snow === total ? 'n' : 'm';
}

function validBlock(block, maximum) {
  if (!block || !Number.isSafeInteger(block.length) || block.length < 1 || block.length > maximum
    || !block.series || typeof block.series !== 'object' || Array.isArray(block.series)) return false;
  if (block.conditions !== undefined && (typeof block.conditions !== 'string' || block.conditions.length !== block.length
    || /[^spcrnm-]/u.test(block.conditions))) return false;
  const columns = Object.entries(block.series);
  return columns.length > 0 && columns.every(([metric, values]) =>
    Object.hasOwn(openMeteoDetailRanges, metric) && Array.isArray(values) && values.length === block.length
    && values.every(sample => sample === null || validOpenMeteoDetailValue(metric, sample))
    && values.some(sample => sample !== null));
}

export function validOpenMeteoDetails(value) {
  if (!value || !Number.isSafeInteger(value.issued) || !Number.isSafeInteger(value.checked)
    || value.issued > value.checked || !Number.isSafeInteger(value.from) || !validBlock(value, firstBlockHours)
    || value.from % openMeteoHour !== 0 || value.from < japanWeatherDayStart(value.checked)
    || value.from + (value.length - 1) * openMeteoHour > japanWeatherDayStart(value.checked) + 8 * day) return false;
  if (value.later === undefined) return value.lastDay === undefined;
  if (value.length !== firstBlockHours || !validBlock(value.later, secondBlockHours)) return false;
  return value.lastDay === undefined || value.later.length === secondBlockHours && validBlock(value.lastDay, 24);
}

export function sliceOpenMeteoBlock(block, from, through) {
  const series = Object.fromEntries(Object.entries(block.series)
    .map(([name, values]) => [name, values.slice(from, through)])
    .filter(([, values]) => values.some(value => value !== null)));
  const codes = block.conditions?.slice(from, through);
  return { length: through - from, series, ...(codes && /[^-]/u.test(codes) ? { conditions: codes } : {}) };
}

/** Keep both published prefix formats readable, and include the actual remaining hours on day +16. */
export function splitOpenMeteoDetails(snapshot) {
  if (snapshot.length <= firstBlockHours) return snapshot;
  const { issued, checked, from } = snapshot;
  const secondEnd = Math.min(snapshot.length, firstBlockHours + secondBlockHours);
  const first = sliceOpenMeteoBlock(snapshot, 0, firstBlockHours);
  const later = sliceOpenMeteoBlock(snapshot, firstBlockHours, secondEnd);
  const lastDay = sliceOpenMeteoBlock(snapshot, secondEnd, snapshot.length);
  return { issued, checked, from, ...first, ...(Object.keys(later.series).length ? { later,
    ...(Object.keys(lastDay.series).length ? { lastDay } : {}) } : {}) };
}

function blockAt(snapshot, time) {
  let index = (time - snapshot.from) / openMeteoHour;
  if (!Number.isInteger(index) || index < 0) return null;
  for (const block of [snapshot, snapshot.later, snapshot.lastDay]) {
    if (!block) break;
    if (index < block.length) return { block, index };
    index -= block.length;
  }
  return null;
}

export function openMeteoConditionAt(snapshot, time) {
  const at = blockAt(snapshot, time);
  if (!at) return null;
  const { block, index } = at;
  // Older snapshots have no snow phase. Only a confirmed dry hour can yield a sky condition.
  const code = block.conditions?.[index] ?? openMeteoConditionCode(
    block.series.cloud_area_fraction?.[index], block.series.precipitationMm?.[index], undefined);
  return conditions[code] ?? null;
}

export function openMeteoDayTemperatures(snapshot, start) {
  const hours = [];
  for (let i = 0; i < 24; i++) {
    const at = blockAt(snapshot, start + i * openMeteoHour);
    const value = at?.block.series.air_temperature?.[at.index];
    if (value == null) return undefined;
    hours.push(value);
  }
  return hours;
}

export function openMeteoDetailsExpires(value) {
  return Math.min(value.checked + 6 * openMeteoHour, value.issued + day);
}

/** Only fill an absent value at the same hour. Preceding-hour rainfall is a separate series. */
export function openMeteoPointAndPreviousRain(snapshot, time) {
  const at = blockAt(snapshot, time);
  if (!at) return null;
  const { block, index: offset } = at;
  const details = {};
  let previousRain;
  for (const [metric, values] of Object.entries(block.series)) {
    const value = values[offset];
    if (value == null) continue;
    if (metric === 'precipitationMm') previousRain = value;
    else details[metric] = value;
  }
  return { details, previousRain };
}
