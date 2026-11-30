type Area = { code: string; name: string };
export type JmaRain = Area & { start: number; end: number; probability: number };
export type JmaWeather = Area & { date: string; text: string; icon: string };
export type JmaTemperature = { date: string; name: string; kind: 'min' | 'max'; value: number };
export type JmaTemperaturePoint = { time: number; name: string; value: number };
export type JmaThreeHourPeriod = Area & {
  start: number; end: number; condition?: string; direction?: number; windRange?: [number, number | null];
};
export type JmaBulletin = {
  issued: number; weather: JmaWeather[]; rain: JmaRain[]; temperature: JmaTemperature[];
  points?: JmaTemperaturePoint[]; periods?: JmaThreeHourPeriod[];
};
export type JmaForecast = { office: string; short: JmaBulletin | null; weekly: JmaBulletin | null };
export function validJmaForecast(value: unknown): value is JmaForecast;
export function selectJmaForecast(value: unknown, office: string, areaCode: string, municipality: string): JmaForecast | null;
export function jmaBulletins(forecast: JmaForecast | null | undefined, now: number): Omit<JmaForecast, 'office'>;
export function retainJmaForecastDay<T extends JmaBulletin>(next: T, previous: JmaBulletin | null | undefined, now: number): T;
export function jmaCondition(code: string): string | null;
