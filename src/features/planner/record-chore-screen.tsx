import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from '@/components/screen-safe-area';
import { SettingsHeader } from '@/components/settings-header';
import { ChoreAudiencePicker, type ChoreAudience } from '@/components/chore-audience-picker';
import { HomeEmptyChores } from '@/components/home-ui';
import { AppButton, NavigationHeader, palette, typography } from '@/components/planner-ui';
import { CalendarField } from '@/features/calendar/calendar-field';
import { ChoreLibrary } from '@/features/chores/chore-library';
import { completionMatchesEntry } from '@/domain/scheduling/completion-matching';
import { localDateFromDate } from '@/domain/scheduling/local-date';
import { choreHistoryCutoff } from '@/domain/chores/history-retention';
import type { ChoreCompletion, ChoreDefinition } from '@/domain/chores/types';
import type { LocalDate } from '@/domain/shared/types';
import { usePlannerData } from '@/hooks/use-planner-data';
import { syncGoogleTasksAfterLocalCompletion } from '@/features/google-sync/coordinator';
import { recordPersonalChore, undoCompletionReceipt } from '@/platform/storage/repository';
import { completionHistoryDay } from './history-selection';
import { frequentChoreRecordIds } from './frequent-chore-records';
import { SharedChoreRecording, type SharedChoreRecordSource } from './shared-chore-recording';

type RecordIntent = { checked: boolean; receipt: ChoreCompletion | undefined };

export function RecordChoreScreen({ onBack, onPersonalSetup, shared }: {
  onBack: () => void; onPersonalSetup?: () => void; shared?: SharedChoreRecordSource;
}) {
  const [selection, setSelection] = useState<{ scope: string; audience: ChoreAudience }>();
  const scope = shared ? JSON.stringify([shared.userId, shared.groupId, shared.generation]) : undefined;
  const visited = scope !== undefined && selection?.scope === scope;
  const audience = visited ? selection.audience : 'personal';
  return <SafeAreaView edges={['top', 'bottom']} style={styles.screen}>
    <NavigationHeader><SettingsHeader title={shared ? '完了を記録' : '家事の完了を記録'} onBack={onBack} wrapTitle
      trailingContent={scope ? <ChoreAudiencePicker value={audience} purpose="record" onChange={next => setSelection({ scope, audience: next })} /> : undefined} /></NavigationHeader>
    <View style={audience === 'personal' ? styles.pane : styles.hidden} accessibilityElementsHidden={audience !== 'personal'}
      importantForAccessibility={audience === 'personal' ? 'auto' : 'no-hide-descendants'}><PersonalChoreRecording onPersonalSetup={onPersonalSetup} /></View>
    {visited && shared ? <View style={audience === 'shared' ? styles.pane : styles.hidden} accessibilityElementsHidden={audience !== 'shared'}
      importantForAccessibility={audience === 'shared' ? 'auto' : 'no-hide-descendants'}>
      <SharedChoreRecording key={scope} source={shared} visible={audience === 'shared'} />
    </View> : null}
  </SafeAreaView>;
}

function PersonalChoreRecording({ onPersonalSetup }: { onPersonalSetup?: () => void }) {
  const { database, snapshot, refresh, readError, error: loadError, retrying } = usePlannerData({ personal: true });
  const today = snapshot?.today ?? localDateFromDate(new Date());
  const minimumDate = choreHistoryCutoff(today);
  const [selectedDate, setDate] = useState<LocalDate>();
  const date = selectedDate && selectedDate >= minimumDate && selectedDate <= today ? selectedDate : today;
  const [error, setError] = useState<string>();
  const [optimistic, setOptimistic] = useState<ReadonlyMap<string, boolean>>(new Map());
  const intents = useRef(new Map<string, RecordIntent>());
  const readRequest = useRef(false);
  const [reading, setReading] = useState(false);
  useEffect(() => {
    if (loadError) return;
    // A successful read replaces retained checkmarks. Keep in-flight choices visible.
    setOptimistic(values => {
      const remaining = new Map([...values].filter(([key]) => intents.current.has(key)));
      return remaining.size === values.size ? values : remaining;
    });
  }, [loadError]);
  const retryRead = async () => {
    if (readRequest.current) return;
    readRequest.current = true;
    setReading(true);
    setError(undefined);
    try {
      await refresh({ force: true });
    } finally {
      readRequest.current = false;
      setReading(false);
    }
  };
  const chores = useMemo(() => snapshot?.settings.setupCompleted
    ? snapshot.chores.filter(chore => !chore.archived && chore.personalSchedulingKind !== 'seasonal') : [], [snapshot]);
  const { records, frequentIds, overdueIds } = useMemo(() => {
    const map = new Map<string, ChoreCompletion>();
    const completedEntryIds = new Set<string>();
    const legacyCompletions = new Map<string, ChoreCompletion[]>();
    const history: { choreId: string; day: LocalDate }[] = [];
    for (const record of snapshot?.completions ?? []) {
      if (record.outcome !== 'completed') continue;
      if (record.scheduleEntryId) completedEntryIds.add(record.scheduleEntryId);
      else {
        const previous = legacyCompletions.get(record.choreId) ?? [];
        previous.push(record);
        legacyCompletions.set(record.choreId, previous);
      }
      const day = completionHistoryDay(record, snapshot?.timeZone);
      if (day !== date) {
        history.push({ choreId: record.choreId, day });
        continue;
      }
      const previous = map.get(record.choreId);
      if (!previous || previous.manualRecord && !record.manualRecord) map.set(record.choreId, record);
    }
    const enabled = new Set(chores.filter(chore => chore.enabled).map(chore => chore.id));
    for (const id of snapshot?.sharedManagedPersonalChoreIds ?? []) enabled.delete(id);
    const overdueIds = (snapshot?.scheduleEntries ?? []).filter(entry => {
      if (!enabled.has(entry.choreId) || map.has(entry.choreId) || entry.windowEnd >= date || completedEntryIds.has(entry.id)) return false;
      const cadence = snapshot?.personalCadences?.[entry.choreId];
      // A cold recovery snapshot has no adaptive record constraints until its full read arrives.
      if (entry.id.startsWith('personal-round.') && !cadence) return false;
      if (cadence?.fixedRecordDate && cadence.fixedRecordDate !== date || cadence?.lastPlanCompletionDate && date < cadence.lastPlanCompletionDate) return false;
      return !legacyCompletions.get(entry.choreId)?.some(record => completionMatchesEntry(record, entry));
    }).map(entry => entry.choreId);
    return { records: map, overdueIds, frequentIds: frequentChoreRecordIds(chores, history, today, date) };
  }, [chores, date, snapshot, today]);

  const keyFor = (id: string) => `${date}:${id}`;
  const isLocked = (id: string) => {
    const completion = records.get(id);
    return Boolean(loadError || completion && !completion.manualRecord);
  };
  const toggle = async (chore: ChoreDefinition) => {
    if (isLocked(chore.id) || readError?.()) return;
    const key = keyFor(chore.id);
    const queued = intents.current.get(key);
    const receipt = records.get(chore.id);
    const checked = !(queued?.checked ?? Boolean(receipt));
    setOptimistic(values => new Map(values).set(key, checked));
    setError(undefined);
    if (queued) {
      queued.checked = checked;
      return;
    }
    const intent: RecordIntent = { checked, receipt };
    intents.current.set(key, intent);
    let changed = false;
    try {
      for (;;) {
        const target = intent.checked;
        if (target && !intent.receipt) {
          intent.receipt = await recordPersonalChore(database, chore.id, date);
          if (!intent.receipt) throw new Error('実施記録が更新されました。もう一度確認してください。');
          changed = true;
        } else if (!target && intent.receipt) {
          if (!await undoCompletionReceipt(database, intent.receipt)) throw new Error('実施記録が更新されました。もう一度確認してください。');
          intent.receipt = undefined;
          changed = true;
        }
        if (target !== intent.checked) continue;
        await refresh({ force: true });
        if (target === intent.checked) break;
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '家事の実施記録を更新できませんでした。');
      await refresh({ force: true });
    } finally {
      if (changed) syncGoogleTasksAfterLocalCompletion(database);
      const keepSavedCheck = changed && Boolean(readError?.());
      intents.current.delete(key);
      setOptimistic(values => {
        const next = new Map(values);
        if (keepSavedCheck) next.set(key, Boolean(intent.receipt));
        else next.delete(key);
        return next;
      });
    }
  };
  return <>
    {error || loadError ? <View style={styles.feedback}>
      <Text accessibilityRole="alert" style={styles.error}>{error ?? '家事を読み込めませんでした。'}</Text>
      {loadError && !retrying ? <AppButton title="もう一度読み込む" variant="quiet" compact disabled={reading}
        onPress={() => void retryRead()} /> : null}
    </View> : null}
    {snapshot && !snapshot.settings.setupCompleted ? <View style={styles.empty}><HomeEmptyChores message="個人の家事が未設定です。"
      action={onPersonalSetup ? { title: '個人の家事を設定', onPress: onPersonalSetup } : undefined} /></View>
      : snapshot ? <ChoreLibrary chores={chores} recording={{
      frequentIds, overdueIds, date, pending: id => intents.current.has(keyFor(id)),
      dateControl: <CalendarField label="実施日" inlineLabel date={date} minute={0} mode="date" onDate={setDate}
        displayValue={date === today ? '今日' : date.slice(5).replace('-', '/')} minimumDate={minimumDate} maximumDate={today} commitOnDone fullWidth />,
      checked: id => optimistic.get(keyFor(id)) ?? records.has(id),
      locked: isLocked,
      toggle: chore => void toggle(chore),
    }} /> : loadError ? null : <Text style={styles.loading}>家事を読み込んでいます。</Text>}
  </>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: palette.background },
  pane: { flex: 1 },
  hidden: { display: 'none' },
  empty: { paddingHorizontal: 18 },
  feedback: { paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 8 },
  error: { ...typography.body, color: palette.warning, flex: 1 },
  loading: { ...typography.body, color: palette.muted, margin: 18 },
});
