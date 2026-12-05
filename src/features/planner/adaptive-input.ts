import moment from 'moment-timezone';
import type { LocalDate, Weekday } from '../../domain/shared/types';
import type { CalendarEvent, CalendarException } from '../../domain/calendar/events';
import type { AdaptivePlacementDay, InstantSpan } from '../../domain/scheduling/adaptive/placement';
import { unionInstantSpans } from '../../domain/scheduling/adaptive/placement.ts';
import { addDays, daysBetween, parseLocalDate, weekdayOf } from '../../domain/scheduling/local-date.ts';
import { localCalendarIntervals } from '../calendar/local-availability.ts';
import { localDayBoundary } from '../../domain/scheduling/local-day-boundary.ts';
import { v2WallTimeCandidates } from '../sharing/v2/local-time.ts';
import type { MetForecast } from '../../../server/appliance-care-api/src/weather/forecast.mjs';
import { defaultDayTypeBands, snapshotDayTypeCapacity } from './day-type-capacity.ts';
import type { DayTypeCapacity } from './day-type-capacity';

export interface AdaptiveAllowedBand { startMinute: number; endMinute: number }
export interface AdaptiveDayOverride {
  date: LocalDate; holiday?: boolean; maximumMinutes?: number; allowedBands?: readonly AdaptiveAllowedBand[];
}
export interface AdaptiveLocalPreferences {
  restDays: readonly Weekday[]; heavyLimit: number; normalLimit: number; maximumMinutes?: number;
  allowedBands: readonly (AdaptiveAllowedBand & { weekday: Weekday })[];
  dayOverrides: readonly AdaptiveDayOverride[];
  dayTypes?: DayTypeCapacity;
}
const checkMinutes = (value: number | undefined) => value === undefined || Number.isFinite(value) && value >= 0;
function checkedBands(bands: readonly AdaptiveAllowedBand[]) {
  if (!Array.isArray(bands) || bands.length > 56 || bands.some(band => !Number.isSafeInteger(band.startMinute)
    || !Number.isSafeInteger(band.endMinute) || band.startMinute < 0 || band.endMinute > 1440 || band.startMinute >= band.endMinute)) throw new Error('家事の実施可能時間帯を確認してください。');
  return bands;
}

interface DailyIntervals {
  bounds: InstantSpan;
  bandKey: string;
  allowed: readonly InstantSpan[];
  unresolved: boolean;
}

// Calendar and weather edits keep most wall-clock intervals unchanged. Keep only
// one zone and an overlapping range of days, without retaining any event data.
let cachedZone: { timeZone: string; offsets: readonly number[]; untils: readonly number[]; days: Map<LocalDate, DailyIntervals> } | undefined;

function intervalCache(timeZone: string) {
  const zone = moment.tz.zone(timeZone);
  if (!zone) throw new RangeError('Unsupported calendar timezone');
  if (cachedZone?.timeZone !== timeZone || cachedZone.offsets !== zone.offsets || cachedZone.untils !== zone.untils) {
    cachedZone = { timeZone, offsets: zone.offsets, untils: zone.untils, days: new Map() };
  }
  return cachedZone.days;
}

function resolveDailyIntervals(date: LocalDate, nextDate: LocalDate, timeZone: string,
  bands: readonly AdaptiveAllowedBand[], bandKey: string, cache: Map<LocalDate, DailyIntervals>) {
  const known = cache.get(date);
  if (known?.bandKey === bandKey) return known;
  const bounds = known?.bounds ?? { start: localDayBoundary(date, timeZone), end: localDayBoundary(nextDate, timeZone) };
  const allowed: InstantSpan[] = [];
  let unresolved = bounds.start >= bounds.end;
  if (!unresolved) {
    const at = (value: number) => v2WallTimeCandidates({ date: value === 1440 ? nextDate : date,
      hour: value === 1440 ? 0 : Math.floor(value / 60), minute: value % 60, timeZone });
    for (const band of bands) {
      const start = at(band.startMinute); const end = at(band.endMinute);
      if (start.length !== 1 || end.length !== 1 || start[0] >= end[0]) { unresolved = true; break; }
      allowed.push({ start: start[0], end: end[0] });
    }
  }
  const result = { bounds, bandKey, allowed: unresolved ? [] : unionInstantSpans(allowed), unresolved };
  cache.set(date, result);
  if (cache.size > 512) cache.delete(cache.keys().next().value!);
  return result;
}

/** Private, offline-capable geometry; it never sends calendar contents or requires a login. */
export function prepareAdaptivePlacementInput(input: {
  from: LocalDate; through: LocalDate; timeZone: string; preferences: AdaptiveLocalPreferences;
  events: readonly CalendarEvent[]; exceptions: readonly CalendarException[]; busy?: readonly InstantSpan[];
  weatherForecast?: MetForecast;
  fingerprint(value: unknown): string;
}) {
  parseLocalDate(input.from); parseLocalDate(input.through);
  if (input.from > input.through || daysBetween(input.from, input.through) > 366) throw new Error('家事を配置する期間を確認してください。');
  const own = input.preferences;
  if (!Array.isArray(own.restDays) || own.restDays.length > 7 || own.restDays.some(day => !Number.isSafeInteger(day) || day < 1 || day > 7)
    || !Number.isSafeInteger(own.heavyLimit) || own.heavyLimit < 0 || !Number.isSafeInteger(own.normalLimit) || own.normalLimit < 0
    || !checkMinutes(own.maximumMinutes) || !Array.isArray(own.dayOverrides) || own.dayOverrides.length > 3660) throw new Error('休日と日別の家事設定を確認してください。');
  checkedBands(own.allowedBands);
  const dayTypes = own.dayTypes === undefined ? undefined : snapshotDayTypeCapacity(own.dayTypes);
  const weekdayBands = new Map<Weekday, AdaptiveAllowedBand[]>();
  for (const band of own.allowedBands) {
    if (!Number.isSafeInteger(band.weekday) || band.weekday < 1 || band.weekday > 7) throw new Error('時間帯の曜日を確認してください。');
    weekdayBands.set(band.weekday, [...(weekdayBands.get(band.weekday) ?? []), band]);
  }
  const overrides = new Map<LocalDate, AdaptiveDayOverride>();
  for (const day of own.dayOverrides) {
    parseLocalDate(day.date);
    if (overrides.has(day.date) || day.holiday !== undefined && typeof day.holiday !== 'boolean' || !checkMinutes(day.maximumMinutes)) throw new Error('日別の休日・時間設定を確認してください。');
    if (day.allowedBands !== undefined) checkedBands(day.allowedBands); overrides.set(day.date, day);
  }
  const cache = intervalCache(input.timeZone);
  const defaultWorkday = own.allowedBands.length ? [] : defaultDayTypeBands('workday');
  const defaultHoliday = own.allowedBands.length ? [] : defaultDayTypeBands('holiday');
  const bandKeys = new Map<readonly AdaptiveAllowedBand[], string>();
  const days: AdaptivePlacementDay[] = []; const unresolvedDates: LocalDate[] = [];
  let weekday = weekdayOf(input.from);
  for (let date = input.from, nextDate = addDays(date, 1); date <= input.through;
    date = nextDate, nextDate = addDays(date, 1), weekday = (weekday % 7 + 1) as Weekday) {
    const override = overrides.get(date);
    const holiday = override?.holiday ?? own.restDays.includes(weekday);
    const capacity = dayTypes?.[holiday ? 'holiday' : 'workday'];
    // Explicit empty bands forbid work; only unconfigured days use the approved initial hours.
    const bands = override?.allowedBands ?? capacity?.allowedBands ?? weekdayBands.get(weekday) ?? (holiday ? defaultHoliday : defaultWorkday);
    let bandKey = bandKeys.get(bands);
    if (bandKey === undefined) {
      bandKey = JSON.stringify(bands.map(({ startMinute, endMinute }) => [startMinute, endMinute]));
      bandKeys.set(bands, bandKey);
    }
    const { bounds, allowed, unresolved } = resolveDailyIntervals(date, nextDate, input.timeZone, bands, bandKey, cache);
    if (unresolved) unresolvedDates.push(date);
    if (bounds.start >= bounds.end) continue;
    // The result belongs to the caller. A later plan must see the original intervals.
    days.push({ date, bounds: { ...bounds }, allowed: allowed.map(span => ({ ...span })), holiday,
      maximumMinutes: override?.maximumMinutes ?? capacity?.maximumMinutes ?? own.maximumMinutes, heavyLimit: own.heavyLimit, normalLimit: own.normalLimit });
  }
  const busy = unionInstantSpans([...localCalendarIntervals(input.events, input.exceptions, input.from, input.through, input.timeZone), ...(input.busy ?? [])]);
  const holidaysConfigured = own.restDays.length > 0 || days.some(day => day.holiday);
  // Exact intervals, not daily totals: moving an equally long event can invalidate a slot.
  // The local input marker uses fixed positions for the validated daily values.
  // Keep absolute boundaries in the marker, including days affected by civil-clock changes.
  const dayValues = days.map(day => [day.date, day.bounds.start, day.bounds.end,
    day.allowed.map(span => [span.start, span.end]), day.holiday, day.maximumMinutes, day.heavyLimit, day.normalLimit]);
  const revision = input.fingerprint(['adaptive-input-v2', input.timeZone, dayValues, busy, holidaysConfigured]);
  return { days, busy, holidaysConfigured, unresolvedDates, revision, ...(input.weatherForecast ? { weatherForecast: input.weatherForecast } : {}) };
}
