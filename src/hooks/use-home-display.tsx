import { useSyncExternalStore } from 'react';
import Storage from 'expo-sqlite/kv-store';
import { createHomeDisplayStore } from '../features/planner/home-display-store';
let store: ReturnType<typeof createHomeDisplayStore> | undefined;
const homeDisplayStore = () => store ??= createHomeDisplayStore(Storage);
export function useHomeDisplay() {
  const binding = homeDisplayStore();
  return { ...useSyncExternalStore(binding.subscribe, binding.getSnapshot, binding.getSnapshot), toggle: binding.toggle };
}
export function useHomeWeatherDisplay() {
  const binding = homeDisplayStore();
  return { ...useSyncExternalStore(binding.subscribeWeather, binding.weatherSnapshot, binding.weatherSnapshot), setMode: binding.setWeather };
}
export const homeWeatherDisplayEnabled = () => homeDisplayStore().weatherSnapshot().mode !== 'off';
