import { useLayoutEffect, useRef, type ComponentRef, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, useColorScheme, useWindowDimensions } from 'react-native';
import { SymbolView } from 'expo-symbols';
import type { ChoreDefinition, ChoreScheduleEntry } from '@/domain/chores/types';
import { choreOccurrenceName } from '../domain/chores/occurrence-name';
import { CalendarEventPreviewTitle } from '../features/calendar/month-event-title';
import { choreMayNeedOutdoorLaundryDrying } from '../features/weather/chore-weather';
import { palette, typography } from '@/components/planner-ui';
import { GroupIcon, PersonIcon } from './group-icon';
import { Chevron } from './chevron';
import { formatJapaneseDate } from '../domain/scheduling/local-date';
import { formatNumericDate } from '../domain/scheduling/date-display';
import type { LocalDate } from '../domain/shared/types';
import { usePlannerBorderStyles } from './use-planner-border-styles';
import { homePanelBackgroundColor, plannerColorsForScheme } from './planner-theme';

export function TaskCheckboxRow({ chore, completed = false, deemphasized = false, source, urgent = false, overdue = false,
  onToggle, onOpen, onChangeDate, home = false, immediateCheckbox = false, compact = false, narrowCalendar, provisional = false, mixedSources = false, detail, detailsExpanded, lastInList = false, contextLabel, action, footer, executionWindow, seasonalWork, calendarTimeLabel, homeSourceLabel, homeRainNotice }: {
  chore: ChoreDefinition; completed?: boolean; deemphasized?: boolean; source?: 'personal' | 'shared' | 'instructed';
  urgent?: boolean; overdue?: boolean; onToggle?: () => boolean | void | Promise<void>; onOpen: () => void; onChangeDate?: () => void; home?: boolean; immediateCheckbox?: boolean; compact?: boolean; provisional?: boolean; mixedSources?: boolean;
  executionWindow?: { start: LocalDate; end: LocalDate };
  seasonalWork?: ChoreScheduleEntry['seasonalWork'];
  detail?: string; detailsExpanded?: boolean; lastInList?: boolean; contextLabel?: string; action?: ReactNode; footer?: ReactNode;
  calendarTimeLabel?: string; narrowCalendar?: 'three' | 'week'; homeSourceLabel?: '個人' | '共有'; homeRainNotice?: string;
}) {
  const styles = usePlannerBorderStyles(baseStyles);
  const colors = plannerColorsForScheme(useColorScheme());
  const animateCheckDirectly = home && immediateCheckbox && Platform.OS === 'android';
  const checkedLayer = useRef<ComponentRef<typeof View>>(null);
  const earlyCheck = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    // The accepted queue remains the source of truth, including save failures,
    // rapid toggles and the verified replacement of a cached home.
    if (earlyCheck.current !== null && earlyCheck.current !== completed) {
      checkedLayer.current?.setNativeProps({ style: { opacity: completed ? 1 : 0 } });
    }
    earlyCheck.current = null;
  });
  const toggle = animateCheckDirectly && onToggle ? () => {
    if (onToggle() !== true || !checkedLayer.current) return;
    earlyCheck.current = !completed;
    checkedLayer.current.setNativeProps({ style: { opacity: completed ? 0 : 1 } });
  } : onToggle;
  const name = choreOccurrenceName(chore.name, seasonalWork);
  const qualifier = homeSourceLabel && contextLabel ? `${homeSourceLabel}・${contextLabel}` : homeSourceLabel ?? contextLabel;
  const actionName = qualifier ? `${name}（${qualifier}）` : name;
  const minutes = Number.isFinite(chore.estimatedMinutes) && chore.estimatedMinutes! > 0 ? `約${chore.estimatedMinutes}分` : '';
  const period = executionWindow && executionWindow.start !== executionWindow.end
    ? `${formatJapaneseDate(executionWindow.start)}〜${formatJapaneseDate(executionWindow.end)}` : undefined;
  const nearDeadline = urgent && !completed && !overdue;
  const deadline = home && nearDeadline && executionWindow && !period
    ? `${formatNumericDate(executionWindow.end)}まで`
    : undefined;
  const sourceLabel = source === 'shared' || source === 'instructed' ? '共有の家事' : source === 'personal' && mixedSources ? '個人の家事' : undefined;
  const homeTiming = executionWindow && period ? calendarPeriodLabel(executionWindow.start, executionWindow.end) : deadline ?? (nearDeadline ? '期限間近' : '');
  const completionInfo = home && completed && !onToggle ? '完了済み' : undefined;
  const timingDetails = completed ? [] : !overdue && detail && homeTiming ? [detail, homeTiming] : [minutes, !overdue && homeTiming, !overdue && detail];
  const homeMetadata = [completionInfo, ...timingDetails].filter(Boolean).join(' · ');
  const showHomeSource = !completed && mixedSources && Boolean(sourceLabel);
  const showHomeMetadata = Boolean(homeMetadata) || Boolean(homeSourceLabel) || showHomeSource;
  const rainNotice = homeRainNotice && home && !completed && !overdue && !provisional && choreMayNeedOutdoorLaundryDrying(chore) ? homeRainNotice : undefined;
  const checkedStyle = { borderColor: colors.accentControl, backgroundColor: colors.accentControl };
  const checkbox = <Pressable accessibilityRole="checkbox" accessibilityLabel={`${actionName}を${completed ? '未完了に戻す' : '完了'}`}
    accessibilityHint={mixedSources && !homeSourceLabel ? sourceLabel : undefined}
    accessibilityState={{ checked: completed, disabled: !onToggle }} disabled={!onToggle} onPress={toggle} hitSlop={8}
    style={[styles.checkbox, home && styles.homeCheckbox, onToggle && { borderColor: colors.accentControl }, !animateCheckDirectly && completed && checkedStyle]}>
    {animateCheckDirectly ?
      <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" ref={checkedLayer}
        style={[styles.checkbox, styles.checkboxLayer, checkedStyle, { opacity: completed ? 1 : 0 }]}>
        <Text style={styles.checkmark}>✓</Text>
      </View>
    : completed ? <Text style={styles.checkmark}>✓</Text> : null}
  </Pressable>;
  const compactPeriod = executionWindow && period ? calendarPeriodLabel(executionWindow.start, executionWindow.end) : '';
  const compactDetail = [provisional ? '仮' : '', compactPeriod, calendarTimeLabel].filter(Boolean).join(' · ');
  const compactValue = [completed ? '完了済み' : '', compactDetail].filter(Boolean).join('、');
  const showCompactDetail = !narrowCalendar && Boolean(compactDetail);
  const compactContents = (pressed: boolean) => <>
    <View style={styles.compactCopy}>
      {narrowCalendar ? <NarrowCalendarChoreTitle name={name} completed={completed} color={completed ? colors.muted : colors.ink}
        backgroundColor={pressed ? colors.accentSoft : colors.background} />
        : <Text numberOfLines={showCompactDetail ? 1 : 2} ellipsizeMode="tail" lineBreakStrategyIOS="standard" textBreakStrategy="highQuality"
          style={[styles.compactName, completed && styles.completedText]}>{name}</Text>}
      {showCompactDetail ? <Text numberOfLines={1} ellipsizeMode="tail" style={styles.compactPeriod}>{compactDetail}</Text> : null}
    </View>
    {!narrowCalendar ? <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={styles.compactAction}>
      {onChangeDate ? <SymbolView name={{ ios: 'calendar', android: 'calendar_month' }} size={15} tintColor={colors.accentControl} /> : <Chevron />}
    </View> : null}
  </>;
  if (compact) return <View style={styles.compactRow}><View style={styles.compactPrimary}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${actionName}の${onChangeDate ? '予定日を変更' : '説明を開く'}`} accessibilityValue={compactValue ? { text: compactValue } : undefined} accessibilityHint={[sourceLabel, onChangeDate ? '今回の予定日を選択します' : '手順や道具を確認します'].filter(Boolean).join('。')} onPress={onChangeDate ?? onOpen}
      style={({ pressed }) => [styles.compactOpen, narrowCalendar && styles.narrowCalendarOpen, pressed && styles.pressed]}>
      {narrowCalendar ? ({ pressed }) => compactContents(pressed) : compactContents(false)}
    </Pressable></View>
  </View>;
  return <View style={[styles.row, !home && source && source !== 'personal' && styles.sharedRow, !home && source === 'instructed' && styles.instructedRow,
    deemphasized && !completed && !home && styles.deemphasizedRow, nearDeadline && styles.urgentRow,
    home && styles.listRow, home && { backgroundColor: homePanelBackgroundColor(colors.surface) }]}>
    {home && !lastInList ? <View pointerEvents="none" aria-hidden style={styles.listDivider} /> : null}
    {/* Siblings keep the full row opener and checkbox as independent accessible actions. */}
    <Pressable accessibilityRole="button" accessibilityLabel={`${actionName}の説明を開く`}
      accessibilityHint={[source === 'shared' || source === 'instructed' ? '共有の家事です' : source === 'personal' && mixedSources ? '個人の家事です' : '', completionInfo,
        (!home || !completed) && minutes, (!home || !completed) && !overdue && (period ? `${home ? '実施目安' : '実施期間'}は${period}です` : deadline),
        home && nearDeadline ? '期限間近' : '', home && !completed && !overdue && detail, rainNotice, '手順や道具を確認します'].filter(Boolean).join('。')}
      accessibilityState={detailsExpanded === undefined ? undefined : { expanded: detailsExpanded }} onPress={onOpen}
      style={({ pressed }) => [StyleSheet.absoluteFill, styles.openArea, home && styles.listOpenArea, pressed && styles.pressed]} />
    <View pointerEvents="box-none" style={[styles.content, home && styles.listContent]}>
    {home && onToggle ? checkbox : null}
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.copy, home && !onToggle && styles.homeCopyWithoutCheck]}>
      <Text numberOfLines={home ? (showHomeMetadata ? 1 : 2) : undefined}
        style={[styles.name, home && styles.homeName, deemphasized && !completed && styles.deemphasizedText, !home && completed && styles.completedText,
          home && (deemphasized || completed) && styles.homeSupportingText]}>{name}</Text>
      {home ? showHomeMetadata ? <View style={styles.metadata}>
        {homeSourceLabel ? <Text style={[styles.category, styles.homeSupportingText]}>{homeSourceLabel}</Text>
          : showHomeSource ? <View testID={`chore-source-${source === 'personal' ? 'personal' : 'shared'}`} style={styles.sourceIcon}>
          {source === 'personal' ? <PersonIcon size={16} /> : <GroupIcon size={18} />}
        </View> : null}
        {homeMetadata ? <Text numberOfLines={1} style={[styles.category, styles.homeSupportingText, nearDeadline && styles.urgentText]}>{homeMetadata}</Text> : null}
      </View> : null : source || urgent || chore.category || period ? <View style={styles.metadata}><Text style={[styles.category, completed && styles.completedCategory]}>{[
        source === 'instructed' ? '共有・日時指定' : source === 'shared' ? '共有' : source === 'personal' && mixedSources ? '個人' : '',
        urgent && !completed ? '期限間近' : '', chore.category, period,
      ].filter(Boolean).join(' · ')}</Text></View> : null}
      {rainNotice ? <Text style={[styles.category, styles.homeSupportingText]}>{rainNotice}</Text> : null}
    </View>
    {action ? <View style={styles.action}>{action}</View> : null}
    <View pointerEvents="none"><Chevron direction={detailsExpanded === undefined ? 'right' : detailsExpanded ? 'up' : 'down'} /></View>
    {!home ? checkbox : null}
    </View>
    {footer ? <View style={home ? styles.listFooter : undefined}>{footer}</View> : null}
  </View>;
}
function NarrowCalendarChoreTitle({ name, completed, color, backgroundColor }: { name: string; completed: boolean; color: string; backgroundColor: string }) {
  const { fontScale } = useWindowDimensions();
  return <CalendarEventPreviewTitle title={name} color={color} backgroundColor={backgroundColor} lines={2} fontScale={fontScale} centerVertically
    fontSize={typography.small.fontSize * fontScale} lineHeight={Math.ceil(typography.small.lineHeight * fontScale)} crossedOut={completed} />;
}
export function calendarPeriodLabel(start: LocalDate, end: LocalDate) {
  const includeYear = start.slice(0, 4) !== end.slice(0, 4);
  return `${formatNumericDate(start, includeYear)}–${formatNumericDate(end, includeYear)}`;
}
const baseStyles = StyleSheet.create({
  compactRow: { minHeight: 44, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.border },
  compactPrimary: { flexDirection: 'row', alignItems: 'center' },
  compactAction: { width: 22, flexShrink: 0, alignItems: 'center', justifyContent: 'center' },
  compactOpen: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingVertical: 3, paddingHorizontal: 6, gap: 6 },
  compactCopy: { flex: 1, minWidth: 0 },
  compactName: { ...typography.label, color: palette.ink, fontWeight: '500' },
  narrowCalendarOpen: { paddingHorizontal: 3 },
  compactPeriod: { ...typography.small, color: palette.muted },
  row: { minHeight: 64, gap: 6, borderRadius: 14, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface, paddingHorizontal: 15, paddingVertical: 9 },
  listRow: { minHeight: 56, paddingVertical: 5, borderRadius: 0, borderWidth: 0, borderLeftWidth: 0 },
  listDivider: { position: 'absolute', start: 55, end: 15, top: 0, bottom: 0, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border, opacity: 0.7 },
  content: { flexDirection: 'row', alignItems: 'center', gap: 14 }, listContent: { gap: 12 }, listFooter: { paddingLeft: 40 }, action: { minWidth: 44 },
  openArea: { borderRadius: 13, margin: 1 }, listOpenArea: { borderRadius: 0 }, pressed: { backgroundColor: palette.accentSoft },
  sharedRow: { borderLeftWidth: 3, borderLeftColor: palette.shared }, instructedRow: { borderLeftColor: palette.sharedStrong, backgroundColor: palette.sharedSoft },
  urgentRow: { borderLeftWidth: 3, borderLeftColor: palette.gold }, urgentText: { color: palette.gold },
  deemphasizedRow: { backgroundColor: palette.elevated, borderColor: palette.border },
  copy: { flex: 1, minWidth: 0, gap: 2, minHeight: 44, justifyContent: 'center' }, metadata: { flexDirection: 'row', alignItems: 'flex-start', gap: 5 },
  sourceIcon: { minHeight: typography.caption.lineHeight, justifyContent: 'center', flexShrink: 0 },
  homeCopyWithoutCheck: { marginStart: 40 },
  name: { ...typography.subheading, color: palette.ink, fontWeight: '600' },
  homeName: { ...typography.body, fontWeight: '500' }, category: { ...typography.caption, color: palette.muted, flexShrink: 1 },
  homeSupportingText: { color: palette.early },
  deemphasizedText: { color: palette.muted }, completedText: { color: palette.muted, textDecorationLine: 'line-through' }, completedCategory: { color: palette.muted },
  checkbox: { width: 28, height: 28, borderRadius: 8, borderWidth: 1.5, borderColor: palette.muted, backgroundColor: palette.surface, alignItems: 'center', justifyContent: 'center' },
  homeCheckbox: { backgroundColor: 'transparent' },
  checkboxLayer: { position: 'absolute' },
  checkmark: { color: palette.accentInk, fontSize: 16, fontWeight: '800', lineHeight: 20 },
});
