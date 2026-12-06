import type { SQLiteDatabase } from 'expo-sqlite';
import { googleCalendarOwner } from '../storage/google-calendar-owner';
import { getAppleCalendarGateway } from './binding';
import { createAppleCalendarSync } from './sync';
const runtimes = new WeakMap<SQLiteDatabase, ReturnType<typeof createAppleCalendarSync>>();
export function appleCalendarRuntime(db: SQLiteDatabase) {
  const module = getAppleCalendarGateway();
  if (!module) return null;
  let sync = runtimes.get(db);
  if (!sync) {
    sync = createAppleCalendarSync(db, module, async () => (await googleCalendarOwner()).uid ?? 'local');
    runtimes.set(db, sync);
  }
  return sync;
}
export const observeAppleCalendar = (listener: () => void) => getAppleCalendarGateway()?.addListener('onStoreChange', listener);
