import { Button, HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityHidden,
  accessibilityLabel,
  buttonStyle,
  contentShape,
  containerBackground,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  shapes,
  padding,
} from '@expo/ui/swift-ui/modifiers';
import { createWidget, type WidgetEnvironment } from 'expo-widgets';

import type { NextChoreWidgetDisplayProps } from '@/features/widgets/contracts';

function NextChoreWidget(props: NextChoreWidgetDisplayProps, environment?: WidgetEnvironment) {
  'widget';

  // This is an isolated native widget render, without React hooks; a stale OS snapshot must still check its deadline.
  const locked = props.subscriptionLocked || props.accessUntil !== undefined && !(Date.now() < props.accessUntil);
  const currentDate = new Date();
  const localDate = `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, '0')}-${String(currentDate.getDate()).padStart(2, '0')}`;
  const stale = props.contentStale || props.contentUntil !== undefined && currentDate.getTime() >= props.contentUntil
    || props.displayTimeZone !== undefined && !Number.isFinite(props.contentUntil)
    || props.displayTimeZone === undefined && props.displayDate !== undefined && props.displayDate !== localDate;
  const chores = locked || stale ? [] : props.chores ?? [];
  const small = environment?.widgetFamily === 'systemSmall';
  const dark = environment?.colorScheme === 'dark';
  const surface = dark ? '#171C24' : '#FFFFFF';
  const ink = dark ? '#EDF2FA' : '#292C3B';
  const muted = dark ? '#A7B4C9' : '#68718B';
  const accent = dark ? '#57D4EE' : '#1176A3';
  const warning = dark ? '#FF9C9C' : '#BB4242';
  const pending = chores.filter(chore => !chore.completed);
  const pendingCount = locked || stale ? 0 : props.pendingCount ?? ((props.remainingCount ?? 0) === 0 ? pending.length : undefined);
  const checked = chores.find(chore => chore.completed && chore.id === props.lastWidgetCompletionId);
  const limit = small ? 2 : 4;
  const visible = checked && pending.length > 0 && pending.length < limit ? [...pending, checked] : pending.slice(0, limit);
  const twoColumns = !small && visible.length > 2;
  const compactRow = small || twoColumns;
  const complete = chores.length > 0 && pendingCount === 0;
  const upcoming = !locked && !stale && pendingCount === 0 ? props.upcomingChore : undefined;
  const countLabel = pendingCount ? `残り${pendingCount}件` : undefined;
  const emptyLabel = locked ? 'アプリで契約を確認' : stale ? 'アプリで更新' : '今日の家事なし';
  if (upcoming) {
    const accentSoft = dark ? '#193A47' : '#E4F7FC';
    const estimateInk = dark ? muted : '#465674';
    return <VStack alignment="leading" spacing={0} modifiers={[containerBackground(accentSoft, 'widget'),
      frame({ minWidth: 0, maxWidth: 1000, alignment: 'leading' })]}>
      <Text modifiers={[font({ textStyle: 'footnote', weight: 'semibold' }), foregroundStyle(accent), lineLimit(1)]}>
        {upcoming.heading ?? upcoming.dateLabel}
      </Text>
      <Spacer minLength={8} />
      <VStack alignment="leading" spacing={5}>
        <Text modifiers={[font({ size: small ? 15 : 19, weight: 'semibold' }), foregroundStyle(ink), lineLimit(2)]}>
          {upcoming.name}
        </Text>
        {typeof upcoming.estimatedMinutes === 'number' ? (
          <Text modifiers={[font({ textStyle: 'caption', weight: 'medium' }), foregroundStyle(estimateInk), lineLimit(1)]}>
            {`約${upcoming.estimatedMinutes}分`}
          </Text>
        ) : null}
      </VStack>
      <Spacer minLength={0} />
    </VStack>;
  }
  const save = (id: string) => {
    const pendingIds = props.pendingWidgetCompletionIds ?? [];
    if (props.accessUntil !== undefined && !(Date.now() < props.accessUntil)) {
      return { chores: [], subscriptionLocked: true, remainingCount: 0, pendingCount: 0, pendingWidgetCompletionIds: pendingIds };
    }
    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (props.contentUntil !== undefined && now.getTime() >= props.contentUntil
      || props.displayTimeZone !== undefined && !Number.isFinite(props.contentUntil)
      || props.displayTimeZone === undefined && props.displayDate !== undefined && props.displayDate !== date) {
      return { chores: [], contentStale: true, remainingCount: 0, pendingCount: 0, pendingWidgetCompletionIds: pendingIds };
    }
    return {
      chores: (props.chores ?? []).map(item => item.id === id ? { ...item, completed: true } : item),
      lastWidgetCompletionId: id,
      ...(pendingCount === undefined ? {} : { pendingCount: Math.max(0, pendingCount - 1) }),
      pendingWidgetCompletionIds: [...new Set([...pendingIds, id])],
    };
  };

  const renderChore = (chore: typeof visible[number]) => {
    const overdue = !chore.completed && chore.entry?.status === 'overdue';
    const showEstimate = !compactRow && !chore.completed && typeof chore.estimatedMinutes === 'number';
    const mark = <Image systemName={chore.completed ? 'checkmark.square.fill' : 'square'} modifiers={[
      font({ size: 15, weight: 'medium' }), foregroundStyle(accent), accessibilityHidden(true),
    ]} />;
    const label = <Text modifiers={[font({ textStyle: 'caption2', weight: 'semibold' }), foregroundStyle(warning), lineLimit(1)]}>期限超過</Text>;
    const rowHeight = compactRow ? 42 : 30;
    const row = <HStack alignment="center" spacing={6} modifiers={[
      frame({ maxWidth: 1000, minHeight: rowHeight, maxHeight: rowHeight, alignment: 'leading' }), contentShape(shapes.rectangle()),
    ]}>
      <HStack modifiers={[frame({ width: 16, alignment: 'leading' })]}>{mark}</HStack>
      <VStack alignment="leading" spacing={1}>
        {compactRow && overdue ? label : null}
        <Text modifiers={[font({ textStyle: 'footnote', weight: 'semibold' }),
          foregroundStyle(chore.completed ? muted : ink), lineLimit(compactRow ? 2 : 1)]}>{chore.name}</Text>
      </VStack>
      {!compactRow && overdue ? label : null}
      {showEstimate
        ? <Text modifiers={[font({ textStyle: 'caption2', weight: 'medium' }), foregroundStyle(muted), lineLimit(1)]}>
          {`約${chore.estimatedMinutes}分`}
        </Text> : null}
      <Spacer minLength={0} />
    </HStack>;
    if (chore.completed) return <HStack key={chore.id} modifiers={[accessibilityLabel(`${chore.name}、完了済み`)]}>{row}</HStack>;
    return <Button key={chore.id} target={`complete:${chore.id}`} onPress={() => save(chore.id)}
      modifiers={[buttonStyle('plain'), accessibilityLabel(`${chore.name}を完了${overdue ? '、期限超過' : ''}${showEstimate ? `、約${chore.estimatedMinutes}分` : ''}`)]}>{row}</Button>;
  };
  const column = frame({ minWidth: 0, maxWidth: 1000, alignment: 'leading' });

  return (
    <VStack alignment="leading" spacing={small ? 4 : 5} modifiers={[containerBackground(surface, 'widget')]}>
      <HStack alignment="center" spacing={4}>
        <Text modifiers={[font({ textStyle: 'footnote', weight: 'semibold' }), foregroundStyle(ink), lineLimit(1)]}>
          今日の家事
        </Text>
        <Spacer minLength={0} />
        {countLabel ? <Text modifiers={[font({ textStyle: 'caption2', weight: 'medium' }), foregroundStyle(accent), lineLimit(1)]}>{countLabel}</Text> : null}
      </HStack>
      {complete ? <HStack alignment="center" spacing={6} modifiers={[padding({ top: 11 })]}>
        <Image systemName="checkmark.circle.fill" modifiers={[font({ size: 17 }), foregroundStyle(accent), accessibilityHidden(true)]} />
        <Text modifiers={[font({ textStyle: 'footnote', weight: 'semibold' }), foregroundStyle(ink)]}>すべて完了</Text>
      </HStack> : visible.length === 0 ? (
        <Text modifiers={[font({ textStyle: 'footnote', weight: 'medium' }), foregroundStyle(muted)]}>
          {pendingCount ? '続きはアプリで確認' : emptyLabel}
        </Text>
      ) : twoColumns ? (
        <>
          <HStack spacing={12}>
            <VStack modifiers={[column]}>{renderChore(visible[0])}</VStack>
            <VStack modifiers={[column]}>{renderChore(visible[1])}</VStack>
          </HStack>
          <HStack spacing={12}>
            <VStack modifiers={[column]}>{renderChore(visible[2])}</VStack>
            <VStack modifiers={[column]}>{visible[3] ? renderChore(visible[3]) : <Spacer minLength={0} />}</VStack>
          </HStack>
        </>
      ) : visible.map(renderChore)}
      <Spacer minLength={0} />
    </VStack>
  );
}

export default createWidget('NextChoreWidget', NextChoreWidget, {
  chores: [],
  pendingWidgetCompletionIds: [],
  remainingCount: 0,
  pendingCount: 0,
  updatedAt: '',
});
