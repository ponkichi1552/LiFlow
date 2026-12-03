import { useLocalSearchParams } from 'expo-router';
import { useContext } from 'react';
import { SettingsHeader } from '@/components/settings-header';
import { PlannerLoadState } from '@/components/planner-load-state';
import { TriviaArticleContent } from '@/features/chores/trivia-library';
import { useChoreCatalogData } from '@/features/chores/use-chore-catalog-data';
import { WorkspaceContext } from '@/contexts/workspace-context';
import { viewedGuideTrivia } from '@/features/chores/practical-guide-copy';

/** Keep the source list mounted; native Back restores its exact search/scroll state. */
export default function TriviaArticleScreen() {
  const params = useLocalSearchParams<{ id?: string; source?: string; householdId?: string; groupId?: string; userId?: string }>();
  const workspace = useContext(WorkspaceContext);
  const { snapshot, householdId, error, refresh } = useChoreCatalogData(params.source === 'personal');
  const header = <SettingsHeader title="豆知識" backAccessibilityLabel="豆知識一覧に戻る" />;
  if (!snapshot) return <PlannerLoadState header={header} message="豆知識を読み込んでいます。" error={error} retry={refresh} />;
  const sharing = snapshot.sharing;
  const sameScope = Boolean(householdId) && params.householdId === householdId && (params.groupId ?? '') === (sharing?.groupId ?? '')
    && (!sharing || !!workspace && params.userId === workspace.userId && workspace.active?.groupId === sharing.groupId);
  let item;
  if (sameScope && typeof params.id === 'string') {
    for (const chore of snapshot.chores) {
      if (chore.archived || !params.id.startsWith(`${chore.id}:`)) continue;
      const trivia = chore.trivia?.find((row, index) => `${chore.id}:${row.id || index}` === params.id);
      const revised = trivia && viewedGuideTrivia(chore, trivia);
      if (revised) { item = { id: params.id, chore, trivia: revised }; break; }
    }
  }
  return <TriviaArticleContent item={item} header={header} error={error} />;
}
