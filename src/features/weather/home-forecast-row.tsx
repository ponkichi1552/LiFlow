import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import { palette, typography } from '../../components/planner-ui';
import { SettingsSegments } from '../../components/settings-controls';
import { formatJapaneseDate } from '../../domain/scheduling/local-date';
import { formatNumericDate } from '../../domain/scheduling/date-display';
import type { LocalDate } from '../../domain/shared/types';
import { useHomeWeatherDisplay } from '../../hooks/use-home-display';
import { readRegionalWeatherInside, subscribeRegionalWeatherCache } from '../../platform/storage/regional-weather';
import type { PlannerSnapshot } from '../../platform/storage/repository';
import { resolveWeatherMunicipality } from './municipality-search';
import { homeForecastAt, homeWeatherDate, homeWeeklyForecastAt, type HomeForecastDay } from './home-forecast';
import type { RegionalWeatherCache } from './met-server-provider';
import type { HomeWeatherMode } from '../planner/home-display-store';

export function HomeWeatherModeSetting({ mode, onChange }: { mode: HomeWeatherMode; onChange(mode: HomeWeatherMode): void }) {
  return <View style={styles.week}>
    <Text style={styles.settingTitle}>ホームの天気予報</Text>
    <SettingsSegments<HomeWeatherMode> value={mode} onValueChange={onChange} fullWidth tone="quiet"
      options={[{ id: 'off', label: '表示なし' }, { id: 'today', label: '今日' }, { id: 'week', label: '1週間' }]} />
  </View>;
}

export function HomeForecastRow({ region, condition, probability, date, headerDate }: {
  region: string; condition: string | null; probability: number | null; date: LocalDate; headerDate: LocalDate;
}) {
  const value = [condition, probability === null ? null : `降水確率${Math.round(probability)}%`].filter(Boolean).join('・');
  return <Text testID="home-forecast" accessibilityLabel={`${region}、${formatJapaneseDate(date)}の直近の予報、${value}`} style={styles.forecast}>
    {date !== headerDate ? `${formatNumericDate(date)} ` : ''}{value}
  </Text>;
}

export function HomeWeeklyForecast({ region, days }: { region: string; days: readonly HomeForecastDay[] }) {
  const { width, fontScale } = useWindowDimensions();
  const wide: `${number}%` = width / fontScale >= 350 ? `${100 / 7}%` : '25%';
  if (!days.some(day => day.condition)) return null;
  return <View testID="home-weekly-forecast" style={styles.week}>
    <Text accessibilityRole="header" accessibilityLabel={`${region}の週間予報、昼`} style={styles.weekTitle}>週間予報・昼</Text>
    <View style={styles.days}>
      {days.map(({ date, condition }) => <View key={date} accessible accessibilityLabel={`${formatJapaneseDate(date, { weekday: true })}、${condition ?? '予報なし'}`} style={[styles.day, { flexBasis: wide }]}>
        <Text style={styles.date}>{formatNumericDate(date)}</Text>
        <Text style={styles.condition} numberOfLines={2}>{condition === '晴れ時々くもり' ? '晴れ時々曇り' : condition ?? '—'}</Text>
      </View>)}
    </View>
  </View>;
}

export function useHomeForecast(database?: SQLiteDatabase, snapshot?: PlannerSnapshot | null) {
  const display = useHomeWeatherDisplay();
  const location = display.mode === 'off' ? null : resolveWeatherMunicipality(snapshot?.settings.weatherLocation);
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
  const today = useMemo(() => cache && display.mode === 'today' ? homeForecastAt(cache, now) : null, [cache, display.mode, now]);
  const week = useMemo(() => cache && display.mode === 'week' ? homeWeeklyForecastAt(cache, now) : null, [cache, display.mode, now]);
  const next = today?.next ?? week?.next;
  useEffect(() => {
    if (next === undefined) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next, now]);
  const region = location?.name ?? '';
  return { today: today?.forecast ? { region, date: homeWeatherDate(now), ...today.forecast } : null,
    week: week ? { region, days: week.days } : null };
}

const styles = StyleSheet.create({
  settingTitle: { ...typography.label, color: palette.ink, fontWeight: '600' },
  forecast: { ...typography.caption, color: palette.muted },
  week: { paddingVertical: 5, gap: 6 },
  weekTitle: { ...typography.caption, color: palette.muted, fontWeight: '600' },
  days: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 8 },
  day: { gap: 2, paddingHorizontal: 2, alignItems: 'center', minWidth: 0 },
  date: { ...typography.small, color: palette.muted },
  condition: { ...typography.small, color: palette.ink, textAlign: 'center' },
});
