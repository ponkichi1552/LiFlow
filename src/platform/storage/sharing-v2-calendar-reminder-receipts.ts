import type { SQLiteDatabase } from 'expo-sqlite';
import type { LocalDate } from '../../domain/shared/types';
import type { SharedOperation } from '../../features/sharing/operations';

export interface SharedCalendarReminderIntent {
  scope: 'one' | 'series' | 'future';
  anchorDate: LocalDate | null;
  sourceId?: string;
  sourceHead?: string;
  minutes?: number | null;
}

export interface SharedCalendarReminderReceipt extends SharedCalendarReminderIntent {
  intentId: string;
  eventId: string;
  targetHead?: string;
}

const table = 'sharing_v2_local_calendar_reminders';

export async function recordCalendarReminderReceipt(tx: SQLiteDatabase, intentId: string, change: SharedCalendarReminderIntent,
  eventId: string, localOperations: readonly SharedOperation[]) {
  const target = change.sourceHead ? localOperations.findLast(op => op.payload.eventId === eventId && op.payload.scope === 'series') : undefined;
  if (change.sourceHead && !target) throw new Error('通知を適用する予定を確認できません。');
  await tx.execAsync(`CREATE TABLE IF NOT EXISTS ${table} (intent_id TEXT PRIMARY KEY NOT NULL,
    scope TEXT NOT NULL, anchor_date TEXT, source_id TEXT, source_head TEXT, target_head TEXT, minutes_json TEXT)`);
  await tx.runAsync(`INSERT INTO ${table} VALUES(?,?,?,?,?,?,?)`, intentId, change.scope, change.anchorDate,
    change.sourceId ?? null, change.sourceHead ?? null, target?.operationId ?? null, change.minutes === undefined ? null : JSON.stringify(change.minutes));
}

export async function readCalendarReminderReceipts(tx: SQLiteDatabase, userId: string, deviceId: string, intentId?: string): Promise<SharedCalendarReminderReceipt[]> {
  if (!await tx.getFirstAsync('SELECT 1 FROM sqlite_master WHERE type=? AND name=?', 'table', table)) return [];
  const rows = await tx.getAllAsync<{ intent_id: string; event_id: string; scope: SharedCalendarReminderIntent['scope']; anchor_date: LocalDate | null;
    source_id: string | null; source_head: string | null; target_head: string | null; minutes_json: string | null }>(
    `SELECT p.*,r.event_id FROM ${table} p JOIN sharing_v2_mutation_intents i ON i.intent_id=p.intent_id
     JOIN sharing_v2_calendar_intent_results r ON r.intent_id=i.intent_id WHERE i.user_id=? AND i.device_id=?
     ${intentId ? 'AND p.intent_id=?' : ''} ORDER BY p.rowid`, userId, deviceId, ...(intentId ? [intentId] : []));
  return rows.map(row => ({ intentId: row.intent_id, eventId: row.event_id, scope: row.scope, anchorDate: row.anchor_date,
    sourceId: row.source_id ?? undefined, sourceHead: row.source_head ?? undefined, targetHead: row.target_head ?? undefined,
    minutes: row.minutes_json === null ? undefined : JSON.parse(row.minutes_json) }));
}

export async function releaseCalendarReminderReceipt(tx: SQLiteDatabase, userId: string, deviceId: string, intentId: string) {
  await tx.runAsync(`DELETE FROM ${table} WHERE intent_id=? AND EXISTS (SELECT 1 FROM sharing_v2_mutation_intents
    WHERE intent_id=? AND user_id=? AND device_id=?)`, intentId, intentId, userId, deviceId);
}
