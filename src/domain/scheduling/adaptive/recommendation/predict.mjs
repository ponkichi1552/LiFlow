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
  const {
    alternatives: [next]
  } = possibleWindows({
    ...input,
    model: exactDayModel,
    reference: reference.date,
    filtered: filter.forecast(input.radius)
  }, [settings.temperature]);
  const choose = next.movement > 0 && next.movement <= settings.movement && next.confidence >= settings.confidence && next.benefit >= settings.benefit;
  return choose ? {
    ...reference,
    date: next.date
  } : reference;
}
