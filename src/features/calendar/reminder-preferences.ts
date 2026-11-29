import type { LocalDate } from '../../domain/shared/types';
import { sharedDocumentDigest } from '../sharing/crypto.ts';
export const CALENDAR_REMINDER_MINUTES = [0, 10, 60, 1440] as const;
export const MAX_CALENDAR_REMINDER_MINUTES = 30 * 1440;
export interface CalendarReminderRule { scope: string; eventId: string; anchorDate: LocalDate | null; minutes: number | null }
export interface CalendarReminderSettings { enabled: boolean; defaultMinutes: number | null; rules: CalendarReminderRule[] }
export const EMPTY_CALENDAR_REMINDERS: CalendarReminderSettings = { enabled: false, defaultMinutes: null, rules: [] };
export function calendarReminderScope(userId?: string | null, groupId?: string) {
  if (!groupId) return 'personal';
  if (!userId) throw new Error('通知を設定するアカウントを確認してください。');
  return `group:${sharedDocumentDigest([userId, groupId])}`;
}
export function checkedReminderMinutes(value: unknown): number | null {
  if (value === null || typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_CALENDAR_REMINDER_MINUTES) return value;
  throw new Error('通知のタイミングを選び直してください。');
}
export function calendarReminderDuration(minutes: number) {
  if (minutes % 1440 === 0) return `${minutes / 1440}日`;
  if (minutes % 60 === 0) return `${minutes / 60}時間`;
  return `${minutes}分`;
}
export function calendarReminderLabel(minutes: number | null) {
  if (minutes === null) return '通知なし';
  if (minutes === 0) return '開始時';
  if (minutes === 1440) return '前日';
  return `${calendarReminderDuration(minutes)}前`;
}
export function calendarReminderChoices(current: number | null) {
  const values: (number | null)[] = [null, ...CALENDAR_REMINDER_MINUTES];
  if (!values.includes(current)) values.push(current);
  return values;
}
export function calendarReminderMinutes(settings: CalendarReminderSettings, scope: string, eventId: string | null, anchorDate: LocalDate | null): number | null {
  if (!eventId) return settings.defaultMinutes ?? null;
  const own = settings.rules.filter(row => row.scope === scope && row.eventId === eventId);
  return (anchorDate ? own.find(row => row.anchorDate === anchorDate) : undefined)?.minutes ??
    (anchorDate && own.some(row => row.anchorDate === anchorDate && row.minutes === null) ? null : own.find(row => !row.anchorDate)?.minutes ?? null);
}
