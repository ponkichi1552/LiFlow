import type { LoadOrder } from '../../domain/scheduling/task-priority';
import { retryPlannerDisplayRead } from '../../platform/storage/planner-read-retry.ts';
export const HOME_LOAD_ORDER_KEY = 'liflow.home.load-order.v1';
export const HOME_WEATHER_KEY = 'liflow.home.show-weather.v1';
export type HomeWeatherMode = 'off' | 'today' | 'week';
export const HOME_BACKGROUND_KEY = 'liflow.home.background.v1';
export const HOME_BACKGROUND_OPTIONS = [
  { id: 'standard', label: '標準' }, { id: 'sky', label: '空色' },
  { id: 'leaf', label: '若葉' }, { id: 'sakura', label: '桜色' }, { id: 'wisteria', label: '藤色' },
  { id: 'weather', label: '天気に合わせる' },
] as const;
export type HomeBackground = (typeof HOME_BACKGROUND_OPTIONS)[number]['id'];
type DisplayStorage = { getItemSync(key: string): string | null; setItemSync(key: string, value: string): void };

/** Device-only presentation preference; never writes a household or sync operation. */
export function createHomeDisplayStore(storage: DisplayStorage) {
  let state: { order: LoadOrder; error: string | null } = { order: 'heavy', error: null };
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) try { listener(); } catch { /* A display observer cannot invalidate the preference. */ }
  };
  const readOrder = () => {
    const order = storage.getItemSync(HOME_LOAD_ORDER_KEY) === 'light' ? 'light' : 'heavy';
    if (order !== state.order) { state = { ...state, order }; notify(); }
  };
  let stopRead: (() => void) | undefined;
  try { readOrder(); }
  catch {
    stopRead = retryPlannerDisplayRead(async () => {
      if (stopRead) readOrder();
      return true;
    }, () => { stopRead = undefined; });
  }
  let weather: { mode: HomeWeatherMode; error: string | null } = { mode: 'off', error: null };
  const weatherListeners = new Set<() => void>();
  const notifyWeather = () => {
    for (const listener of weatherListeners) try { listener(); } catch { /* A display observer cannot invalidate the preference. */ }
  };
  const readWeather = () => {
    const saved = storage.getItemSync(HOME_WEATHER_KEY);
    const mode = saved === '1' ? 'today' : saved === 'week' ? 'week' : 'off';
    if (mode !== weather.mode) { weather = { ...weather, mode }; notifyWeather(); }
  };
  let stopWeatherRead: (() => void) | undefined;
  try { readWeather(); }
  catch {
    stopWeatherRead = retryPlannerDisplayRead(async () => {
      if (stopWeatherRead) readWeather();
      return true;
    }, () => { stopWeatherRead = undefined; });
  }
  return {
    getSnapshot: () => state,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    toggle() {
      stopRead?.(); stopRead = undefined;
      const order = state.order === 'heavy' ? 'light' : 'heavy';
      try { storage.setItemSync(HOME_LOAD_ORDER_KEY, order); state = { order, error: null }; }
      catch { state = { ...state, error: '表示順を保存できませんでした。' }; }
      notify();
    },
    weatherSnapshot: () => weather,
    subscribeWeather(fn: () => void) {
      weatherListeners.add(fn);
      return () => { weatherListeners.delete(fn); };
    },
    setWeather(mode: HomeWeatherMode) {
      stopWeatherRead?.(); stopWeatherRead = undefined;
      try {
        storage.setItemSync(HOME_WEATHER_KEY, mode === 'today' ? '1' : mode === 'week' ? 'week' : '0');
        weather = { mode, error: null };
      }
      catch { weather = { ...weather, error: '天気予報の表示設定を保存できませんでした。' }; }
      notifyWeather();
      return weather.error === null;
    },
  };
}

export function createHomeBackgroundStore(storage: DisplayStorage) {
  let value: HomeBackground = 'standard';
  const listeners = new Set<() => void>();
  const publish = (next: HomeBackground) => {
    if (value === next) return;
    value = next;
    for (const listener of listeners) try { listener(); } catch { /* A display observer cannot invalidate the preference. */ }
  };
  const read = () => {
    const saved = storage.getItemSync(HOME_BACKGROUND_KEY);
    publish(HOME_BACKGROUND_OPTIONS.find(option => option.id === saved)?.id ?? 'standard');
  };
  let stopRead: (() => void) | undefined;
  try { read(); }
  catch {
    stopRead = retryPlannerDisplayRead(async () => {
      if (stopRead) read();
      return true;
    }, () => { stopRead = undefined; });
  }
  return {
    getSnapshot: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(next: HomeBackground) {
      if (value === next && !stopRead) return;
      storage.setItemSync(HOME_BACKGROUND_KEY, next);
      stopRead?.(); stopRead = undefined;
      publish(next);
    },
  };
}
