import { addDays, daysBetween } from '../local-date.ts';
import type { ExpiredPersonalCadenceRecovery } from './personal-models';
import { createIntervalFilter } from './recommendation/interval-filter.mjs';

const maxForecastDays = 45;
const maxHistory = 36;

/** Look ahead from receipt only when the ordinary window has already closed. */
export const recoverExpiredPersonalCadence: ExpiredPersonalCadenceRecovery = ({
  dates, additionalDates, initialDays, window, recordedOn,
}) => {
  const last = dates.at(-1);
  if (!last || dates.length < 5 || addDays(window.date, window.radius) >= recordedOn) return undefined;
  const elapsedDays = daysBetween(last, recordedOn);
  if (elapsedDays <= 0 || elapsedDays >= maxForecastDays) return undefined;
  const recent = dates.slice(-maxHistory);
  const observed = new Set(recent);
  for (const date of additionalDates ?? []) {
    if (date < last && (dates.length < maxHistory || date > recent[0])) observed.add(date);
  }
  const filter = createIntervalFilter(initialDays);
  for (const date of [...observed].sort()) filter.observe(Date.parse(date) / 86_400_000);
  const { gap, confidence } = filter.forecast(window.radius, elapsedDays);
  return gap !== undefined && gap <= maxForecastDays && confidence >= (window.radius ? 0.50 : 0.38)
    ? addDays(last, gap) : undefined;
};
