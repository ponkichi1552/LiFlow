import type { MetForecast } from './forecast.mjs';

export function parseDetailedMetForecast(value: unknown): MetForecast;
export function validDetailedMetForecast(value: unknown): value is MetForecast;
export function japanWeatherDayStart(now: number): number;
export function retainMetForecastDay(next: MetForecast, previous: MetForecast | null | undefined, now: number): MetForecast;
