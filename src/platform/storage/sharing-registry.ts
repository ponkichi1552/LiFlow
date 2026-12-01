import type { SQLiteDatabase } from 'expo-sqlite';
import { assertSharedIdentifier, canonicalJson } from '../../features/sharing/operations.ts';
import { sharedRosterDigest, validateSharedRoster } from '../../features/sharing/roster.ts';
import type { SignedSharedRoster } from '../../features/sharing/roster.ts';
import type { WrappedGroupKey } from '../../features/sharing/crypto.ts';
import type { SharedInvitationPin, SharedJoinRequest, SignedSharedInvitation } from '../../features/sharing/invitations.ts';
import { parseLocalDate } from '../../domain/scheduling/local-date.ts';
import type { LocalDate } from '../../domain/shared/types';
import { validateWorkspaceCopyOrigin, type WorkspaceCopyOrigin } from '../../features/sharing/v2/workspace-copy-origin.ts';

export type SharingWorkspaceStatus = 'creating' | 'joining' | 'active' | 'left' | 'removed';
export interface SharingWorkspaceRecord {
  userId: string;
  groupId: string;
  displayName: string;
  status: SharingWorkspaceStatus;
  anchor: SignedSharedRoster | SharedInvitationPin;
  rosterArchive: SignedSharedRoster[];
  createdAt: string;
  lastSuccessfulSyncAt: number | null;
  lastErrorCode: string | null;
  /** A new approval uses a fresh database/key pair; earlier offline edits remain archived locally. */
  localGeneration?: string;
  archivedLocalGenerations?: string[];
  /** Separate database generation; upgrading the protocol never changes an approved device identity. */
  v2Migration?: { databaseGeneration: string; sourceSnapshotDigest: string; witnessDigest: string };
  historyRetention?: { cutoff: LocalDate; throughSequence: number; digest: string };
  copyOrigin?: WorkspaceCopyOrigin;
  creation?: { timeZone: string; anchorDate: string; ownerDisplayName: string; wrappedKey: WrappedGroupKey; kind?: 'family' | 'roommates' };
  join?: { invitation: SignedSharedInvitation; request: SharedJoinRequest };
}

export function hasEndedSharingInvitation(record: SharingWorkspaceRecord | null): record is SharingWorkspaceRecord & { status: 'joining' } {
  return record?.status === 'joining' && !!record.join
    && (record.lastErrorCode === 'sharing/invitation-ended' || record.lastErrorCode === 'sharing/invitation-rejected');
}
const tails = new WeakMap<SQLiteDatabase, Promise<unknown>>();
function serial<T>(database: SQLiteDatabase, operation: () => Promise<T>): Promise<T> {
  const next = (tails.get(database) ?? Promise.resolve()).then(operation, operation);
  const tail = next.then(() => undefined, () => undefined); tails.set(database, tail);
  void tail.then(() => { if (tails.get(database) === tail) tails.delete(database); }); return next;
}
function validate(record: SharingWorkspaceRecord, verifyAnchor = true): SharingWorkspaceRecord {
  assertSharedIdentifier(record.userId); assertSharedIdentifier(record.groupId);
  if (record.copyOrigin && !validateWorkspaceCopyOrigin(record.copyOrigin, record.groupId).userIds.includes(record.userId)) throw new Error('Invalid copied workspace member');
  if (record.localGeneration) assertSharedIdentifier(record.localGeneration);
  if (record.v2Migration) {
    assertSharedIdentifier(record.v2Migration.databaseGeneration);
    if (!/^[a-f0-9]{64}$/u.test(record.v2Migration.sourceSnapshotDigest) || !/^[a-f0-9]{64}$/u.test(record.v2Migration.witnessDigest)) throw new Error('Invalid migration pin');
  }
  if (record.historyRetention) {
    parseLocalDate(record.historyRetention.cutoff);
    if (!Number.isSafeInteger(record.historyRetention.throughSequence) || record.historyRetention.throughSequence < 0
      || !/^[a-f0-9]{64}$/u.test(record.historyRetention.digest)
      || Object.keys(record.historyRetention).sort().join(',') !== 'cutoff,digest,throughSequence') throw new Error('Invalid saved history-retention boundary');
  }
  if (record.archivedLocalGenerations) {
    if (!Array.isArray(record.archivedLocalGenerations) || record.archivedLocalGenerations.length > 512) throw new Error('Too many archived workspace generations');
    for (const generation of record.archivedLocalGenerations) assertSharedIdentifier(generation);
  }
  if (record.creation?.kind !== undefined && !['family', 'roommates'].includes(record.creation.kind)) throw new Error('Invalid group creation kind');
  if (!record.displayName.trim() || record.displayName.length > 500 || !['creating', 'joining', 'active', 'left', 'removed'].includes(record.status)
    || !Number.isFinite(Date.parse(record.createdAt)) || !Array.isArray(record.rosterArchive) || record.rosterArchive.length > 4096) throw new Error('Invalid sharing workspace');
  if ('body' in record.anchor) {
    if ((verifyAnchor ? validateSharedRoster(record.anchor) : record.anchor).body.groupId !== record.groupId) throw new Error('Workspace pin group mismatch');
  } else if (record.anchor.groupId !== record.groupId) throw new Error('Workspace invitation group mismatch');
  // The whitelist encoder refuses OAuth credentials, group keys and device secret keys.
  return JSON.parse(canonicalJson(record)) as SharingWorkspaceRecord;
}
// Only deterministic validation is reused, never membership authority or a mutable object.
// Every caller still reads SQLite and checks account/group/generation against its current session.
const validatedRows = new WeakMap<SQLiteDatabase, { raw: string; normalized: string }>();
function decodeSavedWorkspace(database: SQLiteDatabase, raw: string): SharingWorkspaceRecord {
  const previous = validatedRows.get(database);
  if (previous?.raw === raw) return JSON.parse(previous.normalized) as SharingWorkspaceRecord;
  const record = validate(JSON.parse(raw));
  // Retain at most one bounded row per live handle, including when historical rows are listed.
  if (raw.length <= 1_048_576) validatedRows.set(database, { raw, normalized: JSON.stringify(record) });
  else validatedRows.delete(database);
  return record;
}
function anchorDigest(anchor: SharingWorkspaceRecord['anchor']): string {
  return 'body' in anchor ? sharedRosterDigest(anchor) : anchor.digest;
}

export function initializeSharingRegistry(database: SQLiteDatabase): Promise<void> {
  return serial(database, () => database.execAsync(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS sharing_workspaces (
      user_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      record_json TEXT NOT NULL,
      PRIMARY KEY(user_id, group_id)
    );
    CREATE TABLE IF NOT EXISTS sharing_current_workspace (
      user_id TEXT PRIMARY KEY NOT NULL,
      group_id TEXT
    );
    CREATE TABLE IF NOT EXISTS sharing_startup_display (
      user_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      encrypted_json TEXT NOT NULL,
      PRIMARY KEY(user_id, group_id)
    );
  `));
}

/** Historical rows are retained, but only this one membership may be opened or synchronized. */
export function readCurrentSharingWorkspace(database: SQLiteDatabase, userId: string, previousGroupId?: string): Promise<SharingWorkspaceRecord | null> {
  assertSharedIdentifier(userId);
  return serial(database, async () => {
    const readCurrent = () => database.getFirstAsync<{ group_id: string | null; record_json: string | null }>(
      `SELECT current.group_id, workspace.record_json FROM sharing_current_workspace AS current
       LEFT JOIN sharing_workspaces AS workspace ON workspace.user_id = current.user_id AND workspace.group_id = current.group_id
       WHERE current.user_id = ?`, userId,
    );
    let current = await readCurrent();
    if (!current) {
      const rows = await database.getAllAsync<{ record_json: string }>('SELECT record_json FROM sharing_workspaces WHERE user_id = ?', userId);
      const eligible = rows.map(row => decodeSavedWorkspace(database, row.record_json)).filter(row => !['left', 'removed'].includes(row.status));
      const prior = eligible.find(row => row.groupId === previousGroupId);
      if (!prior && eligible.length > 1) throw Object.assign(new Error('以前の検査用グループの表示情報を確認できません。保存データは保持しています。'), { code: 'sharing/ambiguous-current' });
      const groupId = prior?.groupId ?? eligible[0]?.groupId ?? null;
      await database.runAsync('INSERT OR IGNORE INTO sharing_current_workspace (user_id, group_id) VALUES (?, ?)', userId, groupId);
      current = await readCurrent();
    }
    if (!current?.group_id) return null;
    if (current.record_json === null) throw new Error('所属グループの保存情報を読み込めません。');
    const record = decodeSavedWorkspace(database, current.record_json);
    if (record.userId !== userId || record.groupId !== current.group_id) throw new Error('Stored workspace identity mismatch');
    return ['left', 'removed'].includes(record.status) ? null : record;
  });
}

/** Recover a pre-singleton display only after the caller verifies the account's live cloud membership. */
export function adoptConfirmedSharingWorkspace(database: SQLiteDatabase, userId: string, previousGroupId: string, confirmedGroupId: string): Promise<SharingWorkspaceRecord> {
  for (const id of [userId, previousGroupId, confirmedGroupId]) assertSharedIdentifier(id);
  return serial(database, async () => {
    let confirmed!: SharingWorkspaceRecord;
    await database.withTransactionAsync(async () => {
      const current = await database.getFirstAsync<{ group_id: string | null }>('SELECT group_id FROM sharing_current_workspace WHERE user_id=?', userId);
      if (current?.group_id !== previousGroupId) throw new Error('所属状態が更新されています。再読込してください。');
      const stored = await database.getFirstAsync<{ record_json: string }>('SELECT record_json FROM sharing_workspaces WHERE user_id=? AND group_id=?', userId, confirmedGroupId);
      if (!stored) throw new Error('確認済みグループの端末内データがありません。');
      confirmed = decodeSavedWorkspace(database, stored.record_json);
      if (confirmed.userId !== userId || confirmed.groupId !== confirmedGroupId || confirmed.status !== 'active') throw new Error('確認済みの参加状態が必要です。');
      await database.runAsync('UPDATE sharing_current_workspace SET group_id=? WHERE user_id=? AND group_id=?', confirmedGroupId, userId, previousGroupId);
    });
    return confirmed;
  });
}

async function claimCurrentWorkspace(database: SQLiteDatabase, record: SharingWorkspaceRecord) {
  if (['left', 'removed'].includes(record.status)) return;
  await database.runAsync('INSERT OR IGNORE INTO sharing_current_workspace (user_id, group_id) VALUES (?, NULL)', record.userId);
  const result = await database.runAsync('UPDATE sharing_current_workspace SET group_id = ? WHERE user_id = ? AND (group_id IS NULL OR group_id = ?)', record.groupId, record.userId, record.groupId);
  if (!result.changes) throw new Error('参加または申請できるグループは一つです。現在のグループから退出するか、申請を取り消してください。');
}

export function listSharingWorkspaces(database: SQLiteDatabase, userId: string): Promise<SharingWorkspaceRecord[]> {
  assertSharedIdentifier(userId);
  return serial(database, async () => (await database.getAllAsync<{ group_id: string; record_json: string }>(
    'SELECT group_id, record_json FROM sharing_workspaces WHERE user_id = ? ORDER BY group_id', userId,
  )).map((row) => {
    const record = decodeSavedWorkspace(database, row.record_json);
    if (record.userId !== userId || record.groupId !== row.group_id) throw new Error('Stored workspace identity mismatch');
    return record;
  }));
}

export function readSharingWorkspace(database: SQLiteDatabase, userId: string, groupId: string): Promise<SharingWorkspaceRecord | null> {
  assertSharedIdentifier(userId); assertSharedIdentifier(groupId);
  return serial(database, async () => {
    const row = await database.getFirstAsync<{ record_json: string }>('SELECT record_json FROM sharing_workspaces WHERE user_id = ? AND group_id = ?', userId, groupId);
    const record = row ? decodeSavedWorkspace(database, row.record_json) : null;
    if (record && (record.userId !== userId || record.groupId !== groupId)) throw new Error('Stored workspace identity mismatch');
    return record;
  });
}

const currentDisplayWorkspace = `FROM sharing_current_workspace current
  JOIN sharing_workspaces workspace ON workspace.user_id=current.user_id AND workspace.group_id=current.group_id`;

function decodeDisplayCandidate(raw: string | undefined, userId: string, groupId: string) {
  if (!raw || raw.length > 1_048_576) return null;
  // The authenticated display commits to the anchor and archive. The actual
  // session still verifies the signatures and never uses this presentation-only record.
  const record = validate(JSON.parse(raw), false);
  if (record.userId !== userId || record.groupId !== groupId) throw new Error('Stored workspace identity mismatch');
  return record;
}

/** Read the current membership again after decrypting the saved display. */
export function readSharingDisplayCandidate(database: SQLiteDatabase, userId: string, groupId: string): Promise<SharingWorkspaceRecord | null> {
  assertSharedIdentifier(userId); assertSharedIdentifier(groupId);
  return serial(database, async () => {
    const row = await database.getFirstAsync<{ record_json: string }>(
      `SELECT workspace.record_json ${currentDisplayWorkspace} WHERE current.user_id=? AND current.group_id=?`, userId, groupId);
    return decodeDisplayCandidate(row?.record_json, userId, groupId);
  });
}

/** Batch the presentation-only record and ciphertext from the same SQLite snapshot. */
export function readSharingDisplayEnvelope(database: SQLiteDatabase, userId: string, groupId: string) {
  assertSharedIdentifier(userId); assertSharedIdentifier(groupId);
  return serial(database, async () => {
    const row = await database.getFirstAsync<{ record_json: string; encrypted_json: string }>(`
      SELECT workspace.record_json, display.encrypted_json ${currentDisplayWorkspace}
      JOIN sharing_startup_display display ON display.user_id=current.user_id AND display.group_id=current.group_id
      WHERE current.user_id=? AND current.group_id=?`, userId, groupId);
    const record = decodeDisplayCandidate(row?.record_json, userId, groupId);
    return record && row ? { record, encrypted: row.encrypted_json } : null;
  });
}

export function saveSharingWorkspace(database: SQLiteDatabase, input: SharingWorkspaceRecord,
  options?: { endedInvitation?: SharingWorkspaceRecord; moveFromCopySource?: boolean; assertCurrent(): void }): Promise<void> {
  const record = validate(input);
  return serial(database, async () => {
    await database.withTransactionAsync(async () => {
      options?.assertCurrent();
      const ended = options?.endedInvitation;
      if (ended) {
        if (!hasEndedSharingInvitation(ended) || ended.userId !== record.userId
          || ended.groupId === record.groupId || record.status !== 'active') throw new Error('Invalid restored membership transition');
        // Compare the exact invitation that ended. A newly submitted request or
        // an approval saved during discovery must keep its own selection.
        const released = await database.runAsync(`UPDATE sharing_current_workspace SET group_id=NULL WHERE user_id=? AND group_id=?
          AND EXISTS (SELECT 1 FROM sharing_workspaces WHERE user_id=? AND group_id=? AND record_json=?)`,
        ended.userId, ended.groupId, ended.userId, ended.groupId, canonicalJson(ended));
        if (released.changes !== 1) throw new Error('所属状態が更新されています。再読込してください。');
        options?.assertCurrent();
      }
      if (options?.moveFromCopySource) {
        const origin = record.copyOrigin;
        if (!origin || !['creating', 'joining'].includes(record.status)) throw new Error('引き継ぎ先を確認してください。');
        await database.runAsync('UPDATE sharing_current_workspace SET group_id=? WHERE user_id=? AND group_id=?', record.groupId, record.userId, origin.groupId);
      }
      await claimCurrentWorkspace(database, record);
      options?.assertCurrent();
      await database.runAsync('INSERT OR IGNORE INTO sharing_workspaces (user_id, group_id, record_json) VALUES (?, ?, ?)', record.userId, record.groupId, canonicalJson(record));
      const row = await database.getFirstAsync<{ record_json: string }>('SELECT record_json FROM sharing_workspaces WHERE user_id = ? AND group_id = ?', record.userId, record.groupId);
      const stored = row ? decodeSavedWorkspace(database, row.record_json) : null;
      if (!stored || anchorDigest(stored.anchor) !== anchorDigest(record.anchor)
        || options?.moveFromCopySource && canonicalJson(stored.copyOrigin ?? null) !== canonicalJson(record.copyOrigin ?? null)
        || ended && (stored.status !== 'active' || stored.localGeneration !== record.localGeneration)) throw new Error('A cloud response cannot replace a locally trusted group pin');
      options?.assertCurrent();
    });
  });
}

/** Changes read the latest row inside the queue, so a late sync result cannot restore a departed workspace. */
export function updateSharingWorkspace(database: SQLiteDatabase, userId: string, groupId: string,
  change: (current: SharingWorkspaceRecord) => SharingWorkspaceRecord, assertCurrent?: () => void): Promise<SharingWorkspaceRecord> {
  return serial(database, async () => {
    for (let attempt = 0; attempt < 8; attempt++) {
      const row = await database.getFirstAsync<{ record_json: string }>('SELECT record_json FROM sharing_workspaces WHERE user_id = ? AND group_id = ?', userId, groupId);
      if (!row) throw new Error('共有グループが見つかりません。');
      const old = decodeSavedWorkspace(database, row.record_json);
      const previousPin = anchorDigest(old.anchor);
      const previousStatus = old.status;
      const previousGeneration = old.localGeneration;
      const previousMigration = canonicalJson(old.v2Migration ?? null);
      const next = validate(change(old));
      if (next.userId !== userId || next.groupId !== groupId || anchorDigest(next.anchor) !== previousPin) throw new Error('Workspace identity or pin cannot change');
      if (previousMigration !== 'null' && next.localGeneration === previousGeneration && canonicalJson(next.v2Migration ?? null) !== previousMigration) throw new Error('Verified migration pin cannot change');
      if (old.copyOrigin && canonicalJson(old.copyOrigin) !== canonicalJson(next.copyOrigin ?? null)) throw new Error('Verified workspace copy origin cannot change');
      if (old.historyRetention && (!next.historyRetention || next.historyRetention.cutoff < old.historyRetention.cutoff
        || next.historyRetention.throughSequence < old.historyRetention.throughSequence)) throw new Error('Saved history-retention boundary cannot move backwards');
      if (['left', 'removed'].includes(previousStatus) && next.status === 'active') throw new Error('Explicitly request group approval before rejoining');
      if (next.localGeneration !== previousGeneration && (!['left', 'removed'].includes(previousStatus) || next.status !== 'joining'
        || !next.localGeneration || !next.archivedLocalGenerations?.includes(previousGeneration ?? 'initial'))) throw new Error('Rejoining must preserve the previous local workspace');
      const encoded = canonicalJson(next);
      assertCurrent?.();
      if (encoded === row.record_json) return next;
      let changed = false;
      const write = async () => {
        const result = await database.runAsync('UPDATE sharing_workspaces SET record_json = ? WHERE user_id = ? AND group_id = ? AND record_json = ?',
          encoded, userId, groupId, row.record_json);
        changed = result.changes === 1;
      };
      const departed = (record: SharingWorkspaceRecord) => ['left', 'removed'].includes(record.status);
      const membershipChanged = departed(old) !== departed(next);
      if (!membershipChanged && !assertCurrent) await write();
      else await database.withTransactionAsync(async () => {
        if (membershipChanged) await claimCurrentWorkspace(database, next);
        assertCurrent?.();
        await write();
        if (membershipChanged && changed && departed(next)) {
          const source = next.copyOrigin && previousStatus !== 'active'
            ? await database.getFirstAsync<{ group_id: string }>(`SELECT group_id FROM sharing_workspaces WHERE user_id=? AND group_id=?
              AND json_extract(record_json,'$.status')='active'`, userId, next.copyOrigin.groupId) : null;
          if (source) await database.runAsync('UPDATE sharing_current_workspace SET group_id=? WHERE user_id=? AND group_id=?', source.group_id, userId, groupId);
          else await database.runAsync('UPDATE sharing_current_workspace SET group_id = NULL WHERE user_id = ? AND group_id = ?', userId, groupId);
        }
        assertCurrent?.();
      });
      if (changed) return next;
    }
    throw new Error('共有状態の更新が重なりました。もう一度お試しください。');
  });
}
