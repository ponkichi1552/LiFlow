import { Children, cloneElement, isValidElement, memo, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewProps, type ViewProps } from 'react-native';
import { typography } from '../../components/planner-ui';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { BirthdayCalendarDate } from '../../components/birthday-cake';
import { OWN_BIRTHDAY_EVENT_ID } from '../../domain/calendar/own-birthday';
import { formatJapaneseDate } from '../../domain/scheduling/local-date';
import type { LocalDate } from '../../domain/shared/types';
import type { HomeForecastDay } from '../weather/home-forecast';
import { CalendarWeatherMark, calendarWeatherLabel } from './calendar-weather-mark';
import type { CalendarOccurrence } from './events';
import { calendarMonthTitleColor, type calendarEventAppearance } from './event-appearance';
import { japanesePublicHoliday } from './holiday-label';
import { calendarMonthPreviewLayout, MONTH_CELL_GAP, MONTH_CELL_PADDING, MONTH_DATE_HEIGHT, MONTH_EVENT_ROW_HEIGHT } from './month-density';
import { MONTH_HEADING_HEIGHT, type CalendarMonthRow } from './month-rows';
import { calendarDisplayedTitle } from './title-display';

type Appearance = ReturnType<typeof calendarEventAppearance>;
export interface MonthScrollPreview {
  today: LocalDate; selected: LocalDate; dark: boolean; maxEvents: number;
  eventsOn(day: LocalDate): readonly CalendarOccurrence[];
  eventErrorOn(day: LocalDate): string | null;
  appearances: ReadonlyMap<string, Appearance>; fallbackAppearance: Appearance;
  weatherByDay?: ReadonlyMap<LocalDate, HomeForecastDay>;
  onOpen(day: LocalDate): void;
}

/**
 * The lightweight weeks stay in native scroll content even when FlatList promotes
 * a week to detailed cells. Their native tags anchor prepends and moving windows.
 * The detail layer shares the same scroll origin, so FlatList's item measurements,
 * native scrolling and hit testing use the exact same offsets without JS animation.
 */
export function CalendarMonthScrollSurface({ ref, rows, preview, children, style, ...scrollProps }: ScrollViewProps & {
  ref?: Ref<ComponentRef<typeof ScrollView>>; rows: readonly CalendarMonthRow[]; preview: MonthScrollPreview;
}) {
  const detailed = new Set<string>();
  const detailLayer = Children.map(children, child => {
    if (!isValidElement<ViewProps>(child)) return child;
    // FlatList spacers have no children. They must let a tap reach the prepared date.
    if (child.type === View && child.props.children == null) return cloneElement(child, { pointerEvents: 'none' });
    if (child.key !== null) detailed.add(String(child.key));
    return child;
  });
  return <ScrollView {...scrollProps} ref={ref} style={[style, styles.scroll]} removeClippedSubviews={false} bounces={false} overScrollMode="never">
    {rows.map(row => {
      const covered = detailed.has(row.id);
      return <View key={row.id} collapsable={false} style={{ height: row.height }} pointerEvents={covered ? 'none' : 'auto'}
        accessibilityElementsHidden={covered} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>
        <PreparedWeek days={row.days} height={row.height} monthStart={row.monthStartColumn !== null} preview={preview} />
      </View>;
    })}
    <View pointerEvents="box-none" style={styles.details}>{detailLayer}</View>
  </ScrollView>;
}

const PreparedWeek = memo(function PreparedWeek({ days, height, monthStart, preview }: {
  days: CalendarMonthRow['days']; height: number; monthStart: boolean; preview: MonthScrollPreview;
}) {
  const colors = plannerColorsForScheme(preview.dark ? 'dark' : 'light');
  const firstDay = monthStart ? days.find(day => day !== null) : null;
  const dayHeight = height - (monthStart ? MONTH_HEADING_HEIGHT : 0);
  return <>
    {firstDay ? <View style={styles.heading}><Text accessibilityRole="header" style={[styles.headingText, { color: colors.ink }]}>{Number(firstDay.slice(5, 7))}月</Text></View> : null}
    <View style={[styles.week, { height: dayHeight, borderColor: colors.border, borderTopWidth: monthStart ? 1 : 0 }]}>
      {days.map((day, column) => {
        if (!day) return <View key={column} style={styles.column} />;
        const events = preview.eventsOn(day);
        const birthday = events.some(event => event.birthday && event.eventId === OWN_BIRTHDAY_EVENT_ID);
        const ordinary = events.filter(event => !event.holiday && !(event.birthday && event.eventId === OWN_BIRTHDAY_EVENT_ID));
        const error = preview.eventErrorOn(day);
        const layout = calendarMonthPreviewLayout(dayHeight, ordinary.length, Boolean(error), false, preview.maxEvents);
        const titles = ordinary.slice(0, layout.visible);
        const selected = day === preview.selected, today = day === preview.today;
        const holiday = japanesePublicHoliday(day);
        const weather = preview.weatherByDay?.get(day);
        let date: ReactNode = <Text style={[styles.number, { color: today ? colors.accentInk : selected ? colors.accent : holiday ? colors.warning : colors.ink },
          today && styles.todayNumber]}>{Number(day.slice(-2))}</Text>;
        if (birthday) date = <BirthdayCalendarDate day={Number(day.slice(-2))} selected={selected} today={today} />;
        else if (today || selected) date = <View style={[styles.badge, { backgroundColor: today ? colors.accent : colors.accentSoft }]}>{date}</View>;
        return <Pressable key={day} accessibilityRole="button" accessibilityState={{ selected }}
          accessibilityLabel={[formatJapaneseDate(day, { year: true }) + calendarWeatherLabel(weather),
            holiday && `祝日：${holiday}`, birthday && '自分の誕生日', ...titles.map(calendarDisplayedTitle), error].filter(Boolean).join('、')}
          onPress={() => preview.onOpen(day)} style={[styles.column, styles.cell,
            { borderColor: colors.border, borderLeftWidth: column === 0 || days[column - 1] === null ? 1 : 0 }]}>
          <View style={styles.date}>{date}{weather ? <CalendarWeatherMark day={weather} /> : null}</View>
          {error ? <Text style={[styles.more, { color: colors.warning }]} numberOfLines={1}>予定表示不可</Text> : null}
          {titles.map(event => {
            const appearance = preview.appearances.get(event.categoryId) ?? preview.fallbackAppearance;
            return <Text key={event.id} numberOfLines={1} style={[styles.title, { backgroundColor: appearance.backgroundColor,
              color: calendarMonthTitleColor(appearance.foregroundColor, preview.dark) }]}>{calendarDisplayedTitle(event)}</Text>;
          })}
          {layout.hidden ? <Text style={[styles.more, { color: colors.muted }]} numberOfLines={1}>+{layout.hidden}</Text> : null}
        </Pressable>;
      })}
    </View>
  </>;
});

const styles = StyleSheet.create({
  // The viewport parent already clips; the ScrollView can retain its prepared weeks.
  scroll: { overflow: 'visible' },
  details: { position: 'absolute', top: 0, left: 0, right: 0 },
  heading: { height: MONTH_HEADING_HEIGHT, paddingLeft: 7, justifyContent: 'center' },
  headingText: { ...typography.section, fontWeight: '700' },
  week: { flexDirection: 'row', borderBottomWidth: 1 },
  column: { width: `${100 / 7}%`, flexShrink: 0, minWidth: 0 },
  cell: { paddingVertical: MONTH_CELL_PADDING, paddingHorizontal: 1, borderRightWidth: 1, overflow: 'hidden', gap: MONTH_CELL_GAP },
  date: { minHeight: MONTH_DATE_HEIGHT, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2 },
  badge: { minWidth: MONTH_DATE_HEIGHT, minHeight: MONTH_DATE_HEIGHT, borderRadius: MONTH_DATE_HEIGHT / 2, alignItems: 'center', justifyContent: 'center' },
  number: { ...typography.calendarDate, fontWeight: '500', includeFontPadding: false, textAlign: 'center' },
  todayNumber: { fontWeight: '800' },
  title: { fontSize: 10.5, fontWeight: '600', lineHeight: MONTH_EVENT_ROW_HEIGHT, borderRadius: 3, overflow: 'hidden', textAlign: 'center' },
  more: { fontSize: 11.5, lineHeight: 16, textAlign: 'center' },
});
