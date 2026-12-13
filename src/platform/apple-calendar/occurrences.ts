import type { SQLiteDatabase } from 'expo-sqlite';
import type { LocalDate } from '../../domain/shared/types';
import { validateEventDraft, type EventDraft } from '../../domain/calendar/events.ts';
import { calendarOccurrenceAt } from '../../features/calendar/google-instance.ts';
import { googleEventBody } from '../../features/calendar/google-event-mapping.ts';
import { googleImportedEvent } from '../../features/calendar/google-event-import.ts';
import { appleOwned } from './owned-fields.ts';
import type { AppleCalendarGateway, AppleControl, AppleLink } from './types';

type Transact = <T>(work: (tx: SQLiteDatabase) => Promise<T>) => Promise<T>;
type Slot = AppleLink & {
  slot: LocalDate;
  remote_date: LocalDate | null;
  definition_json: string;
  override_json: string | null;
  exception_revision: number;
  series_revision: number;
};
const normalized = (v: EventDraft | null) => appleOwned(v, true);
export async function exportAppleOccurrences(
  c: AppleControl,
  gateway: AppleCalendarGateway,
  transact: Transact,
  guard: () => Promise<void>
) {
  const slots = await transact((tx) =>
    tx.getAllAsync<Slot>(
      `WITH slots AS (
      SELECT x.event_id,x.anchor_date AS slot FROM calendar_event_exceptions x
      UNION SELECT l.event_id,l.anchor AS slot FROM calendar_apple_links l WHERE l.anchor<>''
    ) SELECT p.*,slots.slot,e.definition_json,e.revision AS series_revision,x.override_json,
      COALESCE(x.revision,-e.revision) AS exception_revision,json_extract(a.span,'$.startDate') AS remote_date
    FROM slots JOIN calendar_apple_links p ON p.event_id=slots.event_id AND p.anchor=''
    JOIN calendar_events e ON e.id=p.event_id
    LEFT JOIN calendar_event_exceptions x ON x.event_id=slots.event_id AND x.anchor_date=slots.slot
    LEFT JOIN calendar_apple_links a ON a.event_id=slots.event_id AND a.anchor=slots.slot
    WHERE e.deleted=0 AND p.owner=? AND p.item<>'' AND p.writable=1 AND p.issue='' AND p.pending=''
      AND EXISTS (SELECT 1 FROM json_each(?) s WHERE json_extract(s.value,'$.id')=p.calendar AND json_extract(s.value,'$.source')=p.source)
      AND (a.event_id IS NULL OR (a.writable=1 AND a.issue='' AND a.pending='' AND a.revision<>COALESCE(x.revision,-e.revision)))
    ORDER BY p.event_id,slots.slot LIMIT 12`,
      c.owner,
      JSON.stringify(c.selected)
    )
  );
  for (const slot of slots) {
    const link = await transact((tx) =>
      tx.getFirstAsync<AppleLink>('SELECT * FROM calendar_apple_links WHERE event_id=? AND anchor=?', slot.event_id, slot.slot)
    );
    const series = validateEventDraft(JSON.parse(slot.definition_json));
    const inherited = calendarOccurrenceAt(series, slot.event_id, slot.slot);
    const value =
      slot.exception_revision < 0 ? inherited : slot.override_json ? validateEventDraft(JSON.parse(slot.override_json)) : null;
    // EventKit checks the original date and this second window for a moved occurrence.
    const basis = slot.remote_date ?? value?.startDate ?? inherited?.startDate;
    const expected = basis ? Date.parse(basis + 'T12:00:00Z') : 0;
    const actual = await gateway.resolveOccurrence(slot.source, slot.calendar, slot.item, slot.external, slot.slot, expected);
    const known = link?.base ?? normalized(inherited);
    const desired = normalized(value);
    const existing = actual && googleImportedEvent({ ...actual.body, id: actual.item }, series.categoryId, actual.zone, true);
    const observed = normalized(existing);
    const issue = !actual
      ? 'Apple側の今回の予定を確認してください。'
      : observed !== known && observed !== desired
        ? '今回の予定が両方で変更されました。'
        : '';
    const act = !issue && desired !== observed;
    const current = await transact(async (tx) => {
      const revision = await tx.getFirstAsync<{ r: number }>(
        `SELECT COALESCE(x.revision,-e.revision) AS r FROM calendar_events e
        LEFT JOIN calendar_event_exceptions x ON x.event_id=e.id AND x.anchor_date=?
        WHERE e.id=? AND e.revision=? AND e.deleted=0`,
        slot.slot,
        slot.event_id,
        slot.series_revision
      );
      if (revision?.r !== slot.exception_revision) return false;
      await tx.runAsync(
        `INSERT INTO calendar_apple_links(event_id,anchor,owner,source,calendar,item,external,origin,revision,version,base,writable,issue,pending) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(event_id,anchor) DO UPDATE SET issue=excluded.issue,pending=excluded.pending,revision=excluded.revision,
          version=excluded.version,base=excluded.base,external=excluded.external`,
        slot.event_id,
        slot.slot,
        c.owner,
        slot.source,
        slot.calendar,
        slot.item,
        actual?.external ?? link?.external ?? slot.external,
        slot.origin,
        act ? (link?.revision ?? 0) : slot.exception_revision,
        actual?.version ?? '',
        act || issue ? known : desired,
        Number(actual?.writable ?? false),
        issue,
        act ? desired : ''
      );
      return act;
    });
    if (!current || !actual) continue;
    try {
      await guard();
      const saved = await gateway.writeOccurrence(
        slot.source,
        slot.calendar,
        slot.item,
        slot.external,
        slot.slot,
        expected,
        actual.version,
        value ? JSON.stringify(googleEventBody(value, true)) : ''
      );
      await transact((tx) =>
        tx.runAsync(
          "UPDATE calendar_apple_links SET revision=?,base=?,version=?,external=?,span=?,pending='',issue='' WHERE event_id=? AND anchor=? AND pending=?",
          slot.exception_revision,
          desired,
          'removed' in saved ? actual.version : saved.version,
          'removed' in saved ? actual.external : saved.external,
          value && value.startDate !== slot.slot ? JSON.stringify({ startDate: value.startDate }) : null,
          slot.event_id,
          slot.slot,
          desired
        )
      );
    } catch {
      await transact((tx) =>
        tx.runAsync(
          "UPDATE calendar_apple_links SET issue='Apple側の今回の予定を確認してください。' WHERE event_id=? AND anchor=? AND pending=?",
          slot.event_id,
          slot.slot,
          desired
        )
      );
    }
  }
  return slots.length === 12;
}
