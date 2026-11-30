import { useFocusEffect } from 'expo-router';
import type { SQLiteDatabase } from 'expo-sqlite';
import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { readRegionalWeatherInside } from '../../platform/storage/regional-weather';
import { MetServerForecastProvider, weatherDisplaySources, supabaseWeatherUrl, type RegionalWeatherCache } from './met-server-provider';
import { municipalityWeatherLocation, type WeatherRegionCandidate } from './municipality-search';
import { japanWeatherDayStart } from '../../../server/appliance-care-api/src/weather/forecast-details.mjs';

const provider = new MetServerForecastProvider();
const pendingRetryDelays = [60_000, 120_000];

/** A preview never writes weather settings, planner state or the home cache. */
export function useSelectedForecast(database: SQLiteDatabase | undefined, selection: WeatherRegionCandidate | null) {
  const preview = useRef(new Map<string, RegionalWeatherCache>());
  const [result, setResult] = useState<{ regionId: string; cache: RegionalWeatherCache | null; loading: boolean; now: number }>();
  useFocusEffect(useCallback(() => {
    if (!selection) return;
    const { id, name } = selection;
    const location = municipalityWeatherLocation(selection, name);
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let midnight: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let attempts = 0;
    const supabase = supabaseWeatherUrl();
    const scheduleMidnight = () => {
      clearTimeout(midnight);
      const now = Date.now();
      midnight = setTimeout(() => {
        if (!active) return;
        setResult(value => value?.regionId === id ? { ...value, now: Date.now() } : value);
        scheduleMidnight();
        void refresh();
      }, japanWeatherDayStart(now) + 86_400_000 - now);
    };
    const refresh = async () => {
      clearTimeout(timer);
      if (!active || running || AppState.currentState === 'background' || AppState.currentState === 'inactive') return;
      running = true;
      try {
        const cached = preview.current.get(id) ?? (database ? await readRegionalWeatherInside(database, id).catch(() => null) : null);
        if (!active) return;
        const canDisplay = cached && Number.isFinite(weatherDisplaySources(cached, Date.now()).expires);
        if (canDisplay) {
          setResult({ regionId: id, cache: cached, loading: false, now: Date.now() });
          if (!supabase) return;
        } else {
          setResult({ regionId: id, cache: null, loading: true, now: Date.now() });
        }
        const remote = await provider.refresh(location, cached).catch(() => null);
        if (!active) return;
        const usable = remote && Number.isFinite(weatherDisplaySources(remote, Date.now()).expires) ? remote : null;
        if (usable) {
          preview.current.delete(id);
          preview.current.set(id, usable);
          if (preview.current.size > 8) preview.current.delete(preview.current.keys().next().value!);
        }
        const delay = usable || !(supabase || process.env.EXPO_PUBLIC_WEATHER_SELF_HOST_URL?.trim()) ? undefined : pendingRetryDelays[attempts++];
        setResult({ regionId: id, cache: usable, loading: delay !== undefined, now: Date.now() });
        if (delay !== undefined) timer = setTimeout(() => void refresh(), delay);
      } finally { running = false; }
    };
    void refresh();
    scheduleMidnight();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { active = false; clearTimeout(timer); clearTimeout(midnight); subscription.remove(); };
  }, [database, selection]));
  return result?.regionId === selection?.id && result
    ? result : { cache: null, loading: Boolean(selection), now: 0 };
}
