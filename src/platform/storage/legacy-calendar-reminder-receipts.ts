import type { SQLiteDatabase } from 'expo-sqlite';
import type { LocalDate } from '../../domain/shared/types';

const table = 'calendar_legacy_submitted_reminders';
export interface LegacyCalendarReminder {
  intent_id: string; digest: string; group_id: string; owner_scope: string; projected_id: string | null;
  scope: 'one' | 'series' | 'future'; anchor_date: LocalDate | null; basis_json: string | null; minutes_json: string | null;
}

/** Schema 36 drops the editor drafts. Retain only references needed to check previously submitted reminder work. */
export async function preserveSubmittedCalendarReminders(tx: SQLiteDatabase) {
  if (!await tx.getFirstAsync("SELECT 1 FROM sqlite_master WHERE type='table' AND name='calendar_drafts'")) return;
  const rows = await tx.getAllAsync<LegacyCalendarReminder>(`SELECT json_extract(draft_json,'$.submission.id') intent_id,
    json_extract(draft_json,'$.submission.digest') digest, json_extract(draft_json,'$.groupId') group_id,
    json_extract(draft_json,'$.ownerScope') owner_scope, json_extract(draft_json,'$.eventId') projected_id,
    json_extract(draft_json,'$.scope') scope, json_extract(draft_json,'$.anchorDate') anchor_date,
    json_extract(draft_json,'$.basisRevision') basis_json, draft_json->'$.reminderMinutes' minutes_json
    FROM calendar_drafts WHERE slot GLOB 'owned:*' AND CASE WHEN json_valid(draft_json) THEN
      json_extract(draft_json,'$.audience')='group' AND json_type(draft_json,'$.submission.id')='text' END`);
  for (const row of rows) {
    if (!/^calendar-intent\.[A-Za-z0-9.-]{1,100}$/u.test(row.intent_id) || !/^[a-f0-9]{64}$/u.test(row.digest)
      || !/^group:[a-f0-9]{64}$/u.test(row.owner_scope) || !/^[A-Za-z0-9._-]{1,192}$/u.test(row.group_id)
      || row.projected_id !== null && !/^group\.[a-f0-9]{64}$/u.test(row.projected_id)
      || !['one', 'series', 'future'].includes(row.scope) || row.anchor_date !== null && !/^\d{4}-\d{2}-\d{2}$/u.test(row.anchor_date)
      || row.minutes_json !== null && !/^(null|\d{1,5})$/u.test(row.minutes_json)) continue;
    // The historical basis is a JSON string, so explicitly whitelist IDs instead of copying it.
    let basis: { series?: string[]; exceptions?: Record<string, string[]> } = {};
    try { if (row.basis_json) basis = JSON.parse(row.basis_json); } catch { continue; }
    const ids = (value: unknown): value is string[] => Array.isArray(value) && value.every(id => typeof id === 'string' && /^[A-Za-z0-9._-]{1,192}$/u.test(id));
    if (row.projected_id && (!basis || !ids(basis.series) || !basis.series.length || !basis.exceptions
      || !Object.entries(basis.exceptions).every(([date, heads]) => /^\d{4}-\d{2}-\d{2}$/u.test(date) && ids(heads)))) continue;
    if (!row.projected_id && row.minutes_json === null) continue;
    await tx.execAsync(`CREATE TABLE IF NOT EXISTS ${table}(intent_id TEXT PRIMARY KEY,digest TEXT NOT NULL,group_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,projected_id TEXT,scope TEXT NOT NULL,anchor_date TEXT,basis_json TEXT,minutes_json TEXT)`);
    await tx.runAsync(`INSERT OR IGNORE INTO ${table} VALUES(?,?,?,?,?,?,?,?,?)`, row.intent_id, row.digest, row.group_id, row.owner_scope,
      row.projected_id, row.scope, row.anchor_date, row.projected_id ? JSON.stringify({ series: basis.series, exceptions: basis.exceptions }) : null, row.minutes_json);
  }
}

export async function readLegacyReminderReceipts(db: SQLiteDatabase, ownerScope: string, groupId: string) {
  if (!await db.getFirstAsync('SELECT 1 FROM sqlite_master WHERE type=? AND name=?', 'table', table)) return [];
  return db.getAllAsync<LegacyCalendarReminder>(`SELECT * FROM ${table} WHERE owner_scope=? AND group_id=? ORDER BY rowid`, ownerScope, groupId);
}
export async function releaseLegacyReminderReceipt(db: SQLiteDatabase, row: LegacyCalendarReminder) {
  await db.runAsync(`DELETE FROM ${table} WHERE owner_scope=? AND intent_id=? AND digest=?`, row.owner_scope, row.intent_id, row.digest);
}
