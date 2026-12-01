import type { CalendarWidgetProps } from '@/features/widgets/calendar-widget-snapshot';

export async function publishCalendarWidget(
  _build: (accessUntil?: number) => { date: Date; props: CalendarWidgetProps }[],
  _isCurrent: () => boolean,
) {}

export async function lockCalendarWidget() {}
