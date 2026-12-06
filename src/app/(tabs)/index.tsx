import { HomeMeals } from '@/features/recipes/home-meals';
import { Redirect, Tabs, router } from 'expo-router';
import { WorkspaceTab } from '@/components/workspace-tab';
import { TabNavigationSwipe } from '@/components/tab-navigation-swipe';
import { useCallback, useContext, useState, type ReactNode } from 'react';
import { Platform, Settings, StyleSheet, Text, View } from 'react-native';
import { HomeMotionRow, HomeRowMotionScope } from '@/components/home-row-motion';

import { AppButton, Card, Page, palette, SectionHeading, typography } from '@/components/planner-ui';
import { usePlannerTabBarLayout } from '@/components/planner-tab-bar';
import { TaskCheckboxRow } from '@/components/task-checkbox-row';
import { PlannerLoadState } from '@/components/planner-load-state';
import { FirstRunSetup } from '@/features/onboarding/first-run-setup';
import { createDateTaskSelector, type DateTask } from '@/domain/scheduling/date-tasks';
import { addDays, localDateFromDate } from '@/domain/scheduling/local-date';
import { formatNumericDate } from '@/domain/scheduling/date-display';
import { completionHistoryDay } from '@/features/planner/history-selection';
import type { LocalDate } from '@/domain/shared/types';
import type { ChoreCompletion } from '@/domain/chores/types';
import { usePlannerData } from '@/hooks/use-planner-data';
import { useTaskCompletion } from '@/hooks/use-task-completion';
import { homeSummary } from '@/features/planner/home-summary';
import { HomeHeader, HomeHeaderFrame, homeChoreListCorners, HomeLinks, HomeRecordChore, HomeMoreChores, LoadSortButton, HomeEmptyChores, HomeProgress, HomeWasteLabels, HomeWeekSwitcher, HomeUpcomingDate, HomeExpiredHeading, CompletionToast } from '@/components/home-ui';
import { useHomeDisplay } from '@/hooks/use-home-display';
import { WorkspaceContext } from '@/contexts/workspace-context';
import { choreOccurrenceName } from '@/domain/chores/occurrence-name';
import { HOME_CHORE_PREVIEW_LIMIT, homeChoreTitlesWithMultipleSources, homeEmptyRecommendations, homeUpcomingTasks, homeUpcomingRange, homeTaskRows, legacyHomeChores, orderHomeTaskRows, isHomeTaskExpired, type HomeTaskRow, type HomeWeekScope } from '@/features/planner/home-presentation';
import { isTaskUrgent } from '@/domain/scheduling/task-priority';
import { commonChoreLinks } from '@/features/planner/common-chore-links';
import { useCommonChoreHistory } from '@/hooks/use-common-chore-history';
import { uiReviewBuild } from '@/features/development/ui-review/enabled';
import { HomeGoogleConflictReview } from '@/features/calendar/google-conflict-review';
import { HomeForecastRow, HomeWeeklyForecast, useHomeForecast } from '@/features/weather/home-forecast-row';
import type { HomeForecastBackdrop } from '@/features/weather/home-forecast';
import { initializedPersonalHousehold } from '@/platform/storage/repository';

export default function HomeScreen() {
  if (uiReviewBuild) {
    const area: unknown = Platform.OS === 'ios' ? Settings.get('LiFlowUiReviewArea') : undefined;
    const scenario: unknown = Platform.OS === 'ios' ? Settings.get('LiFlowUiReviewScenario') : undefined;
    return <Redirect href={{ pathname: '/development/ui-review', params: {
      ...(typeof area === 'string' ? { area } : {}),
      ...(typeof scenario === 'string' ? { scenario } : {}),
    } }} />;
  }
  return <WorkspaceHome />;
}

function WorkspaceHome() {
  const { database } = usePlannerData({ personal: true });
  return <>
    <WorkspaceTab view="home"><PersonalHomeScreen /></WorkspaceTab>
    {database ? <HomeGoogleConflictReview database={database} /> : null}
  </>;
}

function PersonalHomeFrame({ children, today, workspaceName, forecast, backdrop, footer }: {
  children: ReactNode; today?: LocalDate; workspaceName?: string; forecast?: ReactNode;
  backdrop?: HomeForecastBackdrop | null; footer?: ReactNode;
}) {
  const barLayout = usePlannerTabBarLayout();
  return <HomeRowMotionScope>
    <Tabs.Screen options={{ tabBarStyle: { ...barLayout, backgroundColor: palette.surface, borderTopColor: palette.border } }} />
    <TabNavigationSwipe view="home"><Page header={<HomeHeaderFrame workspaceName={workspaceName} atScreenTop forecastBackdrop={backdrop}>
      <HomeHeader today={today} workspaceName={workspaceName} forecast={forecast} />
    </HomeHeaderFrame>} headerStyle={styles.homeHeaderSlot} contentStyle={styles.homePage} floatingFooter footerHasTabBar footer={footer}>
      {children}
    </Page></TabNavigationSwipe>
  </HomeRowMotionScope>;
}

function PersonalHomeScreen() {
  const taskListStyle = homeChoreListCorners();
  const workspace = useContext(WorkspaceContext);
  const display = useHomeDisplay();
  const scoped = usePlannerData();
  const { snapshot, error, retrying, refresh, database, readError } = scoped;
  const personal = usePlannerData({ personal: true });
  const forecast = useHomeForecast(personal.database, personal.snapshot);
  const combined = Boolean(snapshot?.sharing && personal.database !== database);
  const commonHistory = useCommonChoreHistory({ workspace: combined ? workspace?.active ?? null : null, userId: workspace?.userId ?? null, shared: scoped, personal });
  const syncCommonHistory = commonHistory.sync;
  const authorizeCommon = commonHistory.assertAccess;
  const readPersonalSnapshot = personal.readSnapshot;
  const readSharedSnapshot = scoped.readSnapshot;
  const personalReadError = personal.readError;
  const assertUncommonPersonalAccess = useCallback(async (task?: DateTask) => {
    await authorizeCommon();
    const failure = personalReadError?.();
    if (failure) throw new Error(failure);
    if (task && commonChoreLinks(readPersonalSnapshot()?.chores ?? [], readSharedSnapshot()?.chores ?? []).some(link => link.personalChoreId === task.choreId)) {
      throw new Error('この家事は共有の設定に変わりました。表示を更新して共通の行から操作してください。');
    }
  }, [authorizeCommon, readPersonalSnapshot, readSharedSnapshot, personalReadError]);
  const refreshHome = useCallback(async () => {
    await refresh();
    const failure = readError?.();
    if (failure) throw new Error(failure);
    await syncCommonHistory();
  }, [refresh, readError, syncCommonHistory]);
  const completion = useTaskCompletion(database, refreshHome, readError, combined ? { ...personal, isCurrent: commonHistory.isCurrent, assertAccess: assertUncommonPersonalAccess } : undefined, snapshot?.household);
  const actionError = completion.error;
  const [weekScope, setWeekScope] = useState<HomeWeekScope>('current');
  const [expiredExpanded, setExpiredExpanded] = useState(false);
  const [todayExpanded, setTodayExpanded] = useState(false);
  const [moreExpired, setMoreExpired] = useState(false);
  const [retryRequested, setRetryRequested] = useState(false);
  if (!snapshot) {
    const personalWorkspace = workspace?.ready && !workspace.active && !workspace.startupDisplay && !workspace.error && !workspace.restoration
      && (!workspace.group || workspace.group.status === 'left' || workspace.group.status === 'removed');
    if (personalWorkspace && initializedPersonalHousehold(database)?.setupCompleted) {
      return <PersonalHomeFrame>
        {error && !retrying && !retryRequested ? <Card><Text accessibilityRole="alert" style={styles.error}>家事を読み込めませんでした。</Text>
          <AppButton title="もう一度読み込む" variant="quiet" compact onPress={() => {
            setRetryRequested(true);
            void refresh({ force: true }).finally(() => setRetryRequested(false));
          }} /></Card>
          : <Text style={styles.noticeBody}>家事を読み込んでいます。</Text>}
      </PersonalHomeFrame>;
    }
    return <><Tabs.Screen options={{ tabBarStyle: { display: 'none' } }} /><PlannerLoadState title="今日の家事" message="家事を読み込んでいます。"
      error={error && !retrying ? '家事を読み込めませんでした。' : null} retry={() => refresh({ force: true })} startupReady={Boolean(error)} /></>;
  }

  if (!snapshot.settings.setupCompleted) {
    return (
      <>
        <Tabs.Screen options={{ tabBarStyle: { display: 'none' } }} />
        <FirstRunSetup snapshot={snapshot} onComplete={async () => {
          await refresh({ force: true });
          const failure = readError();
          if (failure) throw new Error(failure);
        }} loadError={retrying ? null : error} />
      </>
    );
  }

  const today = snapshot.today ?? localDateFromDate(new Date());
  const commonIds = new Set(combined ? commonChoreLinks(personal.snapshot?.chores ?? [], snapshot.chores).map(link => link.personalChoreId) : []);
  const sources = [{ snapshot, chores: legacyHomeChores(snapshot, workspace?.userId), source: snapshot.sharing ? 'shared' as const : 'personal' as const, today },
    ...(combined && personal.snapshot?.settings.setupCompleted ? [{ snapshot: personal.snapshot, chores: personal.snapshot.chores.filter(chore => !commonIds.has(chore.id)), source: 'personal' as const, today: personal.snapshot.today ?? localDateFromDate(new Date()) }] : [])];
  const projectRows = (rows: HomeTaskRow[], records: ChoreCompletion[]) => {
    const tasks = completion.project(rows.map(row => row.task), records);
    return rows.map((row, index) => ({ ...row, task: tasks[index] }));
  };
  const orderedHomeRows = orderHomeTaskRows(sources.flatMap(scope => {
    const select = createDateTaskSelector(scope.snapshot.scheduleEntries, scope.snapshot.completions, scope.chores,
      record => completionHistoryDay(record, scope.snapshot.timeZone));
    return projectRows(homeTaskRows(select(scope.today, 3, true), scope.chores, scope.source, scope.today), scope.snapshot.completions);
  }), today, display.order);
  const homeKeys = new Set(orderedHomeRows.map(row => row.key));
  const { from: periodStart, through: periodEnd } = homeUpcomingRange(today, weekScope);
  const throughNextWeek = homeUpcomingRange(today, 'next').through;
  const upcoming = sources.flatMap(scope => {
    const from = addDays(scope.today >= today ? scope.today : today, 1);
    return projectRows(homeTaskRows(homeUpcomingTasks(scope.snapshot.scheduleEntries, scope.snapshot.completions, from, throughNextWeek, scope.chores), scope.chores, scope.source, scope.today), scope.snapshot.completions)
      .filter(row => !homeKeys.has(row.key));
  });
  const upcomingByDate: [LocalDate, HomeTaskRow[]][] = [];
  for (let day = periodStart; day <= periodEnd; day = addDays(day, 1)) {
    const tasks = orderHomeTaskRows(upcoming.filter(row => row.task.suggestedDate === day), today, display.order);
    if (tasks.length) upcomingByDate.push([day, tasks]);
  }

  const expiredRows: HomeTaskRow[] = []; const orderedDueToday: HomeTaskRow[] = [];
  for (const row of orderedHomeRows) {
    const completion = row.task.completion;
    const windowEnd = completion?.scheduledWindowEnd ?? row.task.entry?.windowEnd ?? completion?.scheduledDate;
    (!completion && isHomeTaskExpired(windowEnd, row.today) ? expiredRows : orderedDueToday).push(row);
  }
  const todayTotal = orderedDueToday.length;
  const onlyExpired = todayTotal === 0 && expiredRows.length > 0;
  const showExpired = onlyExpired || expiredExpanded;
  const expiredRemainder = expiredRows.length - HOME_CHORE_PREVIEW_LIMIT;
  const todayRemainder = todayTotal - HOME_CHORE_PREVIEW_LIMIT;
  const todayDone = orderedDueToday.filter(row => row.task.completed).length;
  const summary = homeSummary(todayTotal, todayDone);
  const todayWaste = sources.flatMap(scope => scope.snapshot.upcomingWasteDates.filter(occurrence => occurrence.date === scope.today)
    .map(occurrence => ({ occurrence, source: scope.source, key: `${scope.snapshot.household.id}:${occurrence.scheduleId}:${occurrence.date}` })));
  const upcomingKnown = !error && (!combined || !personal.loading && !personal.error && Boolean(personal.snapshot));
  const showUpcoming = upcoming.length > 0;
  const visibleSources = new Set([...orderedDueToday, ...(showExpired ? expiredRows : []), ...upcomingByDate.flatMap(([, rows]) => rows)].map(row => row.source));
  const mixedSources = visibleSources.size > 1;
  const needsChoreSetup = !sources.some(scope => scope.snapshot.chores.some(chore => chore.enabled && !chore.archived));
  const groupName = workspace?.active ? workspace.group?.displayName ?? snapshot.household.name : snapshot.household.name;
  const onRecord = () => router.push('/record-chore');
  const renderTask = (row: HomeTaskRow, index: number, last: boolean, showSource: boolean, overdue = false, sectionDate = today) => {
    const { task, chore, source } = row;
    const differentDay = !overdue && sectionDate === today && row.today !== today;
    return <HomeMotionRow key={row.key} index={index}>
      <TaskCheckboxRow chore={chore} home lastInList={last} completed={task.completed} source={source} mixedSources={mixedSources} overdue={overdue}
        homeRainNotice={sectionDate === today && task.suggestedDate === row.today && forecast.rainNotice?.date === row.today ? forecast.rainNotice.text : undefined}
        seasonalWork={task.entry?.seasonalWork ?? task.completion?.seasonalWork}
        homeSourceLabel={showSource ? source === 'personal' ? '個人' : '共有' : undefined}
        contextLabel={combined && !showSource ? source === 'personal' ? '個人' : groupName : undefined}
        detail={differentDay ? formatNumericDate(row.today, row.today.slice(0, 4) !== today.slice(0, 4)) : undefined}
        executionWindow={task.entry ? { start: task.entry.windowStart, end: task.entry.windowEnd } : task.completion?.scheduledWindowStart && task.completion?.scheduledWindowEnd ? { start: task.completion.scheduledWindowStart, end: task.completion.scheduledWindowEnd } : undefined}
        urgent={isTaskUrgent({ completed: task.completed, load: chore.load, recommendedDate: task.suggestedDate, windowStart: task.entry?.windowStart ?? task.completion?.scheduledWindowStart, windowEnd: task.entry?.windowEnd ?? task.completion?.scheduledWindowEnd }, row.today)}
        onOpen={() => router.navigate({ pathname: '/(tabs)/guide', params: { choreId: chore.id, returnTo: 'home',
          scheduleId: !task.completed ? task.entry?.id : undefined, scheduleDate: !task.completed ? task.entry?.suggestedDate : undefined, ...(combined ? { source: source === 'personal' ? 'personal' : undefined } : {}) } })}
        onToggle={completion.canToggle(task) ? () => void completion.toggle(task) : undefined} />
    </HomeMotionRow>;
  };

  const titleFor = ({ chore, task }: HomeTaskRow) => choreOccurrenceName(chore.name, task.entry?.seasonalWork ?? task.completion?.seasonalWork);
  const renderSection = (rows: readonly HomeTaskRow[], remaining: number, expanded: boolean, onToggle: () => void, overdue = false) => {
    const preview = rows.slice(0, HOME_CHORE_PREVIEW_LIMIT);
    const duplicates = homeChoreTitlesWithMultipleSources(expanded ? rows : preview, titleFor);
    return <>
      <View style={taskListStyle}>{preview.map((row, index) =>
        renderTask(row, index, index === preview.length - 1, duplicates.has(titleFor(row)), overdue))}</View>
      {remaining > 0 ? <HomeMoreChores count={remaining} expanded={expanded} section={overdue ? '期限を過ぎた家事' : '今日の家事'} onToggle={onToggle} /> : null}
      {remaining > 0 && expanded ? <View style={taskListStyle}>{rows.slice(HOME_CHORE_PREVIEW_LIMIT).map((row, index) =>
        renderTask(row, index + HOME_CHORE_PREVIEW_LIMIT, index === remaining - 1, duplicates.has(titleFor(row)), overdue))}</View> : null}
    </>;
  };

  return (
    <PersonalHomeFrame today={today} workspaceName={snapshot.sharing ? groupName : undefined} backdrop={forecast.backdrop}
      forecast={forecast.today ? <HomeForecastRow {...forecast.today} headerDate={today} onOpen={() => router.push('/weather-forecast')} /> : null}
      footer={completion.undoAvailable ? <CompletionToast onUndo={() => void completion.undoLast()} /> : undefined}>
        {actionError ? <Card><Text accessibilityRole="alert" style={styles.error}>{actionError}</Text><AppButton title={completion.recoveryLabel ?? '表示を再読込'} variant="quiet" compact
          disabled={completion.reading} onPress={() => void completion.retryRead()} /></Card> : null}
        {error && !retrying && !actionError ? <Text accessibilityRole="alert" style={styles.error}>最新の家事を表示できませんでした。</Text> : null}

      <HomeProgress summary={summary} total={todayTotal} done={todayDone} />
      {combined && (personal.error && !personal.retrying || !personal.snapshot && !personal.error) ?
        <Text accessibilityRole={personal.error ? 'alert' : undefined} style={styles.noticeBody}>{personal.error ? '個人の家事を読み込めませんでした。' : '個人の家事を読み込み中…'}</Text> : null}
      {display.error ? <Text accessibilityRole="alert" style={styles.error}>{display.error}</Text> : null}
      {commonHistory.error ? <Card><Text accessibilityRole="alert" style={styles.error}>{commonHistory.error}</Text><AppButton title="個人側への反映を再試行" variant="quiet" compact onPress={() => void commonHistory.sync().catch(() => {})} /></Card> : null}

      <HomeWasteLabels entries={todayWaste.map(({ occurrence, key, source }) => ({ key, label: occurrence.label, source }))} />

      {todayTotal || expiredRows.length ? <SectionHeading title={onlyExpired ? '期限を過ぎた家事' : '今日の家事'}
        trailing={todayTotal > 1 || expiredRows.length > 1 ? <LoadSortButton order={display.order} onPress={display.toggle} /> : undefined} /> : null}
      {todayTotal > 0 ? renderSection(orderedDueToday, todayRemainder, todayExpanded, () => setTodayExpanded(value => !value)) : null}
      {todayTotal === 0 && expiredRows.length === 0 && upcomingKnown ? (
        <HomeEmptyChores message={needsChoreSetup ? '家事が未設定' : '今日の家事はありません。'}
          action={needsChoreSetup && upcomingKnown ? { title: '家事を選ぶ', onPress: () => router.push('/chores') } : undefined} />
      ) : null}

      {expiredRows.length ? <View>
        {!onlyExpired ? <HomeExpiredHeading count={expiredRows.length} expanded={expiredExpanded} onToggle={() => setExpiredExpanded(value => !value)} /> : null}
        {showExpired ? renderSection(expiredRows, expiredRemainder, moreExpired, () => setMoreExpired(value => !value), true) : null}
      </View> : null}

      <HomeRecordChore onPress={onRecord} />
      {forecast.week ? <HomeWeeklyForecast {...forecast.week} showUnavailable onOpen={() => router.push('/weather-forecast')} /> : null}
      <HomeMeals />
      {showUpcoming ? <HomeWeekSwitcher scope={weekScope} onChange={setWeekScope} /> : null}

      {upcomingByDate.length ? upcomingByDate.map(([date, entries]) => {
        const duplicates = homeChoreTitlesWithMultipleSources(entries, titleFor);
        return <View key={date} style={styles.dayGroup}>
          <HomeUpcomingDate date={date} today={today} />
          <View style={taskListStyle}>{entries.map((row, index) =>
            renderTask(row, index, index === entries.length - 1, duplicates.has(titleFor(row)), false, date))}</View>
        </View>;
      }) : showUpcoming && upcomingKnown ? (
        <Text style={[styles.emptyBody, styles.emptyWeek]}>{homeEmptyRecommendations(weekScope)}</Text>
      ) : null}

      <HomeLinks onHistory={() => router.push('/history')} onWaste={() => router.push('/waste')} />
    </PersonalHomeFrame>
  );
}

const styles = StyleSheet.create({
  homeHeaderSlot: { minHeight: 0, paddingHorizontal: 0, paddingVertical: 0 },
  homePage: { gap: 12, paddingTop: 4, paddingBottom: 80 },
  noticeBody: { ...typography.body, color: palette.muted },
  emptyBody: { ...typography.body, color: palette.muted },
  emptyWeek: { paddingVertical: 10 },
  dayGroup: { gap: 9, marginTop: 2 },
  error: { ...typography.label, color: palette.warning },
});
