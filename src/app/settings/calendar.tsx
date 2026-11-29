import { router } from 'expo-router';
import { Page } from '@/components/planner-ui';
import { SettingsHeader } from '@/components/settings-header';
import { CalendarCategorySettings } from '@/features/calendar/calendar-category-settings';
import { CalendarNotificationSettings } from '@/features/calendar/calendar-notification-settings';
import { CalendarTitlePreference } from '@/features/calendar/calendar-title-preference';
import { backOrReplace } from '@/features/settings/settings-back';
import { usePlannerData } from '@/hooks/use-planner-data';

export default function CalendarSettingsScreen() {
  const { database } = usePlannerData({ personal: true });
  return <Page keyboardAware header={<SettingsHeader title="カレンダー" onBack={() => backOrReplace(router, '/settings')} />} contentStyle={{ gap: 12 }}>
    <CalendarCategorySettings database={database} />
    <CalendarTitlePreference />
    <CalendarNotificationSettings database={database} />
  </Page>;
}
