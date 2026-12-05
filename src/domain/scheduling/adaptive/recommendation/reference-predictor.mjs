import { predictChoreDate as predictSpecialist } from './ranked-date.mjs';
import { keepsInitialPeriod, keepsRecentlyLearnedPeriod } from './initial-period.mjs';
export function predictChoreDate(input) {
  const proposal = predictSpecialist(input);
  const keep = keepsInitialPeriod(input.dates, input.initialDays, input.baseline, proposal.date)
    || keepsRecentlyLearnedPeriod(input, proposal.date);
  return keep ? {
    ...proposal,
    date: input.baseline
  } : proposal;
}
