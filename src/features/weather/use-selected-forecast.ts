import { useFocusEffect } from 'expo-router';
import type { SQLiteDatabase } from 'expo-sqlite';
import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { peekRegionalWeather, publishRegionalWeatherCache, readRegionalWeatherForDisplay, readRegionalWeatherInside, saveRegionalWeatherInside } from '../../platform/storage/regional-weather';
import { mergeRegionalWeather, MetServerForecastProvider, weatherDisplaySources, supabaseWeatherUrl, type RegionalWeatherCache } from './met-server-provider';
import { municipalityById, municipalityWeatherLocation, type WeatherRegionCandidate } from './municipality-search';
import { japanWeatherDayStart } from '../../../server/appliance-care-api/src/weather/forecast-details.mjs';

const provider = new MetServerForecastProvider();
const pendingRetryDelays = [60_000, 120_000];

/** Store public forecasts for the selected home region. Other regions are previewed in memory only. */
export function useSelectedForecast(database: SQLiteDatabase | undefined, selection: WeatherRegionCandidate | null, persist = false) {
  const preview = useRef(new Map<string, RegionalWeatherCache>());
  const [result, setResult] = useState<{ regionId: string; cache: RegionalWeatherCache | null; loading: boolean; now: number }>();
  const selectedId = selection?.id;
  useFocusEffect(useCallback(() => {
    const candidate = municipalityById(selectedId);
    if (!candidate) return;
    const { id, name } = candidate;
    const location = municipalityWeatherLocation(candidate, name);
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let boundary: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let attempts = 0;
    const supabase = supabaseWeatherUrl();
    const scheduleBoundary = (expires = Infinity) => {
      clearTimeout(boundary);
      const now = Date.now();
      const next = Math.min(expires, japanWeatherDayStart(now) + 86_400_000);
      boundary = setTimeout(() => {
        if (!active) return;
        setResult(value => value?.regionId === id ? { ...value, now: Date.now() } : value);
        scheduleBoundary();
        void refresh();
      }, Math.max(1, next - now));
    };
    const refresh = async () => {
      clearTimeout(timer);
      if (!active || running || AppState.currentState === 'background' || AppState.currentState === 'inactive') return;
      running = true;
      try {
        const cached = persist && database
          ? await readRegionalWeatherForDisplay(database, id).catch(() => preview.current.get(id) ?? null)
          : preview.current.get(id) ?? (database ? await readRegionalWeatherInside(database, id).catch(() => null) : null);
        if (!active) return;
        const expires = cached ? weatherDisplaySources(cached, Date.now()).expires : Infinity;
        if (Number.isFinite(expires)) {
          scheduleBoundary(expires);
          setResult({ regionId: id, cache: cached, loading: false, now: Date.now() });
          if (!supabase) return;
        } else {
          setResult({ regionId: id, cache: null, loading: true, now: Date.now() });
        }
        const remote = await provider.refresh(location, cached, true).catch(() => null);
        if (!active) return;
        const receivedAt = Date.now();
        const latest = persist && database && supabase ? peekRegionalWeather(database, id) ?? cached : cached;
        const candidateCache = latest && latest !== cached && remote
          ? mergeRegionalWeather(remote, latest, receivedAt) : remote ?? latest;
        const sources = candidateCache && weatherDisplaySources(candidateCache, receivedAt);
        const usable = sources && Number.isFinite(sources.expires) ? candidateCache : null;
        scheduleBoundary(sources?.expires);
        if (usable) {
          preview.current.delete(id);
          preview.current.set(id, usable);
          if (preview.current.size > 8) preview.current.delete(preview.current.keys().next().value!);
        }
        if (usable && usable.revision !== latest?.revision && persist && database && sources?.openMeteoDetails) {
          void saveRegionalWeatherInside(database, usable).then(saved => {
            if (saved) publishRegionalWeatherCache(database, usable);
          }).catch(() => {});
        }
        const sourceMissing = usable && supabase && !sources?.openMeteoDetails;
        const shouldRetry = !usable || sourceMissing;
        if (!shouldRetry) attempts = 0;
        const configured = supabase || process.env.EXPO_PUBLIC_WEATHER_SELF_HOST_URL?.trim();
        const delay = configured && shouldRetry ? pendingRetryDelays[attempts++] : undefined;
        setResult({ regionId: id, cache: usable, loading: !usable && delay !== undefined, now: receivedAt });
        if (delay !== undefined) timer = setTimeout(() => void refresh(), delay);
      } finally { running = false; }
    };
    scheduleBoundary();
    void refresh();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => {
      active = false;
      clearTimeout(timer);
      clearTimeout(boundary);
      subscription.remove();
    };
  }, [database, selectedId, persist]));
  return result?.regionId === selection?.id && result
    ? result : { cache: null, loading: Boolean(selection), now: 0 };
}
