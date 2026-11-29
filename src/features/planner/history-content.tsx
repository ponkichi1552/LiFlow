import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Page, palette, typography } from '@/components/planner-ui';
import { SettingsHeader } from '@/components/settings-header';
import { HistoryDayHeading } from '@/components/history-day-heading';
import { HistoryOverview } from '@/components/history-record-row';
import { localDateFromDate, monthKey } from '@/domain/scheduling/local-date';
import { PlannerLoadState } from '@/components/planner-load-state';
import { SettingsAction } from '@/components/settings-controls';
import type { usePlannerData } from '@/hooks/use-planner-data';
import { groupHistoryByDay } from './history-groups';
import { completionHistoryDay } from './history-selection';
import { selectPersonalHistory } from './personal-history-selection';
import { PersonalHistoryRecord } from './personal-history-record';

export function PlannerHistoryContent({ data, requestedChoreId }: {
  data: Pick<ReturnType<typeof usePlannerData>, 'snapshot' | 'loading' | 'error' | 'refresh' | 'retrying'>; requestedChoreId?: string;
}) {
  const { snapshot, error, refresh } = data;
  const readFailed = Boolean(error && !data.retrying);
  const [retrying, setRetrying] = useState(false);
  const back = () => router.back();
  const reload = () => refresh({ force: true });
  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    try { await reload(); } finally { setRetrying(false); }
  };
  if (!snapshot) return <PlannerLoadState title="実施履歴" message="履歴を読み込んでいます。" error={readFailed ? '実施履歴を読み込めませんでした。' : null} retry={reload} onBack={back} />;
  const choresById = new Map(snapshot.chores.map(chore => [chore.id, chore]));
  const selectedChore = requestedChoreId ? choresById.get(requestedChoreId) : undefined;
  const completions = snapshot.completions.filter(item => item.outcome === 'completed' && (!requestedChoreId || item.choreId === requestedChoreId));
  const thisMonth = monthKey(snapshot.today ?? localDateFromDate(new Date()));
  const completedThisMonth = completions.filter(item => item.outcome === 'completed' && monthKey(completionHistoryDay(item, snapshot.timeZone)) === thisMonth).length;
  const recent = selectPersonalHistory(completions);
  const groups = groupHistoryByDay(recent, item => ({ id: item.id, timestamp: item.completedAt, date: completionHistoryDay(item, snapshot.timeZone) }));
  return <Page header={<SettingsHeader title="実施履歴" onBack={back} />} contentStyle={styles.page}>
    {selectedChore ? <Text style={styles.chore}>{selectedChore.name}</Text> : null}
    {readFailed ? <View style={styles.recovery}><Text accessibilityRole="alert" style={styles.error}>最新の実施履歴を読み込めませんでした。</Text>
      <SettingsAction title={retrying ? '再読み込み中…' : 'もう一度読み込む'} intent="auxiliary" disabled={retrying} onPress={() => void retry()} />
    </View> : null}
    {completions.length ? <HistoryOverview completedThisMonth={completedThisMonth} /> : error ? null : <Text style={styles.empty}>実施履歴はありません。</Text>}
    {groups.map(group => <View key={group.date}>
      <HistoryDayHeading date={group.date} showMonth={group.showMonth} />
      {group.records.map(completion => <PersonalHistoryRecord key={completion.id} completion={completion}
        name={choresById.get(completion.choreId)?.name ?? '家事'} timeZone={snapshot.timeZone} />)}
    </View>)}
    {completions.length > 100 ? <Text style={styles.footnote}>最新の100件を表示しています。</Text> : null}
  </Page>;
}
const styles = StyleSheet.create({
  page: { paddingTop: 10, gap: 12 }, chore: { ...typography.body, color: palette.ink, fontWeight: '600' },
  empty: { ...typography.body, color: palette.muted, paddingVertical: 12 },
  footnote: { ...typography.caption, color: palette.muted }, error: { ...typography.caption, color: palette.warning },
  recovery: { gap: 8, alignItems: 'flex-start' },
});
