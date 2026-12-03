import { SafeAreaView } from '@/components/screen-safe-area';
import { ChoreLibrary, ChoreLibraryPane, useChoreLibraryState } from '@/features/chores/chore-library';
import { personalGuideDayReason } from '@/features/planner/scheduled-day-reason';
import { ChorePlanToggle } from '@/features/chores/chore-plan-toggle';
import { setChoresEnabled } from '@/platform/storage/repository';
import { WorkspaceTab } from '@/components/workspace-tab';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { useContext, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ChoreBook } from '@/components/chore-book';
import { ChoreGuide } from '@/features/chores/chore-guide';
import { groupChores } from '@/domain/chores/chore-groups';
import {  AppButton, ScreenHeading, palette } from '@/components/planner-ui';
import { PlannerLoadState } from '@/components/planner-load-state';
import { SettingsHeader } from '@/components/settings-header';
import { useChoreCatalogData } from '@/features/chores/use-chore-catalog-data';
import { TriviaLibrary, useTriviaLibraryState } from '@/features/chores/trivia-library';
import { viewedGuideTriviaEntries } from '@/features/chores/practical-guide-copy';
import { hasChoreGuide } from '@/features/chores/guide-content';
import { groupGuideEntries, guideDisplayName } from '@/features/chores/grouped-guides';
import { WorkspaceContext } from '@/contexts/workspace-context';

export default function ChoreGuideScreen() {
  return <WorkspaceTab view="chores"><PersonalChoreGuideScreen /></WorkspaceTab>;
}

function PersonalChoreGuideScreen() {
  const workspace = useContext(WorkspaceContext);
  const params = useLocalSearchParams<{ choreId?: string; returnTo?: 'home' | 'calendar'; source?: string; scheduleId?: string; scheduleDate?: string }>();
  const personalSource = params.source === 'personal';
  const requestedId = Array.isArray(params.choreId) ? params.choreId[0] : params.choreId;
  const libraryState = useChoreLibraryState('', requestedId);
  const requestedReturnTo = Array.isArray(params.returnTo) ? params.returnTo[0] : params.returnTo;
  const returnTo = requestedReturnTo === 'home' || requestedReturnTo === 'calendar' ? requestedReturnTo : undefined;
  const navigation = useNavigation('/(tabs)') as {
    addListener(event: 'tabPress', callback: () => void): () => void;
    setParams(params: { choreId?: string | undefined; returnTo?: 'home' | 'calendar' | undefined; source?: string | undefined; scheduleId?: string; scheduleDate?: string }): void;
  };
  const { snapshot, retrying, error, refresh, database, readError, householdId, personalCadences } = useChoreCatalogData(personalSource);
  const triviaState = useTriviaLibraryState();
  const { reset: resetTrivia } = triviaState;
  const [isTriviaCollectionOpen, setIsTriviaCollectionOpen] = useState(false);
  useEffect(() => navigation.addListener('tabPress', () => {
    navigation.setParams({ choreId: undefined, returnTo: undefined, scheduleId: undefined, scheduleDate: undefined, ...(personalSource ? { source: undefined } : {}) });
    setIsTriviaCollectionOpen(false);
    resetTrivia();
  }), [navigation, personalSource, resetTrivia]);
  const returnFromDetail = () => {
    if (returnTo === 'home') router.navigate('/(tabs)');
    else if (returnTo === 'calendar') router.navigate('/(tabs)/explore');
    else navigation.setParams({ choreId: undefined, returnTo: undefined, scheduleId: undefined, scheduleDate: undefined, source: undefined });
  };
  const selectChoreFromList = (choreId: string) => router.setParams({ choreId, returnTo: undefined, scheduleId: undefined, scheduleDate: undefined });
  const returnFromTrivia = () => {
    setIsTriviaCollectionOpen(false); resetTrivia();
  };
  const selectedChoreId = requestedId;
  const definitions = snapshot?.chores;
  const chores = useMemo(() => groupChores(definitions ?? []).flatMap(([, rows]) => rows), [definitions]);
  const bookChores = useMemo(() => selectedChoreId
    ? groupGuideEntries(chores.filter(chore => chore.id === selectedChoreId || hasChoreGuide(chore)), selectedChoreId)
    : [], [chores, selectedChoreId]);
  const triviaCount = useMemo(() => chores.reduce((count, chore) => count + viewedGuideTriviaEntries(chore).length, 0), [chores]);
  const triviaItems = useMemo(() => !isTriviaCollectionOpen ? [] : chores.flatMap((chore) =>
    viewedGuideTriviaEntries(chore).map(trivia => ({ id: `${chore.id}:${trivia.id}`, chore, trivia })),
  ), [chores, isTriviaCollectionOpen]);

  if (!snapshot) {
    const header = selectedChoreId ? <SettingsHeader title="家事の説明" onBack={returnFromDetail} />
      : isTriviaCollectionOpen ? <SettingsHeader title="豆知識" onBack={returnFromTrivia} backAccessibilityLabel="家事一覧に戻る" /> : undefined;
    return <PlannerLoadState header={header} title={header ? undefined : '家事の説明'} message="家事を読み込んでいます。" error={error && !retrying ? '家事を読み込めませんでした。' : null} retry={refresh} startupReady />;
  }

  const trivia = <SafeAreaView style={styles.safeArea} edges={['top']}>
    <TriviaLibrary items={triviaItems} onOpen={id => router.push({ pathname: '/trivia', params: { id, householdId,
      source: personalSource ? 'personal' : 'current', groupId: snapshot.sharing?.groupId ?? '', userId: snapshot.sharing ? workspace?.userId ?? '' : '' } })} onBack={returnFromTrivia} state={triviaState} />
  </SafeAreaView>;

  const library = <SafeAreaView style={styles.safeArea} edges={['top']}><ChoreLibrary chores={chores} onOpen={selectChoreFromList} state={libraryState}
    footer={<AppButton title="家事を追加" accessibilityLabel="新しい個人家事を追加" onPress={() => router.push('/settings/add-chore')} />}
    header={<ScreenHeading title="家事一覧" />}
    triviaCount={triviaCount} onTrivia={() => {
      resetTrivia();
      setIsTriviaCollectionOpen(true);
    }} /></SafeAreaView>;

  const guide = selectedChoreId ? <ChoreBook chores={bookChores} selectedId={selectedChoreId} title="家事の説明" onBack={returnFromDetail} chapterName={guideDisplayName} pinChapterTitle hasTabBar
    renderChore={chore => <View style={{ gap: 12 }}>
      <ChoreGuide chore={chore} lookup={!returnTo && selectedChoreId === chore.id && libraryState.lookup?.id === chore.id ? libraryState.lookup.target : undefined} mode={snapshot.settings.frequencyMode} cadenceLabel={personalCadences?.[chore.id]?.label}
        dayReason={returnTo && chore.id === selectedChoreId ? personalGuideDayReason(personalCadences?.[chore.id]?.dayReason, params.scheduleId, params.scheduleDate) : undefined}
        procedureAction={<ChorePlanToggle name={chore.name} enabled={chore.enabled} requiresCycleSelection={chore.requiresCycleSelection}
        onConfigure={() => router.push({ pathname: '/chores/[id]', params: { id: chore.id, source: 'personal' } })}
        retryRead={async () => {
          await refresh();
          return !readError();
        }} save={async enabled => {
          await setChoresEnabled(database, [chore.id], enabled);
          await refresh();
          return { refreshed: !readError() };
        }} />} />
    </View>} /> : null;
  return <ChoreLibraryPane library={library} detail={guide ?? (isTriviaCollectionOpen ? trivia : null)}
    onDetailBack={selectedChoreId ? returnFromDetail : returnFromTrivia} />;
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: palette.background },
});
