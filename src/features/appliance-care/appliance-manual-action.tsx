import { useFocusEffect, useIsFocused } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Text, View, useColorScheme } from 'react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import { SettingsAction } from '../../components/settings-controls';
import { AppButton, typography } from '../../components/planner-ui';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { hasScopedApplianceManual } from '../../platform/storage/appliance-manuals';
import { readWithDisplayRetry } from '../../platform/storage/planner-read-retry';
import type { ManualReadScope } from '../../platform/storage/appliance-access';
import { isCurrentManualViewer } from '../../platform/appliance-care/manual-viewer-access';
import { prepareManualPage, showManualPdf, type ManualPagePreviewFile } from '../../platform/appliance-care/manual-viewer';
import { subscribeApplianceLibraryChanges } from './library-changes';
import { ManualPagePreview } from './manual-page-preview';
import { openSavedManual } from './open-saved-manual';

export type ApplianceManualAccess = {
  database: SQLiteDatabase; digest: string; label: string; accessKey: string; readScope: ManualReadScope; disabled?: boolean;
};
type ManualActionScope = Pick<ApplianceManualAccess, 'database' | 'digest' | 'accessKey'> & { readScope: ManualReadScope } & { page?: number };

function useStableReadScope(input?: ManualReadScope): ManualReadScope | undefined {
  const { kind, id, owner } = input ?? {};
  const groupId = input?.kind === 'shared' ? input.groupId : undefined;
  return useMemo(() => {
    if (!id) return;
    if (kind === 'appliance') return { kind, id, owner: owner ?? null };
    if (!owner) return;
    if (kind === 'analysis') return { kind, id, owner };
    if (kind === 'shared' && groupId) return { kind, id, owner, groupId };
  }, [groupId, id, kind, owner]);
}

export function useLocalManualPages(manual: ApplianceManualAccess | undefined) {
  const { database, digest, accessKey } = manual ?? {};
  const scope = useStableReadScope(manual?.readScope);
  const [available, setAvailable] = useState<ManualActionScope | null>(null);
  const isFocused = useIsFocused();
  useEffect(() => {
    if (!isFocused || !database || !digest || !accessKey || !scope) return;
    let cancel: (() => void) | undefined;
    const refresh = () => {
      cancel?.();
      cancel = readWithDisplayRetry(
        () => hasScopedApplianceManual(database, digest, scope),
        present => setAvailable(present && isCurrentManualViewer(scope.owner) ? { database, digest, accessKey, readScope: scope } : null),
        () => { /* Keep the last known availability for this scope. Opening always rechecks access. */ },
      );
    };
    refresh();
    const unsubscribe = subscribeApplianceLibraryChanges(refresh);
    return () => { cancel?.(); unsubscribe(); };
  }, [accessKey, database, digest, isFocused, scope]);
  return available?.database === database && available?.digest === digest && available?.accessKey === accessKey && available?.readScope === scope ? manual : undefined;
}

export function ApplianceManualAction({ database, digest, label, accessKey, readScope, disabled = false, page, shortPageLabel = false }:
  ApplianceManualAccess & { page?: number; shortPageLabel?: boolean }) {
  const scope = useStableReadScope(readScope);
  const colors = plannerColorsForScheme(useColorScheme());
  const [status, setStatus] = useState<(ManualActionScope & { busy: boolean; error: string | null }) | null>(null);
  const visibleStatus = status?.database === database && status.digest === digest && status.accessKey === accessKey && status.readScope === scope && status.page === page ? status : null;
  const busy = visibleStatus?.busy ?? false; const error = visibleStatus?.error;
  const current = useRef<ManualActionScope | null>(null);
  const allowed = useRef(false);
  const focused = useRef(false);
  const pending = useRef<symbol | null>(null);
  const image = useRef<ManualPagePreviewFile | null>(null);
  const [preview, setPreview] = useState<{ file: ManualPagePreviewFile; scope: ManualActionScope } | null>(null);
  const closePreview = useCallback(() => {
    image.current?.close();
    image.current = null;
    setPreview(null);
  }, []);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    setStatus(before => before?.busy ? { ...before, busy: false } : before);
    return () => { focused.current = false; pending.current = null; closePreview(); };
  }, [closePreview]));
  useLayoutEffect(() => {
    current.current = scope ? { database, digest, accessKey, readScope: scope, page } : null;
    pending.current = null;
    return () => { current.current = null; pending.current = null; closePreview(); };
  }, [database, digest, accessKey, scope, page, closePreview]);
  useLayoutEffect(() => { allowed.current = !disabled; }, [disabled]);
  const open = async (wholePdf = false) => {
    const capture = current.current;
    if (!capture || !scope || !allowed.current || !focused.current || pending.current || image.current) return;
    if (capture.database !== database || capture.digest !== digest || capture.accessKey !== accessKey
      || capture.readScope !== scope || capture.page !== page) return;
    const token = Symbol();
    pending.current = token;
    setStatus({ ...capture, busy: true, error: null });
    const isCurrent = () => pending.current === token && current.current?.database === capture.database
      && current.current.digest === capture.digest && current.current.accessKey === capture.accessKey && current.current.readScope === capture.readScope && current.current.page === capture.page
      && allowed.current && focused.current && isCurrentManualViewer(scope.owner);
    try {
      await openSavedManual({ database: capture.database, digest: capture.digest, scope, isCurrent,
        present: async (bytes, key, guard) => {
          if (wholePdf || capture.page === undefined) {
            await showManualPdf(bytes, key, `${label}の説明書`, guard);
            return;
          }
          const file = await prepareManualPage(bytes, key, capture.page, guard);
          if (!file) return;
          if (!guard()) { file.close(); return; }
          image.current = file;
          setPreview({ file, scope: capture });
        } });
    } catch { if (isCurrent()) setStatus({ ...capture, busy: false, error: wholePdf || capture.page === undefined ? '説明書を開けませんでした。' : 'ページを開けませんでした。' }); }
    finally { if (pending.current === token) {
      pending.current = null;
      setStatus(before => before && { ...before, busy: false });
    } }
  };
  return <View style={{ gap: 6, alignItems: 'flex-start' }}>
    {page === undefined ? <SettingsAction title="説明書を開く" intent="auxiliary" placement="page" compact disabled={disabled || busy} onPress={() => void open()} />
      : <AppButton title={`${shortPageLabel ? '' : '説明書 '}${page}ページ ›`} accessibilityLabel={`説明書の${page}ページを開く`}
        variant="quiet" compact disabled={disabled || busy} onPress={() => void open()} />}
    {error ? <>
      <Text accessibilityRole="alert" style={{ ...typography.caption, color: colors.warning }}>{error}</Text>
      {page !== undefined && error === 'ページを開けませんでした。' ? <SettingsAction title="説明書を開く" intent="auxiliary" placement="page" compact onPress={() => void open(true)} /> : null}
    </> : null}
    {page !== undefined && preview?.scope.database === database && preview.scope.digest === digest && preview.scope.accessKey === accessKey && preview.scope.readScope === scope
      && preview.scope.page === page ? <ManualPagePreview uri={preview.file.uri} page={page} onClose={closePreview} onOpenPdf={() => {
        closePreview();
        void open(true);
      }} /> : null}
  </View>;
}
