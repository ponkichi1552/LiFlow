import { useRef, useState } from 'react';
import { Page } from '@/components/planner-ui';
import { PlannerLoadState } from '@/components/planner-load-state';
import { SettingsHeader } from '@/components/settings-header';
import { createPersonalChoreDefinitions } from '@/domain/chores/personal-catalog';
import { groupChores } from '@/domain/chores/chore-groups';
import type { LocalDate } from '@/domain/shared/types';
import { CalendarField } from '@/features/calendar/calendar-field';
import { ChorePlanToggle } from '@/features/chores/chore-plan-toggle';
import { ChoreGuide } from '@/features/chores/chore-guide';
import { viewedGuideTriviaEntries } from '@/features/chores/practical-guide-copy';
import { ChoreLibrary, ChoreLibraryPane, useChoreLibraryState } from '@/features/chores/chore-library';
import { TriviaArticleContent, TriviaLibrary, useTriviaLibraryState } from '@/features/chores/trivia-library';
import { ChoreToggleList } from '@/features/settings/chore-toggle-list';

export const choreReviewScenarios = [
  { id: 'library', label: '家事一覧・分類の展開' },
  { id: 'library-match', label: '家事を検索・説明を開く' },
  { id: 'library-no-match', label: '家事の検索結果なし' },
  { id: 'library-empty', label: '家事一覧・未登録' },
  { id: 'library-read-error', label: '家事一覧の読み込みに失敗' },
  { id: 'record-overdue', label: '完了記録・期限を過ぎた家事' },
  { id: 'trivia', label: '豆知識・見出しと本文の検索' },
  { id: 'trivia-no-match', label: '豆知識の検索結果なし' },
  { id: 'trivia-missing', label: '豆知識が削除された' },
  { id: 'chore-toggles', label: '家事を有効・無効にする' },
  { id: 'chore-toggle-failure', label: 'チェックの保存に失敗' },
  { id: 'chore-toggle-refresh', label: '保存後の更新に失敗' },
  { id: 'chore-toggles-readonly', label: '編集権限がない共有家事設定' },
] as const;

const definitions = createPersonalChoreDefinitions('ui-review-chores');
const trivia = definitions.flatMap(chore => viewedGuideTriviaEntries(chore).map(item => ({ id: `${chore.id}:${item.id}`, chore, trivia: item })));
const reviewRecordToday: LocalDate = '2026-12-30';
const reviewRecordChores = definitions.filter(chore => ['005', '007', '010', '031', '071'].some(id => chore.personalRecipeId === `liflow-catalog-6.${id}`));
const reviewRecordOverdue = reviewRecordChores.filter(chore => chore.personalRecipeId?.endsWith('.031') || chore.personalRecipeId?.endsWith('.005'));

export function ChoreReview({ scenario, onExit }: { scenario: string; onExit(): void }) {
  if (scenario === 'record-overdue') return <ChoreRecordReview onExit={onExit} />;
  return <ChoreLibraryReview scenario={scenario} onExit={onExit} />;
}

function ChoreRecordReview({ onExit }: { onExit(): void }) {
  const [date, setDate] = useState(reviewRecordToday);
  const [completed, setCompleted] = useState<ReadonlySet<string>>(() => new Set());
  const key = (id: string) => `${date}:${id}`;
  return <ChoreLibrary chores={reviewRecordChores} header={<SettingsHeader title="家事の完了を記録" onBack={onExit} />}
    recording={{ date, overdueIds: date > '2026-12-28' ? reviewRecordOverdue.map(chore => chore.id).filter(id => !completed.has(key(id))) : [],
      frequentIds: reviewRecordChores.slice(0, 3).map(chore => chore.id),
      dateControl: <CalendarField label="実施日" inlineLabel date={date} minute={0} mode="date" onDate={setDate}
        displayValue={date === reviewRecordToday ? '今日' : date.slice(5).replace('-', '/')}
        minimumDate="2026-12-01" maximumDate={reviewRecordToday} commitOnDone fullWidth />,
      checked: id => completed.has(key(id)), locked: () => false,
      toggle: chore => setCompleted(current => {
        const next = new Set(current);
        const id = key(chore.id);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    }} />;
}

function ChoreLibraryReview({ scenario, onExit }: { scenario: string; onExit(): void }) {
  const toggles = scenario.startsWith('chore-toggle');
  const startTrivia = scenario.startsWith('trivia');
  const [viewingTrivia, setViewingTrivia] = useState(startTrivia);
  const [guideId, setGuideId] = useState<string>();
  const [articleId, setArticleId] = useState(scenario === 'trivia-missing' ? 'deleted' : undefined);
  const [readFailed, setReadFailed] = useState(scenario === 'library-read-error');
  const [chores, setChores] = useState(scenario === 'library-empty' ? [] : definitions);
  const [expanded, setExpanded] = useState(() => new Set(groupChores(definitions).slice(0, 1).map(([category]) => category)));
  const saveAttempted = useRef(false);
  const pendingDisplay = useRef<{ changed: ReadonlySet<string>; enabled: boolean } | null>(null);
  const displayAttempts = useRef(0);
  const listState = useChoreLibraryState(scenario === 'library-match' ? '洗濯' : scenario === 'library-no-match' ? 'ハンダ付け' : '', guideId);
  const triviaState = useTriviaLibraryState(scenario === 'trivia-no-match' ? 'ハンダ付け' : '');
  const header = (title: string, back = onExit, backLabel = 'UI確認用データ一覧へ戻る') =>
    <SettingsHeader title={title} onBack={back} backAccessibilityLabel={backLabel} />;
  if (readFailed) return <PlannerLoadState header={header('家事一覧')} message="家事を読み込んでいます。" error="家事一覧を読み込めませんでした。"
    retry={async () => setReadFailed(false)} />;
  const openGuide = guideId ? chores.find(chore => chore.id === guideId) : undefined;
  const guide = openGuide ? <Page header={header('家事の説明', () => setGuideId(undefined), '家事一覧に戻る')}>
    <ChoreGuide chore={openGuide} lookup={listState.lookup?.id === openGuide.id ? listState.lookup.target : undefined} mode="balanced"
      procedureAction={!openGuide.requiresCycleSelection ? <ChorePlanToggle name={openGuide.name} enabled={openGuide.enabled}
        readOnly={scenario === 'chore-toggles-readonly'} save={async enabled => {
          setChores(current => current.map(chore => chore.id === openGuide.id ? { ...chore, enabled } : chore));
        }} /> : undefined} />
  </Page> : null;
  const list = toggles ? <Page header={header('家事ごとの設定')}>
    <ChoreToggleList chores={chores} expanded={expanded} setExpanded={setExpanded} onOpen={setGuideId}
      readOnly={scenario === 'chore-toggles-readonly'} retryRead={async () => {
        const pending = pendingDisplay.current;
        if (!pending) return true;
        if (++displayAttempts.current === 1) return false;
        pendingDisplay.current = null;
        setChores(current => current.map(chore => pending.changed.has(chore.id) ? { ...chore, enabled: pending.enabled } : chore));
        return true;
      }} save={async (ids, enabled) => {
        const first = !saveAttempted.current;
        saveAttempted.current = true;
        if (first && scenario === 'chore-toggle-failure') throw new Error('設定を保存できませんでした。');
        const changed = new Set(ids);
        if (first && scenario === 'chore-toggle-refresh') {
          pendingDisplay.current = { changed, enabled };
          return { refreshed: false };
        }
        setChores(current => current.map(chore => changed.has(chore.id) ? { ...chore, enabled } : chore));
      }} />
  </Page> : <ChoreLibrary recipePreview chores={chores} header={header('家事一覧')} state={listState} onOpen={setGuideId} triviaCount={trivia.length}
    onTrivia={chores.length ? () => setViewingTrivia(true) : undefined} />;
  const triviaList = <TriviaLibrary items={trivia} state={triviaState} onOpen={setArticleId}
    onBack={startTrivia ? onExit : () => setViewingTrivia(false)}
    backAccessibilityLabel={startTrivia ? 'UI確認用データ一覧へ戻る' : undefined} />;
  const closeArticle = scenario === 'trivia-missing' ? onExit : () => setArticleId(undefined);
  const article = articleId ? <TriviaArticleContent item={trivia.find(row => row.id === articleId)}
    header={header('豆知識', closeArticle, scenario === 'trivia-missing' ? 'UI確認用データ一覧へ戻る' : '豆知識一覧に戻る')} /> : null;
  return <ChoreLibraryPane library={list} detail={viewingTrivia ? <ChoreLibraryPane library={triviaList} detail={article} /> : guide} />;
}
