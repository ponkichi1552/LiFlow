import { Button, HStack, Image, Link, ProgressView, Rectangle, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityHidden,
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  containerBackground,
  cornerRadius,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  padding,
  progressViewStyle,
  shapes,
  strikethrough,
  tint,
  widgetURL,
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
  const accentSoft = dark ? '#193A47' : '#E4F7FC';
  const divider = dark ? '#36404E' : '#DFE4EF';
  const success = dark ? '#89C9A1' : '#287554';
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
  const homeURL = 'houseworkplanner:///';
  const openApp = widgetURL(homeURL);
  const column = frame({ minWidth: 0, maxWidth: 1000, alignment: 'leading' });
  const panel = [column, padding({ horizontal: 7, vertical: 5 }), background(accentSoft), cornerRadius(9)];
  const total = chores.length + (props.remainingCount ?? 0);
  const done = pendingCount === undefined ? undefined : total - pendingCount;
  const progress = !locked && !stale && Number.isInteger(total) && total > 0 && done !== undefined && Number.isInteger(done)
    && done >= 0 && done <= total ? done / total : undefined;
  const summary = countLabel !== undefined || complete || visible.length > 0;
  const header = <HStack alignment="center" spacing={3} modifiers={[column]}>
    <Text modifiers={[font({ size: 12, weight: 'semibold' }), foregroundStyle(ink), lineLimit(1)]}>今日の家事</Text>
    <Spacer minLength={0} />
    {countLabel ? <Text modifiers={[font({ size: 11, weight: 'bold' }), foregroundStyle(accent), lineLimit(1)]}>
      {countLabel}
    </Text> : null}
  </HStack>;
  const check = (done: boolean) => <Image systemName={done ? 'checkmark.square.fill' : 'square'} modifiers={[
    font({ size: 17, weight: 'medium' }), foregroundStyle(done ? accent : muted), accessibilityHidden(true),
  ]} />;
  if (upcoming) {
    return <VStack alignment="leading" spacing={6} modifiers={[containerBackground(surface, 'widget'), openApp, column,
      frame({ maxHeight: 1000, alignment: 'topLeading' })]}>
      <VStack alignment="leading" modifiers={panel}>
        <Text modifiers={[font({ size: 12, weight: 'semibold' }), foregroundStyle(ink), lineLimit(1)]}>
          {upcoming.heading ?? upcoming.dateLabel}
        </Text>
      </VStack>
      <VStack alignment="leading" spacing={4} modifiers={[padding({ horizontal: 7, top: 4 })]}>
        <Text modifiers={[font({ size: small ? 13 : 14, weight: 'medium' }), foregroundStyle(ink), lineLimit(2)]}>
          {upcoming.name}
        </Text>
        {typeof upcoming.estimatedMinutes === 'number' ? <Text modifiers={[font({ size: 11 }), foregroundStyle(muted), lineLimit(1)]}>
          {`約${upcoming.estimatedMinutes}分`}
        </Text> : null}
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

  const renderChore = (chore: typeof visible[number], separated: boolean) => {
    const showEstimate = !compactRow && !chore.completed && typeof chore.estimatedMinutes === 'number';
    const rowBounds = frame({ maxWidth: 1000, minHeight: 44, maxHeight: 44, alignment: 'leading' });
    const row = <HStack alignment="center" spacing={8} modifiers={[rowBounds, contentShape(shapes.rectangle())]}>
      <HStack modifiers={[frame({ width: 17, alignment: 'leading' })]}>{check(chore.completed)}</HStack>
      <Text modifiers={[font({ size: compactRow ? 12 : 13 }), foregroundStyle(chore.completed ? muted : ink),
        lineLimit(2), ...(chore.completed ? [strikethrough({ isActive: true, pattern: 'solid' })] : [])]}>{chore.name}</Text>
      {showEstimate ? <Text modifiers={[font({ size: 11 }), foregroundStyle(muted), lineLimit(1)]}>
        {`約${chore.estimatedMinutes}分`}
      </Text> : null}
      <Spacer minLength={0} />
    </HStack>;
    const control = chore.completed ? <HStack modifiers={[column, accessibilityLabel(`${chore.name}、完了済み`)]}>{row}</HStack>
      : <Button target={`complete:${chore.id}`} onPress={() => save(chore.id)}
        modifiers={[buttonStyle('plain'), rowBounds, contentShape(shapes.rectangle()), accessibilityLabel(`${chore.name}を完了${showEstimate ? `、約${chore.estimatedMinutes}分` : ''}`)]}>{row}</Button>;
    return <VStack key={chore.id} alignment="leading" spacing={0} modifiers={[column]}>
      {separated ? <HStack spacing={0}>
        <Spacer minLength={25} modifiers={[frame({ width: 25 })]} />
        <Rectangle modifiers={[foregroundStyle(divider), frame({ height: 1 }), accessibilityHidden(true)]} />
      </HStack> : null}
      {control}
    </VStack>;
  };

  return (
    <VStack alignment="leading" spacing={4} modifiers={[containerBackground(surface, 'widget'), openApp, column,
      frame({ maxHeight: 1000, alignment: 'topLeading' })]}>
      <Link destination={homeURL} modifiers={[buttonStyle('plain')]}>
        {summary ? <VStack alignment="leading" spacing={3} modifiers={[...panel, contentShape(shapes.rectangle())]}>
          {header}
          {progress !== undefined ? <ProgressView value={progress} modifiers={[
            progressViewStyle('linear'), tint(accent), frame({ maxWidth: 1000, minHeight: 3, maxHeight: 3 }),
            accessibilityLabel(`今日の家事、${total}件中${done}件完了`),
          ]} /> : null}
        </VStack> : header}
      </Link>
      {complete ? <HStack alignment="center" spacing={8} modifiers={[padding({ top: 9 })]}>
        {check(true)}
        <Text modifiers={[font({ size: 14, weight: 'semibold' }), foregroundStyle(success)]}>すべて完了</Text>
      </HStack> : visible.length === 0 ? (
        <Text modifiers={[font({ size: 13 }), foregroundStyle(muted), padding({ top: 7 })]}>
          {countLabel || (!locked && !stale && pendingCount === undefined && props.remainingCount > 0) ? '続きはアプリで確認' : emptyLabel}
        </Text>
      ) : twoColumns ? (
        <VStack alignment="leading" spacing={0} modifiers={[column]}>
          <HStack spacing={14} modifiers={[column]}>
            {renderChore(visible[0], false)}
            {renderChore(visible[1], false)}
          </HStack>
          <HStack spacing={14} modifiers={[column]}>
            {renderChore(visible[2], true)}
            {visible[3] ? renderChore(visible[3], true) : <Spacer minLength={0} modifiers={[column]} />}
          </HStack>
        </VStack>
      ) : <VStack alignment="leading" spacing={0} modifiers={[column]}>
        {visible.map((chore, index) => renderChore(chore, index > 0))}
      </VStack>}
      {visible.length < 2 ? <Spacer minLength={0} /> : null}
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
