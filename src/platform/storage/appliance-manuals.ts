import type { SQLiteDatabase } from 'expo-sqlite';
import type { Appliance } from '../../features/appliance-care/contracts';
import { verifyManualContent } from '../../features/appliance-care/manual-document.ts';
import { sharedDocumentDigest } from '../../features/sharing/crypto.ts';
import { retainedApplianceId, type ManualReadScope } from './appliance-access.ts';
import { withPlannerDatabaseOperation } from './repository.ts';
import { withIsolatedSqliteTransaction } from './isolated-transaction.ts';
import { removeUnreferencedApplianceManualInside, storeApplianceManualInside } from './appliance-manual-storage.ts';
const verifiedDocuments = new WeakMap<SQLiteDatabase, { values: Map<string, { content: string; revision: string | null }>; characters: number }>();
const MAX_VERIFIED_DOCUMENT_CHARACTERS = 12 * 1024 * 1024;
export class InvalidStoredManualError extends Error {}

export function hasApplianceManual(database: SQLiteDatabase, digest: string): Promise<boolean> {
  return withPlannerDatabaseOperation(database, async () => Boolean(await database.getFirstAsync(
    'SELECT 1 FROM appliance_manual_documents WHERE sha256=?', digest,
  )));
}

/** Internal content verification. User-facing reads use the scoped entry point below. */
export function readApplianceManual(database: SQLiteDatabase, digest: string): Promise<string | null> {
  return withPlannerDatabaseOperation(database, async () => {
    if (!/^[a-f0-9]{64}$/u.test(digest)) throw new InvalidStoredManualError('説明書の保存先を確認してください。');
    // data_version detects commits by other connections; total_changes also
    // detects writes on this connection, including writes outside this module.
    const version = await database.getFirstAsync<{ data_version: number; local_changes: number }>(
      'SELECT data_version,total_changes() AS local_changes FROM pragma_data_version');
    const revision = Number.isSafeInteger(version?.data_version) && Number.isSafeInteger(version?.local_changes)
      ? `${version!.data_version}:${version!.local_changes}` : null;
    let checked = verifiedDocuments.get(database);
    const cached = checked?.values.get(digest);
    if (revision !== null && cached?.revision === revision) return cached.content;
    const row = await database.getFirstAsync<{ content_base64: string }>('SELECT content_base64 FROM appliance_manual_documents WHERE sha256=?', digest);
    if (!row) return null;
    if (cached?.content !== row.content_base64) {
      try { verifyManualContent(row.content_base64, digest); }
      catch (cause) { throw new InvalidStoredManualError(cause instanceof Error ? cause.message : '説明書PDFのデータを確認できません。', { cause }); }
      if (!checked) {
        checked = { values: new Map(), characters: 0 };
        verifiedDocuments.set(database, checked);
      }
      checked.characters -= checked.values.get(digest)?.content.length ?? 0;
      checked.values.delete(digest);
      checked.values.set(digest, { content: row.content_base64, revision });
      checked.characters += row.content_base64.length;
      while (checked.characters > MAX_VERIFIED_DOCUMENT_CHARACTERS) {
        const first = checked.values.keys().next().value!;
        checked.characters -= checked.values.get(first)!.content.length;
        checked.values.delete(first);
      }
    } else cached.revision = revision;
    return row.content_base64;
  });
}
async function manualScopeAllows(database: SQLiteDatabase, digest: string, scope: ManualReadScope) {
  switch (scope.kind) {
    case 'appliance':
      return Boolean(await database.getFirstAsync(`SELECT 1 FROM appliances WHERE id=? AND household_id='local-household'
        AND (local_owner_uid IS NULL OR (local_owner_uid<>'' AND local_owner_uid=?))
        AND CASE WHEN json_valid(analysis_json) THEN json_extract(analysis_json,'$.manualSource.sha256')=? ELSE 0 END`,
      scope.id, scope.owner, digest));
    case 'shared':
      return Boolean(await database.getFirstAsync(`SELECT 1 FROM appliance_shared_copies
        WHERE owner_uid=? AND owner_uid<>'' AND group_id=? AND shared_id=? AND manual_digest=?`, scope.owner, scope.groupId, scope.id, digest));
    case 'analysis':
      if (!await database.getFirstAsync("SELECT 1 FROM sqlite_master WHERE type='table' AND name='appliance_analysis_work'")) return false;
      return Boolean(await database.getFirstAsync(`SELECT 1 FROM appliance_analysis_work
        WHERE owner=? AND id=? AND manual_digest=?`, scope.owner, scope.id, digest));
  }
}

export async function hasScopedApplianceManual(database: SQLiteDatabase, digest: string, scope: ManualReadScope) {
  return await manualScopeAllows(database, digest, scope) && await hasApplianceManual(database, digest);
}

export async function readScopedApplianceManual(database: SQLiteDatabase, digest: string, scope: ManualReadScope,
  isCurrent: () => boolean | Promise<boolean>) {
  if (!await isCurrent() || !await manualScopeAllows(database, digest, scope)) return null;
  const content = await readApplianceManual(database, digest);
  return await manualScopeAllows(database, digest, scope) && await isCurrent() ? content : null;
}

export interface SharedApplianceCopy {
  appliance: Appliance;
  manual: string | null | (() => string | null);
}
type SavedSharedCopy = { shared_id: string; source_digest: string; personal_id: string; manual_digest: string | null };
/** Retain the appliance, not another set of chores. Group exit/removal does not erase this personal copy. */
export function retainSharedApplianceCopies(database: SQLiteDatabase, { groupId, userId }: { groupId: string; userId: string }, copies: readonly SharedApplianceCopy[], assertAccess: () => void | Promise<void>): Promise<boolean> {
  return withPlannerDatabaseOperation(database, () => withIsolatedSqliteTransaction(database, async transaction => {
    let changed = false;
    if (!userId) throw new Error('家電の保存先を確認してください。');
    await assertAccess();
    if (await transaction.getFirstAsync("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sharing_workspace_metadata'")) throw new Error('家電の個人保存先を確認してください。');
    const savedCopies = new Map<string, SavedSharedCopy>();
    const replacedManuals = new Set<string>();
    const existingManuals = new Set<string>();
    const ids = [...new Set(copies.map(copy => copy.appliance.id))];
    const digests = [...new Set(copies.flatMap(copy => copy.manual && copy.appliance.analysis.manualSource?.sha256 ? [copy.appliance.analysis.manualSource.sha256] : []))];
    for (let offset = 0; offset < ids.length; offset += 300) {
      const page = ids.slice(offset, offset + 300);
      for (const row of await transaction.getAllAsync<SavedSharedCopy>(`SELECT shared_id,source_digest,personal_id,manual_digest FROM appliance_shared_copies WHERE owner_uid=? AND group_id=? AND shared_id IN (${page.map(() => '?').join(',')})`, userId, groupId, ...page)) savedCopies.set(row.shared_id, row);
    }
    for (let offset = 0; offset < digests.length; offset += 300) {
      const page = digests.slice(offset, offset + 300);
      for (const row of await transaction.getAllAsync<{ sha256: string }>(`SELECT sha256 FROM appliance_manual_documents WHERE sha256 IN (${page.map(() => '?').join(',')})`, ...page)) existingManuals.add(row.sha256);
    }
    for (const { appliance, manual } of copies) {
      if (appliance.householdId !== `shared:${groupId}`) throw new Error('家電の共有元が一致しません。');
      const digest = sharedDocumentDigest(appliance);
      const savedCopy = savedCopies.get(appliance.id);
      const manualDigest = appliance.analysis.manualSource?.sha256;
      const id = retainedApplianceId(userId, groupId, appliance.id);
      // A historical appliance can arrive before a later retained PDF. Its metadata
      // fingerprint is unchanged, but the new document still belongs in this library.
      if (manualDigest && manual && !existingManuals.has(manualDigest)) {
        await assertAccess();
        const content = typeof manual === 'function' ? manual() : manual;
        if (content) {
          await storeApplianceManualInside(transaction, content, manualDigest);
          existingManuals.add(manualDigest);
          changed = true;
        }
      }
      if (savedCopy?.personal_id === id && savedCopy.source_digest === digest) {
        if (savedCopy.manual_digest === null) {
          await transaction.runAsync('UPDATE appliance_shared_copies SET manual_digest=? WHERE owner_uid=? AND group_id=? AND shared_id=?', manualDigest ?? '', userId, groupId, appliance.id);
        }
        continue;
      }
      changed = true;
      // Earlier mappings have no verified owner and can point at a private row.
      // Only this account's source-derived ID is updated here.
      await assertAccess();
      await transaction.runAsync(`INSERT INTO appliances (id, household_id, manufacturer, product_name, model_number, category, display_name,
        official_product_url, official_manual_url, analysis_json, created_at, updated_at, local_owner_uid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET product_name=excluded.product_name, category=excluded.category, official_product_url=excluded.official_product_url,
        official_manual_url=excluded.official_manual_url, analysis_json=excluded.analysis_json, updated_at=excluded.updated_at`,
      id, 'local-household', appliance.manufacturer ?? '', appliance.productName ?? '', appliance.modelNumber ?? '', appliance.category ?? null, appliance.displayName,
      appliance.officialProductUrl ?? null, appliance.officialManualUrl, JSON.stringify(appliance.analysis), appliance.createdAt, appliance.updatedAt, userId);
      await transaction.runAsync(`INSERT INTO appliance_shared_copies (owner_uid,group_id,shared_id,personal_id,source_digest,manual_digest) VALUES (?,?,?,?,?,?)
        ON CONFLICT(owner_uid,group_id,shared_id) DO UPDATE SET personal_id=excluded.personal_id, source_digest=excluded.source_digest, manual_digest=excluded.manual_digest`,
        userId, groupId, appliance.id, id, digest, manualDigest ?? '');
      if (savedCopy?.manual_digest && savedCopy.manual_digest !== manualDigest) replacedManuals.add(savedCopy.manual_digest);
      savedCopies.set(appliance.id, { shared_id: appliance.id, personal_id: id, source_digest: digest, manual_digest: manualDigest ?? '' });
    }
    for (const digest of replacedManuals) await removeUnreferencedApplianceManualInside(transaction, digest);
    await assertAccess();
    return changed;
  }));
}
