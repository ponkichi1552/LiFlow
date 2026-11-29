import type { LoadOrder } from '../../domain/scheduling/task-priority';
export const HOME_LOAD_ORDER_KEY = 'liflow.home.load-order.v1';
export const HOME_WEATHER_KEY = 'liflow.home.show-weather.v1';
export type HomeWeatherMode = 'off' | 'today' | 'week';

/** Device-only presentation preference; never writes a household or sync operation. */
export function createHomeDisplayStore(storage: { getItemSync(key: string): string | null; setItemSync(key: string, value: string): void }) {
  let state: { order: LoadOrder; error: string | null } = { order: 'heavy', error: null };
  try { if (storage.getItemSync(HOME_LOAD_ORDER_KEY) === 'light') state.order = 'light'; }
  catch { state.error = '表示順を読み込めませんでした。重い順で表示しています。'; }
  const listeners = new Set<() => void>();
  let weather: { mode: HomeWeatherMode; error: string | null } = { mode: 'off', error: null };
  const weatherListeners = new Set<() => void>();
  try {
    const saved = storage.getItemSync(HOME_WEATHER_KEY);
    weather.mode = saved === '1' ? 'today' : saved === 'week' ? 'week' : 'off';
  }
  catch { weather.error = '天気予報の表示設定を読み込めませんでした。'; }
  return {
    getSnapshot: () => state,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    toggle() {
      const order = state.order === 'heavy' ? 'light' : 'heavy';
      try { storage.setItemSync(HOME_LOAD_ORDER_KEY, order); state = { order, error: null }; }
      catch { state = { ...state, error: '表示順を保存できませんでした。もう一度お試しください。' }; }
      for (const listener of listeners) try { listener(); } catch { /* Display observers cannot invalidate a saved preference. */ }
    },
    weatherSnapshot: () => weather,
    subscribeWeather(fn: () => void) { weatherListeners.add(fn); return () => { weatherListeners.delete(fn); }; },
    setWeather(mode: HomeWeatherMode) {
      try { storage.setItemSync(HOME_WEATHER_KEY, mode === 'today' ? '1' : mode === 'week' ? 'week' : '0'); weather = { mode, error: null }; }
      catch { weather = { ...weather, error: '天気予報の表示設定を保存できませんでした。' }; }
      for (const listener of weatherListeners) try { listener(); } catch { /* Observers cannot invalidate a saved preference. */ }
      return weather.error === null;
    },
  };
}
