import type { ComponentProps } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { ScrollView } from 'react-native-gesture-handler';
import { palette, typography } from '../../components/planner-ui';
import { formatJapaneseDate } from '../../domain/scheduling/local-date';
import type { LocalDate } from '../../domain/shared/types';
import type { CalendarOccurrence } from './events';
import type { calendarEventAppearance } from './event-appearance';
import type { compactAllDayLanes } from './layout';
import { calendarDisplayedTitle } from './title-display';
import { CalendarEventPreviewTitle } from './month-event-title';
import { calendarPreviewTitleLayout, calendarWeekTitleLayout } from './event-preview-title-layout';

export function CompactAllDay({ days, dayWidth, fontScale, titlePixelRatio, lanes, rowHeight, heightLimit, dragging, scrollable, simultaneousWith, appearanceFor, isSelected, onOpen }:
  { days: readonly LocalDate[]; dayWidth: number; fontScale: number; titlePixelRatio: number; lanes: ReturnType<typeof compactAllDayLanes>; rowHeight: number; heightLimit: number; dragging: boolean;
    scrollable: boolean;
    simultaneousWith?: ComponentProps<typeof ScrollView>['simultaneousWith'];
    appearanceFor(event: CalendarOccurrence): ReturnType<typeof calendarEventAppearance>;
    isSelected(event: CalendarOccurrence): boolean; onOpen(event: CalendarOccurrence): void }) {
  const rows = lanes.map((lane, index) => <View key={index} pointerEvents="box-none" style={{ height: rowHeight }}>{lane.map(({ event, start, end }) => {
      const appearance = appearanceFor(event);
      const title = calendarDisplayedTitle(event);
      const selected = isSelected(event);
      const dates = start === end ? formatJapaneseDate(days[start]) : `${formatJapaneseDate(days[start])}〜${formatJapaneseDate(days[end])}`;
      const scale = Math.max(1, fontScale);
      const weekly = days.length === 7;
      const inset = weekly ? styles.weekTitleSlot : styles.titleSlot;
      const width = dayWidth * (end - start + 1) - inset.paddingLeft - inset.paddingRight - 2;
      const size = weekly
        ? calendarWeekTitleLayout(title, width, rowHeight - 4, scale, titlePixelRatio)
        : calendarPreviewTitleLayout(title, width, rowHeight - 4, typography.caption.fontSize * scale, typography.caption.lineHeight * scale);
      return <Pressable key={event.id} accessibilityRole="button" accessibilityLabel={`${title}を編集`} accessibilityHint={[`終日、${dates}`, event.location].filter(Boolean).join('、')}
        accessibilityState={{ selected }} onPress={() => onOpen(event)}
        style={({ pressed }) => [styles.bar, { left: `${start * 100 / days.length}%`, width: `${(end - start + 1) * 100 / days.length}%` }, pressed && styles.pressed]}>
        <View pointerEvents="none" style={[styles.surface, { backgroundColor: appearance.backgroundColor, borderLeftColor: appearance.accent }, selected && styles.selected]} />
        <View testID="calendar-all-day-title" pointerEvents="none" style={[styles.titleSlot, weekly && inset]}>
          <CalendarEventPreviewTitle title={title} color={appearance.foregroundColor} backgroundColor={appearance.backgroundColor} fontScale={fontScale} {...size} />
        </View>
      </Pressable>;
    })}</View>);
  if (!scrollable) return <View testID="calendar-compact-all-day" pointerEvents="box-none" style={styles.content}>{rows}</View>;
  return <ScrollView testID="calendar-compact-all-day" accessibilityLabel="終日予定" nestedScrollEnabled enabled={!dragging} scrollEnabled={!dragging}
    simultaneousWith={simultaneousWith} disallowInterruption={false}
    contentInsetAdjustmentBehavior="never" style={[styles.panel, { height: heightLimit }]} contentContainerStyle={styles.content}>
    {rows}
  </ScrollView>;
}

const styles = StyleSheet.create({
  panel: { flexGrow: 0, flexShrink: 0 },
  content: { paddingVertical: 2 },
  bar: { position: 'absolute', top: 0, bottom: 0, paddingHorizontal: 2, paddingVertical: 2 },
  surface: { flex: 1, minWidth: 0, borderRadius: 4, borderLeftWidth: 2 },
  titleSlot: { position: 'absolute', top: 2, bottom: 2, left: 0, right: 2, paddingLeft: 8, paddingRight: 4, justifyContent: 'center' },
  weekTitleSlot: { paddingLeft: 5, paddingRight: 1 },
  selected: { borderWidth: 1, borderColor: palette.accentControl },
  pressed: { opacity: .76 },
});
