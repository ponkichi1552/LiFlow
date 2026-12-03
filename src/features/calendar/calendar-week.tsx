import { useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { ScrollView, type usePanGesture } from 'react-native-gesture-handler';
import { useAnimatedRef, useScrollOffset } from 'react-native-reanimated';
import { palette, typography } from '../../components/planner-ui';
import { Chevron } from '../../components/chevron';
import { usePlannerBorderStyles } from '../../components/use-planner-border-styles';
import type { LocalDate } from '../../domain/shared/types';
import type { CalendarDragColumn } from './direct-actions';
import { minuteLabel } from './events';
import { timelineDayMinutes, type TimelineEntry } from './layout';
import { calendarWeekDays, calendarWeekLabel, weekHourLabelColumns, weekHours } from './week-layout';
import { CalendarDayPanels, CalendarTimelineShift, type layoutCalendarDayPanels } from './calendar-day-panels';
import { calendarDragColumn, calendarTimelineInset, calendarTimelineOffset } from './timeline-origin';

export type WeekRecenter = (minute?: number | null) => void;
const timePadding = 9;
const clockLineHeight = 14;

/** The month calendar's seven columns, extended vertically by appointment time. */
export function CalendarWeek({ date, rangeStart, height, currentDay, currentMinute, defaultMinute, endMinute = timelineDayMinutes, dragging, activeDay, hourHeight,
  timelineColumns, simultaneousWith, renderHeading, layoutPanels, renderChores, renderSummary, renderDay, onChangeWeek, onReady, onScroll }: {
  date: LocalDate; height: number; currentMinute: number | null; defaultMinute: number; dragging: boolean; activeDay: LocalDate | null; hourHeight: number;
  rangeStart?: LocalDate; currentDay?: LocalDate; endMinute?: number;
  simultaneousWith?: ReturnType<typeof usePanGesture>;
  timelineColumns: ReadonlyMap<LocalDate, { groups: readonly (readonly TimelineEntry[])[] }>;
  renderHeading(day: LocalDate): ReactNode;
  layoutPanels?(days: readonly LocalDate[], height: number, width: number): ReturnType<typeof layoutCalendarDayPanels>;
  renderChores?(day: LocalDate, height: number): ReactNode;
  renderSummary?(day: LocalDate): ReactNode;
  renderDay(day: LocalDate, days: readonly LocalDate[], columnWidth: number, dragColumns: () => readonly CalendarDragColumn[]): ReactNode;
  onChangeWeek(offset: -7 | 7): void; onReady(recenter: WeekRecenter | null): void; onScroll(): void;
}) {
  const styles = usePlannerBorderStyles(baseStyles);
  const days = useMemo(() => calendarWeekDays(date, rangeStart), [date, rangeStart]), start = days[0];
  const [measuredWidth, setMeasuredWidth] = useState<number | undefined>(), [viewportHeight, setViewportHeight] = useState(0);
  const [headingHeight, setHeadingHeight] = useState(0), [navigationHeight, setNavigationHeight] = useState(44);
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const width = measuredWidth || windowWidth;
  const columnWidth = width / days.length;
  const clockScaleLimit = Math.max(1, Math.min(1.5, (columnWidth - 8) / 33));
  const clockHeight = Math.ceil(clockLineHeight * Math.min(fontScale, clockScaleLimit));
  const clockClearance = (clockHeight / 2 + 2) / hourHeight * 60;
  const nearestHour = currentMinute === null ? null : Math.round(currentMinute / 60) * 60;
  const markedHour = nearestHour !== null && currentMinute !== null && Math.abs(currentMinute - nearestHour) < clockClearance ? nearestHour : null;
  const labelColumns = useMemo(() => weekHourLabelColumns(days, (day, minute) =>
    (day === currentDay && minute === markedHour) || (timelineColumns.get(day)?.groups.some(group =>
      group.some(({ top, bottom }) => top < minute + clockClearance && bottom > minute - clockClearance)) ?? false)),
  [days, timelineColumns, clockClearance, currentDay, markedHour]);
  const bodyHeight = viewportHeight || Math.max(0, height - navigationHeight - headingHeight);
  const panels = layoutPanels?.(days, bodyHeight, width);
  const columns = panels?.columns ?? days.map(day => ({ day, height: 0 }));
  const vertical = useAnimatedRef<ComponentRef<typeof ScrollView>>();
  const scrollOffset = useScrollOffset(vertical);
  const positioned = useRef('');
  const dragColumns = () => {
    const scrollY = scrollOffset.get();
    return columns.map(({ height }) => calendarDragColumn(height, scrollY, timePadding, hourHeight));
  };
  const pendingPosition = useRef<{ minute?: number | null } | null>(null);
  const position = (force = false, minute?: number | null) => {
    if (force) pendingPosition.current = { minute };
    if (viewportHeight <= 0) return;
    const requested = pendingPosition.current;
    if (requested || positioned.current !== start) {
      const preserveClock = !requested && Boolean(positioned.current && rangeStart);
      positioned.current = start;
      if (preserveClock) return;
      const firstPane = columns.find(column => timelineColumns.get(column.day)?.groups.some(group => group.some(entry => entry.start === defaultMinute)));
      const selectedPane = requested ? columns.find(column => column.day === date) : firstPane;
      const minuteToShow = requested ? requested.minute ?? currentMinute ?? defaultMinute : defaultMinute;
      let y = calendarTimelineOffset(minuteToShow, viewportHeight, selectedPane?.height ?? 0, timePadding, hourHeight);
      if (!requested && firstPane && currentMinute !== null) {
        const nowHeight = columns.find(column => column.day === currentDay)?.height ?? 0;
        const nowTop = currentMinute / 60 * hourHeight + timePadding + calendarTimelineInset(nowHeight, y, hourHeight) - y;
        const span = Math.abs(currentMinute - defaultMinute) / 60 * hourHeight;
        const panelHeight = Math.max(firstPane.height, nowHeight);
        if ((nowTop < nowHeight || nowTop + hourHeight / 2 > viewportHeight) && span + hourHeight <= viewportHeight - panelHeight) {
          y = calendarTimelineOffset((currentMinute + defaultMinute) / 2, viewportHeight, panelHeight, timePadding, hourHeight);
        }
      }
      vertical.current?.scrollTo({ y, animated: false });
      pendingPosition.current = null; onScroll();
    }
  };
  useLayoutEffect(() => { onReady(minute => position(true, minute)); position(); });
  useLayoutEffect(() => () => onReady(null), [onReady]);
  return <View testID="calendar-week" style={styles.root} onLayout={event => setMeasuredWidth(event.nativeEvent.layout.width)}>
    <View style={styles.navigation} onLayout={event => setNavigationHeight(event.nativeEvent.layout.height)}>
      <Pressable accessibilityRole="button" accessibilityLabel="前の7日間" disabled={dragging} onPress={() => onChangeWeek(-7)} style={styles.arrow}><Chevron direction="left" /></Pressable>
      <Text accessibilityRole="header" style={styles.range}>{calendarWeekLabel(date, rangeStart)}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="次の7日間" disabled={dragging} onPress={() => onChangeWeek(7)} style={styles.arrow}><Chevron direction="right" /></Pressable>
    </View>
    <View testID="calendar-week-heading" style={styles.headerRow} onLayout={event => setHeadingHeight(event.nativeEvent.layout.height)}>
      {days.map(day => <View key={day} style={styles.headingColumn}>{renderHeading(day)}</View>)}
    </View>
    <View style={styles.vertical}>
      {panels && renderChores ? <CalendarDayPanels layout={panels} dragging={dragging} renderChores={renderChores} renderSummary={renderSummary} /> : null}
      <ScrollView ref={vertical} testID="calendar-week-time-scroll" style={styles.vertical} simultaneousWith={simultaneousWith} disallowInterruption={false} nestedScrollEnabled enabled={!dragging} scrollEnabled={!dragging} bounces={false} overScrollMode="never"
        onLayout={event => setViewportHeight(event.nativeEvent.layout.height)} onContentSizeChange={() => position()} onScroll={onScroll} scrollEventThrottle={16} contentContainerStyle={styles.timeContent}>
        <View testID="calendar-week-grid" style={[styles.columns, { height: hourHeight * endMinute / 60 + 16 }]}>
          {columns.map(({ day, height }) => <View key={day} style={[styles.column, activeDay === day && { zIndex: 1 }]}>
            <CalendarTimelineShift testID={`calendar-week-time:${day}`} panelHeight={height} hourHeight={hourHeight} scrollOffset={scrollOffset} style={styles.vertical}>
              {weekHours.map(hour => columnWidth >= 41 && labelColumns[hour] === day
                ? <View key={hour} pointerEvents="none" style={[styles.clockRow, { top: hour * hourHeight - (clockHeight - StyleSheet.hairlineWidth) / 2, height: clockHeight }]}>
                  <View style={styles.clockRule} />
                  <Text testID={`calendar-week-hour-${hour}`} style={styles.clock} maxFontSizeMultiplier={clockScaleLimit} numberOfLines={1}>
                    {minuteLabel(hour * 60)}
                  </Text>
                  <View style={styles.clockRule} />
                </View>
                : <View key={hour} pointerEvents="none" style={[styles.rule, { top: hour * hourHeight }]} />)}
              {renderDay(day, days, columnWidth, dragColumns)}
            </CalendarTimelineShift>
          </View>)}
        </View>
      </ScrollView>
    </View>
  </View>;
}

const baseStyles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 }, navigation: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', borderBottomWidth: 1, borderColor: palette.border },
  arrow: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }, range: { ...typography.label, color: palette.ink, textAlign: 'center', flexShrink: 1 },
  headerRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.border },
  headingColumn: { flex: 1, minWidth: 0 }, columns: { flexDirection: 'row' },
  column: { flex: 1, minWidth: 0, borderRightWidth: StyleSheet.hairlineWidth, borderColor: palette.border },
  vertical: { flex: 1, minHeight: 0 }, timeContent: { paddingTop: timePadding },
  rule: { position: 'absolute', left: 0, right: 0, height: StyleSheet.hairlineWidth, backgroundColor: palette.border },
  clockRow: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', alignItems: 'center' },
  clockRule: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: palette.border },
  clock: { color: palette.muted, fontSize: 11, lineHeight: clockLineHeight, fontVariant: ['tabular-nums'], includeFontPadding: false, marginHorizontal: 3 },
});
