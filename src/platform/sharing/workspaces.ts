import { randomUUID } from 'expo-crypto';
import { GOOGLE_SYNC_STALE_ATTEMPT_MS } from '../../features/google-sync/sync-policy.ts';
import { deleteDatabaseAsync, openDatabaseAsync } from 'expo-sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { User } from 'firebase/auth';
import { getSharingServices, isSharingConfigured } from './firebase-services.ts';
import { nativeSharingCrypto } from './native-crypto.ts';
import { initializeNativeSignatureCache } from './signature-verification-cache.ts';
import { loadOrCreateSharingDeviceIdentity, loadSharingGroupKey, saveSharingGroupKey, sharingSecureVault } from './secure-store.ts';
import { openSharingDatabase, openSharingV2Database, sharingDatabaseDirectory, sharingDatabaseFilename, sharingDatabaseFileExists } from './database-location.ts';
import { createSharingCloud } from './firestore-cloud.ts';
import { nativeRecoveryLockWriter } from './account-device-api';
import { createSharedRoster, sharedRosterDigest } from '../../features/sharing/roster.ts';
import type { VerifiedSharedRoster } from '../../features/sharing/roster.ts';
import { canonicalJson } from '../../features/sharing/operations.ts';
import { wrapGroupKey, sharedDocumentDigest } from '../../features/sharing/crypto.ts';
import { createSharedSynchronizer } from '../../features/sharing/synchronizer.ts';
import { readCloudWorkspaceArchive, sharedWorkspaceProtocol, verifyWorkspaceArchive } from '../../features/sharing/workspace-protocol.ts';
import { createV2WorkspaceSession, V2WorkspaceMigrationRequiredError } from '../../features/sharing/v2/workspace-session.ts';
import { guardV2GroupController } from '../../features/sharing/v2/controller-access.ts';
import { v2ReadPoint } from '../../features/sharing/v2/view-point.ts';
import type { SharedWorkspace, LegacyMigrationWorkspace, V2SharedWorkspace, PendingSharedWorkspace } from './workspace-types.ts';
import type { SharedSyncDependencies, SharingSyncResult } from '../../features/sharing/synchronizer.ts';
import { createLiveLegacyMigration, v2WorkspaceDatabaseGeneration, verifyKnownLegacyHistory } from '../../features/sharing/v2/live-legacy-migration.ts';
import { checkpointRetainedHistory } from '../storage/history-checkpoint.ts';
import { createSharedGroupManager } from '../../features/sharing/group-manager.ts';
import { sharedAccessDisposition } from '../../features/sharing/access-state.ts';
import { createSharedJoinRequest, parseSharedInvitation } from '../../features/sharing/invitations.ts';
import { isSharedTimeZone, sharedLocalDate } from '../../features/sharing/group-clock.ts';
import { decodeSharingSelection, encodeSharingSelection } from '../../features/sharing/workspace-selection.ts';
import { prepareSharedWorkspaceSelection } from '../../features/sharing/workspace-initial-sync.ts';
import type { SharingSelection } from '../../features/sharing/workspace-selection.ts';
import { SharingAccessError, SharingKeyVersionError, SharingSchedulerVersionError } from '../../features/sharing/cloud-contract.ts';
import { sharingOwnerRecoveryEnabled } from '../../features/sharing/rollout.ts';
import { hasEndedSharingInvitation, initializeSharingRegistry, readCurrentSharingWorkspace, readSharingWorkspace, saveSharingWorkspace, updateSharingWorkspace, adoptConfirmedSharingWorkspace } from '../storage/sharing-registry.ts';
import type { SharingWorkspaceRecord } from '../storage/sharing-registry.ts';
import { initializeSharedProjection } from '../storage/sharing-projection.ts';
import { drainSharingLedger, initializeSharingLedger, loadSharedFacts, loadSharedReplica, readSharingCheckpoint } from '../storage/sharing-ledger.ts';
import { sharedRepositoryAdapter } from '../storage/shared-repository-adapter.ts';
import { drainPlannerDatabaseOperations, loadGoogleSyncState, LOCAL_HOUSEHOLD_ID, withPlannerDatabaseOperation } from '../storage/repository.ts';
import { createNativeApplianceRetention, reviewWithPersonalApplianceRetention } from './appliance-retention';
import { createV2HistoryRetentionRuntime } from '../../features/sharing/v2/history-retention-runtime.ts';
import { validateV2RetentionBody } from '../../features/sharing/v2/history-retention-schema.ts';
import type { VerifiedSharedSnapshot } from '../../features/sharing/snapshots';
import { removeRetainedLegacyArchive } from '../storage/retention-archives.ts';
import type { WorkspaceCopyOrigin } from '../../features/sharing/v2/workspace-copy-origin.ts';
import type { SignedWorkspaceCopy } from '../../features/sharing/v2/workspace-copy-source.ts';

export type { SharingSelection } from '../../features/sharing/workspace-selection.ts';
export type { SharedWorkspace } from './workspace-types.ts';
export type SharingChange = SharingSelection & { statusOnly?: boolean };
type Listener = (selection?: SharingChange) => void;
const listeners = new Set<Listener>();
let localPlanningRevision = 0;
export function sharingLocalPlanningRevision() { return localPlanningRevision; }
export function subscribeSharingChanges(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function changed(selection?: SharingChange) {
  if (!selection?.statusOnly) localPlanningRevision++;
  for (const listener of listeners) try { listener(selection); } catch { /* A view cannot invalidate a committed edit. */ }
}
export function notifySharingWorkspaceChanged() { changed(); }
const keyForScope = (selection: SharingSelection) => canonicalJson([selection.userId, selection.groupId]);
let registryPromise: Promise<SQLiteDatabase> | null = null;
const registryFilename = 'sharing-index.db';
function openSharingRegistry(): Promise<SQLiteDatabase> {
  if (!registryPromise) {
    const pending = (async () => { const db = await openDatabaseAsync(registryFilename, { useNewConnection: true }, await sharingDatabaseDirectory());
      try { await initializeSharingRegistry(db); return db; }
      catch (error) { await db.closeAsync().catch(() => undefined); throw error; }
    })(); registryPromise = pending;
    void pending.catch(() => { if (registryPromise === pending) registryPromise = null; });
  }
  return registryPromise;
}
export function sharingRegistryDatabase(options?: { presentationOnly?: boolean }): Promise<SQLiteDatabase> {
  const registry = openSharingRegistry();
  // An encrypted saved view never supplies authority. Its first frame need not
  // wait for the independent signature memo used by the verified live session.
  return options?.presentationOnly ? registry : registry.then(async db => {
    await initializeNativeSignatureCache(db);
    return db;
  });
}
export async function sharingSessionUser(): Promise<User | null> {
  if (!isSharingConfigured()) return null;
  const auth = getSharingServices().auth; await auth.authStateReady(); return auth.currentUser;
}
export async function enableSharingSession(): Promise<void> { await sharingSecureVault.setItem('sharing-enabled', 'true'); }
export async function hasSharingSessionEnabled(): Promise<boolean> { return await sharingSecureVault.getItem('sharing-enabled') === 'true'; }
async function hasPendingAccountDeviceRestoration(userId: string): Promise<boolean> {
  return Boolean(process.env.EXPO_PUBLIC_SHARING_ACCOUNT_DEVICE_API_URL?.trim()
    && await sharingSecureVault.getItem(`account-group-restore:${userId}`));
}
async function requireUser(expectedUserId?: string): Promise<User> {
  const user = await sharingSessionUser();
  if (!user) throw new SharingAccessError('共有グループ用のアカウントでログインしてください。');
  if (expectedUserId !== undefined && user.uid !== expectedUserId) throw new SharingAccessError('共有アカウントが変わりました。');
  return user;
}
function assertSharingIntentOwner(userId: string) {
  if (getSharingServices().auth.currentUser?.uid !== userId) throw new SharingAccessError('共有アカウントが変わりました。');
}
export async function readSharingSelection(): Promise<SharingSelection | null> {
  const saved = await sharingSecureVault.getItem('active-workspace'); if (!saved) return null;
  return decodeSharingSelection(saved);
}
export async function saveSharingSelection(selection: SharingSelection | null): Promise<void> {
  if (selection && (await requireUser()).uid !== selection.userId) throw new SharingAccessError('共有アカウントが一致しません。');
  if ((await sharingSecureVault.getItem('active-workspace')) === (selection ? encodeSharingSelection(selection) : null)) return;
  if (!selection) await sharingSecureVault.removeItem('active-workspace');
  else {
    const user = await requireUser();
    if (user.uid !== selection.userId) throw new SharingAccessError('共有アカウントが一致しません。');
    const workspace = await openSharedWorkspace(selection); const record = await workspace.record();
    if (!['active', 'creating'].includes(record.status)) throw new SharingAccessError('参加承認を完了してから切り替えてください。');
    if (workspace.protocol === null) throw new SharingAccessError('参加承認を完了してから切り替えてください。');
    await prepareSharedWorkspaceSelection(workspace, record); await workspace.drain();
    if ((await requireUser()).uid !== selection.userId) throw new SharingAccessError('共有アカウントが切り替わりました。');
    await sharingSecureVault.setItem('active-workspace', encodeSharingSelection(selection));
  }
  changed();
}
export async function currentSharingWorkspace(expectedUserId?: string): Promise<SharingWorkspaceRecord | null> {
  const user = expectedUserId === undefined ? await sharingSessionUser() : await requireUser(expectedUserId);
  if (!user) return null;
  const previous = await readSharingSelection();
  const registry = await sharingRegistryDatabase();
  let record: SharingWorkspaceRecord | null;
  try { record = await readCurrentSharingWorkspace(registry, user.uid, previous?.userId === user.uid ? previous.groupId : undefined); }
  catch (error) {
    if ((error as { code?: string })?.code !== 'sharing/ambiguous-current') throw error;
    if ((await sharingSessionUser())?.uid !== user.uid) throw new SharingAccessError('共有アカウントが変わりました。');
    const cloud = createSharingCloud(getSharingServices().firestore, user.uid, () => getSharingServices().auth.currentUser?.uid ?? null);
    const groupId = await cloud.readMembership();
    if ((await sharingSessionUser())?.uid !== user.uid) throw new SharingAccessError('共有アカウントが変わりました。');
    const known = groupId ? await readSharingWorkspace(registry, user.uid, groupId) : null;
    if (!known || ['left', 'removed'].includes(known.status)) throw error;
    // This chooses only the display scope. Normal open/sync still verifies its
    // locally pinned roster and approved device; historical data is untouched.
    record = await readCurrentSharingWorkspace(registry, user.uid, known.groupId);
  }
  if ((await sharingSessionUser())?.uid !== user.uid) throw new SharingAccessError('共有アカウントが変わりました。');
  return record;
}
export function sharingFailureMessage(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  const name = error && typeof error === 'object' && 'name' in error ? String(error.name) : '';
  if (name === 'GoogleAuthorizationCancelledError') return 'Googleにログインしてください。';
  if (code === 'auth/network-request-failed' || code === 'unavailable') return '通信できませんでした。';
  if (code === 'auth/operation-not-allowed') return 'この環境ではアカウントなしの共有を開始できません。';
  if (code === 'permission-denied' || code === 'sharing/access-denied') return 'グループの参加状況を確認してください。';
  if (code === 'resource-exhausted') return '同期待ち';
  if (code === 'unauthenticated' || code.startsWith('auth/')) return '共有アカウントでログインし直してください。';
  if (code === 'sharing/key-version-changed') return '共有の更新待ちです。';
  if (code === 'sharing/recovery-in-progress') return 'グループの復旧待ちです。';
  if (code === 'sharing/scheduler-version-mismatch') return 'LiFlowを更新してください。';
  if (code === 'sharing/invitation-rejected') return '参加が承認されませんでした。新しい招待コードで参加してください。';
  if (code === 'sharing/invitation-ended') return 'この招待は終了しました。新しい招待コードで参加してください。';
  return '同期できませんでした。';
}

const workspacePromises = new Map<string, Promise<SharedWorkspace>>();
/** Local-only discovery for private allocation. It never falls back to cloud membership lookup or synchronizes. */
export async function readLocalAdaptiveWorkspace(userId: string): Promise<V2SharedWorkspace | null> {
  if (getSharingServices().auth.currentUser?.uid !== userId) throw new SharingAccessError('本人のアカウントが変わりました。');
  const registry = await sharingRegistryDatabase(); const selection = await readSharingSelection();
  const record = await readCurrentSharingWorkspace(registry, userId, selection?.userId === userId ? selection.groupId : undefined);
  if (!record || !['active', 'creating'].includes(record.status)) return null;
  const archive = verifyWorkspaceArchive(record);
  if (!archive?.length || sharedWorkspaceProtocol(archive.at(-1)!) !== 2) return null;
  const key = keyForScope(record); let pending = workspacePromises.get(key);
  if (!pending) { pending = buildWorkspace(record); workspacePromises.set(key, pending);
    const owned = pending;
    void owned.catch(() => { if (workspacePromises.get(key) === owned) workspacePromises.delete(key); }); }
  const workspace = await pending;
  if (workspace.protocol !== 2 || getSharingServices().auth.currentUser?.uid !== userId) throw new SharingAccessError('本人の共有予定を確認してください。');
  return workspace;
}
export async function openSharedWorkspace(selection: SharingSelection): Promise<SharedWorkspace> {
  const current = await currentSharingWorkspace();
  if (current?.userId !== selection.userId || current.groupId !== selection.groupId) throw new SharingAccessError('現在所属しているグループを確認してください。');
  const key = keyForScope(selection); let promise = workspacePromises.get(key);
  if (!promise) { promise = buildWorkspace(selection); workspacePromises.set(key, promise);
    const pending = promise;
    void pending.catch(() => { if (workspacePromises.get(key) === pending) workspacePromises.delete(key); }); }
  return promise;
}
interface WorkspaceOpenContext {
  selection: SharingSelection; user: User; registry: SQLiteDatabase; record: SharingWorkspaceRecord;
  identity: Awaited<ReturnType<typeof loadOrCreateSharingDeviceIdentity>>; archive: VerifiedSharedRoster[] | null;
  cloud: ReturnType<typeof createSharingCloud>;
}
async function buildWorkspace(selection: SharingSelection): Promise<SharedWorkspace> {
  const user = await requireUser();
  if (user.uid !== selection.userId) throw new SharingAccessError('共有アカウントが切り替わりました。');
  const registry = await sharingRegistryDatabase(); const { userId, groupId } = selection;
  const record = await readSharingWorkspace(registry, userId, groupId);
  if (!record) throw new Error('共有グループが見つかりません。');
  if (['left', 'removed'].includes(record.status)) throw new SharingAccessError('この共有グループからは退出済みです。');
  const archive = verifyWorkspaceArchive(record);
  const protocol = archive ? sharedWorkspaceProtocol(archive.at(-1)!) : null;
  if (protocol === 2 && record.status === 'creating' && archive?.some(item => item.body.schemaVersion === 1)) throw new V2WorkspaceMigrationRequiredError();
  const identity = await loadOrCreateSharingDeviceIdentity(userId, record.localGeneration);
  if ((await requireUser()).uid !== userId) throw new SharingAccessError('共有アカウントが切り替わりました。');
  const { firestore, auth } = getSharingServices();
  const cloud = createSharingCloud(firestore, userId, () => auth.currentUser?.uid ?? null,
    { ownerRecoveryEnabled: sharingOwnerRecoveryEnabled(), writeRecoveryLock: nativeRecoveryLockWriter(auth, userId) });
  const context = { selection, user, registry, record, identity, archive, cloud };
  const approved = archive?.at(-1)?.body.members.some((member) => member.userId === userId && member.devices.some((device) => device.identity.deviceId === identity.deviceId));
  if (!protocol || record.status === 'joining' && !approved) return buildPendingWorkspace(context);
  if (protocol === 2) return buildV2Workspace(context);
  return buildLegacyMigrationWorkspace(context);
}

async function buildLegacyMigrationWorkspace(context: WorkspaceOpenContext): Promise<LegacyMigrationWorkspace> {
  const { selection, registry, identity, cloud } = context; const { userId, groupId } = selection;
  let record = context.record;
  const generation = record.localGeneration;
  let roster = context.archive?.at(-1);
  const database = await openSharingDatabase(userId, groupId, generation);
  try {
    if (getSharingServices().auth.currentUser?.uid !== userId) throw new SharingAccessError('共有アカウントが切り替わりました。');
    await initializeSharedProjection(database, { ...selection, householdId: LOCAL_HOUSEHOLD_ID });
    await initializeSharingLedger(database);
    const assertGeneration = (current: SharingWorkspaceRecord) => { if (current.localGeneration !== generation) throw new SharingAccessError('再参加前のデータは読み取り専用で保持されています。'); };
    const assertAccount = () => { if (getSharingServices().auth.currentUser?.uid !== userId) throw new SharingAccessError('この共有グループは現在編集できません。'); };
    const readRecord = async () => {
      assertAccount();
      const latest = await readSharingWorkspace(registry, userId, groupId);
      assertAccount();
      if (!latest) throw new Error('共有グループが見つかりません。');
      assertGeneration(latest);
      record = latest;
      return latest;
    };
    const update = async (change: (prior: SharingWorkspaceRecord) => SharingWorkspaceRecord) => {
      assertAccount();
      record = await updateSharingWorkspace(registry, userId, groupId, (prior) => {
        assertAccount();
        assertGeneration(prior);
        return change(prior);
      });
      assertAccount(); changed(selection); return record;
    };
    let sync: (options?: { force?: boolean; budgetMs?: number }) => Promise<SharingSyncResult>;
    // A migration imports authenticated facts only. It never mounts a legacy planner or recalculates a legacy schedule.
    const project: SharedSyncDependencies['project'] = async (_transaction, replica) => {
      assertAccount();
      if (replica.groupId !== groupId) throw new SharingAccessError('移行するグループが一致しません。');
    };
    const deps: SharedSyncDependencies = { ...selection, database, identity, crypto: nativeSharingCrypto, cloud, readRecord,
      saveArchive: async (archive) => {
        assertAccount();
        const next = archive.at(-1)!;
        record = await updateSharingWorkspace(registry, userId, groupId, (previous) => {
          assertAccount(); assertGeneration(previous);
          if ((previous.rosterArchive.at(-1)?.body.revision ?? 0) > next.body.revision) throw new Error('Membership changed concurrently');
          return { ...previous, rosterArchive: archive };
        }); assertAccount(); roster = next; context.archive = archive;
      },
      readKey: (version) => loadSharingGroupKey(userId, groupId, version), saveKey: (version, bytes) => saveSharingGroupKey(userId, groupId, version, bytes),
      project, serialized: (work) => withPlannerDatabaseOperation(database, work), changed: () => changed(selection) };
    const synchronizer = createSharedSynchronizer(deps);
    const manager = createSharedGroupManager({ ...deps, sync: (options) => synchronizer.sync(options), withMaintenance: synchronizer.withMaintenance, makeId: randomUUID,
      markLeft: async () => { await update((previous) => ({ ...previous, status: 'left', lastErrorCode: null })); } });
    let serviceRun: Promise<SharingSyncResult> | null = null;
    let runRequested = false;
    let forceRequested = false;
    sync = (options = {}) => {
      if (serviceRun) {
        runRequested = true;
        forceRequested ||= Boolean(options.force);
        return serviceRun;
      }
      const pending = (async () => {
        try {
          const current = await readRecord();
          if (['left', 'removed'].includes(current.status)) throw new SharingAccessError('このグループからは退出済みです。');
          if (current.status === 'creating') throw new Error('旧形式の未送信データは端末に保持しています。新しいグループはv2で作成してください。');
          if (current.status === 'joining') await submitWorkspaceJoin(context, current);
          let result;
          try { result = await synchronizer.sync(options); }
          catch (error) {
            if (!(error instanceof SharingKeyVersionError) || roster?.body.ownerDeviceId !== identity.deviceId) throw error;
            await manager.repairDepartures(); result = await synchronizer.sync(options);
          }
          if (!result.waitingForApproval) {
            const replica = await loadSharedReplica(database, groupId);
            const name = replica.entities.find((entity) => entity.entityType === 'settings' && entity.entityId === 'settings')?.fields.name;
            await update((previous) => ({ ...previous, status: 'active', displayName: typeof name === 'string' ? name : previous.displayName,
              lastSuccessfulSyncAt: Date.now(), lastErrorCode: null }));
          }
          return result;
        } catch (error) {
          const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'sharing/failed';
          const disposition = sharedAccessDisposition({ errorCode: code, currentAccountUserId: getSharingServices().auth.currentUser?.uid ?? null,
            userId, deviceId: identity.deviceId, status: record?.status, roster });
          let removed = disposition === 'removed';
          if (disposition === 'check-membership') {
            try { removed = !await cloud.hasMembership(groupId); } catch { /* A network error does not prove removal. */ }
          }
          await update((previous) => ({ ...previous, ...(removed ? { status: 'removed' as const } : {}), lastErrorCode: code })).catch(() => undefined);
          throw error;
        }
      })(); serviceRun = pending;
      void pending.finally(() => {
        if (serviceRun === pending) serviceRun = null; changed(selection);
        if (runRequested) { const force = forceRequested; runRequested = false; forceRequested = false;
          setTimeout(() => { void sync({ force }).catch(() => undefined); }, 0); }
      }).catch(() => undefined); return pending;
    };
    const catchUp = sync;
    const migration = createLiveLegacyMigration({ ...deps, catchUp: () => catchUp({ force: true, budgetMs: 120_000 }),
      archive: () => context.archive ?? [], makeId: randomUUID, assertAccess: assertAccount,
      openTarget: generation => openSharingV2Database(userId, groupId, generation),
      readPreparedKey: async id => {
        const value = await sharingSecureVault.getItem(`migration-key:${userId}:${groupId}:${id}`);
        if (value === null) return null;
        if (!/^[a-f0-9]{64}$/u.test(value)) throw new Error('移行鍵を確認してください。');
        return new Uint8Array(value.match(/../gu)!.map(part => parseInt(part, 16)));
      },
      savePreparedKey: (id, key) => sharingSecureVault.setItem(`migration-key:${userId}:${groupId}:${id}`, Array.from(key, byte => byte.toString(16).padStart(2, '0')).join('')),
      activate: async (archive, v2Migration) => {
        assertAccount();
        await update(previous => ({ ...previous, rosterArchive: archive, v2Migration, lastErrorCode: null }));
        workspacePromises.delete(keyForScope(selection)); changed(selection);
      } });
    return { ...selection, protocol: 'migration', database, cloud, identity, manager: null, migration,
      record: readRecord, drain: () => drainPlannerDatabaseOperations(database),
      readOverview: async () => { throw new Error('履歴・設定を引き継ぐため、管理者によるv2への移行が必要です。'); },
      roster: () => roster, checkpoint: () => readSharingCheckpoint(database, groupId),
      watch: (callback, failed) => cloud.watch(groupId, callback, failed),
      cancelJoinRequest: async () => { throw new Error('移行する参加状態を確認してください。'); }, maintainHistory: async () => {},
      sync: async (options = {}) => {
        const metadata = await cloud.readGroup(groupId); assertAccount();
        if (metadata.roster.body.schemaVersion === 2) {
          const archive = await readCloudWorkspaceArchive(await readRecord(), metadata.roster, cloud.readRoster);
          assertAccount();
          await deps.saveArchive(archive);
          workspacePromises.delete(keyForScope(selection));
          changed(selection);
          const next = await openSharedWorkspace(selection); return next.sync(options);
        }
        // No legacy edits or private Google sync run here. Only pre-existing outbox/history is drained for conversion.
        return catchUp(options);
      } };

  } catch (error) {
    await database.closeAsync().catch(() => undefined);
    throw error;
  }
}

/** Registry writes stay bound to the account and approved local generation that opened this session. */
function workspaceRegistryAccess(context: WorkspaceOpenContext) {
  const { selection: { userId, groupId }, registry } = context;
  const generation = context.record.localGeneration;
  let record = context.record; let archive = context.archive; let retired = false;
  const assertAccount = () => {
    if (retired) throw new SharingAccessError('表示する所属グループが更新されています。');
    if (getSharingServices().auth.currentUser?.uid !== userId) throw new SharingAccessError('共有アカウントが切り替わりました。');
  };
  const assertGeneration = (current: SharingWorkspaceRecord) => { if (current.localGeneration !== generation) throw new SharingAccessError('再参加前のデータは読み取り専用で保持されています。'); };
  const readRecord = async () => {
    assertAccount();
    const current = await readSharingWorkspace(registry, userId, groupId);
    assertAccount();
    if (!current) throw new Error('共有グループが見つかりません。');
    assertGeneration(current);
    record = current;
    return record;
  };
  const update = async (change: (prior: SharingWorkspaceRecord) => SharingWorkspaceRecord) => {
    const previous = canonicalJson(record);
    const { lastSuccessfulSyncAt: _lastSync, ...beforeContent } = record;
    assertAccount();
    record = await updateSharingWorkspace(registry, userId, groupId, (prior) => {
      assertAccount();
      assertGeneration(prior);
      return change(prior);
    });
    const { lastSuccessfulSyncAt: _nextSync, ...afterContent } = record;
    assertAccount();
    if (canonicalJson(record) !== previous) changed({ ...context.selection, statusOnly: canonicalJson(beforeContent) === canonicalJson(afterContent) });
    return record;
  };
  const saveArchive = async (next: VerifiedSharedRoster[]) => {
    const latest = next.at(-1);
    if (!latest || latest.body.groupId !== groupId) throw new SharingAccessError('共有グループが一致しません。');
    await update((prior) => {
      if ((prior.rosterArchive.at(-1)?.body.revision ?? 0) > latest.body.revision) throw new Error('Membership changed concurrently');
      return { ...prior, rosterArchive: next };
    }); archive = next;
  };
  const assertWritable = () => {
    assertAccount(); assertGeneration(record);
    if (!['active', 'creating', 'joining'].includes(record.status)) throw new SharingAccessError('この共有グループは現在編集できません。');
  };
  const cancelJoinRequest = async () => {
    const current = await readRecord();
    if (current.status !== 'joining' || !current.join) throw new Error('参加申請が見つかりません。');
    if (!await context.cloud.cancelOwnJoinRequest(current.join.invitation, current.join.request)) throw new Error('参加は承認済みです。同期してからメンバー・端末の管理で解除してください。');
    await update((prior) => ({ ...prior, status: 'left', lastErrorCode: null }));
    if (current.copyOrigin) await context.cloud.bindMembership(current.copyOrigin.groupId);
  };
  return { assertAccount, assertWritable, readRecord, update, saveArchive, cancelJoinRequest, record: () => record, archive: () => archive, retire: () => { retired = true; } };
}

async function submitWorkspaceJoin(context: WorkspaceOpenContext, record: SharingWorkspaceRecord): Promise<void> {
  if (!record.join) throw new Error('参加要求が見つかりません。');
  const { invitation, request } = record.join;
  try {
    await context.cloud.submitJoinRequest(invitation, request);
  } catch (error) {
    const actual = await context.cloud.readInvitation(invitation.body.inviteId).catch(async cause => {
      if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'sharing/invitation-ended') {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'sharing/invitation-ended') throw error;
        // The invite can disappear between a failed request and this read.
        // Retry the confirmed-missing path to recover an intervening approval.
        await context.cloud.submitJoinRequest(invitation, request);
        return null;
      }
      if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'permission-denied') {
        // Prove that this account can still read its own membership before
        // interpreting the invitation-specific denial as a closed link.
        await context.cloud.readMembership();
        throw Object.assign(new Error('この招待は終了しました。新しい招待コードで参加してください。'), { code: 'sharing/invitation-ended' });
      }
      throw error;
    });
    if (actual && (actual.status !== 'used' || actual.usedBy !== context.selection.userId)) throw error;
  }
}

function buildPendingWorkspace(context: WorkspaceOpenContext): PendingSharedWorkspace {
  const access = workspaceRegistryAccess(context);
  let running: Promise<SharingSyncResult> | null = null;
  const waiting = (): SharingSyncResult => ({ sent: 0, received: 0, pending: 0, waitingForApproval: true, complete: false });
  const ended = (record: SharingWorkspaceRecord) => record.lastErrorCode === 'sharing/invitation-rejected' || record.lastErrorCode === 'sharing/invitation-ended';
  const workspace: PendingSharedWorkspace = { ...context.selection, protocol: null, database: null, manager: null, cloud: context.cloud, identity: context.identity,
    record: access.readRecord, roster: () => access.archive()?.at(-1), drain: async () => {}, cancelJoinRequest: access.cancelJoinRequest,
    checkpoint: async () => ({ cursor: null, sequence: 0, snapshotId: null, lastSuccessfulSyncAt: null, pendingCount: 0 }),
    readOverview: async () => { throw new SharingAccessError('参加承認と初回同期を完了してください。'); }, maintainHistory: async () => {},
    watch(callback, failed) {
      const record = access.record();
      return record.join && !ended(record) ? context.cloud.watchPendingJoin(record.join.invitation, callback, failed) : () => {};
    },
    sync(options = {}) {
      if (running) return running;
      const task = (async () => {
        const current = await access.readRecord();
        if (current.status !== 'joining') throw new SharingAccessError('参加申請の状態を確認してください。');
        if (ended(current)) {
          return { sent: 0, received: 0, pending: 0, waitingForApproval: false, complete: true };
        }
        await submitWorkspaceJoin(context, current); access.assertAccount();
        let metadata;
        try { metadata = await context.cloud.readGroup(context.selection.groupId); }
        catch (error) {
          access.assertAccount();
          const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
          if (['permission-denied', 'sharing/access-denied'].includes(code)) return waiting();
          throw error;
        }
        const archive = await readCloudWorkspaceArchive(await access.readRecord(), metadata.roster, context.cloud.readRoster);
        access.assertAccount();
        await access.saveArchive(archive);
        if (!archive.at(-1)!.body.members.some((member) => member.userId === context.selection.userId && member.devices.some((device) => device.identity.deviceId === context.identity.deviceId))) return waiting();
        const cacheKey = keyForScope(context.selection);
        const cached = workspacePromises.get(cacheKey);
        if (cached && await cached === workspace && workspacePromises.get(cacheKey) === cached) workspacePromises.delete(cacheKey);
        const opened = await openSharedWorkspace(context.selection);
        if (opened.protocol === null) return waiting();
        return opened.sync(options);
      })(); running = task;
      void task.catch(async (error) => {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'sharing/failed';
        await access.update((prior) => ({ ...prior, lastErrorCode: code })).catch(() => undefined);
      }).finally(() => { if (running === task) running = null; changed(context.selection); });
      return task;
    } };
  return workspace;
}

async function buildV2Workspace(context: WorkspaceOpenContext): Promise<V2SharedWorkspace> {
  const { selection, identity, cloud, user } = context; const { userId, groupId } = selection;
  const access = workspaceRegistryAccess(context); access.assertWritable();
  const databaseGeneration = v2WorkspaceDatabaseGeneration(context.record, context.archive ?? []);
  const database = await openSharingV2Database(userId, groupId, databaseGeneration);
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let refreshIntegrations: ((localChange?: boolean) => void) | undefined;
  let syncDeadline: number | null = null;
  let membershipBound = false;
  try {
    access.assertWritable();
    if (process.env.EXPO_PUBLIC_SHARING_EPHEMERAL_DELIVERY === '1') {
      const { createSharedDeliveryArchive } = await import('../storage/sharing-delivery-archive');
      const archive = await createSharedDeliveryArchive(database, groupId, work => withPlannerDatabaseOperation(database, work), access.assertWritable);
      cloud.setDeliveryArchive(identity, archive, () => access.archive() ?? [], () => readSharingCheckpoint(database, groupId));
    }
    let sync!: V2SharedWorkspace['sync'];
    const finishLocalHistoryRetention = async (snapshot: VerifiedSharedSnapshot) => {
      if (!snapshot.base.retention) return;
      const body = validateV2RetentionBody(snapshot.base.retention.proposal.operation.payload.checkpoint);
      const marker = { cutoff: body.cutoff, throughSequence: body.throughSequence, digest: sharedDocumentDigest(body) };
      const record = await access.readRecord(); access.assertWritable();
      if (record.historyRetention?.digest !== marker.digest) {
        await access.update(prior => ({ ...prior, historyRetention: marker }));
      }
      // Retry the purge after a process interruption between saving the marker and deleting the old cache.
      const { clearSharedStartupDisplay } = await import('./startup-display');
      const { startupDisplayScope } = await import('../../features/planner/startup-display');
      await clearSharedStartupDisplay(userId, groupId, startupDisplayScope(await access.readRecord()));
      if (record.v2Migration && access.archive()?.some(epoch => epoch.body.schemaVersion === 1)) {
        const generations = [...new Set([record.localGeneration ?? 'initial', ...record.archivedLocalGenerations ?? []])];
        for (const value of generations) {
          const generation = value === 'initial' ? undefined : value;
          const filename = sharingDatabaseFilename(userId, groupId, generation);
          await removeRetainedLegacyArchive({ snapshot, groupId, archive: access.archive()!,
            exists: () => sharingDatabaseFileExists(filename), open: () => openSharingDatabase(userId, groupId, generation),
            remove: async () => { await deleteDatabaseAsync(filename, await sharingDatabaseDirectory()); },
            assertAccess: async () => { await access.readRecord(); access.assertWritable(); } });
        }
      }
      await checkpointRetainedHistory(database, groupId, marker.digest);
    };
    const legacyKeyStore = {
      readLegacy: (version: number) => loadSharingGroupKey(userId, groupId, version),
      saveLegacy: (version: number, key: Uint8Array) => saveSharingGroupKey(userId, groupId, version, key),
    };
    const activeFamilyKeys = process.env.EXPO_PUBLIC_SHARING_KEY_ENROLLMENT === '1'
      ? (await import('./active-family-keys.ts')).createActiveFamilyKeys({ ...legacyKeyStore,
        firestore: getSharingServices().firestore, groupId, userId, identity, crypto: nativeSharingCrypto, vault: sharingSecureVault,
        archive: () => access.archive() ?? [], check: access.assertAccount,
        receivingKem: async () => (await import('./native-xwing.ts')).getNativeSharingXWing() }) : undefined;
    const openedSession = await createV2WorkspaceSession({ ...selection, database, householdId: 'shared-v2', identity, crypto: nativeSharingCrypto, cloud,
      readRecord: access.readRecord, saveArchive: access.saveArchive, archive: () => access.archive() ?? [],
      activeFamilyKeys, readKey: activeFamilyKeys?.readKey ?? legacyKeyStore.readLegacy, saveKey: activeFamilyKeys?.saveKey ?? legacyKeyStore.saveLegacy,
      serialized: (work) => withPlannerDatabaseOperation(database, work), changed: () => changed(selection), assertCurrentAccount: access.assertAccount,
      assertWritable: access.assertWritable, makeId: randomUUID, creationKind: context.record.creation?.kind,
      pinMigration: async pin => {
        if (!databaseGeneration) throw new V2WorkspaceMigrationRequiredError();
        await access.update(prior => ({ ...prior, v2Migration: { databaseGeneration, ...pin } }));
      },
      pinCopyOrigin: async origin => { await access.update(prior => ({ ...prior, copyOrigin: origin })); },
      verifyMigrationHistory: async snapshot => {
        const legacy = await openSharingDatabase(userId, groupId, context.record.localGeneration);
        try {
          const table = await legacy.getFirstAsync("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sharing_operations'");
          if (table) await verifyKnownLegacyHistory(legacy, groupId, snapshot);
        } finally { await legacy.closeAsync(); }
      },
      afterRetentionApplied: finishLocalHistoryRetention,
      markLeft: async () => { await access.update((prior) => ({ ...prior, status: 'left', lastErrorCode: null })); },
      afterCommit: () => {
        changed(selection); if (syncDeadline === null) refreshIntegrations?.(true);
        const deadline = syncDeadline; clearTimeout(debounce);
        debounce = setTimeout(() => {
          if (!sync) return;
          const remaining = deadline === null ? undefined : deadline - Date.now();
          if (remaining !== undefined && remaining < 1_000) return;
          void sync(remaining === undefined ? {} : { budgetMs: remaining }).catch(() => undefined);
        }, 350);
      } });
    const retention = createNativeApplianceRetention({ database, repository: openedSession.repository, assertAccess: () => openedSession.assertCurrentAccess(false) });
    const baseController = openedSession.controller;
    const session = { ...openedSession, controller: guardV2GroupController({ ...baseController, actions: { ...baseController.actions,
      reviewAppliance: input => reviewWithPersonalApplianceRetention(() => baseController.actions.reviewAppliance(input),
        retention, () => openedSession.assertCurrentAccess(false)),
    } }, openedSession.assertCurrentAccess) };
    const historyRetention = createV2HistoryRetentionRuntime({ repository: session.repository, manager: session.manager,
      sync: session.synchronizer.sync, readOriginals: () => loadSharedFacts(database, groupId),
      assertAccess: async () => {
        await session.assertCurrentAccess(false);
        await session.repository.withPrivateStorage(async tx => {
          if (await tx.getFirstAsync("SELECT name FROM sqlite_master WHERE type='table' AND name='sharing_v2_recovery_review'")
            && await tx.getFirstAsync("SELECT 1 FROM sharing_v2_recovery_review WHERE status='review' AND cancelled=0")) throw new Error('復旧の確認を終えてから履歴を整理します。');
        });
      }, makeId: randomUUID,
      readHead: async () => {
        const { group, roster } = await cloud.readGroup(groupId);
        const checkpoint = await readSharingCheckpoint(database, groupId);
        const locked = cloud.ownerRecoveryEnabled ? await cloud.readRecoveryLock(groupId) : null;
        return { sequence: group.headSequence, localSequence: checkpoint.sequence, rotationRequired: group.rotationRequired || Boolean(locked),
          rosterDigest: sharedRosterDigest(roster) };
      } });
    const maintainHistory = async (budgetMs = 120_000) => {
      const deadline = Date.now() + budgetMs;
      const remaining = () => {
        const left = deadline - Date.now();
        if (left < 1000) throw new Error('履歴の整理は次回同期で続けます。');
        return left;
      };
      if (access.record().status !== 'active') return;
      await historyRetention.run(remaining());
      const state = await session.repository.readState(); remaining();
      if (state.replica.retention) {
        const saved = await database.getFirstAsync<{ snapshot_json: string }>('SELECT snapshot_json FROM sharing_snapshot_state WHERE group_id=?', groupId);
        if (saved) await finishLocalHistoryRetention(JSON.parse(saved.snapshot_json));
      }
      if (access.archive()?.at(-1)?.body.ownerDeviceId !== identity.deviceId) return;
      if (state.replica.retention) {
        const body = validateV2RetentionBody(state.replica.retention.proposal.operation.payload.checkpoint);
        const ids = new Set(state.replica.operations.map(op => op.operationId));
        for (let pass = 0; pass < 32 && remaining() >= 1000; pass++) {
          const result = await cloud.compactCertifiedHistory(groupId, body, ids, remaining);
          if (!result.pending) break;
        }
      }
      const { group } = await cloud.readGroup(groupId);
      remaining();
      if (group.rotationRequired) return;
      if (group.headSequence - group.snapshotThroughSequence >= 256 && !await cloud.minimumStorageActive(groupId)) await session.manager.publishSnapshot(remaining());
      remaining(); await cloud.compactHistory(groupId, Date.now(), remaining);
    };
    let reminderPromise: Promise<import('../../features/sharing/v2/reminder-runtime').V2ReminderRuntime> | undefined;
    let taskPromise: Promise<import('../../features/sharing/v2/google-tasks-runtime').V2GoogleTaskRuntime> | undefined;
    const assertNativeAccess = async () => {
      const record = await access.readRecord(); access.assertWritable();
      if (record.status !== 'active') throw new SharingAccessError('共有連携の参加状態を確認してください。');
    };
    const reminders = () => {
      if (!reminderPromise) {
        const pending = import('./v2-reminders').then(module => module.createNativeV2Reminders({ database, ...selection, repository: session.repository, controller: session.controller, assertAccess: assertNativeAccess }));
        reminderPromise = pending;
        void pending.catch(() => { if (reminderPromise === pending) reminderPromise = undefined; });
      }
      return reminderPromise;
    };
    const googleTasks = () => {
      if (!taskPromise) {
        const pending = import('./v2-google-tasks').then(module => module.createNativeV2GoogleTasks({ repository: session.repository, ...selection, assertAccess: assertNativeAccess }));
        taskPromise = pending;
        void pending.catch(() => { if (taskPromise === pending) taskPromise = undefined; });
      }
      return taskPromise;
    };
    let calendarPromise: Promise<import('../../features/calendar/shared-google-export').SharedGoogleCalendarExport> | undefined;
    const googleCalendar = () => {
      if (!calendarPromise) {
        const pending = import('./v2-google-calendar').then(module => module.createNativeV2GoogleCalendar({ repository: session.repository, ...selection, assertAccess: assertNativeAccess }));
        calendarPromise = pending;
        void pending.catch(() => { if (calendarPromise === pending) calendarPromise = undefined; });
      }
      return calendarPromise;
    };
    let apple: ReturnType<typeof appleCalendar> | undefined;
    function appleCalendar(): Promise<ReturnType<typeof import('../apple-calendar/shared-runtime').nativeSharedApple>> {
      if(process.env.EXPO_OS!=='ios') return Promise.resolve(null);
      return apple ??= import('../apple-calendar/shared-runtime').then(module=>module.nativeSharedApple({
        repository:session.repository,...selection,assertAccess:assertNativeAccess,
      })).catch(error=>{apple=undefined;throw error;});
    }
    refreshIntegrations = localChange => {
      if(process.env.EXPO_OS==='ios') void appleCalendar().then(runtime=>runtime?.sync()).catch(()=>{});
      void retention.refresh().catch(() => undefined);
      void reminders().then(runtime => runtime.synchronize()).catch(() => undefined);
      void googleTasks().then(runtime => runtime.synchronize({ localChange })).catch(() => undefined);
      void googleCalendar().then(runtime => runtime.synchronize()).catch(() => undefined);
    };
    let running: Promise<SharingSyncResult> | null = null;
    let requested = false;
    let forceRequested = false;
    let familyKeyPreparationRequested = false;
    let unboundedRequested = false; let requestedDeadline: number | undefined;
    sync = (options = {}) => {
      if (running) {
        requested = true; forceRequested ||= Boolean(options.force);
        familyKeyPreparationRequested ||= options.prepareFamilyKeys === true;
        if (options.budgetMs === undefined) unboundedRequested = true;
        else requestedDeadline = Math.min(requestedDeadline ?? Infinity, Date.now() + options.budgetMs);
        return running;
      }
      clearTimeout(debounce); debounce = undefined;
      syncDeadline = options.budgetMs === undefined ? null : Date.now() + options.budgetMs;
      const task = (async () => {
        try {
          const current = await access.readRecord(); access.assertWritable();
          if (current.status === 'creating') {
            if (!current.creation) throw new Error('作成途中の共有グループを復旧できません。');
            try { await cloud.createGroup(access.archive()!.at(-1)!, current.creation.wrappedKey, current.copyOrigin); }
            catch (error) {
              if ((error as { code?: string }).code === 'permission-denied') {
                const membership = await cloud.readMembership().catch(() => null);
                if (membership && membership !== groupId) {
                  await access.update(prior => ({ ...prior, status: 'removed', lastErrorCode: 'sharing/membership-exists' }));
                  throw new SharingAccessError(current.copyOrigin && membership === current.copyOrigin.groupId
                    ? '元グループの共有状態が変わりました。同期して引き継ぎをやり直してください。'
                    : '別の端末でグループへの参加・作成が確定しています。この端末の未送信内容は保存しました。');
                }
              }
              throw error;
            }
            membershipBound = true;
            await access.update((prior) => ({ ...prior, status: 'active' }));
          } else if (current.status === 'active' && !membershipBound) {
            try { await cloud.bindMembership(groupId); membershipBound = true; }
            catch (error) {
              if (['sharing/access-denied', 'permission-denied'].includes((error as { code?: string }).code ?? '')) {
                const confirmed = await cloud.readMembership().catch(() => null);
                access.assertAccount();
                const known = confirmed && confirmed !== groupId ? await readSharingWorkspace(context.registry, userId, confirmed) : null;
                if (known?.status === 'active') {
                  // Verify the retained local view before replacing its display
                  // scope. Unknown/unapproved/empty workspaces cannot be adopted.
                  const nextKey = keyForScope(known); let candidate = workspacePromises.get(nextKey);
                  const created = !candidate; let next: SharedWorkspace | undefined;
                  if (!candidate) {
                    candidate = buildWorkspace(known);
                    workspacePromises.set(nextKey, candidate);
                  }
                  try {
                    next = await candidate;
                    if (next.protocol !== 2) throw error;
                    await next.readOverview();
                  }
                  catch {
                    if (workspacePromises.get(nextKey) === candidate) workspacePromises.delete(nextKey);
                    if (created && next?.database) await next.database.closeAsync().catch(() => undefined);
                    throw error;
                  }
                  await adoptConfirmedSharingWorkspace(context.registry, userId, groupId, known.groupId);
                  access.assertAccount();
                  access.retire(); workspacePromises.delete(keyForScope(selection));
                  await saveSharingSelection({ userId, groupId: known.groupId });
                  changed({ userId, groupId: known.groupId });
                }
              }
              throw error;
            }
          } else if (current.status === 'joining') await submitWorkspaceJoin(context, current);
          const remainingOptions = () => {
            if (syncDeadline === null) return options;
            const remaining = syncDeadline - Date.now();
            if (remaining < 1000) throw new Error('今回の同期時間を使い切りました。未送信内容を保持し、次の機会に再送します。');
            return { ...options, budgetMs: remaining };
          };
          let result;
          try { result = await session.synchronizer.sync(remainingOptions()); }
          catch (error) {
            if (!(error instanceof SharingKeyVersionError) || access.archive()?.at(-1)?.body.ownerDeviceId !== identity.deviceId) throw error;
            await session.manager.repairDepartures();
            result = await session.synchronizer.sync(remainingOptions());
          }
          if (!result.waitingForApproval && result.complete) {
            const initialState = await session.repository.readState();
            const initialAt = v2ReadPoint(initialState.assessment.view, initialState.archive.at(-1)!);
            if (!initialState.assessment.view.field('groupPolicy', 'policy', 'configuration', initialAt)
              || typeof initialState.assessment.view.field('settings', 'settings', 'timeZone', initialAt)?.value !== 'string') return { ...result, complete: false };
            const created = await session.repository.commitCurrent(async (state) => {
              const at = v2ReadPoint(state.assessment.view, state.archive.at(-1)!);
              return state.assessment.view.field('member', userId, 'displayName', at) ? [] : [{ operationId: randomUUID(), entityType: 'member', entityId: userId,
                operationType: 'patch', payload: { userId, displayName: user.displayName?.trim() || 'メンバー' } }];
            });
            if (created.length) result = await session.synchronizer.sync({ ...remainingOptions(), force: true });
            if (current.copyOrigin && await session.completeWorkspaceCopy()) result = await session.synchronizer.sync({ ...remainingOptions(), force: true });
            const state = await session.repository.readState();
            const at = v2ReadPoint(state.assessment.view, state.archive.at(-1)!);
            let name: unknown;
            try { name = state.assessment.view.field('settings', 'settings', 'name', at)?.value; } catch { /* Preserve a conflict for explicit review. */ }
            await access.update((prior) => ({ ...prior, status: 'active', displayName: typeof name === 'string' ? name : prior.displayName,
              lastSuccessfulSyncAt: Date.now(), lastErrorCode: null }));
          }
          if (!result.waitingForApproval && result.complete && (syncDeadline === null || syncDeadline - Date.now() >= 1000)) {
            try { await retention.refresh(syncDeadline === null ? undefined : syncDeadline - Date.now()); }
            catch { access.assertWritable(); /* Retry the independent personal copy at the next sync. */ }
          }
          return result;
        } catch (error) {
          const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'sharing/failed';
          const disposition = sharedAccessDisposition({ errorCode: code, currentAccountUserId: getSharingServices().auth.currentUser?.uid ?? null,
            userId, deviceId: identity.deviceId, status: access.record().status, roster: access.archive()?.at(-1) });
          let removed = disposition === 'removed';
          if (disposition === 'check-membership') try { removed = !await cloud.hasMembership(groupId); } catch { /* Offline is not removal. */ }
          await access.update((prior) => ({ ...prior, ...(removed ? { status: 'removed' as const } : {}), lastErrorCode: code })).catch(() => undefined);
          if (removed) void import('./v2-reminders').then(module => module.clearV2RemindersForScope(userId, groupId)).catch(() => undefined);
          throw error;
        }
      })(); running = task;
      void task.finally(() => { if (running === task) {
        running = null;
        syncDeadline = null;
      } changed({ ...selection, statusOnly: true });
        // The bounded coordinator refreshes reminders once with its actual remaining time.
        if (options.budgetMs === undefined) refreshIntegrations?.();
        if (requested) {
          const force = forceRequested;
          const prepareFamilyKeys = familyKeyPreparationRequested;
          const unbounded = unboundedRequested;
          const deadline = requestedDeadline;
          requested = false;
          forceRequested = false;
          familyKeyPreparationRequested = false;
          unboundedRequested = false;
          requestedDeadline = undefined;
          setTimeout(() => {
            const remaining = unbounded || deadline === undefined ? undefined : deadline - Date.now();
            if (remaining !== undefined && remaining < 1_000) return;
            void sync(remaining === undefined ? { force, prepareFamilyKeys } : { force, budgetMs: remaining, prepareFamilyKeys }).catch(() => undefined);
          }, 0);
        }
      }).catch(() => undefined); return task;
    };
    const synchronize = sync;
    const maintenanceFollowups = new WeakSet<Promise<unknown>>();
    let enrollmentFollowup: Promise<unknown> | undefined;
    async function prepareKeyEnrollment() {
      access.assertWritable();
      const current = access.archive()?.at(-1);
      if (!current?.body.members.find(member => member.userId === userId)?.devices.some(device => device.identity.deviceId === identity.deviceId)) return;
      const { getNativeSharingXWing } = await import('./native-xwing.ts');
      const kem = getNativeSharingXWing();
      if (!kem) return;
      const { createFamilyKeyEnrollment } = await import('./family-key-enrollment.ts');
      access.assertWritable();
      const preparation = createFamilyKeyEnrollment({ firestore: getSharingServices().firestore, current, identity, userId,
        checkAccount: access.assertWritable, crypto: nativeSharingCrypto, kem, vault: sharingSecureVault });
      if (await preparation.advance() === 'all-confirmed') await preparation.stageActivation(() => session.manager.prepareFamilyActivation());
    }
    sync = options => {
      const task = synchronize(options);
      if (process.env.EXPO_PUBLIC_SHARING_KEY_ENROLLMENT === '1' && options?.force
        && (options.prepareFamilyKeys || options.budgetMs === undefined) && !enrollmentFollowup) {
        const followup = task.then(async result => {
          if (!result.waitingForApproval && result.complete) await prepareKeyEnrollment();
        });
        enrollmentFollowup = followup;
        void followup.catch(() => undefined).finally(() => { if (enrollmentFollowup === followup) enrollmentFollowup = undefined; });
      }
      if (options?.budgetMs === undefined && !maintenanceFollowups.has(task)) {
        maintenanceFollowups.add(task);
        void task.then(result => {
          if (!result.waitingForApproval && result.complete) return maintainHistory(60_000);
        }).catch(() => undefined);
      }
      return task;
    };
    return { ...selection, protocol: 2, database, session, identity, cloud, manager: session.manager, sync, reminders, googleTasks, googleCalendar, appleCalendar, record: access.readRecord,
      roster: () => access.archive()?.at(-1), checkpoint: () => readSharingCheckpoint(database, groupId),
      drain: async () => {
        await drainPlannerDatabaseOperations(database);
        await drainSharingLedger(database);
      }, cancelJoinRequest: access.cancelJoinRequest,
      watch: (callback, failed) => cloud.watch(groupId, callback, failed),
      async readOverview() {
        const model = await session.controller.readModel(({ timeZone }) => {
          const today = sharedLocalDate(new Date(), timeZone);
          return { from: today, through: today, asOfDate: today };
        });
        if (!model.plan.initialized) throw new Error('初回同期を完了してから共有グループを開いてください。');
        return { timeZone: model.plan.timeZone, members: model.plan.members.filter((member) => member.active).map((member) => ({ id: member.userId, displayName: member.displayName })),
          chores: model.plan.chores, hasConflicts: model.configurations.some((entry) => entry.candidates.length > 1),
          ...(model.recoverySummary ? { recoverySummary: model.recoverySummary } : {}) };
      },
      maintainHistory };
  } catch (error) {
    clearTimeout(debounce);
    await database.closeAsync().catch(() => undefined);
    throw error;
  }
}

/** The caller must explicitly choose a kind. New v2 groups never convert an existing workspace in place. */
export async function createV2SharingWorkspace(name: string, kind: 'family' | 'roommates', options: { userId: string; timeZone?: string }): Promise<V2SharedWorkspace> {
  if (!['family', 'roommates'].includes(kind)) throw new Error('グループの種類を選んでください。');
  const workspace = await createWorkspaceIntent(name, options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, { kind, userId: options.userId });
  if (workspace.protocol !== 2) throw new SharingSchedulerVersionError(); return workspace;
}

const runningWorkspaceCopies = new Map<string, Promise<V2SharedWorkspace>>();

export function copyV2SharingWorkspace(source: V2SharedWorkspace, name: string): Promise<V2SharedWorkspace> {
  const key = keyForScope(source);
  const prior = runningWorkspaceCopies.get(key); if (prior) return prior;
  const work = (async () => {
    const current = await currentSharingWorkspace(source.userId);
    if (current?.groupId !== source.groupId || current.status !== 'active') throw new SharingAccessError('引き継ぎ元の共有グループを開いてください。');
    if (current.copyOrigin || current.v2Migration) throw new Error('別のグループから引き継いだデータは元のグループから引き継いでください。');
    const sync = await source.sync({ force: true, budgetMs: 120_000 });
    if (!sync.complete || sync.pending || sync.waitingForApproval) throw new Error('共有データの同期が完了してから引き継いでください。');
    const position = await source.checkpoint();
    const remote = await source.cloud.readGroup(source.groupId);
    const state = await source.session.repository.readState();
    const roster = state.archive.at(-1)!;
    if (position.pendingCount || position.sequence !== remote.group.headSequence || sharedRosterDigest(roster) !== sharedRosterDigest(remote.roster)
      || remote.group.rotationRequired || state.assessment.pendingOutboxIds.length) throw new Error('元グループの最新データを同期してください。');
    const [{ validateWorkspaceCopyOrigin, workspaceCopyPin }, { signWorkspaceCopy }, { planWorkspaceCopy }] = await Promise.all([
      import('../../features/sharing/v2/workspace-copy-origin'), import('../../features/sharing/v2/workspace-copy-source'), import('../../features/sharing/v2/workspace-copy-plan'),
    ]);
    const groupId = `group.${randomUUID()}`;
    const origin = validateWorkspaceCopyOrigin({ groupId: source.groupId, revision: roster.body.revision, sequence: position.sequence,
      rosterDigest: sharedRosterDigest(roster), userIds: roster.body.members.map(member => member.userId).sort() }, groupId);
    const data = { rosters: state.archive, facts: await loadSharedFacts(source.database, source.groupId), receipts: [...state.receipts.values()] };
    const destination = { groupId, userIds: origin.userIds };
    const copy = signWorkspaceCopy(workspaceCopyPin(origin), destination, data, source.userId, source.identity);
    const plan = planWorkspaceCopy(copy, workspaceCopyPin(origin), destination, source.userId, name.trim());
    await source.drain();
    const latest = await source.checkpoint();
    if (latest.sequence !== origin.sequence || latest.pendingCount) throw new Error('元グループの共有データが更新されました。');
    const workspace = await createWorkspaceIntent(name, String(plan.settings.timeZone), { kind: plan.policy.kind, userId: source.userId,
      copy: { groupId, origin, signed: copy } });
    if (workspace.protocol !== 2) throw new SharingSchedulerVersionError();
    await workspace.sync({ force: true, budgetMs: 120_000 });
    await saveSharingSelection(workspace);
    return workspace;
  })();
  runningWorkspaceCopies.set(key, work);
  void work.finally(() => { if (runningWorkspaceCopies.get(key) === work) runningWorkspaceCopies.delete(key); }).catch(() => undefined);
  return work;
}

async function createWorkspaceIntent(name: string, timeZone: string, options: { kind: 'family' | 'roommates'; userId: string;
  copy?: { groupId: string; origin: WorkspaceCopyOrigin; signed: SignedWorkspaceCopy } }): Promise<SharedWorkspace> {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 100) throw new Error('グループ名は1〜100文字で入力してください。');
  if (!isSharedTimeZone(timeZone)) throw new Error('共有するタイムゾーンを確認してください。');
  const user = await requireUser(options.userId);
  const userId = user.uid;
  const assertCurrent = () => assertSharingIntentOwner(userId);
  const current = await currentSharingWorkspace(userId);
  const cloud = createSharingCloud(getSharingServices().firestore, userId, () => getSharingServices().auth.currentUser?.uid ?? null);
  const remote = !current || options.copy ? await cloud.readMembership() : null;
  if (options.copy ? current?.groupId !== options.copy.origin.groupId || remote !== options.copy.origin.groupId : current || remote) {
    throw new Error('現在のグループから退出するか、参加申請を取り消してから作成してください。');
  }
  const groupId = options.copy?.groupId ?? `group.${randomUUID()}`;
  const registry = await sharingRegistryDatabase();
  assertCurrent();
  const identity = await loadOrCreateSharingDeviceIdentity(userId);
  const roster = createSharedRoster(groupId, userId, identity, { schemaVersion: 2, workspaceCopy: Boolean(options.copy) });
  const key = await nativeSharingCrypto.randomBytes(32);
  const now = new Date();
  try {
    const wrappedKey = await wrapGroupKey(nativeSharingCrypto, groupId, 1, key, identity, identity, userId);
    assertCurrent();
    await saveSharingGroupKey(userId, groupId, 1, key);
    const creation = { wrappedKey, timeZone, anchorDate: sharedLocalDate(now, timeZone), ownerDisplayName: user.displayName?.trim() || '自分', kind: options.kind };
    if (options.copy) {
      const { stageSharingWorkspaceCopy } = await import('../storage/sharing-workspace-copy');
      const database = await openSharingV2Database(userId, groupId);
      try { await stageSharingWorkspaceCopy(database, groupId, options.copy.signed); }
      finally { await database.closeAsync(); }
    }
    await saveSharingWorkspace(registry, { userId, groupId, displayName: trimmed, status: 'creating', anchor: roster, rosterArchive: [roster],
      createdAt: now.toISOString(), lastSuccessfulSyncAt: null, lastErrorCode: null, creation,
      ...(options.copy ? { copyOrigin: options.copy.origin } : {}) }, { assertCurrent, moveFromCopySource: Boolean(options.copy) });
    const workspace = await openSharedWorkspace({ userId, groupId });
    assertCurrent(); await enableSharingSession(); assertCurrent(); changed({ userId, groupId });
    void import('../../features/google-sync/background-task').then((module) => module.registerGoogleSyncBackgroundTask()).catch(() => undefined);
    if (!options.copy) void workspace.sync().catch(() => undefined);
    return workspace;
  } finally { key.fill(0); }
}

export async function isWorkspaceCopyInvitation(expectedUserId: string, sourceId: string, groupId: string) {
  const user = await requireUser(expectedUserId);
  const services = getSharingServices();
  const cloud = createSharingCloud(services.firestore, user.uid, () => services.auth.currentUser?.uid ?? null);
  const origin = await cloud.readWorkspaceCopyOrigin(groupId);
  return origin?.groupId === sourceId && origin.userIds.includes(user.uid);
}

export async function requestSharingWorkspace(linkText: string, expectedUserId: string): Promise<SharedWorkspace> {
  const link = parseSharedInvitation(linkText.trim(), Date.now());
  const user = await requireUser(expectedUserId);
  const userId = user.uid;
  const assertCurrent = () => assertSharingIntentOwner(userId);
  const groupId = link.invitation.body.groupId;
  const current = await currentSharingWorkspace(userId);
  const cloud = createSharingCloud(getSharingServices().firestore, userId, () => getSharingServices().auth.currentUser?.uid ?? null);
  const remote = await cloud.readMembership();
  const other = (current && current.groupId !== groupId ? current.groupId : null) ?? (remote && remote !== groupId ? remote : null);
  const origin = other ? await cloud.readWorkspaceCopyOrigin(groupId) : null;
  if (other && (!origin || origin.groupId !== other || remote !== other && remote !== groupId)) throw new Error('現在のグループから退出するか、参加申請を取り消してから参加してください。');
  const registry = await sharingRegistryDatabase();
  const old = await readSharingWorkspace(registry, userId, groupId);
  const rejoining = old && ['left', 'removed'].includes(old.status);
  const generation = rejoining ? randomUUID() : old?.localGeneration;
  assertCurrent();
  const identity = await loadOrCreateSharingDeviceIdentity(userId, generation);
  assertCurrent();
  const request = createSharedJoinRequest(link, userId, identity, Date.now());
  if (old && origin && current?.groupId !== groupId) throw new Error('この引き継ぎ先への以前の参加情報を確認してください。');
  if (old) {
    const pin = 'body' in old.anchor ? sharedRosterDigest(old.anchor) : old.anchor.digest;
    // A new invitation may pin a later verified epoch, but cannot replace a previously trusted chain silently.
    if (pin !== link.invitation.body.pin.digest && !old.rosterArchive.some((item) => sharedRosterDigest(item) === link.invitation.body.pin.digest)
      && link.invitation.body.pin.revision <= old.rosterArchive.length) throw new Error('以前の共有グループと招待の確認情報が一致しません。');
    if (['active', 'creating'].includes(old.status)) return openSharedWorkspace({ userId, groupId });
    await updateSharingWorkspace(registry, userId, groupId, (previous) => {
      if (previous.status !== old.status || previous.localGeneration !== old.localGeneration) throw new Error('参加状態が変わりました。画面を開き直してください。');
      const { v2Migration: _previousMigration, ...withoutMigration } = previous;
      return { ...(rejoining ? withoutMigration : previous), status: 'joining', join: { invitation: link.invitation, request }, lastErrorCode: null,
        ...(rejoining ? { localGeneration: generation, archivedLocalGenerations: [...new Set([...(previous.archivedLocalGenerations ?? []), previous.localGeneration ?? 'initial'])] } : {}) };
    }, assertCurrent);
    if (rejoining) workspacePromises.delete(keyForScope({ userId, groupId }));
  } else await saveSharingWorkspace(registry, { userId, groupId, displayName: '参加を申請したグループ', status: 'joining', anchor: link.invitation.body.pin, rosterArchive: [],
    createdAt: new Date().toISOString(), lastSuccessfulSyncAt: null, lastErrorCode: null, join: { invitation: link.invitation, request },
    ...(origin ? { copyOrigin: origin } : {}) }, { assertCurrent, moveFromCopySource: Boolean(origin) });
  const workspace = await openSharedWorkspace({ userId, groupId });
  assertCurrent();
  await enableSharingSession();
  assertCurrent();
  changed({ userId, groupId });
  void import('../../features/google-sync/background-task').then((module) => module.registerGoogleSyncBackgroundTask()).catch(() => undefined);
  await workspace.sync({ force: true }); return workspace;
}

/** Foreground and the single OS worker call the same bounded coordinator. */
export async function syncSharingWorkspace(budgetMs = 20_000, options: { deltaOnly?: boolean; pendingOnly?: boolean; restoreAccount?: boolean } = {}): Promise<{ kind: 'success' | 'pending' | 'skipped'; waitingForSignal?: true; retryAt?: number }> {
  if (!await hasSharingSessionEnabled()) return { kind: 'skipped' };
  const start = Date.now(); const user = await sharingSessionUser(); const owner = user?.uid;
  if (!owner) return { kind: 'skipped' };
  const pendingRestoration = options.pendingOnly && !user.isAnonymous && await hasPendingAccountDeviceRestoration(owner);
  let record = await currentSharingWorkspace();
  if (options.pendingOnly && !pendingRestoration) {
    if (!record) return { kind: 'skipped' };
    if (record.status === 'active' && !record.lastErrorCode) {
      const workspace = await openSharedWorkspace(record);
      const checkpoint = await workspace.checkpoint();
      if (!checkpoint.pendingCount) {
        const queuedTasks = workspace.protocol === 2 ? await (await workspace.googleTasks()).hasPendingWork() : false;
        const calendar = workspace.protocol === 2 ? await (await workspace.googleCalendar()).readControl() : null;
        const queuedCalendar = calendar?.enabled && calendar.pending && (!calendar.retryAt || calendar.retryAt <= Date.now());
        if (!queuedTasks && !queuedCalendar) return { kind: 'skipped' };
      }
    }
  }
  const failures: unknown[] = [];
  let restoring = false;
  let restoreDeferred = false;
  let restoreRetryAt: number | undefined;
  if (options.restoreAccount !== false && (!options.pendingOnly || pendingRestoration) && process.env.EXPO_PUBLIC_SHARING_ACCOUNT_DEVICE_API_URL?.trim()) {
    const { syncAccountDeviceRestoration } = await import('./account-device-runtime');
    try {
      const remaining = budgetMs - (Date.now() - start);
      if ((await sharingSessionUser())?.uid !== owner) throw new SharingAccessError('同期する共有アカウントが変わりました。');
      if (remaining >= 1000) {
        const result = await syncAccountDeviceRestoration(Math.min(20_000, remaining));
        restoring = result === 'waiting';
        if ((!record || hasEndedSharingInvitation(record)) && ['active', 'restored', 'sent'].includes(result)) record = await currentSharingWorkspace();
      } else restoreDeferred = Boolean(pendingRestoration);
    }
    catch (error) {
      if (error instanceof Error && 'retryAt' in error && typeof error.retryAt === 'number' && error.retryAt > Date.now()) {
        restoreDeferred = true;
        restoreRetryAt = error.retryAt;
      } else failures.push(error);
    }
  }
  if ((await sharingSessionUser())?.uid !== owner) throw new SharingAccessError('同期する共有アカウントが変わりました。');
  let pending = Boolean(record);
  let waitingForSignal = restoring;
  let retryNeeded = false; let retryAt = restoreRetryAt;
  const defer = (deadline?: number, waitForSignal = false) => {
    pending = true;
    if (waitForSignal) waitingForSignal = true;
    else if (deadline !== undefined && Number.isFinite(deadline) && deadline > Date.now()) retryAt = Math.min(retryAt ?? Infinity, deadline);
    else retryNeeded = true;
  };
  if (Date.now() - start < budgetMs - 1000) try {
    const { clearInactiveV2Reminders } = await import('./v2-reminders');
    await clearInactiveV2Reminders(record?.status === 'active' ? [record] : [], async () => {
      if ((await sharingSessionUser())?.uid !== owner || Date.now() - start >= budgetMs) throw new Error('通知の更新状態が変わりました。');
      const latest = await currentSharingWorkspace();
      if (latest?.groupId !== record?.groupId || latest?.userId !== record?.userId || latest?.status !== record?.status || latest?.localGeneration !== record?.localGeneration || latest?.v2Migration?.databaseGeneration !== record?.v2Migration?.databaseGeneration) throw new Error('通知を更新する所属が変わりました。');
    });
  } catch (error) { failures.push(error); }
  if (record && budgetMs - (Date.now() - start) >= 1000) {
    try {
      if ((await sharingSessionUser())?.uid !== owner) throw new SharingAccessError('同期する共有アカウントが変わりました。');
      const workspace = await openSharedWorkspace(record);
      const syncBudget = budgetMs - (Date.now() - start);
      if (syncBudget < 1000) { if (failures.length) throw failures[0]; return { kind: 'pending' }; }
      let deliveryWait: number | undefined;
      const result = await workspace.sync({ budgetMs: syncBudget }).catch(error => {
        if (error?.code === 'sharing/delivery-pending' && typeof error.retryAt === 'number' && error.retryAt > Date.now()) deliveryWait = error.retryAt;
        else failures.push(error);
        return null;
      });
      pending = !result || !result.complete || result.pending > 0 || result.waitingForApproval;
      waitingForSignal = Boolean(result && (restoring || result.waitingForApproval));
      retryNeeded = !result ? deliveryWait === undefined : !result.waitingForApproval && (!result.complete || result.pending > 0);
      if (deliveryWait !== undefined) defer(deliveryWait);
      if (workspace.protocol === 2) {
        if (budgetMs - (Date.now() - start) >= 1000) await workspace.reminders().then(runtime => {
          const remaining = budgetMs - (Date.now() - start);
          if (remaining >= 1000) return runtime.synchronize(Math.min(15_000, remaining));
        }).catch(error => { failures.push(error); });
        else defer();
        const taskBudget = budgetMs - (Date.now() - start);
        if (taskBudget >= 1000) await workspace.googleTasks().then(async runtime => {
          if (budgetMs - (Date.now() - start) < 1000) { defer(); return; }
          const { state } = await runtime.readControl();
          if (!state?.enabled || state.disconnected) return;
          const remaining = budgetMs - (Date.now() - start);
          if (remaining >= 1000) return runtime.synchronize({ budgetMs: Math.min(15_000, remaining), ...(options.deltaOnly ? { deltaOnly: true } : {}) }).then(result => {
            if (result.kind !== 'success') throw new Error('Google Tasksへの同期を完了できませんでした。接続状態を確認してください。');
            if (result.skipped && result.skipReason !== 'notDue' || result.foregroundRequired) {
              const deadline = state.status === 'retryPending' ? Date.parse(state.nextRetryAt ?? '')
                : state.status === 'syncing' ? Date.parse(state.lastAttemptAt ?? '') + GOOGLE_SYNC_STALE_ATTEMPT_MS : undefined;
              defer(deadline, state.status === 'authRequired' || state.status === 'error');
            }
          });
          defer();
        }).catch(error => { failures.push(error); });
        else defer();
        const calendarBudget = budgetMs - (Date.now() - start);
        if (calendarBudget >= 1000) await workspace.googleCalendar().then(runtime => {
          const remaining = budgetMs - (Date.now() - start);
          if (remaining < 1000) { defer(); return undefined; }
          return runtime.synchronize({ budgetMs: Math.min(15_000, remaining) });
        }).then(result => {
          if (result?.kind === 'error') throw new Error('共有予定のGoogle追加を確認できませんでした。続きを再送します。');
          if (result && !['success', 'skipped'].includes(result.kind)) defer('retryAt' in result && typeof result.retryAt === 'number' ? result.retryAt : undefined);
        }).catch(error => { failures.push(error); });
        else defer();
      }
      const historyBudget = budgetMs - (Date.now() - start);
      // Full ledger verification and snapshot/retention maintenance run in foreground.
      // OS callbacks reserve their remaining time for durable outbox and delta work.
      if (!options.deltaOnly && historyBudget >= 5000) await workspace.maintainHistory(historyBudget).catch(() => undefined);
    } catch (error) { failures.push(error); }
  }
  if (failures.length) throw failures[0];
  const kind = restoring || restoreDeferred ? 'pending' : !record ? 'skipped' : pending ? 'pending' : 'success';
  return { kind, ...(kind === 'pending' && !retryNeeded ? (retryAt !== undefined ? { retryAt }
    : waitingForSignal ? { waitingForSignal: true as const } : {}) : {}) };
}

/** Native OAuth is shared by the process, while connection settings and Task IDs remain per workspace. */
export async function hasOtherGoogleWorkspaceConnections(except: SQLiteDatabase): Promise<boolean> {
  if (sharedRepositoryAdapter(except)) {
    const personal = await openDatabaseAsync('housework.db', { useNewConnection: true });
    try {
      const state = await loadGoogleSyncState(personal);
      if (state && !state.disconnected && (state.accountSubject || state.taskListId || state.enabled)) return true;
    }
    finally { await personal.closeAsync(); }
  }
  if (!await hasSharingSessionEnabled()) return false;
  const record = await currentSharingWorkspace();
  if (record) {
    const workspace = await openSharedWorkspace(record); if (workspace.protocol === 2) {
      const control = await workspace.googleTasks().then(runtime => runtime.readControl());
      if (control.state && !control.state.disconnected && (control.state.accountSubject || control.state.taskListId || control.state.enabled)) return true;
    }
  }
  return false;
}

export async function isSharedWorkerNeeded(): Promise<boolean> {
  if (!await hasSharingSessionEnabled()) return false;
  if (await currentSharingWorkspace()) return true;
  const user = await sharingSessionUser();
  if (user && !user.isAnonymous && await hasPendingAccountDeviceRestoration(user.uid)) return true;
  const { isPrivateCalendarWorkerNeeded } = await import('./private-calendar-sync');
  return isPrivateCalendarWorkerNeeded();
}
