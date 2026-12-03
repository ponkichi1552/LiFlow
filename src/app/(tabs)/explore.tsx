import { router } from 'expo-router';
import { WorkspaceTab } from '@/components/workspace-tab';
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from '@/components/screen-safe-area';
import { AppButton, palette, typography } from '@/components/planner-ui';
import { PlannerLoadState } from '@/components/planner-load-state';
import { TaskCheckboxRow } from '@/components/task-checkbox-row';
import { CompletionToast } from '@/components/home-ui';
import type { DateTask } from '@/domain/scheduling/date-tasks';
import { localDateFromDate } from '@/domain/scheduling/local-date';
import type { LocalDate } from '@/domain/shared/types';
import { usePlannerData } from '@/hooks/use-planner-data';
import { useTaskCompletion } from '@/hooks/use-task-completion';
import { PlannerCalendar } from '@/features/calendar/planner-calendar';
import { MonthChoreRows } from '@/features/calendar/month-chore-popover';
import type { CalendarView } from '@/features/calendar/display-store';
import { useLocalCalendar } from '@/features/calendar/use-local-calendar';
import { personalCalendarTasks } from '@/features/calendar/personal-projection';
import { dateTaskKey } from '@/features/planner/task-mutations';
import { personalLongCalendarPreviews } from '@/features/calendar/long-cycle-preview';
import { completionHistoryDay } from '@/features/planner/history-selection';
import { calendarChoreDisplayThrough } from '@/features/calendar/chore-display-range';
import { calendarChoreTimeLabel } from '@/features/calendar/chore-time-label';
import { timedCalendarChoreSearchTarget } from '@/features/calendar/timed-chores';
import { finishStartupDisplay } from '@/platform/diagnostics/startup-splash';
import { useHomeForecast } from '@/features/weather/home-forecast-row';

export default function CalendarScreen() {
  return <WorkspaceTab view="calendar"><PersonalCalendarScreen /></WorkspaceTab>;
}

function PersonalCalendarScreen() {
  const { snapshot, error, refresh, database, readError } = usePlannerData();
  const forecast = useHomeForecast(database, snapshot, 'calendar');
  const local = useLocalCalendar(database);
  const today = snapshot?.today ?? localDateFromDate(new Date());
  const [selectedDate, setSelectedDate] = useState<LocalDate>(today);
  const completion = useTaskCompletion(database, refresh, readError, undefined, snapshot?.household);
  const longPreviews = useMemo(() => snapshot ? personalLongCalendarPreviews(snapshot, today) : [], [snapshot, today]);
  const longDates = useMemo(() => new Set(longPreviews.map(row => row.entry.suggestedDate)), [longPreviews]);
  const longChores = useMemo(() => new Set(longPreviews.map(row => row.chore.id)), [longPreviews]);
  const nextEntries = useMemo(() => new Set(longPreviews.filter(row => !row.provisional).map(row => row.entry.id)), [longPreviews]);
  const tasksFor = useMemo(() => snapshot ? personalCalendarTasks(snapshot, today, completion.project) : () => [] as DateTask[],
    // The compatibility completion controller keeps one projector while its optimistic revision changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [snapshot, today, completion.project, completion.overrides]);
  const tentativeByDate = useMemo(() => {
    const byDate = new Map<LocalDate, typeof longPreviews>();
    for (const row of longPreviews) if (row.provisional) {
      const day = row.entry.suggestedDate;
      const existing = byDate.get(day);
      if (existing) existing.push(row); else byDate.set(day, [row]);
    }
    return byDate;
  }, [longPreviews]);
  if (!snapshot) return <PlannerLoadState title="カレンダー" message="予定を読み込んでいます。" error={error} retry={refresh} startupReady />;
  const chores = new Map(snapshot.chores.map(chore => [chore.id, chore]));
  const displayThrough = calendarChoreDisplayThrough(today);
  const rowsFor = (date: LocalDate) => tasksFor(date).filter(task => date > displayThrough
    ? Boolean(task.entry && nextEntries.has(task.entry.id))
    : date < today || task.completed || !longChores.has(task.choreId) || Boolean(task.entry && nextEntries.has(task.entry.id)));
  const tentativeFor = (date: LocalDate) => tentativeByDate.get(date) ?? [];
  const navigate = (tab: 'home' | 'calendar' | 'chores' | 'appliances') => router.navigate(({ home: '/(tabs)', calendar: '/(tabs)/explore', chores: '/(tabs)/guide', appliances: '/(tabs)/manual' } as const)[tab]);
  const choreSource = snapshot.sharing ? 'shared' as const : 'personal' as const;
  const open = (choreId: string, entry?: DateTask['entry']) => router.navigate({ pathname: '/(tabs)/guide', params: { choreId, returnTo: 'calendar', scheduleId: entry?.id, scheduleDate: entry?.suggestedDate } });
  const timeZone = snapshot.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const renderTask = (task: DateTask, date: LocalDate, view: CalendarView) => {
    const chore = chores.get(task.choreId); if (!chore) return null;
    return <TaskCheckboxRow key={`${dateTaskKey(task)}:${date}`} compact narrowCalendar={view === 'three' || view === 'week' ? view : undefined} calendarTimeLabel={view === 'list' ? calendarChoreTimeLabel(task.entry?.calendarTime, timeZone) : undefined} contextLabel={task.entry?.calendarTimeIssue ? '時刻を確認' : undefined} chore={chore} completed={task.completed} source={choreSource} seasonalWork={task.entry?.seasonalWork ?? task.completion?.seasonalWork} executionWindow={task.entry ? { start: task.entry.windowStart, end: task.entry.windowEnd } : task.completion?.scheduledWindowStart && task.completion?.scheduledWindowEnd ? { start: task.completion.scheduledWindowStart, end: task.completion.scheduledWindowEnd } : undefined}
      onOpen={() => open(chore.id, task.completed ? undefined : task.entry)} onChangeDate={choreSource === 'personal' && !task.completed && task.entry ? () => router.navigate({ pathname: '/calendar-chore-date', params: { choreId: chore.id, entryId: task.entry!.id } }) : undefined} onToggle={completion.canToggle(task) ? () => void completion.toggle(task) : undefined} />;
  };
  return <SafeAreaView stableTopInset edges={['top']} style={styles.safe} onLayout={finishStartupDisplay}>
    <PlannerCalendar agendaDataRevision={snapshot} today={today} timeZone={timeZone} selectedDate={selectedDate} onSelectDate={setSelectedDate} local={local}
      timedChores={snapshot.scheduleEntries.flatMap(entry => entry.calendarTime && chores.has(entry.choreId) ? [{ id: entry.id, name: chores.get(entry.choreId)!.name, ...entry.calendarTime, onOpen: () => choreSource === 'personal' ? router.navigate({ pathname: '/calendar-chore-date', params: { choreId: entry.choreId, entryId: entry.id } }) : open(entry.choreId) }] : [])}
      busy={completion.pending.size > 0} onNavigate={navigate} weatherDays={forecast.week?.days}
      loadSearchChores={() => [...new Set([...snapshot.scheduleEntries.map(row => row.suggestedDate),
        ...snapshot.completions.map(row => completionHistoryDay(row, snapshot.timeZone)), ...longDates])].flatMap(date => [
        ...rowsFor(date).map(task => ({ key: `personal:${dateTaskKey(task)}:${date}`, title: chores.get(task.choreId)?.name ?? '', date, source: choreSource,
          ...(task.entry?.calendarTime ? timedCalendarChoreSearchTarget(task.entry.id, task.entry.calendarTime.start, timeZone) : {}) })),
        ...tentativeFor(date).map(row => ({ key: `personal:${row.entry.id}`, title: row.chore.name, date, source: choreSource })),
      ])} searchChoresIncomplete
      extendedChoreDates={longDates}
      wasteSchedules={snapshot.wasteSchedules} hiddenWasteKeys={snapshot.hiddenWasteOccurrenceKeys}
      dayInfo={date => {
        const rows = rowsFor(date);
        const tentative = tentativeFor(date);
        let pending = tentative.length;
        let minutes = tentative.reduce((sum, row) => sum + (row.chore.estimatedMinutes ?? 0), 0);
        for (const task of rows) if (!task.completed) {
          pending++;
          minutes += chores.get(task.choreId)?.estimatedMinutes ?? 0;
        }
        return { loaded: date <= displayThrough || longDates.has(date), pending, total: rows.length + tentative.length, minutes };
      }}
      existingChores={snapshot.chores.filter(chore => chore.enabled && !chore.archived).map(chore => ({ id: chore.id, name: chore.name, minutes: chore.estimatedMinutes, onOpen: () => open(chore.id) }))}
      notice={error || completion.error ? <View style={styles.notice}><Text accessibilityRole="alert" style={styles.error}>{completion.error ?? error}</Text><AppButton title={completion.recoveryLabel ?? '表示を再読込'} variant="quiet" compact disabled={completion.pending.size > 0 || completion.reading} onPress={() => void completion.retryRead()} /></View> : null}
      renderChores={(date, view) => {
        const tasks = rowsFor(date); const previews = tentativeFor(date);
        if (view === 'month') return <MonthChoreRows rows={[
          ...tasks.map(task => ({ key: dateTaskKey(task), name: chores.get(task.choreId)?.name ?? '家事', completed: task.completed })),
          ...previews.map(row => ({ key: row.entry.id, name: row.chore.name, completed: false })),
        ]} />;
        return <View style={styles.tasks}>{tasks.map(task => renderTask(task, date, view))}{previews.map(row => <TaskCheckboxRow key={row.entry.id} compact narrowCalendar={view === 'three' || view === 'week' ? view : undefined} provisional chore={row.chore} contextLabel="次回の仮予定" onOpen={() => open(row.chore.id)} executionWindow={{ start: row.entry.windowStart, end: row.entry.windowEnd }} />)}
          {!tasks.length && !previews.length ? <Text style={styles.caption}>この日の家事はありません。</Text> : null}</View>;
      }} />
    {completion.undoAvailable ? <View style={styles.toast}><CompletionToast onUndo={() => void completion.undoLast()} /></View> : null}
  </SafeAreaView>;
}
const styles = StyleSheet.create({ safe: { flex: 1, backgroundColor: palette.background }, notice: { padding: 10, gap: 6 }, error: { ...typography.caption, color: palette.warning },
  caption: { ...typography.caption, color: palette.muted }, tasks: { gap: 0 },
  toast: { position: 'absolute', bottom: 8, left: 0, right: 0 },
});
