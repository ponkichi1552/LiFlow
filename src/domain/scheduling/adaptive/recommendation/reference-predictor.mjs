import { predictChoreDate as predictSpecialist } from './ranked-date.mjs';
import { keepsInitialPeriod } from './initial-period.mjs';
export function predictChoreDate(input) {
  const proposal = predictSpecialist(input);
  return keepsInitialPeriod(input.dates, input.initialDays, input.baseline, proposal.date) ? {
    ...proposal,
    date: input.baseline
  } : proposal;
}
