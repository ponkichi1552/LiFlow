import { NavigationSwipeExclusion } from '@/components/navigation-swipe-surface';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useColorScheme, useWindowDimensions } from 'react-native';
import { SymbolView, type SFSymbol, type AndroidSymbol } from 'expo-symbols';
import type { SQLiteDatabase } from 'expo-sqlite';
import { palette, typography } from '../../components/planner-ui';
import { Chevron } from '../../components/chevron';
import { HomeNavigationCard, HomeNavigationRow, useHomeSupportingColor } from '../../components/home-ui';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { SettingsLabel, SettingsSegments } from '../../components/settings-controls';
import { addDays, formatJapaneseDate } from '../../domain/scheduling/local-date';
import { formatNumericDate } from '../../domain/scheduling/date-display';
import type { LocalDate } from '../../domain/shared/types';
import { useHomeBackground, useHomeWeatherDisplay } from '../../hooks/use-home-display';
import { peekRegionalWeather, readRegionalWeatherForDisplay, subscribeRegionalWeatherCache } from '../../platform/storage/regional-weather';
import type { PlannerSnapshot } from '../../platform/storage/repository';
import { resolveWeatherMunicipality } from './municipality-search';
import { detailedForecastDaysAt, homeForecastAt, homeLaundryRainAt, homeWeatherDate, homeWeeklyForecastAt, type HomeForecastDay } from './home-forecast';
import { weatherDisplaySources, type RegionalWeatherCache } from './met-server-provider';
import { japanWeatherDayStart } from '../../../server/appliance-care-api/src/weather/forecast-details.mjs';
import type { HomeWeatherMode } from '../planner/home-display-store';

export function HomeWeatherModeSetting({ mode, onChange }: { mode: HomeWeatherMode; onChange(mode: HomeWeatherMode): void }) {
  return <View style={styles.week}>
    <SettingsLabel>ホームに表示</SettingsLabel>
    <SettingsSegments<HomeWeatherMode> value={mode} onValueChange={onChange} fullWidth tone="quiet"
      options={[{ id: 'off', label: '表示なし' }, { id: 'today', label: '今日' }, { id: 'week', label: '1週間' }]} />
  </View>;
}

const symbols: Record<string, [SFSymbol, AndroidSymbol] | 'mixed' | 'fog'> = {
  晴れ: ['sun.max', 'sunny'], 晴れ時々くもり: ['cloud.sun', 'partly_cloudy_day'], くもり: ['cloud', 'cloud_queue'],
  雨: ['umbrella.fill', 'umbrella'], 雪: ['snowflake', 'ac_unit'], みぞれ: 'mixed', '雨または雪': 'mixed',
  雷: ['bolt.fill', 'flash_on'], 霧: 'fog', 霧夜: 'fog',
  晴れ夜: ['moon.stars', 'bedtime'], 晴れ時々くもり夜: ['cloud.moon', 'partly_cloudy_night'],
};

export const forecastIconConditions = Object.keys(symbols);
export const homeForecastIconSize = 22;
export const detailedForecastIconSize = 26;

export function ForecastIcon({ condition, night, size = detailedForecastIconSize }: { condition: string | null; night?: boolean; size?: number }) {
  const colors = plannerColorsForScheme(useColorScheme());
  const symbol = condition ? (night ? symbols[`${condition}夜`] : undefined) ?? symbols[condition] : undefined;
  if (!symbol) return <View aria-hidden style={[styles.noSymbol, { height: size }]}><Text style={styles.date}>—</Text></View>;
  const tint = !night && condition?.startsWith('晴れ') ? colors.gold
    : condition === 'くもり' || condition === '霧' ? colors.muted : colors.accent;
  if (symbol === 'mixed') {
    const snowSize = Math.round(size * 0.6);
    return <View aria-hidden style={[styles.mixedSymbol, { width: size, height: size }]}>
      <SymbolView name={{ ios: 'drop.fill', android: 'water_drop', web: 'water_drop' }} size={size - snowSize} tintColor={tint} />
      <SymbolView name={{ ios: 'snowflake', android: 'ac_unit', web: 'ac_unit' }} size={snowSize} tintColor={tint} />
    </View>;
  }
  if (symbol === 'fog') {
    const line = [styles.fogLine, { backgroundColor: tint }];
    const skySize = Math.round(size * 0.78);
    const skyHeight = Math.round(skySize / 2) + 1;
    return <View aria-hidden style={[styles.fogSymbol, { width: size, height: size }]}>
      <View style={[styles.fogSky, { width: skySize, height: skyHeight }]}>
        <SymbolView name={night ? { ios: 'moon.fill', android: 'bedtime', web: 'bedtime' }
          : { ios: 'sun.max', android: 'sunny', web: 'sunny' }} size={night ? skyHeight : skySize} tintColor={tint} />
      </View>
      <View style={styles.fogLines}>
        <View style={[line, { width: '65%', marginLeft: '20%' }]} />
        <View style={[line, { width: '86%', marginLeft: '7%' }]} />
        <View style={[line, { width: '57%', marginLeft: '26%' }]} />
      </View>
    </View>;
  }
  const [ios, android] = symbol;
  return <SymbolView name={{ ios, android, web: android }} size={size} tintColor={tint} aria-hidden />;
}

export function HomeForecastRow({ region, condition, probability, night, date, headerDate, onOpen }: {
  region: string; condition: string | null; probability: number | null; night: boolean; date: LocalDate; headerDate: LocalDate;
  onOpen(): void;
}) {
  const value = [condition, probability === null ? null : `降水確率${Math.round(probability)}%`].filter(Boolean).join('・');
  const colors = plannerColorsForScheme(useColorScheme());
  const supportingColor = useHomeSupportingColor();
  return <Pressable testID="home-forecast" accessibilityRole="button"
    accessibilityLabel={`詳しい天気予報を開く、${region}、${formatJapaneseDate(date)}、${value}`} onPress={onOpen}
    style={({ pressed }) => [styles.today, pressed && { backgroundColor: colors.accentSoft }]}>
    {condition ? <ForecastIcon condition={condition} night={night} size={homeForecastIconSize} /> : null}
    <Text style={[styles.forecast, { color: supportingColor }]}>{date !== headerDate ? `${formatNumericDate(date)} ` : ''}{value}</Text>
    <Chevron direction="right" color={colors.accent} />
  </Pressable>;
}

export function HomeWeeklyForecast({ days, showUnavailable = false, onOpen }: {
  days: readonly HomeForecastDay[]; showUnavailable?: boolean; onOpen(): void;
}) {
  const dateColor = useHomeSupportingColor();
  if (!showUnavailable && !days.some(day => day.condition || day.probability !== undefined)) return null;
  return <HomeNavigationCard testID="home-weekly-forecast">
    <HomeNavigationRow title="週間予報" accessibilityLabel="詳しい天気予報を開く" onPress={onOpen} />
    <View style={styles.weekDays}><ForecastDays days={days} dateColor={dateColor} reserveProbabilityLine /></View>
  </HomeNavigationCard>;
}

export function ForecastDays({ days, selectedDate, onSelect, dateColor, reserveProbabilityLine = false }: {
  days: readonly HomeForecastDay[]; selectedDate?: LocalDate; onSelect?(date: LocalDate): void; dateColor?: string; reserveProbabilityLine?: boolean;
}) {
  const { width, fontScale } = useWindowDimensions();
  const colors = plannerColorsForScheme(useColorScheme());
  const basis: `${number}%` = width / fontScale >= 350 ? `${100 / 7}%` : '25%';
  const showProbabilityLine = !onSelect && (reserveProbabilityLine || days.some(day => day.probability !== undefined));
  const strip = useRef<ComponentRef<typeof ScrollView>>(null);
  const viewport = useRef({ width: 0, offset: 0 });
  const cellWidth = Math.max(48, Math.ceil(48 * fontScale));
  const selectedIndex = days.findIndex(day => day.date === selectedDate);
  const revealSelection = useCallback(() => {
    const { offset, width: visible } = viewport.current;
    const left = selectedIndex * cellWidth;
    if (selectedIndex < 0 || visible <= 0 || left >= offset && left + cellWidth <= offset + visible) return;
    strip.current?.scrollTo({ x: Math.max(0, left - (visible - cellWidth) / 2), animated: false });
  }, [cellWidth, selectedIndex]);
  useEffect(revealSelection, [revealSelection]);
  const dateStyle = [styles.date, dateColor ? { color: dateColor } : undefined];
  const cells = days.map(({ date, condition, probability, noonTemperature }) => {
      const label = `${formatJapaneseDate(date, { weekday: true })}${condition ? `、${condition}` : noonTemperature !== undefined ? `、正午の気温${noonTemperature}度` : !onSelect && probability === undefined ? '、予報なし' : ''}${onSelect || probability === undefined ? '' : `、降水確率${probability}%`}`;
      const selected = date === selectedDate;
      const body = <><Text style={[dateStyle, selected && { color: colors.accent, fontWeight: '700' }]}>{formatNumericDate(date)}</Text>
        {condition || noonTemperature === undefined ? <ForecastIcon condition={condition} />
          : <Text style={[dateStyle, styles.noonTemperature]}>{noonTemperature}°</Text>}
        {showProbabilityLine ? <Text style={dateStyle}>{probability === undefined ? ' ' : `${probability}%`}</Text> : null}</>;
      return onSelect ? <Pressable key={date} accessibilityRole="button" accessibilityState={{ selected }}
        accessibilityLabel={label} onPress={() => onSelect(date)}
        style={({ pressed }) => [styles.day, { width: cellWidth }, (pressed || selected) && { backgroundColor: colors.accentSoft }]}>{body}</Pressable>
        : <View key={date} accessible accessibilityLabel={label} style={[styles.day, { flexBasis: basis }]}>{body}</View>;
    });
  if (!onSelect) return <View style={styles.days}>{cells}</View>;
  return <NavigationSwipeExclusion><ScrollView ref={strip} testID="weather-date-strip" horizontal showsHorizontalScrollIndicator nestedScrollEnabled bounces={false}
    accessibilityLabel="予報の日付" keyboardShouldPersistTaps="handled" scrollEventThrottle={32}
    onLayout={event => { viewport.current.width = event.nativeEvent.layout.width; revealSelection(); }}
    onScroll={event => { viewport.current.offset = event.nativeEvent.contentOffset.x; }}>{cells}</ScrollView></NavigationSwipeExclusion>;
}

export function useHomeForecastPresentation(cache: RegionalWeatherCache | null, now: number, mode: HomeWeatherMode, region: string, weatherBackdrop = false, calendar = false) {
  const readsCurrent = mode === 'today' || weatherBackdrop;
  const current = useMemo(() => cache && readsCurrent ? homeForecastAt(cache, now) : null, [cache, readsCurrent, now]);
  const week = useMemo(() => cache && mode === 'week'
    ? (calendar ? detailedForecastDaysAt : homeWeeklyForecastAt)(cache, now) : null, [cache, mode, now, calendar]);
  const rainNotice = useMemo(() => !calendar && mode !== 'off' && cache ? homeLaundryRainAt(cache, now) : null, [calendar, mode, cache, now]);
  const next = Math.min(current?.next ?? Infinity, week?.next ?? Infinity, rainNotice?.next ?? Infinity);
  return {
    today: mode === 'today' && current?.forecast ? { region, date: homeWeatherDate(now), ...current.forecast } : null,
    week: week ? { days: week.days } : null,
    rainNotice,
    backdrop: weatherBackdrop ? current?.backdrop ?? null : null,
    cache, now, region, next: Number.isFinite(next) ? next : undefined,
  };
}

export function useHomeForecast(database?: SQLiteDatabase, snapshot?: PlannerSnapshot | null, view: 'home' | 'detail' | 'calendar' | 'inactive' = 'home') {
  const display = useHomeWeatherDisplay(view === 'home');
  const background = useHomeBackground(view === 'home');
  const weatherBackdrop = view === 'home' && background.value === 'weather';
  const location = view === 'inactive' || display.mode === 'off' && view === 'home' && !weatherBackdrop ? null : resolveWeatherMunicipality(snapshot?.settings.weatherLocation);
  const regionId = location?.id;
  const [stored, setStored] = useState<{ database: SQLiteDatabase; cache: RegionalWeatherCache } | null>(null);
  const cache = stored && stored.database === database && stored.cache.regionId === regionId ? stored.cache : peekRegionalWeather(database, regionId);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!database || !regionId) return;
    let active = true;
    const update = (value: RegionalWeatherCache | null) => {
      if (!active || value?.regionId !== regionId) return;
      setNow(Date.now());
      setStored(previous => previous?.database === database && previous.cache.regionId === regionId
        && Date.parse(previous.cache.checkedAt) > Date.parse(value.checkedAt) ? previous : { database, cache: value });
    };
    let receivedCommit = false;
    const unsubscribe = subscribeRegionalWeatherCache(database, value => {
      if (value.regionId !== regionId) return;
      receivedCommit = true;
      update(value);
    });
    void readRegionalWeatherForDisplay(database, regionId).then(value => {
      if (!receivedCommit) update(value);
    }).catch(() => {});
    return () => { active = false; unsubscribe(); };
  }, [database, regionId]);
  const mode = view === 'home' ? display.mode : view === 'calendar' ? 'week' : 'off';
  const presentation = useHomeForecastPresentation(cache, now, mode, location?.name ?? '', weatherBackdrop, view === 'calendar');
  // Detail builds its own day strip. Only its clock and source expiry are shared with this hook.
  const next = useMemo(() => {
    if (view !== 'detail' || !cache) return presentation.next;
    const { expires } = weatherDisplaySources(cache, now);
    return Number.isFinite(expires) ? Math.min(expires, japanWeatherDayStart(now) + 86_400_000) : undefined;
  }, [view, cache, now, presentation.next]);
  useEffect(() => {
    if (next === undefined) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next, now]);
  const placeholderWeek = useMemo(() => {
    if (view !== 'home' || display.mode !== 'week' || presentation.week) return null;
    const today = homeWeatherDate(now);
    return { days: Array.from({ length: 7 }, (_, index): HomeForecastDay => ({ date: addDays(today, index), condition: null })) };
  }, [view, display.mode, presentation.week, now]);
  return { ...presentation, week: presentation.week ?? placeholderWeek };
}

const styles = StyleSheet.create({
  today: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', borderRadius: 8 },
  forecast: { ...typography.caption, color: palette.muted, flexShrink: 1 },
  week: { paddingVertical: 5, gap: 6 },
  weekDays: { paddingHorizontal: 8, paddingBottom: 8 },
  days: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 8 },
  day: { minHeight: 44, gap: 3, paddingVertical: 4, paddingHorizontal: 2, alignItems: 'center', justifyContent: 'flex-start', minWidth: 0, borderRadius: 8 },
  noonTemperature: { minHeight: detailedForecastIconSize, textAlignVertical: 'center', color: palette.ink, fontWeight: '600' },
  noSymbol: { justifyContent: 'center' },
  mixedSymbol: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  fogSymbol: { justifyContent: 'center', gap: 2 },
  fogSky: { alignSelf: 'flex-end', alignItems: 'center', marginRight: 2, overflow: 'hidden' },
  fogLines: { gap: 2 },
  fogLine: { height: 2, borderRadius: 1 },
  date: { ...typography.small, color: palette.muted },
});
