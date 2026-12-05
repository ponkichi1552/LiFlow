import referenceModel from './reference-weights.json';
import exactDayModel from './day-weights.json';
import { createIntervalFilter } from './interval-filter.mjs';
import { predictChoreDate as referenceForecast } from './reference-predictor.mjs';
import { possibleWindows } from './window-probability.mjs';
const settings = {
  temperature: 1,
  confidence: 0.57,
  benefit: 0.12,
  movement: 1
};
/**
 * @typedef {{ last: number, exact: number[][], reference?: number[][], filtered: number[] }} WindowEvidence
 */

/** @returns {{ date: string, shadow?: Record<string, string>, windowEvidence?: WindowEvidence }} */
export function predictChoreDate(input) {
  if (!input.dates.length) return {
    date: input.baseline
  };
  let {
    filter
  } = input;
  if (!filter) {
    filter = createIntervalFilter(input.initialDays);
    for (const date of input.dates) filter.observe(Date.parse(date) / 86_400_000);
  }
  const reference = referenceForecast({
    ...input,
    model: referenceModel,
    filter
  });
  const filtered = filter.forecast(input.radius);
  const {
    alternatives: [next], scoresByDay
  } = possibleWindows({
    ...input,
    model: exactDayModel,
    reference: reference.date,
    filtered
  }, [settings.temperature]);
  const choose = next.movement > 0 && next.movement <= settings.movement && next.confidence >= settings.confidence && next.benefit >= settings.benefit;
  const prediction = choose ? { ...reference, date: next.date } : reference;
  if (!scoresByDay) return prediction;
  return {
    ...prediction,
    windowEvidence: { last: Date.parse(input.dates.at(-1)) / 86_400_000,
      exact: scoresByDay, reference: reference.scoresByDay, filtered: filtered.support }
  };
}
