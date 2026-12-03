type DisplayStorage = { getItemSync(key: string): string | null; setItemSync(key: string, value: string): void };

export const CALENDAR_TITLE_SHORTENING_KEY = 'liflow.calendar-title-shortening.v1';
export const HIDE_DAY_CHORES_KEY = 'liflow.calendar-hide-day-chores.v1';

export const createCalendarTitleDisplayStore = (storage: DisplayStorage) =>
  createBooleanPreference(storage, CALENDAR_TITLE_SHORTENING_KEY, true);
export const createHideDayChoresStore = (storage: DisplayStorage) =>
  createBooleanPreference(storage, HIDE_DAY_CHORES_KEY, false);

/** This device's display/export preference never writes calendar records or requests a sync. */
function createBooleanPreference(storage: DisplayStorage, key: string, defaultValue: boolean) {
  let value = defaultValue;
  let initialized = false;
  const listeners = new Set<() => void>();
  const read = () => {
    if (!initialized) {
      initialized = true;
      try {
        const saved = storage.getItemSync(key);
        if (saved === 'true' || saved === 'false') value = saved === 'true';
      }
      catch { /* An unavailable preference must not prevent opening the calendar. */ }
    }
    return value;
  };
  return {
    getSnapshot: read,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    select(next: boolean) {
      if (typeof next !== 'boolean') throw new Error('カレンダーの表示設定を確認してください。');
      if (read() === next) return;
      storage.setItemSync(key, String(next));
      value = next;
      for (const listener of listeners) listener();
    },
  };
}
