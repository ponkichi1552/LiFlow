import { Fragment, memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Keyboard, PanResponder, Pressable, ScrollView, StyleSheet, Text, View, useColorScheme, type LayoutChangeEvent } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { AppButton, Page, palette, typography } from '../../components/planner-ui';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { SettingsHeader } from '../../components/settings-header';
import { SearchField } from '../../components/search-field';
import { minuteLabel } from '../../domain/calendar/events';
import { addDays, formatJapaneseDate } from '../../domain/scheduling/local-date';
import { formatNumericDate } from '../../domain/scheduling/date-display';
import { pinnedClockAt } from '../../domain/scheduling/zoned-clock';
import type { LocalDate } from '../../domain/shared/types';
import { ForecastDays, ForecastIcon } from './home-forecast-row';
import { dailyWeatherAt, homeForecastAt, homeWeatherDate, homeWeeklyForecastAt, weatherDetailsAt } from './home-forecast';
import type { RegionalWeatherCache } from './met-server-provider';
import { MunicipalityChoices } from './municipality-choices';
import { weatherRegionLabel, type WeatherRegionCandidate } from './municipality-search';
import { MetricGraph } from './weather-metric-graph';
import { forecastMetricAxes, forecastRainSummary, measurementLabels, metricValue, metricSampleAt, metricSeries, weatherMetricGroups, windDirectionName, type ForecastReading, type MetricSample } from './weather-metrics';
import { useMunicipalitySuggestions } from '@/features/weather/use-municipality-suggestions';

const chartMetrics = ['air_temperature', 'precipitationProbability', 'openMeteoProbability', 'precipitationAmount', 'wind_speed'];
type ForecastWeek = ReturnType<typeof homeWeeklyForecastAt>;
type ScrollAnchor = { day: LocalDate; id: string; top: number; offset: number };

function timeLabel(value: number, date: LocalDate, periodEnd = false) {
  const clock = pinnedClockAt(value, 'Asia/Tokyo');
  if (periodEnd && clock.minute === 0 && clock.date === addDays(date, 1)) return '24:00';
  return `${clock.date === date ? '' : `${formatNumericDate(clock.date)} `}${minuteLabel(clock.minute)}`;
}

export function WeatherForecastScreen({ cache, now, region, loading = false, onRegionChange, onBack }: {
  cache: RegionalWeatherCache | null; now: number; region: string; loading?: boolean;
  onRegionChange?(candidate: WeatherRegionCandidate): void; onBack(): void;
}) {
  const [query, setQuery] = useState<string | null>(null);
  const colors = plannerColorsForScheme(useColorScheme());
  const deferredQuery = useDeferredValue(query);
  const suggestions = useMunicipalitySuggestions(deferredQuery ?? '', Boolean(onRegionChange) && query !== null);
  const currentResults = deferredQuery === query;
  const regionLabel = weatherRegionLabel(region);
  const week = useMemo(() => cache ? homeWeeklyForecastAt(cache, now) : null, [cache, now]);
  const today = homeWeatherDate(now);
  const [selection, setSelection] = useState<LocalDate>();
  const day = selection && week?.days.some(item => item.date === selection) ? selection : today;
  const [showDateInHeader, setShowDateInHeader] = useState(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const layout = useRef({ offset: 0, contentTop: 0, forecastTop: 0, daysBottom: Infinity, showDate: false,
    sections: new Map<string, number>(), anchor: null as ScrollAnchor | null });
  const selectDay = useCallback((next: LocalDate, visibleSections?: ReadonlySet<string>) => {
    const current = layout.current;
    let anchor: ScrollAnchor | null = null;
    if (visibleSections) {
      const visibleTop = current.offset - current.contentTop - current.forecastTop;
      for (const [id, top] of current.sections) {
        if (visibleSections.has(id) && top <= visibleTop + 12 && (!anchor || top > anchor.top)) {
          anchor = { day: next, id, top, offset: current.offset };
        }
      }
    }
    current.anchor = anchor;
    setSelection(next);
  }, []);
  const sectionLayout = useCallback((id: string, date: LocalDate, { nativeEvent: { layout: bounds } }: LayoutChangeEvent) => {
    const current = layout.current;
    current.sections.set(id, bounds.y);
    if (id === 'days') current.daysBottom = bounds.y + bounds.height;
    const anchor = current.anchor;
    if (anchor?.day === date && anchor.id === id) {
      current.anchor = null;
      if (Math.abs(bounds.y - anchor.top) > 1) {
        scroll.current?.scrollTo({ y: Math.max(0, anchor.offset + bounds.y - anchor.top), animated: false });
      }
    }
  }, []);
  const forecastLayout = useCallback(({ nativeEvent: { layout: bounds } }: LayoutChangeEvent) => {
    layout.current.forecastTop = bounds.y;
  }, []);
  const title = showDateInHeader && week ? `${formatJapaneseDate(day, { weekday: true })}の天気` : '天気予報';
  return <Page keyboardAware header={<SettingsHeader title={title} onBack={onBack} backAccessibilityLabel="ホームに戻る" />} contentStyle={styles.page}
    scrollProps={{ ref: scroll, scrollEventThrottle: 32,
      onScrollBeginDrag: () => { layout.current.anchor = null; },
      onScroll: ({ nativeEvent: { contentOffset } }) => {
        const current = layout.current;
        current.offset = contentOffset.y;
        const showDate = current.offset >= current.contentTop + current.forecastTop + current.daysBottom;
        if (showDate !== current.showDate) {
          current.showDate = showDate;
          setShowDateInHeader(showDate);
        }
      },
    }}>
    <View testID="home-forecast-details" style={styles.content} onLayout={event => { layout.current.contentTop = event.nativeEvent.layout.y; }}>
      {onRegionChange && query !== null ? <>
        <View style={styles.searchRow}>
          <SearchField value={query} onChangeText={setQuery} autoFocus selectTextOnFocus accessibilityLabel="予報を見る市区町村"
            placeholder="市区町村を検索" style={styles.search} />
          <AppButton title="キャンセル" variant="quiet" compact fitTitle onPress={() => {
            Keyboard.dismiss();
            setQuery(null);
          }} />
        </View>
        <MunicipalityChoices candidates={currentResults ? suggestions.candidates : []} selected={cache?.regionId} prefectureFirst onSelect={candidate => {
          setQuery(null);
          Keyboard.dismiss(); onRegionChange(candidate);
        }} />
        {currentResults && suggestions.status === 'empty' ? <Text style={styles.muted}>市区町村が見つかりません。</Text> : null}
      </> : onRegionChange ? <Pressable accessibilityRole="button" accessibilityLabel={regionLabel ? `市区町村を検索、現在の表示は${regionLabel}` : '市区町村を検索'}
        onPress={() => setQuery(regionLabel)} style={({ pressed }) => [styles.regionButton, pressed && { backgroundColor: colors.accentSoft }]}>
        <Text style={styles.region}>{regionLabel || '市区町村を検索'}</Text>
        <SymbolView name={{ ios: 'magnifyingglass', android: 'search', web: 'search' }} size={18} tintColor={colors.accent} aria-hidden />
      </Pressable> : regionLabel ? <Text accessibilityRole="header" style={styles.region}>{regionLabel}</Text> : null}
      <ForecastContent cache={cache} now={now} loading={loading} day={day} today={today} week={week}
        onSelectDay={selectDay} onLayout={forecastLayout} onSectionLayout={sectionLayout} />
    </View>
  </Page>;
}

const ForecastContent = memo(function ForecastContent({ cache, now, loading, day, today, week, onSelectDay, onLayout, onSectionLayout }: {
  cache: RegionalWeatherCache | null; now: number; loading: boolean; day: LocalDate; today: LocalDate; week: ForecastWeek;
  onSelectDay(date: LocalDate, visibleSections?: ReadonlySet<string>): void;
  onLayout(event: LayoutChangeEvent): void;
  onSectionLayout(id: string, day: LocalDate, event: LayoutChangeEvent): void;
}) {
  const [clockSelection, setClockSelection] = useState<{ day: LocalDate; time: number }>();
  const [detailMetric, setDetailMetric] = useState<string>();
  const days = useMemo(() => week?.days.map(item => item.date === today && !item.condition && cache
    ? { ...item, condition: homeForecastAt(cache, now)?.forecast?.condition ?? null } : item), [week, today, cache, now]);
  const daily = useMemo(() => cache ? dailyWeatherAt(cache, day, now) : null, [cache, day, now]);
  const { forecastByDay, axes } = useMemo(() => {
    const dates = week?.days.map(item => item.date) ?? [today];
    const forecastByDay = new Map(dates.map(date => {
      const chartReadings = cache ? weatherDetailsAt(cache, date, now, { includeClosingPoint: true }) : [];
      const last = chartReadings.at(-1);
      const closingPoint = last?.time === Date.parse(`${addDays(date, 1)}T00:00:00+09:00`) ? last : undefined;
      const readings = closingPoint ? chartReadings.slice(0, -1) : chartReadings;
      return [date, { date, readings, series: metricSeries(readings, closingPoint),
        forecastTimes: chartReadings.map(reading => reading.time),
        instantTimes: chartReadings.filter(reading => reading.details).map(reading => reading.time) }];
    }));
    return { forecastByDay, axes: forecastMetricAxes(forecastByDay.values()) };
  }, [cache, now, today, week]);
  const { readings, series, forecastTimes, instantTimes } = forecastByDay.get(day)!;
  const rain = forecastRainSummary(series, day, now);
  const onlyDailyRain = rain?.peak === false && series.get('precipitationProbability')?.length === 1;
  const hasDailyMetrics = daily?.high !== undefined || daily?.low !== undefined || rain !== undefined;
  const currentTime = day === today
    ? readings.reduce<number | undefined>((latest, reading) => reading.time <= now ? reading.time : latest, undefined)
    : undefined;
  const selectedTime = clockSelection?.day === day ? clockSelection.time : currentTime ?? readings[0]?.time;
  const selectTime = (time: number) => setClockSelection({ day, time });
  const selectDay = (next: LocalDate, visibleSections?: ReadonlySet<string>) => {
    if (next === day) return;
    if (selectedTime !== undefined) {
      const { minute } = pinnedClockAt(selectedTime, 'Asia/Tokyo');
      setClockSelection({ day: next, time: Date.parse(`${next}T00:00:00+09:00`) + minute * 60_000 });
    }
    onSelectDay(next, visibleSections);
  };
  const hasTemperature = series.has('air_temperature');
  const hasHourStrip = readings.length > 0 && (readings.length > 1 || readings[0].time !== selectedTime)
    && (hasTemperature || readings.some(reading => reading.intervals.some(interval => interval.condition)));
  const moreMetrics = weatherMetricGroups.flatMap(group => [...group.metrics])
    .filter(metric => !chartMetrics.includes(metric) && series.has(metric));
  const graph = (metric: string) => {
    if (metric === 'precipitationProbability' && onlyDailyRain) return null;
    const samples = series.get(metric);
    return selectedTime !== undefined && samples ? <MetricGraph key={metric} metric={metric} samples={samples}
      axis={axes.get(metric)} day={day} time={selectedTime} forecastTimes={forecastTimes} instantTimes={instantTimes} onSelect={selectTime} /> : null;
  };
  const dailySummary = daily || rain ? <View testID="weather-daily-summary" style={styles.daily}>
    {daily?.text ? <Text style={styles.value}>{daily.text.replace(/[　\s]+/gu, ' ')}</Text> : null}
    {hasDailyMetrics ? <View style={styles.dailyMetrics}>
      {daily?.high !== undefined ? <Text style={styles.muted}>最高 <Text style={styles.value}>{daily.high}°</Text></Text> : null}
      {daily?.low !== undefined ? <Text style={styles.muted}>最低 <Text style={styles.value}>{daily.low}°</Text></Text> : null}
      {rain ? <Text testID="weather-daily-rain" style={styles.muted}>降水確率 <Text style={styles.value}>{rain.peak ? '最大' : ''}{rain.probability}%</Text></Text> : null}
    </View> : null}
  </View> : null;
  const supplemental = selectedTime !== undefined && moreMetrics.length ? <View style={styles.supplemental}>
      <Text accessibilityRole="header" style={styles.supplementalHeading}>そのほかの予報</Text>
      <MetricChoices metrics={moreMetrics} day={day} time={selectedTime} series={series} selected={detailMetric}
        renderGraph={graph} onSelect={key => setDetailMetric(previous => previous === key ? undefined : key)} />
  </View> : null;
  const unavailable = readings.length === 0 && (selectedTime !== undefined || !daily && !rain)
    ? <Text accessibilityLiveRegion="polite" style={styles.muted}>{loading ? '予報を取得しています…'
      : selectedTime === undefined ? '表示できる予報がありません。' : `${timeLabel(selectedTime, day)}の予報はありません。`}</Text> : null;
  const panels: [string, React.ReactNode][] = [
    ['days', days ? <ForecastDays days={days} selectedDate={day} onSelect={selectDay} /> : null],
    ['summary', dailySummary],
    ...chartMetrics.map((id): [string, React.ReactNode] => [id, graph(id)]),
    ['details', supplemental],
    ['unavailable', unavailable],
  ];
  const previousDay = addDays(day, -1);
  const nextDay = addDays(day, 1);
  const moveDay = PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_event, { dx, dy, numberActiveTouches }) => numberActiveTouches === 1
      && Math.abs(dx) > Math.max(14, Math.abs(dy) * 1.5) && Boolean(days?.some(item => item.date === (dx < 0 ? nextDay : previousDay))),
    onPanResponderRelease: (_event, { dx, dy }) => {
      const next = dx < 0 ? nextDay : previousDay;
      if (Math.abs(dx) > Math.max(45, Math.abs(dy) * 1.5) && days?.some(item => item.date === next)) {
        selectDay(next, new Set(panels.flatMap(([id, content]) => content ? [id] : [])));
      }
    },
  });
  return <View style={[styles.content, styles.dayContent]} onLayout={onLayout} testID="weather-day-content">
    {panels.map(([id, content]) => <Fragment key={id}>
      {content ? <View testID={`weather-day-section-${id}`} style={styles.dayPanel} onLayout={event => onSectionLayout(id, day, event)} {...moveDay.panHandlers}>{content}</View> : null}
      {id === 'air_temperature' && hasHourStrip && selectedTime !== undefined
        ? <View style={styles.dayPanel}><HourStrip key={day} day={day} readings={readings} selected={selectedTime} onSelect={selectTime} /></View> : null}
    </Fragment>)}
  </View>;
});

function HourStrip({ day, readings, selected, onSelect }: {
  day: LocalDate; readings: readonly ForecastReading[]; selected: number; onSelect(value: number): void;
}) {
  const colors = plannerColorsForScheme(useColorScheme());
  const strip = useRef<ComponentRef<typeof ScrollView>>(null);
  const positions = useRef(new Map<number, { x: number; width: number }>());
  const viewport = useRef({ offset: 0, width: 0 });
  const revealSelection = useCallback(() => {
    const position = positions.current.get(selected);
    const { offset, width } = viewport.current;
    if (!position || !width || position.x >= offset && position.x + position.width <= offset + width) return;
    strip.current?.scrollTo({ x: Math.max(0, position.x - (width - position.width) / 2), animated: false });
  }, [selected]);
  useEffect(revealSelection, [revealSelection]);
  const conditions = useMemo(() => readings.flatMap(reading => reading.intervals.filter(interval => interval.condition))
    .sort((a, b) => Number(Boolean(a.officialFallback)) - Number(Boolean(b.officialFallback))
      || a.end - a.start - (b.end - b.start) || b.start - a.start), [readings]);
  const missing = !readings.some(reading => reading.time === selected);
  // The comparison cursor is display-only when that time has no reading.
  const hours: readonly ForecastReading[] = missing
    ? [...readings, { time: selected, intervals: [] }].sort((first, second) => first.time - second.time) : readings;
  return <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator keyboardShouldPersistTaps="handled"
    onLayout={event => { viewport.current.width = event.nativeEvent.layout.width; revealSelection(); }}
    onScroll={event => { viewport.current.offset = event.nativeEvent.contentOffset.x; }} scrollEventThrottle={32}
    testID="weather-hour-strip" accessibilityLabel={`${formatJapaneseDate(day, { weekday: true })}の時間別予報`} contentContainerStyle={styles.hours}>
    {hours.map(reading => {
      const condition = conditions.find(interval => interval.start <= reading.time && reading.time < interval.end);
      const weather = condition?.condition ?? null;
      const active = reading.time === selected;
      const time = timeLabel(reading.time, day);
      const temperature = reading.details?.air_temperature;
      const span = condition && condition.end - condition.start > 3_600_000
        ? `、${timeLabel(condition.start, day)}〜${timeLabel(condition.end, day, true)}の予報` : '';
      return <Pressable key={reading.time} accessibilityRole="button" accessibilityState={{ selected: active }}
        accessibilityLabel={`${time}${weather ? `、${weather}${span}` : ''}${temperature !== undefined ? `、${temperature}度` : ''}${active && missing && !weather ? '、予報なし' : ''}`}
        onLayout={event => {
          positions.current.set(reading.time, event.nativeEvent.layout);
          if (active) revealSelection();
        }}
        onPress={() => onSelect(reading.time)}
        style={({ pressed }) => [styles.hour, active && { backgroundColor: colors.accentSoft }, pressed && { backgroundColor: colors.elevated }]}>
        <Text style={styles.muted}>{time}</Text>
        <ForecastIcon condition={weather} night={condition?.night} />
        {temperature !== undefined ? <Text style={styles.value}>{temperature}°</Text> : null}
      </Pressable>;
    })}
  </ScrollView>;
}

function MetricChoices({ metrics, day, time, series, selected, renderGraph, onSelect }: {
  metrics: readonly string[]; day: LocalDate; time: number; series: ReadonlyMap<string, MetricSample[]>;
  selected?: string; renderGraph(metric: string): React.ReactNode; onSelect(metric: string): void;
}) {
  const colors = plannerColorsForScheme(useColorScheme());
  return <View>{metrics.map((metric, index) => {
    const [label] = measurementLabels[metric];
    const sample = metricSampleAt(series.get(metric) ?? [], time);
    const direction = metric === 'wind_from_direction' ? sample?.value : undefined;
    const value = direction !== undefined ? windDirectionName(direction) : sample ? metricValue(metric, sample) : '—';
    const period = sample?.end === undefined ? '' : `${timeLabel(sample.time, day)}〜${timeLabel(sample.end, day, true)}`;
    const active = selected === metric;
    return <View key={metric}><Pressable accessibilityRole="button" accessibilityState={{ selected: active, expanded: active }} accessibilityLabel={`${label}のグラフ`}
      accessibilityValue={{ text: sample ? [value, period].filter(Boolean).join('、') : 'この時刻の予報なし' }} onPress={() => onSelect(metric)}
      style={({ pressed }) => [styles.metric, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
        (active || pressed) && { backgroundColor: colors.accentSoft }]}>
      <Text style={[styles.metricLabel, { color: active ? colors.accent : colors.ink }]}>{label}
        {period && !active ? <Text style={styles.muted}>  {period}</Text> : null}</Text>
      <View style={styles.metricEnd}>{!active && direction !== undefined ? <Text aria-hidden style={[styles.value, { transform: [{ rotate: `${direction + 180}deg` }] }]}>↑</Text> : null}
        {active ? null : <Text style={styles.value}>{value}</Text>}
        <SymbolView name={active ? { ios: 'chevron.up', android: 'expand_less', web: 'expand_less' }
          : { ios: 'chevron.down', android: 'expand_more', web: 'expand_more' }} size={14} tintColor={colors.accent} aria-hidden />
      </View>
    </Pressable>{active ? renderGraph(metric) : null}</View>;
  })}</View>;
}

const styles = StyleSheet.create({
  page: { paddingBottom: 52 },
  content: { gap: 16 },
  dayContent: { marginHorizontal: -20 },
  dayPanel: { paddingHorizontal: 20 },
  daily: { gap: 6, paddingVertical: 4 },
  dailyMetrics: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 14, rowGap: 4 },
  region: { ...typography.subheading, color: palette.ink, fontWeight: '600', flexShrink: 1 },
  regionButton: { minHeight: 44, maxWidth: '100%', alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 10,
    marginLeft: -8, paddingHorizontal: 8 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  search: { flex: 1, minWidth: 0 },
  muted: { ...typography.caption, color: palette.muted },
  value: { ...typography.label, color: palette.ink, fontWeight: '600', fontVariant: ['tabular-nums'] },
  hours: { gap: 4, paddingBottom: 6 },
  hour: { borderRadius: 9, minWidth: 55, minHeight: 72, alignItems: 'center', paddingVertical: 5, paddingHorizontal: 4, gap: 4 },
  supplemental: { gap: 8 },
  supplementalHeading: { ...typography.subheading, fontWeight: '600' },
  metric: { minHeight: 44, paddingHorizontal: 8, paddingVertical: 7, flexDirection: 'row', flexWrap: 'wrap',
    alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  metricLabel: { ...typography.label, flexShrink: 1 },
  metricEnd: { flexDirection: 'row', alignItems: 'center', gap: 9 },
});
