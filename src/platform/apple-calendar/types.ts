import type { GoogleCalendarEvent } from '../google-calendar/calendar-api';
export interface AppleCalendar { id: string; source: string; sourceName: string; name: string; writable: boolean }
export interface AppleEvent {
  item: string; external: string; source: string; calendar: string; version: string; marker: string; zone: string;
  body: Omit<GoogleCalendarEvent, 'id'>; cancelled: boolean; writable: boolean; parent?: string; anchor?: string;
}
export interface AppleCalendarGateway {
  requestAccess(): Promise<boolean>;
  listCalendars(): Promise<AppleCalendar[]>;
  readPage(source: string, calendar: string, from: number, to: number, offset: number): Promise<{ events: AppleEvent[]; next: number }>;
  resolve(source: string, calendar: string, item: string, external: string): Promise<AppleEvent | null>;
  resolveOccurrence(source: string, calendar: string, item: string, external: string, anchor: string, expected: number): Promise<AppleEvent | null>;
  writeOccurrence(source: string, calendar: string, item: string, external: string, anchor: string, expected: number, version: string, body: string): Promise<AppleEvent | {removed:true}>;
  writeEvent(source: string, calendar: string, item: string, external: string, version: string, marker: string, body: string): Promise<AppleEvent | { removed: true }>;
  addListener(name: 'onStoreChange', work: () => void): { remove(): void };
}
export interface AppleControl {
  owner: string; generation: number; selected: AppleCalendar[]; target: string | null;
  auditCursor?: string;
  history: number; calendarIndex: number; offset: number; recentAt: number; // milliseconds since the Unix epoch
}
export interface AppleLink {
  event_id: string; owner: string; source: string; calendar: string; item: string; external: string; marker: string;
  origin: 'local' | 'apple'; revision: number; version: string; base: string; writable: number;
  issue: string; pending: string; anchor: string;
}
