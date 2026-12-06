import type { SQLiteDatabase } from 'expo-sqlite';
import { withPlannerDatabaseOperation } from '../storage/repository.ts';
import { withIsolatedSqliteTransaction } from '../storage/isolated-transaction.ts';
import { sharedRepositoryAdapter } from '../storage/shared-repository-adapter.ts';
import { iCloudCalendars } from './eligible-calendars.ts';
import type { AppleControl } from './types';
export async function hasAppleLinks(tx: SQLiteDatabase) {
  return Boolean(await tx.getFirstAsync("SELECT 1 FROM sqlite_master WHERE type='table' AND name='calendar_apple_links'"));
}
export const emptyControl = (owner: string): AppleControl => ({
  owner,
  generation: 0,
  selected: [],
  target: null,
  history: 0,
  calendarIndex: 0,
  offset: 0,
  recentAt: 0,
});
export async function readAppleControl(tx: SQLiteDatabase, owner: string) {
  if (!(await hasAppleLinks(tx))) return emptyControl(owner);
  return loadAppleControl(tx, owner);
}
async function loadAppleControl(tx: SQLiteDatabase, owner: string) {
  const row = await tx.getFirstAsync<{ value: string }>('SELECT value FROM calendar_apple_control WHERE owner=?', owner);
  if (!row) return emptyControl(owner);
  const control = JSON.parse(row.value) as AppleControl;
  const selected = iCloudCalendars(control.selected);
  if (selected.length === control.selected.length) return control;
  // Restart paging for the shortened calendar list. All imported events and links stay in place.
  return {
    ...emptyControl(owner),
    generation: control.generation,
    selected,
    target: selected.some((c) => c.id === control.target && c.writable) ? control.target : null,
  };
}
export async function appleExportScope(tx: SQLiteDatabase, owner: string | null | undefined) {
  if (!(await hasAppleLinks(tx))) return { tracksEvents: false, ownsNewEvents: false };
  const control = await loadAppleControl(tx, owner ?? 'local');
  return { tracksEvents: true, ownsNewEvents: Boolean(control.target && control.selected.some(calendar => calendar.id === control.target && calendar.writable)) };
}
export async function writeAppleControl(tx: SQLiteDatabase, value: AppleControl) {
  await tx.runAsync(
    'INSERT INTO calendar_apple_control(owner,value) VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET value=excluded.value',
    value.owner,
    JSON.stringify(value)
  );
}
export function appleTransaction<T>(db: SQLiteDatabase, work: (tx: SQLiteDatabase) => Promise<T>) {
  return withPlannerDatabaseOperation(db, async () => {
    if (sharedRepositoryAdapter(db) || !(await db.getFirstAsync("SELECT 1 FROM households WHERE id='local-household'")))
      throw Error('個人の予定を開いてください。');
    return withIsolatedSqliteTransaction(db, work);
  });
}
export async function initializeAppleTables(tx: SQLiteDatabase) {
  await tx.execAsync(`CREATE TABLE IF NOT EXISTS calendar_apple_control(owner TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS calendar_apple_links(
      event_id TEXT NOT NULL, anchor TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL, source TEXT NOT NULL, calendar TEXT NOT NULL,
      item TEXT NOT NULL DEFAULT '', external TEXT NOT NULL DEFAULT '', marker TEXT NOT NULL DEFAULT '',
      origin TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, version TEXT NOT NULL DEFAULT '', base TEXT NOT NULL DEFAULT '',
      writable INTEGER NOT NULL DEFAULT 0, issue TEXT NOT NULL DEFAULT '', pending TEXT NOT NULL DEFAULT '', expanded INTEGER NOT NULL DEFAULT 0, span TEXT,
      PRIMARY KEY(event_id,anchor));
    CREATE INDEX IF NOT EXISTS calendar_apple_item ON calendar_apple_links(owner,source,calendar,item,anchor);
    CREATE INDEX IF NOT EXISTS calendar_apple_external ON calendar_apple_links(owner,source,calendar,external,anchor);
    CREATE UNIQUE INDEX IF NOT EXISTS calendar_apple_marker ON calendar_apple_links(marker) WHERE marker<>'' AND anchor='';
  `);
}
