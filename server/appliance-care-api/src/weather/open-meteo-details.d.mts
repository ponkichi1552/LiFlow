import type { MetMeasurements } from './forecast.d.mts';

export type OpenMeteoBlock = { length: number; conditions?: string; series: Record<string, (number | null)[]> };
export type OpenMeteoDetails = OpenMeteoBlock & {
  issued: number;
  checked: number;
  from: number;
  later?: OpenMeteoBlock;
  lastDay?: OpenMeteoBlock;
};
export const forecastDetailDays: number;
export function openMeteoConditionCode(cloud: unknown, precipitation: unknown, snowfallWater: unknown): string;
export function openMeteoConditionAt(snapshot: OpenMeteoDetails, time: number): '晴れ' | '晴れ時々くもり' | 'くもり' | '雨' | '雪' | 'みぞれ' | null;
export function sliceOpenMeteoBlock(block: OpenMeteoBlock, from: number, through: number): OpenMeteoBlock;
export function splitOpenMeteoDetails(snapshot: OpenMeteoDetails): OpenMeteoDetails;
export function openMeteoDayTemperatures(snapshot: OpenMeteoDetails, start: number): number[] | undefined;
export const openMeteoHour: number;
export const openMeteoDetailRanges: Record<string, readonly [number, number]>;
export function validOpenMeteoDetailValue(metric: string, value: unknown): value is number;
export function validOpenMeteoDetails(value: unknown): value is OpenMeteoDetails;
export function openMeteoDetailsExpires(value: OpenMeteoDetails): number;
export function openMeteoPointAndPreviousRain(snapshot: OpenMeteoDetails, time: number): {
  details: MetMeasurements;
  previousRain: number | undefined;
} | null;
