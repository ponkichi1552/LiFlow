import type { CalendarWidgetProps } from '@/features/widgets/calendar-widget-snapshot';

export default {
  updateTimeline(_entries: { date: Date; props: CalendarWidgetProps }[]) {},
  updateSnapshot(_props: CalendarWidgetProps) {},
};
