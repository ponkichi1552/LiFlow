import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { AppButton, palette, typography } from '@/components/planner-ui';
import { addDays } from '@/domain/scheduling/local-date';
import { choreHistoryCutoff } from '@/domain/chores/history-retention';
import type { LocalDate } from '@/domain/shared/types';
import { CalendarField } from '@/features/calendar/calendar-field';
import { minuteLabel } from '@/features/calendar/events';
import { ChoreLibrary } from '@/features/chores/chore-library';
import { subscribeSharingChanges } from '@/platform/sharing/workspaces';
import type { CompletionIntentRuntime } from '@/platform/storage/completion-intents';
import { sharedLocalDate } from '../sharing/group-clock';
import { V2TimeDisambiguation } from '../sharing/v2-ui/form-controls';
import { v2LocalTimeInput } from '../sharing/v2-ui/target-form';
import type { V2GroupUiSession } from '../sharing/v2-ui/screen-session';
import type { V2GroupScreenModel } from '../sharing/v2/controller';
import { supportsHistoryOnlyCompletions } from '../sharing/v2/payload-schema';
import { sharedChoreRecordTargets } from './shared-chore-record-targets';
import { frequentChoreRecordIds } from './frequent-chore-records';

export type SharedChoreRecordSource = {
  userId: string; groupId: string; generation?: string; initial?: V2GroupScreenModel;
  loadSession: () => Promise<V2GroupUiSession>; runtime: CompletionIntentRuntime;
};

export function SharedChoreRecording({ source, visible }: { source: SharedChoreRecordSource; visible: boolean }) {
  const { userId, groupId, loadSession, runtime } = source;
  const { queue } = runtime;
  const intents = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  const [model, setModel] = useState(() => source.initial?.viewerUserId === userId && source.initial?.plan.groupId === groupId ? source.initial : undefined);
  const [selection, setSelection] = useState<{ day: LocalDate; minute?: number; clockChoice?: string }>();
  const [readError, setReadError] = useState(false);
  const [inputError, setInputError] = useState<string>();
  const pendingDays = useRef(new Map<string, LocalDate>());
  useEffect(() => {
    for (const key of pendingDays.current.keys()) if (!intents.pending.has(key)) pendingDays.current.delete(key);
  }, [intents.pending]);
  const visibleRead = useRef<() => Promise<void>>(async () => {});
  const requestedDay = selection?.day;
  useFocusEffect(useCallback(() => {
    if (!visible) return;
    let active = true;
    let requested = false;
    let reading: Promise<void> | undefined;
    const read = async () => {
      const session = await loadSession();
      if (!active || requested) return;
      if (session.groupId !== groupId || session.userId !== userId) throw new Error('所属グループを確認してください。');
      const now = new Date();
      const next = await session.controller.readModel(({ timeZone }) => {
        const asOfDate = sharedLocalDate(now, timeZone);
        const focus = requestedDay && requestedDay >= choreHistoryCutoff(asOfDate) && requestedDay <= asOfDate ? requestedDay : asOfDate;
        return { from: addDays(focus, -14), through: addDays(focus, 14), asOfDate };
      }, { historyOnlyDate: requestedDay ?? true });
      if (next.plan.groupId !== groupId || next.viewerUserId !== userId) throw new Error('所属グループを確認してください。');
      return next;
    };
    // Every caller, including the completion queue, waits for the newest visible
    // result. A discarded read must never acknowledge a saved check or Undo.
    const refresh = () => {
      requested = true;
      reading ??= Promise.resolve().then(async () => {
        try {
          while (active && requested) {
            requested = false;
            try {
              const next = await read();
              if (active && !requested && next) {
                setModel(next);
                setReadError(false);
              }
            } catch (cause) {
              if (!active || requested) continue;
              setReadError(true);
              throw cause;
            }
          }
        } finally { reading = undefined; }
      });
      return reading;
    };
    visibleRead.current = refresh;
    const run = () => { void refresh().catch(() => {}); };
    const stopChanges = subscribeSharingChanges(change => {
      if (change?.userId === userId && change.groupId === groupId && !change.statusOnly) run();
    });
    const stopDisplay = runtime.watchDisplay(async () => {
      await refresh();
      // A date switch installs a new reader. Leave acknowledgement to that
      // reader instead of dropping the check against the old day's snapshot.
      if (!active) throw new Error('表示を更新できませんでした。');
    }, () => active);
    run();
    return () => { active = false; stopChanges(); stopDisplay(); };
  }, [groupId, loadSession, requestedDay, runtime, userId, visible]));

  const today = model?.plan.range.asOfDate;
  const minimumDate = today && choreHistoryCutoff(today);
  const date = requestedDay && today && minimumDate && requestedDay >= minimumDate && requestedDay <= today ? requestedDay : today;
  const past = Boolean(date && date !== today);
  const hasCoverage = Boolean(model && date && model.plan.range.from <= addDays(date, -14) && model.plan.range.through >= addDays(date, 14));
  const rows = useMemo(() => model && date && hasCoverage ? sharedChoreRecordTargets(model, date) : new Map(), [date, hasCoverage, model]);
  const chores = useMemo(() => model?.plan.chores.filter(chore => !chore.archived && rows.has(chore.id))
    .map(chore => ({ ...chore, householdId: model.plan.groupId })) ?? [], [model, rows]);
  const overdueIds = useMemo(() => chores.filter(chore => rows.get(chore.id)?.overdue).map(chore => chore.id), [chores, rows]);
  const frequentIds = useMemo(() => {
    if (!model || !date || !today || !chores.length) return undefined;
    const history = model.plan.history.flatMap(record => {
      if (!record.active || record.outcome !== 'completed' || record.acceptance !== 'accepted' || record.recorderUserId !== userId) return [];
      const day = record.historyOnly ? record.anchorDate : sharedLocalDate(new Date(record.performedAt), model.plan.timeZone);
      return [{ choreId: record.choreId, day }];
    });
    return frequentChoreRecordIds(chores, history, today, date);
  }, [chores, date, model, today, userId]);
  const error = inputError ?? intents.error ?? (readError ? '共有家事を読み込めませんでした。' : undefined);
  const retry = () => {
    queue.retryFailed();
    queue.retryRead();
    void visibleRead.current().catch(() => {});
  };
  return <>
    {error ? <View style={styles.feedback}><Text accessibilityRole="alert" style={styles.error}>{error}</Text>
      {readError || intents.error ? <AppButton title="再試行" variant="quiet" compact onPress={retry} /> : null}</View> : null}
    {model && !supportsHistoryOnlyCompletions(model.plan.algorithm) ? <View style={styles.feedback}>
      <Text style={styles.loading}>予定なしで記録するには、共有グループの更新が必要です。</Text>
      {model.adminUserId === userId ? <AppButton title="グループの更新" variant="quiet" compact
        onPress={() => router.push({ pathname: '/sharing/group/[groupId]', params: { groupId, section: 'sync' } })} /> : null}
    </View> : null}
    {model && date && today && minimumDate ? <ChoreLibrary chores={chores}
      emptyMessage={!hasCoverage ? '共有家事を読み込んでいます。' : 'この日に記録できる共有家事はありません。'}
      recording={{
        frequentIds, overdueIds, date,
        pending: id => {
          const row = rows.get(id);
          return Boolean(row && pendingDays.current.get(row.key) === date && intents.pending.has(row.key));
        },
        dateControl: <View style={styles.dates}>
          <CalendarField label="実施日" inlineLabel date={date} minute={0} mode="date" onDate={day => { setSelection({ day }); setInputError(undefined); }}
            displayValue={date === today ? '今日' : date.slice(5).replace('-', '/')} minimumDate={minimumDate} maximumDate={today} commitOnDone fullWidth />
          {past ? <CalendarField label="実施時刻" hideLabel date={date} minute={selection?.minute ?? 12 * 60} mode="time"
            displayValue={selection?.minute === undefined ? '時刻を選ぶ' : undefined} commitOnDone fullWidth
            onMinute={minute => { setSelection({ day: date, minute }); setInputError(undefined); }} /> : null}
          {past && selection?.minute !== undefined ? <V2TimeDisambiguation day={date} clock={minuteLabel(selection.minute)} timeZone={model.plan.timeZone}
            value={selection.clockChoice ?? ''} onChange={clockChoice => { setSelection({ ...selection, clockChoice }); setInputError(undefined); }} disabled={false} /> : null}
        </View>,
        checked: id => {
          const row = rows.get(id);
          return row ? pendingDays.current.get(row.key) === date ? intents.values.get(row.key) ?? row.checked : row.checked : false;
        },
        locked: id => {
          const row = rows.get(id);
          return !row || row.locked || intents.pending.has(row.key) && pendingDays.current.get(row.key) !== date;
        },
        status: id => {
          const row = rows.get(id);
          return row?.status === '代行・承認が必要' && pendingDays.current.get(row.key) === date && intents.values.get(row.key) === true ? '承認待ち' : row?.status;
        },
        toggle: chore => {
          const row = rows.get(chore.id);
          if (!row || row.locked) return;
          const latest = queue.getSnapshot();
          // A restored request or a request from another screen can refer to a different actual day.
          if (latest.pending.has(row.key) && pendingDays.current.get(row.key) !== date) return;
          const checked = latest.values.get(row.key) ?? row.checked;
          setInputError(undefined);
          try {
            const now = new Date();
            if (sharedLocalDate(now, model.plan.timeZone) !== today) {
              retry();
              throw new Error('日付が変わりました。実施日を確認してください。');
            }
            let performedAt: string | undefined;
            if (!checked && past) {
              if (selection?.minute === undefined) throw new Error('実施時刻を選んでください。');
              performedAt = v2LocalTimeInput(date, minuteLabel(selection.minute), model.plan.timeZone, selection.clockChoice);
            }
            pendingDays.current.set(row.key, date);
            if (!queue.request(row.key, { ...row.target, ...(performedAt ? { performedAt } : {}) }, !checked)) {
              pendingDays.current.delete(row.key);
              throw new Error('共有家事を保存できませんでした。');
            }
          } catch (cause) { setInputError(cause instanceof Error ? cause.message : '共有家事を保存できませんでした。'); }
        },
      }} /> : !readError ? <Text style={styles.loading}>共有家事を読み込んでいます。</Text> : null}
  </>;
}

const styles = StyleSheet.create({
  feedback: { paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 8 },
  error: { ...typography.body, color: palette.warning, flex: 1 },
  loading: { ...typography.body, color: palette.muted, margin: 18 },
  dates: { gap: 6 },
});
