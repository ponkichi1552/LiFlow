import { weatherCacheFreshness, type RegionalWeatherCache } from './met-server-provider.ts';
import { addDays } from '../../domain/scheduling/local-date.ts';
import { pinnedClockAt } from '../../domain/scheduling/zoned-clock.ts';
import type { LocalDate } from '../../domain/shared/types.ts';

const displayMaxAge = 72 * 3_600_000;
const displayExpires = (cache: RegionalWeatherCache) => Math.min(Date.parse(cache.checkedAt), Date.parse(cache.forecast.generatedAt)) + displayMaxAge + 1;
export const homeWeatherDate = (now: number) => pinnedClockAt(now, 'Asia/Tokyo').date;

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
  if (!weatherCacheFreshness(cache, now).display) return null;
  let current: { start: number; end: number; condition: string | null; probability: number | null } | undefined;
  let next = displayExpires(cache);
  for (const interval of cache.forecast.intervals) {
    if (interval.end <= now) continue;
    const condition = conditionLabel(interval.symbol);
    const probability = interval.precipitationProbability;
    if (condition === null && probability === null) continue;
    if (interval.start > now) {
      next = Math.min(next, interval.start);
      continue;
    }
    const span = interval.end - interval.start;
    if (!current || span < current.end - current.start || span === current.end - current.start && interval.start > current.start) {
      current = { start: interval.start, end: interval.end, condition, probability };
    }
  }
  return { forecast: current ? { condition: current.condition, probability: current.probability } : null,
    next: Math.min(next, current?.end ?? next) };
}

export type HomeForecastDay = { date: LocalDate; condition: string | null };

/** The API exposes time windows. Represent each Japanese civil day by its noon forecast. */
export function homeWeeklyForecastAt(cache: RegionalWeatherCache, now: number) {
  if (!weatherCacheFreshness(cache, now).display) return null;
  const today = homeWeatherDate(now);
  const days = Array.from({ length: 7 }, (_, index): HomeForecastDay => {
    const date = addDays(today, index);
    const noon = Date.parse(`${date}T12:00:00+09:00`);
    const row = cache.forecast.intervals.reduce<{ condition: string; span: number; start: number } | null>((best, interval) => {
      if (interval.start > noon || interval.end <= noon) return best;
      const condition = conditionLabel(interval.symbol);
      if (condition === null) return best;
      const span = interval.end - interval.start;
      return !best || span < best.span || span === best.span && interval.start > best.start ? { condition, span, start: interval.start } : best;
    }, null);
    return { date, condition: row?.condition ?? null };
  });
  return { days, next: Math.min(displayExpires(cache), Date.parse(`${addDays(today, 1)}T00:00:00+09:00`)) };
}
