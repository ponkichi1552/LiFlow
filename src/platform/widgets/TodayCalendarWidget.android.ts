import { requireOptionalNativeModule } from 'expo';
import type { CalendarWidgetProps } from '@/features/widgets/calendar-widget-snapshot';

const widget = requireOptionalNativeModule<{ publish(timeline: string): Promise<void> }>('LiFlowCalendarWidget');

function updateTimeline(entries: { date: Date; props: CalendarWidgetProps }[]) {
  return widget?.publish(JSON.stringify(entries.map(({ date, props }) => ({ timestamp: date.getTime(), props }))));
}

export default {
  updateTimeline,
  updateSnapshot(props: CalendarWidgetProps) {
    return updateTimeline([{ date: new Date(), props }]);
  },
};
