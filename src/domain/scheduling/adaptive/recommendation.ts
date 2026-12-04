import type { PersonalCadenceDateSelector, PersonalCadenceRecommender, PersonalCadenceRecommendation } from './personal-models';
import type { LocalDate } from '../../shared/types';
import { predictChoreDate } from './recommendation/predict.mjs';
import { selectCalibratedWindow } from './recommendation/calibrated-window.mjs';
import { selectReceiptDate } from './recommendation/receipt-date.mjs';
import { createIntervalFilter } from './recommendation/interval-filter.mjs';
import { withDutyCalendar } from './recommendation/work-rotation-recommendation.mjs';
import { selectHalfMonthSlot } from './recommendation/half-month-slots.mjs';
import { retainMonthlyPattern } from './recommendation/retain-monthly-pattern.mjs';
import { selectFortnightlySlot } from './recommendation/fortnightly-slot.mjs';
import { adjustForWeeklyRecordGaps } from './recommendation/weekly-record-gaps.mjs';

let filterCache: {
  dates: readonly LocalDate[];
  initialDays: number;
  filter: ReturnType<typeof createIntervalFilter>;
} | undefined;

const ordinaryRecommendation: PersonalCadenceRecommender = (input): PersonalCadenceRecommendation => {
  const cached = filterCache;
  const reuse = cached?.initialDays === input.initialDays && cached.dates.length <= input.dates.length
    && cached.dates.every((date, index) => date === input.dates[index]);
  const filter = reuse ? cached.filter : createIntervalFilter(input.initialDays);
  const observed = reuse ? cached.dates.length : 0;
  for (const date of input.dates.slice(observed)) filter.observe(Date.parse(date) / 86_400_000);
  // A trimmed, undone or otherwise changed history starts over. Only an exact prefix can be reused.
  filterCache = { dates: [...input.dates], initialDays: input.initialDays, filter };
  const prediction = predictChoreDate({ ...input, filter });
  const evidence = prediction.windowEvidence;
  return {
    date: prediction.date as LocalDate,
    alternatives: (prediction.shadow ?? {}) as Record<string, LocalDate>,
    ...(evidence ? { selectEvidenceDate: (options: Parameters<PersonalCadenceDateSelector>[0]) =>
      selectCalibratedWindow(options, evidence) as LocalDate | undefined } : {})
  };
};

function selectSupportedMonthlyDate(options: Parameters<PersonalCadenceDateSelector>[0], selectedDate?: LocalDate) {
  return (retainMonthlyPattern(options, selectedDate) ?? selectHalfMonthSlot(options, selectedDate)) as LocalDate | undefined;
}

const selectDate: PersonalCadenceDateSelector = options => {
  const nearby = selectReceiptDate(options, undefined) as LocalDate | undefined;
  const adjusted = adjustForWeeklyRecordGaps({ ...options, date: nearby ?? options.date }) as LocalDate | undefined;
  const current = adjusted ?? nearby;
  const fortnightly = selectFortnightlySlot({ ...options, date: current ?? options.date }) as LocalDate | undefined;
  const selected = fortnightly ?? current;
  return selectSupportedMonthlyDate(options, selected) ?? selected;
};
export const recommendPersonalCadence: PersonalCadenceRecommender = Object.assign(
  withDutyCalendar(ordinaryRecommendation), { selectDate, selectSupportedMonthlyDate });
