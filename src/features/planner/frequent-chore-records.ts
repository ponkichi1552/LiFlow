import { choreHistoryCutoff } from '../../domain/chores/history-retention.ts';
import type { LocalDate } from '../../domain/shared/types.ts';

export function frequentChoreRecordIds(
  chores: readonly { id: string }[],
  records: readonly { choreId: string; day: LocalDate }[],
  today: LocalDate,
  editingDay: LocalDate,
) {
  const available = new Set(chores.map(chore => chore.id));
  const since = choreHistoryCutoff(today);
  const byChore = new Map<string, { days: Set<LocalDate>; latest: LocalDate }>();
  for (const { choreId, day } of records) {
    // Saving or undoing a check on this screen should never move the row.
    if (day === editingDay || day < since || day > today || !available.has(choreId)) continue;
    let activity = byChore.get(choreId);
    if (!activity) {
      activity = { days: new Set(), latest: day };
      byChore.set(choreId, activity);
    }
    activity.days.add(day);
    if (day > activity.latest) activity.latest = day;
  }
  return [...byChore].filter(([, activity]) => activity.days.size >= 2)
    .sort(([leftId, left], [rightId, right]) => right.days.size - left.days.size
      || right.latest.localeCompare(left.latest) || leftId.localeCompare(rightId))
    .slice(0, 3)
    .map(([id]) => id);
}
