import { router } from 'expo-router';
import { Page } from '@/components/planner-ui';
import { SettingsGroup } from '@/components/settings-controls';
import { SettingsHeader } from '@/components/settings-header';
import { CalendarCategorySettings } from '@/features/calendar/calendar-category-settings';
import { CalendarNotificationSettings } from '@/features/calendar/calendar-notification-settings';
import { CalendarTitlePreference } from '@/features/calendar/calendar-title-preference';
import { backOrReplace } from '@/features/settings/settings-back';
import { usePlannerData } from '@/hooks/use-planner-data';

export default function CalendarSettingsScreen() {
  const { database } = usePlannerData({ personal: true });
  const back = () => backOrReplace(router, '/settings');
  return <Page keyboardAware onEdgeBack={back} header={<SettingsHeader title="カレンダー" onBack={back} />} contentStyle={{ gap: 8 }}>
    <CalendarTitlePreference />
    <SettingsGroup title="通知"><CalendarNotificationSettings database={database} /></SettingsGroup>
    <CalendarCategorySettings database={database} />
  </Page>;
}
