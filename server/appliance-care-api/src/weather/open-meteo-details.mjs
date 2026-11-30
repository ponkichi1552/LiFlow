import { japanWeatherDayStart } from './forecast-details.mjs';

export const openMeteoHour = 3_600_000;
const day = 24 * openMeteoHour;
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

export function validOpenMeteoDetails(value) {
  if (!value || !Number.isSafeInteger(value.issued) || !Number.isSafeInteger(value.checked)
    || value.issued > value.checked || !Number.isSafeInteger(value.from)
    || !Number.isSafeInteger(value.length) || value.length < 1 || value.length > 8 * 24 + 1
    || value.from % openMeteoHour !== 0 || value.from < japanWeatherDayStart(value.checked)
    || value.from + (value.length - 1) * openMeteoHour > japanWeatherDayStart(value.checked) + 8 * day
    || !value.series || typeof value.series !== 'object' || Array.isArray(value.series)) return false;
  const columns = Object.entries(value.series);
  return columns.length > 0 && columns.every(([metric, values]) =>
    Object.hasOwn(openMeteoDetailRanges, metric) && Array.isArray(values) && values.length === value.length
    && values.every(sample => sample === null || validOpenMeteoDetailValue(metric, sample))
    && values.some(sample => sample !== null));
}

export function openMeteoDetailsExpires(value) {
  return Math.min(value.checked + 6 * openMeteoHour, value.issued + day);
}

/** Only fill an absent value at the same hour. Preceding-hour rainfall is a separate series. */
export function openMeteoPointAndPreviousRain(snapshot, time) {
  const index = (time - snapshot.from) / openMeteoHour;
  if (!Number.isInteger(index) || index < 0 || index >= snapshot.length) return null;
  const details = {};
  let previousRain;
  for (const [metric, values] of Object.entries(snapshot.series)) {
    const value = values[index];
    if (value == null) continue;
    if (metric === 'precipitationMm') previousRain = value;
    else details[metric] = value;
  }
  return { details, previousRain };
}
