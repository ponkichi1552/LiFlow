import { validOpenMeteoDetails } from './open-meteo-details.mjs';

const hour = 3_600_000;
export const openMeteoRainPeriod = 3 * hour;

export function validOpenMeteoRain(value, regionId) {
  return Boolean(value && value.regionId === regionId && Number.isSafeInteger(value.issued)
    && Number.isSafeInteger(value.checked) && value.issued <= value.checked && Number.isSafeInteger(value.from)
    && value.from >= value.issued && value.from % openMeteoRainPeriod === 0 && Array.isArray(value.values)
    && value.values.length <= 80 && value.from + value.values.length * openMeteoRainPeriod <= value.issued + 240 * hour
    && value.values.every(row => row === null || Number.isFinite(row) && row >= 0 && row <= 100)
    && (value.details === undefined || validOpenMeteoDetails(value.details))
    && (value.values.some(row => row !== null) || value.details !== undefined));
}

export function openMeteoRainExpires(value) {
  return Math.min(value.checked + 6 * hour, value.issued + 24 * hour);
}
