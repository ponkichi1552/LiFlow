import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { router, useIsFocused } from 'expo-router';
import { AppState } from 'react-native';

import { SettingsHeader } from '@/features/settings/settings-navigation';
import { PlannerLoadState } from '@/components/planner-load-state';
import { usePlannerData } from '@/hooks/use-planner-data';
import { WorkspaceContext } from '@/contexts/workspace-context';
import { deleteWeeklyWasteSchedule, readWasteScheduleSettings, restoreDeletedWasteSchedule, saveWeeklyWasteSchedule, setWasteOccurrenceHidden } from '@/platform/storage/repository';
import { sharedRepositoryAdapter } from '@/platform/storage/shared-repository-adapter';
import { retryPlannerDisplayRead } from '@/platform/storage/planner-read-retry';
import { sharedLocalDate } from '@/features/sharing/group-clock';
import { WasteSettingsContent } from '@/features/waste/waste-settings-content';

export default function WasteScreen() {
  const { snapshot: planner, error: plannerError, refresh: refreshPlanner, readError, database } = usePlannerData();
  const userId = useContext(WorkspaceContext)?.userId;
  const focused = useIsFocused();
  const [retryCount, setRetryCount] = useState(0);
  const readSequence = useRef(0);
  const [localRead, setLocalRead] = useState<{ database: typeof database; userId: typeof userId; value?: Awaited<ReturnType<typeof readWasteScheduleSettings>>; failed?: boolean }>();
  const referenceDate = planner?.today;
  const readLocal = useCallback(async (signal?: AbortSignal) => {
    if (signal?.aborted) return;
    const request = ++readSequence.current;
    const isCurrent = () => !signal?.aborted && readSequence.current === request;
    try {
      let date = referenceDate;
      if (!date && userId) {
        // Only the owner's local clock matters here. Their shared plan and
        // calendar availability should never hold up the collection list.
        const preferences = await import('@/platform/sharing/private-calendar-secrets')
          .then(({ nativePrivatePlannerPreferences }) => nativePrivatePlannerPreferences(userId).read()).catch(() => null);
        if (preferences?.ownerUserId === userId) date = sharedLocalDate(new Date(), preferences.timeZone);
      }
      if (!isCurrent()) return;
      const value = await readWasteScheduleSettings(database, date);
      if (isCurrent()) setLocalRead({ database, userId, value });
      return true;
    } catch {
      if (isCurrent()) return false;
    }
  }, [database, referenceDate, userId]);
  const localDatabase = !sharedRepositoryAdapter(database);
  const needsLocalRead = localDatabase && (!planner || Boolean(plannerError));
  useEffect(() => {
    if (!needsLocalRead || !focused) return;
    let controller: AbortController | undefined;
    let cancelRetry: (() => void) | undefined;
    const stop = () => { controller?.abort(); cancelRetry?.(); };
    const start = () => {
      stop();
      controller = new AbortController();
      const { signal } = controller;
      setLocalRead(current => current?.database === database && current.userId === userId && current.failed ? { ...current, failed: false } : current);
      const read = async () => !signal.aborted && await readLocal(signal) !== false;
      void Promise.resolve().then(read).then(recovered => {
        if (!recovered && !signal.aborted) cancelRetry = retryPlannerDisplayRead(read, recoveredLater => {
          if (recoveredLater || signal.aborted) return;
          setLocalRead(current => ({ database, userId, value: current?.database === database && current.userId === userId ? current.value : undefined, failed: true }));
        });
      });
    };
    if (AppState.currentState !== 'inactive' && AppState.currentState !== 'background') start();
    const appState = AppState.addEventListener('change', state => { if (state === 'active') start(); else stop(); });
    return () => { appState.remove(); stop(); };
  }, [needsLocalRead, focused, readLocal, database, userId, retryCount]);
  const local = localRead?.database === database && localRead.userId === userId ? localRead : undefined;
  const snapshot = (needsLocalRead ? local?.value : undefined) ?? planner;
  const refresh = async () => {
    if (!needsLocalRead) {
      await refreshPlanner();
      // The controller retains its last snapshot on failure and resolves the refresh.
      if (readError()) throw new Error('収集日を読み込めませんでした。');
      return;
    }
    if (await readLocal() === false) throw new Error('収集日を読み込めませんでした。');
    void refreshPlanner().catch(() => {});
  };
  const header = <SettingsHeader title="ゴミ収集日" onBack={() => router.back()} />;
  if (!snapshot) return <PlannerLoadState header={header} message="曜日設定を読み込んでいます。"
    error={localDatabase ? local?.failed ? '収集日を読み込めませんでした。' : null : plannerError}
    retry={localDatabase ? async () => setRetryCount(count => count + 1) : refreshPlanner} />;

  return <WasteSettingsContent snapshot={snapshot} header={header} refresh={refresh}
    saveSchedule={(schedule, editing) => saveWeeklyWasteSchedule(database, schedule, editing)}
    deleteSchedule={async id => {
      const receipt = await deleteWeeklyWasteSchedule(database, id);
      return receipt ? { label: receipt.label, action: () => restoreDeletedWasteSchedule(database, receipt.token) } : null;
    }}
    setHidden={(id, date, hidden) => setWasteOccurrenceHidden(database, id, date, hidden)} />;
}
