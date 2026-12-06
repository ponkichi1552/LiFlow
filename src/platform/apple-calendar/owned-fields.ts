import type { EventDraft } from '../../domain/calendar/events';
import { googleEventBody } from '../../features/calendar/google-event-mapping.ts';
import { googleOwnedFields } from '../../features/calendar/google-owned-fields.ts';

/** A zone change can be meaningful even when two local clocks currently have identical UTC offsets. */
export function appleOwned(value: EventDraft | null, occurrence = false) {
  if (!value) return 'deleted';
  const body = googleEventBody(value, occurrence);
  return body
    ? JSON.stringify([googleOwnedFields({ ...body, transparency: 'opaque' }), value.allDay ? null : value.timeZone])
    : '';
}
