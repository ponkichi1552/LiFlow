import type { LocalDate } from '../../shared/types';
import type { PersonalCadenceLearner } from './personal-models';
import { createUnknownPriorHistory, isoDay, scoreUnknownPrior } from './recommendation/learned-candidates.mjs';
import { selectReceiptDate } from './recommendation/receipt-date.mjs';
import weights from './recommendation/learned-weights.json' with { type: 'json' };
import lateRecordWeights from './recommendation/learned-late-weights.json' with { type: 'json' };

type History = ReturnType<typeof createUnknownPriorHistory>;
let cache: { dates: readonly LocalDate[]; history: History; issuance: ReturnType<History['observe']> } | undefined;

export const inferPersonalCadence: PersonalCadenceLearner = (dates, repeatedLateRecords) => {
  const reuse = cache && cache.dates.length <= dates.length && cache.dates.every((date, index) => date === dates[index]) ? cache : undefined;
  const history = reuse?.history ?? createUnknownPriorHistory();
  let issuance = reuse?.issuance;
  for (const date of dates.slice(reuse?.dates.length ?? 0)) issuance = history.observe(date);
  cache = { dates: [...dates], history, issuance };
  if (!issuance) return;
  const forecast = scoreUnknownPrior(issuance, repeatedLateRecords ? lateRecordWeights : weights);
  if (!forecast || forecast.date <= issuance.day) return;
  return {
    periodDays: issuance.interval,
    nextDate: isoDay(forecast.date) as LocalDate,
    selectDate: input => selectReceiptDate(input, { ...forecast, scores: new Map(forecast.scores) }) as LocalDate | undefined,
  };
};
