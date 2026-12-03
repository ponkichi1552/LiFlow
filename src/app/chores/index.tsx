import { SettingsCheckbox } from '@/components/settings-checkbox';
import { FormTextInput as TextInput } from '../../components/form-text-input';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from '@/components/screen-safe-area';
import { finishStartupDisplay } from '@/platform/diagnostics/startup-splash';

import { AppButton, BackButton, Card, ChoiceChip, NavigationHeader, PageNotices, ScreenHeading, SectionHeading, StatusBadge, palette, typography } from '@/components/planner-ui';
import type { ChoreDefinition } from '@/domain/chores/types';
import { normalizeSearchText, searchTerms } from '@/domain/search/normalized-search';
import { choreCadenceLabel } from '@/domain/chores/cycle-policy';
import { PlannerLoadState } from '@/components/planner-load-state';
import { isRenderableApplianceAnalysis } from '@/features/appliance-care/analysis-validation';
import { isCurrentManualViewer } from '@/platform/appliance-care/manual-viewer-access';
import { useWorkspace } from '@/hooks/use-workspace';
import { visibleLocalAppliances } from '@/platform/storage/appliance-access';
import { usePlannerData } from '@/hooks/use-planner-data';
import { setChoreEnabled } from '@/platform/storage/repository';

export default function ChoresScreen() {
  const { snapshot, retrying, error, refresh, database } = usePlannerData();
  const { userId } = useWorkspace();
  const appliances = visibleLocalAppliances(snapshot?.appliances ?? [], isCurrentManualViewer(userId) ? userId : null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('すべて');
  const [workingId, setWorkingId] = useState<string | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);

  const chores = useMemo(() => snapshot?.chores.filter((chore) => !chore.archived) ?? [], [snapshot?.chores]);
  const categories = useMemo(() => ['すべて', ...new Set(chores.map((chore) => chore.category))], [chores]);
  const terms = useMemo(() => searchTerms(query), [query]);
  const searching = terms.length > 0;
  const searchIndex = useMemo(() => searching ? chores.map(chore =>
    normalizeSearchText(`${chore.name} ${chore.category} ${chore.locationOrAppliance ?? ''}`),
  ) : undefined, [chores, searching]);
  const visibleChores = useMemo(() => {
    if (!searchIndex && category === 'すべて') return chores;
    return chores.filter((chore, index) =>
      (category === 'すべて' || chore.category === category)
      && (!searchIndex || terms.every(term => searchIndex[index].includes(term))),
    );
  }, [chores, category, terms, searchIndex]);

  const entries = snapshot?.scheduleEntries;
  const schedules = useMemo(() => {
    const byChore = new Map<string, { first: NonNullable<typeof entries>[number]; status: string }>();
    for (const entry of entries ?? []) {
      const saved = byChore.get(entry.choreId);
      if (!saved) byChore.set(entry.choreId, { first: entry, status: entry.status });
      else if (statusRank(entry.status) < statusRank(saved.status)) saved.status = entry.status;
    }
    return byChore;
  }, [entries]);

  const header = <BackButton onPress={() => router.back()} />;
  if (!snapshot) return <PlannerLoadState header={header} title="家事一覧" message="家事を読み込んでいます。" error={error && !retrying ? '家事を読み込めませんでした。' : null} retry={refresh} />;

  const toggle = async (chore: ChoreDefinition, enabled: boolean) => {
    setWorkingId(chore.id);
    setToggleError(null);
    try {
      await setChoreEnabled(database, chore.id, enabled);
      await refresh();
    } catch {
      setToggleError('家事の設定を保存できませんでした。');
    } finally {
      setWorkingId(null);
    }
  };

  const filters = <View style={styles.header}>
      <PageNotices />
      <ScreenHeading eyebrow="CHORES" title="家事一覧" description={`${chores.filter((chore) => chore.enabled).length}件の家事を有効にしています。検索や設定変更ができます。`} />
      {toggleError ? <Card><Text style={styles.error}>{toggleError}</Text></Card> : null}
      <Card style={styles.applianceCard}>
        <Text style={styles.applianceTitle}>家電のお手入れを追加</Text>
        <Text style={styles.emptyText}>メーカー公式の取扱説明書を確認し、お手入れ項目を選んで家事に登録できます。</Text>
        <AppButton title="家電一覧を開く" onPress={() => router.push('/manual')} compact />
      </Card>
      {appliances.length > 0 ? (
        <>
          <SectionHeading title="登録した家電" trailing={<Text style={styles.meta}>{appliances.length}台</Text>} />
          {appliances.map((appliance) => (
            <Card key={appliance.id} style={styles.savedApplianceCard}>
              <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/manual/appliances/[id]', params: { id: appliance.id, returnTo: '/chores' } }, { withAnchor: true })} style={styles.choreCopy}>
                <Text style={styles.choreName}>{appliance.displayName}</Text>
                <Text style={styles.meta}>{isRenderableApplianceAnalysis(appliance.analysis)
                  ? `${appliance.analysis.tasks.length}件のお手入れ項目 · 詳細と出典` : '内容を確認'}</Text>
              </Pressable>
              <AppButton title="再解析" onPress={() => router.push({ pathname: '/manual/appliance-care', params: { applianceId: appliance.id, returnTo: '/chores' } }, { withAnchor: true })} variant="secondary" compact />
            </Card>
          ))}
        </>
      ) : null}
      <TextInput
        accessibilityLabel="家事を検索"
        value={query}
        onChangeText={setQuery}
        placeholder="家事名・場所で検索"
        placeholderTextColor={palette.muted}
        style={styles.search}
        returnKeyType="search"
      />
      <View style={styles.categories}>
        {categories.map((item) => <ChoiceChip key={item} label={item} selected={category === item} onPress={() => setCategory(item)} />)}
      </View>
    </View>;
  return <SafeAreaView style={styles.screen} edges={['top']} onLayout={finishStartupDisplay}>
    <NavigationHeader>{header}</NavigationHeader>
    <FlatList data={visibleChores} keyExtractor={chore => chore.id} keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.list} ListHeaderComponent={filters}
      ListEmptyComponent={<Card><Text style={styles.emptyTitle}>家事が見つかりません</Text><Text style={styles.emptyText}>検索語やカテゴリを変えてください。</Text></Card>}
      ListFooterComponent={<Text style={styles.footnote}>家事を無効にしても、過去の完了履歴は残ります。</Text>}
      renderItem={({ item: chore }) => (
        <Card key={chore.id} style={styles.choreCard}>
          <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/settings/chore/[id]', params: { id: chore.id } })} style={styles.choreCopy}>
            <View style={styles.titleRow}>
              <Text style={styles.choreName}>{chore.name}</Text>
              {chore.enabled ? <StatusBadge status={schedules.get(chore.id)?.status ?? 'initialPending'} /> : <Text style={styles.offTag}>OFF</Text>}
            </View>
            <Text style={styles.meta}>{chore.category} · {choreCadenceLabel(chore, snapshot.settings.frequencyMode)}{chore.estimatedMinutes ? ` · 約${chore.estimatedMinutes}分` : ''}</Text>
            {chore.enabled ? <Text style={styles.period}>{scheduleLabel(schedules.get(chore.id)?.first)}</Text> : null}
          </Pressable>
          <View style={styles.footer}>
            <AppButton title="個別設定" onPress={() => router.push({ pathname: '/settings/chore/[id]', params: { id: chore.id } })} variant="secondary" compact />
            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>{chore.enabled ? '有効' : '無効'}</Text>
              <SettingsCheckbox
                accessibilityLabel={`${chore.name}を有効にする`}
                value={chore.enabled}
                disabled={workingId === chore.id || (!chore.enabled && Boolean(chore.requiresCycleSelection))}
                onValueChange={(value) => void toggle(chore, value)}
              />
            </View>
          </View>
        </Card>
      )} />
  </SafeAreaView>;
}

function scheduleLabel(entry: { windowStart: string; windowEnd: string; status: string } | undefined): string {
  if (!entry) return '予定を計算中';
  if (entry.status === 'overdue') return '推奨期間を超過';
  return `${entry.windowStart.replaceAll('-', '/')}〜${entry.windowEnd.replaceAll('-', '/')}`;
}

function statusRank(status: string): number {
  return status === 'overdue' ? 0 : status === 'inWindow' ? 1 : status === 'initialPending' ? 2 : 3;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: palette.background },
  list: { width: '100%', maxWidth: 820, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 18, paddingBottom: 36, gap: 12 },
  header: { gap: 12 },
  search: { ...typography.body, minHeight: 54, borderRadius: 14, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface, paddingHorizontal: 15, color: palette.ink },
  categories: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  choreCard: { gap: 12 },
  applianceCard: { backgroundColor: palette.accentSoft, borderColor: palette.border },
  savedApplianceCard: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  applianceTitle: { ...typography.subheading, color: palette.ink, fontWeight: '700' },
  choreCopy: { gap: 5 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  choreName: { ...typography.subheading, flex: 1, color: palette.ink, fontWeight: '700' },
  meta: { ...typography.caption, color: palette.muted },
  period: { ...typography.caption, color: palette.accent, fontWeight: '600' },
  offTag: { ...typography.caption, color: palette.muted, backgroundColor: palette.background, borderRadius: 8, overflow: 'hidden', paddingHorizontal: 8, paddingVertical: 4, fontWeight: '700' },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border, paddingTop: 8 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  switchLabel: { ...typography.caption, color: palette.muted, fontWeight: '600' },
  emptyTitle: { ...typography.body, color: palette.ink, fontWeight: '700' },
  emptyText: { ...typography.body, color: palette.muted },
  footnote: { ...typography.caption, color: palette.muted, textAlign: 'center' },
  error: { ...typography.label, color: palette.warning },
});
