import { Box, Button, Column, Image, LinearProgressIndicator, Row, Spacer, Text } from '@expo/ui/jetpack-compose';
import { background, fillMaxWidth, height, padding, width } from '@expo/ui/jetpack-compose/modifiers';
import { createWidget, type WidgetEnvironment } from 'expo-widgets';
import type * as React from 'react';

import type { NextChoreWidgetDisplayProps } from '@/features/widgets/contracts';

type AndroidWidgetEnvironment = WidgetEnvironment & { contentHeight?: number; contentWidth?: number };
type InteractiveButtonProps = React.ComponentProps<typeof Button> & { target: string; label: string };

function NextChoreWidget(props: NextChoreWidgetDisplayProps, environment?: AndroidWidgetEnvironment) {
  'widget';

  const InteractiveButton = Button as React.ComponentType<InteractiveButtonProps>;
  // This is an isolated native widget render, without React hooks; a stale OS snapshot must still check its deadline.
  const locked = props.subscriptionLocked || props.accessUntil !== undefined && !(Date.now() < props.accessUntil);
  const currentDate = new Date();
  const localDate = `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, '0')}-${String(currentDate.getDate()).padStart(2, '0')}`;
  const stale = props.contentStale || props.contentUntil !== undefined && currentDate.getTime() >= props.contentUntil
    || props.displayTimeZone !== undefined && !Number.isFinite(props.contentUntil)
    || props.displayTimeZone === undefined && props.displayDate !== undefined && props.displayDate !== localDate;
  const chores = locked || stale ? [] : props.chores ?? [];
  const pending = chores.filter(chore => !chore.completed);
  const checked = chores.find(chore => chore.completed && chore.id === props.lastWidgetCompletionId);
  // Expo replays a tap without the drawing dimensions; include every possible target from the 12-row snapshot.
  const available = environment?.contentHeight ?? 320;
  const availableWidth = environment?.contentWidth ?? (environment?.contentHeight === undefined ? 284 : 240);
  const compact = available < 120;
  const twoRows = compact && available >= 102;
  const twoColumns = !compact && availableWidth >= 260;
  const rows = Math.min(twoColumns ? 6 : 4, Math.floor((available - 24) / 48));
  const limit = compact ? (twoRows ? 2 : 1) : rows * (twoColumns ? 2 : 1);
  const remaining = props.remainingCount ?? 0;
  const pendingCount = locked || stale ? 0 : props.pendingCount ?? (remaining === 0 ? pending.length : undefined);
  const complete = chores.length > 0 && pendingCount === 0;
  const upcoming = !locked && !stale && pendingCount === 0 ? props.upcomingChore : undefined;
  const visible = upcoming ? [] : checked && pending.length > 0 && pending.length < limit ? [...pending, checked] : pending.slice(0, limit);
  const countLabel = pendingCount ? `残り${pendingCount}件` : undefined;
  const dark = environment?.colorScheme === 'dark';
  // Expo evaluates this layout in isolation. The widget palette is checked against Planner.
  const ink = dark ? '#EDF2FA' : '#292C3B';
  const muted = dark ? '#A7B4C9' : '#68718B';
  const accent = dark ? '#57D4EE' : '#1176A3';
  const track = dark ? '#59667B' : '#C7D0E1';
  const divider = dark ? '#36404E' : '#DFE4EF';
  const success = dark ? '#89C9A1' : '#287554';
  const emptyLabel = locked ? 'アプリで契約を確認' : stale ? 'アプリで更新' : '今日の家事なし';
  const inlineHeading = compact && !twoRows && visible.length > 0;
  const summary = upcoming !== undefined || (twoRows || !compact) && (countLabel !== undefined || complete || visible.length > 0);
  const headingHeight = inlineHeading ? 14 : compact ? 15 : 24;
  const summaryHeight = upcoming ? headingHeight + (compact ? 2 : 0)
    : twoRows ? 19 : Math.min(32, Math.max(24, available - 48 * rows - 6));
  const total = chores.length + remaining;
  const done = pendingCount === undefined ? undefined : total - pendingCount;
  const progress = !locked && !stale && Number.isInteger(total) && total > 0 && done !== undefined && Number.isInteger(done)
    && done >= 0 && done <= total ? done / total : undefined;
  const compactProgress = compact && !twoRows && !upcoming && progress !== undefined;
  const topInset = compact ? 3
    : Math.min(8, Math.max(0, (available - (summary ? summaryHeight : headingHeight) - 48 * rows) / 2));
  const inset = inlineHeading ? 0 : compact ? 8 : 14;
  const endInset = compact ? 8 : 14;
  const rowHeight = twoRows ? Math.min(48, Math.floor((available - topInset - summaryHeight) / 2)) : 48;
  const columnGap = 12;
  const cellWidth = Math.floor((availableWidth - 2 * inset - (twoColumns ? columnGap : 0)) / (twoColumns ? 2 : 1));
  const progressBar = (thickness: number) => progress === undefined ? null : (
    <LinearProgressIndicator progress={progress} color={accent} trackColor={track}
      modifiers={[fillMaxWidth(), height(thickness)]} />
  );
  const heading = (title: string) => {
    const narrow = availableWidth < 176 && inlineHeading;
    const hideTitle = narrow && availableWidth < 126 && countLabel !== undefined;
    return <Box modifiers={[fillMaxWidth(), height(headingHeight)]}>
      {!hideTitle ? <Row verticalAlignment="center" modifiers={[height(headingHeight), padding(0, 0, countLabel ? 56 : 0, 0)]}>
        <Text color={ink} maxLines={1} style={{ fontSize: inlineHeading ? 10 : compact ? 11 : 13, fontWeight: '600' }}>
          {narrow ? '家事' : title}
        </Text>
      </Row> : null}
      {countLabel ? <Row verticalAlignment="center" horizontalArrangement={hideTitle ? 'start' : 'end'}
        modifiers={[fillMaxWidth(), height(headingHeight)]}>
        <Text color={accent} maxLines={1} style={{ fontSize: inlineHeading ? 10 : 11, fontWeight: '600' }}>{countLabel}</Text>
      </Row> : null}
    </Box>;
  };
  const summaryPanel = () => <Box modifiers={[fillMaxWidth(), height(summaryHeight)]}>
    <Image source={{ uri: 'liflow_chore_widget_summary' }} contentScale="fillBounds" contentDescription={null}
      modifiers={[fillMaxWidth(), height(summaryHeight)]} />
    {upcoming ? <Box modifiers={[fillMaxWidth(), padding(8, compact ? 1 : 0, 8, 0)]}>
      {heading(upcoming.heading ?? upcoming.dateLabel ?? '次の家事')}
    </Box> : <Column modifiers={[fillMaxWidth(), padding(8, summaryHeight > 24 ? 4 : 1, 8, 0)]}>
      <Box modifiers={[fillMaxWidth(), height(twoRows ? 14 : 17)]}>
        <Text color={ink} maxLines={1} style={{ fontSize: twoRows || availableWidth < 148 ? 10 : 12, fontWeight: '600' }}
          modifiers={countLabel ? [padding(0, 0, 49, 0)] : []}>{availableWidth < 138 ? '家事' : '今日の家事'}</Text>
        {countLabel ? <Row horizontalArrangement="end" modifiers={[fillMaxWidth()]}>
          <Text color={accent} maxLines={1} style={{ fontSize: twoRows ? 10 : 11, fontWeight: '700' }}>{countLabel}</Text>
        </Row> : null}
      </Box>
      {progressBar(twoRows ? 2 : 3)}
    </Column>}
  </Box>;
  const mark = (done: boolean) => <Image source={{ uri: done ? 'liflow_chore_widget_done' : 'liflow_chore_widget_check' }}
    contentDescription={null} modifiers={[width(18), height(18)]} />;
  const rule = (start: number) => <Box modifiers={[fillMaxWidth(), height(1), padding(start, 0, 0, 0)]}>
    <Spacer modifiers={[fillMaxWidth(), height(1), background(divider)]} />
  </Box>;
  const save = (id: string) => {
    const pendingIds = props.pendingWidgetCompletionIds ?? [];
    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (props.accessUntil !== undefined && !(now.getTime() < props.accessUntil)) {
      return { chores: [], subscriptionLocked: true, remainingCount: 0, pendingCount: 0, pendingWidgetCompletionIds: pendingIds };
    }
    if (props.contentUntil !== undefined && now.getTime() >= props.contentUntil || props.displayTimeZone !== undefined && !Number.isFinite(props.contentUntil)
      || props.displayTimeZone === undefined && props.displayDate !== undefined && props.displayDate !== date) {
      return { chores: [], contentStale: true, remainingCount: 0, pendingCount: 0, pendingWidgetCompletionIds: pendingIds };
    }
    return { chores: (props.chores ?? []).map(item => item.id === id ? { ...item, completed: true } : item),
      lastWidgetCompletionId: id, ...(pendingCount === undefined ? {} : { pendingCount: Math.max(0, pendingCount - 1) }),
      pendingWidgetCompletionIds: [...new Set([...pendingIds, id])] };
  };

  const renderChore = (chore: typeof visible[number], separated: boolean, first = false) => {
    const label = `${chore.name}を完了`;
    const title = <Text color={chore.completed ? muted : ink} maxLines={2}
      style={{ fontSize: compact || twoColumns ? 12 : 13, fontWeight: '500', textDecoration: chore.completed ? 'lineThrough' : undefined }}>
      {chore.name}
    </Text>;
    if (compact) {
      const check = <Column horizontalAlignment="center" verticalArrangement="center"
        modifiers={[width(48), height(rowHeight), padding(0, first && inlineHeading ? 13 : 0, 0, 0)]}>
        {mark(chore.completed)}
      </Column>;
      return <Row key={chore.id} verticalAlignment="center" modifiers={[fillMaxWidth(), height(rowHeight)]}>
        {chore.completed ? check : <InteractiveButton target={`complete:${chore.id}`} label={label} onClick={() => save(chore.id)}
          contentPadding={{ start: 0, top: 0, end: 0, bottom: 0 }} modifiers={[width(48), height(rowHeight)]}>{check}</InteractiveButton>}
        <Box modifiers={[width(Math.max(1, availableWidth - inset - endInset - 48)), height(rowHeight)]}>
          {separated ? rule(0) : null}
          <Column horizontalAlignment="start" verticalArrangement="center" modifiers={[fillMaxWidth(), height(rowHeight)]}>
            {first && inlineHeading ? heading('今日の家事') : null}
            {title}
          </Column>
        </Box>
      </Row>;
    }

    const showEstimate = !twoColumns && !chore.completed && availableWidth >= 220 && typeof chore.estimatedMinutes === 'number';
    const cellSize = [width(cellWidth), height(48)];
    const content = <Box key={chore.id} modifiers={cellSize}>
      {separated ? rule(27) : null}
      <Row verticalAlignment="center" modifiers={cellSize}>
        {mark(chore.completed)}
        <Column horizontalAlignment="start" modifiers={[width(Math.max(1, cellWidth - 20)), padding(9, 0, 0, 0)]}>
          {title}
          {showEstimate ? <Text color={muted} maxLines={1} style={{ fontSize: 11 }}>{`約${chore.estimatedMinutes}分`}</Text> : null}
        </Column>
      </Row>
    </Box>;
    return chore.completed ? content : <InteractiveButton key={chore.id} target={`complete:${chore.id}`} label={label} onClick={() => save(chore.id)}
      contentPadding={{ start: 0, top: 0, end: 0, bottom: 0 }} modifiers={cellSize}>{content}</InteractiveButton>;
  };

  return (
    <Column horizontalAlignment="start" modifiers={[fillMaxWidth(), padding(inset, topInset, endInset, 0)]}>
      {summary ? summaryPanel() : <>
        {compactProgress ? <Box modifiers={[fillMaxWidth(), padding(inlineHeading ? 8 : 0, 0, 0, 0)]}>{progressBar(2)}</Box> : null}
        {inlineHeading ? null : heading('今日の家事')}
      </>}
      {upcoming ? <Column horizontalAlignment="start" modifiers={[fillMaxWidth(), padding(8, available < 75 ? 1 : 5, 0, 0)]}>
        <Text color={ink} maxLines={2} style={{ fontSize: compact ? 12 : 14, fontWeight: '600' }}>{upcoming.name}</Text>
        {available >= 70 && typeof upcoming.estimatedMinutes === 'number' ? <Text color={muted} maxLines={1}
          style={{ fontSize: 11 }} modifiers={[padding(0, 3, 0, 0)]}>{`約${upcoming.estimatedMinutes}分`}</Text> : null}
      </Column> : complete ? <Row verticalAlignment="center" modifiers={[padding(summary ? 8 : 0, summary ? 11 : 2, 0, 0)]}>
        {mark(true)}
        <Text color={success} maxLines={1} style={{ fontSize: 15, fontWeight: '600' }}
          modifiers={[padding(7, 0, 0, 0)]}>すべて完了</Text>
      </Row> : visible.length === 0 ? <Text color={muted} maxLines={2} style={{ fontSize: 13 }}
        modifiers={summary ? [padding(8, 7, 0, 0)] : []}>
        {countLabel || (!locked && !stale && pendingCount === undefined && remaining > 0) ? '続きはアプリで確認' : emptyLabel}
      </Text> : null}
      {twoColumns ? visible.filter((_, index) => index % 2 === 0).map((chore, row) => (
        <Row key={chore.id} modifiers={[fillMaxWidth(), height(48)]}>
          {renderChore(chore, row > 0)}
          {visible[row * 2 + 1] ? <>
            <Spacer modifiers={[width(columnGap)]} />
            {renderChore(visible[row * 2 + 1], row > 0)}
          </> : null}
        </Row>
      )) : visible.map((chore, index) => renderChore(chore, index > 0, index === 0))}
    </Column>
  );
}

export default createWidget('NextChoreWidget', NextChoreWidget, {
  chores: [],
  pendingWidgetCompletionIds: [],
  remainingCount: 0,
  updatedAt: '',
});
