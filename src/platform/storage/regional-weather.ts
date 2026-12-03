import type { SQLiteDatabase } from 'expo-sqlite';
import { isRegionalWeatherCache } from '../../features/weather/met-server-provider.ts';
import type { RegionalWeatherCache } from '../../features/weather/met-server-provider';

const cacheListeners = new WeakMap<SQLiteDatabase, Set<(value: RegionalWeatherCache) => void>>();

// A single home region per connection is enough to carry its committed forecast across screens.
// Keep transaction reads separate: they must always observe the transaction's own database state.
interface DisplayEntry {
  regionId: string;
  value: RegionalWeatherCache | null;
  reading?: Promise<RegionalWeatherCache | null>;
}
const displayed = new WeakMap<SQLiteDatabase, DisplayEntry>();
function displayEntry(database: SQLiteDatabase, regionId: string) {
  const current = displayed.get(database);
  if (current?.regionId === regionId) return current;
  const next: DisplayEntry = { regionId, value: null };
  displayed.set(database, next);
  return next;
}
export function peekRegionalWeather(database?: SQLiteDatabase, regionId?: string) {
  const entry = database && displayed.get(database);
  return entry && entry.regionId === regionId ? entry.value : null;
}
export function readRegionalWeatherForDisplay(database: SQLiteDatabase, regionId: string) {
  const entry = displayEntry(database, regionId);
  if (entry.reading) return entry.reading;
  const previous = entry.value;
  entry.reading = readRegionalWeatherInside(database, regionId).then(value => {
    // A commit received during the read owns the newer display.
    if (entry.value === previous && (previous?.revision !== value?.revision || previous?.checkedAt !== value?.checkedAt)) {
      entry.value = value;
    }
    return entry.value;
  }).finally(() => { entry.reading = undefined; });
  return entry.reading;
}

export function subscribeRegionalWeatherCache(database: SQLiteDatabase, listener: (value: RegionalWeatherCache) => void) {
  let listeners = cacheListeners.get(database);
  if (!listeners) cacheListeners.set(database, listeners = new Set());
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function publishRegionalWeatherCache(database: SQLiteDatabase, value: RegionalWeatherCache) {
  displayEntry(database, value.regionId).value = value;
  for (const listener of cacheListeners.get(database) ?? []) {
    try { listener(value); } catch { /* Display failures cannot invalidate a cache write. */ }
  }
}

/** Disposable public forecast data only. No user coordinates, history or tokens. */
export async function readRegionalWeatherInside(database: SQLiteDatabase, regionId: string | null | undefined): Promise<RegionalWeatherCache | null> {
  if (!regionId) return null;
  const row = await database.getFirstAsync<{ cache_json: string }>('SELECT cache_json FROM private_weather_cache WHERE region_id=?', regionId);
  if (!row) return null;
  try {
    const value: unknown = JSON.parse(row.cache_json);
    return isRegionalWeatherCache(value, regionId) ? value : null;
  }
  catch { return null; }
}
export async function saveRegionalWeatherInside(database: SQLiteDatabase, value: RegionalWeatherCache): Promise<boolean> {
  if (!isRegionalWeatherCache(value, value.regionId)) throw new Error('天気の応答を確認できませんでした。');
  const prior = await readRegionalWeatherInside(database, value.regionId);
  if (prior?.revision === value.revision) return false;
  const priorJma = Math.max(prior?.jma?.short?.issued ?? 0, prior?.jma?.weekly?.issued ?? 0);
  const nextJma = Math.max(value.jma?.short?.issued ?? 0, value.jma?.weekly?.issued ?? 0);
  if (prior && Date.parse(prior.checkedAt) > Date.parse(value.checkedAt) && priorJma >= nextJma && prior.metAvailable !== false) return false;
  await database.runAsync(`INSERT INTO private_weather_cache(region_id,revision,cache_json) VALUES(?,?,?)
    ON CONFLICT(region_id) DO UPDATE SET revision=excluded.revision,cache_json=excluded.cache_json`, value.regionId, value.revision, JSON.stringify(value));
  return true;
}
