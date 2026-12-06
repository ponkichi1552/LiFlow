import { HomeMeals } from '@/features/recipes/home-meals';
import { useEffect, useLayoutEffect, useMemo, useState, type ComponentProps } from 'react';
import { useNavigation } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { NavigationHeader, SectionHeading, palette, typography } from '../../../components/planner-ui';
import { HomeHeaderContent, HomeHeaderFrame, HomeLinks, HomeEmptyChores, HomeProgress, HomeWeekSwitcher, homeChoreListCorners, sharedHomeListRowStyle,
  HomeUpcomingDate, HomeExpiredHeading, HomeMoreChores, HomeWasteLabels, LoadSortButton, CompletionToast } from '../../../components/home-ui';
import { HomeMotionList } from '../../../components/home-row-motion';
import { SettingsHeader } from '../../../components/settings-header';
import { SettingsGroup } from '../../../components/settings-controls';
import { WasteOccurrenceCard } from '../../../components/waste-occurrence-card';
import { HistoryRecordRow } from '../../../components/history-record-row';
import { TaskCheckboxRow } from '../../../components/task-checkbox-row';
import type { ChoreDefinition } from '../../../domain/chores/types';
import { groupChores } from '../../../domain/chores/chore-groups';
import { planPersonalChoreSelection } from '../../planner/personal-catalog-selection';
import { isTaskUrgent, type LoadOrder } from '../../../domain/scheduling/task-priority';
import { homeEmptyRecommendations, HOME_CHORE_PREVIEW_LIMIT, type HomeWeekScope } from '../../planner/home-presentation';
import { ChoreGuide } from '../../chores/chore-guide';
import { ChoreLibraryPane } from '../../chores/chore-library';
import { PersonalHistoryRecord } from '../../planner/personal-history-record';
import { HELP_SECTIONS } from '../../help/help-content';
import { V2RoundCard } from '../../sharing/v2-ui/round-card';
import { V2PrivateTaskCard } from '../../sharing/v2-ui/private-task-card';
import { buildHomeRows } from '../../sharing/v2-ui/home-rows';
import { v2MemberLabels } from '../../sharing/v2-ui/member-labels';
import { v2CanShowCompletion } from '../../sharing/v2-ui/round-visibility';
import { homeReviewData, homeReviewGroup, homeReviewToday, homeReviewViewer, type HomeReviewEdits } from './home-review-data';
import { FirstRunSetupForm } from '../../onboarding/first-run-setup';
import { ChoreToggleList } from '../../settings/chore-toggle-list';
import { HomeForecastRow, HomeWeatherModeSetting, HomeWeeklyForecast, useHomeForecastPresentation } from '../../weather/home-forecast-row';
import type { RegionalWeatherCache } from '../../weather/met-server-provider';
import { createHomeBackgroundStore, type HomeWeatherMode } from '../../planner/home-display-store';
import { HomeBackgroundStoreContext } from '../../../hooks/use-home-display';
import { addDays } from '../../../domain/scheduling/local-date';
import type { WeatherRegionCandidate } from '../../weather/municipality-search';
import { WeatherForecastScreen } from '../../weather/weather-forecast-screen';
import { uiReviewBuild } from './enabled';
import { retryPlannerDisplayRead } from '../../../platform/storage/planner-read-retry';

export { homeReviewScenarios } from './home-review-data';
type Panel = '天気予報' | 'ヘルプ' | 'グループ' | '設定' | '実施履歴' | 'ゴミ収集日' | '家事一覧' | ChoreDefinition;
const sampleForecastNow = Date.parse(`${homeReviewToday}T12:15:00+09:00`);
const sampleGenerated = new Date(sampleForecastNow - 900_000).toISOString();
const sampleHourlyTemperature = (start: number, length: number) => {
  const temperatures = Array.from({ length }, (_, index) => Math.round(15 + 4 * Math.sin((start + index - 7) * Math.PI / 12)));
  return { air_temperature: temperatures, apparent_air_temperature: temperatures.map(value => value - 2) };
};
const sampleForecast: RegionalWeatherCache = {
  schemaVersion: 1, regionId: 'review-region', revision: '0'.repeat(64), fetchedAt: sampleGenerated, checkedAt: sampleGenerated,
  lastModified: null, expiresAt: null,
  jma: {
    office: '140000', weekly: null,
    short: { issued: Date.parse(sampleGenerated), temperature: [],
      periods: [{ code: '140010', name: '東部', windRange: [3, 5],
        start: Date.parse(`${homeReviewToday}T12:00:00+09:00`), end: Date.parse(`${homeReviewToday}T15:00:00+09:00`) }],
      weather: [{ date: homeReviewToday, code: '140010', name: '東部', icon: '200', text: 'くもり' }],
      rain: [{ code: '140010', name: '東部', probability: 30,
        start: Date.parse(`${homeReviewToday}T12:00:00+09:00`), end: Date.parse(`${homeReviewToday}T18:00:00+09:00`) }] },
  },
  openMeteo: {
    regionId: 'review-region', issued: Date.parse(sampleGenerated), checked: sampleForecastNow,
    from: Date.parse(sampleGenerated), values: [],
    details: { issued: Date.parse(sampleGenerated), checked: sampleForecastNow,
      from: Date.parse(`${homeReviewToday}T00:00:00+09:00`), length: 193,
      conditions: 'c'.repeat(16) + 'r' + 'c'.repeat(176),
      series: { ...sampleHourlyTemperature(0, 193), precipitationMm: Array.from({ length: 193 }, (_, hour) => hour === 16 ? 1.8 : 0) },
      later: { length: 192, series: sampleHourlyTemperature(193, 192) } },
  },
  forecast: {
    transformVersion: 1, generatedAt: sampleGenerated, from: sampleGenerated,
    through: new Date(sampleForecastNow + 7 * 86_400_000).toISOString(),
    points: [13, 14, 15, 16, 17, 18].map((hour, index) => ({
      time: Date.parse(`${homeReviewToday}T${hour}:00:00+09:00`),
      details: { air_temperature: 11 + index * 0.6, apparent_air_temperature: 10, relative_humidity: 62,
        wind_speed: 1.4, wind_from_direction: 45, air_pressure_at_sea_level: 1017, ultraviolet_index_clear_sky: 2 },
    })),
    intervals: ['cloudy', 'partlycloudy_day', 'rain', 'clearsky_day', null, 'snow', 'clearsky_day'].flatMap((symbol, index) => {
      if (!symbol) return [];
      const start = Date.parse(`${addDays(homeReviewToday, index)}T12:00:00+09:00`);
      const hours = (value: number) => value * 3_600_000;
      return [
        { start, end: start + hours(6), symbol, precipitationProbability: null, precipitationMm: index === 0 ? 0 : null },
        { start: start + hours(6), end: start + hours(12), symbol: index === 0 ? 'clearsky_night' : 'cloudy',
          precipitationProbability: null, precipitationMm: index === 0 ? 0 : null },
      ];
    }),
  },
};
const sampleBackdropForecast: RegionalWeatherCache = {
  ...sampleForecast,
  jma: null,
  forecast: {
    ...sampleForecast.forecast,
    intervals: sampleForecast.forecast.intervals.map((interval, index) =>
      index === 0 ? { ...interval, symbol: 'rain', precipitationMm: 2 } : interval),
  },
};
const runLocal = async (work: () => Promise<unknown>) => { await work(); };
const noPending = new Map<string, boolean>();

export function HomeReview(props: { scenario: string; onExit?(): void }) {
  const background = useMemo(() => createHomeBackgroundStore({
    getItemSync: () => props.scenario === 'weather-rain' || props.scenario === 'weather-clear-night' ? 'weather' : 'standard',
    setItemSync() {},
  }), [props.scenario]);
  return <HomeBackgroundStoreContext.Provider value={background}><HomeReviewSession key={props.scenario} {...props} /></HomeBackgroundStoreContext.Provider>;
}

function HomeReviewSession({ scenario, onExit }: { scenario: string; onExit?(): void }) {
  const navigation = useNavigation();
  const [edits, setEdits] = useState<HomeReviewEdits>(() => ({ completed: new Map(), assignees: new Map() }));
  const [scope, setScope] = useState<HomeWeekScope>('current');
  const [order, setOrder] = useState<LoadOrder>('heavy');
  const [expanded, setExpanded] = useState(false);
  const [todayExpanded, setTodayExpanded] = useState(false);
  const [moreExpired, setMoreExpired] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  useLayoutEffect(() => {
    if (panel !== '天気予報') return;
    navigation.setOptions?.({ gestureEnabled: false });
    return () => navigation.setOptions?.({ gestureEnabled: !uiReviewBuild });
  }, [navigation, panel]);
  const [showPersonalSetup, setShowPersonalSetup] = useState(false);
  const [undo, setUndo] = useState<string | null>(null);
  const [previewRegion, setPreviewRegion] = useState<WeatherRegionCandidate | null>(null);
  const [weatherMode, setWeatherMode] = useState<HomeWeatherMode>('today');
  const previewsBackdrop = scenario === 'weather-rain' || scenario === 'weather-clear-night';
  const previewTime = scenario === 'weather-clear-night' ? Date.parse(`${homeReviewToday}T21:15:00+09:00`) : sampleForecastNow;
  const forecast = useHomeForecastPresentation(scenario === 'weather' ? sampleForecast : previewsBackdrop ? sampleBackdropForecast : null,
    previewTime, weatherMode, '横浜市', previewsBackdrop);
  const weeklyForecast = forecast.week ? <HomeWeeklyForecast {...forecast.week} onOpen={() => {
    setPreviewRegion(null);
    setPanel('天気予報');
  }} /> : null;
  const [recovered, setRecovered] = useState(false);
  useEffect(() => scenario === 'private-unavailable' ? retryPlannerDisplayRead(async () => true, setRecovered) : undefined, [scenario]);
  const fixture = useMemo(() => homeReviewData(scenario, edits, recovered), [scenario, edits, recovered]);
  const { model, personal, snapshot, overlay, shared } = fixture;
  const home = useMemo(() => buildHomeRows(model, personal, overlay, scope, order, noPending, expanded, todayExpanded, moreExpired),
    [model, personal, overlay, scope, order, expanded, todayExpanded, moreExpired]);
  const toggleOrder = () => setOrder(value => value === 'heavy' ? 'light' : 'heavy');
  const complete = (id: string, value: boolean) => {
    setEdits(current => ({ ...current, completed: new Map(current.completed).set(id, value) }));
    setUndo(value ? id : null);
    return true;
  };
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), 6500);
    return () => clearTimeout(timer);
  }, [undo]);

  const { recommendations, summary, total, done, expiredCount, onlyExpired, listRows, mixedSources, waste } = home;
  const needsPersonalSetup = shared && overlay.status === 'ready' && !overlay.setupCompleted;
  const noPersonalChores = !shared && !snapshot.chores.some(chore => chore.enabled && !chore.archived);
  const personalSetup = needsPersonalSetup ? { title: '個人の家事を設定', onPress: () => setShowPersonalSetup(true) } : undefined;
  const sharedOnly = shared && (needsPersonalSetup || overlay.status === 'unavailable');
  if (showPersonalSetup) return <FirstRunSetupForm snapshot={snapshot} referenceDate={snapshot.today}
    exitAccessibilityLabel="ホームに戻る" onExit={() => setShowPersonalSetup(false)}
    persist={async submission => setEdits(current => ({ ...current, personalSetup: submission }))}
    onComplete={async () => setShowPersonalSetup(false)} />;
  const sortButton = total > 1 || expiredCount > 1 ? <LoadSortButton order={order} onPress={toggleOrder} /> : undefined;
  const renderRow = (item: typeof listRows[number], index: number) => {
    if (item.kind === 'weeks') return <>{weeklyForecast}<HomeMeals preview /><HomeWeekSwitcher scope={scope} onChange={setScope} /></>;
    if (item.kind === 'todayMore') return <HomeMoreChores count={total - HOME_CHORE_PREVIEW_LIMIT} expanded={todayExpanded}
      section="今日の家事" onToggle={() => setTodayExpanded(value => !value)} />;
    if (item.kind === 'expiredMore') return <HomeMoreChores count={expiredCount - HOME_CHORE_PREVIEW_LIMIT} expanded={moreExpired}
      section="期限を過ぎた家事" onToggle={() => setMoreExpired(value => !value)} />;
    if (item.kind === 'upcomingDate') return <HomeUpcomingDate date={item.date} today={homeReviewToday} />;
    if (item.kind === 'expiredHeading') return onlyExpired
      ? <SectionHeading title="期限を過ぎた家事" trailing={sortButton} />
      : <HomeExpiredHeading count={expiredCount} expanded={expanded} onToggle={() => setExpanded(value => !value)} />;
    if (item.kind === 'emptyWeek') return <Text style={styles.muted}>{homeEmptyRecommendations(scope, sharedOnly)}</Text>;
    if (item.kind === 'emptyToday') return <HomeEmptyChores
      message={noPersonalChores ? '家事が未設定' : sharedOnly ? '今日の共有家事はありません。' : '今日の家事はありません。'}
      action={noPersonalChores ? { title: '家事を選ぶ', onPress: () => setPanel('家事一覧') } : personalSetup} />;
    if (!('item' in item)) return null;
    const row = item.item;
    const showSource = item.showSource;
    if (row.source === 'personal') {
      const { chore, completed, entryId, windowStart, windowEnd, seasonalWork, suggestedDate } = row.row;
      const last = listRows[index + 1]?.kind !== item.kind;
      if (!shared) return <View style={homeChoreListCorners(listRows[index - 1]?.kind !== item.kind, last)}>
        <TaskCheckboxRow chore={chore} source="personal" home completed={completed} seasonalWork={seasonalWork} overdue={item.kind === 'expired'}
          lastInList={last}
          homeRainNotice={item.kind === 'today' && suggestedDate === forecast.rainNotice?.date ? forecast.rainNotice.text : undefined}
          urgent={isTaskUrgent({ completed, load: chore.load, recommendedDate: suggestedDate, windowStart, windowEnd }, homeReviewToday)}
          executionWindow={windowStart && windowEnd ? { start: windowStart, end: windowEnd } : undefined}
          onOpen={() => setPanel(chore)} onToggle={entryId ? () => complete(entryId, !completed) : undefined} />
      </View>;
      return <V2PrivateTaskCard row={row.row} busy={false} home mixedSources={mixedSources} run={runLocal} onOpen={() => setPanel(chore)}
        homeDate={homeReviewToday} showHomeSource={showSource} overdue={item.kind === 'expired'}
        feedback={{ values: noPending, supports: () => Boolean(entryId), request: (_key, value) => Boolean(entryId && complete(entryId, value)),
          run: (_key, _completed, work) => runLocal(work) }} />;
    }
    const { round, subject } = row;
    const chore = model.plan.chores.find(value => value.id === round.choreId);
    if (!chore) return null;
    const assign = async (ids: readonly string[]) => {
      setEdits(current => ({ ...current, assignees: new Map(current.assignees).set(round.id, ids) }));
      return [];
    };
    const actions: ComponentProps<typeof V2RoundCard>['actions'] = {
      claim: () => assign([homeReviewViewer]), releaseClaim: () => assign([]),
      complete: async () => { complete(round.id, true); return []; },
      undoMany: async () => { complete(round.id, false); return []; },
      // Assignment requests belong to the round detail screen.
      requestAssignment: async () => { throw new Error('担当変更の申請はこの確認画面の対象外です。'); },
    };
    return <V2RoundCard home homeDate={item.kind === 'upcoming' && item.item.source === 'shared' ? item.item.date : undefined} mixedSources={mixedSources} model={model} round={round} subject={subject} actions={actions} busy={false} run={runLocal}
      showHomeSource={showSource} overdue={item.kind === 'expired'}
      recommendation={recommendations.get(subject.id)} onOpen={() => setPanel({ ...chore, householdId: model.plan.groupId })}
      feedback={{ values: noPending, supports: () => true, request: (_key, value) => complete(round.id, value),
        run: (_key, _value, work) => runLocal(work) }} />;
  };
  const groupName = shared ? homeReviewGroup : undefined;
  const list = <View style={styles.frame}>
    {onExit ? <NavigationHeader><SettingsHeader title="ホーム"
      backAccessibilityLabel="UI確認用データ一覧へ戻る" onBack={onExit} /></NavigationHeader> : null}
    <HomeHeaderFrame workspaceName={groupName} forecastBackdrop={forecast.backdrop}>
      <HomeHeaderContent today={homeReviewToday} workspaceName={groupName} birthday={fixture.birthday}
      forecast={forecast.today ? <HomeForecastRow {...forecast.today} headerDate={homeReviewToday} onOpen={() => {
        setPreviewRegion(null);
        setPanel('天気予報');
      }} /> : null}
      onHelp={() => setPanel('ヘルプ')} onGroup={() => setPanel('グループ')} onSettings={() => setPanel('設定')} /></HomeHeaderFrame>
    <HomeMotionList animateLayout={scenario !== 'private-unavailable'} data={listRows} keyExtractor={row => row.key}
      renderItem={({ item, index }) => shared
        ? <View style={sharedHomeListRowStyle(item.kind, listRows[index - 1]?.kind, listRows[index + 1]?.kind)}>{renderRow(item, index)}</View>
        : renderRow(item, index)}
      initialNumToRender={8} contentContainerStyle={shared ? styles.groupList : styles.personalList}
      ListHeaderComponent={<View style={shared ? undefined : styles.personalHeader}>
        <HomeProgress total={total} done={done} summary={summary} />
        <HomeWasteLabels entries={shared ? waste.map(entry => ({ key: entry.key, label: entry.occurrence.label }))
          : snapshot.upcomingWasteDates.map(occurrence => ({ key: occurrence.scheduleId, label: occurrence.label }))} />
        {total > 0 ? <SectionHeading title="今日の家事" trailing={sortButton} /> : null}
      </View>}
      ListFooterComponentStyle={shared ? styles.groupFooter : undefined}
      ListFooterComponent={<>{!listRows.some(row => row.kind === 'weeks') ? <>{weeklyForecast}<HomeMeals preview /></> : null}{personalSetup && !listRows.some(row => row.kind === 'emptyToday') ? <HomeEmptyChores action={personalSetup} /> : null}
        <HomeLinks onHistory={() => setPanel('実施履歴')} onWaste={() => setPanel('ゴミ収集日')} /></>} />
    {undo ? <View pointerEvents="box-none" style={styles.toast}><CompletionToast onUndo={() => complete(undo, false)} /></View> : null}
  </View>;
  return <ChoreLibraryPane library={list} detail={panel === '天気予報' ? <WeatherForecastScreen cache={previewRegion && previewRegion.name !== forecast.region ? null : forecast.cache}
      region={previewRegion?.label ?? forecast.region} now={forecast.now} onRegionChange={setPreviewRegion} onBack={() => setPanel(null)} />
    : panel === '家事一覧'
    ? <ReviewChoreSelection chores={snapshot.chores} onBack={() => setPanel(null)} save={async (ids, enabled) => {
      setEdits(current => ({ ...current, enabledChoreIds: planPersonalChoreSelection(current.enabledChoreIds ?? [], ids, enabled) }));
    }} />
    : panel ? <ReviewPanel panel={panel} fixture={fixture} order={order} onSort={toggleOrder}
      forecastDisplay={scenario === 'weather' || scenario === 'weather-unavailable' ? { value: weatherMode, set: setWeatherMode } : undefined}
      onBack={() => setPanel(null)} /> : null} />;
}

function ReviewChoreSelection({ chores, onBack, save }: {
  chores: readonly ChoreDefinition[]; onBack(): void; save(ids: string[], enabled: boolean): Promise<void>;
}) {
  const [expanded, setExpanded] = useState(() => new Set(groupChores(chores).slice(0, 1).map(([category]) => category)));
  const [selected, setSelected] = useState<ChoreDefinition>();
  return <ChoreLibraryPane library={<View style={styles.frame}>
    <SettingsHeader title="家事一覧" onBack={onBack} backAccessibilityLabel="ホームに戻る" />
    <ScrollView contentContainerStyle={styles.panel}>
      <ChoreToggleList chores={chores} expanded={expanded} setExpanded={setExpanded} personalSelection save={save}
        onOpen={id => setSelected(chores.find(chore => chore.id === id))} />
    </ScrollView>
  </View>} detail={selected ? <View style={styles.frame}>
    <SettingsHeader title="家事の説明" onBack={() => setSelected(undefined)} backAccessibilityLabel="家事一覧に戻る" />
    <ScrollView contentContainerStyle={styles.panel}><ChoreGuide chore={selected} mode="balanced" /></ScrollView>
  </View> : null} />;
}

/** Auxiliary actions stay inside the selected fictional household. */
function ReviewPanel({ panel, fixture, order, onSort, forecastDisplay, onBack }: {
  panel: Panel; fixture: ReturnType<typeof homeReviewData>; order: LoadOrder; onSort: () => void; onBack: () => void;
  forecastDisplay?: { value: HomeWeatherMode; set: (value: HomeWeatherMode) => void };
}) {
  const { snapshot, model } = fixture;
  const nameOf = v2MemberLabels(model.plan.members);
  const history = model.plan.history.filter(record => record.active && v2CanShowCompletion(model, record));
  return <View style={styles.frame}><NavigationHeader><SettingsHeader title={typeof panel === 'string' ? panel : '家事の説明'} onBack={onBack} /></NavigationHeader>
    <ScrollView contentContainerStyle={styles.panel}>
      {typeof panel !== 'string' ? <ChoreGuide chore={panel} mode="balanced" /> : null}
      {panel === 'ヘルプ' ? <Text style={styles.body}>{HELP_SECTIONS[0].paragraphs[0]} 家事名を押すと、手順や道具を確認できます。</Text> : null}
      {panel === 'グループ' ? fixture.shared ? <><SectionHeading title={homeReviewGroup} />
        {model.plan.members.map(member => <Text style={styles.body} key={member.userId}>{member.displayName}{member.userId === homeReviewViewer ? '（自分）' : ''}</Text>)}</>
        : <Text style={styles.muted}>参加中のグループはありません。</Text> : null}
      {panel === '設定' ? <SectionHeading title="家事の並び順" trailing={<LoadSortButton order={order} onPress={onSort} />} /> : null}
      {forecastDisplay && panel === '設定' ? <SettingsGroup title="天気予報・洗濯">
        <HomeWeatherModeSetting mode={forecastDisplay.value} onChange={forecastDisplay.set} />
      </SettingsGroup> : null}
      {panel === 'ゴミ収集日' ? fixture.waste.length ? fixture.waste.map(occurrence => <WasteOccurrenceCard key={occurrence.scheduleId} occurrence={occurrence} listRow />)
        : <Text style={styles.muted}>登録したゴミ収集日はありません。</Text> : null}
      {panel === '実施履歴' ? <>
        {!snapshot.completions.length && !history.length ? <Text style={styles.muted}>実施履歴はありません。</Text> : null}
        {snapshot.completions.map(record => <PersonalHistoryRecord key={record.id} completion={record} timeZone={snapshot.timeZone} name={snapshot.chores.find(chore => chore.id === record.choreId)?.name ?? '家事'} />)}
        {history.map(record => <HistoryRecordRow key={record.operationId} name={model.plan.chores.find(chore => chore.id === record.choreId)?.name ?? '家事'}
          time={new Date(record.performedAt).toLocaleTimeString('ja-JP', { timeZone: model.plan.timeZone, hour: '2-digit', minute: '2-digit' })}
          status={record.acceptance === 'pending' ? '代行の承認待ち' : undefined} attention={record.acceptance === 'pending'}
          details={<><Text style={styles.caption}>当時の担当者：{record.originalAssigneeIds.map(nameOf).join('・') || '未確定'}</Text><Text style={styles.caption}>実施者：{nameOf(record.performerUserId)}</Text></>} />)}
      </> : null}
    </ScrollView></View>;
}
const styles = StyleSheet.create({
  frame: { flex: 1, minHeight: 0, backgroundColor: palette.background },
  groupList: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 40 },
  groupFooter: { marginTop: 10 },
  personalList: { width: '100%', maxWidth: 820, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 4, paddingBottom: 80 },
  personalHeader: { gap: 12 }, panel: { gap: 12, padding: 18, paddingBottom: 40 },
  body: { ...typography.body, color: palette.ink }, muted: { ...typography.body, color: palette.muted, paddingVertical: 6 },
  caption: { ...typography.caption, color: palette.muted },
  toast: { position: 'absolute', bottom: 8, left: 0, right: 0 },
});
