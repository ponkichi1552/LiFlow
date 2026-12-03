import { HStack, Overlay, Rectangle, Spacer, Text, VStack, ZStack } from '@expo/ui/swift-ui';
import {
  accessibilityHidden, accessibilityLabel, background, containerBackground, cornerRadius, font, foregroundStyle,
  fixedSize, frame, layoutPriority, lineLimit, offset, opacity, padding, privacySensitive, widgetURL,
} from '@expo/ui/swift-ui/modifiers';
import { createWidget, type WidgetEnvironment } from 'expo-widgets';
import type { CalendarWidgetProps, CalendarWidgetRow } from '@/features/widgets/calendar-widget-snapshot';

function TodayCalendarWidget(props: CalendarWidgetProps, environment?: WidgetEnvironment) {
  'widget';

  // WidgetKit may keep the last rendered entry after the next planned reload.
  const now = Date.now();
  const locked = props.accessUntil !== undefined && !(now < props.accessUntil);
  const stale = props.contentUntil !== undefined && !(now < props.contentUntil);
  const date = locked || stale ? undefined : props.date ?? props.agendaOnlyDate;
  const scheme = props.appearance === 'light' || props.appearance === 'dark' ? props.appearance : environment?.colorScheme ?? 'light';
  const dark = scheme === 'dark';
  const small = !environment?.widgetFamily || environment.widgetFamily === 'systemSmall';
  const large = environment?.widgetFamily === 'systemLarge';
  const medium = !small && !large;
  const surface = dark ? '#171C24' : '#FFFFFF';
  const elevated = dark ? '#252D39' : '#F4F6F9';
  const ink = dark ? '#EDF2FA' : '#292C3B';
  const muted = dark ? '#A7B4C9' : '#68718B';
  const accent = dark ? '#57D4EE' : '#1176A3';
  const accentSoft = dark ? '#193A47' : '#E4F7FC';
  const divider = dark ? '#36404E' : '#DFE4EF';
  const empty = locked ? 'アプリで契約を確認' : !date ? 'アプリで更新'
    : !large && props.agendaOnlyDate ? '続きはアプリで確認' : !large && props.hadEvents ? 'このあとの予定なし' : '今日の予定なし';
  const url = date ? `houseworkplanner:///widget-calendar?date=${date}` : 'houseworkplanner:///widget-calendar';

  const fit = frame({ minWidth: 0, maxWidth: 1000, alignment: 'leading' });
  const oneLine = lineLimit(1);
  const caption = foregroundStyle(muted);
  const compactRows = props.compactRows ?? (props.next ? [props.next] : []);
  const regularRows = props.rows ?? [];
  const agendaRows = props.largeRows?.length ? props.largeRows : regularRows;
  const activeCount = props.count ?? regularRows.length + (props.remaining ?? 0);
  const dateRows = compactRows.slice(0, 3);
  const day = date && large ? props.day : undefined;
  const dayAgenda = day?.agenda;
  const useGrid = !small && (!large || !day || !!dayAgenda);
  const list = small ? dateRows : large ? (dayAgenda?.rows ?? agendaRows).slice(0, 12) : agendaRows.slice(0, 6);
  const shownList = date ? list : [];
  const more = Math.max(0, (dayAgenda?.count ?? activeCount) - shownList.length);
  const clock = (minute: number) => `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')}`;
  let gap: { start: number; end: number } | undefined;
  if (day?.hidden === 0 && (!useGrid || more === 0)) {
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
  const gapRange = gap ? `${clock(gap.start)}–${clock(gap.end)}` : undefined;
  const gapInHeading = useGrid && large && shownList.length > 10;

  const heading = <HStack alignment="center" spacing={6} modifiers={[fit, padding({ horizontal: 7, vertical: medium ? 1 : 4 }),
    background(accentSoft), cornerRadius(8)]}>
    <Text modifiers={[font({ size: 12, weight: 'semibold' }), foregroundStyle(ink), oneLine]}>
      {date ? props.dateLabel ?? date : '今日の予定'}
    </Text>
    <Spacer minLength={0} />
    {date && (small || useGrid) && more > 0 ? <Text modifiers={[font({ size: 10, weight: 'semibold' }), foregroundStyle(accent),
      oneLine, fixedSize({ horizontal: true, vertical: false })]}>
      {small ? `${activeCount}件` : `ほか${more}件`}
    </Text> : gapInHeading && gapRange ? <Text modifiers={[font({ size: 10 }), caption, oneLine]}>
      {`予定の合間 ${gapRange}`}
    </Text> : null}
  </HStack>;
  const emptyMessage = <Text modifiers={[font({ size: 12 }), caption, oneLine, padding({ leading: 7, top: 5 })]}>{empty}</Text>;
  const countLabel = (count: number) => <Text modifiers={[font({ size: 10 }), caption, oneLine]}>{`ほか${count}件`}</Text>;
  const categoryMarker = (color: string, height: number) => <Rectangle modifiers={[
    frame({ width: 2, height }), foregroundStyle(color), accessibilityHidden(true),
  ]} />;
  const separator = <HStack spacing={0} modifiers={[fit, accessibilityHidden(true)]}>
    <Spacer minLength={9} modifiers={[frame({ width: 9 })]} />
    <Rectangle modifiers={[fit, frame({ height: 1 }), foregroundStyle(divider)]} />
  </HStack>;
  const displayedRange = (row: CalendarWidgetRow) => row.endTime
    ? row.time === '継続中' ? `${row.endTime}まで` : `${row.time}–${row.endTime}`
    : row.time;
  const eventRow = (row: CalendarWidgetRow, stacked: boolean, extra = 0) => {
    const marker = row.colors?.[scheme]?.accent ?? muted;
    const range = displayedRange(row);
    const time = extra > 0 ? `${range} ＋${extra}` : range;
    const title = <Text modifiers={[font({ size: 12 }), foregroundStyle(ink), oneLine, privacySensitive()]}>{row.title}</Text>;
    return <HStack alignment="center" spacing={7} modifiers={[fit, frame({ minHeight: stacked ? 31 : 24 })]}>
      {categoryMarker(marker, stacked ? 22 : 15)}
      {stacked ? <VStack alignment="leading" spacing={2} modifiers={[fit]}>
        {title}
        <Text modifiers={[font({ size: 10 }), caption, oneLine]}>{time}</Text>
      </VStack> : <>
        {title}
        <Spacer minLength={0} />
        <Text modifiers={[font({ size: 10 }), caption, oneLine, fixedSize({ horizontal: true, vertical: false }),
          frame({ minWidth: 66, alignment: 'trailing' })]}>{time}</Text>
      </>}
    </HStack>;
  };
  const agenda = (items: readonly CalendarWidgetRow[], stacked: boolean) =>
    <VStack alignment="leading" spacing={0} modifiers={[fit]}>
      {items.map((row, index) => <VStack key={index} alignment="leading" spacing={0} modifiers={[fit]}>
        {index > 0 ? separator : null}
        {eventRow(row, stacked)}
      </VStack>)}
    </VStack>;

  const grid = (items: readonly CalendarWidgetRow[]) => {
    const pairCount = Math.ceil(items.length / 2);
    const dense = !large || pairCount === 6;
    const fillRowHeight = frame({ maxHeight: 1000, alignment: 'leading' });
    const naturalRowHeight = fixedSize({ horizontal: false, vertical: true });
    const cell = (row: CalendarWidgetRow, measure = false) => {
      const marker = row.colors?.[scheme]?.accent ?? muted;
      const labels = <VStack alignment="leading" spacing={0}
        modifiers={[fit, ...(measure ? [] : [fillRowHeight]), padding({ leading: 6 })]}>
        <Text modifiers={[font({ size: dense ? 11 : 12 }), foregroundStyle(ink), lineLimit(2),
          privacySensitive()]}>{row.title}</Text>
        {measure ? null : <Spacer minLength={0} />}
        <Text modifiers={[font({ size: 10 }), caption, oneLine, naturalRowHeight, ...(large ? [padding({ top: 1 })] : [])]}>
          {displayedRange(row)}
        </Text>
      </VStack>;
      if (measure) return labels;
      return <VStack alignment="leading" spacing={0} modifiers={large ?
        [fit, fillRowHeight, padding({ horizontal: 6, vertical: dense ? 3 : 4 }), background(elevated), cornerRadius(6)] :
        [fit, fillRowHeight]}>
        <Overlay alignment="leading">
          {labels}
          <Overlay.Content>
            <Rectangle modifiers={[frame({ width: 2 }), foregroundStyle(marker), accessibilityHidden(true)]} />
          </Overlay.Content>
        </Overlay>
      </VStack>;
    };
    const rowSpace = (key: string, maxHeight: number) => <Spacer key={key} minLength={0}
      modifiers={[frame({ maxHeight }), layoutPriority(-1), accessibilityHidden(true)]} />;
    return <VStack alignment="leading" spacing={large ? dense ? 3 : 4 : 0} modifiers={[fit]}>
      {medium ? rowSpace('header-space', 4) : null}
      {Array.from({ length: pairCount }).flatMap((_, index) => {
        const left = items[index * 2];
        const right = items[index * 2 + 1];
        const pair = (measure: boolean) => <HStack alignment="top" spacing={10} modifiers={measure ?
          [fit, accessibilityHidden(true), opacity(0)] : [fit, large ? naturalRowHeight : fillRowHeight]}>
          {cell(left, measure)}
          {right ? cell(right, measure) : <Spacer minLength={0} modifiers={[fit]} />}
        </HStack>;
        if (large) return [<VStack key={index} alignment="leading" spacing={0} modifiers={[fit]}>
          {pair(false)}
        </VStack>];

        const row = <Overlay key={index} alignment="topLeading" modifiers={[fit, layoutPriority(1)]}>
          {pair(true)}
          <Overlay.Content>{pair(false)}</Overlay.Content>
        </Overlay>;
        if (index === 0) return [row];
        return [
          rowSpace(`before-${index}`, 3),
          <HStack key={`divider-${index}`} spacing={10} modifiers={[fit, accessibilityHidden(true)]}>
            {separator}
            {separator}
          </HStack>,
          rowSpace(`after-${index}`, 3),
          row,
        ];
      })}
    </VStack>;
  };

  const axisDay = useGrid ? undefined : day;
  const earliest = axisDay?.timed.reduce((value, row) => Math.min(value, row.start), 1440) ?? 0;
  const latest = axisDay?.timed.reduce((value, row) => Math.max(value, row.end), 0) ?? 0;
  const start = Math.floor(earliest / 60) * 60;
  const end = Math.max(start + 60, Math.ceil(latest / 60) * 60);
  const hours = (end - start) / 60;
  const height = Math.min(gap ? 182 : 210, hours * 34);
  const step = height / hours >= 16 ? 1 : height / hours >= 8 ? 2 : 4;
  const ticks = Array.from({ length: axisDay ? hours + 1 : 0 }, (_, index) => start + index * 60)
    .filter((_, index) => index === hours || index % step === 0 && hours - index >= step);
  const y = (minute: number) => (minute - start) * height / (end - start);
  const plotted = axisDay?.timed.map((row, index) => {
    const next = axisDay.timed.slice(index + 1).find(other => !row.split || !other.split || row.lane === other.lane);
    const top = y(row.start);
    const limit = next ? y(next.start) - 3 : height + 10;
    const minimum = row.split ? 30 : 20;
    const barHeight = Math.min(limit, Math.max(y(row.end), top + minimum)) - top;
    return { ...row, top, barHeight, range: `${clock(row.start)}–${clock(row.end)}` };
  }) ?? [];
  const needsAgenda = plotted.some(row => row.barHeight < (row.split ? 30 : 19));
  const agendaItems = plotted.slice(0, 8).map(row => ({ title: row.title, time: row.range, colors: row.colors }));
  const hiddenInAgenda = (day?.hidden ?? 0) + plotted.length - agendaItems.length;
  const axisWidth = 35;
  const gapLabel = gapRange && !gapInHeading ? <HStack alignment="center" spacing={8} modifiers={[fit, padding({ top: 2 })]}>
    <Text modifiers={[font({ size: 10 }), caption, oneLine]}>予定の合間</Text>
    <Text modifiers={[font({ size: 11 }), foregroundStyle(ink), oneLine]}>
      {gapRange}
    </Text>
  </HStack> : null;

  return <VStack alignment="leading" spacing={medium ? 2 : 4} modifiers={[containerBackground(surface, 'widget'), widgetURL(url),
    fit, frame({ maxHeight: 1000, alignment: 'topLeading' })]}>
    {heading}
    {useGrid ? <>
      {shownList.length ? grid(shownList) : emptyMessage}
      {gapLabel}
    </> : axisDay ? <>
      {axisDay.allDay ? eventRow(axisDay.allDay, false, axisDay.allDayCount - 1) : null}
      {needsAgenda ? <>
        {agenda(agendaItems, false)}
        {hiddenInAgenda > 0 ? countLabel(hiddenInAgenda) : null}
      </> : plotted.length ? <ZStack alignment="topLeading" modifiers={[fit, frame({ height: height + 20, alignment: 'topLeading' })]}>
        {ticks.map(minute => <HStack key={minute} alignment="center" spacing={2}
          modifiers={[fit, frame({ height: 11 }), offset({ y: y(minute) }), accessibilityHidden(true)]}>
          <Text modifiers={[font({ size: 9 }), caption, frame({ width: axisWidth, alignment: 'leading' }), oneLine]}>{clock(minute)}</Text>
          <Rectangle modifiers={[foregroundStyle(divider), fit, frame({ height: 1 })]} />
        </HStack>)}
        {plotted.map((row, index) => {
          const colors = row.colors?.[scheme];
          const { top, barHeight, range } = row;
          const title = <Text modifiers={[font({ size: 11 }), foregroundStyle(ink), oneLine]}>{row.title}</Text>;
          const time = <Text modifiers={[font({ size: 9 }), caption, oneLine,
            fixedSize({ horizontal: true, vertical: false })]}>{range}</Text>;
          const stacked = barHeight >= 30;
          return <HStack key={index} alignment="top" spacing={3} modifiers={[fit, offset({ y: top + 6 })]}>
            <Spacer minLength={axisWidth} modifiers={[frame({ width: axisWidth })]} />
            {row.split && row.lane === 1 ? <Spacer minLength={0} modifiers={[fit]} /> : null}
            <HStack alignment="center" spacing={5} modifiers={[fit, frame({ height: barHeight }),
              padding({ horizontal: 4 }), background(colors?.backgroundColor ?? elevated), cornerRadius(4),
              accessibilityLabel(`${row.title}、${range}`), privacySensitive()]}>
              {categoryMarker(colors?.accent ?? muted, Math.min(18, barHeight - 6))}
              {stacked ? <VStack alignment="leading" spacing={1} modifiers={[fit]}>
                {title}
                {time}
              </VStack> : <>
                {title}
                <Spacer minLength={0} />
                {time}
              </>}
            </HStack>
            {row.split && row.lane === 0 ? <Spacer minLength={0} modifiers={[fit]} /> : null}
          </HStack>;
        })}
      </ZStack> : !axisDay.allDay ? emptyMessage : null}
      {!needsAgenda && axisDay.hidden > 0 ? countLabel(axisDay.hidden) : null}
      {!needsAgenda ? gapLabel : null}
    </> : <>
      {shownList.length ? agenda(shownList, true) : emptyMessage}
    </>}
  </VStack>;
}

export default createWidget<CalendarWidgetProps>('TodayCalendarWidget', TodayCalendarWidget, {
  rows: [], remaining: 0, nextRemaining: 0,
});
