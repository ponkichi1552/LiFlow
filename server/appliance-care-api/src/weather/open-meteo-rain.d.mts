export type OpenMeteoRain = { regionId: string; issued: number; checked: number; from: number; values: (number | null)[] };
export const openMeteoRainPeriod: number;
export function validOpenMeteoRain(value: unknown, regionId: string): value is OpenMeteoRain;
export function openMeteoRainExpires(value: OpenMeteoRain): number;
