import { readWithDisplayRetry } from '@/platform/storage/planner-read-retry';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { isCurrentManualViewer } from '@/platform/appliance-care/manual-viewer-access';
import { useWorkspace } from '@/hooks/use-workspace';
import { usePlannerData } from '@/hooks/use-planner-data';
import { useCallback, useState } from 'react';

import { Text } from 'react-native';
import { AppButton, Page, palette, typography } from '@/components/planner-ui';
import { NavigationSwipeSurface } from '@/components/navigation-swipe-surface';
import { SettingsHeader } from '@/components/settings-header';
import { ApplianceDetailContent } from '@/features/appliance-care/appliance-detail-content';
import type { ApplianceCareReviewContext } from '@/platform/storage/repository';
import { loadApplianceCareReviewContext, renamePersonalAppliance, setApplianceTaskCycle } from '@/platform/storage/repository';
import { notifyApplianceLibraryChanges } from '@/features/appliance-care/library-changes';

export default function ApplianceDetailScreen() {
  const params = useLocalSearchParams<{ id: string; returnTo?: string }>();
  const applianceId = Array.isArray(params.id) ? params.id[0] : params.id;
  const returnToParam = Array.isArray(params.returnTo) ? params.returnTo[0] : params.returnTo;
  const returnTo = returnToParam === '/chores' ? '/chores' : returnToParam === '/manual' ? '/manual' : undefined;
  const { database, refresh } = usePlannerData({ personal: true });
  const { userId } = useWorkspace();
  const owner = isCurrentManualViewer(userId) ? userId : null;
  const [saved, setSaved] = useState<{ owner: string | null; id: string; context: ApplianceCareReviewContext | null; error?: string } | null>(null);
  const [retry, setRetry] = useState(0);

  useFocusEffect(useCallback(() => readWithDisplayRetry(
    () => loadApplianceCareReviewContext(database, applianceId, owner),
    context => setSaved({ owner, id: applianceId, context }),
    () => setSaved(previous => ({ owner, id: applianceId, context: previous?.owner === owner && previous.id === applianceId ? previous.context : null,
      error: '家電を読み込めませんでした。' })),
  // The retry counter restarts the focused read.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [applianceId, database, owner, retry]));

  const goBack = () => returnTo ? router.dismissTo(returnTo) : router.back();
  const header = <SettingsHeader title="お手入れ方法" backAccessibilityLabel="一覧へ戻る" onBack={goBack} />;
  if (!saved || saved.id !== applianceId || saved.owner !== owner) return <Page header={header} onEdgeBack={goBack}><Text style={[typography.body, { color: palette.muted }]}>家電を読み込んでいます。</Text></Page>;
  if (!saved.context) return <Page header={header} onEdgeBack={goBack}><Text style={[typography.body, { color: palette.muted }]}>{saved.error ?? '家電が見つかりません。'}</Text>{saved.error ? <AppButton title="再読み込み" onPress={() => setRetry((value) => value + 1)} /> : null}</Page>;

  const context = saved.context;
  return <NavigationSwipeSurface onPrevious={goBack}><ApplianceDetailContent key={JSON.stringify([owner, applianceId])} context={context} returnTo={returnTo} error={saved.error} database={database} owner={owner}
    onSaveNickname={async nickname => {
      const updated = await renamePersonalAppliance(database, applianceId, context.appliance.updatedAt, nickname, owner, () => {
        if (!isCurrentManualViewer(owner)) throw new Error('現在の家電を一覧から開き直してください。');
      });
      setSaved(previous => previous?.owner === owner && previous.id === applianceId && previous.context ? { ...previous,
        context: { ...previous.context, appliance: { ...previous.context.appliance, ...updated } } } : previous);
      notifyApplianceLibraryChanges();
    }} onReload={() => setRetry(value => value + 1)} onSaveCycle={async change => {
      const chore = await setApplianceTaskCycle(database, applianceId, change, owner);
      setSaved(previous => previous?.owner === owner && previous.id === applianceId && previous.context ? { ...previous, context: {
        ...previous.context, chores: [...previous.context.chores.filter(current => current.id !== chore.id), chore],
      } } : previous);
      void refresh();
    }} /></NavigationSwipeSurface>;
}
