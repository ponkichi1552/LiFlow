import { useSyncExternalStore } from 'react';
import Storage from 'expo-sqlite/kv-store';
import { createHideDayChoresStore } from './display-preference-store';

const store = createHideDayChoresStore(Storage);
export function useHideDayChores(binding = store) {
  return { value: useSyncExternalStore(binding.subscribe, binding.getSnapshot, binding.getSnapshot), select: binding.select };
}
