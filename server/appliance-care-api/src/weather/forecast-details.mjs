import { parseMetForecast, validMetForecast } from './forecast.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const JAPAN_OFFSET = 9 * HOUR;
const temperature = ['celsius', -100, 100];
const percent = ['%', 0, 100];
const wind = ['m/s', 0, 200];
const precipitation = ['mm', 0, 1e6];
const pointMeasures = {
  air_temperature: temperature, apparent_air_temperature: temperature, relative_humidity: percent,
  wind_speed: wind, wind_from_direction: ['degrees', 0, 360], wind_speed_of_gust: wind,
  air_pressure_at_sea_level: ['hPa', 0, 1500], ultraviolet_index_clear_sky: ['1', 0, 50],
  cloud_area_fraction: percent, cloud_area_fraction_low: percent, cloud_area_fraction_medium: percent,
  cloud_area_fraction_high: percent, fog_area_fraction: percent, dew_point_temperature: temperature,
  air_temperature_percentile_10: temperature, air_temperature_percentile_90: temperature,
  wind_speed_percentile_10: wind, wind_speed_percentile_90: wind,
};
const periodMeasures = {
  air_temperature_max: temperature, air_temperature_min: temperature, precipitation_amount_min: precipitation,
  precipitation_amount_max: precipitation, probability_of_thunder: percent,
};
function inRange(value, [, min, max]) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}
function measurements(details, units, allowed) {
  const entries = Object.entries(allowed).flatMap(([name, spec]) =>
    inRange(details?.[name], spec) && (units?.[name] === undefined || units[name] === spec[0]) ? [[name, details[name]]] : []);
  return entries.length ? Object.fromEntries(entries) : undefined;
}
function validMeasurements(value, allowed) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.entries(value).every(([name, measure]) => Object.hasOwn(allowed, name) && inRange(measure, allowed[name]));
}

/** Additional display fields do not participate in the versioned scheduler transform. */
export function parseDetailedMetForecast(body) {
  const forecast = parseMetForecast(body);
  const { meta, timeseries } = body.properties;
  const points = [];
  const byStart = new Map();
  for (const row of timeseries) {
    const time = Date.parse(row.time);
    const details = measurements(row.data.instant?.details, meta.units, pointMeasures);
    if (details) points.push({ time, details });
    byStart.set(time, row.data);
  }
  const intervals = forecast.intervals.map(interval => {
    const hours = (interval.end - interval.start) / HOUR;
    const details = measurements(byStart.get(interval.start)[`next_${hours}_hours`]?.details, meta.units, periodMeasures);
    return details ? { ...interval, details } : interval;
  });
  const from = Math.min(Date.parse(forecast.from), points[0]?.time ?? Infinity);
  const through = Math.max(Date.parse(forecast.through), points.at(-1)?.time ?? -Infinity);
  return { ...forecast, from: new Date(from).toISOString(), through: new Date(through).toISOString(), intervals, points };
}

export function validDetailedMetForecast(value) {
  if (!validMetForecast(value)) return false;
  const from = Date.parse(value.from);
  const through = Date.parse(value.through);
  if (value.points !== undefined && (!Array.isArray(value.points) || value.points.length > 400
    || !value.points.every((row, index, points) => Number.isSafeInteger(row?.time) && row.time >= from && row.time <= through
      && (index === 0 || row.time > points[index - 1].time) && validMeasurements(row.details, pointMeasures)))) return false;
  return value.intervals.every(row => row.details === undefined || validMeasurements(row.details, periodMeasures));
}

export function japanWeatherDayStart(now) {
  return Math.floor((now + JAPAN_OFFSET) / DAY) * DAY - JAPAN_OFFSET;
}

/** Retain elapsed forecasts for today's graph when a new bulletin starts later in the day. */
export function retainMetForecastDay(next, previous, now) {
  const start = japanWeatherDayStart(now);
  const intervals = next.intervals.filter(row => row.end > start);
  if (!intervals.length) return next;
  const points = next.points?.filter(row => row.time >= start) ?? [];
  const firstInterval = Math.min(...intervals.map(row => row.start));
  const previousIntervals = (previous?.intervals ?? []).filter(row => row.end > start && row.end <= Math.min(firstInterval, now));
  const firstPoint = points[0]?.time ?? firstInterval;
  const previousPoints = (previous?.points ?? []).filter(row => row.time >= start && row.time < firstPoint && row.time <= now);
  if (intervals.length === next.intervals.length && points.length === (next.points?.length ?? 0)
    && !previousIntervals.length && !previousPoints.length) return next;
  const from = Math.min(firstInterval, previousIntervals[0]?.start ?? Infinity, previousPoints[0]?.time ?? firstPoint);
  return { ...next, from: new Date(from).toISOString(), intervals: [...previousIntervals, ...intervals],
    ...(next.points || previousPoints.length ? { points: [...previousPoints, ...points] } : {}) };
}
