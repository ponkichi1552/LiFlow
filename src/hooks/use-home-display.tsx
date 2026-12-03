import { createContext, useContext, useSyncExternalStore } from 'react';
import Storage from 'expo-sqlite/kv-store';
import { createHomeBackgroundStore, createHomeDisplayStore } from '../features/planner/home-display-store';
let store: ReturnType<typeof createHomeDisplayStore> | undefined;
let backgroundStore: ReturnType<typeof createHomeBackgroundStore> | undefined;
export const HomeBackgroundStoreContext = createContext<ReturnType<typeof createHomeBackgroundStore> | null>(null);
const homeDisplayStore = () => store ??= createHomeDisplayStore(Storage);
const ignore = () => {};
const noChanges = () => ignore;
const defaultOrder = { order: 'heavy' as const, error: null };
const defaultWeather = { mode: 'off' as const, error: null };
const readDefaultOrder = () => defaultOrder;
const readDefaultWeather = () => defaultWeather;
const readDefaultBackground = () => 'standard' as const;
export function useHomeDisplay(enabled = true) {
  const binding = enabled ? homeDisplayStore() : undefined;
  const read = binding?.getSnapshot ?? readDefaultOrder;
  return { ...useSyncExternalStore(binding?.subscribe ?? noChanges, read, read), toggle: binding?.toggle ?? ignore };
}
export function useHomeWeatherDisplay(enabled = true) {
  const binding = enabled ? homeDisplayStore() : undefined;
  const read = binding?.weatherSnapshot ?? readDefaultWeather;
  return { ...useSyncExternalStore(binding?.subscribeWeather ?? noChanges, read, read), setMode: binding?.setWeather ?? (() => false) };
}
export const homeWeatherDisplayEnabled = () => homeDisplayStore().weatherSnapshot().mode !== 'off';

export function useHomeBackground(enabled = true) {
  const context = useContext(HomeBackgroundStoreContext);
  const binding = enabled ? context ?? (backgroundStore ??= createHomeBackgroundStore(Storage)) : undefined;
  const read = binding?.getSnapshot ?? readDefaultBackground;
  return { value: useSyncExternalStore(binding?.subscribe ?? noChanges, read, read), set: binding?.set ?? ignore };
}
