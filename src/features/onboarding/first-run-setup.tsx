import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentRef } from 'react';
import { BackHandler, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { NavigationSwipeExclusion, NavigationSwipeSurface } from '@/components/navigation-swipe-surface';
import { useReducedMotion } from 'react-native-reanimated';
import { SafeAreaView } from '@/components/screen-safe-area';
import { usePlannerData } from '@/hooks/use-planner-data';

import { AppButton, SectionHeading, navigationHeaderMetrics, palette, typography } from '@/components/planner-ui';
import { AccordionSection } from '@/components/accordion-section';
import { Chevron } from '@/components/chevron';
import type { ChoreDefinition, FrequencyMode } from '@/domain/chores/types';
import { personalOnboardingChores } from '@/domain/chores/personal-catalog';
import { groupChores } from '@/domain/chores/chore-groups';
import { registeredChoreCycleDays } from '@/domain/chores/cycle-policy';
import { addDays, formatJapaneseDate, localDateFromDate } from '@/domain/scheduling/local-date';
import type { Weekday, WeatherLocation } from '@/domain/shared/types';
import { completeFirstSetup, FirstSetupWasteConflict } from '@/platform/storage/repository';
import { municipalityWeatherLocation } from '@/features/weather/municipality-search';
import { MunicipalityChoices } from '@/features/weather/municipality-choices';
import type { WeatherRegionCandidate } from '@/features/weather/municipality-search';
import { useMunicipalitySuggestions } from '@/features/weather/use-municipality-suggestions';
import type { PlannerSnapshot, SetupSubmission } from '@/platform/storage/repository';
import type { WasteScheduleInput } from '@/features/waste/contracts';
import { WasteScheduleEditor, type WasteSetupEditor, type WasteSetupStatus } from '@/features/waste/waste-schedule-editor';
import { WasteRegistrationHeading, WasteRuleItem } from '@/features/waste/waste-settings-ui';
import { generateWasteCollectionDates } from '@/features/waste/weekly-scheduler';
import { useWasteTypeColor } from '@/features/waste/use-waste-type-color';
import { SettingsAction, SettingsGroup, SettingsLabel, SettingsSegments } from '../../components/settings-controls';
import { SettingsCheckboxMark } from '../../components/settings-checkbox';
import { SettingsHeader } from '../../components/settings-header';
import { SearchField } from '../../components/search-field';
import { WeekdayChoices } from '../../components/weekday-choices';
import { finishStartupDisplay } from '@/platform/diagnostics/startup-splash';
import { retryPlannerDisplayRead } from '@/platform/storage/planner-read-retry';
import { SettingsList, SettingsRow } from '@/features/settings/settings-navigation';
import { previousTimingForPlan, previousTimingOptions, type PreviousTiming } from './previous-timing';
import { personalOnboardingAdditionalChores } from './additional-chores';

const modeOptions: { id: FrequencyMode; title: string }[] = [
  { id: 'frequent', title: 'こまめ' },
  { id: 'balanced', title: '適度' },
  { id: 'relaxed', title: '少なめ' },
];

const weekdayOptions: { id: Weekday; label: string }[] = [
  { id: 1, label: '月' }, { id: 2, label: '火' }, { id: 3, label: '水' }, { id: 4, label: '木' },
  { id: 5, label: '金' }, { id: 6, label: '土' }, { id: 7, label: '日' },
];
const setupStepCount = 2;
const setupColumnWidth = 540;
const setupSidePadding = 20;
const budgetOptions = [{ id: '15', label: '15分' }, { id: '30', label: '30分' }, { id: '60', label: '60分' }, { id: 'none', label: 'なし' }];
const timeOptions = {
  workday: [{ id: '1080-1200', label: '18–20時' }, { id: '1140-1260', label: '19–21時' }, { id: '1200-1320', label: '20–22時' }],
  holiday: [{ id: '540-720', label: '9–12時' }, { id: '540-1140', label: '9–19時' }, { id: '780-1080', label: '13–18時' }],
};
const capacityDays = [{ kind: 'workday', label: '休日以外' }, { kind: 'holiday', label: '休日' }] as const;
const optionalTitles = { previous: '前回の実施', weather: '天気予報・洗濯', waste: 'ゴミ収集日', capacity: '家事の時間設定' } as const;
const capacitySummaryTitle = '家事ができる時間帯・1日の上限';
const optionalSettings = ['previous', 'weather', 'waste'] as const;

export function FirstRunSetup({ snapshot, onComplete, loadError }: { snapshot: PlannerSnapshot; onComplete: () => Promise<void>; loadError?: string | null }) {
  const { database } = usePlannerData();
  return <FirstRunSetupForm snapshot={snapshot} onComplete={onComplete} loadError={loadError} persist={submission => completeFirstSetup(database, submission)} />;
}

export type FirstRunPage = 'chores' | 'rhythm' | keyof typeof optionalTitles;
export function FirstRunSetupForm({ snapshot, onComplete, loadError, persist, initialPage = 'chores', referenceDate, onExit, exitAccessibilityLabel = 'UI確認用データ一覧へ戻る' }: {
  snapshot: PlannerSnapshot; onComplete: () => Promise<void>; loadError?: string | null;
  persist(submission: SetupSubmission): Promise<void>; initialPage?: FirstRunPage; referenceDate?: PlannerSnapshot['today']; onExit?: () => void; exitAccessibilityLabel?: string;
}) {
  useLayoutEffect(() => { finishStartupDisplay(); }, []);
  const { width, fontScale } = useWindowDimensions();
  const setupContentWidth = Math.min(width, setupColumnWidth) - setupSidePadding * 2;
  const capacityLabelWidth = Math.ceil(70 * Math.max(1, fontScale));
  const stackCapacity = (setupContentWidth - 26) / Math.max(1, fontScale) < 250;
  const stackFrequency = setupContentWidth < modeOptions.length * (3 * typography.label.fontSize * fontScale + 20);
  const wasteTypeColor = useWasteTypeColor();

  const basicChores = personalOnboardingChores(snapshot.chores);
  const additionalChores = personalOnboardingAdditionalChores(snapshot.chores);
  const availableChores = [...basicChores, ...additionalChores];
  const [step, setStep] = useState(initialPage === 'chores' ? 0 : 1);
  const [optional, setOptional] = useState<keyof typeof optionalTitles | null>(initialPage === 'chores' || initialPage === 'rhythm' ? null : initialPage);
  const [budget, setBudget] = useState({ workday: 'none', holiday: 'none' });
  const [bands, setBands] = useState({ workday: '1140-1260', holiday: '540-1140' });
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollViewportHeight = useRef(0);
  const revealAdditionalOnLayout = useRef(false);
  const reduceMotion = useReducedMotion();

  const [mode, setMode] = useState(snapshot.settings.frequencyMode);
  const [restDays, setRestDays] = useState<Weekday[]>(snapshot.settings.restDays as Weekday[]);
  const [enabledChoreIds, setEnabledChoreIds] = useState(() =>
    new Set(availableChores.filter((chore) => chore.enabled).map((chore) => chore.id)),
  );
  const [additionalOpen, setAdditionalOpen] = useState(false);
  const [previousChoices, setPreviousChoices] = useState<Record<string, PreviousTiming | undefined>>({});
  const notificationsEnabled = false;
  const [weatherRegion, setWeatherRegion] = useState('');
  const [weatherLocation, setWeatherLocation] = useState<WeatherLocation | null>(snapshot.settings.weatherLocation ?? null);
  const [weatherSearchEnabled, setWeatherSearchEnabled] = useState(false);
  const searchForWeather = weatherSearchEnabled || !weatherLocation;
  const weatherSuggestions = useMunicipalitySuggestions(weatherRegion, optional === 'weather' && searchForWeather);
  const leaveWeatherLabel = !weatherLocation ? '選ばずに戻る' : weatherSearchEnabled ? '変更せずに戻る' : 'この地域で戻る';
  const go = useCallback((next: number, page: typeof optional = null) => {
    if (optional === 'weather') Keyboard.dismiss();
    if (page === 'weather') {
      setWeatherRegion(weatherLocation?.displayName ?? '');
      setWeatherSearchEnabled(false);
    }
    setStep(next);
    setOptional(page);
    revealAdditionalOnLayout.current = false;
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [optional, weatherLocation, setWeatherRegion, setWeatherSearchEnabled]);
  const [saving, setSaving] = useState(false);
  const [committed, setCommitted] = useState(false);
  const [openingHome, setOpeningHome] = useState(false);
  const [homeUnavailable, setHomeUnavailable] = useState(false);
  const openHome = useRef(onComplete);
  useEffect(() => { openHome.current = onComplete; }, [onComplete]);
  useEffect(() => {
    if (!openingHome) return;
    return retryPlannerDisplayRead(async () => {
      await openHome.current();
      return true;
    }, recovered => {
      setHomeUnavailable(!recovered);
      setOpeningHome(false);
    });
  }, [openingHome]);
  const savingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const originalWaste = useRef(snapshot.wasteSchedules);
  const [wasteSchedules, setWasteSchedules] = useState<WasteScheduleInput[]>(() => [...snapshot.wasteSchedules]);
  const [editingWaste, setEditingWaste] = useState<WasteScheduleInput | undefined>();
  const [wasteStatus, setWasteStatus] = useState<WasteSetupStatus>('idle');
  const backFromStep = useCallback(() => go(optional ? 1 : 0), [go, optional]);
  useEffect(() => {
    if (Platform.OS !== 'android' || (!optional && step !== 1)) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!saving && !committed && !(optional === 'waste' && wasteStatus === 'saving')) backFromStep();
      return true;
    });
    return () => subscription.remove();
  }, [backFromStep, committed, optional, saving, step, wasteStatus]);
  const wasteSubmit = useRef<() => Promise<boolean>>(undefined);
  const [wasteEditor] = useState<WasteSetupEditor>(() => ({
    drafts: new Map(), setStatus: setWasteStatus,
    registerSubmit(submit) {
      wasteSubmit.current = submit;
      return () => { if (wasteSubmit.current === submit) wasteSubmit.current = undefined; };
    },
  }));
  const wasteSequence = useRef(0);
  const finishWaste = async () => {
    if (wasteStatus === 'idle' || (wasteStatus === 'ready' && await wasteSubmit.current?.())) go(1);
  };

  const toggleRestDay = (weekday: Weekday) => {
    setRestDays((current) => current.includes(weekday)
      ? current.filter((item) => item !== weekday)
      : [...current, weekday].sort() as Weekday[]);
  };

  const toggleChore = (choreId: string) => {
    setEnabledChoreIds((current) => {
      const next = new Set(current);
      if (next.has(choreId)) next.delete(choreId);
      else next.add(choreId);
      return next;
    });
  };
  const selectBasicChores = (enable: boolean) => setEnabledChoreIds(current => {
    const next = new Set(current);
    for (const chore of basicChores) {
      if (enable) next.add(chore.id);
      else next.delete(chore.id);
    }
    return next;
  });
  const toggleAdditional = () => {
    const opening = !additionalOpen;
    revealAdditionalOnLayout.current = opening;
    setAdditionalOpen(opening);
  };
  const revealAdditionalCategories = (event: LayoutChangeEvent) => {
    const viewportHeight = scrollViewportHeight.current;
    if (!additionalOpen || !revealAdditionalOnLayout.current || viewportHeight <= 0) return;
    revealAdditionalOnLayout.current = false;
    const { y, height } = event.nativeEvent.layout;
    // Reveal the bottom of the list, or keep its header visible if it is taller than the viewport.
    const offset = Math.max(0, Math.min(y, y + height - viewportHeight));
    if (offset > 0) scroll.current?.scrollTo({ y: offset, animated: !reduceMotion });
  };

  const selectWeatherCandidate = (candidate: WeatherRegionCandidate) => {
    setWeatherLocation(municipalityWeatherLocation(candidate, weatherRegion));
    setWeatherRegion(candidate.label);
    setWeatherSearchEnabled(false);
    Keyboard.dismiss();
  };

  const capacity = (kind: 'workday' | 'holiday') => {
    const [startMinute, endMinute] = bands[kind].split('-').map(Number);
    return { ...(budget[kind] === 'none' ? {} : { maximumMinutes: Number(budget[kind]) }), allowedBands: [{ startMinute, endMinute }] };
  };
  const saveSetup = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const today = referenceDate ?? localDateFromDate(new Date());
      const previousDates = Object.fromEntries(previousRows.map(({ chore, cycle }) => [
        chore.id, previousTimingForPlan(today, cycle, previousChoices[chore.id]),
      ]));
      await persist({
        frequencyMode: mode,
        restDays,
        enabledChoreIds: [...enabledChoreIds],
        previousDates,
        notificationsEnabled,
        weatherLocation,
        wasteSchedules,
        originalWasteSchedules: originalWaste.current,
        dayTypes: { workday: capacity('workday'), holiday: capacity('holiday') },
      });
      setCommitted(true);
      try { await onComplete(); }
      catch { setOpeningHome(true); }
    } catch (cause) {
      if (cause instanceof FirstSetupWasteConflict) {
        const { latest, scheduleId } = cause;
        const originals = originalWaste.current.filter(rule => rule.id !== scheduleId);
        originalWaste.current = latest ? [...originals, latest] : originals;
        setWasteSchedules(rules => [...rules.filter(rule => rule.id !== scheduleId), ...(latest ? [latest] : [])]);
        wasteEditor.drafts.delete(scheduleId);
        setEditingWaste(undefined);
        go(1, 'waste');
        setError(cause.message);
      } else setError('初回設定を保存できませんでした。');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const enabledChores = availableChores.filter((chore) => enabledChoreIds.has(chore.id));
  const selectedCount = enabledChores.length;
  const basicCount = basicChores.filter(chore => enabledChoreIds.has(chore.id)).length;
  const previousRows = enabledChores.flatMap(chore => {
    const cycle = chore.personalSchedule ? undefined : registeredChoreCycleDays(chore, mode);
    return cycle === undefined ? [] : [{ chore, cycle }];
  });
  const capacitySummary = capacityDays.map(({ kind, label }) => {
    const band = timeOptions[kind].find(option => option.id === bands[kind])?.label ?? '';
    const limit = budget[kind] === 'none' ? '1日の上限なし' : `1日${budget[kind]}分まで`;
    return { label, value: `${band}・${limit}` };
  });

  const backDisabled = saving || optional === 'waste' && wasteStatus === 'saving';
  const atStart = !optional && step === 0;
  const canGoBack = !atStart || Boolean(onExit);
  const requestBack = () => {
    if (savingRef.current || backDisabled) return;
    if (atStart) onExit?.();
    else backFromStep();
  };
  if (committed) return <NavigationSwipeExclusion style={styles.scroll}><NavigationSwipeSurface onPrevious={onExit}>
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']} onLayout={finishStartupDisplay}>
    {onExit ? <View style={styles.navigation}><SettingsHeader title="初回設定" onBack={onExit} backAccessibilityLabel={exitAccessibilityLabel} /></View> : null}
    <View style={styles.content}>
      {!openingHome && (homeUnavailable || loadError)
        ? <>
          <Text accessibilityRole="alert" style={styles.error}>端末に保存した家事を表示できませんでした。</Text>
          <SettingsAction title="家事を読み込む" onPress={() => setOpeningHome(true)} />
        </>
        : <Text style={styles.body}>家事を読み込んでいます。</Text>}
    </View>
  </SafeAreaView></NavigationSwipeSurface></NavigationSwipeExclusion>;

  return <NavigationSwipeExclusion style={styles.scroll}><NavigationSwipeSurface onPrevious={canGoBack ? requestBack : undefined} enabled={!backDisabled}>
    <KeyboardAvoidingView style={styles.scroll} enabled={optional === 'weather'} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']} onLayout={finishStartupDisplay}>
      <View style={styles.navigation}>
        <SettingsHeader backAccessibilityLabel={!optional && step === 0 && onExit ? exitAccessibilityLabel : '戻る'} title={optional ? optionalTitles[optional] : '初回設定'}
          onBack={requestBack} backDisabled={backDisabled} hideBack={!canGoBack} />
      </View>
      <ScrollView ref={scroll}
        style={styles.scroll}
        onLayout={event => { scrollViewportHeight.current = event.nativeEvent.layout.height; }}
        contentContainerStyle={[styles.content, !optional && styles.setupColumn]}
        keyboardShouldPersistTaps="handled">
        {loadError ? <Text style={styles.error}>{loadError}</Text> : null}
        {!optional ? <View style={styles.stepHeading}>
          <Text accessibilityRole="header" style={[styles.title, step === 0 && styles.choresTitle]}>{step === 0 ? '普段の家事を選ぶ' : '生活リズム'}</Text>
          <View accessible accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: setupStepCount, now: step + 1, text: `全${setupStepCount}ステップの${step + 1}番目` }}
            style={styles.stepProgress}>
            <Text aria-hidden style={styles.stepNumber}>{step + 1} / {setupStepCount}</Text>
            <View aria-hidden style={styles.stepTracks}>
              <View style={[styles.stepTrack, styles.stepCurrent]} />
              <View style={[styles.stepTrack, step === 1 && styles.stepCurrent]} />
            </View>
          </View>
        </View> : null}
        {!optional && step === 0 ? <>
          {availableChores.length > 0 ? <View style={styles.selectionToolbar}>
            <Text style={styles.selectionCount}>{selectedCount}件を選択中</Text>
            {basicChores.length ? <View style={styles.bulkActions}>
              <AppButton title="基本を全選択" variant="quiet" compact style={styles.bulkAction}
                onPress={() => selectBasicChores(true)} disabled={basicCount === basicChores.length} />
              <AppButton title="基本を全解除" variant="quiet" compact style={styles.bulkAction}
                onPress={() => selectBasicChores(false)} disabled={!basicCount} />
            </View> : null}
          </View>
            : <Text style={styles.hint}>選べる家事がありません。あとから家事を追加できます。</Text>}
          <SetupChoreList chores={basicChores} selected={enabledChoreIds} onToggle={toggleChore} />
          {additionalChores.length ? <View style={styles.additionalChores} onLayout={revealAdditionalCategories}>
            <Pressable accessibilityRole="button" accessibilityLabel="ほかの家事を追加" accessibilityState={{ expanded: additionalOpen }}
              accessibilityValue={selectedCount > basicCount ? { text: `${selectedCount - basicCount}件選択中` } : undefined}
              onPress={toggleAdditional}
              style={({ pressed }) => [styles.additionalToggle, pressed && styles.rowPressed]}>
              <Text style={styles.additionalLabel}>ほかの家事を追加</Text>
              {selectedCount > basicCount ? <Text style={styles.selectionCount}>{selectedCount - basicCount}件</Text> : null}
              <Chevron direction={additionalOpen ? 'up' : 'down'} />
            </Pressable>
            {additionalOpen ? <View style={styles.additionalCategories}>
              {groupChores(additionalChores).map(([title, chores]) => <SetupAdditionalChoreCategory key={title}
                title={title} chores={chores} selected={enabledChoreIds} onToggle={toggleChore} />)}
            </View> : null}
          </View> : null}
        </> : null}
        {!optional && step === 1 ? <>
          <View style={styles.rhythmSection}>
            <SettingsLabel>休日</SettingsLabel>
            <WeekdayChoices options={weekdayOptions} selected={restDays} tone="quiet" wrap={setupContentWidth < 338}
              disabled={saving} onToggle={day => toggleRestDay(day as Weekday)} />
          </View>
          <View style={styles.rhythmSection}>
            <SettingsLabel>家事の頻度</SettingsLabel>
            <SettingsSegments fullWidth tone="quiet" stacked={stackFrequency} value={mode}
              options={modeOptions.map(option => ({ id: option.id, label: option.title }))}
              onValueChange={value => setMode(value as FrequencyMode)} disabled={saving} />
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={`${capacitySummaryTitle}を変更`} accessibilityValue={{ text: capacitySummary.map(row => `${row.label}、${row.value}`).join('。') }}
            accessibilityState={{ disabled: saving }} disabled={saving} onPress={() => go(1, 'capacity')} style={({ pressed }) => [styles.capacitySummary, pressed && styles.rowPressed]}>
            <View style={styles.capacityHeader}><Text style={[styles.label, styles.capacityTitle]}>{capacitySummaryTitle}</Text><Text style={styles.capacityAction}>変更</Text></View>
            {capacitySummary.map(({ label, value }) => <View key={label} style={[styles.capacityRow, stackCapacity && styles.capacityRowStacked]}>
              <Text style={[styles.capacityDay, !stackCapacity && { width: capacityLabelWidth }]}>{label}</Text>
              <Text style={styles.capacityValue}>{value}</Text>
            </View>)}
          </Pressable>
          <View style={[styles.rhythmSection, styles.optionalSettings]}>
            <SettingsLabel>任意設定</SettingsLabel>
            <SettingsList>
              {optionalSettings.map(page => page === 'previous' && !previousRows.length ? null
                : <SettingsRow key={page} title={optionalTitles[page]} onPress={() => go(1, page)} disabled={saving} />)}
            </SettingsList>
          </View>
        </> : null}
        {optional === 'capacity' ? capacityDays.map(({ kind, label }) => <SettingsGroup key={kind} title={label}>
          <View style={styles.presetSection}>
            <Text style={styles.label}>家事ができる時間帯</Text>
            <SettingsSegments fullWidth tone="quiet" stacked={stackCapacity} value={bands[kind]} options={timeOptions[kind]} onValueChange={value => setBands(current => ({ ...current, [kind]: value }))} disabled={saving} />
          </View>
          <View style={styles.presetSection}>
            <Text style={styles.label}>1日の家事時間の上限</Text>
            <SettingsSegments fullWidth tone="quiet" stacked={stackCapacity} value={budget[kind]} options={budgetOptions} onValueChange={value => setBudget(current => ({ ...current, [kind]: value }))} disabled={saving} />
          </View>
        </SettingsGroup>) : null}
        {optional === 'previous' ? (
          <>
            {previousRows.length === 0 ? <Text style={styles.hint}>実施時期を選ぶ家事がありません。</Text> : null}
            {previousRows.map(({ chore, cycle }) => {
              const { options, value } = previousTimingOptions(cycle, previousChoices[chore.id]);
              const optionWidth = options.reduce((total, { label }) => total
                + Math.max(44, label.replace(/[0-9]/gu, '').length * typography.label.fontSize * fontScale
                  + (label.match(/[0-9]/gu)?.length ?? 0) * 0.6 * typography.label.fontSize * fontScale + 20), 2);
              const stacked = setupContentWidth < optionWidth;
              return <View key={chore.id} style={styles.previousRow}>
                <SettingsLabel>{chore.name}</SettingsLabel>
                <SettingsSegments fullWidth={stacked} fitContent={!stacked} tone="quiet" stacked={stacked} value={value}
                  options={options.map(option => ({ ...option, accessibilityLabel: `${chore.name}、${option.label}` }))}
                  onValueChange={id => setPreviousChoices(current => ({ ...current, [chore.id]: options.find(option => option.id === id)?.timing }))}
                  disabled={saving} />
              </View>;
            })}
          </>
        ) : null}

        {optional === 'weather' ? (
          <>
            <Text style={styles.hint}>天気に合わせて洗濯予定を調整します。</Text>
            <SearchField value={weatherRegion} editable={!saving} onChangeText={value => {
              setWeatherRegion(value);
              setWeatherSearchEnabled(true);
            }}
              placeholder="市区町村名（例：横浜市）" accessibilityLabel="天気予報に使う市区町村" />
            {searchForWeather ? <>
              <MunicipalityChoices candidates={weatherSuggestions.candidates} disabled={saving} onSelect={selectWeatherCandidate} />
              {weatherSuggestions.status === 'empty' ? <Text style={styles.hint}>市区町村が見つかりませんでした。</Text> : null}
            </> : null}
            {weatherLocation ? <SettingsAction title="地域を設定しない" intent="auxiliary" onPress={() => {
                setWeatherLocation(null);
                setWeatherRegion('');
                setWeatherSearchEnabled(false);
                Keyboard.dismiss();
            }} disabled={saving} /> : null}
          </>
        ) : null}

        {optional === 'waste' ? (
          <>

            <WasteScheduleEditor key={editingWaste?.id ?? 'new'} initial={editingWaste} disabled={saving} setup={wasteEditor}
              onCancel={editingWaste ? () => {
                wasteEditor.drafts.delete(editingWaste.id ?? '');
                setEditingWaste(undefined);
              } : undefined}
              onSubmit={async (schedule) => {
                const draft = { ...schedule, id: schedule.id ?? `setup-waste-${Date.now()}-${wasteSequence.current++}` };
                setWasteSchedules((current) => current.some((item) => item.id === draft.id)
                  ? current.map((item) => item.id === draft.id ? draft : item) : [...current, draft]);
                setEditingWaste(undefined);
              }} />
            <WasteRegistrationHeading count={wasteSchedules.length} />
            <View>{wasteSchedules.map(schedule => <WasteRuleItem key={schedule.id} rule={schedule} rules={wasteSchedules} disabled={saving}
              onEdit={() => setEditingWaste(schedule)} onDelete={() => {
                wasteEditor.drafts.delete(schedule.id ?? '');
                setWasteSchedules(current => current.filter(item => item.id !== schedule.id));
                if (editingWaste?.id === schedule.id) setEditingWaste(undefined);
              }} />)}</View>
            {wasteSchedules.length ? <SectionHeading title="次の収集日" /> : null}
            {wasteSchedules.flatMap((schedule) => generateWasteCollectionDates({ ...schedule, id: schedule.id!, householdId: snapshot.household.id }, localDateFromDate(new Date()), addDays(localDateFromDate(new Date()), 35)))
              .sort((left, right) => left.date.localeCompare(right.date)).slice(0, 4)
              .map((occurrence) => <Text key={`${occurrence.scheduleId}-${occurrence.date}`} style={[styles.hint, { color: wasteTypeColor(occurrence.label) }]}>{formatJapaneseDate(occurrence.date, { weekday: true })}　{occurrence.label}</Text>)}
          </>
        ) : null}


      </ScrollView>

      <View style={styles.footer}>
        <View style={[styles.footerContent, !optional && styles.setupColumn]}>
          {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
          {optional === 'waste' ? <SettingsAction title={wasteStatus === 'saving' ? '保存中…' : wasteStatus === 'ready' ? editingWaste ? '変更を保存して戻る' : '収集日を追加して戻る' : '設定を続ける'}
            intent="primary" onPress={() => void finishWaste()} disabled={saving || wasteStatus === 'saving'} />
            : optional ? <SettingsAction title={optional === 'weather' ? leaveWeatherLabel : '設定を続ける'} intent="primary" onPress={() => go(1)} disabled={saving} />
            : step === 0 ? <SettingsAction title={selectedCount === 0 ? '家事はあとで選ぶ' : '次へ'} intent="primary" onPress={() => go(1)} disabled={saving} />
              : <SettingsAction title={saving ? '設定中…' : '設定して始める'} intent="primary" onPress={() => void saveSetup()} disabled={saving} />}
        </View>
      </View>
    </SafeAreaView>
  </KeyboardAvoidingView></NavigationSwipeSurface></NavigationSwipeExclusion>;
}

type SetupChoreListProps = {
  chores: readonly ChoreDefinition[]; selected: ReadonlySet<string>; onToggle(id: string): void;
};
function SetupChoreList({ chores, selected, onToggle }: SetupChoreListProps) {
  const groups = { 掃除: [] as ChoreDefinition[], 洗濯: [] as ChoreDefinition[], その他: [] as ChoreDefinition[] };
  for (const chore of chores) {
    const group = chore.laundryDryingPreference !== undefined || chore.category === '洗濯' ? '洗濯'
      : chore.category === '掃除' || /(?:清掃|掃除)$/u.test(chore.name) ? '掃除' : 'その他';
    groups[group].push(chore);
  }
  return Object.entries(groups).map(([title, items]) => items.length > 0 && <View key={title} style={styles.selectionGroup}>
    <SettingsLabel>{title}</SettingsLabel>
    <SetupChoreRows chores={items} selected={selected} onToggle={onToggle} />
  </View>);
}

function SetupAdditionalChoreCategory({ title, ...rows }: SetupChoreListProps & { title: string }) {
  const [expanded, setExpanded] = useState(false);
  return <AccordionSection plain title={title} expanded={expanded} onToggle={() => setExpanded(current => !current)}>
    <SetupChoreRows {...rows} />
  </AccordionSection>;
}

function SetupChoreRows({ chores, selected, onToggle }: SetupChoreListProps) {
  return <View style={styles.selectionRows}>
    {chores.map((chore, index) => {
      const checked = selected.has(chore.id);
      return <View key={chore.id}>
        {index > 0 ? <View style={styles.selectionDivider} /> : null}
        <Pressable accessibilityRole="checkbox" accessibilityLabel={chore.name} accessibilityState={{ checked }} onPress={() => onToggle(chore.id)}
          style={({ pressed }) => [styles.choreRow, pressed && styles.rowPressed]}>
          <Text style={styles.selectionName}>{chore.name}</Text>
          <SettingsCheckboxMark value={checked} />
        </Pressable>
      </View>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: palette.background },
  navigation: { paddingHorizontal: navigationHeaderMetrics.paddingHorizontal },
  scroll: { flex: 1 },
  content: { width: '100%', maxWidth: 820, alignSelf: 'center', paddingHorizontal: setupSidePadding, paddingTop: 10, paddingBottom: 22, gap: 16 },
  setupColumn: { maxWidth: setupColumnWidth },
  stepHeading: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  stepProgress: { alignItems: 'flex-end', paddingTop: 4, gap: 3 },
  stepNumber: { ...typography.small, color: palette.muted, fontVariant: ['tabular-nums'] },
  stepTracks: { flexDirection: 'row', gap: 3 },
  stepTrack: { width: 14, height: 3, borderRadius: 2, backgroundColor: palette.border },
  stepCurrent: { backgroundColor: palette.accent },
  title: { ...typography.title, fontWeight: '500', flex: 1, minWidth: 0 },
  choresTitle: { ...typography.section },
  body: { ...typography.body, color: palette.muted, marginTop: -7 },
  label: { ...typography.label, color: palette.ink, fontWeight: '700' },
  rhythmSection: { gap: 6 },
  optionalSettings: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border, paddingTop: 12 },
  capacitySummary: { minHeight: 44, gap: 7, paddingVertical: 11, paddingHorizontal: 12,
    borderWidth: StyleSheet.hairlineWidth, borderColor: palette.inputBorder, borderRadius: 12, backgroundColor: palette.elevated },
  rowPressed: { backgroundColor: palette.accentSoft },
  capacityHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  capacityTitle: { flexShrink: 1 },
  capacityAction: { ...typography.label, color: palette.accent, flexShrink: 0 },
  capacityRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  capacityRowStacked: { flexDirection: 'column', alignItems: 'stretch', gap: 2 },
  capacityDay: { ...typography.caption, fontWeight: '600', color: palette.ink, flexShrink: 0 },
  capacityValue: { ...typography.caption, color: palette.ink, flexShrink: 1 },
  presetSection: { gap: 8, paddingVertical: 4 },
  selectionToolbar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 4, marginBottom: -8 },
  selectionCount: { ...typography.caption, color: palette.muted, flexShrink: 1, fontVariant: ['tabular-nums'] },
  bulkActions: { flexDirection: 'row', flexWrap: 'wrap', maxWidth: '100%' },
  bulkAction: { paddingHorizontal: 8, maxWidth: '100%' },
  selectionGroup: { gap: 5 },
  additionalChores: { gap: 4 },
  additionalCategories: { paddingLeft: 12 },
  additionalToggle: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 10 },
  additionalLabel: { ...typography.label, color: palette.accent, fontWeight: '500', flex: 1 },
  selectionRows: { borderWidth: StyleSheet.hairlineWidth, borderColor: palette.inputBorder, borderRadius: 12, overflow: 'hidden' },
  selectionDivider: { marginHorizontal: 12, height: StyleSheet.hairlineWidth, backgroundColor: palette.border },
  hint: { ...typography.caption, color: palette.muted },
  choreRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 7 },
  selectionName: { ...typography.body, color: palette.ink, fontWeight: '500', flex: 1 },
  choreName: { ...typography.subheading, color: palette.ink, fontWeight: '600' },
  previousRow: { gap: 5, alignItems: 'flex-start' },
  error: { ...typography.label, color: palette.warning },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border, backgroundColor: palette.surface },
  footerContent: { width: '100%', alignSelf: 'center', gap: 8, paddingHorizontal: setupSidePadding, paddingTop: 10, paddingBottom: 8 },
});
