import { XMLParser } from 'npm:fast-xml-parser@5.12.1';
import type { JmaBulletin, JmaThreeHourPeriod } from '../../../server/appliance-care-api/src/weather/jma-forecast.d.mts';

const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false, processEntities: false });
export const feedUrl = 'https://www.data.jma.go.jp/developer/xml/feed/regular_l.xml';
const hour = 3_600_000;
const tags = { VPFD51: 'short', VPFW50: 'weekly' } as const;
const weatherNames = new Set(['晴れ', 'くもり', '曇り', '雨', '雪', '雨または雪']);
const windDirections = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];
const windRanges: [number, number | null][] = [[0, 2], [3, 5], [6, 9], [10, 14], [15, 19], [20, null]];
export type JmaKind = typeof tags[keyof typeof tags];
type Xml = Record<string, unknown>;
function list<T>(value: T | T[] | undefined): T[] {
  return Array.isArray(value) ? value : value === undefined ? [] : [value];
}
function nodes(value: unknown): Xml[] {
  return list(value).filter((item): item is Xml => Boolean(item) && typeof item === 'object' && !Array.isArray(item));
}
function node(value: unknown): Xml {
  return nodes(value)[0] ?? {};
}
function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof node(value)['#text'] === 'string' ? String(node(value)['#text']).trim() : '';
}

export function bulletinLinks(atom: string, offices: Set<string>) {
  const links = new Map<string, { office: string; kind: JmaKind; url: string }>();
  // Individual feed entries are newest first by filename timestamp; parsing
  // the entire multi-megabyte Atom tree is unnecessary on an Edge worker.
  for (const match of atom.matchAll(/https:\/\/www\.data\.jma\.go\.jp\/developer\/xml\/data\/(\d{14})_\d+_(VPFD51|VPFW50)_(\d{6})\.xml(?=["<])/gu)) {
    const [url, , tag, office] = match;
    if (!offices.has(office)) continue;
    const kind = tags[tag as keyof typeof tags];
    const key = `${office}-${kind}`;
    const previous = links.get(key);
    if (!previous || url > previous.url) links.set(key, { office, kind, url });
  }
  return [...links.values()];
}

export function parseBulletin(xml: string, kind: JmaKind): JmaBulletin | null {
  if (xml.includes('<!DOCTYPE')) return null;
  const report = node(parser.parse(xml).Report);
  if (str(node(report.Control).Status) !== '通常' || str(node(report.Head).InfoType) === '取消') return null;
  const issued = Date.parse(str(node(report.Head).ReportDateTime));
  if (!Number.isFinite(issued)) return null;
  const forecast: JmaBulletin = { issued, weather: [], rain: [], temperature: [] };
  const threeHourPeriods = new Map<string, JmaThreeHourPeriod>();
  const points: NonNullable<JmaBulletin['points']> = [];
  for (const group of nodes(node(report.Body).MeteorologicalInfos)) {
    for (const series of nodes(group.TimeSeriesInfo)) {
      const definitions = nodes(node(series.TimeDefines).TimeDefine);
      const periods = new Map(definitions.map(value => [str(value['@_timeId']), str(value.DateTime)]));
      const triplets = new Set(definitions.filter(value => str(value.Duration) === 'PT3H').map(value => str(value['@_timeId'])));
      for (const item of nodes(series.Item)) {
        const area = node(item.Area);
        const code = str(area.Code);
        const name = str(area.Name);
        const station = str(node(item.Station).Name);
        const forecastPeriod = (item: Xml) => {
          const ref = str(item['@_refID']);
          if (!triplets.has(ref)) return null;
          const start = Date.parse(periods.get(ref) ?? '');
          if (!Number.isFinite(start)) return null;
          const key = `${code}:${start}`;
          const existing = threeHourPeriods.get(key);
          if (existing) return existing;
          const period: JmaThreeHourPeriod = { code, name, start, end: start + 3 * hour };
          threeHourPeriods.set(key, period);
          return period;
        };
        for (const entry of nodes(item.Kind)) {
          for (const property of nodes(entry.Property)) {
            const label = str(property.Type);
            const codes = nodes(node(property.WeatherCodePart).WeatherCode);
            const text = nodes(node(property.WeatherPart).Weather);
            if (label === '天気' && code) codes.forEach((item, index) => {
              const time = periods.get(str(item['@_refID'])) ?? [...periods.values()][index];
              const icon = str(item);
              const description = str(text[index]);
              if (time && /^[1234]\d{2}$/u.test(icon) && description) forecast.weather.push({ date: time.slice(0, 10), code, name, icon, text: description });
            });
            for (const item of nodes(node(property.ProbabilityOfPrecipitationPart).ProbabilityOfPrecipitation)) {
              const start = Date.parse(periods.get(str(item['@_refID'])) ?? '');
              const value = str(item);
              if (code && Number.isFinite(start) && /^\d{1,3}$/u.test(value) && Number(value) <= 100) {
                forecast.rain.push({ start, end: start + (kind === 'short' ? 6 : 24) * hour, code, name, probability: Number(value) });
              }
            }
            const temperatureKind = label === '朝の最低気温' || label === '最低気温' ? 'min'
              : label === '日中の最高気温' || label === '最高気温' ? 'max' : null;
            if (station && temperatureKind) for (const item of nodes(node(property.TemperaturePart).Temperature)) {
              const time = periods.get(str(item['@_refID']));
              if (time && /^-?\d{1,2}$/u.test(str(item))) forecast.temperature.push({ date: time.slice(0, 10), name: station, kind: temperatureKind, value: Number(str(item)) });
            }
            if (station && label === '３時間毎気温') for (const item of nodes(node(property.TemperaturePart).Temperature)) {
              const time = Date.parse(periods.get(str(item['@_refID'])) ?? '');
              if (Number.isFinite(time) && /^-?\d{1,2}$/u.test(str(item))) points.push({ time, name: station, value: Number(str(item)) });
            }
            if (code && label === '３時間内卓越天気') for (const item of text) {
              const condition = str(item);
              const period = weatherNames.has(condition) ? forecastPeriod(item) : null;
              if (period) period.condition = condition;
            }
            if (code && label === '３時間内代表風') {
              for (const item of nodes(node(property.WindDirectionPart).WindDirection)) {
                const direction = windDirections.indexOf(str(item));
                const period = direction >= 0 ? forecastPeriod(item) : null;
                if (period) period.direction = direction * 45;
              }
              for (const item of nodes(node(property.WindSpeedPart).WindSpeedLevel)) {
                const level = str(item);
                const range = /^[1-6]$/u.test(level) ? windRanges[Number(level) - 1] : undefined;
                const period = range ? forecastPeriod(item) : null;
                if (period && range) period.windRange = range;
              }
            }
          }
        }
      }
    }
  }
  if (kind === 'short') {
    forecast.points = points;
    forecast.periods = [...threeHourPeriods.values()];
  }
  return forecast.weather.length || forecast.rain.length ? forecast : null;
}
