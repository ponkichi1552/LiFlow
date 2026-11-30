import { useRef } from 'react';
import { Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { SymbolView, type AndroidSymbol, type SFSymbol } from 'expo-symbols';
import Svg, { Circle, G, Line, Path, Polyline, Rect } from 'react-native-svg';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { typography } from '../../components/planner-typography';
import { minuteLabel } from '../../domain/calendar/events';
import { pinnedClockAt } from '../../domain/scheduling/zoned-clock';
import type { LocalDate } from '../../domain/shared/types';
import { isDailyMetric, measurementLabels, metricValue, metricChartSamples, metricSampleAt, windRangeBands, type MetricAxis, type MetricSample } from './weather-metrics';

const temperatures: [SFSymbol, AndroidSymbol] = ['thermometer.medium', 'thermostat'];
const rain: [SFSymbol, AndroidSymbol] = ['drop', 'water_drop'];
const timeTicks = [0, 6, 12, 18, 24];
const weatherMetricIcons: Record<string, [SFSymbol, AndroidSymbol]> = {
  air_temperature: temperatures, apparent_air_temperature: temperatures,
  precipitationAmount: rain, precipitationProbability: rain, openMeteoProbability: rain, relative_humidity: ['humidity', 'humidity_percentage'],
  wind_speed: ['wind', 'air'], wind_from_direction: ['location.north.line', 'explore'],
  air_pressure_at_sea_level: ['gauge.with.dots.needle.33percent', 'speed'],
  cloud_area_fraction: ['cloud', 'cloud'], fog_area_fraction: ['cloud.fog', 'foggy'],
  dew_point_temperature: ['thermometer.medium', 'dew_point'], ultraviolet_index_clear_sky: ['sun.max', 'sunny'],
};

export function MetricIcon({ metric, size = 16 }: { metric: string; size?: number }) {
  const colors = plannerColorsForScheme(useColorScheme());
  const options = weatherMetricIcons[metric];
  const [ios, android] = options ?? ['chart.xyaxis.line', 'monitoring'];
  return <SymbolView name={{ ios, android, web: android }} size={size} tintColor={colors.accent} aria-hidden />;
}

export function MetricGraph({ metric, samples, axis, day, time, forecastTimes, onSelect }: {
  metric: string; samples: readonly MetricSample[]; axis?: MetricAxis; day: LocalDate; time: number; forecastTimes: readonly number[]; onSelect(time: number): void;
}) {
  const colors = plannerColorsForScheme(useColorScheme());
  const plotWidth = useRef(0);
  if (!samples.length) return null;
  const [label, unit] = measurementLabels[metric];
  const dayStart = Date.parse(`${day}T00:00:00+09:00`);
  const dayEnd = dayStart + 86_400_000;
  const clock = (stamp: number) => {
    if (stamp === dayEnd) return '24:00';
    const name = stamp < dayStart ? '前日' : stamp > dayEnd ? '翌日' : '';
    return name + minuteLabel(pinnedClockAt(stamp, 'Asia/Tokyo').minute);
  };
  if (isDailyMetric(samples, dayStart)) return <View testID={`weather-daily-${metric}`} style={[styles.graph, { borderColor: colors.border }]}>
    <MetricSummary metric={metric} label={label} value={metricValue(metric, samples[0])} period="1日の予報" />
  </View>;
  const [only] = samples;
  if (samples.length === 1 && only.end !== undefined && (metric === 'precipitationProbability' || metric === 'openMeteoProbability')) {
    return <View testID={`weather-interval-${metric}`} style={[styles.graph, { borderColor: colors.border }]}>
      <MetricSummary metric={metric} label={label} value={metricValue(metric, only)} period={`${clock(only.time)}〜${clock(only.end)}`} />
    </View>;
  }
  const x = (stamp: number) => Math.min(296, Math.max(4, 4 + (stamp - dayStart) / 86_400_000 * 292));
  const sample = metricSampleAt(samples, time);
  const plotted = metricChartSamples(samples);
  const value = sample ? metricValue(metric, sample) : '—';
  const hours = sample?.end === undefined ? null : (sample.end - sample.time) / 3_600_000;
  const interval = unit === 'mm' && hours !== null ? `／${hours}時間` : '';
  const isDirection = metric === 'wind_from_direction';
  const isAmount = unit === 'mm';
  const { bottom, top, ticks } = axis ?? { bottom: 0, top: 0, ticks: [] };
  const height = isDirection ? 74 : 188;
  const ceiling = 12;
  const floor = height - 12;
  const y = (number: number) => floor - (floor - ceiling) * (top === bottom ? 0.5 : (number - bottom) / (top - bottom));
  const labels = (number: number) => `${Number(number.toFixed(1))}${unit}`;
  const scale = ticks.map(value => ({ position: y(value), value }));
  const widestLabel = ticks.map(labels).reduce((longest, label) => label.length > longest.length ? label : longest, '');
  const directionPoints = plotted.filter((point, index) => index % Math.ceil(plotted.length / 8) === 0 || point === sample);
  const period = sample?.end === undefined ? clock(time) : `${clock(sample.time)}〜${clock(sample.end)}`;
  const intervalMetric = plotted.every(point => point.end !== undefined);
  const ranges = metric === 'wind_speed' ? windRangeBands(plotted) : [];
  const selectable = (intervalMetric || ranges.length ? forecastTimes : plotted.map(point => point.time)).filter(stamp => stamp < dayEnd);
  const selectAt = (offset: number) => {
    if (!plotWidth.current || !selectable.length) return;
    const stamp = dayStart + ((offset / plotWidth.current * 300 - 4) / 292) * 86_400_000;
    onSelect(selectable.reduce((closest, candidate) => Math.abs(candidate - stamp) < Math.abs(closest - stamp) ? candidate : closest));
  };
  const runs: MetricSample[][] = [];
  if (!isDirection && !intervalMetric) {
    const points = new Map(plotted.filter(point => point.end === undefined).map(point => [point.time, point]));
    let run: MetricSample[] | undefined;
    for (const stamp of forecastTimes) {
      const point = points.get(stamp);
      if (!point) { run = undefined; continue; }
      if (!run) { run = []; runs.push(run); }
      run.push(point);
    }
  }
  return <View testID={`weather-metric-${metric}`} style={[styles.graph, { borderColor: colors.border }]}>
    <MetricSummary metric={metric} label={label} value={`${value}${interval}`} period={period} />
    <View style={styles.plot}>
      <View style={styles.plotBody}>
        <Pressable testID={`weather-plot-${metric}`} accessibilityRole="adjustable" accessibilityLabel={`${label}のグラフで時刻を選択`}
          accessibilityValue={{ text: `${period}、${value}` }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={event => {
            const next = event.nativeEvent.actionName === 'increment' ? selectable.find(stamp => stamp > time)
              : selectable.findLast(stamp => stamp < time);
            if (next !== undefined) onSelect(next);
          }} onLayout={event => { plotWidth.current = event.nativeEvent.layout.width; }}
          onPress={event => selectAt(event.nativeEvent.locationX)}>
        <Svg width="100%" height={height} viewBox={`0 0 300 ${height}`} preserveAspectRatio="none" pointerEvents="none" aria-hidden>
          {timeTicks.slice(1, -1).map(hour => <Line key={hour} x1={4 + hour / 24 * 292} x2={4 + hour / 24 * 292}
            y1={ceiling} y2={floor} stroke={colors.muted} strokeWidth={1} opacity={0.43} />)}
          {scale.map(({ value, position }) => <Line key={value} x1={4} x2={296}
            y1={position} y2={position} stroke={colors.muted} strokeWidth={1} opacity={value === 0 || position === floor ? 0.7 : 0.51} />)}
          <Line x1={x(time)} x2={x(time)} y1={ceiling} y2={floor} stroke={colors.accent} strokeWidth={1.6} opacity={0.76} />
          {isDirection ? directionPoints.map(point => <G key={`${point.time}:${point.end ?? ''}`} x={x((point.time + (point.end ?? point.time)) / 2)} y={height / 2}
            rotation={point.value + 180}><Path d="M0 7V-7M-4-2L0-7l4 5" fill="none" stroke={colors.accent} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" /></G>)
            : isAmount ? plotted.filter(point => point.value > 0).map(point => <Rect key={point.time} x={x(point.time)} y={Math.min(floor - 2, y(point.value))}
              width={Math.max(1, x(point.end ?? point.time) - x(point.time) - 1)}
              height={Math.max(2, floor - y(point.value))} rx={1} fill={colors.accent} opacity={point === sample ? 1 : 0.55} />)
              : <>
                {ranges.map(({ start, end, sample: range, upper }) => upper === null ? <Line key={start} x1={x(start)} x2={x(end) - 1}
                  y1={y(range.value)} y2={y(range.value)} stroke={colors.accent} strokeWidth={2} strokeDasharray="4 3" />
                  : <Rect key={start} x={x(start)} y={y(upper)} width={Math.max(1, x(end) - x(start) - 1)}
                    height={Math.max(2, y(range.value) - y(upper))} rx={1} fill={colors.accent} opacity={range === sample ? 0.45 : 0.25} />)}
                {intervalMetric ? plotted.filter(point => point.upper === undefined).map(point => <Line key={point.time} x1={x(point.time)} x2={x(point.end!) - 1}
                  y1={y(point.value)} y2={y(point.value)} stroke={colors.accent} strokeWidth={2} />) : null}
                {runs.map(run => run.length === 1
                  ? <Circle key={run[0].time} cx={x(run[0].time)} cy={y(run[0].value)} r={2.5} fill={colors.accent} />
                  : <Polyline key={run[0].time} points={run.map(point => `${x(point.time)},${y(point.value)}`).join(' ')}
                    stroke={colors.accent} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" fill="none" />)}
                {sample && !intervalMetric && sample.end === undefined ? <Circle cx={x(time)} cy={y(sample.value)} r={5} fill={colors.accent} stroke={colors.surface} strokeWidth={2} /> : null}
              </>}
        </Svg>
        </Pressable>
        <View style={styles.axisRow}>
          {timeTicks.map(hour => <View key={hour} style={[styles.timeTick, {
            left: `${(4 + hour / 24 * 292) / 3}%`, alignItems: hour === 0 ? 'flex-start' : hour === 24 ? 'flex-end' : 'center',
            transform: [{ translateX: hour === 0 ? 0 : hour === 24 ? -44 : -22 }],
          }]}><Text style={[styles.axis, { color: colors.muted }]}>{hour}時</Text></View>)}
        </View>
      </View>
      {isDirection ? null : <View accessible={false} style={[styles.scale, { height }]}>
        <Text accessible={false} style={[styles.axis, styles.scaleSizer]}>{widestLabel}</Text>
        {scale.map(tick => <Text key={tick.value} testID={`weather-tick-${metric}`} style={[styles.axis, styles.scaleLabel,
          { top: tick.position, color: colors.ink }]}>{labels(tick.value)}</Text>)}
      </View>}
    </View>
  </View>;
}

function MetricSummary({ metric, label, value, period }: { metric: string; label: string; value: string; period: string }) {
  const colors = plannerColorsForScheme(useColorScheme());
  return <View style={styles.title}>
    <MetricIcon metric={metric} size={19} /><Text accessibilityRole="header" style={[styles.label, { color: colors.ink }]}>{label}</Text>
    <View style={styles.selectedValue}><Text style={[styles.value, { color: colors.ink }]}>{value}</Text>
      <Text style={[styles.selectedTime, { color: colors.muted }]}>{period}</Text></View>
  </View>;
}

const styles = StyleSheet.create({
  graph: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 14, gap: 11 },
  title: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  label: { ...typography.label, fontWeight: '600', flexGrow: 1, flexShrink: 1 },
  selectedValue: { alignItems: 'flex-end' },
  value: { ...typography.title, fontWeight: '600', fontVariant: ['tabular-nums'] },
  selectedTime: { ...typography.caption, fontVariant: ['tabular-nums'] },
  plot: { flexDirection: 'row', gap: 8 },
  plotBody: { flex: 1, minWidth: 0 },
  axisRow: { minHeight: 22, marginTop: 4 },
  timeTick: { position: 'absolute', width: 44 },
  axis: { ...typography.small, fontVariant: ['tabular-nums'] },
  scale: { alignItems: 'flex-end' },
  scaleSizer: { opacity: 0 },
  scaleLabel: { position: 'absolute', right: 0, transform: [{ translateY: -8 }] },
});
