import { exportAppleOccurrences } from './occurrences.ts';
import type { SQLiteDatabase } from 'expo-sqlite';
import { validateEventDraft, type EventDraft } from '../../domain/calendar/events.ts';
import { googleEventBody } from '../../features/calendar/google-event-mapping.ts';
import { googleImportedEvent } from '../../features/calendar/google-event-import.ts';
import { googleOwnedFields } from '../../features/calendar/google-owned-fields.ts';
import { sharedContentDigest } from '../../features/sharing/content-digest.ts';
import { notifyAppleCalendarConnection, notifyCalendarSyncChanged, notifyCalendarSyncStatusChanged } from '../storage/calendar-events.ts';
import { changePlanningInputRevisionInside } from '../storage/planning-input-revision.ts';
import { appleTransaction, initializeAppleTables, readAppleControl, writeAppleControl } from './storage.ts';
import type { AppleCalendar, AppleCalendarGateway, AppleControl, AppleEvent, AppleLink } from './types';

const day = 86_400_000;
const sameCalendar = (a: { source: string; id: string }, b: { source: string; id: string }) => a.source === b.source && a.id === b.id;
type Stored = { id: string; revision: number; definition_json: string; deleted: number };
const selectLocal = (tx: SQLiteDatabase, id: string) => tx.getFirstAsync<Stored>('SELECT * FROM calendar_events WHERE id=?', id);
const hasGoogle = (tx: SQLiteDatabase) => tx.getFirstAsync("SELECT 1 FROM sqlite_master WHERE type='table' AND name='calendar_google_links'");
function owned(value: EventDraft | null) {
  if (!value) return 'deleted';
  const body = googleEventBody(value);
  return body ? googleOwnedFields({ ...body, transparency: 'opaque' }) : '';
}
function project(remote: AppleEvent, previous?: EventDraft) {
  if (remote.cancelled) return null;
  const draft = googleImportedEvent({ ...remote.body, id: remote.item }, previous?.categoryId ?? 'uncategorized', remote.zone, Boolean(remote.anchor));
  // LiFlow-only classifications survive a remote title or clock edit.
  return validateEventDraft({ ...draft, birthday: Boolean(previous?.birthday && draft.allDay && draft.recurrence === 'yearly' && draft.startDate === draft.endDate) });
}
function normalIssue(error: unknown) { return error instanceof Error ? error.message : 'Appleカレンダーを確認してください。'; }
export function createAppleCalendarSync(db: SQLiteDatabase, gateway: AppleCalendarGateway, owner: () => Promise<string>, now = Date.now) {
  let running: Promise<{ more: boolean }> | null = null;
  let generation = 0;
  let recentRequested = true;
  type Window = {from:number;to:number;calendarIndex:number;offset:number};
  let requests:Window[]=[];
  const completedRanges=new Map<string,number>();
  const control = async () => readAppleControl(db, await owner());
  const assertCurrent = async (tx: SQLiteDatabase, expected: AppleControl, ticket: number) => {
    if (ticket !== generation || await owner() !== expected.owner) throw Error('接続設定が変わりました。');
    const c = await readAppleControl(tx, expected.owner);
    if (c.generation !== expected.generation || !c.selected.length) throw Error('接続設定が変わりました。');
    return c;
  };
  const configure = async (chosen: AppleCalendar[], target: string | null) => {
    const account = await owner();
    ++generation;
    requests=[];completedRanges.clear();
    const available = chosen.length ? await gateway.listCalendars() : [];
    const selected = chosen.map(c => available.find(x => sameCalendar(x, c)));
    if (selected.some(c => !c) || target && !selected.some(c => c?.id === target && c.writable)) throw Error('選択したカレンダーを確認してください。');
    await appleTransaction(db, async tx => {
      if (account !== await owner()) throw Error('利用者が変わりました。');
      await initializeAppleTables(tx);
      const prior = await readAppleControl(tx, account);
      await writeAppleControl(tx, { ...prior, selected: selected as AppleCalendar[], target, generation: prior.generation+1, calendarIndex: 0, offset: 0, history: 0, recentAt: 0 });
      await changePlanningInputRevisionInside(tx);
    });
    recentRequested = true;
    notifyAppleCalendarConnection(db);
  };
  const lookup = async (tx: SQLiteDatabase, remote: AppleEvent, account: string) => {
    const identity = [account, remote.source, remote.calendar, remote.anchor ?? ''];
    const item = await tx.getFirstAsync<AppleLink>('SELECT * FROM calendar_apple_links WHERE owner=? AND source=? AND calendar=? AND anchor=? AND item=?',
      ...identity, remote.parent ?? remote.item);
    if (item && (!item.external || !remote.external || item.external === remote.external)) return item;
    if (item) return 'ambiguous' as const;
    if (remote.marker && !remote.anchor) {
      const tagged = await tx.getFirstAsync<AppleLink>("SELECT * FROM calendar_apple_links WHERE owner=? AND source=? AND calendar=? AND anchor=? AND marker=?", ...identity, remote.marker);
      if (tagged) return tagged;
    }
    if (!remote.external) return null;
    const matches = await tx.getAllAsync<AppleLink>('SELECT * FROM calendar_apple_links WHERE owner=? AND source=? AND calendar=? AND anchor=? AND external=? LIMIT 2', ...identity, remote.external);
    return matches.length ? 'ambiguous' as const : null;
  };
  async function receive(tx: SQLiteDatabase, c: AppleControl, remote: AppleEvent, preferRemote = false) {
    if (!c.selected.some(s => sameCalendar(s, { id: remote.calendar, source: remote.source }))) return false;
    const link = await lookup(tx, remote, c.owner);
    if (link === 'ambiguous' || (!link && remote.marker)) return false;
    if (!link && remote.cancelled) return false;
    const parent = remote.anchor && await tx.getFirstAsync<AppleLink>("SELECT * FROM calendar_apple_links WHERE owner=? AND source=? AND calendar=? AND item=? AND anchor=''", c.owner, remote.source, remote.calendar, remote.parent ?? '');
    if (remote.anchor && !parent) return false;
    const id = link?.event_id ?? (parent ? parent.event_id : 'apple.' + sharedContentDigest([c.owner, remote.source, remote.calendar, remote.item]));
    const local = await selectLocal(tx, id);
    const ex = remote.anchor ? await tx.getFirstAsync<{ revision: number; override_json: string | null }>('SELECT revision,override_json FROM calendar_event_exceptions WHERE event_id=? AND anchor_date=?', id, remote.anchor) : null;
    const previous = remote.anchor ? ex?.override_json : local?.definition_json;
    const current = previous && (!local?.deleted) ? validateEventDraft(JSON.parse(previous)) : null;
    let draft: EventDraft | null;
    try { draft = project(remote, current ?? undefined); } catch {
      if (link) await tx.runAsync("UPDATE calendar_apple_links SET issue='元の形式をAppleカレンダーで確認してください。',writable=0 WHERE event_id=? AND anchor=?", id, remote.anchor ?? '');
      return false;
    }
    const revision = (remote.anchor ? ex?.revision : local?.revision) ?? 0;
    const next = owned(draft);
    if (link && !preferRemote && link.version === remote.version && !remote.cancelled && !link.pending) {
      if (link.item !== remote.item || link.writable !== Number(remote.writable)) await tx.runAsync('UPDATE calendar_apple_links SET item=?,external=?,writable=? WHERE event_id=? AND anchor=?', remote.parent ?? remote.item, remote.external, Number(remote.writable), id, remote.anchor ?? '');
      return false;
    }
    if (!preferRemote && link && owned(current) !== link.base && owned(current) !== next && (!link.pending || link.pending !== next)) {
      if (next !== link.base) await tx.runAsync("UPDATE calendar_apple_links SET issue='両方で変更されました。' WHERE event_id=? AND anchor=?", id, remote.anchor ?? '');
      return false;
    }
    const preservePendingEdit = Boolean(link?.pending && link.pending === next && owned(current) !== next);
    const modified = !preservePendingEdit && (owned(current) !== next || !local);
    if (modified) {
      if (remote.anchor) await tx.runAsync('INSERT INTO calendar_event_exceptions(event_id,anchor_date,revision,override_json) VALUES(?,?,?,?) ON CONFLICT(event_id,anchor_date) DO UPDATE SET revision=excluded.revision,override_json=excluded.override_json',id,remote.anchor,revision+1,draft ? JSON.stringify(draft):null);
      else if (draft) await tx.runAsync('INSERT INTO calendar_events(id,definition_json,revision,deleted) VALUES(?,?,?,0) ON CONFLICT(id) DO UPDATE SET definition_json=excluded.definition_json,revision=excluded.revision,deleted=0', id,JSON.stringify(draft),revision+1);
      else await tx.runAsync('UPDATE calendar_events SET deleted=1,revision=revision+1 WHERE id=? AND deleted=0',id);
    }
    await tx.runAsync(`INSERT INTO calendar_apple_links(event_id,anchor,owner,source,calendar,item,external,origin,revision,version,base,writable)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(event_id,anchor) DO UPDATE SET item=excluded.item,external=excluded.external,
      revision=excluded.revision,version=excluded.version,base=excluded.base,writable=excluded.writable,issue='',pending=''`,
      id,remote.anchor ?? '',c.owner,remote.source,remote.calendar,remote.parent ?? remote.item,remote.external,link?.origin ?? 'apple',
      preservePendingEdit ? -1 : revision+Number(modified),remote.version,next,Number(remote.writable));
    return modified;
  }
  async function synchronize() {
    const c = await control(), ticket = generation;
    if (!c.selected.length) return { more: false };
    const available = await gateway.listCalendars();
    const transact = <T>(work: (tx: SQLiteDatabase) => Promise<T>) => appleTransaction(db, async tx => { await assertCurrent(tx,c,ticket); return work(tx); });
    const selected = c.selected.filter(s => available.some(a => sameCalendar(a,s)));
    if (selected.length !== c.selected.length) throw Error('接続したカレンダーを確認してください。');
    const clock = now(), today = Math.floor(clock/day)*day;
    // Read the current window across every selected calendar before advancing history.
    if (recentRequested && (!c.offset && !c.calendarIndex || !c.recentAt)) {
      recentRequested = false;
      if (c.history && c.recentAt > 0) {
        await transact(async tx => { await writeAppleControl(tx, { ...c, recentAt: -Math.abs(c.recentAt) }); });
        c.recentAt = -Math.abs(c.recentAt);
      }
    }
    const requested=c.history && !recentRequested && c.recentAt>=0 ? requests[0] : undefined;
    const recent = !requested && (c.history === 0 || c.recentAt < 0);
    const until = requested?.to ?? (recent ? today+60*day : c.history);
    const from = requested?.from ?? (recent ? today-30*day : until-(today-until>730*day ? 730:90)*day);
    const cal = selected[requested?.calendarIndex ?? c.calendarIndex] ?? selected[0];
    const auditing = recent && c.calendarIndex === 0 && c.offset === 0;
    const page = await gateway.readPage(cal.source,cal.id,from,until,requested?.offset ?? c.offset);
    const changed = await transact(async tx => {
      let modified = false;
      for (const e of page.events) if (e.calendar === cal.id && e.source === cal.source) modified = await receive(tx,c,e) || modified;
      const next = { ...c };
      if (requested) {
        if (page.next>=0) {
          if(page.next<=requested.offset) throw Error('表示期間を再読込してください。');
          requested.offset=page.next;
        } else if (++requested.calendarIndex<selected.length) requested.offset=0;
        else {
          requests=requests.filter(r=>r!==requested);
          completedRanges.set(requested.from+':'+requested.to,clock);
          if(completedRanges.size>32)completedRanges.delete(completedRanges.keys().next().value!);
        }
      } else if (page.next >= 0) {
        if (!Number.isSafeInteger(page.next) || page.next <= c.offset) throw Error('カレンダーの続きから再試行します。');
        next.offset = page.next;
      } else {
        next.offset = 0; next.calendarIndex = (c.calendarIndex+1)%selected.length;
        if (next.calendarIndex === 0) {
          next.history = recent && c.history ? c.history : from;
          next.recentAt = recent ? clock : c.recentAt;
        }
      }
      await writeAppleControl(tx,next);
      if (modified) await changePlanningInputRevisionInside(tx);
      return modified;
    });
    if (changed) notifyCalendarSyncChanged(db);
    if (auditing) {
      const links=await transact(tx=>tx.getAllAsync<AppleLink>(`SELECT * FROM calendar_apple_links WHERE owner=? AND anchor='' AND item<>'' AND event_id>?
        AND base<>'deleted' AND EXISTS(SELECT 1 FROM json_each(?) s WHERE json_extract(s.value,'$.id')=calendar AND json_extract(s.value,'$.source')=source)
        ORDER BY event_id LIMIT 16`,c.owner,c.auditCursor ?? '',JSON.stringify(selected)));
      for (const link of links) {
        const actual=await gateway.resolve(link.source,link.calendar,link.item,link.external);
        const applied=await transact(async tx=>{
          if (!actual) {
            await tx.runAsync("UPDATE calendar_apple_links SET issue='Apple側で見つかりません。' WHERE event_id=? AND anchor='' AND version=? AND issue=''",link.event_id,link.version);
            return false;
          }
          if (actual.source!==link.source || actual.calendar!==link.calendar || link.external && actual.external!==link.external) return false;
          if (actual.item!==link.item) {
            // The native lookup verified that exactly one event in the pinned calendar has this external ID.
            if (!link.external || await tx.getFirstAsync("SELECT 1 FROM calendar_apple_links WHERE owner=? AND source=? AND calendar=? AND anchor='' AND item=? AND event_id<>?",c.owner,link.source,link.calendar,actual.item,link.event_id)) return false;
            await tx.runAsync("UPDATE calendar_apple_links SET item=? WHERE event_id=? AND anchor='' AND item=?",actual.item,link.event_id,link.item);
          }
          await tx.runAsync("UPDATE calendar_apple_links SET issue='' WHERE event_id=? AND anchor='' AND issue='Apple側で見つかりません。'",link.event_id);
          const modified=await receive(tx,c,actual);
          if(modified) await changePlanningInputRevisionInside(tx);
          return modified;
        });
        if(applied) notifyCalendarSyncChanged(db);
      }
      await transact(async tx=>{
        const latest=await readAppleControl(tx,c.owner);
        await writeAppleControl(tx,{...latest,auditCursor:links.length===16 ? links.at(-1)!.event_id : ''});
      });
    }
    // Claim local rows before crossing the native boundary. An interrupted create
    // keeps its unique marker until we see the actual saved event again.
    let processed = 0;
    for (; processed < 12; processed++) {
      const work = await transact(async tx => {
        const google = await hasGoogle(tx);
        let link = await tx.getFirstAsync<AppleLink>(`SELECT l.* FROM calendar_apple_links l JOIN calendar_events e ON e.id=l.event_id
          WHERE l.owner=? AND l.anchor='' AND l.writable=1 AND l.issue='' AND l.pending='' AND l.revision<>e.revision
          AND l.calendar IN (SELECT json_extract(value,'$.id') FROM json_each(?))
          ORDER BY l.event_id LIMIT 1`,c.owner,JSON.stringify(selected));
        if (!link && c.target) {
          const target = available.find(a => a.id===c.target && a.writable && c.selected.some(s => sameCalendar(s,a)));
          if (!target) return null;
          // A Google target has priority for a new LiFlow item while both are active.
          const googleSetting = google ? await tx.getFirstAsync<{ control_json: string }>('SELECT control_json FROM calendar_google_control WHERE singleton=1') : null;
          const googleControl = googleSetting && JSON.parse(googleSetting.control_json);
          if (googleControl?.enabled && googleControl.targetCalendarId) return null;
          const row = await tx.getFirstAsync<Stored>(`SELECT e.* FROM calendar_events e WHERE e.deleted=0
            AND NOT EXISTS (SELECT 1 FROM calendar_apple_links l WHERE l.event_id=e.id)
            ${google ? 'AND NOT EXISTS (SELECT 1 FROM calendar_google_links g WHERE g.event_id=e.id)' : ''}
            ORDER BY e.id LIMIT 1`);
          if (!row) return null;
          const marker = sharedContentDigest([c.owner, target.source, target.id, row.id]);
          await tx.runAsync(`INSERT INTO calendar_apple_links(event_id,owner,source,calendar,origin,marker,writable)
            VALUES(?,?,?,?,'local',?,1)`,row.id,c.owner,target.source,target.id,marker);
          link = await tx.getFirstAsync<AppleLink>("SELECT * FROM calendar_apple_links WHERE event_id=? AND anchor=''",row.id);
        }
        if (!link || !available.some(a => sameCalendar(a,{source:link!.source,id:link!.calendar}) && a.writable)) return null;
        const row = await selectLocal(tx,link.event_id);
        if (!row) return null;
        const value = row.deleted ? null : validateEventDraft(JSON.parse(row.definition_json));
        const base = owned(value);
        if (base === link.base) {
          await tx.runAsync("UPDATE calendar_apple_links SET revision=? WHERE event_id=? AND anchor=''",row.revision,link.event_id);
          return { skip: true as const };
        }
        const unchanged = !value || googleEventBody(value);
        if (!unchanged || !base) {
          await tx.runAsync("UPDATE calendar_apple_links SET issue='繰り返しの条件を確認してください。' WHERE event_id=? AND anchor=''",link.event_id);
          return { skip: true as const };
        }
        return { link,row,value,base,body:value ? JSON.stringify(unchanged):'' };
      });
      if (!work) break;
      if ('skip' in work) continue;
      const { link,row,body,base } = work;
      if (link.item) {
        const actual = await gateway.resolve(link.source,link.calendar,link.item,link.external);
        if (!actual || actual.item !== link.item || actual.version !== link.version || actual.cancelled || !actual.writable) {
          const edited = await transact(async tx => {
            if (actual && actual.item === link.item) {
              const updated = await receive(tx,c,actual);
              if (updated) await changePlanningInputRevisionInside(tx);
              return updated;
            }
            await tx.runAsync("UPDATE calendar_apple_links SET issue='Apple側の予定を確認してください。' WHERE event_id=? AND anchor=''",link.event_id);
            return false;
          });
          if (edited) notifyCalendarSyncChanged(db);
          continue;
        }
      }
      const claimed = await transact(async tx => {
        const current = await selectLocal(tx,row.id);
        if (!current || current.revision !== row.revision) return false;
        const result = await tx.runAsync("UPDATE calendar_apple_links SET pending=? WHERE event_id=? AND anchor='' AND version=? AND pending='' AND issue=''",base,row.id,link.version);
        return result.changes===1;
      });
      if (!claimed) continue;
      try {
        await assertCurrent(db,c,ticket);
        const saved = await gateway.writeEvent(link.source,link.calendar,link.item,link.external,link.version,link.marker,body);
        await transact(async tx => {
          if ('removed' in saved && !row.deleted || !('removed' in saved) && (saved.source !== link.source || saved.calendar !== link.calendar || !saved.item)) throw Error('Apple側の保存結果を確認してください。');
          await tx.runAsync(`UPDATE calendar_apple_links SET item=?,external=?,version=?,base=?,revision=?,pending='',issue=''
            WHERE event_id=? AND anchor='' AND pending=?`, 'removed' in saved ? link.item : saved.item,'removed' in saved ? link.external : saved.external,
            'removed' in saved ? link.version : saved.version,base,row.revision,row.id,base);
        });
      } catch (error) {
        await transact(tx => tx.runAsync("UPDATE calendar_apple_links SET issue=? WHERE event_id=? AND anchor='' AND pending=?", normalIssue(error),row.id,base));
      }
    }
    const pendingSlots=await exportAppleOccurrences(c,gateway,transact,async()=>{ await assertCurrent(db,c,ticket); });
    notifyCalendarSyncStatusChanged(db);
    return { more: requests.length>0 || pendingSlots || processed===12 || (await control()).history > Date.UTC(1900,0,1) };
  }
  return {
    readControl: control, configure,
    prepare: async () => { if (!await gateway.requestAccess()) throw Error('カレンダーのフルアクセスを許可してください。'); return gateway.listCalendars(); },
    requestRecent() { recentRequested = true; },
    requestRange(start:string,end:string) {
      const from=Date.parse(start+'T00:00:00Z')-day, through=Date.parse(end+'T00:00:00Z')+2*day;
      if(!Number.isFinite(from) || !Number.isFinite(through) || from>=through || through-from>375*day)return;
      for(let cursor=from;cursor<through;cursor+=90*day) {
        const to=Math.min(cursor+90*day,through);
        if((completedRanges.get(cursor+':'+to) ?? 0)>now()-30000 || requests.some(r=>r.from===cursor && r.to===to))continue;
        requests.push({from:cursor,to,calendarIndex:0,offset:0});
        if(requests.length>16)requests.splice(1,1);
      }
    },
    sync() {
      if (!running) running = synchronize().finally(() => { running=null; });
      return running;
    },
    async conflicts() {
      const c = await control();
      if (!c.selected.length) return [];
      return db.getAllAsync<{event_id:string; anchor:string; issue:string; title:string}>(`SELECT l.event_id,l.anchor,l.issue,json_extract(e.definition_json,'$.title') AS title
        FROM calendar_apple_links l JOIN calendar_events e ON e.id=l.event_id WHERE l.owner=? AND l.issue<>'' AND l.calendar IN (SELECT json_extract(value,'$.id') FROM json_each(?)) ORDER BY l.event_id,l.anchor`,c.owner,JSON.stringify(c.selected));
    },
    async confirmMissing(id:string) {
      const c=await control(),ticket=generation;
      const link=await db.getFirstAsync<AppleLink>("SELECT * FROM calendar_apple_links WHERE owner=? AND event_id=? AND anchor='' AND issue='Apple側で見つかりません。'",c.owner,id);
      if(!link || !c.selected.some(s=>s.id===link.calendar && s.source===link.source)) throw Error('予定を確認してください。');
      // Permission loss, calendar loss and a returned event all reject this confirmation.
      if(await gateway.resolve(link.source,link.calendar,link.item,link.external)) throw Error('Apple側に予定が見つかりました。');
      await appleTransaction(db,async tx=>{
        await assertCurrent(tx,c,ticket);
        const local=await selectLocal(tx,id);
        if(!local || local.revision!==link.revision || !await tx.getFirstAsync("SELECT 1 FROM calendar_apple_links WHERE event_id=? AND anchor='' AND version=? AND issue='Apple側で見つかりません。'",id,link.version)) throw Error('予定が変わりました。');
        await tx.runAsync('UPDATE calendar_events SET deleted=1,revision=revision+1 WHERE id=? AND deleted=0',id);
        await tx.runAsync("UPDATE calendar_apple_links SET base='deleted',revision=?,pending='',issue='' WHERE event_id=? AND anchor=''",local.revision+1,id);
      });
      notifyCalendarSyncChanged(db);
    },
    async preferLocal(id:string) {
      const c=await control(),ticket=generation;
      const link=await db.getFirstAsync<AppleLink>("SELECT * FROM calendar_apple_links WHERE owner=? AND event_id=? AND anchor='' AND issue<>''",c.owner,id);
      if(!link || !c.selected.some(s=>s.id===link.calendar && s.source===link.source)) throw Error('予定を確認してください。');
      const remote=await gateway.resolve(link.source,link.calendar,link.item,link.external);
      if(!remote || !remote.writable || remote.cancelled || remote.item!==link.item) throw Error('Apple側で予定を特定できません。');
      const base=owned(project(remote));
      await appleTransaction(db,async tx=>{
        await assertCurrent(tx,c,ticket);
        await tx.runAsync("UPDATE calendar_apple_links SET revision=-1,base=?,version=?,issue='',pending='' WHERE event_id=? AND anchor='' AND issue<>''",base,remote.version,id);
      });
      notifyAppleCalendarConnection(db);
    },
    async acceptApple(id: string) {
      const c=await control(),ticket=generation;
      const link=await db.getFirstAsync<AppleLink>("SELECT * FROM calendar_apple_links WHERE owner=? AND event_id=? AND anchor='' AND issue<>''",c.owner,id);
      if (!link || !link.item || !c.selected.some(x=>sameCalendar(x,{id:link.calendar,source:link.source}))) throw Error('予定を確認してください。');
      const remote=await gateway.resolve(link.source,link.calendar,link.item,link.external);
      if (!remote || remote.item!==link.item) throw Error('Apple側で予定を特定できません。');
      await appleTransaction(db,async tx=>{ await assertCurrent(tx,c,ticket); await receive(tx,c,remote,true); await changePlanningInputRevisionInside(tx); });
      notifyCalendarSyncChanged(db);
    }
  };
}
