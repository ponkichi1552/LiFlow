import { iCloudCalendars, listICloudCalendars } from './eligible-calendars.ts';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { AppleCalendar, AppleCalendarGateway, AppleEvent } from './types';
import type { SharedCalendarExportItem } from '../storage/sharing-v2-calendar-export';
import { googleOwnedFields } from '../../features/calendar/google-owned-fields.ts';
import { calendarOccurrenceAt } from '../../features/calendar/google-instance.ts';
import { googleEventBody } from '../../features/calendar/google-event-mapping.ts';
import { sharedContentDigest } from '../../features/sharing/content-digest.ts';
type Connection = { generation: number; target: AppleCalendar | null };
type SharedLink = {
  source_id: string;
  item: string;
  external: string;
  version: string;
  marker: string;
  revision: string;
  pending: string;
  removed: number;
};
interface SharedInputs {
  owner: string;
  group: string;
  assertAccess(): Promise<void>;
  readItems(): Promise<SharedCalendarExportItem[]>;
  local<T>(work: (tx: SQLiteDatabase) => Promise<T>): Promise<T>;
}
export function createAppleSharedExport(input: SharedInputs, native: AppleCalendarGateway) {
  let running: Promise<void> | null = null;
  let ticket = 0;
  async function control(tx: SQLiteDatabase): Promise<Connection> {
    if (!(await tx.getFirstAsync("SELECT 1 FROM sqlite_master WHERE type='table' AND name='apple_group_target'")))
      return { generation: 0, target: null };
    const row = await tx.getFirstAsync<{ value: string }>('SELECT value FROM apple_group_target WHERE singleton=1');
    if (!row) return { generation: 0, target: null };
    const saved: Connection = JSON.parse(row.value);
    if (saved.target && !iCloudCalendars([saved.target]).length) return { ...saved, target: null };
    return saved;
  }
  async function configure(target: AppleCalendar | null) {
    const current = ++ticket;
    await input.assertAccess();
    const chosen =
      target && (await listICloudCalendars(native)).find((c) => c.id === target.id && c.source === target.source && c.writable);
    if (target && !chosen) throw Error('共有予定の書き出し先を確認してください。');
    await input.assertAccess();
    await input.local(async (tx) => {
      if (current !== ticket) throw Error('接続先が変わりました。');
      await tx.execAsync(`CREATE TABLE IF NOT EXISTS apple_group_target(singleton INTEGER PRIMARY KEY CHECK(singleton=1),value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS apple_group_links(source TEXT NOT NULL,calendar TEXT NOT NULL,source_id TEXT NOT NULL,item TEXT NOT NULL DEFAULT '',
        external TEXT NOT NULL DEFAULT '',version TEXT NOT NULL DEFAULT '',marker TEXT NOT NULL,revision TEXT NOT NULL DEFAULT '',pending TEXT NOT NULL DEFAULT '',removed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(source,calendar,source_id));`);
      const previous = await control(tx);
      await tx.runAsync(
        'INSERT INTO apple_group_target(singleton,value) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET value=excluded.value',
        JSON.stringify({ target: chosen ?? null, generation: previous.generation + 1 })
      );
    });
  }
  async function sync() {
    const initial = await input.local(control);
    const target = initial.target,
      current = ticket;
    if (!target) return;
    const guard = async () => {
      await input.assertAccess();
      if (ticket !== current || (await input.local(control)).generation !== initial.generation)
        throw Error('共有予定の接続先が変わりました。');
    };
    await guard();
    const available = await listICloudCalendars(native);
    if (!available.some((c) => c.source === target.source && c.id === target.id && c.writable)) return;
    const items = await input.readItems();
    const links = await input.local((tx) =>
      tx.getAllAsync<SharedLink>('SELECT * FROM apple_group_links WHERE source=? AND calendar=?', target.source, target.id)
    );
    const mapped = new Map(links.map((v) => [v.source_id, v]));
    for (const row of items) {
      if (row.blocked) continue;
      const link = mapped.get(row.sourceId);
      if (link?.revision === row.revision || (!row.value && !link && !row.parentId)) continue;
      const parent = row.parentId ? mapped.get(row.parentId) : null;
      if (row.parentId && (!parent?.item || parent.pending || parent.removed)) continue;
      const marker =
        link?.marker ??
        's-' + sharedContentDigest(['shared', input.owner, input.group, target.source, target.id, row.sourceId]);
      const original =
        row.reset && row.value && row.parentId && row.anchorDate
          ? calendarOccurrenceAt(row.value, row.parentId, row.anchorDate)
          : row.value;
      const value = original && googleEventBody(original, Boolean(row.parentId));
      if (row.value && !value) continue;
      const expected = Date.parse((original?.startDate ?? row.anchorDate ?? '1970-01-01') + 'T12:00:00Z');
      let actual: AppleEvent | null = null;
      await guard();
      if (parent && row.anchorDate)
        actual = await native.resolveOccurrence(
          target.source,
          target.id,
          parent.item,
          parent.external,
          row.anchorDate,
          expected
        );
      else if (link?.item && !link.removed) actual = await native.resolve(target.source, target.id, link.item, link.external);
      if (
        (!actual && (parent || (link?.item && !link.removed))) ||
        (actual &&
          (actual.source !== target.source ||
            actual.calendar !== target.id ||
            !actual.writable ||
            actual.cancelled ||
            actual.marker !== (parent?.marker ?? marker)))
      )
        continue;
      if (link?.pending) {
        // A lost create callback never starts another create. Marker recovery below
        // checks the previously submitted date, source and selected calendar.
        if (!row.value || row.parentId || !link.pending.startsWith('{')) continue;
        const intent = JSON.parse(link.pending) as { from: number; revision: string; fields: string };
        let offset = 0;
        do {
          await guard();
          const page = await native.readPage(
            target.source,
            target.id,
            intent.from - 2 * 86400000,
            intent.from + 3 * 86400000,
            offset
          );
          const match = page.events.find(
            (e) => e.marker === marker && e.source === target.source && e.calendar === target.id && !e.anchor
          );
          if (match && googleOwnedFields({ ...match.body, transparency: 'opaque' }) === intent.fields) {
            await input.local((tx) =>
              tx.runAsync(
                "UPDATE apple_group_links SET item=?,external=?,version=?,revision=?,pending='' WHERE source=? AND calendar=? AND source_id=? AND pending=?",
                match.item,
                match.external,
                match.version,
                intent.revision,
                target.source,
                target.id,
                row.sourceId,
                link.pending
              )
            );
            break;
          }
          if (page.next <= offset) break;
          offset = page.next;
        } while (offset < 4096);
        continue;
      }
      const intent = JSON.stringify({
        from: expected,
        revision: row.revision,
        fields: value ? googleOwnedFields({ ...value, transparency: 'opaque' }) : 'deleted',
      });
      await input.local((tx) =>
        tx.runAsync(
          `INSERT INTO apple_group_links(source,calendar,source_id,marker,pending) VALUES(?,?,?,?,?)
        ON CONFLICT(source,calendar,source_id) DO UPDATE SET pending=excluded.pending`,
          target.source,
          target.id,
          row.sourceId,
          marker,
          intent
        )
      );
      await guard();
      const encoded = value ? JSON.stringify(value) : '';
      const saved =
        parent && row.anchorDate && actual
          ? await native.writeOccurrence(
              target.source,
              target.id,
              parent.item,
              parent.external,
              row.anchorDate,
              expected,
              actual.version,
              encoded
            )
          : await native.writeEvent(
              target.source,
              target.id,
              actual?.item ?? '',
              actual?.external ?? '',
              actual?.version ?? '',
              marker,
              encoded
            );
      await guard();
      const stored = {
        source_id: row.sourceId,
        item: 'removed' in saved ? (link?.item ?? '') : saved.item,
        external: 'removed' in saved ? (link?.external ?? '') : saved.external,
        version: 'removed' in saved ? '' : saved.version,
        revision: row.revision,
        marker,
        pending: '',
        removed: Number('removed' in saved),
      };
      await input.local((tx) =>
        tx.runAsync(
          "UPDATE apple_group_links SET item=?,external=?,version=?,revision=?,pending='',removed=? WHERE source=? AND calendar=? AND source_id=? AND pending=?",
          stored.item,
          stored.external,
          stored.version,
          stored.revision,
          stored.removed,
          target.source,
          target.id,
          row.sourceId,
          intent
        )
      );
      mapped.set(row.sourceId, stored);
    }
  }
  return {
    readControl: () => input.local(control),
    configure,
    sync() {
      running ??= sync().finally(() => {
        running = null;
      });
      return running;
    },
  };
}
