import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { SymbolView } from 'expo-symbols';
import { Pressable, StyleSheet, Text, View, useColorScheme, useWindowDimensions } from 'react-native';
import { Defs, LinearGradient, Rect, Stop, Svg } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { calendarWeekday, WEEKDAY_NAMES } from '../domain/calendar/recurrence';
import type { LoadOrder } from '../domain/scheduling/task-priority';
import { formatJapaneseDate } from '../domain/scheduling/local-date';
import type { LocalDate } from '../domain/shared/types';
import { ActionLabel, navigationHeaderMetrics, palette, typography } from './planner-ui';
import { GroupIcon } from './group-icon';
import { Chevron } from './chevron';
import type { homeSummary } from '../features/planner/home-summary';
import type { HomeWeekScope } from '../features/planner/home-presentation';
import { recordHomeFirstLayout } from '../platform/diagnostics/startup-clock';
import { useOwnBirthday } from '../features/calendar/use-local-calendar';
import { BirthdayCake } from './birthday-cake';
import { homePanelBackgroundColor, plannerColorsForScheme } from './planner-theme';
import { SettingsSegments } from './settings-controls';
import { WasteTypeLabel } from './waste-type-icon';
import { useHomeBackground } from '../hooks/use-home-display';
import type { HomeForecastBackdrop } from '../features/weather/home-forecast';
import { HomeWeatherMoon, HomeWeatherRain } from './home-weather-decoration';

const backgroundTints = {
  sky: { light: ['#A0D4F0', '#CFE8F6'], dark: ['#2E5067', '#223548'] },
  leaf: { light: ['#ADD58D', '#DFEFD1'], dark: ['#39503C', '#26382B'] },
  sakura: { light: ['#EFAFD3', '#F7D8EB'], dark: ['#583D55', '#3D293D'] },
  wisteria: { light: ['#CCB8EA', '#EADDF7'], dark: ['#4F3D62', '#342A42'] },
  overcast: { light: ['#CAD5E6', '#E6ECF4'], dark: ['#343F51', '#252E3A'] },
  rain: { light: ['#ADC8DD', '#DCE8F1'], dark: ['#2C465E', '#213342'] },
  'clear-night': { light: ['#AFBCE2', '#DDE4F5'], dark: ['#343A5C', '#262B42'] },
} as const;

type HomeHeaderFrameProps = {
  workspaceName?: string;
  atScreenTop?: boolean;
  forecastBackdrop?: HomeForecastBackdrop | null;
  children: ReactNode;
};

export function HomeHeaderFrame({ workspaceName, atScreenTop = false, forecastBackdrop, children }: HomeHeaderFrameProps) {
  const { value: background } = useHomeBackground();
  const insets = useSafeAreaInsets();
  const { fontScale, height, width } = useWindowDimensions();
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const colors = plannerColorsForScheme(scheme);
  const selected = background === 'weather' ? forecastBackdrop === 'clear' ? 'sky' : forecastBackdrop : background;
  const tint = !selected || selected === 'standard' ? null : backgroundTints[selected][scheme];
  return <View style={[styles.headerFrame, !workspaceName && styles.singleLineHeaderFrame, tint && styles.tintedHeaderFrame]}>
    {tint ? <View aria-hidden pointerEvents="none" style={[styles.headerBackdrop,
      { top: atScreenTop ? -insets.top : 0, height: Math.round(height * 0.9), backgroundColor: colors.background }]} testID="home-background-tint">
      <Svg width="100%" height="100%">
        <Defs><LinearGradient id="home-header-tint" x1="0" y1="0" x2="0" y2="100%">
          <Stop offset="0%" stopColor={tint[0]} stopOpacity={0.79} />
          <Stop offset="52%" stopColor={tint[1]} stopOpacity={0.8} />
          <Stop offset="78%" stopColor={tint[1]} stopOpacity={0.46} />
          <Stop offset="100%" stopColor={colors.background} />
        </LinearGradient></Defs>
        <Rect width="100%" height="100%" fill="url(#home-header-tint)" />
      </Svg>
    </View> : null}
    {selected === 'rain' && width / fontScale >= 340 ? <HomeWeatherRain scheme={scheme} /> : null}
    {selected === 'clear-night' ? <HomeWeatherMoon scheme={scheme} /> : null}
    {children}
  </View>;
}

export function homeChoreListCorners(first = true, last = true) {
  return [first && styles.listStart, last && styles.listEnd];
}

export function sharedHomeListRowStyle(kind: string, previousKind?: string, nextKind?: string) {
  const chore = kind === 'today' || kind === 'expired' || kind === 'upcoming';
  const first = previousKind !== kind;
  return [
    (!chore || first) && styles.listSectionSpacing,
    chore && homeChoreListCorners(first, nextKind !== kind),
  ];
}

export function useHomeSupportingColor() {
  const { value } = useHomeBackground();
  const colors = plannerColorsForScheme(useColorScheme());
  return value === 'standard' ? colors.muted : colors.early;
}

export function HomeWeekSwitcher({ scope, onChange }: { scope: HomeWeekScope; onChange: (scope: HomeWeekScope) => void }) {
  return <SettingsSegments<HomeWeekScope> value={scope} onValueChange={onChange} fullWidth tone="quiet"
    options={[{ id: 'current', label: '今週の残り' }, { id: 'next', label: '来週' }]} />;
}
export function HomeUpcomingDate({ date, today }: { date: LocalDate; today: LocalDate }) {
  const formatted = formatJapaneseDate(date, { weekday: true });
  const color = useHomeSupportingColor();
  return <Text style={[styles.upcomingDate, { color }]}>{date.slice(0, 7) === today.slice(0, 7) ? formatted.replace(/^\d+月/, '') : formatted}のおすすめ</Text>;
}

export function HomeExpiredHeading({ count, expanded, onToggle }: { count: number; expanded: boolean; onToggle: () => void }) {
  const color = useHomeSupportingColor();
  const { accent } = plannerColorsForScheme(useColorScheme());
  return <Pressable accessibilityRole="button" accessibilityLabel={`期限を過ぎた家事（${count}件）を${expanded ? '閉じる' : '開く'}`}
    accessibilityState={{ expanded }} onPress={onToggle} style={({ pressed }) => [styles.expiredHeading, pressed && styles.pressed]}>
    <Text style={[styles.expiredTitle, { color }]}>期限を過ぎた家事（{count}件）</Text><Chevron direction={expanded ? 'up' : 'down'} color={accent} />
  </Pressable>;
}

export function HomeHeader({ today, birthdayDate = today, workspaceName, forecast, onGroup = () => router.push('/sharing') }: {
  today?: LocalDate; birthdayDate?: LocalDate; workspaceName?: string; forecast?: ReactNode; onGroup?: () => void;
}) {
  const birthday = useOwnBirthday(birthdayDate);
  return <HomeHeaderContent today={today} birthday={birthday} workspaceName={workspaceName} forecast={forecast} onLayout={recordHomeFirstLayout}
    onHelp={() => router.push('/help')} onGroup={onGroup} onSettings={() => router.push('/settings')} />;
}
export function HomeHeaderContent({ today, birthday, workspaceName, forecast, onLayout, onHelp, onGroup, onSettings }: {
  today?: LocalDate; birthday: boolean; workspaceName?: string; forecast?: ReactNode; onLayout?: () => void;
  onHelp: () => void; onGroup: () => void; onSettings: () => void;
}) {
  const weekday = today ? WEEKDAY_NAMES[calendarWeekday(today)] : undefined;
  const supportingColor = useHomeSupportingColor();
  return <View onLayout={onLayout}><View style={styles.header}>
    <View style={styles.identity}><Text style={styles.date} accessibilityLabel={today ? `${formatJapaneseDate(today, { year: true })}${weekday}曜日` : undefined}>
      {today ? `${today.replaceAll('-', '/')}・${weekday}` : 'ホーム'}
    </Text>
      {forecast}{workspaceName ? <Text numberOfLines={1} style={[styles.workspace, { color: supportingColor }]}>{workspaceName}</Text> : null}</View>
    <View style={styles.actions}>
      <Pressable accessibilityRole="button" accessibilityLabel="ヘルプを開く" onPress={onHelp} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}>
        <SymbolView name={{ ios: 'questionmark.circle', android: 'help_outline' }} size={23} tintColor={supportingColor} /></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="グループを開く" onPress={onGroup} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}><GroupIcon color={supportingColor} /></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="設定を開く" onPress={onSettings} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}>
        <SymbolView name={{ ios: 'gearshape', android: 'settings' }} size={23} tintColor={supportingColor} /></Pressable>
    </View>
  </View>{birthday ? <View accessible accessibilityLabel="お誕生日おめでとう！" style={styles.birthdayGreeting}>
    <BirthdayCake />
    <Text style={styles.birthdayText}>お誕生日おめでとう！</Text>
  </View> : null}</View>;
}
export function HomeMoreChores({ count, expanded, section, onToggle }: {
  count: number; expanded: boolean; section: string; onToggle: () => void;
}) {
  const label = expanded ? '折りたたむ' : `残り${count}件を表示`;
  const { accent } = plannerColorsForScheme(useColorScheme());
  return <Pressable accessibilityRole="button" accessibilityLabel={expanded ? `${section}を折りたたむ` : `${section}の${label}`}
    accessibilityState={{ expanded }} onPress={onToggle} style={({ pressed }) => [styles.moreChores, pressed && styles.pressed]}>
    <Text style={styles.linkText}>{label}</Text><Chevron direction={expanded ? 'up' : 'down'} color={accent} />
  </Pressable>;
}

export function HomeNavigationCard({ children, testID }: { children: ReactNode; testID?: string }) {
  const colors = plannerColorsForScheme(useColorScheme());
  return <View testID={testID} style={[styles.navigationCard, { borderColor: colors.border, backgroundColor: homePanelBackgroundColor(colors.surface) }]}>{children}</View>;
}

export function HomeNavigationRow({ title, subtitle, detail, accessibilityLabel = title, onPress }: {
  title: string; subtitle?: string; detail?: string; accessibilityLabel?: string; onPress: () => void;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress}
    style={({ pressed }) => [styles.navigationRow, pressed && styles.navigationPressed]}>
    {subtitle ? <View style={styles.navigationText}>
      <Text style={styles.navigationTitle}>{title}</Text>
      <Text style={styles.navigationSubtitle}>{subtitle}</Text>
    </View> : <Text style={[styles.navigationTitle, styles.navigationText]}>{title}</Text>}
    {detail ? <Text style={styles.navigationSubtitle}>{detail}</Text> : null}
    <Chevron />
  </Pressable>;
}

export function HomeLinks({ onHistory, onWaste }: { onHistory: () => void; onWaste?: () => void }) {
  const { inputBorder } = plannerColorsForScheme(useColorScheme());
  return <HomeNavigationCard>
    <View style={styles.links}>
      <View style={styles.linkCell}><HomeNavigationRow title="実施履歴" accessibilityLabel="実施履歴を見る" onPress={onHistory} /></View>
      {onWaste ? <>
        <View style={styles.linkCell}><HomeNavigationRow title="ゴミ収集日" accessibilityLabel="ゴミ収集日を管理" onPress={onWaste} /></View>
        <View testID="home-links-divider" pointerEvents="none" aria-hidden style={[styles.linkSeparator, { backgroundColor: inputBorder }]} />
      </> : null}
    </View>
  </HomeNavigationCard>;
}
export function HomeRecordChore({ onPress }: { onPress: () => void }) {
  return <HomeNavigationCard><HomeNavigationRow title="家事の完了を記録" onPress={onPress} /></HomeNavigationCard>;
}
export function HomeEmptyChores({ message, action }: {
  message?: string; action?: { title: string; onPress: () => void };
}) {
  return <View style={styles.emptyChores}>
    {message ? <Text style={styles.emptyMessage}>{message}</Text> : null}
    {action ? <Pressable accessibilityRole="button" accessibilityLabel={action.title} onPress={action.onPress}
      style={({ pressed }) => [styles.link, pressed && styles.pressed]}>
      <ActionLabel label={action.title} style={styles.linkText} />
    </Pressable> : null}
  </View>;
}
export function HomeProgress({ summary, total, done }: { summary: ReturnType<typeof homeSummary>; total: number; done: number }) {
  const scheme = useColorScheme();
  const { accentIndicator, early } = plannerColorsForScheme(scheme);
  const supportingColor = useHomeSupportingColor();
  if (!summary.showProgress) return null;
  return <View style={styles.progress}>
    <Text style={[styles.count, { color: supportingColor }]}>{total}件中{done}件が完了しました</Text>
    <View style={[styles.track, { backgroundColor: `${early}${scheme === 'dark' ? '30' : '24'}` }]}>
      <View style={[styles.fill, { width: `${summary.percent}%`, backgroundColor: accentIndicator }]} />
    </View>
  </View>;
}
export function HomeWasteLabels({ entries, conflict = false }: {
  entries: readonly { key: string; label: string; source?: 'personal' | 'shared' }[]; conflict?: boolean;
}) {
  if (!entries.length) return null;
  const scopes = new Map<string, Set<string>>();
  for (const { label, source } of entries) {
    const set = scopes.get(label) ?? new Set();
    if (source) set.add(source);
    scopes.set(label, set);
  }
  return <View><View style={styles.wasteLabels}>
    <Text style={styles.count}>今日のゴミ出し</Text>
    {entries.map(({ key, label, source }) => <View key={key} style={styles.wasteLabel}>
    <WasteTypeLabel label={label} compact={false} />
    {source && (scopes.get(label)?.size ?? 0) > 1 ? <Text style={styles.count}>{source === 'personal' ? '個人' : '共有'}</Text> : null}
  </View>)}</View>
    {conflict ? <Text style={styles.wasteConflict}>表示設定が重なっています。</Text> : null}
  </View>;
}
export function LoadSortButton({ order, onPress }: { order: LoadOrder; onPress: () => void }) {
  const supportingColor = useHomeSupportingColor();
  return <Pressable accessibilityRole="button" accessibilityLabel={`負荷の並び順：${order === 'heavy' ? '重い順' : '軽い順'}`}
    accessibilityHint="期限間近と完了済みの位置を保って、重い順と軽い順を切り替えます" onPress={onPress} style={({ pressed }) => [styles.sort, pressed && styles.pressed]}>
    <Text style={[styles.sortText, { color: supportingColor }]}>{order === 'heavy' ? '重い順' : '軽い順'}</Text>
    <SymbolView name={{ ios: 'arrow.up.arrow.down', android: 'swap_vert' }} size={17} tintColor={supportingColor} />
  </Pressable>;
}
export function CompletionToast({ onUndo, busy = false, message = '完了しました', accessibilityLabel = '直前の完了を元に戻す' }: { onUndo: () => void; busy?: boolean; message?: string; accessibilityLabel?: string }) {
  return <View style={styles.toast} accessibilityLiveRegion="polite">
    <Text style={styles.toastText}>{message}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} disabled={busy} onPress={onUndo} style={({ pressed }) => [styles.undo, pressed && !busy && styles.pressed]}>
      <Text style={[styles.undoText, busy && styles.muted]}>元に戻す</Text></Pressable>
  </View>;
}
const styles = StyleSheet.create({
  pressed: { backgroundColor: palette.accentSoft, borderRadius: 10 },
  navigationCard: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, overflow: 'hidden' },
  navigationRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 15, paddingVertical: 8, gap: 8 },
  navigationPressed: { backgroundColor: palette.accentSoft },
  navigationText: { flex: 1 },
  navigationTitle: { ...typography.label, fontWeight: '600', color: palette.ink },
  navigationSubtitle: { ...typography.caption, color: palette.muted },
  moreChores: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 15 },
  links: { flexDirection: 'row' },
  linkCell: { flex: 1, minWidth: 0 },
  linkSeparator: { position: 'absolute', start: '50%', top: 9, bottom: 9, width: 1 },
  emptyChores: { minHeight: 44, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12 },
  emptyMessage: { ...typography.body, color: palette.muted, flexShrink: 1 },
  link: { minHeight: 44, justifyContent: 'center', flexShrink: 1 },
  linkText: { ...typography.label, color: palette.accent, fontWeight: '600' },
  upcomingDate: { ...typography.caption, fontWeight: '600', marginTop: 8 },
  headerFrame: { ...navigationHeaderMetrics, justifyContent: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border },
  singleLineHeaderFrame: { minHeight: 0, paddingBottom: 0 },
  tintedHeaderFrame: { borderBottomColor: 'transparent' },
  headerBackdrop: { position: 'absolute', left: 0, right: 0 },
  listStart: { borderTopLeftRadius: 14, borderTopRightRadius: 14, overflow: 'hidden' },
  listEnd: { borderBottomLeftRadius: 14, borderBottomRightRadius: 14, overflow: 'hidden' },
  listSectionSpacing: { marginTop: 10 },
  header: { flexDirection: 'row', gap: 6, alignItems: 'center' }, identity: { flex: 1, minWidth: 0, gap: 2 },
  date: { ...typography.subheading, color: palette.ink, fontWeight: '600' }, workspace: { ...typography.caption, color: palette.muted },
  birthdayGreeting: { flexDirection: 'row', alignItems: 'center', gap: 7, alignSelf: 'flex-start', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5, marginTop: 5, backgroundColor: palette.warningSoft },
  birthdayText: { ...typography.caption, color: palette.calendarToday, fontWeight: '600', flexShrink: 1 },
  expiredHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, minHeight: 44, marginTop: 6 },
  expiredTitle: { ...typography.label, fontWeight: '600', flexShrink: 1 },
  actions: { flexDirection: 'row', gap: 2 }, iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  progress: { gap: 5, paddingVertical: 6 },
  count: { ...typography.caption, color: palette.muted },
  wasteLabels: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 4 },
  wasteLabel: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%' },
  wasteConflict: { ...typography.caption, color: palette.warning },
  track: { height: 4, borderRadius: 2, overflow: 'hidden' }, fill: { height: '100%', borderRadius: 2 },
  sort: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingLeft: 10, minHeight: 44 }, sortText: { ...typography.caption, color: palette.muted, fontWeight: '600' },
  toast: { flexDirection: 'row', alignItems: 'center', alignSelf: 'center', maxWidth: '100%', flexShrink: 1, gap: 14, backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1, borderRadius: 14, paddingLeft: 16, paddingRight: 6, marginHorizontal: 16, marginBottom: 8, shadowColor: '#1A2340', shadowOpacity: 0.08, shadowRadius: 7, shadowOffset: { width: 0, height: 2 }, elevation: 2 },
  toastText: { ...typography.caption, color: palette.ink, flexShrink: 1 }, undo: { minHeight: 44, paddingHorizontal: 10, justifyContent: 'center' }, undoText: { ...typography.label, fontWeight: '600', color: palette.accent }, muted: { color: palette.muted },
});
