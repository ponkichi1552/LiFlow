import type { FrequencyMode, PersonalChoreSchedule } from '../../chores/types';
import { checkedPersonalSchedule, monthlyIntervalAt, monthlyDateOnOrAfter } from '../../chores/personal-schedule.ts';
import type { LocalDate } from '../../shared/types';
import { addDays, parseLocalDate } from '../local-date.ts';
import { adaptiveReferenceLimit, adaptiveWindowRadius, chooseAdaptiveMethod, fitAdaptiveModels } from './models.ts';
import type { AdaptiveInterval, AdaptiveMethod, AdaptiveModel } from './models';
import { fitCadenceChange, personalAdaptiveModelIsDaily, personalAdaptiveNextIntervalDays, personalAdaptiveRepresentativeDays, predictPersonalAdaptiveDate, shorterCadenceBeforeDistantMonthEnd, validatePersonalCadenceReference } from './personal-models.ts';
import type { ExpiredPersonalCadenceRecovery, PersonalAdaptiveForecastScore, PersonalAdaptiveMethod, PersonalAdaptiveModel, PersonalCadenceLearner, PersonalCadenceRecommender, PersonalCadenceReference } from './personal-models';
import { regularChoreCandidates, selectRegularChoreMethod } from './regular-models.ts';
import type { RegularCandidates, RegularScore } from './regular-models';
import { pinnedClockAt } from '../zoned-clock.ts';
import { selectRepeatedTransitionWindow, selectResumedWeeklyPair } from './recommendation/repeated-transition-window.mjs';
import { coverMonthEnd, retainsLearnedLastWeekday } from './recommendation/retain-monthly-pattern.mjs';
import { continueAlternation } from './recommendation/continue-alternation.mjs';
import { nextAfterCompletedWeeklySlot, recoverBeforeWeeklyAnchor, selectWeeklyReturn } from './recommendation/early-weekly-rotation.mjs';
import { confirmedResumption } from './recommendation/confirmed-resumption.mjs';
import { exactMonthlySlot, recommendMonthlySlot, weekdayMonthlySlot } from './recommendation/monthly-slot-distribution.mjs';
import { additionalMonthlyDate } from './recommendation/monthly-cadence-transition.mjs';
import { weeklyMultipleCandidate } from './recommendation/weekly-multiple.mjs';
import { supportedRefit } from './recommendation/supported-monthly-refit.mjs';
import { establishedWeeks, repeatedCycleGap } from './recommendation/repeated-cycle.ts';
import { corroboratedMonthlyPair } from './recommendation/corroborated-monthly-pair.mjs';

export interface AdaptiveHistoryPolicy {
  choreId: string;
  kind: 'personal' | 'shared' | 'seasonal' | 'display';
  mode: FrequencyMode;
  initialDays: Record<FrequencyMode, number | null>;
  enabled: boolean;
  fixedDays: number | null;
  learnFromHistory?: true;
  version: string;
  /** Optional one-time setup information. It is not a measured learning observation. */
  planningAnchorDate?: LocalDate;
  schedule?: PersonalChoreSchedule;
}
interface HistoryOperation { operationId: string; sequence: number; recordedAt: string }
export type AdaptiveHistoryEvent = HistoryOperation & (
  | { type: 'settings'; mode?: FrequencyMode; enabled?: boolean; fixedDays?: number | null;
      initialDays?: AdaptiveHistoryPolicy['initialDays']; policyVersion?: string; schedule?: PersonalChoreSchedule | null }
  | { type: 'complete'; completionId: string; roundId: string; localDate: LocalDate; timeZone: string;
      origin: 'personal' | 'shared'; mode: FrequencyMode; initialDays: number | null;
      /** Earlier completion time, or start of the selected day when its time is unknown. */
      completedAt?: string;
      /** Older private records available when this round was completed. These never close a round. */
      historyEvidenceDates?: readonly LocalDate[];
      /** An older private record admitted while the first inferred plan was still absent. */
      initialHistoryBackfill?: true;
      /** null is genuinely date-only; missing means its frozen published version is unavailable. */
      displayedWindow: { revision: string; from: LocalDate; through: LocalDate } | null | 'missing';
      cadenceReference?: PersonalCadenceReference;
      /** The actual published date-only plan also needs an exact Undo target. */
      planRevision?: string;
      /** Only completions written with this version may issue a cadence-change prediction. */
      cadenceChange?: 1 | false;
      /** Only new, automatically planned personal completions enable regular forecasts. */
      regularity?: 1;
      displayedDate?: LocalDate;
      ruleDate?: LocalDate }
  | { type: 'undo'; completionId: string; targetOperationId: string }
);
export interface AdaptivePriorForecast {
  id: string; sourceOperationId: string; sourceSequence: number; sourceRevision: string; epoch: string;
  sourceUnitOperationId: string;
  forRoundId: string; createdAt: string; adoptedMethod: PersonalAdaptiveMethod;
  dates: Partial<Record<PersonalAdaptiveMethod, LocalDate>>;
  cadenceChangeDate?: LocalDate;
  regularity?: { baseline: LocalDate; radius: number; dates: RegularCandidates };
  cadenceRecommendation?: PersonalCadenceReference & { alternatives: Record<string, LocalDate> };
}
interface Unit {
  operationId: string; completionId: string; date: LocalDate; initialDays: number;
  segment: string; generation: string; ordinal: number;
  cadenceEvidence: boolean;
}
interface NormalizedInterval { ratio: number; segment: string; generation: string }
export interface AdaptiveHistoryState {
  policy: AdaptiveHistoryPolicy; model: PersonalAdaptiveModel | null; revision: string; epoch: string;
  lastCompletedDate: LocalDate | null; validUnitCount: number; validIntervalCount: number;
  /** Physical completion can suppress a shared/private duplicate without becoming a learning observation. */
  lastPlanCompletion: { operationId: string; completionId: string; roundId: string; date: LocalDate; origin: 'personal' | 'shared'; ruleDate?: LocalDate } | null;
  /** Receipt that opened the first inferred round when it arrived after the physical anchor. */
  initialHistoryOperationId?: string;
  scores: PersonalAdaptiveForecastScore[]; forecast: AdaptivePriorForecast | null;
  regularBaseDate?: LocalDate;
  cadenceRecommendation?: {
    date: LocalDate;
    reference: PersonalCadenceReference;
    confirmedWeeklyBreak?: true;
    confirmedMonthSlot?: true;
    confirmedCycle?: true;
    restoredWeeklySlot?: true;
    restoredAlternatingSlot?: true;
    restoredBeforeWeeklyAnchor?: true;
    lateReceiptOriginalDate?: LocalDate;
  };
  /** Used while placing one fresh round. The saved state retains only the accepted recommendation. */
  placementFallback?: {
    originalRecommendation?: AdaptiveHistoryState['cadenceRecommendation'];
    originalLearnedBaseDate?: LocalDate;
    exactDate?: LocalDate;
    preserveWindowWidth?: true;
    requireNominalWindow?: true;
  };
  learnedBaseDate?: LocalDate;
  issues: { operationId: string; kind: 'missingWindow' | 'completionPolicyMismatch' }[];
}
const modes: readonly FrequencyMode[] = ['frequent', 'balanced', 'relaxed'];
const finiteDays = (value: number | null) => value === null || Number.isFinite(value) && value > 0;
// Private history replays often validate the same days repeatedly. Keep the shared calendar clock independent.
const civilTimes = new Map<LocalDate, number>();
// Compare the next observed gap after comparable past completions using only dates already received.
function supportedCustomWindowDate(dates: readonly LocalDate[], rule: LocalDate, proposed: LocalDate) {
  const last = dates.at(-1);
  if (!last || dates.length < 4 || proposed === rule || Math.abs(daysBetween(rule, proposed)) > 2) return false;
  const gaps = dates.slice(1).map((date, i) => daysBetween(dates[i], date));
  const byWeekday: number[] = [];
  const byRecentGaps: number[] = [];
  for (let i = 0; i < gaps.length; i++) {
    if (daysBetween(dates[i], last) % 7 === 0) byWeekday.push(gaps[i]);
    if (i >= 2 && gaps[i - 1] === gaps.at(-1) && gaps[i - 2] === gaps.at(-2)) byRecentGaps.push(gaps[i]);
  }
  const recent = [gaps, byWeekday, byRecentGaps].map(group => group.slice(-4));
  const supports = (gap: number) => recent.some(group => group.filter(days => days === gap).length >= 3);
  return supports(daysBetween(last, proposed)) && !supports(daysBetween(last, rule));
}

function civilTime(date: LocalDate): number {
  const cached = civilTimes.get(date);
  if (cached !== undefined) return cached;
  const time = parseLocalDate(date).getTime();
  if (civilTimes.size >= 512) {
    const oldest = civilTimes.keys().next();
    if (!oldest.done) civilTimes.delete(oldest.value);
  }
  civilTimes.set(date, time);
  return time;
}
function daysBetween(from: LocalDate, through: LocalDate) {
  return (civilTime(through) - civilTime(from)) / 86_400_000;
}
export function personalCadenceUsesHistory(policy: AdaptiveHistoryPolicy) {
  return policy.kind === 'personal' && policy.enabled && policy.learnFromHistory === true
    && policy.fixedDays === null && policy.initialDays[policy.mode] === null && !policy.schedule;
}
function predictionHistory(dates: readonly LocalDate[], evidence: readonly LocalDate[] | undefined) {
  if (!evidence?.length || dates.length < 2) return dates;
  const lower = dates[Math.max(0, dates.length - 24)];
  const upper = dates[dates.length - 1];
  const combined = new Set(dates);
  for (const date of evidence) if (date > lower && date < upper) combined.add(date);
  return combined.size === dates.length ? dates : [...combined].sort();
}
/** Allow missing entries inside the working days, while requiring two observed breaks. */
function confirmedWeeklyBreak(dates: readonly LocalDate[], lastCompletedDate: LocalDate) {
  const last = civilTime(lastCompletedDate);
  const recordedDays = new Set<number>();
  for (let index = dates.length - 1; index >= 0; index--) {
    const age = (last - civilTime(dates[index])) / 86_400_000;
    if (age >= 56) break;
    if (age < 0 || age % 7 >= 5) return false;
    recordedDays.add(age);
  }

  const recordedInWorkingDays = (start: number) => {
    let count = 0;
    for (let age = start; age <= start + 4; age++) count += Number(recordedDays.has(age));
    return count;
  };

  if (!recordedDays.has(0) || !recordedDays.has(4) || recordedInWorkingDays(0) < 4) return false;
  let corroborated = 0;
  for (let start = 7; start < 56; start += 7) {
    if (recordedDays.has(start) && recordedDays.has(start - 3) && recordedInWorkingDays(start) >= 4) {
      if (++corroborated === 2) return true;
    }
  }
  return false;
}
function copyModel(model: PersonalAdaptiveModel | null): PersonalAdaptiveModel | null { return model ? { ...model } : null; }
function initialModel(policy: AdaptiveHistoryPolicy): PersonalAdaptiveModel | null {
  if (policy.kind !== 'personal') return null;
  if (policy.schedule?.once) return null;
  if (policy.schedule?.monthlyDay !== undefined) return { method: 'monthlyDate', day: policy.schedule.monthlyDay, anchor: policy.schedule.startDate };
  const days = policy.fixedDays ?? policy.initialDays[policy.mode];
  return days === null ? null : { method: 'median', days };
}
function calendarMonthsAfter(date: LocalDate, months: number): LocalDate {
  const source = parseLocalDate(date);
  const last = new Date(Date.UTC(source.getUTCFullYear(), source.getUTCMonth() + months + 1, 0));
  const day = Math.min(source.getUTCDate(), last.getUTCDate());
  return new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), day)).toISOString().slice(0, 10) as LocalDate;
}
/** Calendar conversion uses a whole actual calendar period, never time remaining in its current round. */
export function adaptiveModeConversionDays(model: PersonalAdaptiveModel, completed: LocalDate): number {
  if (model.method === 'monthlyDate') return monthlyIntervalAt(monthlyDateOnOrAfter(completed, model.day), model.day);
  if (model.method === 'monthEnd') return daysBetween(completed, calendarMonthsAfter(completed, model.months));
  if (model.method === 'weekly') return model.weeks * 7;
  if (model.method === 'alternating') return (model.even + model.odd) / 2;
  return model.days;
}

function distanceToWindow(date: LocalDate, window: { from: LocalDate; through: LocalDate }) {
  return Math.max(0, daysBetween(date, window.from), daysBetween(window.through, date));
}

function forecastPredatesCompletion(forecast: AdaptivePriorForecast, event: Extract<AdaptiveHistoryEvent, { type: 'complete' }>) {
  return pinnedClockAt(Date.parse(forecast.createdAt), event.timeZone).date < event.localDate;
}

function scoreRegularForecast(forecast: NonNullable<AdaptivePriorForecast['regularity']>, date: LocalDate): RegularScore {
  const loss = (predicted: LocalDate) => Math.max(0, Math.abs(daysBetween(predicted, date)) - forecast.radius);
  return { baseline: loss(forecast.baseline), loss: Object.fromEntries(
    Object.entries(forecast.dates).map(([method, predicted]) => [method, loss(predicted)])) };
}

function cadenceReferenceFor(event: Extract<AdaptiveHistoryEvent, { type: 'complete' }>) {
  const reference = event.cadenceReference;
  if (!reference) return { window: event.displayedWindow, date: event.displayedDate };
  const { date, radius } = reference;
  return { date, window: radius ? { from: addDays(date, -radius), through: addDays(date, radius) } : null };
}

function cadenceChangeWon(forecast: AdaptivePriorForecast, event: Extract<AdaptiveHistoryEvent, { type: 'complete' }>,
  sourceDate: LocalDate | undefined, { window, date }: ReturnType<typeof cadenceReferenceFor>) {
  const actual = event.localDate;
  if (!sourceDate || !forecast.cadenceChangeDate || window === 'missing' || !forecastPredatesCompletion(forecast, event)) return false;
  if (!window) {
    const previous = date ?? forecast.dates[forecast.adoptedMethod];
    return Boolean(previous && previous !== actual && forecast.cadenceChangeDate === actual);
  }
  const oldRadius = Math.floor(daysBetween(window.from, window.through) / 2);
  const proposedDays = daysBetween(sourceDate, forecast.cadenceChangeDate);
  if (proposedDays <= 0) return false;
  const radius = Math.min(oldRadius, adaptiveWindowRadius(proposedDays));
  return distanceToWindow(actual, window) > 0
    && Math.abs(daysBetween(forecast.cadenceChangeDate, actual)) <= radius;
}

function priorForecastErrors(forecast: AdaptivePriorForecast, event: Extract<AdaptiveHistoryEvent, { type: 'complete' }>,
  { window, date: comparisonDate }: ReturnType<typeof cadenceReferenceFor>):
  PersonalAdaptiveForecastScore['errors'] | undefined {
  // Judge the cadence prediction made at issuance using the same width for its challengers.
  const useWindow = forecast.adoptedMethod === 'recentCadence';
  if (useWindow && (event.cadenceChange === false || window === 'missing' || !forecastPredatesCompletion(forecast, event))) return undefined;
  if (!useWindow || window === 'missing') return Object.fromEntries(Object.entries(forecast.dates)
    .map(([method, date]) => [method, Math.abs(daysBetween(date, event.localDate))]));
  if (!window) return Object.fromEntries(Object.entries(forecast.dates).map(([method, date]) => [
    method, Math.abs(daysBetween(method === 'recentCadence' ? comparisonDate ?? date : date, event.localDate)),
  ]));
  const radius = Math.floor(daysBetween(window.from, window.through) / 2);
  return Object.fromEntries(Object.entries(forecast.dates).map(([method, date]) => [method, method === 'recentCadence'
    ? distanceToWindow(event.localDate, window) : Math.max(0, Math.abs(daysBetween(date, event.localDate)) - radius)]));
}

/** Compare methods against the last consecutive, genuinely observed windows. */
function cadenceRecovery(candidates: readonly AdaptiveModel[], scores: readonly PersonalAdaptiveForecastScore[]) {
  for (const weights of [[1, 1.25, 1.5], [1, 1.5]]) {
    if (scores.length < weights.length) continue;
    const observations = scores.slice(-weights.length);
    const before = observations.map(row => row.errors.recentCadence ?? 0);
    const previousLoss = before.reduce((total, days, i) => total + days * weights[i], 0);
    let best: AdaptiveMethod | undefined;
    let bestLoss = Infinity;
    let bestWorst = Infinity;
    for (const { method } of candidates) {
      // Two wins establish an interval, but give too little evidence to
      // restore a weekday, month-end or alternating phase directly.
      if (weights.length === 2 && method !== 'median' && method !== 'exponential') continue;
      const errors = observations.map(row => row.errors[method] ?? Infinity);
      if (errors.filter((days, i) => days < before[i]).length < 2) continue;
      const loss = errors.reduce((total, days, i) => total + days * weights[i], 0);
      const worst = Math.max(...errors);
      if (previousLoss - loss < Math.max(weights.length === 3 ? 1.875 : 0, previousLoss * 0.2)) continue;
      if (loss < bestLoss || loss === bestLoss && worst < bestWorst) {
        best = method;
        bestLoss = loss;
        bestWorst = worst;
      }
    }
    if (best) return best;
  }
  return undefined;
}

function supportsCalendarRecovery(model: AdaptiveModel, recentDates: readonly LocalDate[]) {
  if (model.method === 'median' || model.method === 'exponential') return true;
  const dates = recentDates.slice(-4);
  const latest = dates.at(-1);
  if (dates.length < 4 || !latest) return false;
  const gaps = dates.slice(1).map((date, i) => daysBetween(dates[i], date));
  const nextGap = daysBetween(latest, predictPersonalAdaptiveDate(model, latest));
  const radius = adaptiveWindowRadius(personalAdaptiveRepresentativeDays(model));
  return nextGap >= Math.min(...gaps) - radius && nextGap <= Math.max(...gaps) + radius;
}
function checkedEvents(events: readonly AdaptiveHistoryEvent[], fingerprint: (value: unknown) => string): AdaptiveHistoryEvent[] {
  const operations = new Map<string, string>();
  const sequences = new Set<number>();
  const ordered: AdaptiveHistoryEvent[] = [];
  for (const event of [...events].sort((a, b) => a.sequence - b.sequence)) {
    if (!event.operationId || !Number.isSafeInteger(event.sequence) || event.sequence < 1 || !Number.isFinite(Date.parse(event.recordedAt))
      || !['settings', 'complete', 'undo'].includes(event.type)) throw new Error('家事の操作記録を確認してください。');
    const serialized = fingerprint(event); const previous = operations.get(event.operationId);
    if (previous !== undefined) {
      if (previous !== serialized) throw new Error('同じ操作の内容が異なります。');
      continue;
    }
    if (sequences.has(event.sequence)) throw new Error('家事の操作順序が重複しています。');
    operations.set(event.operationId, serialized); sequences.add(event.sequence); ordered.push(event);
  }
  return ordered;
}

/**
 * Replay is used for Undo/recovery, not ordinary rendering. Only an explicitly
 * new final operation may emit a forecast. Stored forecasts must match their
 * original causal revision; replay never backfills historical prediction wins.
 */
export function replayAdaptiveHistory(input: {
  policy: AdaptiveHistoryPolicy; events: readonly AdaptiveHistoryEvent[]; forecasts: readonly AdaptivePriorForecast[];
  fingerprint(value: unknown): string;
  capture?: { afterOperationId: string; forRoundId: string | ((roundSourceOperationId: string | null) => string); createdAt: string };
  recommendCadence?: PersonalCadenceRecommender;
  learnCadence?: PersonalCadenceLearner;
  recoverExpiredCadence?: ExpiredPersonalCadenceRecovery;
  recoveryWindowRadius?: number;
}): AdaptiveHistoryState {
  const policy: AdaptiveHistoryPolicy = { ...input.policy, initialDays: { ...input.policy.initialDays } };
  if (policy.planningAnchorDate !== undefined) civilTime(policy.planningAnchorDate);
  if (policy.schedule) policy.schedule = checkedPersonalSchedule(policy.schedule);
  if (!policy.choreId || !policy.version || !modes.includes(policy.mode) || typeof policy.enabled !== 'boolean'
    || !['personal', 'shared', 'seasonal', 'display'].includes(policy.kind) || !finiteDays(policy.fixedDays)
    || policy.learnFromHistory !== undefined && policy.learnFromHistory !== true
    || modes.some(mode => !finiteDays(policy.initialDays[mode]))) throw new Error('家事の初期周期を確認してください。');
  const events = checkedEvents(input.events, input.fingerprint);
  const active = new Map<string, Extract<AdaptiveHistoryEvent, { type: 'complete' }>>();
  const activeRounds = new Map<string, Extract<AdaptiveHistoryEvent, { type: 'complete' }>>();
  const completedByOperation = new Map<string, Extract<AdaptiveHistoryEvent, { type: 'complete' }>>();
  const validatedZones = new Set<string>();
  for (const event of events) {
    if (event.type === 'complete') {
      civilTime(event.localDate);
      if (!event.completionId || !event.roundId || !event.timeZone || !['personal', 'shared'].includes(event.origin)
        || !modes.includes(event.mode) || !finiteDays(event.initialDays)
        || event.cadenceChange !== undefined && event.cadenceChange !== 1 && event.cadenceChange !== false
        || event.regularity !== undefined && event.regularity !== 1) throw new Error('家事の実施記録を確認してください。');
      if (!validatedZones.has(event.timeZone)) {
        pinnedClockAt(0, event.timeZone);
        validatedZones.add(event.timeZone);
      }
      if (event.completedAt !== undefined) {
        const completed = Date.parse(event.completedAt);
        if (!Number.isFinite(completed) || completed > Date.parse(event.recordedAt)) {
          throw new Error('実施時刻と記録時刻を確認してください。');
        }
      }
      if (event.initialHistoryBackfill !== undefined && (event.initialHistoryBackfill !== true || event.origin !== 'personal'
        || event.initialDays !== null || event.planRevision !== undefined || event.displayedWindow !== null || event.cadenceChange !== false)) {
        throw new Error('初回予測の実施記録を確認してください。');
      }
      if (event.historyEvidenceDates !== undefined) {
        const evidence = event.historyEvidenceDates;
        if (event.origin !== 'personal' || !Array.isArray(evidence) || evidence.length > 48) throw new Error('家事の過去の実施日を確認してください。');
        for (const date of evidence) {
          civilTime(date);
          if (date >= event.localDate) throw new Error('家事の過去の実施日を確認してください。');
        }
      }
      if (event.ruleDate !== undefined) civilTime(event.ruleDate);
      if (event.displayedDate !== undefined) civilTime(event.displayedDate);
      if (event.cadenceReference !== undefined) {
        if (event.origin !== 'personal' || event.cadenceChange !== 1 || event.displayedWindow === 'missing') {
          throw new Error('周期学習の実施期間を確認してください。');
        }
        validatePersonalCadenceReference(event.cadenceReference);
      }
      if (event.displayedWindow && event.displayedWindow !== 'missing') {
        civilTime(event.displayedWindow.from); civilTime(event.displayedWindow.through);
        if (!event.displayedWindow.revision || event.displayedWindow.from > event.displayedWindow.through) throw new Error('表示済みの実施期間を確認してください。');
      }
      completedByOperation.set(event.operationId, event);
      if (!active.has(event.completionId) && !activeRounds.has(event.roundId)) {
        active.set(event.completionId, event); activeRounds.set(event.roundId, event);
      }
    } else if (event.type === 'undo') {
      const target = completedByOperation.get(event.targetOperationId);
      if (!target || target.completionId !== event.completionId) throw new Error('取り消す実施記録を確認してください。');
      if (active.get(event.completionId)?.operationId === target.operationId) {
        active.delete(event.completionId); activeRounds.delete(target.roundId);
      }
    }
  }
  const activeOperations = new Set([...active.values()].map(event => event.operationId));
  const seenRounds = new Set<string>(); const seenDays = new Set<LocalDate>();
  const units: Unit[] = [];
  const generationUnits = new Map<string, Unit[]>(); const segmentUnits = new Map<string, Unit[]>();
  const intervalByEnd = new Map<string, NormalizedInterval>();
  const edgeCounts = new Map<string, number>();
  const appliedOperations = new Set<string>();
  function insertUnit(unit: Unit) {
    const insert = (rows: Unit[]) => {
      let low = 0; let high = rows.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (rows[mid].date < unit.date) low = mid + 1; else high = mid;
      }
      rows.splice(low, 0, unit); return low;
    };
    const all = generationUnits.get(unit.generation) ?? [];
    const position = insert(all);
    generationUnits.set(unit.generation, all);
    const current = segmentUnits.get(unit.segment) ?? [];
    insert(current);
    segmentUnits.set(unit.segment, current);
    const before = all[position - 1]; const after = all[position + 1];
    function remove(end: Unit | undefined) {
      if (end && intervalByEnd.delete(end.operationId)) edgeCounts.set(unit.generation, (edgeCounts.get(unit.generation) ?? 0) - 1);
    }
    function add(from: Unit | undefined, through: Unit | undefined) {
      if (!from || !through || from.segment !== through.segment || through.date <= from.date) return;
      intervalByEnd.set(through.operationId, { ratio: daysBetween(from.date, through.date) / through.initialDays,
        segment: through.segment, generation: through.generation });
      edgeCounts.set(unit.generation, (edgeCounts.get(unit.generation) ?? 0) + 1);
    }
    remove(after); add(before, unit); add(unit, after); units.push(unit);
  }
  let generation = `initial:${policy.version}`; let segment = generation; let epoch = generation;
  let model = initialModel(policy); let revision = input.fingerprint(['adaptive-history-v1', policy]);
  const learnedRecords: { date: LocalDate; recordedLater: boolean }[] = [];
  let lastCompletedDate: LocalDate | null = null;
  let lastUnitOperationId: string | null = null;
  let modeBasis: { mode: FrequencyMode; initialDays: number; model: PersonalAdaptiveModel; days: number } | null = null;
  const issues: AdaptiveHistoryState['issues'] = []; const scores: PersonalAdaptiveForecastScore[] = [];
  const validForecasts = new Map<string, AdaptivePriorForecast>();
  const sameDayForecastCarry = new Set<string>();
  const forecastBySource = new Map<string, AdaptivePriorForecast[]>();
  for (const forecast of input.forecasts) {
    if (!forecast.id || !forecast.forRoundId || !forecast.sourceUnitOperationId || !Number.isSafeInteger(forecast.sourceSequence) || !Number.isFinite(Date.parse(forecast.createdAt))) throw new Error('保存済みの事前予測を確認してください。');
    for (const date of Object.values(forecast.dates)) civilTime(date);
    if (forecast.cadenceChangeDate !== undefined) civilTime(forecast.cadenceChangeDate);
    if (forecast.regularity) {
      const { baseline, radius, dates } = forecast.regularity;
      civilTime(baseline);
      if (!Number.isInteger(radius) || radius < 0 || radius > 14) throw new Error('事前予測の実施期間を確認してください。');
      for (const date of Object.values(dates)) civilTime(date);
    }
    if (forecast.cadenceRecommendation) {
      validatePersonalCadenceReference(forecast.cadenceRecommendation);
      for (const date of Object.values(forecast.cadenceRecommendation.alternatives)) civilTime(date);
    }
    forecastBySource.set(forecast.sourceOperationId, [...(forecastBySource.get(forecast.sourceOperationId) ?? []), forecast]);
  }
  let cadenceChange: ReturnType<typeof fitCadenceChange> = null;
  let recentScores: PersonalAdaptiveForecastScore[] = [];
  let regularScores: RegularScore[] = [];
  let recommendationScores: Record<string, number>[] = [];
  let latestCandidates: AdaptiveModel[] = [];
  // A restored published round keeps the forecast that actually preceded its
  // completion. Older journals can also contain a second forecast issued by Undo.
  function reopensPriorForecast(event: AdaptiveHistoryEvent, roundId: string, sourceUnitId: string) {
    if (event.type !== 'undo') return false;
    const prior = validForecasts.get(sourceUnitId);
    const target = completedByOperation.get(event.targetOperationId);
    if (!prior || !target || target.origin !== 'personal' || target.regularity !== 1 || target.cadenceChange !== 1
      || target.displayedWindow === 'missing' || !(target.planRevision || target.displayedWindow?.revision)) return false;
    return target.roundId === roundId && prior.forRoundId === roundId && prior.epoch === epoch
      && prior.sourceSequence < target.sequence && Date.parse(prior.createdAt) < Date.parse(target.completedAt ?? target.recordedAt);
  }
  const eligible = () => policy.kind === 'personal' && policy.enabled && policy.fixedDays === null && !policy.schedule?.once && policy.schedule?.monthlyDay === undefined && policy.initialDays[policy.mode] !== null;
  const fit = (previous: number) => {
    const base = policy.initialDays[policy.mode]; if (base === null) return [];
    const limit = adaptiveReferenceLimit(previous); const tail: NormalizedInterval[] = [];
    const all = generationUnits.get(generation) ?? [];
    for (let i = all.length - 1; i >= 0 && tail.length < limit; i--) {
      const edge = intervalByEnd.get(all[i].operationId); if (edge) tail.push(edge);
    }
    const normalized = tail.reverse().map((row, ordinal) => ({ days: row.ratio * base, ordinal }));
    const allCurrent = segmentUnits.get(segment) ?? [];
    const start = Math.max(0, allCurrent.length - limit - 1);
    const current = allCurrent.slice(start);
    const currentIntervals: AdaptiveInterval[] = [];
    for (let i = 1; i < current.length; i++) if (current[i].date > current[i - 1].date) currentIntervals.push({ days: daysBetween(current[i - 1].date, current[i].date), ordinal: start + i - 1 });
    return fitAdaptiveModels({ intervals: normalized, currentEpochIntervals: currentIntervals, currentEpochDates: current.map(row => row.date),
      previousRepresentativeDays: previous, retainingAlternating: model?.method === 'alternating' });
  };
  for (const event of events) {
    let applied = false;
    if (event.type === 'settings') {
      if (event.mode !== undefined && !modes.includes(event.mode) || event.enabled !== undefined && typeof event.enabled !== 'boolean'
        || event.fixedDays !== undefined && !finiteDays(event.fixedDays)
        || event.initialDays !== undefined && modes.some(mode => !finiteDays(event.initialDays![mode]))
        || event.policyVersion !== undefined && !event.policyVersion) throw new Error('家事の設定変更を確認してください。');
      const beforeMode = policy.mode; const beforeBase = policy.initialDays[beforeMode];
      const modeChanged = event.mode !== undefined && event.mode !== beforeMode;
      const fixedChanged = event.fixedDays !== undefined && event.fixedDays !== policy.fixedDays;
      const enabledChanged = event.enabled !== undefined && event.enabled !== policy.enabled;
      const basisChanged = event.initialDays !== undefined && modes.some(mode => event.initialDays![mode] !== policy.initialDays[mode])
        || event.policyVersion !== undefined && event.policyVersion !== policy.version;
      const schedule = event.schedule === undefined ? policy.schedule : event.schedule === null ? undefined : checkedPersonalSchedule(event.schedule);
      const scheduleChanged = JSON.stringify(schedule ?? null) !== JSON.stringify(policy.schedule ?? null);
      const monthlyChanged = schedule?.monthlyDay !== policy.schedule?.monthlyDay;
      const onceChanged = Boolean(schedule?.once) !== Boolean(policy.schedule?.once);
      if (modeChanged) {
        policy.mode = event.mode!; const nextBase = policy.initialDays[policy.mode];
        if (policy.fixedDays !== null || policy.schedule?.monthlyDay !== undefined) model = initialModel(policy);
        else if (beforeBase !== null && nextBase !== null && model) {
          if (!modeBasis) {
            if ((model.method === 'monthEnd' || model.method === 'weekly') && !lastCompletedDate) throw new Error('暦周期の実施日を確認してください。');
            modeBasis = { mode: beforeMode, initialDays: beforeBase, model: { ...model },
              days: 'days' in model ? model.days
                : adaptiveModeConversionDays(model, lastCompletedDate!) };
          }
          model = policy.mode === modeBasis.mode ? copyModel(modeBasis.model)
            : { method: 'median', days: modeBasis.days * nextBase / modeBasis.initialDays };
        } else { model = initialModel(policy); modeBasis = null; }
      }
      if (fixedChanged) {
        policy.fixedDays = event.fixedDays!; model = initialModel(policy); modeBasis = null;
        // Fixed release starts a new learning generation; older raw history remains in input.
        generation = `fixed:${event.operationId}`;
        lastUnitOperationId = null;
        learnedRecords.length = 0;
      }
      if (enabledChanged) {
        policy.enabled = event.enabled!;
        if (policy.enabled && eligible() && model) {
          const fitted = fit(personalAdaptiveRepresentativeDays(model));
          model = fitted.find(candidate => candidate.method === model!.method) ?? model;
        }
      }
      if (basisChanged) {
        if (event.initialDays) policy.initialDays = { ...event.initialDays };
        if (event.policyVersion) policy.version = event.policyVersion;
        model = initialModel(policy);
        modeBasis = null;
        generation = `basis:${event.operationId}`;
        lastUnitOperationId = null;
        learnedRecords.length = 0;
      }
      if (scheduleChanged) {
        policy.schedule = schedule;
        learnedRecords.length = 0;
        if (onceChanged || monthlyChanged || schedule?.monthlyDay !== undefined) {
          model = initialModel(policy);
          modeBasis = null;
          generation = `schedule:${event.operationId}`;
          lastUnitOperationId = null;
        }
      }
      if (modeChanged || fixedChanged || enabledChanged || basisChanged || scheduleChanged) {
        segment = `settings:${event.operationId}`;
        epoch = segment;
        latestCandidates = [];
        cadenceChange = null;
        recentScores = [];
        regularScores = [];
        recommendationScores = [];
        applied = true;
      }
    } else if (event.type === 'complete' && activeOperations.has(event.operationId)) {
      if (seenRounds.has(event.roundId)) continue;
      seenRounds.add(event.roundId);
      if (event.origin === 'shared' || policy.kind !== 'personal') continue;
      if (seenDays.has(event.localDate)) {
        const prior = lastUnitOperationId ? validForecasts.get(lastUnitOperationId) : undefined;
        if (prior && prior.epoch === epoch && (prior.forRoundId === event.roundId || sameDayForecastCarry.has(prior.id))) sameDayForecastCarry.add(prior.id);
        continue;
      }
      seenDays.add(event.localDate); modeBasis = null; applied = true;
      if (!event.initialHistoryBackfill || !lastCompletedDate || event.localDate > lastCompletedDate) lastCompletedDate = event.localDate;
      const expectedBase = policy.initialDays[policy.mode];
      const matchesPolicy = event.mode === policy.mode && event.initialDays === expectedBase;
      if (!matchesPolicy) issues.push({ operationId: event.operationId, kind: 'completionPolicyMismatch' });
      if (event.displayedWindow === 'missing') issues.push({ operationId: event.operationId, kind: 'missingWindow' });
      if (eligible() && matchesPolicy && expectedBase !== null) {
        const unit: Unit = { operationId: event.operationId, completionId: event.completionId, date: event.localDate,
          initialDays: expectedBase, segment, generation, ordinal: units.length,
          cadenceEvidence: event.displayedWindow !== 'missing' && event.cadenceChange !== false };
        insertUnit(unit);
        const forecast = lastUnitOperationId ? validForecasts.get(lastUnitOperationId) : undefined;
        const prior = forecast && (forecast.forRoundId === event.roundId || sameDayForecastCarry.has(forecast.id)) && forecast.epoch === epoch
          && forecast.sourceSequence < event.sequence
          && Date.parse(forecast.createdAt) < Date.parse(event.completedAt ?? event.recordedAt) ? forecast : undefined;
        const cadenceReference = cadenceReferenceFor(event);
        const errors = prior && priorForecastErrors(prior, event, cadenceReference);
        if (event.regularity === 1 && prior?.regularity && forecastPredatesCompletion(prior, event)) {
          regularScores.push(scoreRegularForecast(prior.regularity, event.localDate));
          if (regularScores.length > 32) regularScores.shift();
        }
        const issuedRecommendation = prior?.cadenceRecommendation;
        if (event.regularity === 1 && prior && issuedRecommendation && forecastPredatesCompletion(prior, event)) {
          const loss = (date: LocalDate) => Math.max(0, Math.abs(daysBetween(date, event.localDate)) - issuedRecommendation.radius);
          recommendationScores.push({ base: loss(issuedRecommendation.date),
            ...Object.fromEntries(Object.entries(issuedRecommendation.alternatives).map(([name, date]) => [name, loss(date)])) });
          if (recommendationScores.length > 16) recommendationScores.shift();
        }
        const score = errors ? { epoch, completionId: event.completionId, errors } : undefined;
        if (score) scores.push(score);
        const previousModel = model!;
        latestCandidates = fit(personalAdaptiveRepresentativeDays(previousModel));
        if (previousModel.method === 'recentCadence' && score && unit.cadenceEvidence) {
          recentScores = recentScores.at(-1)?.epoch === epoch ? [...recentScores.slice(-2), score] : [score];
        } else recentScores = [];
        const observed = event.cadenceChange === 1 && !policy.schedule?.calendarTiming ? segmentUnits.get(segment)?.slice(-9) : undefined;
        const recentDates = observed?.at(-1) === unit ? observed.slice(observed.findLastIndex(row => !row.cadenceEvidence) + 1).map(row => row.date) : [];
        cadenceChange = fitCadenceChange(recentDates);
        const window = cadenceReference.window;
        const mayUpdate = previousModel.method === 'recentCadence' ? (errors?.recentCadence ?? 0) > 0
          : window !== 'missing' && (window === null || event.localDate < window.from || event.localDate > window.through);
        if (mayUpdate && latestCandidates.length) {
          const selected = previousModel.method === 'recentCadence'
            ? cadenceRecovery(latestCandidates.filter(candidate => supportsCalendarRecovery(candidate, recentDates)), recentScores)
            : chooseAdaptiveMethod(previousModel.method, scores, epoch, latestCandidates.map(candidate => candidate.method));
          const fitted: PersonalAdaptiveModel | undefined = cadenceChange?.confirmed && prior
            && cadenceChangeWon(prior, event, completedByOperation.get(prior.sourceUnitOperationId)?.localDate, cadenceReference)
            ? { method: 'recentCadence', days: cadenceChange.days }
            : latestCandidates.find(candidate => candidate.method === selected);
          if (fitted) {
            const previous = model!;
            model = { ...fitted };
            if (previous.method === model.method && (model.method === 'weekly' || model.method === 'monthEnd')) {
              model.anchor = event.ruleDate ?? (previous as Extract<AdaptiveModel, { method: 'weekly' | 'monthEnd' }>).anchor;
              if (model.method === 'weekly' && previous.method === 'weekly') model.weekday = previous.weekday;
            }
            if (previous.method !== model.method || model.method === 'recentCadence' && 'days' in previous && previous.days !== model.days) {
              epoch = `method:${event.operationId}:${model.method}`;
            }
          }
        }
        // A restored cycle can close a round before its new history is long enough to refit.
        if (model === previousModel && previousModel.method === 'alternating') {
          model = { ...previousModel, nextOrdinal: previousModel.nextOrdinal + 1 };
        }
        if (previousModel.method === model?.method && (model?.method === 'weekly' || model?.method === 'monthEnd') && event.ruleDate) {
          // Closing a calendar round advances its phase even when its interval
          // parameters remain frozen by an in-window completion.
          predictPersonalAdaptiveDate(model, event.localDate, event.ruleDate);
          model = { ...model, anchor: event.ruleDate };
        }
        lastUnitOperationId = event.operationId;
      } else if (matchesPolicy && personalCadenceUsesHistory(policy)) {
        const previous = learnedRecords.at(-1);
        if (!previous || previous.date < event.localDate || event.initialHistoryBackfill) {
          const receiptDay = pinnedClockAt(Date.parse(event.recordedAt), event.timeZone).date;
          const record = { date: event.localDate, recordedLater: receiptDay > event.localDate };
          const index = event.initialHistoryBackfill ? learnedRecords.findIndex(item => item.date > record.date) : -1;
          if (index < 0) learnedRecords.push(record);
          else learnedRecords.splice(index, 0, record);
        }
      } else {
        segment = `unobserved:${event.operationId}`;
        epoch = segment;
        latestCandidates = [];
        cadenceChange = null;
        recentScores = [];
        regularScores = [];
        recommendationScores = [];
        lastUnitOperationId = null;
      }
    } else if (event.type === 'undo') applied = true;
    if (applied) {
      appliedOperations.add(event.operationId);
      const revisionFacts: unknown[] = [revision, event.operationId, policy, model];
      if (event.type === 'complete' && event.historyEvidenceDates?.length) revisionFacts.push(event.historyEvidenceDates);
      if (event.type === 'complete' && event.initialHistoryBackfill) revisionFacts.push(['initialHistoryBackfill', event.localDate]);
      revision = input.fingerprint(revisionFacts);
    }
    for (const forecast of forecastBySource.get(event.operationId) ?? []) {
      if (applied && forecast.sourceSequence === event.sequence && forecast.sourceRevision === revision && forecast.epoch === epoch
        && forecast.sourceUnitOperationId === lastUnitOperationId
        && Date.parse(forecast.createdAt) >= Date.parse(event.recordedAt)
        && !reopensPriorForecast(event, forecast.forRoundId, forecast.sourceUnitOperationId)) validForecasts.set(forecast.sourceUnitOperationId, forecast);
    }
  }
  // A first prediction may be unlocked by an earlier physical day received after the latest one.
  // Undoing the later physical day leaves the older record as the remaining anchor.
  let lastPlanEvent: Extract<AdaptiveHistoryEvent, { type: 'complete' }> | null = null;
  let initialHistoryOperationId: string | undefined;
  for (const event of active.values()) {
    if (event.initialHistoryBackfill && lastPlanEvent && event.localDate < lastPlanEvent.localDate) {
      initialHistoryOperationId = event.operationId;
    } else {
      lastPlanEvent = event;
      initialHistoryOperationId = undefined;
    }
  }
  const capture = input.capture;
  const received = capture && activeOperations.has(capture.afterOperationId) ? completedByOperation.get(capture.afterOperationId) : undefined;
  const currentReceipt = received?.origin === 'personal' && (received === lastPlanEvent || received.initialHistoryBackfill) ? received : undefined;
  const latestReceipt = currentReceipt?.completedAt ? currentReceipt : undefined;
  const recordedOn = input.recoverExpiredCadence && latestReceipt
    ? pinnedClockAt(Date.parse(latestReceipt.recordedAt), latestReceipt.timeZone).date : undefined;
  const learnedDates = learnedRecords.slice(-96).map(record => record.date);
  const learnedEvidence = learnedDates.at(-1) === lastPlanEvent?.localDate ? lastPlanEvent?.historyEvidenceDates : undefined;
  const learnedHistory = personalCadenceUsesHistory(policy) ? predictionHistory(learnedDates, learnedEvidence) : undefined;
  const learned = learnedHistory ? input.learnCadence?.(learnedHistory,
    learnedRecords.slice(-8).filter(record => record.recordedLater).length >= 2) : undefined;
  let learnedBaseDate = learned?.nextDate;
  let originalLearnedBaseDate: LocalDate | undefined;
  if (learned) {
    civilTime(learned.nextDate);
    if (!lastCompletedDate || learned.nextDate <= lastCompletedDate || !Number.isSafeInteger(learned.periodDays)
      || learned.periodDays < 1 || learned.periodDays > 3650) throw new Error('履歴から予測した周期を確認してください。');
    model = { method: 'median', days: learned.periodDays };
    const recovered = recordedOn && learnedDates.at(-1) === lastPlanEvent?.localDate
      ? input.recoverExpiredCadence?.({ dates: learnedDates, additionalDates: learnedEvidence,
        initialDays: null, window: { date: learned.nextDate, radius: input.recoveryWindowRadius ?? 0 }, recordedOn })
      : undefined;
    learnedBaseDate = recovered ?? learned.nextDate;
    const automaticallyRecorded = currentReceipt && (currentReceipt.regularity === 1
      || currentReceipt.planRevision === undefined && currentReceipt.displayedWindow === null && currentReceipt.cadenceChange === false);
    if (learned.selectDate && learnedHistory && learnedBaseDate && automaticallyRecorded
      && learnedDates.at(-1) === lastPlanEvent?.localDate && (input.recoveryWindowRadius ?? 0) === 0) {
      const options = { dates: learnedHistory, date: learnedBaseDate, radius: 0,
        recordedOn: pinnedClockAt(Date.parse(currentReceipt.recordedAt), currentReceipt.timeZone).date,
        initialDays: null, ruleDate: learnedBaseDate, alternatives: [[], [], []] as const };
      const selected = learned.selectDate(options);
      if (selected && selected !== learnedBaseDate) {
        if (!policy.schedule && !recovered
          && retainsLearnedLastWeekday(learnedHistory, learnedBaseDate, selected, options.recordedOn)) {
          originalLearnedBaseDate = selected;
        } else {
          learnedBaseDate = selected;
        }
      }
      if (!policy.schedule && !recovered) {
        const transition = selectRepeatedTransitionWindow({ ...options, date: learnedBaseDate }) as LocalDate | undefined;
        learnedBaseDate = transition ?? learnedBaseDate;
        if (originalLearnedBaseDate) {
          const ordinary = selectRepeatedTransitionWindow({ ...options, date: originalLearnedBaseDate }) as LocalDate | undefined;
          originalLearnedBaseDate = ordinary ?? originalLearnedBaseDate;
        }
      }
    }
  }
  let regularity: AdaptivePriorForecast['regularity'];
  let regularBaseDate: LocalDate | undefined;
  if (eligible() && model && !personalAdaptiveModelIsDaily(model) && lastCompletedDate && !policy.schedule?.calendarTiming
    && lastPlanEvent?.regularity === 1 && lastPlanEvent.operationId === lastUnitOperationId) {
    const dates = (segmentUnits.get(segment) ?? []).slice(-40).map(unit => unit.date);
    // A backdated completion older than the last observation cannot set a new phase.
    if (dates.at(-1) === lastCompletedDate) {
      const baseline = predictPersonalAdaptiveDate(model, lastCompletedDate);
      const radius = adaptiveWindowRadius(personalAdaptiveNextIntervalDays(model, lastCompletedDate));
      const proposals = regularChoreCandidates(dates, baseline, radius);
      const selected = selectRegularChoreMethod(proposals, regularScores);
      if (selected && proposals[selected] !== baseline) regularBaseDate = proposals[selected];
      if (Object.keys(proposals).length) regularity = { baseline, radius, dates: proposals };
    }
  }
  let forecast: AdaptivePriorForecast | null = null;
  let cadenceRecommendation: AdaptiveHistoryState['cadenceRecommendation'];
  let placementFallback: AdaptiveHistoryState['placementFallback'] = originalLearnedBaseDate && originalLearnedBaseDate !== learnedBaseDate
    ? { originalLearnedBaseDate, preserveWindowWidth: true } : undefined;
  if (capture) {
    const last = events.at(-1);
    const forRoundId = typeof capture.forRoundId === 'function' ? capture.forRoundId(initialHistoryOperationId ?? lastPlanEvent?.operationId ?? null) : capture.forRoundId;
    if (!last || capture.afterOperationId !== last.operationId || !forRoundId || !Number.isFinite(Date.parse(capture.createdAt))
      || Date.parse(capture.createdAt) < Date.parse(last.recordedAt)) throw new Error('過去の事前予測は作成できません。');
    if (appliedOperations.has(last.operationId) && eligible() && model && lastCompletedDate && lastUnitOperationId && lastPlanEvent?.origin !== 'shared'
      && !reopensPriorForecast(last, forRoundId, lastUnitOperationId)) {
      const dates: AdaptivePriorForecast['dates'] = {};
      for (const candidate of latestCandidates) dates[candidate.method] = predictPersonalAdaptiveDate(candidate, lastCompletedDate);
      // The adopted method is its actual frozen model, never a newly fitted shadow version.
      dates[model.method] = predictPersonalAdaptiveDate(model, lastCompletedDate);
      const proposed = cadenceChange ? addDays(lastCompletedDate, cadenceChange.days) : undefined;
      forecast = { id: input.fingerprint(['forecast', revision, forRoundId]), sourceOperationId: last.operationId,
        sourceSequence: last.sequence, sourceRevision: revision, epoch, forRoundId, createdAt: capture.createdAt,
        sourceUnitOperationId: lastUnitOperationId,
        adoptedMethod: model.method, dates,
        ...(proposed && proposed !== dates[model.method] ? { cadenceChangeDate: proposed } : {}),
        ...(regularity ? { regularity } : {}) };
      const initialDays = policy.initialDays[policy.mode];
      if (input.recommendCadence && initialDays !== null && !policy.schedule?.calendarTiming
        && lastPlanEvent?.operationId === last.operationId && lastPlanEvent.regularity === 1 && last.operationId === lastUnitOperationId) {
        const completions = (segmentUnits.get(segment) ?? []).slice(-96).map(unit => unit.date);
        if (completions.at(-1) === lastCompletedDate) {
          const reference = { date: regularBaseDate ?? dates[model.method]!,
            radius: adaptiveWindowRadius(personalAdaptiveNextIntervalDays(model, lastCompletedDate)) };
          const observations = predictionHistory(completions, lastPlanEvent.historyEvidenceDates);
          // Preserve a newly adopted calendar rule. The display adjustment below can use supported monthly slots.
          const calendarMethodAdopted = (model.method === 'weekly' || model.method === 'monthEnd')
            && epoch === `method:${last.operationId}:${model.method}`;
          const matchingWindow = initialDays !== 1 && !personalAdaptiveModelIsDaily(model)
            && input.recoveryWindowRadius === reference.radius;
          const useOrdinaryWindow = input.recoveryWindowRadius === undefined || matchingWindow;
          const includeWindowEvidence = !calendarMethodAdopted && !policy.schedule && useOrdinaryWindow
            && Boolean(input.recommendCadence.selectDate) && observations.length >= 3 && reference.radius <= 3;
          const recommendation = input.recommendCadence({ dates: observations,
            baseline: reference.date, radius: reference.radius,
            initialDays, scores: recommendationScores, ...(includeWindowEvidence ? { includeWindowEvidence } : {}) });
          if (!calendarMethodAdopted && recommendation.date > lastCompletedDate && recommendation.date !== reference.date) {
            cadenceRecommendation = { date: recommendation.date, reference };
          }
          if (recordedOn) {
            const explicitWidth = input.recoveryWindowRadius;
            const ordinary = explicitWidth === undefined
              ? { date: cadenceRecommendation?.date ?? reference.date, radius: reference.radius }
              : { date: dates[model.method]!, radius: explicitWidth };
            const recovered = input.recoverExpiredCadence?.({ dates: completions, additionalDates: lastPlanEvent.historyEvidenceDates,
              initialDays, window: ordinary, recordedOn });
            if (recovered) {
              const original = explicitWidth === undefined ? cadenceRecommendation?.reference ?? ordinary : ordinary;
              cadenceRecommendation = { date: recovered, reference: { ...original, recoveredAfterExpiry: true } };
            }
          }
          if (model.method === 'monthEnd' && model.months === 1 && input.recoveryWindowRadius === undefined
            && !cadenceRecommendation?.reference.recoveredAfterExpiry) {
            const receivedOn = pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date;
            const shorter = shorterCadenceBeforeDistantMonthEnd(observations, dates.monthEnd!,
              cadenceRecommendation?.date ?? reference.date, receivedOn);
            if (shorter) cadenceRecommendation = { date: shorter, reference: cadenceRecommendation?.reference ?? reference };
          }
          const selectDate = calendarMethodAdopted
            ? input.recommendCadence.selectSupportedMonthlyDate : input.recommendCadence.selectDate;
          if (selectDate && !policy.schedule && useOrdinaryWindow
            && (input.recoveryWindowRadius === undefined || !cadenceRecommendation?.reference.recoveredAfterExpiry)) {
            const ordinary = cadenceRecommendation?.date ?? reference.date;
            const options = { dates: observations, date: ordinary, radius: reference.radius,
              recordedOn: pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date, initialDays,
              ruleDate: dates[model.method]!,
              alternatives: [Object.values(dates), Object.values(regularity?.dates ?? {}), Object.values(recommendation.alternatives)] as const };
            let date = selectDate(options);
            // The display and the newly adopted weekday can differ. Restore the rule only when both forecasts select it.
            if (!date && calendarMethodAdopted && model.method === 'weekly' && ordinary !== options.ruleDate
              && input.recommendCadence.selectDate?.(options) === options.ruleDate) date = options.ruleDate;
            date = recommendation.selectEvidenceDate?.({ ...options, date: date ?? ordinary }) ?? date;
            if (date) cadenceRecommendation = { date, reference: cadenceRecommendation?.reference ?? reference };
          }
          if (matchingWindow && cadenceRecommendation && !cadenceRecommendation.reference.recoveredAfterExpiry
            && !supportedCustomWindowDate(completions, dates[model.method]!, cadenceRecommendation.date)) {
            cadenceRecommendation = undefined;
          }
          // A weekly rule can be adopted after missing the other slot of a twice-weekly chore.
          const newlyWeekly = calendarMethodAdopted && model.method === 'weekly' && initialDays >= 3 && initialDays <= 6;
          if ((!calendarMethodAdopted || newlyWeekly) && !policy.schedule && useOrdinaryWindow
            && !cadenceRecommendation?.reference.recoveredAfterExpiry) {
            const date = cadenceRecommendation?.date ?? (matchingWindow ? dates[model.method]! : reference.date);
            const receivedOn = pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date;
            const transition = selectRepeatedTransitionWindow({ dates: observations, date, radius: reference.radius, initialDays,
              recordedOn: receivedOn }) as LocalDate | undefined;
            const recoveredSecondSlot = newlyWeekly && date === addDays(lastCompletedDate, 7) && transition === addDays(lastCompletedDate, 4);
            if (transition && (!newlyWeekly || recoveredSecondSlot)) cadenceRecommendation = { date: transition,
              reference: cadenceRecommendation?.reference ?? reference, ...(recoveredSecondSlot ? { restoredWeeklySlot: true } : {}) };
            const resumed = selectResumedWeeklyPair({ dates: observations, date: cadenceRecommendation?.date ?? date,
              radius: reference.radius, initialDays, recordedOn: receivedOn }) as LocalDate | undefined;
            if (resumed) {
              placementFallback = { originalRecommendation: cadenceRecommendation };
              cadenceRecommendation = { date: resumed, reference: cadenceRecommendation?.reference ?? reference, restoredWeeklySlot: true };
            }
          }
          if (initialDays === 1 && (input.recoveryWindowRadius === undefined || input.recoveryWindowRadius === 0)
            && reference.radius === 0 && !policy.schedule && personalAdaptiveModelIsDaily(model)
            && reference.date === addDays(lastCompletedDate, 1)
            && !cadenceRecommendation?.reference.recoveredAfterExpiry
            && (cadenceRecommendation?.date ?? reference.date) <= addDays(lastCompletedDate, 3)
            && pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date === lastCompletedDate
            && confirmedWeeklyBreak(observations, lastCompletedDate)) {
            cadenceRecommendation = { date: addDays(lastCompletedDate, 3),
              reference: cadenceRecommendation?.reference ?? reference, confirmedWeeklyBreak: true };
          }
          // This three-day window would lose its first day before it is published.
          // Retain the original date for slot allocation and the original learning reference.
          if (recordedOn && lastCompletedDate < recordedOn && reference.radius === 1
            && cadenceRecommendation?.date === recordedOn && !cadenceRecommendation.reference.recoveredAfterExpiry
            && !policy.schedule && input.recoveryWindowRadius === undefined && !calendarMethodAdopted) {
            cadenceRecommendation = {
              ...cadenceRecommendation, date: addDays(recordedOn, 1), lateReceiptOriginalDate: recordedOn,
            };
          }
          if (initialDays >= 25 && initialDays <= 36 && reference.radius >= 1 && reference.radius <= 3
            && observations.length >= 8 && !policy.schedule && input.recoveryWindowRadius === undefined && !placementFallback
            && !cadenceRecommendation?.reference.recoveredAfterExpiry && !cadenceRecommendation?.lateReceiptOriginalDate) {
            const centre = coverMonthEnd({ dates: observations, ordinary: cadenceRecommendation?.date ?? reference.date,
              issuedOn: pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date,
              initialDays, radius: reference.radius,
              alternatives: [Object.values(dates), Object.values(regularity?.dates ?? {}), Object.values(recommendation.alternatives)],
            }) as LocalDate | undefined;
            if (centre) {
              placementFallback = { originalRecommendation: cadenceRecommendation };
              cadenceRecommendation = { date: centre, reference: cadenceRecommendation?.reference ?? reference };
            }
          }
          if (initialDays >= 2 && initialDays <= 16 && observations.length >= 9
            && !policy.schedule && useOrdinaryWindow && !placementFallback
            && !cadenceRecommendation?.reference.recoveredAfterExpiry && !cadenceRecommendation?.lateReceiptOriginalDate) {
            const date = continueAlternation({ dates: observations, initialDays,
              ordinary: cadenceRecommendation?.date ?? reference.date, radius: reference.radius,
              issuedOn: pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date,
            }) as LocalDate | undefined;
            if (date) {
              placementFallback = { originalRecommendation: cadenceRecommendation };
              cadenceRecommendation = { date, reference: cadenceRecommendation?.reference ?? reference, restoredAlternatingSlot: true };
            }
          }
          if (initialDays >= 2 && initialDays <= 12 && reference.radius === 0 && useOrdinaryWindow
            && observations.length >= 11
            && !policy.schedule && !placementFallback && cadenceRecommendation && !cadenceRecommendation.reference.recoveredAfterExpiry
            && !cadenceRecommendation.lateReceiptOriginalDate && !cadenceRecommendation.confirmedWeeklyBreak
            && !cadenceRecommendation.restoredWeeklySlot && !cadenceRecommendation.restoredAlternatingSlot) {
            const date = confirmedResumption({ dates: observations, ordinary: cadenceRecommendation.date,
              rule: dates[model.method]!, radius: reference.radius,
              issuedOn: pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date }) as LocalDate | undefined;
            if (date) {
              placementFallback = { originalRecommendation: cadenceRecommendation, exactDate: date };
              cadenceRecommendation = { date, reference: cadenceRecommendation.reference };
            }
          }
          const monthlyInterval = initialDays >= 12 && initialDays <= 34;
          const weeklyMultiple = initialDays >= 7 && initialDays <= 35 && initialDays % 7 === 0;
          if ((monthlyInterval || weeklyMultiple) && !policy.schedule && !placementFallback
            && input.recoveryWindowRadius === undefined && !cadenceRecommendation?.reference.recoveredAfterExpiry
            && !cadenceRecommendation?.lateReceiptOriginalDate) {
            const options = { dates: observations, issuedOn: pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date,
              ordinary: cadenceRecommendation?.date ?? reference.date, initialDays, radius: reference.radius };
            const monthly = monthlyInterval ? recommendMonthlySlot(options) ?? additionalMonthlyDate(options) : undefined;
            const earlier = weeklyMultiple && !monthly ? weeklyMultipleCandidate({ ...options, period: initialDays,
              latestActual: lastCompletedDate }) : undefined;
            let refit: LocalDate | undefined;
            const adopted = model.method;
            if (!monthly && !earlier && monthlyInterval && adopted !== 'recentCadence' && options.ordinary === dates[adopted]) {
              const fitted = latestCandidates.find(candidate => candidate.method === adopted);
              if (fitted) refit = supportedRefit({ ...options, adopted: options.ordinary,
                fitted: predictPersonalAdaptiveDate(fitted, lastCompletedDate) }) as LocalDate | undefined;
            }
            const centre = (monthly ?? earlier ?? refit) as LocalDate | undefined;
            if (centre) {
              placementFallback = { originalRecommendation: cadenceRecommendation, preserveWindowWidth: true,
                ...(refit ? { requireNominalWindow: true } : {}) };
              cadenceRecommendation = { date: centre, reference: cadenceRecommendation?.reference ?? reference };
            }
          }
          if (!policy.schedule && !placementFallback && useOrdinaryWindow && reference.radius === 0
            && !cadenceRecommendation?.reference.recoveredAfterExpiry && !cadenceRecommendation?.lateReceiptOriginalDate) {
            const options = { dates: observations, initialDays, ordinary: cadenceRecommendation?.date ?? reference.date,
              issuedOn: pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date, radius: reference.radius, model };
            const restored = recoverBeforeWeeklyAnchor(options) as LocalDate | undefined;
            const date = restored ?? nextAfterCompletedWeeklySlot({ ...options, slots: recommendation.alternatives.slots });
            if (date) {
              placementFallback = { originalRecommendation: cadenceRecommendation, preserveWindowWidth: true };
              cadenceRecommendation = { date: date as LocalDate, reference: cadenceRecommendation?.reference ?? reference,
                ...(restored ? { restoredBeforeWeeklyAnchor: true } : {}) };
            }
          }
          if (!policy.schedule && !placementFallback && useOrdinaryWindow
            && !cadenceRecommendation?.reference.recoveredAfterExpiry && !cadenceRecommendation?.lateReceiptOriginalDate) {
            const next = selectWeeklyReturn({ dates: observations, ordinary: cadenceRecommendation?.date ?? reference.date,
              recordedOn: pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date,
              radius: reference.radius, initialDays, weeklyDate: dates.weekly, slotDate: recommendation.alternatives.slots }) as LocalDate | undefined;
            if (next) {
              placementFallback = { originalRecommendation: cadenceRecommendation, preserveWindowWidth: true, requireNominalWindow: true };
              cadenceRecommendation = { date: next, reference: cadenceRecommendation?.reference ?? reference };
            }
          }
          // With just two advancing completions, an older history-only day can
          // precede both. Keep the first round frozen and use it only on this new issue.
          const older = lastPlanEvent.historyEvidenceDates;
          if (completions.length === 2 && active.size === 2 && older?.length === 1 && older[0] < completions[0]
            && initialDays >= 2 && initialDays <= 6 && !policy.schedule && !placementFallback && useOrdinaryWindow
            && reference.radius === 0 && !cadenceRecommendation?.reference.recoveredAfterExpiry
            && !cadenceRecommendation?.lateReceiptOriginalDate && daysBetween(completions[0], lastCompletedDate) === 7
            && (cadenceRecommendation?.date ?? reference.date) === addDays(lastCompletedDate, 7)
            && events.every(event => event.type !== 'settings' && (event.type !== 'complete' || event.origin === 'personal'))) {
            const nextGap = 7 - daysBetween(older[0], completions[0]);
            if (nextGap >= 2 && nextGap <= 5 && Math.abs(nextGap - initialDays) <= 1) {
              const date = addDays(lastCompletedDate, nextGap);
              if (date > pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date) {
                placementFallback = { originalRecommendation: cadenceRecommendation, preserveWindowWidth: true, requireNominalWindow: true };
                cadenceRecommendation = { date, reference: cadenceRecommendation?.reference ?? reference };
              }
            }
          }
          if (initialDays >= 10 && initialDays <= 21 && reference.radius >= 2 && reference.radius <= 3
            && observations.length >= 9 && !policy.schedule && !placementFallback && input.recoveryWindowRadius === undefined
            && !calendarMethodAdopted && !cadenceRecommendation?.reference.recoveredAfterExpiry
            && !cadenceRecommendation?.lateReceiptOriginalDate
            && events.every(event => event.type !== 'settings' && (event.type !== 'complete' || event.origin === 'personal'))) {
            const next = corroboratedMonthlyPair({ dates: observations, initialDays, radius: reference.radius,
              ordinary: cadenceRecommendation?.date ?? reference.date,
              issuedOn: pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date }) as LocalDate | undefined;
            if (next) {
              placementFallback = { originalRecommendation: cadenceRecommendation, preserveWindowWidth: true, requireNominalWindow: true };
              cadenceRecommendation = { date: next, reference: cadenceRecommendation?.reference ?? reference };
            }
          }
          // An automatic window only needs a correction if it misses the
          // calendar date. Wait for two cycles of a possible three-gap rotation.
          const singleDay = input.recoveryWindowRadius === 0;
          const automaticWindow = input.recoveryWindowRadius === undefined && reference.radius < 7;
          if ((singleDay || automaticWindow) && reference.radius > 0 && initialDays >= 23 && initialDays <= 157
            && !policy.schedule && policy.fixedDays === null && !placementFallback && observations === completions
            && !cadenceRecommendation?.reference.recoveredAfterExpiry && !cadenceRecommendation?.lateReceiptOriginalDate
            && completions.length >= (singleDay ? 2 : 7)
            && model.method !== 'monthlyDate' && model.method !== 'weekly'
            && pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date === lastCompletedDate
            && segmentUnits.get(segment)!.slice(-12).every(unit => unit.cadenceEvidence)) {
            const ordinary = singleDay ? dates[model.method]! : cadenceRecommendation?.date ?? reference.date;
            // A weekend advance explaining every record takes priority over
            // a near match even when the ordinary date is already correct.
            const weekday = singleDay ? weekdayMonthlySlot(completions, initialDays) : undefined;
            const checkCalendar = model.method === 'median' || model.method === 'exponential' || model.method === 'recentCadence'
              || (singleDay && model.method === 'alternating' && completions.length >= 7);
            const date = (weekday ?? (checkCalendar ? exactMonthlySlot(completions, initialDays, ordinary, singleDay) : undefined)) as LocalDate | undefined;
            const change = date ? Math.abs(daysBetween(ordinary, date)) : 0;
            if (date && change > (singleDay ? 0 : reference.radius) && change <= 7) {
              placementFallback = { originalRecommendation: cadenceRecommendation, preserveWindowWidth: true, requireNominalWindow: true };
              cadenceRecommendation = { date, reference: singleDay ? { date: ordinary, radius: 0 } : reference, confirmedMonthSlot: true };
            }
          }
          // Only a newly completed, automatic round can shift. Keep the original
          // reference for learning and let the allocator compare both reservations.
          if ((singleDay || automaticWindow) && (initialDays <= 21 || initialDays === 28) && completions.length >= 2
            && !policy.schedule && policy.fixedDays === null && !placementFallback && observations === completions
            && model.method !== 'monthlyDate'
            && !cadenceRecommendation?.reference.recoveredAfterExpiry && !cadenceRecommendation?.lateReceiptOriginalDate
            && !cadenceRecommendation?.confirmedWeeklyBreak && !cadenceRecommendation?.restoredWeeklySlot
            && pinnedClockAt(Date.parse(lastPlanEvent.recordedAt), lastPlanEvent.timeZone).date === lastCompletedDate
            && segmentUnits.get(segment)!.slice(-28).every(unit => unit.cadenceEvidence)) {
            const recent = completions.slice(-28);
            const gaps = recent.slice(1).map((date, i) => daysBetween(recent[i], date));
            const next = model.method === 'monthEnd' || initialDays === 28
              ? establishedWeeks(gaps, initialDays)
              : repeatedCycleGap(gaps, initialDays) ?? establishedWeeks(gaps, initialDays);
            const rule = dates[model.method]!;
            const radius = singleDay ? 0 : reference.radius;
            const ordinary = singleDay && !matchingWindow ? rule
              : cadenceRecommendation?.date ?? (singleDay ? rule : reference.date);
            if (next && next > radius) {
              const date = addDays(lastCompletedDate, next);
              const change = Math.abs(daysBetween(ordinary, date));
              if (change > radius && change <= 7 && (!singleDay || Math.abs(daysBetween(rule, date)) <= 7)) {
                placementFallback = { originalRecommendation: cadenceRecommendation, preserveWindowWidth: true, requireNominalWindow: true };
                cadenceRecommendation = { date, reference: singleDay ? { date: rule, radius: 0 } : reference, confirmedCycle: true };
              }
            }
          }
          if (Object.keys(recommendation.alternatives).length) {
            forecast.cadenceRecommendation = { ...reference, alternatives: recommendation.alternatives };
          }
        }
      }
    }
  }
  const lastPlanCompletion = lastPlanEvent ? { operationId: lastPlanEvent.operationId, completionId: lastPlanEvent.completionId,
    roundId: lastPlanEvent.roundId, date: lastPlanEvent.localDate, origin: lastPlanEvent.origin, ...(lastPlanEvent.ruleDate ? { ruleDate: lastPlanEvent.ruleDate } : {}) } : null;
  return { policy, model, revision, epoch, lastCompletedDate, lastPlanCompletion, validUnitCount: units.filter(row => row.generation === generation).length,
    validIntervalCount: edgeCounts.get(generation) ?? 0, scores, forecast, issues,
    ...(initialHistoryOperationId ? { initialHistoryOperationId } : {}),
    ...(learnedBaseDate ? { learnedBaseDate } : {}),
    ...(regularBaseDate ? { regularBaseDate } : {}),
    ...(cadenceRecommendation ? { cadenceRecommendation } : {}), ...(placementFallback ? { placementFallback } : {}) };
}
