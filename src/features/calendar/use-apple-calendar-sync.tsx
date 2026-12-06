import { useCallback, useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import { createDemandWorker } from '../google-sync/demand-worker';
import { hasAppleLinks } from '../../platform/apple-calendar/storage';
import { subscribeLocalCalendar } from '../../platform/storage/calendar-events';
import { waitForInitialFrame } from '../planner/initial-display-gate';
export function useAppleCalendarSync(db: SQLiteDatabase, initialRead: () => Promise<void>) {
  const range = useRef<((from: string, through: string) => void) | null>(null);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    let live = true;
    let wake = true;
    let listener: { remove(): void } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const worker = createDemandWorker({
      active: () => live && AppState.currentState === 'active',
      run: async () => {
        await initialRead();
        await waitForInitialFrame();
        if (!live || AppState.currentState !== 'active') return false;
        if (!(await hasAppleLinks(db))) return false;
        const { appleCalendarRuntime, observeAppleCalendar } = await import('../../platform/apple-calendar/runtime');
        const runtime = appleCalendarRuntime(db);
        if (!runtime || !live) return false;
        if (!(await runtime.readControl()).selected.length) {
          listener?.remove();
          listener = undefined;
          return false;
        }
        listener ??= observeAppleCalendar(() => schedule(true));
        if (wake) {
          runtime.requestRecent();
          wake = false;
        }
        const result = await runtime.sync();
        return result.more ? { retryAt: Date.now() + 3_000 } : false;
      },
    });
    function schedule(recent: boolean) {
      wake ||= recent;
      clearTimeout(timer);
      timer = setTimeout(worker.request, 450);
    }
    range.current = (from, through) => {
      void hasAppleLinks(db)
        .then(async (enabled) => {
          if (!enabled || !live) return;
          const { appleCalendarRuntime } = await import('../../platform/apple-calendar/runtime');
          if (!live) return;
          appleCalendarRuntime(db)?.requestRange(from, through);
          schedule(false);
        })
        .catch(() => {});
    };
    schedule(true);
    const state = AppState.addEventListener('change', (s) => {
      if (s === 'active') schedule(true);
    });
    const stop = subscribeLocalCalendar(db, (change) => {
      if (change === 'events' || change === 'appleConnection') schedule(false);
    });
    return () => {
      range.current = null;
      live = false;
      worker.stop();
      clearTimeout(timer);
      listener?.remove();
      state.remove();
      stop();
    };
  }, [db, initialRead]);
  return useCallback((from: string, through: string) => range.current?.(from, through), []);
}
