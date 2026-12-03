import type { weatherDetailsAt } from './home-forecast';

export const measurementLabels: Record<string, [string, string]> = {
  air_temperature: ['気温', '℃'], apparent_air_temperature: ['体感温度', '℃'],
  relative_humidity: ['湿度', '%'], wind_speed: ['風速', 'm/s'], wind_from_direction: ['風向', '°'],
  wind_speed_of_gust: ['最大瞬間風速', 'm/s'], air_pressure_at_sea_level: ['海面気圧', 'hPa'],
  ultraviolet_index_clear_sky: ['晴天時の紫外線指数', ''], cloud_area_fraction: ['雲量', '%'],
  cloud_area_fraction_low: ['下層の雲量', '%'], cloud_area_fraction_medium: ['中層の雲量', '%'],
  cloud_area_fraction_high: ['上層の雲量', '%'], fog_area_fraction: ['霧の割合', '%'], dew_point_temperature: ['露点', '℃'],
  air_temperature_percentile_10: ['気温の下位10%点', '℃'], air_temperature_percentile_90: ['気温の上位10%点', '℃'],
  wind_speed_percentile_10: ['風速の下位10%点', 'm/s'], wind_speed_percentile_90: ['風速の上位10%点', 'm/s'],
  air_temperature_max: ['最高気温', '℃'], air_temperature_min: ['最低気温', '℃'],
  precipitation_amount_min: ['降水量の予想下限', 'mm'], precipitation_amount_max: ['降水量の予想上限', 'mm'],
  precipitationAmount: ['降水量', 'mm'], precipitationProbability: ['降水確率', '%'], probability_of_thunder: ['雷の確率', '%'],
  openMeteoProbability: ['降水確率（3時間）', '%'],
};

export type ForecastReading = ReturnType<typeof weatherDetailsAt>[number];
export type MetricSample = { time: number; end?: number; value: number; upper?: number | null; supplemental?: true };
export type MetricAxis = { bottom: number; top: number; ticks: readonly number[] };
const HOUR = 3_600_000;
export const weatherMetricGroups = [
  { id: 'temperature', label: '気温', metrics: ['air_temperature', 'apparent_air_temperature', 'air_temperature_max',
    'air_temperature_min', 'air_temperature_percentile_10', 'air_temperature_percentile_90'] },
  { id: 'precipitation', label: '降水', metrics: ['precipitationAmount', 'precipitationProbability', 'openMeteoProbability', 'precipitation_amount_min',
    'precipitation_amount_max', 'probability_of_thunder'] },
  { id: 'wind', label: '風', metrics: ['wind_speed', 'wind_from_direction', 'wind_speed_of_gust', 'wind_speed_percentile_10', 'wind_speed_percentile_90'] },
  { id: 'other', label: 'その他', metrics: ['relative_humidity', 'air_pressure_at_sea_level', 'ultraviolet_index_clear_sky', 'cloud_area_fraction',
    'fog_area_fraction', 'dew_point_temperature', 'cloud_area_fraction_low', 'cloud_area_fraction_medium', 'cloud_area_fraction_high'] },
] as const;

export function metricSeries(readings: readonly ForecastReading[], closingPoint?: ForecastReading) {
  const result = new Map<string, MetricSample[]>();
  const append = (metric: string, reading: MetricSample) => {
    const series = result.get(metric) ?? [];
    series.push(reading);
    result.set(metric, series);
  };
  for (const reading of readings) {
    for (const [id, value] of Object.entries(reading.details ?? {})) {
      append(id, { time: reading.time, value, ...(reading.supplementalMetrics?.includes(id) ? { supplemental: true } : {}) });
    }
    for (const interval of [...reading.intervals].sort((a, b) => a.end - b.end)) {
      const add = (id: string, value: number) => append(id, { time: reading.time, end: interval.end, value });
      if (interval.precipitationMm !== null) add('precipitationAmount', interval.precipitationMm);
      if (interval.precipitationProbability !== null) add('precipitationProbability', interval.precipitationProbability);
      if (interval.openMeteoProbability !== undefined) add('openMeteoProbability', interval.openMeteoProbability);
      for (const [id, value] of Object.entries(interval.details ?? {})) add(id, value);
      if (interval.windRange) append('wind_speed', { time: interval.start, end: interval.end, value: interval.windRange[0], upper: interval.windRange[1] });
    }
  }
  for (const [id, value] of Object.entries(closingPoint?.details ?? {})) {
    if (id !== 'wind_from_direction' && result.get(id)?.some(sample => sample.end === undefined)) {
      append(id, { time: closingPoint!.time, value,
        ...(closingPoint!.supplementalMetrics?.includes(id) ? { supplemental: true } : {}) });
    }
  }
  return result;
}

/** The detailed chart treats a multi-hour or daily total as a separate forecast, never as hourly data. */
export function hourlyForecastSeries(series: ReadonlyMap<string, readonly MetricSample[]>) {
  const result = new Map<string, MetricSample[]>();
  for (const [metric, samples] of series) {
    const hours = samples.filter(sample => sample.time % HOUR === 0 && (sample.end === undefined || sample.end === sample.time + HOUR));
    if (hours.length) result.set(metric, hours);
  }
  return result;
}

/** Longer windows remain available, but the value at a time prefers finer data. */
export function metricSampleAt(samples: readonly MetricSample[], time: number) {
  let best: MetricSample | undefined;
  for (const sample of samples) {
    if (sample.end === undefined ? sample.time !== time : sample.time > time || sample.end <= time) continue;
    if (!best || (sample.end ?? sample.time) - sample.time < (best.end ?? best.time) - best.time) best = sample;
  }
  return best;
}

export function isDailyMetric(samples: readonly MetricSample[], dayStart: number) {
  return samples.length === 1 && samples[0].time === dayStart && samples[0].end === dayStart + 86_400_000;
}

export function forecastTemperatureSummary(samples: readonly MetricSample[] | undefined, date: string) {
  const dayStart = Date.parse(`${date}T00:00:00+09:00`);
  const hours = samples?.filter(sample => sample.end === undefined && sample.time < dayStart + 24 * HOUR);
  if (hours?.length !== 24 || !hours.every((sample, index) => sample.time === dayStart + index * HOUR)) return undefined;
  const temperatures = hours.map(sample => sample.value);
  return { high: Math.max(...temperatures), low: Math.min(...temperatures) };
}

export function forecastRainSummary(series: ReadonlyMap<string, readonly MetricSample[]>, date: string, now: number) {
  const dayStart = Date.parse(`${date}T00:00:00+09:00`);
  const official = series.get('precipitationProbability');
  const daily = official?.find(sample => sample.time === dayStart && sample.end === dayStart + 86_400_000);
  if (daily) return { probability: daily.value, peak: false };
  const periods = (official ?? series.get('openMeteoProbability'))?.filter(sample => (sample.end ?? sample.time) > now);
  return periods?.length ? { probability: Math.max(...periods.map(sample => sample.value)), peak: true } : undefined;
}

/** Put intact, non-overlapping windows on the plot. Never split measured totals. */
export function metricChartSamples(samples: readonly MetricSample[]) {
  const periods = samples.filter(sample => sample.end !== undefined);
  if (!periods.length) return samples;
  const chosen: MetricSample[] = [];
  const byLength = periods.sort((a, b) => (a.end! - a.time) - (b.end! - b.time) || a.time - b.time);
  for (const sample of byLength) {
    if (!chosen.some(other => other.time < sample.end! && sample.time < other.end!)) chosen.push(sample);
  }
  return [...chosen, ...samples.filter(sample => sample.end === undefined)].sort((a, b) => a.time - b.time);
}

/** One line through the selected forecast values, with breaks only at missing readings. */
export function weatherLineRuns(samples: readonly MetricSample[], times: readonly number[]) {
  const points = new Map(samples.filter(point => point.end === undefined).map(point => [point.time, point]));
  const runs: MetricSample[][] = [];
  let run: MetricSample[] | undefined;
  for (const time of times) {
    const point = points.get(time);
    if (!point) {
      run = undefined;
      continue;
    }
    const previous = run?.at(-1);
    if (!run || !previous || time - previous.time > (previous.supplemental || point.supplemental ? HOUR : 6 * HOUR)) {
      run = [];
      runs.push(run);
    }
    run.push(point);
  }
  return runs;
}

/** Draw coarse wind values only over forecast hours without a precise value. */
export function windRangeBands(samples: readonly MetricSample[]) {
  const exactHours = new Set(samples.filter(sample => sample.end === undefined).map(sample => sample.time));
  return samples.flatMap(sample => {
    if (sample.upper === undefined || sample.end === undefined) return [];
    const bands: { start: number; end: number; sample: MetricSample; upper: number | null }[] = [];
    for (let start = sample.time; start < sample.end; start += HOUR) {
      if (exactHours.has(start)) continue;
      const end = Math.min(start + HOUR, sample.end);
      const last = bands.at(-1);
      if (last?.end === start) last.end = end;
      else bands.push({ start, end, sample, upper: sample.upper });
    }
    return bands;
  });
}

export function windDirectionName(degrees: number) {
  const compass = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];
  return `${compass[Math.round(degrees / 45) % compass.length]}から`;
}

export function measurementValue(name: string, number: number) {
  const unit = measurementLabels[name]?.[1] ?? '';
  if (name === 'wind_from_direction') {
    return `${windDirectionName(number)} ${number}°`;
  }
  return unit === 'mm' || unit === 'hPa' || unit === 'm/s' ? `${number} ${unit}` : `${number}${unit}`;
}

export function metricValue(name: string, sample: MetricSample) {
  if (sample.upper === null) return `${sample.value} m/s以上`;
  if (sample.upper !== undefined) return `${sample.value}〜${sample.upper} m/s`;
  return measurementValue(name, sample.value);
}

/** Use only the windows actually drawn and keep these scales for every day in the region's forecast. */
export function forecastMetricAxes(days: Iterable<{ date: string; series: ReadonlyMap<string, readonly MetricSample[]> }>) {
  const bounds = new Map<string, { minimum: number; maximum: number }>();
  for (const { date, series } of days) {
    const dayStart = Date.parse(`${date}T00:00:00+09:00`);
    for (const [metric, samples] of series) {
      if (metric === 'wind_from_direction' || isDailyMetric(samples, dayStart)) continue;
      const range = bounds.get(metric) ?? { minimum: Infinity, maximum: -Infinity };
      for (const sample of metricChartSamples(samples)) {
        range.minimum = Math.min(range.minimum, sample.value);
        range.maximum = Math.max(range.maximum, sample.upper ?? sample.value);
      }
      if (Number.isFinite(range.maximum)) bounds.set(metric, range);
    }
  }
  const air = bounds.get('air_temperature');
  const apparent = bounds.get('apparent_air_temperature');
  if (air || apparent) {
    const combined = { minimum: Math.min(air?.minimum ?? Infinity, apparent?.minimum ?? Infinity),
      maximum: Math.max(air?.maximum ?? -Infinity, apparent?.maximum ?? -Infinity) };
    bounds.set('air_temperature', combined);
    bounds.set('apparent_air_temperature', combined);
  }
  return new Map([...bounds].map(([metric, { minimum, maximum }]) =>
    [metric, metricAxis(measurementLabels[metric]?.[1], minimum, maximum)]));
}

function metricAxis(unit: string | undefined, minimum: number, maximum: number): MetricAxis {
  if (unit === '℃') return temperatureAxis(minimum, maximum);
  if (unit === '%') return { bottom: 0, top: 100, ticks: [100, 75, 50, 25, 0] };
  if (unit === 'mm' || unit === 'm/s') {
    const targetStep = Math.max(maximum / 4, unit === 'mm' ? 0.5 : 2.5);
    const magnitude = 10 ** Math.floor(Math.log10(targetStep));
    const factor = [1, 2, 2.5, 5].find(value => value * magnitude >= targetStep) ?? 10;
    const step = factor * magnitude;
    return { bottom: 0, top: 4 * step, ticks: [4 * step, 3 * step, 2 * step, step, 0] };
  }
  if (minimum === maximum) return { bottom: minimum, top: maximum, ticks: [minimum] };
  return { bottom: minimum, top: maximum, ticks: [maximum, (minimum + maximum) / 2, minimum] };
}

/** Keep small temperature fluctuations in proportion and use ticks people can read at a glance. */
export function temperatureAxis(minimum: number, maximum: number): MetricAxis {
  const step = [2, 5, 10, 20, 50].find(value => Math.ceil(maximum / value) - Math.floor(minimum / value) <= 4) ?? 50;
  let bottom = Math.floor(minimum / step) * step;
  let top = Math.ceil(maximum / step) * step;
  if (top - bottom < 2 * step) {
    if (minimum - bottom < top - maximum) bottom -= step;
    else top += step;
    if (top - bottom < 2 * step) bottom -= step;
  }
  return { bottom, top, ticks: Array.from({ length: 1 + (top - bottom) / step }, (_, index) => top - index * step) };
}
