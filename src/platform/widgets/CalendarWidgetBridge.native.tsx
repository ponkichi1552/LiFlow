import { useEffect } from 'react';
import { AppState } from 'react-native';
import { usePlannerData } from '@/hooks/use-planner-data';
import { useAppAppearance } from '@/hooks/use-app-appearance';
import { waitForInitialFrame } from '@/features/planner/initial-display-gate';
import { useCalendarTitleDisplay } from '@/features/calendar/use-title-display';
import { getDeviceTimeZone } from '@/features/google-sync/calendar-availability';
import { calendarWidgetReadRange, createCalendarWidgetTimeline } from '@/features/widgets/calendar-widget-snapshot';
import { pinnedClockAt } from '@/domain/scheduling/zoned-clock';
import { readLocalCalendarDisplaySource, subscribeLocalCalendar } from '@/platform/storage/calendar-events';
import { subscribeSubscription, subscriptionRequired, subscriptionSnapshot } from '@/platform/subscription/runtime';
import { publishCalendarWidget } from './calendar-widget-output';

/** Widgets receive a projection of the persisted personal calendar. */
export function CalendarWidgetBridge() {
  const { database, snapshot } = usePlannerData({ personal: true });
  const { value: shortenTitles } = useCalendarTitleDisplay();
  const { preference } = useAppAppearance();
  const ready = snapshot?.settings.setupCompleted === true;
  const day = snapshot?.today;
  const plannerZone = snapshot?.timeZone;

  useEffect(() => {
    if (!ready) return;
    let live = true;
    let revision = 0;
    let running = false;

    const reload = async () => {
      ++revision;
      if (!live || running) return;
      running = true;
      let captured: number;
      do {
        captured = revision;
        const current = () => live && revision === captured;
        try {
          const timeZone = plannerZone ?? getDeviceTimeZone();
          const date = pinnedClockAt(new Date(), timeZone).date;
          const source = await readLocalCalendarDisplaySource(database, calendarWidgetReadRange(date));
          if (current()) {
            await publishCalendarWidget(accessUntil => createCalendarWidgetTimeline(source, new Date(), timeZone, shortenTitles, accessUntil, preference), current);
          }
        } catch {
          // A failed local read leaves the last valid entry visible until its deadline.
        }
      } while (live && captured !== revision);
      running = false;
    };
    const unsubscribe = subscribeLocalCalendar(database, change => {
      if (change === 'events' || change === 'categories' || change === 'sync') void reload();
    });
    const resume = AppState.addEventListener('change', state => {
      if (state === 'active') void reload();
    });
    let access = subscriptionSnapshot();
    const unsubscribeAccess = subscriptionRequired ? subscribeSubscription(() => {
      const previous = access;
      access = subscriptionSnapshot();
      if (access.phase === 'active' && (previous.phase !== 'active' || previous.userId !== access.userId
        || previous.entitlement?.body.validUntil !== access.entitlement?.body.validUntil)) void reload();
    }) : undefined;
    void waitForInitialFrame().then(reload);
    return () => { live = false; unsubscribe(); resume.remove(); unsubscribeAccess?.(); };
  }, [database, day, plannerZone, preference, ready, shortenTitles]);
  return null;
}
