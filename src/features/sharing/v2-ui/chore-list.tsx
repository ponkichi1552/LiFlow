import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { useNavigation } from 'expo-router';
import { AppButton } from '../../../components/planner-ui';
import { SettingsHeader } from '../../../components/settings-header';
import { ChoreLibrary, ChoreLibraryPane, type useChoreLibraryState } from '../../chores/chore-library';
import { viewedGuideTriviaEntries } from '../../chores/practical-guide-copy';
import { TriviaArticleContent, TriviaLibrary, useTriviaLibraryState } from '../../chores/trivia-library';
import type { V2GroupScreenModel } from '../v2/controller';
import { v2GuideChores, type PersonalGuideSource } from './chore-book';

export function V2ChoreList({ model, busy, onDetails, onAdd, header, personal, onOpen, libraryState, active = true }: {
  model: V2GroupScreenModel; busy: boolean; active?: boolean; libraryState?: ReturnType<typeof useChoreLibraryState>;
  personal?: PersonalGuideSource; onOpen?: (id: string, source: 'personal' | 'shared') => void; onDetails: (id: string) => void;
  onConfiguration: (id: string) => void; onAdd?: () => void; header?: ReactElement;
}) {
  const chores = useMemo(() => v2GuideChores(model, personal), [model, personal]);
  const articles = useMemo(() => chores.flatMap(chore => {
    const id = chore.id.slice(chore.id.indexOf(':') + 1);
    return viewedGuideTriviaEntries({ ...chore, id }).map(trivia => ({ id: JSON.stringify([chore.id, trivia.id]), chore, trivia }));
  }), [chores]);
  const [open, setOpen] = useState(false);
  const [articleId, setArticleId] = useState<string>();
  const triviaState = useTriviaLibraryState();
  const { reset } = triviaState;
  const close = useCallback(() => { setOpen(false); setArticleId(undefined); reset(); }, [reset]);
  const navigation = useNavigation<{ addListener(event: 'tabPress', callback: () => void): () => void }>();
  useEffect(() => open ? navigation.addListener('tabPress', close) : undefined, [navigation, open, close]);
  const showArticles = active && open;
  const library = <ChoreLibrary chores={chores} header={header} state={libraryState} triviaCount={articles.length} onTrivia={() => setOpen(true)}
    onOpen={key => {
      const source = key.startsWith('personal:') ? 'personal' : 'shared';
      const id = key.slice(key.indexOf(':') + 1);
      if (onOpen) onOpen(id, source); else onDetails(id);
    }}
    footer={onAdd ? <AppButton title="家事を追加" accessibilityLabel="新しい共有家事を追加" disabled={busy} onPress={() => onAdd()} /> : undefined} />;
  const closeArticle = () => setArticleId(undefined);
  return <ChoreLibraryPane library={library} onDetailBack={articleId ? undefined : close}
    detail={showArticles ? <ChoreLibraryPane library={<TriviaLibrary items={articles} state={triviaState} onOpen={setArticleId} onBack={close} />}
      onDetailBack={closeArticle} detail={articleId ? <TriviaArticleContent embedded item={articles.find(row => row.id === articleId)}
        header={<SettingsHeader title="豆知識" onBack={closeArticle} backAccessibilityLabel="豆知識一覧に戻る" />} /> : null} /> : null} />;
}
