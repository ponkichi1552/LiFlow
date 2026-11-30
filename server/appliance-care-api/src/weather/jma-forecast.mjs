import { japanWeatherDayStart } from './forecast-details.mjs';

const hour = 3_600_000;
const day = 24 * hour;
const codePattern = /^\d{6}$/u;
const datePattern = /^\d{4}-\d{2}-\d{2}$/u;
const temperature = row => row && typeof row.name === 'string' && row.name.length <= 40 && Number.isFinite(row.value) && Math.abs(row.value) <= 80;
const conditions = new Set(['晴れ', 'くもり', '曇り', '雨', '雪', '雨または雪']);

function validWindRange(range) {
  return Array.isArray(range) && range.length === 2 && Number.isFinite(range[0]) && range[0] >= 0
    && range[0] <= 200 && (range[1] === null || Number.isFinite(range[1]) && range[1] >= range[0] && range[1] <= 200);
}

function validBulletin(value, duration) {
  return value && Number.isSafeInteger(value.issued) && Array.isArray(value.weather) && value.weather.length <= 48
    && Array.isArray(value.rain) && value.rain.length <= 96 && Array.isArray(value.temperature) && value.temperature.length <= 40
    && value.weather.every(row => validArea(row) && datePattern.test(row.date) && typeof row.text === 'string'
      && row.text.length <= 80 && /^[1234]\d{2}$/u.test(row.icon))
    && value.rain.every(row => validArea(row) && Number.isSafeInteger(row.start) && row.end - row.start === duration
      && Number.isInteger(row.probability) && row.probability >= 0 && row.probability <= 100)
    && value.temperature.every(row => temperature(row) && datePattern.test(row.date) && (row.kind === 'min' || row.kind === 'max'))
    && (value.points === undefined || Array.isArray(value.points) && value.points.length <= 512
      && value.points.every(row => temperature(row) && Number.isSafeInteger(row.time)))
    && (value.periods === undefined || Array.isArray(value.periods) && value.periods.length <= 512
      && value.periods.every(row => validArea(row) && Number.isSafeInteger(row.start) && row.end - row.start === 3 * hour
        && (row.condition === undefined || conditions.has(row.condition))
        && (row.direction === undefined || Number.isInteger(row.direction) && row.direction >= 0 && row.direction < 360)
        && (row.windRange === undefined || validWindRange(row.windRange))));
}

function validArea(row) {
  return row && codePattern.test(row.code) && typeof row.name === 'string' && row.name.length <= 40;
}

export function validJmaForecast(value) {
  return value && codePattern.test(value.office) && ['short', 'weekly'].some(key => value[key])
    && (value.short === null || validBulletin(value.short, 6 * hour))
    && (value.weekly === null || validBulletin(value.weekly, day));
}

function shortScope(areaCode, row) {
  return row.code === areaCode;
}

function weeklyScope(office, areaCode, row) {
  return row.code === areaCode || row.code === office
    || office === '130000' && row.code === '130100' && ['130020', '130030'].includes(areaCode);
}

export function selectJmaForecast(value, office, areaCode, municipality) {
  if (!validJmaForecast(value) || value.office !== office) return null;
  // A named observation station is used only for its municipality. Area-wide
  // weather and probability retain the published forecast-area name.
  const stationMatches = name => municipality === name || municipality.startsWith(`${name}市`)
    || municipality === `${name}町` || municipality === `${name}村`;
  const select = (bulletin, scope) => bulletin ? {
    issued: bulletin.issued,
    weather: bulletin.weather.filter(scope),
    rain: bulletin.rain.filter(scope),
    temperature: bulletin.temperature.filter(row => stationMatches(row.name)),
    ...(bulletin.points ? { points: bulletin.points.filter(row => stationMatches(row.name)) } : {}),
    ...(bulletin.periods ? { periods: bulletin.periods.filter(scope) } : {}),
  } : null;
  return { office, short: select(value.short, row => shortScope(areaCode, row)),
    weekly: select(value.weekly, row => weeklyScope(office, areaCode, row)) };
}

export function jmaBulletins(forecast, now) {
  if (!forecast) return { short: null, weekly: null };
  const valid = (bulletin, maxAge) => bulletin && bulletin.issued <= now && now - bulletin.issued <= maxAge ? bulletin : null;
  return { short: valid(forecast.short, 24 * hour), weekly: valid(forecast.weekly, 36 * hour) };
}

export function retainJmaForecastDay(next, previous, now) {
  const start = japanWeatherDayStart(now);
  const today = new Date(start + 9 * hour).toISOString().slice(0, 10);
  const weather = next.weather.filter(row => row.date >= today);
  const temperature = next.temperature.filter(row => row.date >= today);
  const retain = (incoming, saved, stamp, through, area) => {
    const rows = incoming.filter(row => stamp(row) >= start);
    const present = new Set(rows.map(row => `${area(row)}:${stamp(row)}`));
    for (const row of saved ?? []) {
      const key = `${area(row)}:${stamp(row)}`;
      if (stamp(row) >= start && through(row) <= now && !present.has(key)) {
        rows.push(row);
        present.add(key);
      }
    }
    return rows.length === incoming.length && rows.every((row, index) => row === incoming[index]) ? incoming : rows;
  };
  const rain = retain(next.rain, previous?.rain, row => row.start, row => row.end, row => row.code);
  const points = next.points && retain(next.points, previous?.points, row => row.time, row => row.time, row => row.name);
  const periods = next.periods && retain(next.periods, previous?.periods, row => row.start, row => row.end, row => row.code);
  return weather.length === next.weather.length && temperature.length === next.temperature.length && rain === next.rain
    && points === next.points && periods === next.periods ? next : { ...next, weather, rain, temperature,
      ...(points ? { points } : {}), ...(periods ? { periods } : {}) };
}

export function jmaCondition(code) {
  if (code === '100' || code === '123' || code === '124') return '晴れ';
  if (code === '101') return '晴れ時々くもり';
  if (code.startsWith('1')) return '晴れ';
  if (code.startsWith('2')) return 'くもり';
  if (code.startsWith('3')) return '雨';
  if (code.startsWith('4')) return '雪';
  return null;
}
