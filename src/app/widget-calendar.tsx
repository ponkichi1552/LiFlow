import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import type { LocalDate } from '../domain/shared/types';
import { localDateFromDate, parseLocalDate } from '../domain/scheduling/local-date';

export default function WidgetCalendarRoute() {
  const { date } = useLocalSearchParams<{ date?: string }>();
  useEffect(() => {
    const now = new Date();
    let target = localDateFromDate(now);
    if (typeof date === 'string') {
      try { parseLocalDate(date as LocalDate); target = date as LocalDate; } catch { /* Open today if the URL has no valid date. */ }
    }
    router.replace({ pathname: '/(tabs)/explore', params: { calendarDate: target, calendarMinute: '',
      calendarJump: `widget:${now.getTime()}` } });
  }, [date]);
  return null;
}
