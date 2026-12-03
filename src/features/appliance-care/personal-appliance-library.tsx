import { useFocusEffect } from 'expo-router';
import { useSQLiteContext, type SQLiteDatabase } from 'expo-sqlite';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { WorkspaceContext } from '@/contexts/workspace-context';
import { isCurrentManualViewer } from '@/platform/appliance-care/manual-viewer-access';
import { readPersonalApplianceLibrary } from '@/platform/storage/personal-appliance-library';
import { readWithDisplayRetry } from '@/platform/storage/planner-read-retry';
import type { ApplianceLibraryItem } from './appliance-library';
import { subscribeApplianceLibraryChanges } from './library-changes';

type LibraryState = { items?: ApplianceLibraryItem[]; failed?: boolean };
export type PersonalApplianceLibrary = LibraryState & { refresh(): void };
const libraryContext = createContext<PersonalApplianceLibrary | null>(null);

export function PersonalApplianceLibraryProvider({ children }: { children: ReactNode }) {
  const database = useSQLiteContext();
  const userId = useContext(WorkspaceContext)?.userId ?? null;
  const viewer = isCurrentManualViewer(userId) ? userId : null;
  const scope = useMemo(() => ({ database, viewer }), [database, viewer]);
  const [loaded, setLoaded] = useState<{ database: SQLiteDatabase; viewer: string | null; value: LibraryState }>();
  const trigger = useRef<((replace: boolean) => void) | null>(null);
  const refresh = useCallback(() => trigger.current?.(false), []);
  useEffect(() => {
    let cancel: (() => void) | undefined;
    const load = (replace = false) => {
      if (AppState.currentState === 'inactive' || AppState.currentState === 'background' || (cancel && !replace)) return;
      cancel?.();
      cancel = readWithDisplayRetry(
        () => readPersonalApplianceLibrary(scope.database, scope.viewer),
        items => {
          cancel = undefined;
          if (isCurrentManualViewer(scope.viewer)) setLoaded({ ...scope, value: { items } });
        },
        () => {
          cancel = undefined;
          if (isCurrentManualViewer(scope.viewer)) setLoaded(previous => ({ ...scope,
            value: { items: previous?.database === scope.database && previous?.viewer === scope.viewer ? previous.value.items : undefined, failed: true } }));
        },
      );
    };
    trigger.current = load;
    const stopChanges = subscribeApplianceLibraryChanges(() => load(true));
    const lifecycle = AppState.addEventListener('change', state => {
      if (state === 'active') load(true);
      else { cancel?.(); cancel = undefined; }
    });
    load();
    return () => { trigger.current = null; cancel?.(); stopChanges(); lifecycle.remove(); };
  }, [scope]);
  const current = loaded && loaded.database === database && loaded.viewer === viewer ? loaded.value : undefined;
  const value = useMemo(() => ({ ...current, refresh }), [current, refresh]);
  return <libraryContext.Provider value={value}>{children}</libraryContext.Provider>;
}

export function usePersonalApplianceLibrary(enabled = true) {
  const library = useContext(libraryContext);
  const refresh = library?.refresh;
  useFocusEffect(useCallback(() => { if (enabled) refresh?.(); }, [enabled, refresh]));
  return library;
}
