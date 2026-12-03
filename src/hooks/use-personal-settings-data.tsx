import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { SQLiteDatabase } from 'expo-sqlite';
import { usePlannerData } from './use-planner-data';
import { createPlannerRefreshController } from '../features/planner/refresh-controller';
import { waitForInitialFrame } from '../features/planner/initial-display-gate';
import { readPersonalSettingsView } from '../platform/storage/personal-settings-view';
import type { PersonalSettingsView } from '../platform/storage/personal-settings-view';
import type { PlannerSnapshot } from '../platform/storage/repository';

const choreStores = new WeakMap<SQLiteDatabase, ReturnType<typeof settingsStore>>();
const householdStores = new WeakMap<SQLiteDatabase, ReturnType<typeof settingsStore>>();
function settingsStore(database: SQLiteDatabase, includeChores: boolean) {
  let previous: PersonalSettingsView | undefined, signature: string | undefined;
  let observedRoot: PlannerSnapshot | null | undefined;
  let observers = 0;
  let needsRefresh = false;
  const controller = createPlannerRefreshController<PersonalSettingsView>({
    load: async () => {
      const value = await readPersonalSettingsView(database, includeChores); const next = JSON.stringify(value);
      if (next !== signature) { previous = value; signature = next; }
      return { snapshot: previous!, canPublishWidget: false };
    },
    weather: async () => null, publish() {},
  });
  return {
    controller,
    observe(snapshot: PlannerSnapshot | null) {
      observers++;
      if (needsRefresh || observedRoot !== snapshot) {
        observedRoot = snapshot;
        needsRefresh = false;
        void controller.refresh();
      }
      return () => { observers--; };
    },
    invalidate() {
      if (observers) void controller.refresh();
      else needsRefresh = true;
    },
  };
}

/** A settings page never needs to wait for the full adaptive/shared plan. */
export function usePersonalSettingsData({ includeChores = true, enabled = true }: { includeChores?: boolean; enabled?: boolean } = {}) {
  const { database, snapshot: plannerSnapshot, refresh: refreshPlanner } = usePlannerData({ personal: true });
  const store = useMemo(() => {
    const stores = includeChores ? choreStores : householdStores;
    let value = stores.get(database);
    if (!value) { value = settingsStore(database, includeChores); stores.set(database, value); }
    return value;
  }, [database, includeChores]);
  const { controller } = store;
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  useEffect(() => { if (enabled) return store.observe(plannerSnapshot); }, [store, plannerSnapshot, enabled]);
  const cached = useMemo<PersonalSettingsView | null>(() => enabled && plannerSnapshot ? {
    settings: plannerSnapshot.settings, chores: includeChores ? plannerSnapshot.chores : [], today: plannerSnapshot.today, timeZone: plannerSnapshot.timeZone,
  } : null, [includeChores, plannerSnapshot, enabled]);
  const refresh = useCallback(async (options?: { waitForWeather?: boolean; force?: boolean; settingsOnly?: boolean }) => {
    // A committed edit can affect both views. Visible siblings update in the
    // background. Inactive views read the change the next time they open.
    const sibling = (includeChores ? householdStores : choreStores).get(database);
    sibling?.invalidate();
    await controller.refresh();
    if (options?.settingsOnly) return;
    const background = waitForInitialFrame().then(() => refreshPlanner(options));
    if (options?.waitForWeather) await background; else void background.catch(() => undefined);
  }, [controller, database, includeChores, refreshPlanner]);
  const readError = useCallback(() => controller.getSnapshot().error, [controller]);
  const snapshot = useMemo(() => enabled && state.snapshot ? { ...state.snapshot, today: cached?.today, timeZone: cached?.timeZone } : cached, [enabled, state.snapshot, cached]);
  const readSnapshot = useCallback(() => enabled ? controller.getSnapshot().snapshot ?? cached : null, [enabled, controller, cached]);
  const weatherOutcome = snapshot?.settings.weatherLocation && JSON.stringify(snapshot.settings.weatherLocation) === JSON.stringify(plannerSnapshot?.settings.weatherLocation)
    ? plannerSnapshot?.weatherOutcome : undefined;
  return { ...state, snapshot, database, refresh, readError, readSnapshot, weatherOutcome };
}
