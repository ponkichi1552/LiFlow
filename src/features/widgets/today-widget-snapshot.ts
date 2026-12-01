import type { ChoreCompletion, ChoreDefinition, ChoreScheduleEntry } from '@/domain/chores/types';
import type { LocalDate } from '@/domain/shared/types';
import { createDateTaskSelector } from '@/domain/scheduling/date-tasks';
import type { NextChoreWidgetSnapshot, TodayWidgetChore } from '@/features/widgets/contracts';
import { choreOccurrenceName } from '../../domain/chores/occurrence-name.ts';
import { addDays, formatJapaneseDate } from '../../domain/scheduling/local-date.ts';
import { sharedDateAtTime } from '../sharing/group-clock.ts';

export function createTodayWidgetSnapshot(
  entries: readonly ChoreScheduleEntry[],
  chores: readonly (Pick<ChoreDefinition, 'id' | 'name'> & Partial<Pick<ChoreDefinition, 'enabled' | 'archived' | 'estimatedMinutes'>>)[],
  completions: readonly ChoreCompletion[],
  today: LocalDate,
  updatedAt: string,
  timeZone?: string,
): NextChoreWidgetSnapshot {
  const tasksOn = createDateTaskSelector(entries, completions, chores);
  const tasks = tasksOn(today, 1, true)
    .sort((left, right) => Number(left.completed) - Number(right.completed)
      || urgency(left.entry?.status ?? 'scheduled') - urgency(right.entry?.status ?? 'scheduled')
      || left.suggestedDate.localeCompare(right.suggestedDate));
  const byId = new Map(chores.map(chore => [chore.id, chore]));
  const unresolvedRows = tasks.map(task => {
    const chore = byId.get(task.choreId);
    if (!chore) return null;
    const minutes = chore.estimatedMinutes;
    return { id: task.id, name: choreOccurrenceName(chore.name, task.entry?.seasonalWork ?? task.completion?.seasonalWork),
      completed: task.completed, ...(typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0 ? { estimatedMinutes: minutes } : {}) };
  });
  const rows = unresolvedRows.filter((row): row is TodayWidgetChore => row !== null);
  // Keep the next tasks available for successive widget completions without reopening the app.
  const queued = rows.slice(0, 12);
  const tomorrow = addDays(today, 1);
  const nextWeek = addDays(today, 7);
  const futureDates = [...new Set(entries.map(entry => entry.suggestedDate)
    .filter(date => date > today && date <= nextWeek))].sort();
  const todayIds = new Set(tasks.map(task => task.entry?.id));
  let upcomingChore: NextChoreWidgetSnapshot['upcomingChore'];
  for (const date of futureDates) {
    const task = tasksOn(date).find(item => !item.completed && item.suggestedDate === date && !todayIds.has(item.id));
    const chore = task && byId.get(task.choreId);
    if (task && chore) {
      const minutes = chore.estimatedMinutes;
      upcomingChore = {
        dateLabel: formatJapaneseDate(date, { weekday: true }),
        heading: date === tomorrow ? '明日の家事' : `${formatJapaneseDate(date)}の家事`,
        name: choreOccurrenceName(chore.name, task.entry?.seasonalWork),
        ...(typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0 ? { estimatedMinutes: minutes } : {}),
      };
      break;
    }
  }
  return {
    chores: queued,
    remainingCount: rows.length - queued.length,
    pendingCount: rows.filter(row => !row.completed).length,
    ...(upcomingChore ? { upcomingChore } : {}),
    updatedAt: updatedAt as NextChoreWidgetSnapshot['updatedAt'],
    displayDate: today,
    ...(timeZone ? { displayTimeZone: timeZone } : {}),
    // Device-local midnight follows DST; a fixed 24-hour duration does not.
    contentUntil: timeZone ? sharedDateAtTime(tomorrow, 0, 0, timeZone).getTime()
      : new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)) + 1).getTime(),
  };
}

function urgency(status: ChoreScheduleEntry['status']): number {
  if (status === 'overdue') return 0;
  if (status === 'inWindow') return 1;
  if (status === 'initialPending') return 2;
  return 3;
}
