import type { LocalDate } from '../../shared/types';
import { addDays, daysBetween, parseLocalDate } from '../local-date.ts';
import {
  adaptiveModelIsDaily, adaptiveNextIntervalDays, adaptiveRepresentativeDays, adaptiveWindowRadius, nearestMonthEnd, predictAdaptiveDate, weightedIntervalMedian,
} from './models.ts';
import type { AdaptiveForecastScore, AdaptiveMethod, AdaptiveModel } from './models';
import type { AdaptiveRoundPlacement } from './placement';

export type PersonalAdaptiveMethod = AdaptiveMethod | 'recentCadence';
export type PersonalAdaptiveModel = AdaptiveModel | { method: 'recentCadence'; days: number };
export interface PersonalAdaptiveForecastScore extends Omit<AdaptiveForecastScore, 'errors'> {
  errors: Partial<Record<PersonalAdaptiveMethod, number>>;
}
export interface PersonalCadenceReference {
  date: LocalDate;
  radius: number;
  /** The next date was recalculated after a backdated completion. */
  recoveredAfterExpiry?: true;
}
export type PersonalCadenceDateSelector = (input: {
  dates: readonly LocalDate[];
  date: LocalDate;
  radius: number;
  recordedOn: LocalDate;
  initialDays: number | null;
  ruleDate: LocalDate;
  /** The base and regular models, followed by the recommendation's shadow dates. */
  alternatives: readonly [readonly LocalDate[], readonly LocalDate[], readonly LocalDate[]];
}) => LocalDate | undefined;

export interface PersonalCadenceRecommendation {
  date: LocalDate;
  alternatives: Record<string, LocalDate>;
  selectEvidenceDate?: PersonalCadenceDateSelector;
}
export type PersonalCadenceRecommender = ((input: {
  dates: readonly LocalDate[];
  baseline: LocalDate;
  radius: number;
  initialDays: number;
  scores: readonly Record<string, number>[];
  includeWindowEvidence?: boolean;
}) => PersonalCadenceRecommendation) & {
  selectDate?: PersonalCadenceDateSelector;
  selectSupportedMonthlyDate?: PersonalCadenceDateSelector;
};
export type ExpiredPersonalCadenceRecovery = (input: {
  dates: readonly LocalDate[];
  additionalDates?: readonly LocalDate[];
  initialDays: number | null;
  window: PersonalCadenceReference;
  recordedOn: LocalDate;
}) => LocalDate | undefined;
export type PersonalCadenceLearner = (dates: readonly LocalDate[], repeatedLateRecords: boolean) => {
  periodDays: number;
  nextDate: LocalDate;
  selectDate?: PersonalCadenceDateSelector;
} | undefined;
export interface PersonalAdaptiveRoundPlacement extends AdaptiveRoundPlacement {
  /** Original calendar phase used when the personal prediction moves the center. */
  ruleBaseDate?: LocalDate;
  /** Cadence prediction made before the recommendation model chose a different date. */
  cadenceReference?: PersonalCadenceReference;
  /** Ordinary placement to reuse when a proposed date cannot keep the active round’s width and time slot. */
  monthlyFallback?: { date: LocalDate; reference?: PersonalCadenceReference; requireNominalWindow?: true };
}

export function validatePersonalCadenceReference(reference: PersonalCadenceReference) {
  parseLocalDate(reference.date);
  if (!Number.isInteger(reference.radius) || reference.radius < 0 || reference.radius > 14
    || reference.recoveredAfterExpiry !== undefined && reference.recoveredAfterExpiry !== true) {
    throw new Error('周期学習の実施期間を確認してください。');
  }
}

/** The new personal method chooses a different period with the same date and window rules. */
function periodModel(model: PersonalAdaptiveModel): AdaptiveModel {
  return model.method === 'recentCadence' ? { method: 'median', days: model.days } : model;
}

export function personalAdaptiveRepresentativeDays(model: PersonalAdaptiveModel) {
  return adaptiveRepresentativeDays(periodModel(model));
}

export function personalAdaptiveNextIntervalDays(model: PersonalAdaptiveModel, completedDate: LocalDate, ruleDate?: LocalDate) {
  return adaptiveNextIntervalDays(periodModel(model), completedDate, ruleDate);
}

export function predictPersonalAdaptiveDate(model: PersonalAdaptiveModel, completedDate: LocalDate, ruleDate?: LocalDate) {
  return predictAdaptiveDate(periodModel(model), completedDate, ruleDate);
}

export function personalAdaptiveModelIsDaily(model: PersonalAdaptiveModel) {
  return adaptiveModelIsDaily(periodModel(model));
}

type CadenceChange = { days: number; confirmed: boolean };

/** Two gaps can issue a shadow prediction. Three are required to consider a change. */
export function fitCadenceChange(dates: readonly LocalDate[]): CadenceChange | null {
  const tail = dates.slice(-9);
  const gaps = tail.slice(1).map((date, index) => daysBetween(tail[index], date));
  for (const count of [4, 3, 2]) {
    if (gaps.length < count + 4) continue;
    const recent = gaps.slice(-count);
    const earlier = gaps.slice(-count - 4, -count);
    const oldDays = [...earlier].sort((a, b) => a - b)[1];
    const days = Math.round(weightedIntervalMedian(recent));
    const separated = Math.abs(days - oldDays) >= Math.max(3, oldDays * 0.3);
    const bandsApart = days > oldDays ? Math.min(...recent) - Math.max(...earlier) : Math.min(...earlier) - Math.max(...recent);
    const olderSpread = Math.max(...earlier) - Math.min(...earlier);
    const recentSpread = Math.max(...recent) - Math.min(...recent);
    if (separated && bandsApart >= 2 && olderSpread <= (oldDays >= 14 ? 2 : 1) && recentSpread <= 1) {
      // Three identical long gaps can be a run of missed check-ins after a
      // short routine. Look for one more observation on a large lengthening.
      return { days, confirmed: count >= (days > oldDays * 2.5 ? 4 : 3) };
    }
  }
  return null;
}

/** A learned month-end phase can advance multiple months when shorter rounds are closed early. */
export function shorterCadenceBeforeDistantMonthEnd(
  dates: readonly LocalDate[], ruleDate: LocalDate, suggestedDate: LocalDate, receivedOn: LocalDate,
): LocalDate | undefined {
  const latest = dates.at(-1);
  if (!latest || dates.length < 13) return;
  const monthRadius = adaptiveWindowRadius(30);
  const horizon = 31 + monthRadius;
  if (daysBetween(latest, ruleDate) <= horizon || daysBetween(latest, suggestedDate) <= horizon) return;

  const tail = dates.slice(-9);
  const gaps = tail.slice(1).map((date, index) => daysBetween(tail[index], date));
  const singleIntervals = gaps.filter(gap => gap <= 21);
  if (singleIntervals.length < 3) return;
  const period = Math.round(weightedIntervalMedian(singleIntervals));
  const tolerance = Math.max(1, adaptiveWindowRadius(period));
  const isSingle = (gap: number) => Math.abs(gap - period) <= tolerance;
  if (!isSingle(gaps.at(-1)!) || gaps.filter(isSingle).length < 3) return;
  const aligned = gaps.filter(gap => {
    const multiple = Math.round(gap / period);
    return multiple >= 1 && multiple <= 4 && Math.abs(gap - multiple * period) <= tolerance;
  });
  if (aligned.length < 6) return;
  const awayFromMonthEnd = tail.filter(date => Math.abs(daysBetween(date, nearestMonthEnd(date))) > monthRadius);
  if (awayFromMonthEnd.length < 3) return;
  const next = addDays(latest, period);
  return next > receivedOn ? next : undefined;
}
