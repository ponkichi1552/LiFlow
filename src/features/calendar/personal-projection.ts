import type { PlannerSnapshot } from '../../platform/storage/repository.ts';
import type { ChoreCompletion } from '../../domain/chores/types.ts';
import type { DateTask } from '../../domain/scheduling/date-tasks.ts';
import type { LocalDate } from '../../domain/shared/types.ts';
import { orderDateTasks, createDateTaskSelector } from '../../domain/scheduling/date-tasks.ts';
import { completionHistoryDay } from '../planner/history-selection.ts';

/** Cache only derived rows in this snapshot/optimistic revision, never mutable app state. */
export function personalCalendarTasks(snapshot: PlannerSnapshot, today: LocalDate,
  project: (tasks: readonly DateTask[], completions: readonly ChoreCompletion[]) => DateTask[]) {
  const cache = new Map<LocalDate, DateTask[]>();
  const actualDay = (record: ChoreCompletion) => completionHistoryDay(record, snapshot.timeZone);
  const select = createDateTaskSelector(snapshot.scheduleEntries, snapshot.completions, snapshot.chores, actualDay);
  return (date: LocalDate) => {
    let tasks = cache.get(date);
    if (!tasks) {
      tasks = orderDateTasks(project(select(date), snapshot.completions)
        .filter(task => (task.completed && task.completion ? actualDay(task.completion) : task.suggestedDate) === date), date, snapshot.chores, today);
      cache.set(date, tasks);
      if (cache.size > 128) cache.delete(cache.keys().next().value!);
    }
    return tasks;
  };
}
