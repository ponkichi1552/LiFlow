import { choreOccurrenceName } from '../../../domain/chores/occurrence-name.ts';
import { addDays } from '../../../domain/scheduling/local-date.ts';
import type { LocalDate } from '../../../domain/shared/types';
import type { LoadOrder, TaskPriority } from '../../../domain/scheduling/task-priority';
import type { V2GroupScreenModel } from '../v2/controller';
import type { V2PersonalPlan } from '../v2/personal-plan';
import { sharedLocalDate } from '../group-clock.ts';
import { HOME_CHORE_PREVIEW_LIMIT, homeChoreTitlesWithMultipleSources, homeUpcomingRange, isHomeTaskExpired, type HomeWeekScope } from '../../planner/home-presentation.ts';
import { homeSummary } from '../../planner/home-summary.ts';
import { v2CalendarProjection } from './calendar-projection.ts';
import { v2HomeUpcomingRows, type V2HomeUpcomingRow } from './home-upcoming.ts';
import type { V2PrivateOverlayState } from './private-overlay';
import { createV2RoundVisibility, v2CanShowCompletion, v2HomeCompletionDay, v2IsHomeSubject } from './round-visibility.ts';
import { orderTaskRows } from './task-order.ts';

export function buildHomeRows(
  model: V2GroupScreenModel, personal: V2PersonalPlan, privateOverlay: V2PrivateOverlayState | undefined,
  weekScope: HomeWeekScope, order: LoadOrder, completionValues: ReadonlyMap<string, boolean>, expiredExpanded: boolean, todayExpanded = false, moreExpired = false,
) {
  const asOfDate = model.plan.range.asOfDate;
  const recommendations = new Map(personal.recommendations.map(entry => [entry.subjectOccurrenceId, entry]));
  const entries = model.plan.occurrences.flatMap((round) => round.subjects.filter((subject) => subject.required && v2IsHomeSubject(model.viewerUserId, round, subject)).map((subject) => ({ round, subject })));
  const range = homeUpcomingRange(asOfDate, weekScope);
  const allUpcomingDates = { from: addDays(asOfDate, 1), through: homeUpcomingRange(asOfDate, 'next').through };
  const projection = v2CalendarProjection(model, personal, completionValues, false, { from: asOfDate, through: allUpcomingDates.through }, { forHome: true });
  const today = projection.byDate.get(asOfDate) ?? [];
  const visibility = createV2RoundVisibility(model);
  const choreById = new Map(model.plan.chores.map(chore => [chore.id, chore]));
  const sharedExpired = entries.filter(({ round, subject }) => {
    if (!subject.completed) return subject.showExpiredOnHome;
    const visible = visibility(round, subject);
    const { showStatus, relatedWork } = visible;
    if (!showStatus) return false;
    const completion = relatedWork.find(record => subject.completionOperationIds.includes(record.operationId) && record.active
      && record.outcome === 'completed' && record.acceptance === 'accepted' && v2CanShowCompletion(model, record));
    if (!isHomeTaskExpired(completion?.schedule?.windowEnd ?? subject.executionWindowEnd, asOfDate)) return false;
    if (completionValues.get(`shared:${subject.id}`) === false) return true;
    // Keep a local, unacknowledged check in its overdue section until its actual day is confirmed.
    return !v2HomeCompletionDay(model, subject, visible) && completion && !completion.performedTimeConfirmed
      && sharedLocalDate(new Date(completion.performedAt), model.plan.timeZone) === asOfDate;
  }).map(item => ({ ...item, source: 'shared' as const, key: `shared:${item.subject.id}` }));
  const waste = (model.waste?.occurrences ?? []).filter(entry => entry.occurrence.date === asOfDate && entry.hidden !== true);
  const candidates = [
    ...today.filter(entry => entry.subject.automaticBacklog !== 'later' || entry.confirmedHomeDate === asOfDate).map((entry) => ({ source: 'shared' as const, key: `shared:${entry.subject.id}`, ...entry })),
    ...(privateOverlay?.status === 'ready' ? privateOverlay.home.filter(row => !row.completed || !(row.legacyOwnerDate ?? row.completedDate) || (row.legacyOwnerDate ?? row.completedDate) === privateOverlay.today) : []).map((row) => ({ source: 'personal' as const, key: row.key, row }))];
  type HomeTask = (typeof candidates | typeof sharedExpired)[number];
  const priority = (item: HomeTask): TaskPriority & { asOfDate?: LocalDate; estimatedMinutes?: number } => item.source === 'personal'
      ? { completed: completionValues.get(item.key) ?? item.row.completed, load: item.row.chore.load, estimatedMinutes: item.row.chore.estimatedMinutes, recommendedDate: item.row.suggestedDate, windowStart: item.row.windowStart, windowEnd: item.row.windowEnd, asOfDate: privateOverlay?.status === 'ready' ? privateOverlay.today : undefined }
      : { completed: visibility(item.round, item.subject).showStatus && (completionValues.get(item.key) ?? item.subject.completed),
        load: choreById.get(item.round.choreId)?.load ?? 'light', estimatedMinutes: choreById.get(item.round.choreId)?.estimatedMinutes, recommendedDate: recommendations.get(item.subject.id)?.date ?? item.subject.suggestedDate, windowStart: item.subject.executionWindowStart, windowEnd: item.subject.executionWindowEnd };
  const allHomeRows = orderTaskRows(candidates, model.plan.range.asOfDate, priority, order);
  const privateExpired = allHomeRows.filter(item => item.source === 'personal'
    && !(item.row.completed && (item.row.legacyOwnerDate ?? item.row.completedDate) && completionValues.get(item.key) !== false) && isHomeTaskExpired(
    item.row.windowEnd, privateOverlay?.status === 'ready' ? privateOverlay.today : asOfDate));
  const expiredKeys = new Set([...sharedExpired, ...privateExpired].map(item => item.key));
  const homeRows = allHomeRows.filter(item => !expiredKeys.has(item.key));
  const titleFor = (row: HomeTask | V2HomeUpcomingRow) =>
    row.source === 'personal' ? choreOccurrenceName(row.row.chore.name, row.row.seasonalWork) : choreById.get(row.round.choreId)?.name;
  const allUpcoming = v2HomeUpcomingRows(model, projection, privateOverlay, allUpcomingDates, order, completionValues);
  const upcoming = allUpcoming.filter(group => range.from <= group.date && group.date <= range.through);
  const upcomingKnown = model.plan.range.through >= allUpcomingDates.through && privateOverlay?.status !== 'unavailable'
    && (privateOverlay?.status !== 'ready' || privateOverlay.range.through >= allUpcomingDates.through);
  const total = homeRows.length;
  const expired = [...sharedExpired, ...privateExpired];
  const onlyExpired = total === 0 && expired.length > 0;
  const expiredRows = expiredExpanded || onlyExpired ? orderTaskRows(expired, model.plan.range.asOfDate, priority, order) : [];
  type HomeListItem = { kind: 'today' | 'expired'; key: string; item: HomeTask; showSource: boolean }
    | { kind: 'upcoming'; key: string; item: V2HomeUpcomingRow; showSource: boolean }
    | { kind: 'weeks' | 'emptyToday' | 'emptyWeek' | 'expiredHeading' | 'todayMore' | 'expiredMore'; key: string } | { kind: 'upcomingDate'; key: string; date: LocalDate };
  const labelSources = <Row extends HomeTask | V2HomeUpcomingRow>(rows: readonly Row[], expanded = true) => {
    const duplicates = homeChoreTitlesWithMultipleSources(expanded ? rows : rows.slice(0, HOME_CHORE_PREVIEW_LIMIT), titleFor);
    return (item: Row) => duplicates.has(titleFor(item) ?? '');
  };
  const showTodaySource = labelSources(homeRows, todayExpanded);
  const showExpiredSource = labelSources(expiredRows, moreExpired);
  const todayRows = homeRows.map(item => ({ kind: 'today' as const, key: `today:${item.key}`, item, showSource: showTodaySource(item) }));
  const overdueRows = expiredRows.map(item => ({ item, kind: 'expired' as const, key: `expired:${item.key}`, showSource: showExpiredSource(item) }));
  const visible = (rows: HomeListItem[], expanded: boolean, kind: 'todayMore' | 'expiredMore'): HomeListItem[] => rows.length <= HOME_CHORE_PREVIEW_LIMIT ? rows : [
    ...rows.slice(0, HOME_CHORE_PREVIEW_LIMIT),
    { kind, key: kind },
    ...(expanded ? rows.slice(HOME_CHORE_PREVIEW_LIMIT) : []),
  ];
  const listRows: HomeListItem[] = [
    ...visible(todayRows, todayExpanded, 'todayMore'),
    ...(!homeRows.length && !expired.length ? [{ kind: 'emptyToday' as const, key: 'emptyToday' }] : []),
    ...(expired.length ? [{ kind: 'expiredHeading' as const, key: 'expiredHeading' }] : []),
    ...visible(overdueRows, moreExpired, 'expiredMore'),
    ...(allUpcoming.length ? [{ kind: 'weeks' as const, key: 'weeks' }] : []),
    ...upcoming.flatMap(({ date, rows }): HomeListItem[] => {
      const showSource = labelSources(rows);
      return [{ kind: 'upcomingDate', key: `date:${date}`, date },
        ...rows.map(item => ({ kind: 'upcoming' as const, key: `upcoming:${item.key}`, item, showSource: showSource(item) }))];
    }),
    ...(allUpcoming.length && !upcoming.length && upcomingKnown ? [{ kind: 'emptyWeek' as const, key: 'emptyWeek' }] : []),
  ];
  const done = homeRows.filter(item => item.source === 'personal' ? completionValues.get(item.key) ?? item.row.completed
    : item.source === 'shared' && visibility(item.round, item.subject).showStatus && (completionValues.get(item.key) ?? item.subject.completed)).length;
  const summary = homeSummary(total, done);
  const mixedSources = listRows.some(row => 'item' in row && row.item.source === 'personal')
    && listRows.some(row => 'item' in row && row.item.source === 'shared');
  return { listRows, waste, expiredCount: expired.length, onlyExpired, recommendations, total, done, summary, mixedSources };
}
