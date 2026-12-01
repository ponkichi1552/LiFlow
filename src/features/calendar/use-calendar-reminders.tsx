import { useCallback, useEffect, useState } from 'react';
import type { SQLiteDatabase } from 'expo-sqlite';
import { EMPTY_CALENDAR_REMINDERS, readCalendarReminders, subscribeCalendarReminders, type CalendarReminderSettings } from '../../platform/storage/calendar-reminders';

import { readWithDisplayRetry } from '../../platform/storage/planner-read-retry';

export function useCalendarReminders(database?: SQLiteDatabase, afterDisplay?: () => Promise<void>) {
  const [value, setValue] = useState<{ database: SQLiteDatabase; settings: CalendarReminderSettings } | null>(null);
  const [failure, setFailure] = useState<{ database: SQLiteDatabase; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => { setFailure(null); setAttempt(previous => previous + 1); }, []);
  useEffect(() => {
    if (!database) return;
    let cancel: (() => void) | undefined;
    let live = true;
    const read = () => {
      cancel?.();
      cancel = readWithDisplayRetry(() => readCalendarReminders(database),
        settings => { setValue({ database, settings }); setFailure(null); },
        () => setFailure({ database, message: '通知設定を読み込めませんでした。' }));
    };
    const stop = subscribeCalendarReminders(database, read);
    if (afterDisplay && !attempt) void afterDisplay().then(() => {
      if (live && !cancel) read();
    });
    else read();
    return () => { live = false; cancel?.(); stop(); };
  }, [database, afterDisplay, attempt]);
  const error = failure?.database === database ? failure?.message ?? null : null;
  return { settings: value?.database === database ? value?.settings ?? EMPTY_CALENDAR_REMINDERS : EMPTY_CALENDAR_REMINDERS,
    loading: Boolean(database && value?.database !== database && !error), error, retry };
}
