import type { MetMeasurements } from './forecast.d.mts';

export type OpenMeteoDetails = {
  issued: number;
  checked: number;
  from: number;
  length: number;
  series: Record<string, (number | null)[]>;
};
export const openMeteoHour: number;
export const openMeteoDetailRanges: Record<string, readonly [number, number]>;
export function validOpenMeteoDetailValue(metric: string, value: unknown): value is number;
export function validOpenMeteoDetails(value: unknown): value is OpenMeteoDetails;
export function openMeteoDetailsExpires(value: OpenMeteoDetails): number;
export function openMeteoPointAndPreviousRain(snapshot: OpenMeteoDetails, time: number): {
  details: MetMeasurements;
  previousRain: number | undefined;
} | null;
