import {
  subscriptionAccessDeadline,
  subscriptionRequired,
  subscriptionSnapshot,
} from '@/platform/subscription/runtime';
import type { CalendarWidgetProps } from '@/features/widgets/calendar-widget-snapshot';
import TodayCalendarWidget from './TodayCalendarWidget';

let signature: string | undefined;
let generation = 0;
let writes = Promise.resolve();

function writeInOrder(write: () => Promise<void>) {
  const pending = writes.then(write);
  writes = pending.catch(() => {
    // Native storage may have changed before reporting an error.
    signature = undefined;
  });
  return pending;
}

export async function publishCalendarWidget(
  build: (accessUntil?: number) => { date: Date; props: CalendarWidgetProps }[],
  isCurrent: () => boolean,
) {
  const request = ++generation;
  const account = subscriptionRequired ? subscriptionSnapshot() : undefined;
  const accessUntil = subscriptionRequired ? await subscriptionAccessDeadline() : undefined;
  return writeInOrder(async () => {
    if (!isCurrent() || request !== generation || account && subscriptionSnapshot() !== account
      || accessUntil !== undefined && !(Date.now() < accessUntil)) return;
    const [first, ...later] = build(accessUntil);
    const next = JSON.stringify([account?.userId, first.props, later]);
    if (next === signature) return;
    await TodayCalendarWidget.updateTimeline([first, ...later]);
    signature = next;
  });
}

export async function lockCalendarWidget() {
  if (subscriptionSnapshot().phase === 'active') return;
  ++generation;
  return writeInOrder(async () => {
    if (subscriptionSnapshot().phase === 'active') return;
    await TodayCalendarWidget.updateSnapshot({ rows: [], remaining: 0, nextRemaining: 0, accessUntil: 0 });
    signature = undefined;
  });
}
