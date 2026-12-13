import { weatherDisplaySources, type RegionalWeatherCache } from './met-server-provider.ts';
import { addDays } from '../../domain/scheduling/local-date.ts';
import { pinnedClockAt } from '../../domain/scheduling/zoned-clock.ts';
import type { LocalDate } from '../../domain/shared/types.ts';
import { jmaBulletins, jmaCondition, type JmaThreeHourPeriod } from '../../../server/appliance-care-api/src/weather/jma-forecast.mjs';
import type { MetMeasurements, MetWeatherInterval } from '../../../server/appliance-care-api/src/weather/forecast.mjs';
import { forecastDetailDays, openMeteoConditionAt, openMeteoDayTemperatures, openMeteoPointAndPreviousRain } from '../../../server/appliance-care-api/src/weather/open-meteo-details.mjs';
import { openMeteoRainPeriod } from '../../../server/appliance-care-api/src/weather/open-meteo-rain.mjs';

const HOUR = 3_600_000;
export const homeWeatherDate = (now: number) => pinnedClockAt(now, 'Asia/Tokyo').date;
export type HomeForecastBackdrop = 'clear' | 'overcast' | 'rain' | 'clear-night';

function conditionLabel(symbol: string | null) {
  const condition = symbol?.replace(/_(?:day|night|polartwilight)$/u, '') ?? '';
  if (condition.includes('thunder')) return '雷';
  if (condition.includes('sleet')) return 'みぞれ';
  if (condition.includes('snow')) return '雪';
  if (condition.includes('rain')) return '雨';
  switch (condition) {
    case 'clearsky': case 'fair': return '晴れ';
    case 'partlycloudy': return '晴れ時々くもり';
    case 'cloudy': return 'くもり';
    case 'fog': return '霧';
    default: return null;
  }
}

export function homeForecastAt(cache: RegionalWeatherCache, now: number) {
  const sources = weatherDisplaySources(cache, now);
  if (!Number.isFinite(sources.expires)) return null;
  let current: { start: number; end: number; condition: string | null; probability: number | null; night: boolean } | undefined;
  let next = sources.expires;
  for (const interval of sources.met?.intervals ?? []) {
    if (interval.end <= now) continue;
    const condition = conditionLabel(interval.symbol);
    if (condition === null) continue;
    if (interval.start > now) {
      next = Math.min(next, interval.start);
      continue;
    }
    const span = interval.end - interval.start;
    if (!current || span < current.end - current.start || span === current.end - current.start && interval.start > current.start) {
      current = { start: interval.start, end: interval.end, condition, probability: null, night: interval.symbol?.endsWith('_night') === true };
    }
  }
  const day = homeWeatherDate(now);
  const official = officialWeatherAt(cache, day, now);
  const periods = jmaRainForDay(cache, day, now);
  const rain = periods.find(period => period.start <= now && now < period.end);
  // A short-range forecast can supersede a daily fallback before the daily period ends.
  next = Math.min(next, startOfForecastDay(addDays(day, 1)));
  for (const period of periods) if (period.start > now) next = Math.min(next, period.start);
  const condition = official ? jmaCondition(official.icon) ?? current?.condition ?? null : current?.condition ?? null;
  let localCondition: string | undefined;
  for (const period of sources.short?.periods ?? []) {
    if (!period.condition || period.end <= now) continue;
    if (period.start > now) next = Math.min(next, period.start);
    else {
      localCondition = period.condition;
      next = Math.min(next, period.end);
      break;
    }
  }
  const backdropCondition = localCondition ?? current?.condition;
  const clear = backdropCondition === '晴れ' || backdropCondition === '快晴';
  const backdrop: HomeForecastBackdrop | null = backdropCondition === '雨'
    ? 'rain'
    : clear ? current?.night ? 'clear-night' : 'clear' : backdropCondition ? 'overcast' : null;
  if (official || rain) return { forecast: { condition, probability: rain?.probability ?? null, night: current?.night === true },
    backdrop, next: Math.min(next, current?.end ?? Infinity, rain?.end ?? Infinity) };
  return { forecast: current ? { condition: current.condition, probability: current.probability, night: current.night } : null,
    backdrop, next: Math.min(next, current?.end ?? next) };
}

export type HomeForecastDay = { date: LocalDate; condition: string | null; probability?: number; noonTemperature?: number };

export type ForecastPeriod = { start: number; end: number; condition: string | null; probability: number | null; amount: number | null; night: boolean };

const startOfForecastDay = (date: LocalDate) => Date.parse(`${date}T00:00:00+09:00`);

export function homeLaundryRainAt(cache: RegionalWeatherCache, now: number) {
  const { met, openMeteoDetails, expires } = weatherDisplaySources(cache, now);
  if (!met && !openMeteoDetails) return null;
  const date = homeWeatherDate(now);
  const currentHour = Math.floor(now / HOUR) * HOUR;
  const end = startOfForecastDay(addDays(date, 1));
  const metHours = new Map((met?.intervals ?? []).filter(interval => interval.start >= currentHour && interval.start < end
    && interval.end - interval.start === HOUR && conditionLabel(interval.symbol) !== null).map(interval => [interval.start, interval.symbol]));
  const rainAt = (hour: number) => {
    const symbol = metHours.get(hour);
    // The Open-Meteo rain condition at the ending timestamp describes the preceding hour.
    if (symbol) return symbol.includes('rain');
    const condition = openMeteoDetails && openMeteoConditionAt(openMeteoDetails, hour + HOUR);
    return condition ? condition === '雨' : undefined;
  };
  let previous = rainAt(currentHour);
  for (let hour = currentHour + HOUR; hour < end; hour += HOUR) {
    const rain = rainAt(hour);
    if (rain && previous !== true) {
      const localHour = (hour - startOfForecastDay(date)) / HOUR;
      return { date, text: previous === false ? `${localHour}時ごろから雨予報` : `${localHour}時台に雨予報`, next: Math.min(hour, expires) };
    }
    previous = rain;
  }
  return null;
}

export function jmaRainForDay(cache: RegionalWeatherCache, date: LocalDate, now: number) {
  const today = homeWeatherDate(now);
  if (date < today) return [];
  const { short, weekly } = jmaBulletins(cache.jma, now);
  const from = startOfForecastDay(date);
  const through = startOfForecastDay(addDays(date, 1));
  const coversDay = (row: { start: number; end: number }) => row.start >= from && row.end <= through;
  const periods = date <= addDays(today, 1) ? short?.rain.filter(coversDay) ?? [] : [];
  const daily = weekly?.rain.find(coversDay);
  return daily && periods.length < 4 ? [...periods, daily] : periods;
}

function officialWeatherAt(cache: RegionalWeatherCache, date: LocalDate, now: number) {
  const { short, weekly } = jmaBulletins(cache.jma, now);
  return short?.weather.find(value => value.date === date) ?? weekly?.weather.find(value => value.date === date);
}

function metWeatherAtNoon(intervals: MetWeatherInterval[], noon: number) {
  let best: { condition: string; span: number; start: number } | undefined;
  for (const interval of intervals) {
    if (interval.start > noon || interval.end <= noon) continue;
    const condition = conditionLabel(interval.symbol);
    if (!condition) continue;
    const span = interval.end - interval.start;
    if (!best || span < best.span || span === best.span && interval.start > best.start) best = { condition, span, start: interval.start };
  }
  return best?.condition ?? null;
}

function metDailyExtreme(intervals: MetWeatherInterval[], start: number, end: number, kind: 'max' | 'min') {
  const measurement = kind === 'max' ? 'air_temperature_max' : 'air_temperature_min';
  const combine = kind === 'max' ? Math.max : Math.min;
  // Only values with the same day's coverage can stand in for a daily high/low.
  const extremes = new Map<number, number>([[start, kind === 'max' ? -Infinity : Infinity]]);
  for (const row of intervals.filter(row => row.start >= start && row.end <= end).sort((a, b) => a.start - b.start)) {
    const value = row.details?.[measurement];
    const previous = extremes.get(row.start);
    if (value === undefined || previous === undefined || extremes.has(row.end)) continue;
    extremes.set(row.end, combine(previous, value));
  }
  return extremes.get(end);
}

export function dailyWeatherAt(cache: RegionalWeatherCache, date: LocalDate, now: number) {
  const today = homeWeatherDate(now);
  if (date < today) return null;
  const preferOfficial = date <= addDays(today, 1);
  const { short, weekly, met, openMeteoDetails } = weatherDisplaySources(cache, now);
  const official = officialWeatherAt(cache, date, now);
  const from = startOfForecastDay(date);
  const through = startOfForecastDay(addDays(date, 1));
  const officialCondition = official ? jmaCondition(official.icon) : null;
  const localCondition = met ? metWeatherAtNoon(met.intervals, from + 12 * HOUR) : null;
  const primaryCondition = preferOfficial ? officialCondition ?? localCondition : localCondition ?? officialCondition;
  const condition = primaryCondition ?? (openMeteoDetails ? openMeteoConditionAt(openMeteoDetails, from + 12 * HOUR) : null);
  const temperature = (kind: 'max' | 'min') => {
    const officialValue = short?.temperature.find(row => row.date === date && row.kind === kind)?.value
      ?? weekly?.temperature.find(row => row.date === date && row.kind === kind)?.value;
    if (preferOfficial && officialValue !== undefined) return officialValue;
    const primary = (met ? metDailyExtreme(met.intervals, from, through, kind) : undefined) ?? officialValue;
    if (primary !== undefined || !openMeteoDetails) return primary;
    const hours = openMeteoDayTemperatures(openMeteoDetails, from);
    if (!hours) return undefined;
    return (kind === 'max' ? Math.max : Math.min)(...hours);
  };
  const high = temperature('max');
  const low = temperature('min');
  if (condition === null && high === undefined && low === undefined) return null;
  return { condition, text: official && officialCondition !== null && (preferOfficial || localCondition === null) ? official.text : condition, high, low };
}

const hasWeather = (interval: RegionalWeatherCache['forecast']['intervals'][number]) =>
  conditionLabel(interval.symbol) !== null || interval.precipitationMm !== null || interval.precipitationProbability !== null;

type DisplayInterval = MetWeatherInterval & {
  condition: string | null; night: boolean; officialFallback?: true; windRange?: JmaThreeHourPeriod['windRange']; openMeteoProbability?: number;
};

export function weatherDetailsAt(cache: RegionalWeatherCache, date: LocalDate, now: number,
  { includeClosingPoint = false, preferHourlyTemperature = false, hourlyPresentation = false } = {}) {
  if (date < homeWeatherDate(now)) return [];
  const { met, short, openMeteo, openMeteoDetails } = weatherDisplaySources(cache, now);
  const dayStart = startOfForecastDay(date);
  const end = startOfForecastDay(addDays(date, 1));
  const hourlyTemperature = preferHourlyTemperature && openMeteoDetails && Boolean(openMeteoDayTemperatures(openMeteoDetails, dayStart));
  const includesPoint = (time: number) => time >= dayStart && (time < end || includeClosingPoint && time === end);
  const readings = new Map<number, { time: number; details?: MetMeasurements; supplementalMetrics?: string[]; intervals: DisplayInterval[] }>();
  const dayHasOpeningForecast = met?.intervals.some(interval => interval.start === dayStart && hasWeather(interval));
  for (const interval of met?.intervals ?? []) {
    if (dayHasOpeningForecast && interval.start < dayStart) continue;
    if (interval.start >= end || interval.end <= dayStart || (!hasWeather(interval) && !interval.details)) continue;
    const reading = readings.get(interval.start) ?? { time: interval.start, intervals: [] };
    reading.intervals.push({ ...interval,
      precipitationProbability: hourlyPresentation && interval.end - interval.start === HOUR ? interval.precipitationProbability : null,
      condition: conditionLabel(interval.symbol), night: interval.symbol?.endsWith('_night') === true });
    readings.set(interval.start, reading);
  }
  for (const point of met?.points ?? []) {
    if (!includesPoint(point.time)) continue;
    let details = point.details;
    if (hourlyTemperature && details.air_temperature !== undefined) {
      details = { ...details };
      delete details.air_temperature;
      if (!Object.keys(details).length) continue;
    }
    const reading = readings.get(point.time);
    if (reading) reading.details = details;
    else readings.set(point.time, { time: point.time, details, intervals: [] });
  }
  for (const point of short?.points ?? []) {
    if (hourlyTemperature || !includesPoint(point.time)) continue;
    const reading = readings.get(point.time) ?? { time: point.time, intervals: [] };
    if (reading.details?.air_temperature !== undefined) continue;
    reading.details = { ...reading.details, air_temperature: point.value };
    readings.set(point.time, reading);
  }
  for (const period of short?.periods ?? []) {
    if (period.start < dayStart || period.end > end) continue;
    const metHours = [0, 1, 2].map(offset => readings.get(period.start + offset * HOUR)?.details);
    const windRange = metHours.some(value => value?.wind_speed === undefined) ? period.windRange : undefined;
    const direction = metHours.some(value => value?.wind_from_direction === undefined) ? period.direction : undefined;
    const condition = period.condition === '曇り' ? 'くもり' : period.condition ?? null;
    if (!condition && windRange === undefined && direction === undefined) continue;
    const reading = readings.get(period.start) ?? { time: period.start, intervals: [] };
    reading.intervals.push({ start: period.start, end: period.end, symbol: null, precipitationMm: null,
      precipitationProbability: null, condition, night: false, officialFallback: true, windRange,
      ...(direction === undefined ? {} : { details: { wind_from_direction: direction } }) });
    readings.set(period.start, reading);
  }
  if (openMeteoDetails) {
    const primaryRain = (met?.intervals ?? []).filter(interval =>
      interval.precipitationMm !== null && interval.end > dayStart && interval.start < end
      && (!hourlyPresentation || interval.end - interval.start === HOUR));
    const officialWind = (short?.periods ?? []).filter(period =>
      (period.direction !== undefined || period.windRange !== undefined) && period.end > dayStart && period.start < end);
    for (let time = dayStart; time <= end; time += HOUR) {
      const supplemental = openMeteoPointAndPreviousRain(openMeteoDetails, time);
      if (!supplemental) continue;
      if (includesPoint(time)) {
        const reading = readings.get(time) ?? { time, intervals: [] };
        const { details } = supplemental;
        const wind = officialWind.find(period => period.start <= time && time < period.end);
        if (!hourlyPresentation && wind?.direction !== undefined) delete details.wind_from_direction;
        if (!hourlyPresentation && wind?.windRange !== undefined) delete details.wind_speed;
        const supplementalMetrics = Object.keys(details).filter(metric => reading.details?.[metric] === undefined);
        if (supplementalMetrics.length) {
          reading.details = { ...details, ...reading.details };
          reading.supplementalMetrics = supplementalMetrics;
          readings.set(time, reading);
        }
      }
      const start = time - HOUR;
      if (start >= dayStart && supplemental.previousRain !== undefined
        && !primaryRain.some(period => period.start < time && period.end > start)) {
        const reading = readings.get(start) ?? { time: start, intervals: [] };
        reading.intervals.push({ start, end: time, precipitationMm: supplemental.previousRain,
          precipitationProbability: null, symbol: null, condition: null, night: false });
        readings.set(start, reading);
      }
    }
  }
  const officialRain = jmaRainForDay(cache, date, now);
  for (const row of officialRain) {
    const reading = readings.get(row.start) ?? { time: row.start, intervals: [] };
    reading.intervals.push({ start: row.start, end: row.end, symbol: null, precipitationMm: null,
      precipitationProbability: row.probability, condition: null, night: false });
    readings.set(row.start, reading);
  }
  if (!officialRain.length && openMeteo) for (const [index, probability] of openMeteo.values.entries()) {
    const start = openMeteo.from + index * openMeteoRainPeriod;
    if (probability === null || start < dayStart || start + openMeteoRainPeriod > end) continue;
    const reading = readings.get(start) ?? { time: start, intervals: [] };
    reading.intervals.push({ start, end: start + openMeteoRainPeriod, symbol: null, precipitationMm: null,
      precipitationProbability: null, condition: null, night: false, openMeteoProbability: probability });
    readings.set(start, reading);
  }
  return [...readings.values()].sort((a, b) => a.time - b.time);
}

export function homeForecastHasDetails(cache: RegionalWeatherCache, date: LocalDate, now: number) {
  return weatherDetailsAt(cache, date, now).length > 0 || dailyWeatherAt(cache, date, now) !== null;
}

/** Show a single sequence of actual provider periods so overlapping totals aren't counted twice. */
export function homeForecastDetailsAt(cache: RegionalWeatherCache, date: LocalDate, now: number): ForecastPeriod[] {
  const { met } = weatherDisplaySources(cache, now);
  if (!met) return [];
  const start = Math.max(startOfForecastDay(date), now);
  const end = startOfForecastDay(addDays(date, 1));
  if (start >= end) return [];
  const candidates = met.intervals.filter(interval => interval.start < end && interval.end > start && hasWeather(interval))
    .sort((a, b) => Math.max(start, a.start) - Math.max(start, b.start)
      || (a.end - a.start) - (b.end - b.start) || b.start - a.start);
  const periods: ForecastPeriod[] = [];
  let through = -Infinity;
  for (const interval of candidates) {
    if (interval.start < through) continue;
    periods.push({ start: interval.start, end: interval.end, condition: conditionLabel(interval.symbol),
      probability: interval.precipitationProbability, amount: interval.precipitationMm, night: interval.symbol?.endsWith('_night') === true });
    through = interval.end;
  }
  return periods;
}

/** The API exposes time windows. Represent each Japanese civil day by its noon forecast. */
export function homeWeeklyForecastAt(cache: RegionalWeatherCache, now: number) {
  return forecastDaysAt(cache, now, false);
}

export function detailedForecastDaysAt(cache: RegionalWeatherCache, now: number) {
  return forecastDaysAt(cache, now, true);
}

function forecastDaysAt(cache: RegionalWeatherCache, now: number, detail: boolean) {
  const { met, weekly, expires, openMeteoDetails } = weatherDisplaySources(cache, now);
  if (!Number.isFinite(expires)) return null;
  const today = homeWeatherDate(now);
  let length = 7;
  if (detail) {
    let latest = startOfForecastDay(today);
    for (const row of met?.intervals ?? []) if (hasWeather(row) || row.details) latest = Math.max(latest, row.end - 1);
    for (const point of met?.points ?? []) latest = Math.max(latest, point.time);
    if (openMeteoDetails) {
      let from = openMeteoDetails.from;
      for (const block of [openMeteoDetails, openMeteoDetails.later, openMeteoDetails.lastDay]) {
        if (!block) break;
        for (const [metric, values] of Object.entries(block.series)) {
          const last = values.findLastIndex(value => value !== null);
          if (last >= 0) latest = Math.max(latest, from + last * HOUR - (metric === 'precipitationMm' ? 1 : 0));
        }
        from += block.length * HOUR;
      }
    }
    const possibleDays = forecastDetailDays + (openMeteoDetails?.lastDay ? 1 : 0);
    length = Math.min(possibleDays, Math.max(length, 1 + Math.floor((latest - startOfForecastDay(today)) / (24 * HOUR))));
  }
  const days = Array.from({ length }, (_, index): HomeForecastDay => {
    const date = addDays(today, index);
    const noon = startOfForecastDay(date) + 12 * HOUR;
    const local = met ? metWeatherAtNoon(met.intervals, noon) : null;
    const row = officialWeatherAt(cache, date, now);
    const official = row ? jmaCondition(row.icon) : null;
    const dailyProbability = weekly?.rain.find(period => period.start === startOfForecastDay(date) && period.end > now)?.probability;
    const primaryCondition = index < 2 ? official ?? local : local ?? official;
    const condition = primaryCondition ?? (detail && openMeteoDetails ? openMeteoConditionAt(openMeteoDetails, noon) : null);
    const noonTemperature = detail && condition === null ? met?.points?.find(point => point.time === noon)?.details.air_temperature
      ?? (openMeteoDetails && openMeteoPointAndPreviousRain(openMeteoDetails, noon)?.details.air_temperature) : undefined;
    return { date, condition, ...(typeof noonTemperature === 'number' ? { noonTemperature } : {}), ...(dailyProbability === undefined ? {} : { probability: dailyProbability }) };
  });
  return { days, next: Math.min(expires, startOfForecastDay(addDays(today, 1))) };
}
