import type { ChoreCompletion, ChoreDefinition, ChoreScheduleEntry } from '../../domain/chores/types';
import type { LocalDate } from '../../domain/shared/types';
import type { PlannerSnapshot } from '../../platform/storage/repository';
import { compareDateOccurrence, type DateTask } from '../../domain/scheduling/date-tasks.ts';
import { completionMatchesEntry } from '../../domain/scheduling/completion-matching.ts';
import { addDays, weekdayOf } from '../../domain/scheduling/local-date.ts';
import { scopedDateTaskKey } from './task-mutations.ts';
import { orderTaskRows } from '../../domain/scheduling/task-row-order.ts';
import type { LoadOrder } from '../../domain/scheduling/task-priority';

export interface HomeTaskRow {
  key: string; source: 'personal' | 'shared'; task: DateTask; chore: ChoreDefinition; today: LocalDate;
}
export function homeChoreTitlesWithMultipleSources<Row extends Pick<HomeTaskRow, 'source'>>(
  rows: readonly Row[], nameFor: (row: Row) => string | undefined,
) {
  const firstSources = new Map<string, HomeTaskRow['source']>();
  const duplicates = new Set<string>();
  for (const row of rows) {
    const name = nameFor(row);
    if (!name) continue;
    const firstSource = firstSources.get(name);
    if (firstSource === undefined) firstSources.set(name, row.source);
    else if (firstSource !== row.source) duplicates.add(name);
  }
  return duplicates;
}
export const HOME_CHORE_PREVIEW_LIMIT = 7;
export type HomeWeekScope = 'current' | 'next';
export function homeEmptyRecommendations(scope: HomeWeekScope, sharedOnly = false) {
  const week = scope === 'current' ? '今週' : '来週';
  return `${week}の${sharedOnly ? '共有家事の' : ''}おすすめはありません。`;
}

export function legacyHomeChores(snapshot: PlannerSnapshot, viewer: string | null | undefined) {
  if (!snapshot.sharing) return snapshot.chores;
  const hidden = new Set<string>();
  const assignedToViewer = new Set<string>();
  for (const { choreId, memberIds } of snapshot.assignments) {
    if (viewer && memberIds.includes(viewer)) assignedToViewer.add(choreId);
    else if (memberIds.length) hidden.add(choreId);
  }
  for (const issue of snapshot.sharing.issues) if (issue.entityType === 'assignment'
    && (issue.kind === 'conflict' || issue.kind === 'orphanAssignment' && !assignedToViewer.has(issue.entityId))) hidden.add(issue.entityId);
  return hidden.size ? snapshot.chores.filter(chore => !hidden.has(chore.id)) : snapshot.chores;
}
/** Today includes the final execution day. Undo uses the original window even before the refreshed plan arrives. */
export function isHomeTaskExpired(windowEnd: LocalDate | undefined, today: LocalDate): boolean {
  return windowEnd !== undefined && windowEnd < today;
}
export function homeUpcomingRange(today: LocalDate, scope: HomeWeekScope) {
  const end = addDays(today, 7 - weekdayOf(today));
  return scope === 'current' ? { from: addDays(today, 1), through: end }
    : { from: addDays(end, 1), through: addDays(end, 7) };
}

/** Never merge definitions by chore ID: built-in IDs can be equal in separate databases. */
export function homeTaskRows(tasks: readonly DateTask[], chores: readonly ChoreDefinition[], source: HomeTaskRow['source'], today: LocalDate): HomeTaskRow[] {
  const byId = new Map(chores.map(chore => [chore.id, chore]));
  return tasks.flatMap(task => {
    const chore = byId.get(task.choreId);
    const householdId = task.entry?.householdId ?? task.completion?.householdId;
    const scoped = { ...task, completionScope: source };
    return chore && chore.householdId === householdId ? [{ key: scopedDateTaskKey(scoped), source, task: scoped, chore, today }] : [];
  });
}

export function orderHomeTaskRows(rows: readonly HomeTaskRow[], today: LocalDate, order: LoadOrder) {
  return orderTaskRows(rows, today, row => ({ completed: row.task.completed, load: row.chore.load, estimatedMinutes: row.chore.estimatedMinutes,
    recommendedDate: row.task.suggestedDate, windowStart: row.task.entry?.windowStart ?? row.task.completion?.scheduledWindowStart, windowEnd: row.task.entry?.windowEnd ?? row.task.completion?.scheduledWindowEnd, asOfDate: row.today }), order);
}

/** A window describes one occurrence, not one new chore on every available day. */
export function homeUpcomingTasks(entries: readonly ChoreScheduleEntry[], completions: readonly ChoreCompletion[],
  from: LocalDate, through: LocalDate, chores: readonly ChoreDefinition[]): DateTask[] {
  const active = new Map(chores.filter(chore => chore.enabled && !chore.archived).map(chore => [chore.id, chore.householdId]));
  const completedEntries = new Set<string>();
  const legacy = new Map<string, ChoreCompletion[]>();
  for (const record of completions) {
    if (record.outcome !== 'completed' || active.get(record.choreId) !== record.householdId) continue;
    if (record.scheduleEntryId) {
      completedEntries.add(JSON.stringify([record.choreId, record.scheduleEntryId]));
    } else {
      const rows = legacy.get(record.choreId) ?? [];
      rows.push(record);
      legacy.set(record.choreId, rows);
    }
  }
  const selected = new Map<string, DateTask>();
  for (const entry of entries) {
    if (active.get(entry.choreId) !== entry.householdId) continue;
    const { suggestedDate } = entry;
    if (suggestedDate < from || suggestedDate > through) continue;
    if (completedEntries.has(JSON.stringify([entry.choreId, entry.id]))
      || legacy.get(entry.choreId)?.some(record => completionMatchesEntry(record, entry))) continue;
    const task = { id: entry.id, choreId: entry.choreId, suggestedDate, entry, completed: false };
    const key = JSON.stringify([entry.choreId, suggestedDate, entry.seasonalWork ?? null]);
    const prior = selected.get(key);
    const choice = (value: DateTask) => ({ ...value, completedOnDate: false,
      inWindow: Boolean(value.entry && value.entry.windowStart <= suggestedDate && suggestedDate <= value.entry.windowEnd) });
    if (!prior || compareDateOccurrence(choice(task), choice(prior), suggestedDate) < 0) selected.set(key, task);
  }
  return [...selected.values()];
}
