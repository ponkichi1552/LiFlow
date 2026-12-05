import type { ChoreLoad } from '../../chores/types';
import type { LocalDate } from '../../shared/types';
import { addDays, daysBetween, parseLocalDate } from '../local-date.ts';
import { adaptiveWindowRadius, roundedAdaptiveDays } from './models.ts';
import { createMetWeatherEvaluator } from '../../../../server/appliance-care-api/src/weather/forecast.mjs';
import type { MetForecast } from '../../../../server/appliance-care-api/src/weather/forecast.mjs';
export { adaptiveWindowRadius } from './models.ts';

export interface InstantSpan { start: number; end: number }
export interface AdaptivePlacementDay {
  date: LocalDate; bounds: InstantSpan; allowed: readonly InstantSpan[]; holiday: boolean;
  maximumMinutes?: number; heavyLimit: number; normalLimit: number;
}
export interface AdaptiveRoundPlacement {
  id: string; originalBaseDate: LocalDate; placedBaseDate: LocalDate; recommendedDate: LocalDate;
  basicWindow: { from: LocalDate; through: LocalDate } | null;
  displayedWindow: { from: LocalDate; through: LocalDate } | null;
  slot: InstantSpan | null; fallback: boolean;
  /** Explicit calendar placement stays fixed until its round is completed or edited. */
  manualDate?: LocalDate;
  /** An explicit user-entered interval, unlike a hidden allocation slot. */
  manualTime?: true;
  calendarTimeIssue?: true;
}
export interface AdaptivePlacementTask {
  id: string; choreId: string; baseDate: LocalDate; periodDays: number; minutes: number | null; load: ChoreLoad;
  purpose: 'initial' | 'nextRound' | 'automatic' | 'direct'; previous?: AdaptiveRoundPlacement;
  lastCompletedDate?: LocalDate; fixedDaily: boolean; windowRadiusDays?: number;
  holidayPriority?: boolean;
  preferHolidayWithinWindow?: boolean;
  weatherSensitive?: boolean;
  outdoorDrying?: LaundryDryingWindow;
  /** When reopening an automatically allocated round, keep its feasible issued slot. */
  retainFeasibleSlot?: boolean;
  searchNearbyIfBlocked?: boolean;
  searchWeeklyIfBooked?: boolean;
}
export interface LaundryDryingWindow { minutes: number; allowsIndoor: boolean }
export interface AdaptivePlacementLoad {
  roundId: string; date: LocalDate; minutes: number | null; load: ChoreLoad; slot: InstantSpan | null;
}
interface DayLoad { minutes: number; heavy: number; normal: number; count: number }
interface WindowCandidate { base: LocalDate; from: LocalDate; through: LocalDate }
const minute = 60_000;
type WeatherEvaluator = NonNullable<ReturnType<typeof createMetWeatherEvaluator>>;

function firstWeatherBoundaryAtOrAfter(boundaries: readonly number[], time: number, shift = 0) {
  let low = 0;
  let high = boundaries.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (boundaries[mid] - shift < time) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function adaptiveDryingSuitability(weather: WeatherEvaluator, slot: InstantSpan, drying: LaundryDryingWindow, partial?: { dry: boolean }): boolean | null {
  if (partial) partial.dry = false;
  const from = slot.end;
  const through = from + drying.minutes * minute;
  const full = weather.evaluate(from, through).suitable;
  if (full !== null) return full;
  // A coverage gap cannot establish a dry window. An observed wet part can still rule it out.
  const first = Math.max(1, firstWeatherBoundaryAtOrAfter(weather.boundaries, from));
  for (let i = first; i < weather.boundaries.length && weather.boundaries[i - 1] < through; i++) {
    const start = Math.max(from, weather.boundaries[i - 1]);
    const end = Math.min(through, weather.boundaries[i]);
    if (start < end) {
      const result = weather.evaluate(start, end).suitable;
      if (result === false) return false;
      if (partial && result === true) partial.dry = true;
    }
  }
  return null;
}
const compareKey = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
const validSpan = (span: InstantSpan) => Number.isFinite(span.start) && Number.isFinite(span.end) && span.end > span.start;
function nonnegative(value: number) { return Number.isFinite(value) && value >= 0; }
export function unionInstantSpans(input: readonly InstantSpan[]): InstantSpan[] {
  const sorted = input.map(span => {
    const copy = { ...span }; if (!validSpan(copy)) throw new Error('予定の時間範囲を確認してください。'); return copy;
  }).sort((a, b) => a.start - b.start || a.end - b.end);
  const result: InstantSpan[] = [];
  for (const span of sorted) {
    const last = result.at(-1);
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else result.push(span);
  }
  return result;
}
/** Busy input is normalized once. Binary search avoids rescanning a whole calendar for each day. */
export function subtractInstantSpans(allowed: readonly InstantSpan[], unionBusy: readonly InstantSpan[]): InstantSpan[] {
  return unionInstantSpans(allowed).flatMap(span => {
    let low = 0; let high = unionBusy.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (unionBusy[mid].end <= span.start) low = mid + 1; else high = mid;
    }
    const free: InstantSpan[] = []; let start = span.start;
    for (let i = low; i < unionBusy.length && unionBusy[i].start < span.end; i++) {
      const busy = unionBusy[i];
      if (busy.start > start) free.push({ start, end: Math.min(busy.start, span.end) });
      start = Math.max(start, busy.end); if (start >= span.end) break;
    }
    if (start < span.end) free.push({ start, end: span.end }); return free;
  });
}
function reserveInstantSpan(union: InstantSpan[], span: InstantSpan) {
  let low = 0; let high = union.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (union[mid].end < span.start) low = mid + 1; else high = mid;
  }
  let end = low; const merged = { ...span };
  while (end < union.length && union[end].start <= merged.end) {
    merged.start = Math.min(merged.start, union[end].start);
    merged.end = Math.max(merged.end, union[end].end);
    end++;
  }
  union.splice(low, end - low, merged);
}
/** Saved once with the first real round; this seed is never a fabricated completion. */
export function initialAdaptiveBaseDate(input: { today: LocalDate; periodDays: number; ownerId: string; choreId: string;
  version: string; fingerprint(value: unknown): string }): LocalDate {
  parseLocalDate(input.today);
  if (!input.ownerId || !input.choreId || !input.version) throw new Error('初回予定の識別情報を確認してください。');
  const digest = input.fingerprint(['adaptive-initial-v1', input.ownerId, input.choreId, input.version]);
  if (!/^[a-f0-9]{8,}$/iu.test(digest)) throw new Error('初回予定の計算版を確認してください。');
  return addDays(input.today, parseInt(digest.slice(0, 8), 16) % Math.min(roundedAdaptiveDays(input.periodDays), 30));
}
/** Every interval is tested at most once, in the specification's near-before/near-after order. */
export function adaptivePlacementWindows(baseDate: LocalDate, radius: number): WindowCandidate[] {
  return [...placementWindowCandidates(baseDate, radius)];
}
export const adaptiveNearbySearchDays = 2;

function placementExpansion(radius: number) {
  const width = radius * 2 + 1;
  return { movement: Math.floor(width * 1.2), extra: radius ? Math.floor(width * 1.5) - width : 0 };
}

export function adaptivePlacementSearchExtent(radius: number, searchNearby = false) {
  const { movement, extra } = placementExpansion(radius);
  return radius + movement + extra + (searchNearby ? adaptiveNearbySearchDays : 0);
}

/** Find the two occurrences of a single configured working day around the rule date. */
export function weeklyAvailabilityDates(days: ReadonlyMap<LocalDate, AdaptivePlacementDay>, baseDate: LocalDate,
  today: LocalDate, minutes: number) {
  let pair: { near: AdaptivePlacementDay; alternate: AdaptivePlacementDay } | undefined;
  for (let offset = -6; offset <= 0; offset++) {
    const before = days.get(addDays(baseDate, offset));
    const after = days.get(addDays(baseDate, offset + 7));
    if (!before || !after) return;
    if (before.maximumMinutes === 0 && after.maximumMinutes === 0) continue;
    if (pair || [before, after].some(day => (day.maximumMinutes ?? Infinity) < minutes
      || !day.allowed.some(span => span.end - span.start >= minutes * minute))) return;
    pair = offset >= -3 ? { near: before, alternate: after } : { near: after, alternate: before };
  }
  const tomorrow = addDays(today, 1);
  if (!pair || pair.near.date <= tomorrow || pair.alternate.date <= tomorrow
    || daysBetween(today, pair.alternate.date) > 14 || pair.near.date === baseDate) return;
  return pair;
}

type WindowOffsets = { base: number; from: number; through: number };
const windowOffsetsByRadius = new Map<number, WindowOffsets[]>();

function placementWindowOffsets(radius: number) {
  const cached = windowOffsetsByRadius.get(radius);
  if (cached) return cached;
  const { movement, extra } = placementExpansion(radius);
  const centers = [0];
  for (let step = 1; step <= movement; step++) centers.push(-step, step);
  const sidesByAmount = Array.from({ length: extra + 1 }, (_, amount) => {
    const sides = new Set<number>();
    for (let offset = 0; sides.size < amount + 1; offset++) {
      for (const before of [Math.ceil(amount / 2) + offset, Math.floor(amount / 2) - offset]) {
        if (before >= 0 && before <= amount) sides.add(before);
      }
    }
    return sides;
  });
  // A shift changes the dates but preserves interval identity and search order.
  const seen = new Set<string>();
  const windows: WindowOffsets[] = [];
  for (const base of centers) {
    for (let amount = 0; amount <= extra; amount++) {
      for (const before of sidesByAmount[amount]) {
        const from = base - radius - before;
        const through = base + radius + amount - before;
        const key = `${from}/${through}`;
        if (seen.has(key)) continue;
        seen.add(key);
        windows.push({ base, from, through });
      }
    }
  }
  windowOffsetsByRadius.set(radius, windows);
  return windows;
}

function* placementWindowCandidates(baseDate: LocalDate, radius: number): Generator<WindowCandidate> {
  const baseTime = parseLocalDate(baseDate).getTime();
  if (!Number.isSafeInteger(radius) || radius < 0 || radius > 14) throw new Error('家事の実施期間を確認してください。');
  const dates = new Map<number, LocalDate>([[0, baseDate]]);
  const dateAt = (offset: number) => {
    const cached = dates.get(offset);
    if (cached !== undefined) return cached;
    const date = new Date(baseTime + offset * 24 * 60 * minute).toISOString().slice(0, 10) as LocalDate;
    dates.set(offset, date);
    return date;
  };
  // Beyond 9999 the ISO form expands. Preserve validation and deduplication
  // of the formatted dates at the boundaries of the supported calendar.
  const boundaryDates = baseDate.startsWith('0100-') || baseDate.startsWith('9999-') ? new Set<string>() : undefined;
  let validatedCenter: number | undefined;
  for (const offsets of placementWindowOffsets(radius)) {
    const base = dateAt(offsets.base);
    const from = dateAt(offsets.from);
    const through = dateAt(offsets.through);
    if (boundaryDates) {
      if (offsets.base !== validatedCenter) {
        parseLocalDate(base);
        validatedCenter = offsets.base;
      }
      const key = `${from}/${through}`;
      if (boundaryDates.has(key)) continue;
      boundaryDates.add(key);
    }
    yield { base, from, through };
  }
}

/** Pure finite placement. Caller commits the whole result only against its captured input version. */
export function placeAdaptiveRounds(input: {
  spreadInitialLightChores?: boolean; tasks: readonly AdaptivePlacementTask[]; days: readonly AdaptivePlacementDay[]; busy: readonly InstantSpan[];
  fixedLoads: readonly AdaptivePlacementLoad[]; today: LocalDate; now: number; holidaysConfigured: boolean; weatherForecast?: MetForecast;
}): AdaptiveRoundPlacement[] {
  parseLocalDate(input.today); if (!Number.isFinite(input.now)) throw new Error('予定計算の現在時刻を確認してください。');
  const tomorrow = addDays(input.today, 1);
  const dayByDate = new Map<LocalDate, AdaptivePlacementDay>();
  const dayLoads = new Map<LocalDate, DayLoad>();
  const allLoads = new Map<string, AdaptivePlacementLoad>();
  // All pre-existing slots are known together. Normalize them once rather than
  // repeatedly inserting into a growing sorted array across a long horizon.
  const reserved = unionInstantSpans([...input.busy, ...input.fixedLoads.flatMap(load => load.slot ? [load.slot] : [])]);
  const result = new Map<string, AdaptiveRoundPlacement>();
  const single = input.tasks.length === 1 ? input.tasks[0] : undefined;
  const refineDryingTime = single?.purpose === 'nextRound' && !single.previous && !single.fixedDaily
    && single.searchNearbyIfBlocked && single.weatherSensitive && !!single.outdoorDrying && !single.outdoorDrying.allowsIndoor;
  const weather = createMetWeatherEvaluator(input.weatherForecast, refineDryingTime);
  const partial = weather?.containsUnclassifiedRain ? { dry: false } : undefined;
  for (const day of input.days) {
    parseLocalDate(day.date);
    if (dayByDate.has(day.date) || !validSpan(day.bounds) || day.maximumMinutes !== undefined && !nonnegative(day.maximumMinutes)
      || !Number.isSafeInteger(day.heavyLimit) || day.heavyLimit < 0 || !Number.isSafeInteger(day.normalLimit) || day.normalLimit < 0) throw new Error('日別の家事設定を確認してください。');
    unionInstantSpans(day.allowed); dayByDate.set(day.date, day);
  }
  const configuredDays = [...dayByDate.values()].sort((a, b) => compareKey(a.date, b.date));
  for (let i = 1; i < configuredDays.length; i++) if (configuredDays[i].bounds.start < configuredDays[i - 1].bounds.end) throw new Error('日付の時間範囲が重複しています。');
  const holidayDates = configuredDays.filter(day => day.holiday).map(day => day.date);
  function holidayInRange(from: LocalDate, through: LocalDate) {
    let low = 0; let high = holidayDates.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (holidayDates[middle] < from) low = middle + 1; else high = middle;
    }
    return low < holidayDates.length && holidayDates[low] <= through;
  }
  function meetsHolidayPreference(task: AdaptivePlacementTask, radius: number, window: WindowCandidate) {
    return task.load !== 'heavy' || task.holidayPriority === false || !radius || !input.holidaysConfigured
      || holidayInRange(window.from, window.through);
  }
  const allAllowed = unionInstantSpans(configuredDays.flatMap(day => day.allowed));
  function firstAllowedAfter(start: number) {
    let low = 0; let high = allAllowed.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (allAllowed[mid].end <= start) low = mid + 1; else high = mid;
    }
    return low;
  }
  const capacityByDate = new Map(configuredDays.map(day => {
    if (day.maximumMinutes !== undefined) return [day.date, day.maximumMinutes] as const;
    const { start, end } = day.bounds; let minutes = 0;
    for (let i = firstAllowedAfter(start); i < allAllowed.length && allAllowed[i].start < end; i++) {
      minutes += (Math.min(allAllowed[i].end, end) - Math.max(allAllowed[i].start, start)) / minute;
    }
    return [day.date, minutes] as const;
  }));
  const capacity = (day: AdaptivePlacementDay) => capacityByDate.get(day.date)!;
  const readLoad = (date: LocalDate) => dayLoads.get(date) ?? { minutes: 0, heavy: 0, normal: 0, count: 0 };
  function firstDayEndingAfter(start: number) {
    let low = 0; let high = configuredDays.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (configuredDays[mid].bounds.end <= start) low = mid + 1; else high = mid;
    }
    return low;
  }
  function charges(load: AdaptivePlacementLoad): { day: AdaptivePlacementDay; minutes: number }[] {
    if (!load.slot) {
      const day = dayByDate.get(load.date);
      // Unknown manufacturer times stay unknown. Reserve the day's configured
      // capacity conservatively; never claim a made-up continuous free slot.
      return day ? [{ day, minutes: load.minutes ?? capacity(day) }] : [];
    }
    const portions: { day: AdaptivePlacementDay; minutes: number }[] = [];
    for (let i = firstDayEndingAfter(load.slot.start); i < configuredDays.length && configuredDays[i].bounds.start < load.slot.end; i++) {
      const day = configuredDays[i];
      const overlap = Math.max(0, Math.min(day.bounds.end, load.slot!.end) - Math.max(day.bounds.start, load.slot!.start));
      if (overlap) portions.push({ day, minutes: overlap / minute });
    }
    return portions;
  }
  function reserve(load: AdaptivePlacementLoad, addBusy = true) {
    const previous = allLoads.get(load.roundId);
    if (previous) {
      if (previous.date !== load.date || previous.minutes !== load.minutes || previous.load !== load.load
        || previous.slot?.start !== load.slot?.start || previous.slot?.end !== load.slot?.end) throw new Error('同じ家事回の負荷が重複しています。');
      return;
    }
    allLoads.set(load.roundId, load);
    for (const portion of charges(load)) {
      const total = { ...readLoad(portion.day.date) };
      total.minutes += portion.minutes;
      dayLoads.set(portion.day.date, total);
    }
    const total = { ...readLoad(load.date) };
    if (!load.slot && !dayByDate.has(load.date)) total.minutes += load.minutes ?? 0;
    total.heavy += Number(load.load === 'heavy');
    total.normal += Number(load.load === 'normal');
    total.count++;
    dayLoads.set(load.date, total);
    if (addBusy && load.slot) reserveInstantSpan(reserved, load.slot);
  }
  const taskIds = new Set(input.tasks.map(task => task.id));
  if (taskIds.size !== input.tasks.length || new Set(input.tasks.map(task => task.choreId)).size !== input.tasks.length) throw new Error('同じ家事の未完了回が重複しています。');
  for (const load of input.fixedLoads) {
    if (taskIds.has(load.roundId)) throw new Error('再配置対象の古い負荷を先に外してください。');
    if (!load.roundId || load.minutes !== null && (!Number.isFinite(load.minutes) || load.minutes <= 0)
      || load.slot && (!validSpan(load.slot) || load.minutes === null)) throw new Error('既存家事の負荷を確認してください。');
    reserve(load, false);
  }
  function radiusFor(task: AdaptivePlacementTask) {
    const radius = task.fixedDaily ? 0 : task.windowRadiusDays ?? adaptiveWindowRadius(task.periodDays);
    if (!Number.isSafeInteger(radius) || radius < 0 || radius > 14) throw new Error('実施期間を確認してください。');
    return radius;
  }
  // Fixed busy spans can only grow as existing rounds are retained and new ones are placed.
  let reservedIndex = 0;
  const hasUnreservedTime = configuredDays.some(day => capacity(day) > 0) && allAllowed.some(span => {
    while (reservedIndex < reserved.length && reserved[reservedIndex].end <= span.start) reservedIndex++;
    const busy = reserved[reservedIndex];
    return !busy || busy.start > span.start || busy.end < span.end;
  });
  const tasks = input.tasks.map(task => {
    parseLocalDate(task.baseDate); if (task.lastCompletedDate) parseLocalDate(task.lastCompletedDate);
    if (task.previous && (task.previous.id !== task.id || task.previous.slot && !validSpan(task.previous.slot))) throw new Error('前回の予定回を確認してください。');
    const period = roundedAdaptiveDays(task.periodDays);
    if (task.fixedDaily && period !== 1) throw new Error('毎日固定の周期を確認してください。');
    if (!task.id || !task.choreId || task.minutes !== null && (!Number.isFinite(task.minutes) || task.minutes <= 0) || !['heavy', 'normal', 'light'].includes(task.load)
      || task.holidayPriority !== undefined && typeof task.holidayPriority !== 'boolean'
      || task.outdoorDrying && (!Number.isSafeInteger(task.outdoorDrying.minutes) || task.outdoorDrying.minutes <= 0))
      throw new Error('家事の作業時間・負荷を確認してください。');
    const radius = radiusFor(task);
    const protectedRound = task.previous && task.purpose === 'automatic' && (task.fixedDaily || task.previous.recommendedDate <= tomorrow);
    const firstInitialEnd = addDays(input.today, Math.min(period, 30) - 1);
    const lastConfiguredDate = configuredDays.at(-1)?.date;
    const initialWindows = task.purpose === 'initial' ? [{ base: task.baseDate, from: input.today, through: firstInitialEnd },
      // Search only dates actually supplied by the caller. A long cycle is not
      // converted into a giant allocation or an invented free calendar.
      ...(period > 30 && lastConfiguredDate && lastConfiguredDate > firstInitialEnd ? [{ base: task.baseDate, from: input.today,
        through: daysBetween(input.today, lastConfiguredDate) < period ? lastConfiguredDate : addDays(input.today, period - 1) }] : [])] : null;
    if (initialWindows && (task.baseDate < input.today || task.baseDate > firstInitialEnd)) throw new Error('初回基準日は最初の探索範囲に保存してください。');
    // Expanded centers near the bounds of LocalDate still need their usual validation.
    const checkDateBounds = task.baseDate.startsWith('0100-') || task.baseDate.startsWith('9999-');
    const windows = protectedRound ? [] : initialWindows ?? (hasUnreservedTime || checkDateBounds
      ? adaptivePlacementWindows(task.baseDate, radius).filter(window => {
        if (task.fixedDaily && window.base !== task.baseDate) return false;
        return meetsHolidayPreference(task, radius, window);
      }) : []);
    return { ...task, radius, windows };
  });
  const retained = tasks.filter(task => task.previous && task.purpose === 'automatic'
    && (task.fixedDaily || task.previous.recommendedDate <= tomorrow));
  for (const task of retained) {
    const previous = task.minutes === null ? { ...task.previous!, slot: null } : task.previous!;
    result.set(task.id, { ...previous });
    reserve({ roundId: task.id, date: previous.recommendedDate, slot: previous.slot, load: task.load, minutes: task.minutes });
  }
  function admissibleDate(task: AdaptivePlacementTask, date: LocalDate) {
    return date >= input.today && (!task.lastCompletedDate || date > task.lastCompletedDate)
      && (task.purpose !== 'automatic' || date > tomorrow) && (task.purpose !== 'direct' || date === task.baseDate)
      && (!task.fixedDaily || date === task.baseDate);
  }
  function optionsFor(task: typeof tasks[number], nearbyDays?: readonly AdaptivePlacementDay[], exact?: InstantSpan) {
    if ((!hasUnreservedTime && task.purpose !== 'initial') || task.minutes === null || (!nearbyDays && !task.windows.length)) return [];
    const minutes = task.minutes;
    const earliest = task.windows.reduce((date, window) => date < window.from ? date : window.from, task.baseDate);
    const latest = task.windows.reduce((date, window) => date > window.through ? date : window.through, task.baseDate);
    return (nearbyDays ?? configuredDays).flatMap(day => {
      if ((!nearbyDays && (day.date < earliest || day.date > latest)) || !admissibleDate(task, day.date) || capacity(day) <= 0) return [];
      let initialDisplay: WindowCandidate | undefined;
      if (task.purpose === 'initial') for (const window of placementWindowCandidates(day.date, task.radius)) {
        if (day.date >= window.from && day.date <= window.through && meetsHolidayPreference(task, task.radius, window)) {
            initialDisplay = window;
            break;
          }
      }
      if (task.purpose === 'initial' && !initialDisplay) return [];
      const load = readLoad(day.date);
      if (load.heavy + Number(task.load === 'heavy') > day.heavyLimit || load.normal + Number(task.load === 'normal') > day.normalLimit) return [];
      const windows: InstantSpan[] = [];
      for (let i = firstAllowedAfter(day.bounds.start); i < allAllowed.length && allAllowed[i].start < day.bounds.end; i++) {
        const span = allAllowed[i];
        const start = Math.max(span.start, day.bounds.start, day.date === input.today ? input.now : -Infinity);
        if (start < span.end && start < day.bounds.end) windows.push({ start, end: span.end });
      }
      let choice: { day: AdaptivePlacementDay; slot: InstantSpan; initialDisplay: WindowCandidate | undefined; score: number[]; weatherRank: number; forecastRain: boolean } | undefined;
      const drying = task.outdoorDrying;
      for (const free of subtractInstantSpans(windows, reserved)) {
        // A continuous band may cross midnight. Daily caps can make a later
        // start feasible even when its first 30 minutes do not fit today's cap.
        const starts = new Set([free.start]);
        const through = Math.min(free.end, day.bounds.end + minutes * minute);
        for (let i = firstDayEndingAfter(free.start); i < configuredDays.length && configuredDays[i].bounds.start < through; i++) {
          const other = configuredDays[i];
          starts.add(other.bounds.end - Math.max(0, capacity(other) - readLoad(other.date).minutes) * minute);
        }
        if (task.weatherSensitive && weather) {
          const { boundaries } = weather;
          const shift = drying ? minutes * minute : 0;
          for (let i = firstWeatherBoundaryAtOrAfter(boundaries, free.start, shift); i < boundaries.length; i++) {
            const start = boundaries[i] - shift;
            if (start >= free.end) break;
            starts.add(start);
          }
        }
        for (const start of exact ? [exact.start] : [...starts].sort((a, b) => a - b)) {
          const slot = { start, end: start + minutes * minute };
          if (exact && slot.end !== exact.end) continue;
          if (slot.start < free.start || slot.end > free.end || slot.start >= day.bounds.end) continue;
          const portions = charges({ roundId: task.id, date: day.date, minutes: task.minutes, load: task.load, slot });
          const represented = portions.reduce((sum, part) => sum + part.minutes, 0);
          if (Math.abs(represented - minutes) > 1e-7 || portions.some(part => readLoad(part.day.date).minutes + part.minutes > capacity(part.day) + 1e-7)) continue;
          const own = portions.find(part => part.day.date === day.date)?.minutes ?? 0;
          const suitable = task.weatherSensitive && weather ? drying
            ? adaptiveDryingSuitability(weather, slot, drying, partial)
            : weather.evaluate(slot.start, slot.end).suitable : null;
          if (suitable === false && !drying?.allowsIndoor) continue;
          const weatherRank = !drying || suitable === true ? 0 : suitable === null ? 1 : 2;
          const forecastRain = weatherRank === 1 && !!drying
            && weather?.containsUnclassifiedRain?.(slot.end, slot.end + drying.minutes * minute) === true;
          if (choice && choice.weatherRank <= weatherRank) {
            // Keep the already chosen date and work duration. A last-resort slot is still available.
            const alternative = choice.weatherRank === 1 && weatherRank === 1 && choice.forecastRain && !forecastRain
              && partial?.dry && choice.slot.end <= day.bounds.end && slot.end <= day.bounds.end;
            if (!alternative) continue;
          }
          const score = [(load.minutes + own) / capacity(day), load.heavy + Number(task.load === 'heavy'),
            load.normal + Number(task.load === 'normal'), load.count + 1];
          // During onboarding a longer free band should not collect every flexible light chore on that day.
          if (input.spreadInitialLightChores && task.purpose === 'initial' && task.load === 'light' && !task.fixedDaily) {
            score.unshift(load.count - load.heavy - load.normal);
          }
          if (drying) score.unshift(weatherRank);
          choice = { day, slot, initialDisplay, score, weatherRank, forecastRain };
          if (weatherRank === 0 || !weather) break;
        }
        if (choice && (choice.weatherRank === 0 || !weather)) break;
      }
      return choice ? [choice] : [];
    });
  }
  const available = tasks.filter(task => !result.has(task.id));
  const initialCounts = new Map(available.map(task => [task.id, optionsFor(task).length]));
  const loadOrder = { heavy: 0, normal: 1, light: 2 };
  available.sort((a, b) => initialCounts.get(a.id)! - initialCounts.get(b.id)! || loadOrder[a.load] - loadOrder[b.load]
    || (b.minutes ?? 0) - (a.minutes ?? 0) || compareKey(a.choreId, b.choreId) || compareKey(a.id, b.id));
  type PlacementChoice = ReturnType<typeof optionsFor>[number];
  function reservePlan(task: typeof tasks[number], selected?: PlacementChoice, chosen?: WindowCandidate) {
    const basicWindow = task.radius ? { from: addDays(task.baseDate, -task.radius), through: addDays(task.baseDate, task.radius) } : null;
    let plan: AdaptiveRoundPlacement;
    if (selected && chosen) {
      const displayed = selected.initialDisplay ?? chosen;
      plan = { id: task.id, originalBaseDate: task.baseDate, placedBaseDate: displayed.base,
      recommendedDate: selected.day.date, basicWindow, displayedWindow: task.radius ? { from: displayed.from, through: displayed.through } : null,
      slot: selected.slot, fallback: false };
    }
    else if (task.previous && (task.baseDate < input.today || task.purpose === 'automatic' && task.baseDate <= tomorrow)) {
      plan = { ...task.previous };
      const slot = plan.slot;
      if (slot && !plan.manualDate && !plan.manualTime
        && !subtractInstantSpans([slot], reserved).some(free => free.start === slot.start && free.end === slot.end)) {
        plan.slot = null;
        plan.fallback = true;
      }
    }
    else {
      if (task.lastCompletedDate && task.baseDate <= task.lastCompletedDate) throw new Error('次回は実施日より後にしてください。');
      plan = { id: task.id, originalBaseDate: task.baseDate, placedBaseDate: task.baseDate, recommendedDate: task.baseDate,
        basicWindow, displayedWindow: basicWindow, slot: null, fallback: true };
    }
    if (task.minutes === null) plan = { ...plan, slot: null };
    result.set(task.id, plan);
    reserve({ roundId: task.id, date: plan.recommendedDate, minutes: task.minutes, load: task.load, slot: plan.slot });
  }
  const blocked: typeof available = [];
  for (const task of available) {
    const previous = task.retainFeasibleSlot ? task.previous : undefined;
    const day = previous && dayByDate.get(previous.recommendedDate);
    if (previous?.slot && day && optionsFor(task, [day], previous.slot).length) {
      result.set(task.id, previous);
      reserve({ roundId: task.id, date: previous.recommendedDate, minutes: task.minutes, load: task.load, slot: previous.slot });
      continue;
    }
    const choices = optionsFor(task);
    let selected: PlacementChoice | undefined;
    let chosen: WindowCandidate | undefined;
    for (const window of task.windows) {
      if (!choices.length) break;
      const candidates = choices.filter(choice => choice.day.date >= window.from && choice.day.date <= window.through);
      candidates.sort((a, b) => {
        for (let i = 0; i < a.score.length; i++) if (a.score[i] !== b.score[i]) return a.score[i] - b.score[i];
        return Number(task.load === 'heavy' && task.holidayPriority !== false && b.day.holiday) - Number(task.load === 'heavy' && task.holidayPriority !== false && a.day.holiday)
          || Math.abs(daysBetween(task.baseDate, a.day.date)) - Math.abs(daysBetween(task.baseDate, b.day.date))
          || Number(b.day.date === task.previous?.recommendedDate) - Number(a.day.date === task.previous?.recommendedDate)
          || compareKey(a.day.date, b.day.date);
      });
      if (candidates.length) { selected = candidates[0]; chosen = window; break; }
    }
    if (task.preferHolidayWithinWindow && (task.purpose === 'nextRound' || task.purpose === 'automatic') && !task.fixedDaily
      && selected && chosen && !selected.day.holiday && chosen.from > input.today) {
      const ordinary = selected;
      const window = chosen;
      const holiday = choices.filter(choice => choice.day.holiday && choice.day.date >= window.from && choice.day.date <= window.through
        && choice.weatherRank <= ordinary.weatherRank && (!choice.forecastRain || ordinary.forecastRain)
        && Math.abs(daysBetween(ordinary.day.date, choice.day.date)) <= adaptiveNearbySearchDays)
        .sort((a, b) => a.weatherRank - b.weatherRank
          || Number(a.forecastRain) - Number(b.forecastRain)
          || Math.abs(daysBetween(ordinary.day.date, a.day.date)) - Math.abs(daysBetween(ordinary.day.date, b.day.date))
          || compareKey(a.day.date, b.day.date))[0];
      if (holiday) selected = holiday;
    }
    if (!selected && task.searchNearbyIfBlocked && task.minutes !== null && !task.fixedDaily && !task.previous?.manualDate
      && (task.purpose === 'nextRound' || task.purpose === 'automatic')) blocked.push(task);
    else reservePlan(task, selected, chosen);
  }
  // Reserve ordinary selections first. An extra date cannot displace a chore that fits its usual search.
  for (const task of blocked) {
    const extent = adaptivePlacementSearchExtent(task.radius);
    const windows = new Map<LocalDate, WindowCandidate>();
    for (let distance = extent + 1; distance <= extent + adaptiveNearbySearchDays; distance++) {
      // Prefer a later date over an equally distant earlier date.
      for (const offset of [distance, -distance]) {
        const base = addDays(task.baseDate, offset);
        if (!dayByDate.has(base) || !admissibleDate(task, base)) continue;
        const window = { base, from: addDays(base, -task.radius), through: addDays(base, task.radius) };
        if (meetsHolidayPreference(task, task.radius, window)) windows.set(base, window);
      }
    }
    const selected = optionsFor(task, [...windows.keys()].map(date => dayByDate.get(date)!))[0];
    if (selected) {
      reservePlan(task, selected, windows.get(selected.day.date));
      continue;
    }
    if (task.searchWeeklyIfBooked && task.radius === 0 && task.minutes !== null) {
      const duration = task.minutes * minute;
      const weekly = weeklyAvailabilityDates(dayByDate, task.baseDate, input.today, task.minutes);
      if (weekly && !subtractInstantSpans(weekly.near.allowed, reserved).some(span => span.end - span.start >= duration)) {
        const choice = optionsFor(task, [weekly.alternate])[0];
        if (choice) {
          const date = choice.day.date;
          reservePlan(task, choice, { base: date, from: date, through: date });
          continue;
        }
      }
    }
    reservePlan(task);
  }
  return input.tasks.map(task => result.get(task.id)!);
}
