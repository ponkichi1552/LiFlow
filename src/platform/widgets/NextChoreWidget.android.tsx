import { Button, Column, Row, Text } from '@expo/ui/jetpack-compose';
import { background, cornerRadius, fillMaxWidth, height, padding, width } from '@expo/ui/jetpack-compose/modifiers';
import { createWidget, type WidgetEnvironment } from 'expo-widgets';
import type * as React from 'react';

import type { NextChoreWidgetDisplayProps } from '@/features/widgets/contracts';

type AndroidWidgetEnvironment = WidgetEnvironment & { contentHeight?: number };
type InteractiveButtonProps = React.ComponentProps<typeof Button> & { target: string };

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
  const completed = chores.filter(chore => chore.completed);
  const checked = completed.find(chore => chore.id === props.lastWidgetCompletionId);
  const short = (environment?.contentHeight ?? 110) < 105;
  const visible = short ? pending.slice(0, 1)
    : checked && pending.length === 1 ? [pending[0], checked] : pending.slice(0, 2);
  const pendingCount = locked || stale ? 0 : props.pendingCount ?? (pending.length + (props.remainingCount ?? 0));
  const complete = chores.length > 0 && pendingCount === 0;
  const upcoming = !locked && !stale && pendingCount === 0 ? props.upcomingChore : undefined;
  const countLabel = pendingCount > 0 ? `残り${pendingCount}件` : undefined;
  const dark = environment?.colorScheme === 'dark';
  const surface = dark ? '#171C24' : '#FFFFFF';
  const ink = dark ? '#EDF2FA' : '#292C3B';
  const muted = dark ? '#A7B4C9' : '#68718B';
  const accent = dark ? '#57D4EE' : '#1176A3';
  const warning = dark ? '#FF9C9C' : '#BB4242';
  const emptyLabel = locked ? 'アプリで契約を確認' : stale ? 'アプリで更新' : '今日の家事なし';

  return (
    <Column
      verticalArrangement="top"
      horizontalAlignment="start"
      modifiers={[fillMaxWidth(), background(surface), cornerRadius(18), padding(10, short ? 4 : 10, 10, short ? 4 : 10)]}
    >
      <Row verticalAlignment="center" modifiers={[fillMaxWidth()]}>
        <Text color={ink} style={{ fontSize: 13, fontWeight: '700' }}>{upcoming?.heading ?? upcoming?.dateLabel ?? '今日の家事'}</Text>
        {countLabel ? <Text color={muted} style={{ fontSize: 10 }} modifiers={[padding(6, 0, 0, 0)]}>
          {countLabel}
        </Text> : null}
      </Row>
      {upcoming ? <Text color={ink} maxLines={short ? 1 : 2} modifiers={[padding(0, 4, 0, 0)]}
        style={{ fontSize: 12, fontWeight: '600' }}>{upcoming.name}</Text> : complete ? <Row verticalAlignment="center" modifiers={[padding(0, 7, 0, 0)]}>
        <Text color={accent} style={{ fontSize: 15, fontWeight: '700' }} modifiers={[width(19)]}>✓</Text>
        <Text color={ink} style={{ fontSize: 12, fontWeight: '600' }}>すべて完了</Text>
      </Row> : visible.length === 0 ? <Text color={muted} style={{ fontSize: 12 }} modifiers={[padding(0, 5, 0, 0)]}>
        {pendingCount > 0 ? '続きはアプリで確認' : emptyLabel}
      </Text> : null}
      {visible.map((chore) => {
        const overdue = !chore.completed && chore.entry?.status === 'overdue';
        const content = (
          <Row key={chore.id} verticalAlignment="center" modifiers={[fillMaxWidth(), height(short ? 26 : 34)]}>
            <Text color={accent} style={{ fontSize: 17, fontWeight: '600' }} modifiers={[width(20)]}>
              {chore.completed ? '☑' : '□'}
            </Text>
            <Column horizontalAlignment="start" modifiers={[fillMaxWidth()]}>
              {overdue ? <Text color={warning} style={{ fontSize: 10, fontWeight: '700' }}>期限超過</Text> : null}
              <Text color={chore.completed ? muted : ink} maxLines={short || overdue ? 1 : 2}
                style={{ fontSize: 12, fontWeight: '500' }}>
                {chore.name}
              </Text>
            </Column>
          </Row>
        );
        if (chore.completed) return content;

          return (
            <InteractiveButton
              key={chore.id}
              target={`complete:${chore.id}`}
              onClick={() => props.accessUntil !== undefined && !(Date.now() < props.accessUntil) ? ({
                chores: [], subscriptionLocked: true, remainingCount: 0, pendingCount: 0,
                pendingWidgetCompletionIds: props.pendingWidgetCompletionIds ?? [],
              }) : props.contentUntil !== undefined && Date.now() >= props.contentUntil || props.displayTimeZone !== undefined && !Number.isFinite(props.contentUntil) || props.displayTimeZone === undefined && props.displayDate !== undefined && props.displayDate !== `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}` ? ({
                chores: [], contentStale: true, remainingCount: 0, pendingCount: 0, pendingWidgetCompletionIds: props.pendingWidgetCompletionIds ?? [],
              }) : ({
                chores: (props.chores ?? []).map((item) => item.id === chore.id ? { ...item, completed: true } : item),
                lastWidgetCompletionId: chore.id,
                pendingCount: Math.max(0, pendingCount - 1),
                pendingWidgetCompletionIds: [...new Set([...(props.pendingWidgetCompletionIds ?? []), chore.id])],
              })}
            colors={{ containerColor: surface, contentColor: ink }}
            contentPadding={{ start: 0, top: 0, end: 0, bottom: 0 }}
            modifiers={[fillMaxWidth()]}
          >
            {content}
          </InteractiveButton>
        );
      })}
    </Column>
  );
}

export default createWidget('NextChoreWidget', NextChoreWidget, {
  chores: [],
  pendingWidgetCompletionIds: [],
  remainingCount: 0,
  updatedAt: '',
});
