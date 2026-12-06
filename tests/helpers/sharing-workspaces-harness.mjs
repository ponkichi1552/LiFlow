import * as liveMigration from '../../src/features/sharing/v2/live-legacy-migration.ts';
import { createDatabase } from './sqlite.mjs';
import { loadNativeModule } from './native-module.mjs';
import { sharingTestCrypto as crypto } from './sharing-crypto.mjs';
import * as operations from '../../src/features/sharing/operations.ts';
import * as keys from '../../src/features/sharing/crypto.ts';
import * as rosters from '../../src/features/sharing/roster.ts';
import * as invitations from '../../src/features/sharing/invitations.ts';
import * as groupClock from '../../src/features/sharing/group-clock.ts';
import * as selection from '../../src/features/sharing/workspace-selection.ts';
import * as protocols from '../../src/features/sharing/workspace-protocol.ts';
import * as synchronizer from '../../src/features/sharing/synchronizer.ts';
import * as access from '../../src/features/sharing/access-state.ts';
import * as contracts from '../../src/features/sharing/cloud-contract.ts';
import * as manager from '../../src/features/sharing/group-manager.ts';
import * as sessionFactory from '../../src/features/sharing/v2/workspace-session.ts';
import * as retentionRuntime from '../../src/features/sharing/v2/history-retention-runtime.ts';
import * as retentionSchema from '../../src/features/sharing/v2/history-retention-schema.ts';
import * as retentionArchives from '../../src/platform/storage/retention-archives.ts';
import * as historyCheckpoint from '../../src/platform/storage/history-checkpoint.ts';
import * as point from '../../src/features/sharing/v2/view-point.ts';
import * as controllerAccess from '../../src/features/sharing/v2/controller-access.ts';
import * as rollout from '../../src/features/sharing/rollout.ts';
import * as registry from '../../src/platform/storage/sharing-registry.ts';
import * as ledger from '../../src/platform/storage/sharing-ledger.ts';
import { createV2ReminderStore } from '../../src/platform/storage/sharing-v2-reminders.ts';
import { createV2ReminderRuntime } from '../../src/features/sharing/v2/reminder-runtime.ts';
import { addDays } from '../../src/domain/scheduling/local-date.ts';

/** Real signatures, event repository and SQLite; only native handles/account storage/cloud I/O are injected. */
export async function workspaceHarness({ pending = false, version = 2, cloud: overrides = {}, deferWorkspaceTimers = false, workspaceTimers, privateCalendarNeeded = false, initiallyEmpty = false, v2Database, historyRuntime = retentionRuntime, initializeSignatureCache = async () => {}, restoreAccountDevice, familyEnrollment } = {}) {
  const handles = [];
  const calls = [];
  const cloudOptions = [];
  const reminderCalls = [];
  const taskCalls = [];
  const taskControl = { revision: 0, label: null, state: null };
  let ordinal = 0;
  const create = () => { const h = createDatabase(); let closed = false;
    h.database.closeAsync = async () => { if (!closed) { closed = true; h.connection.close(); } }; handles.push(h); return h; };
  const index = create(); await registry.initializeSharingRegistry(index.database);
  const owner = await keys.createDeviceIdentity(crypto); const identity = pending ? await keys.createDeviceIdentity(crypto) : owner;
  const initial = rosters.createSharedRoster('native-v2-workspace', 'owner', owner, { schemaVersion: version });
  const userId = pending ? 'member' : 'owner';
  const auth = { uid: userId, ready: async () => {} };
  const vault = new Map();
  const groupKeys = new Map();
  const link = pending ? await invitations.createSharedInvitation(crypto, initial, owner, 'join-native', Date.now()) : null;
  const request = link ? invitations.createSharedJoinRequest(link, userId, identity, Date.now()) : null;
  const record = { userId, groupId: initial.body.groupId, displayName: '登録した共有グループ', status: pending ? 'joining' : 'creating',
    anchor: link?.invitation.body.pin ?? initial, rosterArchive: pending ? [] : [initial], createdAt: new Date().toISOString(), lastSuccessfulSyncAt: null, lastErrorCode: null,
    ...(pending ? { join: { invitation: link.invitation, request } } : { creation: { wrappedKey: {}, kind: 'roommates', timeZone: 'Asia/Tokyo', anchorDate: '2026-10-28', ownerDisplayName: '自分' } }) };
  if (!initiallyEmpty) await registry.saveSharingWorkspace(index.database, record);
  const cloud = { submitJoinRequest: async () => { calls.push('join'); }, readInvitation: async () => ({ status: 'open' }),
    readMembership: async () => null, bindMembership: async () => {}, readGroup: async () => { throw Object.assign(new Error('waiting for approval'), { code: 'permission-denied' }); },
    createGroup: async () => { calls.push('create-cloud'); }, readRoster: async () => initial,
    watch: () => () => {}, ...overrides };
  const api = loadNativeModule('src/platform/sharing/workspaces.ts', {
    'expo-crypto': { randomUUID: () => `native-${++ordinal}` }, 'expo-sqlite': { openDatabaseAsync: async () => index.database,
      deleteDatabaseAsync: async () => { throw new Error('unexpected legacy archive deletion'); } },
    './appliance-retention': { createNativeApplianceRetention: () => ({ refresh: async () => {} }) },
    './firebase-services.ts': { isSharingConfigured: () => true, getSharingServices: () => ({ firestore: {}, auth: {
      authStateReady: () => auth.ready(), get currentUser() { return auth.uid ? { uid: auth.uid, displayName: '自分' } : null; } } }) },
    './native-crypto.ts': { nativeSharingCrypto: crypto },
    ...(familyEnrollment ? {
      './native-xwing.ts': { getNativeSharingXWing: () => ({}) },
      './family-key-enrollment.ts': { createFamilyKeyEnrollment: () => familyEnrollment },
      './active-family-keys.ts': { createActiveFamilyKeys: input => ({ readKey: input.readLegacy, saveKey: input.saveLegacy }) },
    } : {}),
    './signature-verification-cache.ts': { initializeNativeSignatureCache: initializeSignatureCache },
    './secure-store.ts': { loadOrCreateSharingDeviceIdentity: async () => identity,
      loadSharingGroupKey: async (_uid, _group, version) => { calls.push('read-key'); return groupKeys.get(version)?.slice() ?? null; },
      saveSharingGroupKey: async (_uid, _group, version, bytes) => { groupKeys.set(version, bytes.slice()); },
      sharingSecureVault: { getItem: async (key) => vault.get(key) ?? null, setItem: async (key, value) => vault.set(key, value), removeItem: async (key) => vault.delete(key) } },
    './database-location.ts': { sharingDatabaseDirectory: async () => '/protected', sharingDatabaseFilename: () => 'group-legacy.db', sharingDatabaseFileExists: async () => false,
      openSharingDatabase: async () => { calls.push('legacy-open'); throw new Error('v2 must not open a legacy database'); },
      openSharingV2Database: async (...scope) => { calls.push(['v2-open', ...scope]); return v2Database?.(scope) ?? create().database; } },
    './account-device-api': { nativeRecoveryLockWriter: () => async () => { throw new Error('Recovery writer is outside this fixture'); } },
    './firestore-cloud.ts': { createSharingCloud: (_store, _uid, _guard, options) => {
      cloudOptions.push(options);
      cloud.ownerRecoveryEnabled = options?.ownerRecoveryEnabled ?? false;
      return cloud;
    } }, '../../features/sharing/roster.ts': rosters,
    '../../features/sharing/rollout.ts': rollout,
    '../../features/sharing/v2/live-legacy-migration.ts': liveMigration,
    '../../features/sharing/v2/history-retention-runtime.ts': historyRuntime,
    '../../features/sharing/v2/history-retention-schema.ts': retentionSchema,
    '../storage/retention-archives.ts': retentionArchives,
    '../storage/history-checkpoint.ts': historyCheckpoint,
    '../../features/sharing/operations.ts': operations, '../../features/sharing/crypto.ts': keys,
    '../../features/sharing/workspace-protocol.ts': protocols, '../../features/sharing/v2/workspace-session.ts': sessionFactory,
    '../../features/sharing/v2/view-point.ts': point, '../../features/sharing/synchronizer.ts': synchronizer,
    '../../features/sharing/v2/controller-access.ts': controllerAccess,
    '../../features/sharing/group-manager.ts': manager, '../../features/sharing/access-state.ts': access,
    '../../features/sharing/invitations.ts': invitations, '../../features/sharing/group-clock.ts': groupClock,
    '../../features/sharing/workspace-selection.ts': selection, '../../features/sharing/cloud-contract.ts': contracts,
    '../../features/sharing/conflict-resolution.ts': {}, '../../features/sharing/planning.ts': {},
    '../storage/sharing-registry.ts': registry, '../storage/sharing-ledger.ts': ledger,
    '../storage/sharing-projection.ts': { initializeSharedProjection: async () => { throw new Error('legacy projection called'); } },
    '../storage/shared-planner-repository.ts': { createSharedPlannerRepository: () => { throw new Error('legacy planner called'); } },
    '../storage/shared-repository-adapter.ts': { registerSharedRepositoryAdapter: () => { throw new Error('legacy adapter registered'); }, sharedRepositoryAdapter: () => null },
    '../storage/repository.ts': { LOCAL_HOUSEHOLD_ID: 'local', withPlannerDatabaseOperation: async (_db, work) => work(), drainPlannerDatabaseOperations: async () => {},
      loadGoogleSyncState: async () => { throw new Error('legacy Google state queried'); } },
    '../../features/google-sync/background-task': { registerGoogleSyncBackgroundTask: async () => {} },
    './private-calendar-sync': { isPrivateCalendarWorkerNeeded: async () => privateCalendarNeeded },
    ...(restoreAccountDevice ? { './account-device-runtime': { syncAccountDeviceRestoration: restoreAccountDevice } } : {}),
    './v2-reminders': {
      createNativeV2Reminders(input) {
        reminderCalls.push('factory');
        const runtime = createV2ReminderRuntime({ ...input, store: createV2ReminderStore(input.database, input),
          gateway: { async requestPermission() { reminderCalls.push('permission'); return true; }, async hasPermission() { return true; },
            async getScheduledRequests() { return []; }, async schedule() { throw new Error('unexpected reminder creation'); }, async cancel() {} },
          readModel: async now => input.controller.readModel(({ timeZone }) => {
            const today = groupClock.sharedLocalDate(now, timeZone);
            return { from: addDays(today, -5), through: addDays(today, 30), asOfDate: today };
          }) });
        const synchronize = runtime.synchronize;
        runtime.synchronize = (...args) => {
          reminderCalls.push('sync');
          return synchronize(...args);
        };
        return runtime;
      },
      async clearInactiveV2Reminders(_allowed, guard = () => {}) { await guard(); reminderCalls.push('clear-inactive'); },
      async clearV2RemindersForScope() { reminderCalls.push('clear-scope'); },
    },
    './v2-google-calendar': { createNativeV2GoogleCalendar: () => ({ synchronize: async () => ({ kind: 'skipped', sent: 0 }) }) },
    './v2-google-tasks': { createNativeV2GoogleTasks(input) {
      taskCalls.push('factory');
      return { async readControl() { await input.assertAccess(); return structuredClone(taskControl); },
        async synchronize(options) { await input.assertAccess(); taskCalls.push(['sync', options]); return { kind: 'success', skipped: true }; } };
    } },
  }, workspaceTimers ?? (deferWorkspaceTimers ? { setTimeout: () => 1, clearTimeout: () => {} } : {}));
  return { api, handles, index, calls, cloudOptions, reminderCalls, taskCalls, taskControl, auth, identity, owner, initial, record, link, request, vault, groupKeys, cloud,
    close: async () => { for (const h of handles) await h.database.closeAsync(); } };
}

/** Virtualize maintenance timers only; cryptographic work still yields on real event-loop turns. */
export function createWorkspaceTestTimers() {
  let now = 0; let ordinal = 0; const pending = new Map();
  return {
    setTimeout(callback, delay = 0) { const id = ++ordinal; pending.set(id, { callback, at: now + delay }); return id; },
    clearTimeout(id) { pending.delete(id); },
    tick(milliseconds) {
      const through = now + milliseconds; let runs = 0;
      while (true) {
        const next = [...pending].filter(([, value]) => value.at <= through).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) break;
        if (++runs > 1000) throw new Error('Unexpected recurring maintenance loop');
        pending.delete(next[0]); now = next[1].at; next[1].callback();
      }
      now = through;
    },
  };
}
