import { useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import { usePlannerData } from '@/hooks/use-planner-data';
import { addDays } from '../../domain/scheduling/local-date';
import { pinnedClockAt } from '../../domain/scheduling/zoned-clock';
import { localCalendarIntervals } from '../calendar/local-availability';
import { useLocalCalendar } from '../calendar/use-local-calendar';
import { mealPlan } from './recommendations';

const fixtureNow = Date.parse('2026-12-07T18:00:00+09:00');
const fixtureBusy = [
  { start: Date.parse('2026-12-07T18:35:00+09:00'), end: Date.parse('2026-12-07T21:00:00+09:00') },
  { start: Date.parse('2026-12-08T17:30:00+09:00'), end: Date.parse('2026-12-08T20:45:00+09:00') },
];
const fixtureTimeZone = 'Asia/Tokyo';

export function useMealPlan(preview: boolean) {
  const [now, setNow] = useState(Date.now);
  const { database } = usePlannerData({ personal: true });
  const calendar = useLocalCalendar(preview ? undefined : database, true);
  const timeZone = preview ? fixtureTimeZone : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const date = pinnedClockAt(preview ? fixtureNow : now, timeZone).date;
  const { events, exceptions } = calendar.snapshot;
  const coverageKnown = Boolean(database && !calendar.loading && !calendar.error && !calendar.historyLimited);
  const busy = useMemo(() => {
    if (preview) return fixtureBusy;
    if (!coverageKnown) return undefined;
    return localCalendarIntervals(events, exceptions, date, addDays(date, 1), timeZone);
  }, [coverageKnown, date, events, exceptions, preview, timeZone]);
  useEffect(() => {
    if (preview) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') setNow(Date.now());
    });
    return () => { clearInterval(timer); subscription.remove(); };
  }, [preview]);
  return useMemo(() => mealPlan(preview ? fixtureNow : now, timeZone, busy), [preview, now, timeZone, busy]);
}
