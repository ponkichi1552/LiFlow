import { Fragment, memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, View, useColorScheme, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { GestureDetector, GestureHandlerRootView, ScrollView as GestureScrollView, usePanGesture } from 'react-native-gesture-handler';
import Animated, { Easing, ReduceMotion, useAnimatedRef, useAnimatedStyle, useReducedMotion, useScrollOffset, useSharedValue, withTiming } from 'react-native-reanimated';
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
import { dailyWeatherAt, homeForecastAt, homeWeatherDate, detailedForecastDaysAt, weatherDetailsAt } from './home-forecast';
import type { RegionalWeatherCache } from './met-server-provider';
import { MunicipalityChoices } from './municipality-choices';
import { weatherRegionLabel, type WeatherRegionCandidate } from './municipality-search';
import { MetricGraph } from './weather-metric-graph';
import { forecastMetricAxes, forecastRainSummary, forecastTemperatureSummary, hourlyForecastSeries, measurementLabels, metricValue, metricSampleAt, metricSeries, weatherMetricGroups, windDirectionName, type ForecastReading, type MetricSample } from './weather-metrics';
import { useMunicipalitySuggestions } from '@/features/weather/use-municipality-suggestions';

const chartMetrics = ['air_temperature', 'precipitationProbability', 'precipitationAmount', 'wind_speed'];
const temperatureOptions = [
  { id: 'air_temperature', label: '気温', accessibilityLabel: '気温' },
  { id: 'apparent_air_temperature', label: '体感', accessibilityLabel: '体感温度' },
] as const;
type TemperatureMetric = typeof temperatureOptions[number]['id'];
const HOUR = 3_600_000;
const daySlideDistance = 16;
type ForecastDaysResult = ReturnType<typeof detailedForecastDaysAt>;
type ScrollAnchor = { day: LocalDate; id: string; top: number; offset: number };
type ForecastHour = { time: number; reading?: ForecastReading; condition?: ForecastReading['intervals'][number] };

function forecastHours(date: LocalDate, readings: readonly ForecastReading[]): ForecastHour[] {
  const start = Date.parse(`${date}T00:00:00+09:00`);
  const byTime = new Map(readings.map(reading => [reading.time, reading]));
  const conditions = readings.flatMap(reading => reading.intervals.filter(interval => interval.condition))
    .sort((a, b) => Number(Boolean(a.officialFallback)) - Number(Boolean(b.officialFallback))
      || a.end - a.start - (b.end - b.start) || b.start - a.start);
  return Array.from({ length: 24 }, (_, index) => {
    const time = start + index * HOUR;
    return { time, reading: byTime.get(time), condition: conditions.find(interval => interval.start <= time && time < interval.end) };
  });
}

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
  const week = useMemo(() => cache ? detailedForecastDaysAt(cache, now) : null, [cache, now]);
  const today = homeWeatherDate(now);
  const [selection, setSelection] = useState<LocalDate>();
  const day = selection && week?.days.some(item => item.date === selection) ? selection : today;
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const layout = useRef({ offset: 0, contentTop: 0, forecastTop: 0,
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
  const title = week ? `${formatJapaneseDate(day, { weekday: true })}の天気` : '天気予報';
  return <Page keyboardAware header={<SettingsHeader title={title} wrapTitle onBack={onBack} backAccessibilityLabel="ホームに戻る" />} contentStyle={styles.page}
    scrollProps={{ ref: scroll, scrollEventThrottle: 32,
      onScrollBeginDrag: () => { layout.current.anchor = null; },
      onScroll: ({ nativeEvent: { contentOffset } }) => {
        layout.current.offset = contentOffset.y;
      },
    }}>
    <View testID="home-forecast-details" style={styles.content} onLayout={event => { layout.current.contentTop = event.nativeEvent.layout.y; }}>
      {onRegionChange && query !== null ? <>
        {regionLabel ? <Text accessibilityRole="header" style={styles.region}><Text style={styles.muted}>表示中　</Text>{regionLabel}</Text> : null}
        <View style={styles.searchRow}>
          <SearchField value={query} onChangeText={setQuery} autoFocus accessibilityLabel="予報を見る市区町村"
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
        onPress={() => setQuery('')} style={({ pressed }) => [styles.regionButton, pressed && { backgroundColor: colors.accentSoft }]}>
        <Text style={styles.region}>{regionLabel || '市区町村を検索'}</Text>
        <SymbolView name={{ ios: 'magnifyingglass', android: 'search', web: 'search' }} size={18} tintColor={colors.accent} aria-hidden />
      </Pressable> : regionLabel ? <Text accessibilityRole="header" style={styles.region}>{regionLabel}</Text> : null}
      <ForecastContent cache={cache} now={now} loading={loading} day={day} today={today} week={week}
        onSelectDay={selectDay} onLayout={forecastLayout} onSectionLayout={sectionLayout} />
    </View>
  </Page>;
}

const ForecastContent = memo(function ForecastContent({ cache, now, loading, day, today, week, onSelectDay, onLayout, onSectionLayout }: {
  cache: RegionalWeatherCache | null; now: number; loading: boolean; day: LocalDate; today: LocalDate; week: ForecastDaysResult;
  onSelectDay(date: LocalDate, visibleSections?: ReadonlySet<string>): void;
  onLayout(event: LayoutChangeEvent): void;
  onSectionLayout(id: string, day: LocalDate, event: LayoutChangeEvent): void;
}) {
  const [clockSelection, setClockSelection] = useState<{ day: LocalDate; time: number }>();
  const [detailMetric, setDetailMetric] = useState<string>();
  const colors = plannerColorsForScheme(useColorScheme());
  const [temperatureMetric, setTemperatureMetric] = useState<TemperatureMetric>('air_temperature');
  const requestedSlide = useRef<{ day: LocalDate; direction: number } | null>(null);
  const reduceMotion = useReducedMotion();
  const slideX = useSharedValue(0);
  const slide = useAnimatedStyle(() => {
    const x = slideX.get();
    return { transform: [{ translateX: x }], opacity: 1 - 0.16 * Math.abs(x) / daySlideDistance };
  });
  useLayoutEffect(() => {
    const request = requestedSlide.current;
    requestedSlide.current = null;
    if (request?.day !== day || reduceMotion) {
      slideX.set(0);
      return;
    }
    slideX.set(request.direction * daySlideDistance);
    slideX.set(withTiming(0, { duration: 155, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System }));
  }, [day, reduceMotion, slideX]);
  const days = useMemo(() => week?.days.map(item => item.date === today && !item.condition && cache
    ? { ...item, condition: homeForecastAt(cache, now)?.forecast?.condition ?? null } : item), [week, today, cache, now]);
  const daily = useMemo(() => cache ? dailyWeatherAt(cache, day, now) : null, [cache, day, now]);
  const { forecastByDay, axes } = useMemo(() => {
    const dates = week?.days.map(item => item.date) ?? [today];
    const dailyReadings = dates.map(date => {
      const chartReadings = cache ? weatherDetailsAt(cache, date, now, {
        includeClosingPoint: true, preferHourlyTemperature: true, hourlyPresentation: true,
      }) : [];
      const last = chartReadings.at(-1);
      const closingPoint = last?.time === Date.parse(`${addDays(date, 1)}T00:00:00+09:00`) ? last : undefined;
      const readings = closingPoint ? chartReadings.slice(0, -1) : chartReadings;
      return { date, readings, hours: forecastHours(date, readings), closingPoint };
    });
    const forecastByDay = new Map(dailyReadings.map(({ date, readings, hours, closingPoint }, index) => {
      // Tomorrow may use a different hourly source. Both labels describe the same instant.
      const midnight = dailyReadings[index + 1]?.hours[0] ?? (closingPoint ? { time: closingPoint.time, reading: closingPoint } : undefined);
      const displayHours = midnight ? [...hours, midnight] : hours;
      const allSamples = metricSeries(readings, midnight?.reading);
      return [date, { date, readings, hours: displayHours, series: hourlyForecastSeries(allSamples),
        dailyRain: forecastRainSummary(allSamples, date, now), forecastTimes: displayHours.map(hour => hour.time) }];
    }));
    return { forecastByDay, axes: forecastMetricAxes(forecastByDay.values()) };
  }, [cache, now, today, week]);
  const { readings, hours, series, forecastTimes, dailyRain: rain } = forecastByDay.get(day)!;
  const temperatures = forecastTemperatureSummary(series.get('air_temperature'), day) ?? daily;
  const hasDailyMetrics = temperatures?.high !== undefined || temperatures?.low !== undefined || rain !== undefined;
  const currentTime = day === today
    ? forecastTimes.findLast(time => time <= now)
    : undefined;
  const selectedTime = clockSelection?.day === day && forecastTimes.includes(clockSelection.time) ? clockSelection.time : currentTime ?? (readings.length ? forecastTimes[0] : undefined);
  const selectTime = (time: number) => setClockSelection({ day, time });
  const selectDay = (next: LocalDate, visibleSections?: ReadonlySet<string>, minute = selectedTime === undefined ? undefined : pinnedClockAt(selectedTime, 'Asia/Tokyo').minute) => {
    if (next === day) return;
    requestedSlide.current = { day: next, direction: next > day ? 1 : -1 };
    if (minute !== undefined) {
      setClockSelection({ day: next, time: Date.parse(`${next}T00:00:00+09:00`) + minute * 60_000 });
    }
    onSelectDay(next, visibleSections);
  };
  const hasTemperature = temperatureOptions.some(option => series.has(option.id));
  const hasHourStrip = readings.length > 0 && (hasTemperature || hours.some(hour => hour.condition));
  const moreMetrics = weatherMetricGroups.flatMap(group => [...group.metrics])
    .filter(metric => !chartMetrics.includes(metric) && metric !== 'apparent_air_temperature' && series.has(metric));
  const graph = (id: string) => {
    const temperature = id === 'air_temperature';
    const metric = temperature ? temperatureMetric : id;
    const samples = series.get(metric);
    if (selectedTime === undefined || (temperature ? !hasTemperature : !samples)) return null;
    const selector = temperature ? <View style={styles.temperatureSwitch}>
      <View pointerEvents="none" style={[styles.temperatureTrack, { backgroundColor: colors.elevated }]} />
      {temperatureOptions.map(option => {
        const selected = option.id === temperatureMetric;
        return <Pressable key={option.id} accessibilityRole="button" accessibilityLabel={option.accessibilityLabel}
          accessibilityState={{ selected }} onPress={() => setTemperatureMetric(option.id)} style={styles.temperatureButton}>
          {({ pressed }) => <View style={[styles.temperatureLabel, (pressed || selected) && { backgroundColor: colors.accentSoft }]}>
            <Text style={[styles.temperatureText, { color: selected ? colors.accent : colors.muted },
              selected && styles.temperatureSelected]}>{option.label}</Text>
          </View>}
        </Pressable>;
      })}
    </View> : undefined;
    return <MetricGraph key={id} metric={metric} samples={samples ?? []} selector={selector}
      axis={axes.get(metric)} day={day} time={selectedTime} forecastTimes={forecastTimes} onSelect={selectTime} />;
  };
  const dailySummary = daily?.text || hasDailyMetrics ? <View testID="weather-daily-summary" style={styles.daily}>
    {daily?.text ? <Text style={styles.value}>{daily.text.replace(/[　\s]+/gu, ' ')}</Text> : null}
    {hasDailyMetrics ? <View style={styles.dailyMetrics}>
      {temperatures?.high !== undefined ? <Text style={styles.muted}>最高 <Text style={styles.value}>{temperatures.high}°</Text></Text> : null}
      {temperatures?.low !== undefined ? <Text style={styles.muted}>最低 <Text style={styles.value}>{temperatures.low}°</Text></Text> : null}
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
  const previous = addDays(day, -1);
  const next = addDays(day, 1);
  const hasPrevious = Boolean(days?.some(item => item.date === previous));
  const hasNext = Boolean(days?.some(item => item.date === next));
  const turnDay = (direction: number, minute?: number) => {
    if (direction < 0 ? hasPrevious : hasNext) {
      const visible = new Set(panels.flatMap(([id, content]) => content ? [id] : []));
      if (hasHourStrip) visible.add('hours');
      selectDay(direction < 0 ? previous : next, visible, minute);
    }
  };
  return <View style={[styles.content, styles.dayContent]} onLayout={onLayout} testID="weather-day-content">
    {panels.map(([id, content]) => <Fragment key={id}>
      {content ? <Animated.View testID={`weather-day-section-${id}`} style={[styles.dayPanel, id !== 'days' && slide]}
        onLayout={event => onSectionLayout(id, day, event)}>
        {id === 'days' ? content : <DaySwipePanel key={day} id={id} hasPrevious={hasPrevious} hasNext={hasNext} onTurn={turnDay}>
          {content}
        </DaySwipePanel>}
      </Animated.View> : null}
      {id === 'air_temperature' && hasHourStrip && selectedTime !== undefined
        ? <Animated.View style={[styles.dayPanel, slide]} onLayout={event => onSectionLayout('hours', day, event)}>
          <HourStrip key={day} day={day} temperatureMetric={temperatureMetric} hours={hours} selected={selectedTime}
            onSelect={selectTime} onNext={hasNext ? () => turnDay(1, 0) : undefined} />
        </Animated.View> : null}
    </Fragment>)}
  </View>;
});

const daySwipeTravel = 56;

function DaySwipePanel({ id, children, hasPrevious, hasNext, onTurn }: {
  id: string; children: ReactNode; hasPrevious: boolean; hasNext: boolean; onTurn(direction: number): void;
}) {
  const window = useWindowDimensions();
  const [width, setWidth] = useState(window.width - 40);
  const viewport = useAnimatedRef<ComponentRef<typeof ScrollView>>();
  const drag = useRef({ active: false, turned: false, idle: undefined as ReturnType<typeof setTimeout> | undefined });
  const center = hasPrevious ? daySwipeTravel : 0;
  const initialOffset = useSharedValue(center);
  const scrollX = useScrollOffset(viewport, initialOffset);
  // Keep the plot still while the native scroll view measures the swipe.
  const pinContent = useAnimatedStyle(() => ({ transform: [{ translateX: scrollX.get() - center }] }));
  const centerPanel = () => viewport.current?.scrollTo({ x: center, animated: false });
  const finish = (offset: number) => {
    const state = drag.current;
    clearTimeout(state.idle);
    state.active = false;
    if (state.turned) return;
    const distance = offset - center;
    if (Math.abs(distance) >= 36 && (distance > 0 ? hasNext : hasPrevious)) {
      state.turned = true;
      onTurn(distance > 0 ? 1 : -1);
    } else if (Math.abs(distance) > 0.5) {
      centerPanel();
    }
  };
  useEffect(() => {
    const state = drag.current;
    return () => clearTimeout(state.idle);
  }, []);
  return <ScrollView ref={viewport} testID={`weather-swipe-${id}`} horizontal directionalLockEnabled
    nestedScrollEnabled bounces={false} overScrollMode="never" decelerationRate="fast" scrollsToTop={false}
    showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" scrollEventThrottle={16}
    contentOffset={{ x: center, y: 0 }} contentContainerStyle={{ paddingLeft: center, paddingRight: hasNext ? daySwipeTravel : 0 }}
    onLayout={event => setWidth(event.nativeEvent.layout.width)} onContentSizeChange={centerPanel}
    onScrollBeginDrag={() => { drag.current.active = true; clearTimeout(drag.current.idle); }}
    onScroll={({ nativeEvent: { contentOffset } }) => {
      const state = drag.current;
      clearTimeout(state.idle);
      if (!state.active && !state.turned && Math.abs(contentOffset.x - center) > 0.5) {
        const x = contentOffset.x;
        // Wheel and trackpad scrolling can finish without delivering a touch-drag event.
        state.idle = setTimeout(() => finish(x), 120);
      }
    }}
    onScrollEndDrag={event => finish(event.nativeEvent.contentOffset.x)}
    onMomentumScrollEnd={event => finish(event.nativeEvent.contentOffset.x)}>
    <Animated.View style={[{ width }, pinContent]}>{children}</Animated.View>
  </ScrollView>;
}

function HourStrip({ day, hours, temperatureMetric, selected, onSelect, onNext }: {
  day: LocalDate; temperatureMetric: TemperatureMetric; hours: readonly ForecastHour[]; selected: number; onSelect(value: number): void; onNext?(): void;
}) {
  const colors = plannerColorsForScheme(useColorScheme());
  const strip = useRef<ComponentRef<typeof GestureScrollView>>(null);
  const positions = useRef(new Map<number, { x: number; width: number }>());
  const viewport = useRef({ offset: 0, width: 0, contentWidth: 0 });
  const swipe = useRef({ fromEnd: false, x: 0, y: 0 });
  const nextDaySwipe = usePanGesture({
    enabled: Boolean(onNext), activeOffsetX: -16, failOffsetY: [-14, 14], maxPointers: 1,
    enableTrackpadTwoFingerGesture: true, runOnJS: true,
    onBegin: ({ absoluteX, absoluteY }) => {
      const { offset, width, contentWidth } = viewport.current;
      swipe.current = { fromEnd: width > 0 && contentWidth > 0 && offset + width >= contentWidth - 2, x: absoluteX, y: absoluteY };
    },
    onTouchesDown: event => { if (event.numberOfTouches !== 1) swipe.current.fromEnd = false; },
    onDeactivate: event => {
      const { fromEnd, x, y } = swipe.current;
      swipe.current.fromEnd = false;
      // Android may reset translation to zero on the move that activates the gesture.
      const distance = x - event.absoluteX;
      if (fromEnd && !event.canceled && distance >= 36 && distance >= Math.abs(y - event.absoluteY) * 1.4) onNext?.();
    },
    onFinalize: () => { swipe.current.fromEnd = false; },
  });
  const revealSelection = useCallback(() => {
    const position = positions.current.get(selected);
    const { offset, width, contentWidth } = viewport.current;
    if (!position || !width || !contentWidth || position.x >= offset && position.x + position.width <= offset + width) return;
    const x = Math.min(contentWidth - width, position.x - (width - position.width) / 2);
    strip.current?.scrollTo({ x: Math.max(0, x), animated: false });
  }, [selected]);
  useEffect(revealSelection, [revealSelection]);
  return <GestureHandlerRootView style={styles.hourStrip}><GestureDetector gesture={nextDaySwipe} touchAction="auto"><View collapsable={false}>
    <GestureScrollView ref={strip} simultaneousWith={nextDaySwipe} disallowInterruption={false} horizontal directionalLockEnabled
    bounces={false} overScrollMode="never" showsHorizontalScrollIndicator keyboardShouldPersistTaps="handled"
    onLayout={event => { viewport.current.width = event.nativeEvent.layout.width; revealSelection(); }}
    onContentSizeChange={width => { viewport.current.contentWidth = width; revealSelection(); }}
    onScroll={event => { viewport.current.offset = event.nativeEvent.contentOffset.x; }} scrollEventThrottle={16}
    testID="weather-hour-strip" accessibilityLabel={`${formatJapaneseDate(day, { weekday: true })}の時間別予報`} contentContainerStyle={styles.hours}>
    {hours.map(({ time: stamp, reading, condition }, index) => {
      const weather = condition?.condition ?? null;
      const active = stamp === selected;
      const midnight = index === 24;
      const time = midnight ? '24:00' : timeLabel(stamp, day);
      const temperature = reading?.details?.[temperatureMetric];
      const span = condition && condition.end - condition.start > 3_600_000
        ? `、${timeLabel(condition.start, day)}〜${timeLabel(condition.end, day, true)}の予報` : '';
      return <Pressable key={stamp} accessibilityRole="button" accessibilityState={{ selected: active }}
        accessibilityActions={midnight && onNext ? [{ name: 'nextDay', label: '翌日の0時を表示' }] : undefined}
        onAccessibilityAction={midnight && onNext ? event => { if (event.nativeEvent.actionName === 'nextDay') onNext(); } : undefined}
        accessibilityLabel={`${time}${weather ? `、${weather}${span}` : ''}${temperature !== undefined ? `、${temperatureMetric === 'apparent_air_temperature' ? '体感温度' : ''}${temperature}度` : ''}${temperature === undefined && !weather ? '、予報なし' : ''}`}
        onLayout={event => {
          positions.current.set(stamp, event.nativeEvent.layout);
          if (active) revealSelection();
        }}
        onPress={() => onSelect(stamp)}
        style={({ pressed }) => [styles.hour, active && { backgroundColor: colors.accentSoft }, pressed && { backgroundColor: colors.elevated }]}>
        <Text style={styles.muted}>{time}</Text>
        <ForecastIcon condition={weather} night={condition?.night} />
        {temperature !== undefined ? <Text style={styles.value}>{temperature}°</Text> : null}
      </Pressable>;
    })}
  </GestureScrollView></View></GestureDetector></GestureHandlerRootView>;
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
  temperatureSwitch: { flexDirection: 'row', flexShrink: 0 },
  temperatureTrack: { ...StyleSheet.absoluteFill, top: 5, bottom: 5, borderRadius: 10 },
  temperatureButton: { minWidth: 58, minHeight: 44, paddingHorizontal: 2, paddingVertical: 6, justifyContent: 'center' },
  temperatureLabel: { minHeight: 30, paddingHorizontal: 8, paddingVertical: 3, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  temperatureText: { ...typography.caption, fontWeight: '500' },
  temperatureSelected: { fontWeight: '700' },
  content: { gap: 16 },
  dayContent: { marginHorizontal: -20, overflow: 'hidden' },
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
  hourStrip: { flexGrow: 0 },
  hour: { borderRadius: 9, minWidth: 55, minHeight: 72, alignItems: 'center', paddingVertical: 5, paddingHorizontal: 4, gap: 4 },
  supplemental: { gap: 8 },
  supplementalHeading: { ...typography.subheading, fontWeight: '600' },
  metric: { minHeight: 44, paddingHorizontal: 8, paddingVertical: 7, flexDirection: 'row', flexWrap: 'wrap',
    alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  metricLabel: { ...typography.label, flexShrink: 1 },
  metricEnd: { flexDirection: 'row', alignItems: 'center', gap: 9 },
});
