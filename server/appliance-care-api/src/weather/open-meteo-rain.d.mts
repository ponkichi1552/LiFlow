import type { OpenMeteoDetails } from './open-meteo-details.d.mts';

export type OpenMeteoRain = { regionId: string; issued: number; checked: number; from: number; values: (number | null)[]; details?: OpenMeteoDetails };
export const openMeteoRainPeriod: number;
export function validOpenMeteoRain(value: unknown, regionId: string): value is OpenMeteoRain;
export function openMeteoRainExpires(value: OpenMeteoRain): number;
export function fitOpenMeteoSnapshot(value: OpenMeteoRain, limit: number): OpenMeteoRain;
