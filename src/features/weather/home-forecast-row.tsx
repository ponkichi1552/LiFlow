import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View, useColorScheme, useWindowDimensions } from 'react-native';
import { SymbolView, type SFSymbol, type AndroidSymbol } from 'expo-symbols';
import type { SQLiteDatabase } from 'expo-sqlite';
import { ActionLabel, palette, typography } from '../../components/planner-ui';
import { Chevron } from '../../components/chevron';
import { useHomeSupportingColor } from '../../components/home-ui';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { SettingsLabel, SettingsSegments } from '../../components/settings-controls';
import { formatJapaneseDate } from '../../domain/scheduling/local-date';
import { formatNumericDate } from '../../domain/scheduling/date-display';
import type { LocalDate } from '../../domain/shared/types';
import { useHomeBackground, useHomeWeatherDisplay } from '../../hooks/use-home-display';
import { readRegionalWeatherInside, subscribeRegionalWeatherCache } from '../../platform/storage/regional-weather';
import type { PlannerSnapshot } from '../../platform/storage/repository';
import { resolveWeatherMunicipality } from './municipality-search';
import { homeForecastAt, homeWeatherDate, homeWeeklyForecastAt, type HomeForecastDay } from './home-forecast';
import type { RegionalWeatherCache } from './met-server-provider';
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

export function HomeWeeklyForecast({ days, onOpen }: { days: readonly HomeForecastDay[]; onOpen(): void }) {
  const colors = plannerColorsForScheme(useColorScheme());
  if (!days.some(day => day.condition || day.probability !== undefined)) return null;
  return <View testID="home-weekly-forecast" style={styles.week}>
    <Pressable accessibilityRole="button" accessibilityLabel="詳しい天気予報を開く" onPress={onOpen}
      style={({ pressed }) => [styles.titleRow, pressed && { backgroundColor: colors.accentSoft }]}>
      <Text style={styles.weekTitle}>週間予報</Text>
      <ActionLabel label="詳細" color={colors.accent} style={styles.detailsLabel} />
    </Pressable>
    <ForecastDays days={days} />
  </View>;
}

export function ForecastDays({ days, selectedDate, onSelect }: {
  days: readonly HomeForecastDay[]; selectedDate?: LocalDate; onSelect?(date: LocalDate): void;
}) {
  const { width, fontScale } = useWindowDimensions();
  const colors = plannerColorsForScheme(useColorScheme());
  const basis: `${number}%` = width / fontScale >= 350 ? `${100 / 7}%` : '25%';
  const hasDailyProbabilities = days.some(day => day.probability !== undefined);
  return <View style={styles.days}>
    {days.map(({ date, condition, probability }) => {
      const label = `${formatJapaneseDate(date, { weekday: true })}${condition ? `、${condition}` : ''}${probability === undefined ? '' : `、降水確率${probability}%`}`;
      const selected = date === selectedDate;
      const body = <><Text style={[styles.date, selected && { color: colors.accent, fontWeight: '700' }]}>{formatNumericDate(date)}</Text>
        <ForecastIcon condition={condition} />
        {hasDailyProbabilities ? <Text style={styles.date}>{probability === undefined ? ' ' : `${probability}%`}</Text> : null}</>;
      return onSelect ? <Pressable key={date} accessibilityRole="button" accessibilityState={{ selected }}
        accessibilityLabel={label} onPress={() => onSelect(date)}
        style={({ pressed }) => [styles.day, { flexBasis: basis }, (pressed || selected) && { backgroundColor: colors.accentSoft }]}>{body}</Pressable>
        : <View key={date} accessible accessibilityLabel={label} style={[styles.day, { flexBasis: basis }]}>{body}</View>;
    })}
  </View>;
}

export function useHomeForecastPresentation(cache: RegionalWeatherCache | null, now: number, mode: HomeWeatherMode, region: string, weatherBackdrop = false) {
  const readsCurrent = mode === 'today' || weatherBackdrop;
  const current = useMemo(() => cache && readsCurrent ? homeForecastAt(cache, now) : null, [cache, readsCurrent, now]);
  const week = useMemo(() => cache && mode === 'week' ? homeWeeklyForecastAt(cache, now) : null, [cache, mode, now]);
  const next = Math.min(current?.next ?? Infinity, week?.next ?? Infinity);
  return {
    today: mode === 'today' && current?.forecast ? { region, date: homeWeatherDate(now), ...current.forecast } : null,
    week: week ? { days: week.days } : null,
    backdrop: weatherBackdrop ? current?.backdrop ?? null : null,
    cache, now, region, next: Number.isFinite(next) ? next : undefined,
  };
}

export function useHomeForecast(database?: SQLiteDatabase, snapshot?: PlannerSnapshot | null, view: 'home' | 'detail' | 'calendar' = 'home') {
  const display = useHomeWeatherDisplay();
  const background = useHomeBackground();
  const weatherBackdrop = view === 'home' && background.value === 'weather';
  const location = display.mode === 'off' && view === 'home' && !weatherBackdrop ? null : resolveWeatherMunicipality(snapshot?.settings.weatherLocation);
  const regionId = location?.id;
  const [stored, setStored] = useState<{ database: SQLiteDatabase; cache: RegionalWeatherCache } | null>(null);
  const cache = stored && stored.database === database && stored.cache.regionId === regionId ? stored.cache : null;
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
    void readRegionalWeatherInside(database, regionId).then(value => {
      if (!receivedCommit) update(value);
    }).catch(() => {});
    return () => { active = false; unsubscribe(); };
  }, [database, regionId]);
  const presentation = useHomeForecastPresentation(cache, now, view === 'home' ? display.mode : 'week', location?.name ?? '', weatherBackdrop);
  const next = presentation.next;
  useEffect(() => {
    if (next === undefined) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next, now]);
  return presentation;
}

const styles = StyleSheet.create({
  today: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', borderRadius: 8 },
  forecast: { ...typography.caption, color: palette.muted, flexShrink: 1 },
  week: { paddingVertical: 5, gap: 6 },
  weekTitle: { ...typography.caption, color: palette.muted, fontWeight: '600' },
  days: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 8 },
  day: { minHeight: 44, gap: 3, paddingVertical: 4, paddingHorizontal: 2, alignItems: 'center', justifyContent: 'flex-start', minWidth: 0, borderRadius: 8 },
  noSymbol: { justifyContent: 'center' },
  mixedSymbol: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  fogSymbol: { justifyContent: 'center', gap: 2 },
  fogSky: { alignSelf: 'flex-end', alignItems: 'center', marginRight: 2, overflow: 'hidden' },
  fogLines: { gap: 2 },
  fogLine: { height: 2, borderRadius: 1 },
  date: { ...typography.small, color: palette.muted },
  titleRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    gap: 8, marginHorizontal: -8, paddingHorizontal: 8, borderRadius: 10 },
  detailsLabel: { ...typography.label, fontWeight: '600' },
});
