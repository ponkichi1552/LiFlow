import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadNativeModule } from './helpers/native-module.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
import { startupDisplayScope } from '../src/features/planner/startup-display.ts';
import * as transactions from '../src/platform/storage/isolated-transaction.ts';
import { initializeSharingRegistry, readSharingDisplayEnvelope } from '../src/platform/storage/sharing-registry.ts';

test('native base64 display decryption keeps the existing AES-GCM nonce ciphertext AAD and sixteen-byte tag on both platforms', async () => {
  for (const platform of ['ios', 'android']) {
    const key = new Uint8Array(32);
    const aad = new Uint8Array([1, 2]);
    const nativeKey = {};
    const sealed = {};
    const result = new Uint8Array([3]);
    const calls = [];
    const module = loadNativeModule('src/platform/sharing/native-crypto.ts', {
      'expo-crypto': {
        AESEncryptionKey: { import: async input => { assert.equal(input, key); return nativeKey; } },
        AESSealedData: { fromParts: (...args) => { calls.push(args); return sealed; } },
        aesDecryptAsync: async (input, imported, options) => {
          assert.equal(input, sealed);
          assert.equal(imported, nativeKey);
          assert.deepEqual(options, { additionalData: aad, output: 'bytes' });
          return result;
        },
      },
    });
    assert.equal(await module.decryptNativeBase64(key, 'AAAAAAAAAAAAAAAA', 'AAAAAAAAAAAAAAAAAAAAAA==', aad), result, platform);
    assert.deepEqual(calls, [['AAAAAAAAAAAAAAAA', 'AAAAAAAAAAAAAAAAAAAAAA==', 16]], platform);
  }
});

function fixture() {
  let selection = { userId: 'owner', groupId: 'house' }; let afterRead = () => {}; let reads = 0; let rows = true; let onQuery = () => {};
  let selectionReads = 0, registryOpens = 0;
  const record = { ...selection, status: 'active', anchor: { groupId: 'house' }, rosterArchive: [] }; let slot = 'house';
  const model = { viewerUserId: 'owner', plan: { groupId: 'house' } };
  let openedScope;
  const module = loadNativeModule('src/platform/sharing/startup-display.ts', {
    '../../features/planner/startup-display.ts': { startupDisplayScope, createStartupDisplayCache: () => ({
      readFromSelection: async (scope, candidate) => {
        const input = await candidate; if (input?.status !== 'active') return;
        assert.equal(input, record); assert.equal(scope.userId, record.userId);
        openedScope = startupDisplayScope(input); reads++; afterRead();
        return { record: input, model };
      },
      canReuse: input => startupDisplayScope(input) === openedScope,
    }) },
    './native-crypto.ts': {}, './secure-store.ts': {},
    './workspaces.ts': {
      readSharingSelection: async () => { selectionReads++; return selection; },
      sharingRegistryDatabase: async () => {
        registryOpens++;
        return { getFirstAsync: async sql => {
          onQuery(); return sql.includes('SELECT 1') ? rows ? { present: 1 } : null : { group_id: slot };
        } };
      },
    },
    '../storage/sharing-registry.ts': { readSharingWorkspace: async () => record,
      readSharingDisplayEnvelope: async (_db, userId, groupId) => userId === record.userId && groupId === slot ? { record, encrypted: 'opaque' } : null,
      readSharingDisplayCandidate: async (_db, userId, groupId) => userId === record.userId && groupId === slot ? record : null },
    '../storage/isolated-transaction.ts': transactions,
  });
  return { module, record, model, reads: () => reads, selectionReads: () => selectionReads, registryOpens: () => registryOpens,
    select: value => { selection = value; }, rows: value => { rows = value; }, query: fn => { onQuery = fn; }, slot: value => { slot = value; }, after: work => { afterRead = work; } };
}
test('the foreground prefetch starts a single protected read and checks the current account again before presenting', async () => {
  const f = fixture();
  f.module.prepareSavedStartupDisplay();
  f.module.prepareSavedStartupDisplay();
  assert.equal(f.selectionReads(), 1);
  f.select({ userId: 'new-user', groupId: 'house' });
  assert.equal(await f.module.readSavedStartupDisplay(), undefined);
  assert.equal(f.reads(), 1, 'the old selection supplied the encrypted lookup');
  assert.equal(f.registryOpens(), 1);
  assert.equal(f.selectionReads(), 2, 'the former account cannot supply the displayed model');
});
test('cold personal startup does not open the sharing database without a protected selection', async () => {
  const f = fixture();
  f.select(null);
  f.module.prepareSavedStartupDisplay();
  assert.equal(await f.module.readSavedStartupDisplay(), undefined);
  assert.equal(f.selectionReads(), 1);
  assert.equal(f.registryOpens(), 0);
});
test('startup presentation requires the protected selection and current single membership without initializing Firebase or opening a writable workspace', async () => {
  const f = fixture(); assert.deepEqual(await f.module.readSavedStartupDisplay(), { record: f.record, model: f.model });
  f.slot('another'); assert.equal(await f.module.readSavedStartupDisplay(), undefined); assert.equal(f.reads(), 1);
  f.slot('house'); f.record.status = 'removed'; assert.equal(await f.module.readSavedStartupDisplay(), undefined); assert.equal(f.reads(), 1);
  f.select(null); assert.equal(await f.module.readSavedStartupDisplay(), undefined); assert.equal(f.reads(), 1);
});
test('one startup query binds encrypted presentation to the current membership and excludes a previous group', async t => {
  const h = createDatabase(); t.after(() => h.connection.close());
  await initializeSharingRegistry(h.database);
  const record = { userId: 'owner', groupId: 'home', displayName: '検証', status: 'active',
    anchor: { groupId: 'home' }, rosterArchive: [], createdAt: '2026-10-31T00:00:00Z' };
  await h.database.runAsync('INSERT INTO sharing_workspaces VALUES (?,?,?)', record.userId, record.groupId, JSON.stringify(record));
  await h.database.runAsync('INSERT INTO sharing_current_workspace VALUES (?,?)', record.userId, record.groupId);
  assert.equal(await readSharingDisplayEnvelope(h.database, record.userId, record.groupId), null);
  await h.database.runAsync('INSERT INTO sharing_startup_display VALUES (?,?,?)', record.userId, record.groupId, 'encrypted');
  assert.deepEqual(await readSharingDisplayEnvelope(h.database, record.userId, record.groupId), { record, encrypted: 'encrypted' });
  await h.database.runAsync('UPDATE sharing_current_workspace SET group_id=? WHERE user_id=?', 'another', record.userId);
  assert.equal(await readSharingDisplayEnvelope(h.database, record.userId, record.groupId), null);
});
test('a logout or account switch during encrypted startup restoration discards the old presentation before it can render', async () => {
  for (const selection of [null, { userId: 'different', groupId: 'house' }, { userId: 'owner', groupId: 'new-house' }]) {
    const f = fixture(); f.after(() => f.select(selection)); assert.equal(await f.module.readSavedStartupDisplay(), undefined);
  }
});
test('a change to current membership during decryption discards the old presentation even if its registry record remains', async () => {
  const f = fixture(); f.after(() => f.slot('new-house'));
  assert.equal(await f.module.readSavedStartupDisplay(), undefined);
  assert.equal(f.reads(), 1);
});
test('a deletion checkpoint adopted while the startup view decrypts prevents old history rendering', async () => {
  const f = fixture(); f.after(() => { f.record.historyRetention = { cutoff: '2026-10-01', throughSequence: 10, digest: 'a'.repeat(64) }; });
  assert.equal(await f.module.readSavedStartupDisplay(), undefined);
});

test('early personal presentation requires no protected selection and no admitted or pending shared workspace from any account', async () => {
  const f = fixture(); assert.equal(await f.module.canShowPersonalStartup(), false);
  f.select(null); assert.equal(await f.module.canShowPersonalStartup(), false);
  f.rows(false); assert.equal(await f.module.canShowPersonalStartup(), true);
  f.query(() => f.select({ userId: 'new-owner', groupId: 'new-house' })); assert.equal(await f.module.canShowPersonalStartup(), false);
  f.select(null); f.query(() => { throw new Error('registry unavailable'); }); assert.equal(await f.module.canShowPersonalStartup(), false);
});

test('historical memberships never delay personal startup while active pending and invalid registry rows remain guarded', async t => {
  const h = createDatabase(); t.after(() => h.connection.close()); await h.database.execAsync('CREATE TABLE sharing_workspaces(record_json TEXT)');
  const module = loadNativeModule('src/platform/sharing/startup-display.ts', {
    '../../features/planner/startup-display.ts': { createStartupDisplayCache: () => ({}) }, './native-crypto.ts': {}, './secure-store.ts': {},
    './workspaces.ts': { readSharingSelection: async () => null, sharingRegistryDatabase: async () => h.database }, '../storage/sharing-registry.ts': {},
    '../storage/isolated-transaction.ts': transactions,
  });
  for (const status of ['active', 'creating', 'joining', 'left', 'removed', 'invalid', null]) {
    await h.database.runAsync('DELETE FROM sharing_workspaces');
    await h.database.runAsync('INSERT INTO sharing_workspaces VALUES(?)', JSON.stringify({ status }));
    assert.equal(await module.canShowPersonalStartup(), ['left', 'removed'].includes(status));
  }
  await h.database.runAsync('INSERT INTO sharing_workspaces VALUES(?)', 'corrupt'); assert.equal(await module.canShowPersonalStartup(), false);
});

test('retention retries purge stale encrypted displays while current-scope writes survive and an older in-flight write is refused', async t => {
  const h = createDatabase(); t.after(() => h.connection.close());
  await initializeSharingRegistry(h.database);
  const record = { userId: 'owner', groupId: 'house', status: 'active', anchor: { groupId: 'house' }, rosterArchive: [],
    historyRetention: { cutoff: '2026-10-01', throughSequence: 10, digest: 'a'.repeat(64) } };
  let writer;
  const module = loadNativeModule('src/platform/sharing/startup-display.ts', {
    '../../features/planner/startup-display.ts': { startupDisplayScope, createStartupDisplayCache: input => { writer = input.write; return {}; } },
    './native-crypto.ts': {}, './secure-store.ts': {},
    './workspaces.ts': { readSharingSelection: async () => ({ userId: 'owner', groupId: 'house' }), sharingRegistryDatabase: async () => h.database },
    '../storage/sharing-registry.ts': { readSharingWorkspace: async () => record, readSharingDisplayCandidate: async () => record }, '../storage/isolated-transaction.ts': transactions,
  });
  const scope = startupDisplayScope(record);
  await writer('owner', 'house', JSON.stringify({ scope }));
  await module.clearSharedStartupDisplay('owner', 'house', scope);
  assert.equal(h.connection.prepare('SELECT COUNT(*) n FROM sharing_startup_display').get().n, 1);
  await h.database.runAsync('UPDATE sharing_startup_display SET encrypted_json=?', JSON.stringify({ scope: 'older' }));
  await module.clearSharedStartupDisplay('owner', 'house', scope);
  assert.equal(h.connection.prepare('SELECT COUNT(*) n FROM sharing_startup_display').get().n, 0);
  await writer('owner', 'house', JSON.stringify({ scope: 'older' }));
  assert.equal(h.connection.prepare('SELECT COUNT(*) n FROM sharing_startup_display').get().n, 0);
});

test('cache-missing startup diagnostics require both opt-in flags and never delete the encrypted saved display', async t => {
  const h = createDatabase(); t.after(() => h.connection.close()); let read;
  await initializeSharingRegistry(h.database);
  await h.database.runAsync('INSERT INTO sharing_startup_display VALUES(?,?,?)', 'owner', 'house', 'preserved encrypted view');
  const trace = process.env.EXPO_PUBLIC_LIFLOW_STARTUP_TRACE, skip = process.env.EXPO_PUBLIC_LIFLOW_STARTUP_NO_CACHE;
  loadNativeModule('src/platform/sharing/startup-display.ts', {
    '../../features/planner/startup-display.ts': { createStartupDisplayCache: input => { read = input.read; return {}; } },
    './native-crypto.ts': {}, './secure-store.ts': {},
    './workspaces.ts': { sharingRegistryDatabase: async () => h.database }, '../storage/sharing-registry.ts': {},
    '../storage/isolated-transaction.ts': transactions,
    '@/platform/diagnostics/startup-timing': { traceStartup: async (_label, work) => work() },
  });
  try {
    for (const [diagnostic, missing] of [['0', '1'], ['1', '0'], ['0', '0'], ['1', '1']]) {
      process.env.EXPO_PUBLIC_LIFLOW_STARTUP_TRACE = diagnostic; process.env.EXPO_PUBLIC_LIFLOW_STARTUP_NO_CACHE = missing;
      assert.equal(await read('owner', 'house'), diagnostic === '1' && missing === '1' ? null : 'preserved encrypted view');
      assert.equal(h.connection.prepare('SELECT encrypted_json FROM sharing_startup_display').get().encrypted_json, 'preserved encrypted view');
    }
  } finally {
    if (trace === undefined) delete process.env.EXPO_PUBLIC_LIFLOW_STARTUP_TRACE; else process.env.EXPO_PUBLIC_LIFLOW_STARTUP_TRACE = trace;
    if (skip === undefined) delete process.env.EXPO_PUBLIC_LIFLOW_STARTUP_NO_CACHE; else process.env.EXPO_PUBLIC_LIFLOW_STARTUP_NO_CACHE = skip;
  }
});
