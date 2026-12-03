import type { GuideSchedule } from '../../planner/scheduled-day-reason';
import { router } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { AppButton, Card } from '../../../components/planner-ui';
import { TaskCheckboxRow } from '../../../components/task-checkbox-row';
import { formatJapaneseDate } from '../../../domain/scheduling/local-date';
import { formatNumericDate, homeCompletionLabel } from '../../../domain/scheduling/date-display';
import type { V2PrivateOverlayState, V2PrivateTaskRow, V2PrivateTaskSource } from './private-overlay';
import { v2FormStyles as styles } from './form-controls';
import { V2ChoreProcedures } from './chore-procedures';
import type { CompletionFeedback } from './completion-feedback';
import { isTaskUrgent } from '../../../domain/scheduling/task-priority';
import type { LocalDate } from '../../../domain/shared/types';
import { sameOccurrenceAfterCompletion } from '../../../domain/scheduling/date-task-reference';
import { calendarChoreTimeLabel } from '../../calendar/chore-time-label';

export function V2PrivateTaskNotice({ overlay, sharedTimeZone }: { overlay?: V2PrivateOverlayState; sharedTimeZone: string; date?: string }) {
  if (!overlay) return null;
  if (overlay.status === 'unavailable') return <Text accessibilityRole="alert" style={styles.caption}>{overlay.message}</Text>;
  if (overlay.timeZone === sharedTimeZone && overlay.setupCompleted) return null;
  return <View style={{ gap: 4 }}>
    {overlay.timeZone !== sharedTimeZone ? <Text style={styles.caption}>個人家事：本人のみ · {overlay.timeZone}</Text> : null}
    {overlay.timeZone !== sharedTimeZone ? <Text style={styles.caption}>個人家事は元の日付で表示しています。地域が異なるため、共有家事の推奨日計算には含めていません。</Text> : null}
    {!overlay.setupCompleted ? <Text style={styles.caption}>個人家事の初期設定を完了すると、ここにも表示されます。</Text> : null}
  </View>;
}

/** The shared actions object is deliberately absent. Only the captured personal source accepts this checkbox. */
export function V2PrivateTaskCard({ row, source, busy, run, feedback, today = row.date, home = false, homeDate, compact = false, narrowCalendar, mixedSources = false, showCalendarTime = false, timeZone = 'Asia/Tokyo', onOpen, showHomeSource, overdue = false }: { row: V2PrivateTaskRow; source?: V2PrivateTaskSource; busy: boolean; feedback?: CompletionFeedback; today?: LocalDate; home?: boolean; homeDate?: LocalDate; compact?: boolean; narrowCalendar?: 'three' | 'week'; mixedSources?: boolean; showCalendarTime?: boolean; timeZone?: string; showHomeSource?: boolean; overdue?: boolean;
  onOpen?: (schedule?: GuideSchedule) => void; run: (work: () => Promise<unknown>) => Promise<void> }) {
  const [open, setOpen] = useState(false); const chore = row.chore;
  const completed = feedback?.values.get(row.key) ?? row.completed;
  const queueable = !row.provisional && feedback?.supports?.('personal') && feedback.request;
  return <View style={{ gap: 6 }}>
    <TaskCheckboxRow chore={{ ...chore, category: `本人のみ${chore.category ? ` · ${chore.category}` : ''}` }} completed={completed} source="personal" home={home} compact={compact} narrowCalendar={narrowCalendar} mixedSources={mixedSources} detailsExpanded={onOpen ? undefined : open} homeSourceLabel={showHomeSource ? '個人' : undefined}
      completedOnLabel={home && completed ? homeCompletionLabel(row.legacyOwnerDate ?? row.completedDate, homeDate ?? today) : undefined}
      detail={homeDate && row.graceDays === 3 && !overdue && row.date !== homeDate ? formatNumericDate(row.date, row.date.slice(0, 4) !== homeDate.slice(0, 4)) : undefined}
      calendarTimeLabel={showCalendarTime ? calendarChoreTimeLabel(row.calendarTime, timeZone) : undefined}
      provisional={row.provisional} contextLabel={row.calendarTimeIssue ? '時刻を確認' : row.provisional ? '次回の仮予定' : undefined}
      seasonalWork={row.seasonalWork} overdue={overdue}
      executionWindow={row.windowStart && row.windowEnd ? { start: row.windowStart, end: row.windowEnd } : undefined}
      urgent={isTaskUrgent({ completed, load: chore.load, recommendedDate: row.suggestedDate, windowStart: row.windowStart, windowEnd: row.windowEnd }, today)}
      onOpen={() => {
        if (!onOpen) setOpen(value => !value);
        else if (row.entryId && !completed && !row.provisional) onOpen({ scheduleId: row.entryId, scheduleDate: row.suggestedDate });
        else onOpen();
      }}
      onChangeDate={compact && !completed && row.entryId && !row.provisional ? () => router.navigate({ pathname: '/calendar-chore-date', params: { choreId: chore.id, entryId: row.entryId } }) : undefined}
      immediateCheckbox={Boolean(queueable)} onToggle={row.provisional ? undefined : queueable ? () => feedback!.request!(row.key, !completed, { kind: 'personal',
        command: { date: row.date, graceDays: row.graceDays, choreId: row.chore.id, revision: row.revision } }) : !busy && source && !feedback?.values.has(row.key) ? () => feedback
        ? feedback.run(row.key, !row.completed, async () => {
          const changed = await source.setCompleted(row.key, row.revision, !row.completed);
          if (!changed || row.completed || !home) return;
          try {
            const next = await source.read({ from: row.date, through: row.date }, new Date());
            const saved = [...next.home, ...(next.byDate.get(row.date) ?? [])].find(item => item.key === row.key && item.completed
              && sameOccurrenceAfterCompletion(row.revision, item.revision));
            return saved ? { undo: () => source.setCompleted(saved.key, saved.revision, false) } : undefined;
          } catch { /* A missing Undo receipt must not turn a stored completion into a failed write. */ }
        })
        : run(() => source.setCompleted(row.key, row.revision, !row.completed)) : undefined} />
    {!onOpen && !narrowCalendar ? <Text style={styles.caption}>個人の推奨日：{formatJapaneseDate(row.suggestedDate, { weekday: true })}</Text> : null}
    {open ? <Card><V2ChoreProcedures chore={chore} />
      <AppButton title="手順を閉じる" variant="quiet" compact onPress={() => setOpen(false)} />
    </Card> : null}
  </View>;
}
