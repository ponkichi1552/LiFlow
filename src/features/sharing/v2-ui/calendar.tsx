import { router } from 'expo-router';
import { SharedCalendarConflicts } from './calendar-conflicts';
import { useGroupCalendar } from './use-group-calendar';
import type { V2MutationOutcome } from './mutation-outcome';
import { orderTaskRows } from './task-order';
import { createV2RoundVisibility } from './round-visibility';
import type { CompletionFeedback } from './completion-feedback';
import { useMemo, type ReactElement } from 'react';
import { addDays } from '../../../domain/scheduling/local-date';
import { Text, View } from 'react-native';
import { AppButton, Card, palette, typography } from '../../../components/planner-ui';
import type { LocalDate } from '../../../domain/shared/types';
import { sharedLocalDate } from '../group-clock';
import type { V2GroupController, V2GroupScreenModel } from '../v2/controller';
import type { V2PersonalPlan } from '../v2/personal-plan';
import { v2CalendarMonthBounds, v2CalendarProjection } from './calendar-projection';
import { V2RoundCard } from './round-card';
import { privateOverlayForViewer, privateOverlayCalendarRows, privateOverlayCalendarDates } from './private-overlay';
import type { V2PrivateOverlayState, V2PrivateTaskSource } from './private-overlay';
import { V2PrivateTaskCard } from './private-task-card';
import { createV2WasteCalendarProjector } from '../v2/calendar-waste-policy.ts';
import type { V2WasteOccurrence as V2WasteEntry } from '../v2/waste-state';
import { PlannerCalendar } from '../../calendar/planner-calendar';
import { MonthChoreRows } from '../../calendar/month-chore-popover';
import type { CalendarDayInfo, PlannerCalendarProps } from '../../calendar/planner-calendar';
import type { LocalCalendarBinding } from '../../calendar/use-local-calendar';
import { calendarChoreDisplayThrough } from '../../calendar/chore-display-range';
import { timedCalendarChoreSearchTarget } from '../../calendar/timed-chores';
import type { GuideSchedule } from '../../planner/scheduled-day-reason';
import { V2CalendarChoreRegistration } from './calendar-chore-registration';
import type { V2DateFormProps } from './date-form';

export function V2Calendar({ model, personal, privateOverlay: privateValue, privateSource, month, selectedDate, busy, actions, run, onMonth, onReloadMonth = onMonth, onSelectDate, onRound, onDate, header, feedback, local: personalLocal, onNavigate, perform, workspaceName, onGuide, readOwnCalendar, weatherDays }: {
  perform?: (work: () => Promise<unknown>) => Promise<V2MutationOutcome>; onGuide?: (choreId: string, source: 'shared' | 'personal', schedule?: GuideSchedule) => void; feedback?: CompletionFeedback; local?: LocalCalendarBinding; onNavigate?: PlannerCalendarProps['onNavigate']; workspaceName?: string;
  model: V2GroupScreenModel; personal?: V2PersonalPlan; month: LocalDate; selectedDate: LocalDate; busy: boolean;
  actions: V2GroupController['actions']; run: (work: () => Promise<unknown>) => Promise<void>;
  onMonth: (month: LocalDate) => void; onReloadMonth?: (month: LocalDate) => void; onSelectDate: (date: LocalDate) => void;
  onRound: (occurrenceId: string, subjectId: string, anchorDate: LocalDate) => void; header?: ReactElement;
  onDate?: (occurrenceId: string, subjectId: string, targetDate: LocalDate, anchorDate: LocalDate) => void;
  privateOverlay?: V2PrivateOverlayState; privateSource?: V2PrivateTaskSource;
  readOwnCalendar?: V2DateFormProps['readOwnCalendar'];
  weatherDays?: PlannerCalendarProps['weatherDays'];
}) {
  const local = useGroupCalendar(personalLocal, model, actions, perform, workspaceName ?? '共有グループ');
  const wastePlan = model.waste;
  const wastePolicy = wastePlan?.calendarPolicy;
  const wasteRows = wastePlan?.rows;
  const wasteSchedules = wastePlan?.schedules;
  const loadedWasteHiddenKeys = wastePlan?.hiddenKeys;
  const completeWastePolicy = wastePolicy?.complete === true;
  const wasteProjector = useMemo(() => wastePolicy?.complete && wasteRows && wasteSchedules
    ? createV2WasteCalendarProjector(wastePolicy, wasteRows, wasteSchedules) : undefined, [wastePolicy, wasteRows, wasteSchedules]);
  const hiddenWasteKeys = useMemo(() => wastePolicy?.complete
    ? wastePolicy.exceptions.filter(entry => entry.hidden === true).map(entry => entry.key) : loadedWasteHiddenKeys, [wastePolicy, loadedWasteHiddenKeys]);
  const wasteForDate = (date: LocalDate): V2WasteEntry[] => {
    if (!wastePlan) return [];
    if (!completeWastePolicy || !wastePolicy) return wastePlan.occurrences.filter(entry => entry.occurrence.date === date);
    return wasteProjector?.(date, date) ?? [];
  };
  // Feedback is tiny. Snapshot its contents so a cleared/reused map cannot leave
  // cached counts behind after an optimistic completion is rolled back.
  const completionRevision = JSON.stringify([...(feedback?.values ?? [])]);
  const completionValues = useMemo(() => new Map<string, boolean>(JSON.parse(completionRevision)), [completionRevision]);
  const choreThrough = calendarChoreDisplayThrough(model.plan.range.asOfDate);
  const nextLong = useMemo(() => {
    if (model.calendarLong) return model.calendarLong;
    const byChore = new Map<string, typeof model.plan.occurrences[number]>();
    for (const round of [...model.plan.occurrences].sort((a, b) => a.anchorDate.localeCompare(b.anchorDate))) {
      if (!round.configuration.monthly && round.configuration.intervalDays >= 90 && !byChore.has(round.choreId) && round.subjects.some(subject => subject.required && !subject.completed
        && (subject.subjectUserId === null || subject.subjectUserId === model.viewerUserId) && subject.executionWindowEnd >= model.plan.range.asOfDate)) byChore.set(round.choreId, round);
    }
    return [...byChore.values()];
  }, [model]);
  const projection = useMemo(() => {
    const ids = new Set(nextLong.map(round => round.id));
    const rounds = [...new Map([...model.plan.occurrences, ...nextLong].map(round => [round.id, round])).values()]
      .filter(round => round.configuration.monthly || round.configuration.intervalDays < 90 || round.anchorDate < model.plan.range.asOfDate || round.completed || ids.has(round.id));
    const through = nextLong.flatMap(round => round.subjects.map(subject => subject.suggestedDate)).reduce((last, date) => date > last ? date : last, choreThrough);
    const rows = v2CalendarProjection({ ...model, plan: { ...model.plan, occurrences: rounds, range: { ...model.plan.range, through } } }, personal, completionValues, true,
      { from: model.plan.range.from < choreThrough ? model.plan.range.from : choreThrough, through });
    for (const [date, entries] of rows.byDate) if (date > choreThrough) {
      const selected = entries.filter(entry => ids.has(entry.round.id));
      rows.byDate.set(date, selected);
      rows.counts.set(date, selected.filter(entry => entry.counted).length);
    }
    return rows;
  }, [model, personal, completionValues, choreThrough, nextLong]);
  const privateOverlay = privateOverlayForViewer(privateValue, model.viewerUserId);
  const privateRowsByDate = useMemo(() => {
    const result = new Map<LocalDate, ReturnType<typeof privateOverlayCalendarRows>>();
    if (privateOverlay?.status !== 'ready') return result;
    const next = privateOverlay.calendarLongRows ?? [];
    const nextKeys = new Set(next.map(row => row.key));
    const longChores = new Set(next.map(row => row.chore.id));
    for (const date of privateOverlayCalendarDates(privateOverlay)) if (date <= choreThrough) result.set(date, privateOverlayCalendarRows(privateOverlay, date)
      .filter(row => date < privateOverlay.today || row.completed || !longChores.has(row.chore.id) || nextKeys.has(row.key)));
    for (const row of next) {
      const rows = new Map((result.get(row.date) ?? []).map(value => [value.key, value]));
      rows.set(row.key, row);
      result.set(row.date, [...rows.values()]);
    }
    return result;
  }, [privateOverlay, choreThrough]);
  const extendedDates = useMemo(() => new Set<LocalDate>([
    ...nextLong.flatMap(round => round.subjects.filter(subject => subject.required && (subject.subjectUserId === null || subject.subjectUserId === model.viewerUserId)).map(subject => subject.suggestedDate)),
    ...(privateOverlay?.status === 'ready' ? privateOverlay.calendarLongDates ?? [] : []),
  ]), [nextLong, privateOverlay, model.viewerUserId]);
  const privateReady = (date: LocalDate) => privateOverlay?.status === 'ready' && (privateOverlay.range.from <= date && privateOverlay.range.through >= date || privateOverlay.calendarLongDates?.includes(date) === true);
  const loaded = (date: LocalDate) => model.plan.initialized && (model.plan.range.from <= date && model.plan.range.through >= date || extendedDates.has(date));
  const wasteLoaded = (date: LocalDate) => completeWastePolicy || Boolean(model.waste && model.waste.range.from <= date && model.waste.range.through >= date);
  const visible = useMemo(() => createV2RoundVisibility(model), [model]);
  const chores = useMemo(() => new Map(model.plan.chores.map(chore => [chore.id, chore])), [model.plan.chores]);
  const dayInfo = useMemo(() => {
    const sharedReady = (date: LocalDate) => model.plan.initialized && (model.plan.range.from <= date && date <= model.plan.range.through || extendedDates.has(date));
    const personalReady = (date: LocalDate) => privateOverlay?.status === 'ready' && (privateOverlay.range.from <= date && date <= privateOverlay.range.through || privateOverlay.calendarLongDates?.includes(date) === true);
    const calculate = (date: LocalDate): CalendarDayInfo => {
      const shared = sharedReady(date) ? projection.byDate.get(date) ?? [] : [];
      const privateRows = privateRowsByDate.get(date) ?? [];
      const privatePending = privateRows.filter(row => !(completionValues.get(row.key) ?? row.completed)).length;
      return { loaded: sharedReady(date), partial: date <= choreThrough && Boolean(privateValue && !personalReady(date)), pending: (sharedReady(date) ? projection.counts.get(date) ?? 0 : 0) + privatePending,
        accessibilityCountLabel: `${sharedReady(date) ? `確認できる未完了の共有家事${projection.counts.get(date) ?? 0}件` : '予定は未取得'}${privateValue ? personalReady(date) || date > choreThrough ? `、個人家事${privatePending}件` : '、個人家事は未取得' : ''}`,
        total: shared.length + privateRows.length,
        minutes: shared.filter(entry => entry.counted).reduce((sum, entry) => sum + (chores.get(entry.round.choreId)?.estimatedMinutes ?? 0), 0)
          + privateRows.filter(row => !(completionValues?.get(row.key) ?? row.completed)).reduce((sum, row) => sum + (row.chore.estimatedMinutes ?? 0), 0) };
    };
    const summaries = new Map<LocalDate, CalendarDayInfo>();
    for (let day = model.plan.range.from; day <= model.plan.range.through && day <= choreThrough; day = addDays(day, 1)) summaries.set(day, calculate(day));
    if (privateOverlay?.status === 'ready') for (const day of privateOverlay.byDate.keys()) if (day <= choreThrough && !summaries.has(day)) summaries.set(day, calculate(day));
    for (const day of extendedDates) summaries.set(day, calculate(day));
    return (date: LocalDate) => summaries.get(date) ?? calculate(date);
  }, [model.plan.initialized, model.plan.range, projection, privateValue, privateOverlay, privateRowsByDate, chores, completionValues, choreThrough, extendedDates]);
  const existingChores = useMemo(() => {
    const names = new Set<string>();
    return model.plan.occurrences.flatMap(round => round.subjects.filter(subject => subject.required).flatMap(subject => {
      const chore = chores.get(round.choreId); const name = chore?.name ?? '共有家事';
      if (names.has(name)) return []; names.add(name);
      return [{ id: subject.id, name, minutes: chore?.estimatedMinutes, round }];
    }));
  }, [model.plan.occurrences, chores]);
  const entriesFor = (date: LocalDate) => orderTaskRows([
    ...(loaded(date) ? projection.byDate.get(date) ?? [] : []).map(entry => ({ source: 'shared' as const, key: `shared:${entry.id}`, entry })),
    ...(privateRowsByDate.get(date) ?? []).map(row => ({ source: 'personal' as const, key: row.key, row })),
  ], model.plan.range.asOfDate, item => item.source === 'personal'
    ? { completed: feedback?.values.get(item.key) ?? item.row.completed, load: item.row.chore.load, recommendedDate: item.row.suggestedDate, windowStart: item.row.windowStart, windowEnd: item.row.windowEnd, asOfDate: privateOverlay?.status === 'ready' ? privateOverlay.today : undefined }
    : { completed: visible(item.entry.round, item.entry.subject).showStatus && (feedback?.values.get(item.key) ?? item.entry.subject.completed),
      load: chores.get(item.entry.round.choreId)?.load ?? 'light', recommendedDate: item.entry.recommendation?.date ?? item.entry.subject.suggestedDate, windowStart: item.entry.subject.executionWindowStart, windowEnd: item.entry.subject.executionWindowEnd });
  const caption = { ...typography.caption, color: palette.muted };
  const timedChores = [
    ...model.plan.occurrences.flatMap(round => round.subjects.flatMap(subject => {
      const formal = subject.formalDate;
      const target = formal.kind === 'manual' && formal.mode === 'fixed' && formal.target.precision === 'interval' ? formal.target : null;
      if (!subject.required || subject.subjectUserId !== null && subject.subjectUserId !== model.viewerUserId || !target) return [];
      const start = Date.parse(target.start); const end = Date.parse(target.end);
      return [{ id: subject.id, name: chores.get(round.choreId)?.name ?? '家事', start, end, onOpen: () => onDate
        ? onDate(round.id, subject.id, sharedLocalDate(new Date(start), model.plan.timeZone), round.anchorDate)
        : onRound(round.id, subject.id, round.anchorDate) }];
    })),
    ...[...privateRowsByDate.values()].flat().filter(row => row.calendarTime).map(row => ({
      id: `personal:${row.entryId ?? row.key}`, name: row.chore.name, ...row.calendarTime!, onOpen: () => row.entryId && !row.completed && !row.provisional ? router.navigate({ pathname: '/calendar-chore-date', params: { choreId: row.chore.id, entryId: row.entryId } }) : onGuide?.(row.chore.id, 'personal'),
    })),
  ];
  const range = v2CalendarMonthBounds(month);
  const rangeEnd = range.through < choreThrough ? range.through : choreThrough;
  const sharedUnavailable = !loaded(range.from) || !loaded(rangeEnd);
  const personalUnavailable = Boolean(privateValue && range.from <= rangeEnd
    && (!privateReady(range.from) || !privateReady(rangeEnd)));
  const missing = sharedUnavailable ? personalUnavailable ? '個人の家事・共有予定' : '共有予定' : personalUnavailable ? '個人の家事' : null;
  return <PlannerCalendar agendaDataRevision={model} today={model.plan.range.asOfDate} timeZone={model.plan.timeZone} selectedDate={selectedDate} local={local} busy={busy} workspaceName={workspaceName}
    timedChores={timedChores} weatherDays={weatherDays}
    loadSearchChores={() => {
      const timed = new Map(timedChores.map(chore => [chore.id, timedCalendarChoreSearchTarget(chore.id, chore.start, model.plan.timeZone)]));
      return [...[...projection.byDate].flatMap(([date, rows]) => loaded(date) ? rows.map(entry => {
        const target = timed.get(entry.subject.id);
        return { key: target?.timedChoreId ?? `shared:${entry.id}:${date}`, title: chores.get(entry.round.choreId)?.name ?? '共有家事', date, source: 'shared' as const, ...target };
      }) : []), ...[...privateRowsByDate].flatMap(([date, rows]) => rows.map(row => ({ key: row.key, title: row.chore.name, date,
        source: 'personal' as const, ...timed.get(`personal:${row.entryId ?? row.key}`) })))];
    }} searchChoresIncomplete
    extendedChoreDates={extendedDates}
    onSelectDate={onSelectDate} onMonth={onMonth} monthLoaded={target => { const grid = v2CalendarMonthBounds(target); const through = grid.through < choreThrough ? grid.through : choreThrough;
      return loaded(grid.from) && loaded(through) && Boolean(wasteLoaded(grid.from) && wasteLoaded(through))
        && (privateOverlay?.status !== 'ready' || Boolean(privateReady(grid.from) && privateReady(through))); }}
    onNavigate={onNavigate} renderChoreRegistration={sheet => <V2CalendarChoreRegistration {...sheet} local={local} model={model} actions={actions} busy={busy} run={run} readOwnCalendar={readOwnCalendar} />}
    notice={<View>{header}<SharedCalendarConflicts model={model} actions={actions} busy={busy} run={run} />
      {missing && !busy ? <View style={{ paddingHorizontal: 12 }}>
        <Text accessibilityRole="alert" style={caption}>{missing}を一部表示できません。</Text>
        <AppButton title="この月を再読込" variant="quiet" compact onPress={() => onReloadMonth(range.month)} />
      </View> : null}
    </View>}
    wasteSchedules={wasteSchedules} hiddenWasteKeys={hiddenWasteKeys}
    wasteLoaded={date => Boolean(wasteLoaded(date))}
    dayInfo={dayInfo}
    existingChores={existingChores.map(({ round, ...chore }) => ({ ...chore,
      onOpen: () => onGuide ? onGuide(round.choreId, 'shared') : onRound(round.id, chore.id, round.anchorDate) }))}
    wasteLabelsForDate={date => wasteForDate(date).filter(entry => entry.hidden !== true).map(entry => entry.occurrence.label)}
    renderChores={(date, view) => {
      const entries = entriesFor(date);
      if (view === 'month') return <MonthChoreRows rows={entries.map(item => ({ key: item.key, source: item.source,
        name: item.source === 'personal' ? item.row.chore.name : chores.get(item.entry.round.choreId)?.name ?? '共有家事',
        completed: item.source === 'personal' ? completionValues.get(item.key) ?? item.row.completed
          : visible(item.entry.round, item.entry.subject).showStatus ? item.entry.completed : undefined,
      }))} />;
      const mixedSources = entries.some(item => item.source === 'personal') && entries.some(item => item.source === 'shared');
      const narrowCalendar = view === 'three' || view === 'week' ? view : undefined;
      return <View testID="calendar-chore-list">
        {!entries.length && loaded(date) && (!privateValue || date > choreThrough || privateReady(date)) && !busy ? <Card><Text style={caption}>この日の共有家事はありません。</Text></Card> : null}
        {entries.map(item =>
          item.source === 'personal' ? <V2PrivateTaskCard key={item.key} compact narrowCalendar={narrowCalendar} row={item.row} today={privateOverlay?.status === 'ready' ? privateOverlay.today : undefined} source={privateSource} busy={busy} run={run} feedback={feedback} mixedSources={mixedSources} showCalendarTime={view === 'list'} timeZone={privateOverlay?.status === 'ready' ? privateOverlay.timeZone : model.plan.timeZone}
            onOpen={onGuide ? (...schedule) => onGuide(item.row.chore.id, 'personal', ...schedule) : undefined} />
            : <V2RoundCard key={item.key} compact narrowCalendar={narrowCalendar} model={model} round={item.entry.round} subject={item.entry.subject} recommendation={item.entry.recommendation} actions={actions} busy={busy} run={run} feedback={feedback} mixedSources={mixedSources} showCalendarTime={view === 'list'}
              onDate={onDate ? () => onDate(item.entry.round.id, item.entry.subject.id, date, item.entry.round.anchorDate) : undefined}
              onOpen={(...schedule) => onGuide ? onGuide(item.entry.round.choreId, 'shared', ...schedule) : onRound(item.entry.round.id, item.entry.subject.id, item.entry.round.anchorDate)} />)}
      </View>;
    }}
  />;
}
