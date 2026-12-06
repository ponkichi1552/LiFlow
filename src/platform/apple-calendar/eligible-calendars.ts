import type { AppleCalendar, AppleCalendarGateway } from './types';

// Also applies to cached 209 selections and older native bridges that list every CalDAV account.
export function iCloudCalendars(calendars: AppleCalendar[]) {
  const candidates = calendars.filter((calendar) => calendar.sourceName.trim().toLowerCase() === 'icloud');
  return new Set(candidates.map((calendar) => calendar.source)).size === 1 ? candidates : [];
}

export async function listICloudCalendars(gateway: AppleCalendarGateway) {
  return iCloudCalendars(await gateway.listCalendars());
}
