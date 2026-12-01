import {
  subscriptionAccessDeadline,
  subscriptionRequired,
  subscriptionSnapshot,
} from '@/platform/subscription/runtime';
import type { CalendarWidgetProps } from '@/features/widgets/calendar-widget-snapshot';
import TodayCalendarWidget from './TodayCalendarWidget';

let signature: string | undefined;
let generation = 0;

export async function publishCalendarWidget(
  build: (accessUntil?: number) => { date: Date; props: CalendarWidgetProps }[],
  isCurrent: () => boolean,
) {
  const request = ++generation;
  const account = subscriptionRequired ? subscriptionSnapshot() : undefined;
  const accessUntil = subscriptionRequired ? await subscriptionAccessDeadline() : undefined;
  if (!isCurrent() || request !== generation || account && subscriptionSnapshot() !== account
    || accessUntil !== undefined && !(Date.now() < accessUntil)) return;
  const [first, ...later] = build(accessUntil);
  const next = JSON.stringify([account?.userId, first.props, later]);
  if (next === signature) return;
  await TodayCalendarWidget.updateTimeline([first, ...later]);
  if (request === generation) signature = next;
}

export async function lockCalendarWidget() {
  if (subscriptionSnapshot().phase === 'active') return;
  ++generation;
  signature = undefined;
  await TodayCalendarWidget.updateSnapshot({ rows: [], remaining: 0, nextRemaining: 0, accessUntil: 0 });
}
