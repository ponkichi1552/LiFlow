import { newEventDraft } from '../../../domain/calendar/events';
import type { GoogleCalendarConflict } from '../../calendar/google-conflict-comparison';

export const reviewGoogleCalendarConflict: GoogleCalendarConflict = {
  eventId: 'review-event', calendarId: 'review-calendar', googleId: 'review-google', version: 'review',
  connection: { subject: 'review', generation: 1 },
  local: { ...newEventDraft('2026-12-30', 'Asia/Tokyo', false), title: '図書館で読書会', startMinute: 660, endMinute: 720 },
  remote: { id: 'review-google', summary: '図書館で読書会',
    start: { dateTime: '2026-12-30T09:00:00+09:00', timeZone: 'Asia/Tokyo' },
    end: { dateTime: '2026-12-30T10:00:00+09:00', timeZone: 'Asia/Tokyo' } },
  canKeepLocal: true,
};
