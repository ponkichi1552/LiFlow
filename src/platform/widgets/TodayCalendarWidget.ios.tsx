import { HStack, Rectangle, Spacer, Text, VStack, ZStack } from '@expo/ui/swift-ui';
import {
  accessibilityHidden, accessibilityLabel, background, containerBackground, cornerRadius, font, foregroundStyle,
  fixedSize, frame, lineLimit, offset, padding, privacySensitive, widgetURL,
} from '@expo/ui/swift-ui/modifiers';
import { createWidget, type WidgetEnvironment } from 'expo-widgets';
import type { CalendarWidgetProps, CalendarWidgetRow } from '@/features/widgets/calendar-widget-snapshot';

function TodayCalendarWidget(props: CalendarWidgetProps, environment?: WidgetEnvironment) {
  'widget';

  // WidgetKit may keep the last rendered entry after the next planned reload.
  const now = Date.now();
  const locked = props.accessUntil !== undefined && !(now < props.accessUntil);
  const stale = props.contentUntil !== undefined && !(now < props.contentUntil);
  const date = locked || stale ? undefined : props.date;
  const scheme = props.appearance === 'light' || props.appearance === 'dark' ? props.appearance : environment?.colorScheme ?? 'light';
  const dark = scheme === 'dark';
  const small = !environment?.widgetFamily || environment.widgetFamily === 'systemSmall';
  const large = environment?.widgetFamily === 'systemLarge';
  const mode = small ? 'date' : large ? 'timeline' : 'list';
  const surface = dark ? '#171C24' : '#FFFFFF';
  const ink = dark ? '#EDF2FA' : '#292C3B';
  const muted = dark ? '#A7B4C9' : '#68718B';
  const accent = dark ? '#57D4EE' : '#1176A3';
  const divider = dark ? '#35414F' : '#DFE5ED';
  const empty = locked ? 'アプリで契約を確認' : stale || !date ? 'アプリで更新' : props.hadEvents ? 'このあとの予定なし' : '今日の予定なし';
  const url = date ? `houseworkplanner:///widget-calendar?date=${date}` : 'houseworkplanner:///widget-calendar';

  const fit = frame({ maxWidth: 1000, alignment: 'leading' });
  const oneLine = lineLimit(1);
  const caption = foregroundStyle(muted);
  const emptyMessage = <Text modifiers={[font({ textStyle: 'caption', weight: 'medium' }), caption, oneLine]}>{empty}</Text>;
  const heading = <Text modifiers={[font({ size: small ? 12 : 13, weight: 'semibold' }), foregroundStyle(accent), oneLine]}>
    {date ? props.dateLabel ?? date : '今日の予定'}
  </Text>;
  const countLabel = (count: number) => <Text modifiers={[font({ textStyle: 'caption2' }), caption, oneLine]}>{`ほか${count}件`}</Text>;
  const eventRow = (row: CalendarWidgetRow, compact: boolean, extra?: number) => {
    const colors = row.colors?.[scheme];
    const time = row.endTime ? row.time === '継続中' ? `${row.endTime}まで` : `${row.time}–${row.endTime}` : row.time;
    if (compact) return <HStack alignment="center" spacing={3} modifiers={[fit, frame({ minHeight: 27, maxHeight: 39 })]}>
      <Rectangle modifiers={[frame({ width: 2, height: 18 }), foregroundStyle(colors?.accent ?? divider), accessibilityHidden(true)]} />
      <Text modifiers={[font({ size: 11, weight: 'semibold' }), foregroundStyle(ink), lineLimit(2), privacySensitive(),
        frame({ minWidth: 0, maxWidth: 1000, alignment: 'leading' })]}>{row.title}</Text>
      <Text modifiers={[font({ size: 10, weight: 'medium' }), caption, fixedSize({ horizontal: true, vertical: false }),
        frame({ width: 62, alignment: 'trailing' }), oneLine]}>{time}</Text>
    </HStack>;
    if (mode === 'list') {
      return <HStack alignment="center" spacing={8} modifiers={[fit,
        padding({ leading: 7, trailing: 7, top: 4, bottom: 4 }), background(colors?.backgroundColor ?? surface), cornerRadius(5)]}>
        <Text modifiers={[font({ size: 12, weight: 'semibold' }), foregroundStyle(colors?.foregroundColor ?? ink), oneLine, privacySensitive()]}>{row.title}</Text>
        <Spacer minLength={0} />
        <Text modifiers={[font({ size: 11, weight: 'medium' }), foregroundStyle(colors?.foregroundColor ?? muted),
          frame({ minWidth: 64, alignment: 'trailing' }), oneLine]}>{time}</Text>
      </HStack>;
    }
    return <HStack alignment="center" spacing={5} modifiers={[fit,
      padding({ leading: 5, trailing: 5, top: 2, bottom: 2 }), background(colors?.backgroundColor ?? surface), cornerRadius(5)]}>
      <Text modifiers={[font({ size: compact ? 10 : 11, weight: 'medium' }), foregroundStyle(colors?.foregroundColor ?? muted), frame({ minWidth: compact ? 28 : 39, alignment: 'leading' }), oneLine]}>{row.time}</Text>
      <Text modifiers={[font({ size: compact ? 11 : 12, weight: 'semibold' }), foregroundStyle(colors?.foregroundColor ?? ink), lineLimit(compact ? 2 : 1), privacySensitive()]}>{row.title}</Text>
      {extra ? <><Spacer minLength={0} />{countLabel(extra)}</> : null}
    </HStack>;
  };

  const compactRows = props.compactRows ?? (props.next ? [props.next] : []);
  const regularRows = props.rows ?? [];
  const activeCount = props.count ?? regularRows.length + (props.remaining ?? 0);
  const list = small ? compactRows : large ? props.largeRows ?? regularRows : regularRows;
  const shownList = date ? list : [];
  const more = Math.max(0, activeCount - shownList.length);
  const dateRows = compactRows.slice(0, 3);
  const day = date && mode === 'timeline' ? props.day : undefined;
  const earliest = day?.timed.reduce((value, row) => Math.min(value, row.start), 1440) ?? 0;
  const latest = day?.timed.reduce((value, row) => Math.max(value, row.end), 0) ?? 0;
  const start = Math.floor(earliest / 60) * 60;
  const end = Math.max(start + 60, Math.ceil(latest / 60) * 60);
  const hours = (end - start) / 60;
  let gap: { start: number; end: number } | undefined;
  if (large && day?.hidden === 0) {
    let coveredUntil = day.timed[0]?.end ?? 0;
    let longestGap = 59;
    for (const row of day.timed.slice(1)) {
      const duration = row.start - coveredUntil;
      if (duration > longestGap) {
        gap = { start: coveredUntil, end: row.start };
        longestGap = duration;
      }
      coveredUntil = Math.max(coveredUntil, row.end);
    }
  }
  const height = large ? Math.min(gap ? 182 : 210, hours * 30) : Math.min(66, hours * 23);
  const step = height / hours >= 16 ? 1 : height / hours >= 8 ? 2 : 4;
  const ticks = Array.from({ length: hours + 1 }, (_, index) => start + index * 60)
    .filter((_, index) => index === hours || index % step === 0 && (hours - index >= step));
  const clock = (minute: number) => `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')}`;
  const y = (minute: number) => (minute - start) * height / (end - start);
  const plotted = day?.timed.map((row, index) => {
    const next = day.timed.slice(index + 1).find(other => !row.split || !other.split || row.lane === other.lane);
    const top = y(row.start);
    const limit = next ? y(next.start) - 1 : height + 13;
    const barHeight = Math.min(limit, Math.max(y(row.end), top + 16)) - top;
    return { ...row, top, barHeight, range: `${clock(row.start)}–${clock(row.end)}` };
  }) ?? [];
  const needsAgenda = plotted.some(row => row.barHeight < 13);
  const agenda = plotted.slice(0, large ? 8 : small ? 1 : 3);
  const hiddenInAgenda = (day?.hidden ?? 0) + plotted.length - agenda.length;
  const width = small ? 24 : 31;

  return <VStack alignment="leading" spacing={small ? 4 : large ? 5 : 3} modifiers={[containerBackground(surface, 'widget'), widgetURL(url)]}>
    {date && small ? <>
      {heading}
      {dateRows.length ? dateRows.map((row, index) => <VStack key={index} alignment="leading" spacing={0}>
        {eventRow(row, true)}
      </VStack>) : emptyMessage}
      {dateRows.length < 3 ? <Spacer minLength={0} /> : null}
    </> : day ? <>
      {heading}
      {day.allDay ? eventRow(day.allDay, small, day.allDayCount - 1) : null}
      {needsAgenda ? <VStack alignment="leading" spacing={2}>
        {agenda.map((row, index) => <VStack key={index} alignment="leading" spacing={0}>
          {eventRow({ ...row, time: row.range }, small)}
        </VStack>)}
        {hiddenInAgenda > 0 ? countLabel(hiddenInAgenda) : null}
      </VStack> : plotted.length ? <ZStack alignment="topLeading" modifiers={[fit, frame({ height: height + 21, alignment: 'topLeading' }), padding({ top: 1 })]}>
        {ticks.map(minute => <HStack key={minute} alignment="center" spacing={2} modifiers={[fit, frame({ height: 11 }), offset({ y: y(minute) }), accessibilityHidden(true)]}>
          <Text modifiers={[font({ size: small ? 8 : 9, weight: 'medium' }), caption, frame({ width, alignment: 'leading' }), oneLine]}>{`${minute / 60}:00`}</Text>
          <Rectangle modifiers={[foregroundStyle(divider), fit, frame({ height: 1 })]} />
        </HStack>)}
        {plotted.map((row, index) => {
          const colors = row.colors?.[scheme];
          const { top, barHeight, range } = row;
          return <HStack key={index} alignment="top" spacing={2} modifiers={[fit, offset({ y: top + 6 })]}>
            <Spacer minLength={width + 2} modifiers={[frame({ width: width + 2 })]} />
            {row.lane === 1 ? <Spacer minLength={0} modifiers={[fit]} /> : null}
            <HStack alignment="center" spacing={4} modifiers={[padding({ leading: 4, trailing: 3 }), fit,
              frame({ height: barHeight }), background(colors?.backgroundColor ?? surface), cornerRadius(3),
              accessibilityLabel(`${range} ${row.title}`), privacySensitive()]}>
              {large && !row.split ? <Text modifiers={[font({ size: 9, weight: 'medium' }), foregroundStyle(colors?.foregroundColor ?? muted), oneLine]}>{range}</Text> : null}
              <Text modifiers={[font({ size: large ? 11 : 9, weight: 'semibold' }), foregroundStyle(colors?.foregroundColor ?? ink), oneLine]}>{row.title}</Text>
            </HStack>
            {row.lane === 0 && row.split ? <Spacer minLength={0} modifiers={[fit]} /> : null}
          </HStack>;
        })}
      </ZStack> : !day.allDay ? emptyMessage : null}
      {!needsAgenda && day.hidden > 0 ? countLabel(day.hidden) : null}
      {!needsAgenda && gap ? <HStack alignment="center" spacing={8} modifiers={[fit, padding({ top: 3 })]}>
        <Text modifiers={[font({ textStyle: 'caption2', weight: 'medium' }), caption, oneLine]}>予定の合間</Text>
        <Text modifiers={[font({ textStyle: 'caption', weight: 'semibold' }), foregroundStyle(ink), oneLine]}>
          {`${clock(gap.start)}–${clock(gap.end)}`}
        </Text>
      </HStack> : null}
      <Spacer minLength={0} />
    </> : <>
      {heading}
      {shownList.length ? shownList.map((row, index) => <VStack key={index} alignment="leading" spacing={0}>{eventRow(row, small)}</VStack>) : emptyMessage}
      {date && more > 0 ? countLabel(more) : null}
      <Spacer minLength={0} />
    </>}
  </VStack>;
}

export default createWidget<CalendarWidgetProps>('TodayCalendarWidget', TodayCalendarWidget, {
  rows: [], remaining: 0, nextRemaining: 0,
});
