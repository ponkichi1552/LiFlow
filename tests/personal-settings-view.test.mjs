import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase } from './helpers/sqlite.mjs';
import { loadNativeModule } from './helpers/native-module.mjs';
import { createPlannerRefreshController } from '../src/features/planner/refresh-controller.ts';
const { readPersonalSettingsView } = await import('../src/platform/storage/personal-settings-view.ts');
const repository = await import('../src/platform/storage/repository.ts');

test('settings metadata matches the full planner with one read and no history replay or planning writes', async t => {
  const h = createDatabase(); t.after(() => h.connection.close()); await repository.initializeLocalDatabase(h.database);
  const full = await repository.loadPlannerSnapshot(h.database); const before = h.connection.prepare('SELECT total_changes() n').get().n;
  const queries = [];
  const view = await readPersonalSettingsView({ getAllAsync: async (sql, ...params) => {
    queries.push(sql); assert.doesNotMatch(sql, /completions|schedule_entries|adaptive_actions|google_/u);
    return h.database.getAllAsync(sql, ...params);
  } });
  assert.deepEqual(view, { settings: full.settings, chores: full.chores });
  assert.equal(queries.length, 1); assert.equal(h.connection.prepare('SELECT total_changes() n').get().n, before);
  h.connection.prepare('UPDATE chore_definitions SET enabled=0').run();
  assert.equal((await readPersonalSettingsView(h.database)).chores.every(chore => !chore.enabled), true);
});

test('general settings read one household row even when an unrelated chore is damaged', async t => {
  const h = createDatabase();
  t.after(() => h.connection.close());
  await repository.initializeLocalDatabase(h.database);
  const previous = await readPersonalSettingsView(h.database);
  h.connection.exec("UPDATE chore_definitions SET definition_json='broken' WHERE rowid=(SELECT min(rowid) FROM chore_definitions)");
  let rows = 0;
  const view = await readPersonalSettingsView({ async getFirstAsync(sql, ...params) {
    assert.doesNotMatch(sql, /chore_definitions/u);
    rows++;
    return h.database.getFirstAsync(sql, ...params);
  } }, false);
  assert.equal(rows, 1);
  assert.deepEqual(view, { settings: previous.settings, chores: [] });
});

test('native settings reads use an independent read-only WAL snapshot and never display an unfinished planner transaction', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'liflow-settings-view-')); const path = join(directory, 'private.db'); const a = createDatabase(path);
  t.after(() => { a.connection.close(); rmSync(directory, { recursive: true }); }); await repository.initializeLocalDatabase(a.database);
  let peers = 0;
  const port = { ...a.database, async withExclusiveTransactionAsync(work) {
    peers++; const b = createDatabase(path);
    try { await b.database.withTransactionAsync(() => work(b.database));
      assert.throws(() => b.connection.exec('UPDATE household_settings SET heavy_daily_limit=8'), /readonly/u);
    } finally { b.connection.close(); }
  } };
  const original = await readPersonalSettingsView(port);
  a.connection.exec("BEGIN; UPDATE household_settings SET frequency_mode='relaxed'; UPDATE chore_definitions SET enabled=0;");
  const during = await readPersonalSettingsView(port); assert.deepEqual(during, original);
  a.connection.exec('COMMIT'); const after = await readPersonalSettingsView(port);
  assert.equal(after.settings.frequencyMode, 'relaxed'); assert.equal(after.chores.every(chore => !chore.enabled), true);
  a.connection.exec("BEGIN; UPDATE household_settings SET frequency_mode='frequent';");
  assert.equal((await readPersonalSettingsView(port)).settings.frequencyMode, 'relaxed'); a.connection.exec('ROLLBACK');
  assert.deepEqual(await readPersonalSettingsView(port), after); assert.equal(peers, 5);
});

test('opening the daily capacity editor sees the committed preferences before planning finishes', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'liflow-capacity-view-'));
  const path = join(directory, 'private.db');
  const { database, connection } = createDatabase(path);
  t.after(() => { connection.close(); rmSync(directory, { recursive: true }); });
  await repository.initializeLocalDatabase(database);
  const original = await repository.loadPersonalPlacementPreferences(database);
  database.withExclusiveTransactionAsync = async work => {
    const peer = createDatabase(path);
    try { await peer.database.withTransactionAsync(() => work(peer.database)); }
    finally { peer.connection.close(); }
  };
  const next = { ...original, maximumMinutes: 80 };
  let start, finish;
  const started = new Promise(resolve => { start = resolve; });
  const held = new Promise(resolve => { finish = resolve; });
  const writer = repository.withPlannerDatabaseOperation(database, async () => {
    connection.exec('BEGIN');
    connection.prepare(`INSERT INTO personal_adaptive_preferences(household_id, revision, preferences_json)
      SELECT household_id, 1, ? FROM household_settings WHERE 1
      ON CONFLICT(household_id) DO UPDATE SET preferences_json=excluded.preferences_json`).run(JSON.stringify(next));
    start(); await held;
    connection.exec('COMMIT');
  });
  await started;
  let timer;
  try {
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('capacity editor waited for the planner')), 2000); });
    assert.deepEqual(await Promise.race([repository.loadPersonalPlacementPreferences(database), timeout]), original);
  } finally { clearTimeout(timer); finish(); await writer; }
  assert.deepEqual(await repository.loadPersonalPlacementPreferences(database), next);
});

test('missing or damaged settings metadata fails without creating defaults or scheduling a chore', async t => {
  const h = createDatabase(); t.after(() => h.connection.close()); await repository.initializeLocalDatabase(h.database);
  h.connection.exec("UPDATE chore_definitions SET definition_json='broken' WHERE rowid=(SELECT min(rowid) FROM chore_definitions)");
  const before = h.connection.prepare('SELECT total_changes() n').get().n;
  await assert.rejects(readPersonalSettingsView(h.database)); assert.equal(h.connection.prepare('SELECT total_changes() n').get().n, before);
  await assert.rejects(readPersonalSettingsView({ getAllAsync: async () => [] }), /個人設定/u);
});

for (const platform of ['ios', 'android']) test(`${platform} settings consumers share a metadata read while the full planner remains pending and refresh does not wait for replanning`, async () => {
  const database = {}; const effects = []; let reads = 0, planning = 0, finish, paint;
  const waiting = new Promise(resolve => { finish = resolve; }); const frame = new Promise(resolve => { paint = resolve; });
  const view = { settings: { frequencyMode: 'balanced' }, chores: [{ id: 'private', enabled: true }] };
  const planner = { database, snapshot: null, refresh: async () => { planning++; await new Promise(() => {}); } };
  const { usePersonalSettingsData } = loadNativeModule('src/hooks/use-personal-settings-data.tsx', {
    react: { useMemo: work => work(), useCallback: work => work, useEffect: work => effects.push(work), useSyncExternalStore: (_subscribe, read) => read() },
    './use-planner-data': { usePlannerData: options => { assert.deepEqual(options, { personal: true }); return planner; } },
    '../features/planner/refresh-controller': { createPlannerRefreshController },
    '../features/planner/initial-display-gate': { waitForInitialFrame: () => frame },
    '../platform/storage/personal-settings-view': { readPersonalSettingsView: async used => {
      assert.equal(used, database);
      reads++;
      await waiting;
      return view;
    } },
  });
  assert.equal(usePersonalSettingsData().snapshot, null); assert.equal(usePersonalSettingsData().snapshot, null);
  effects.splice(0).forEach(work => work()); await new Promise(setImmediate); assert.equal(reads, 1); assert.equal(planning, 0);
  finish(); await new Promise(setImmediate);
  let current = usePersonalSettingsData();
  assert.deepEqual(current.snapshot.settings, view.settings);
  assert.deepEqual(current.snapshot.chores, view.chores);
  await current.refresh(); assert.equal(reads, 2); assert.equal(planning, 0, 'the current settings get a frame before full planning starts');
  paint(); await new Promise(setImmediate); assert.equal(planning, 1);
  current = usePersonalSettingsData(); assert.equal(current.error, null);
});

test('household edits refresh open chore views and leave inactive or disabled ones idle until reopened', async () => {
  const database = {}, calls = [], effects = [];
  let revision = 0;
  const planner = { database, snapshot: null, refresh: async () => {} };
  const { usePersonalSettingsData } = loadNativeModule('src/hooks/use-personal-settings-data.tsx', {
    react: { useMemo: work => work(), useCallback: work => work, useEffect: work => effects.push(work), useSyncExternalStore: (_subscribe, read) => read() },
    './use-planner-data': { usePlannerData: () => planner },
    '../features/planner/refresh-controller': { createPlannerRefreshController },
    '../features/planner/initial-display-gate': { waitForInitialFrame: async () => {} },
    '../platform/storage/personal-settings-view': { readPersonalSettingsView: async (_, includeChores) => {
      calls.push(includeChores);
      return { settings: { heavyDailyLimit: revision }, chores: includeChores ? [{ id: 'floor' }] : [] };
    } },
  });
  const mount = async options => {
    const data = usePersonalSettingsData(options);
    const cleanup = effects.pop()();
    await new Promise(setImmediate);
    return { data, cleanup };
  };
  await mount({ enabled: false });
  const household = await mount({ includeChores: false });
  await household.data.refresh({ settingsOnly: true });
  assert.deepEqual(calls.splice(0), [false, false]);
  const chores = await mount({});
  revision++;
  await household.data.refresh({ settingsOnly: true });
  assert.equal(chores.data.readSnapshot().settings.heavyDailyLimit, revision);
  assert.deepEqual(calls.splice(0).sort(), [false, true, true]);
  chores.cleanup();
  revision++;
  await household.data.refresh({ settingsOnly: true });
  assert.deepEqual(calls.splice(0), [false]);
  const reopened = await mount({});
  assert.equal(reopened.data.readSnapshot().settings.heavyDailyLimit, revision);
  assert.deepEqual(calls, [true]);
  reopened.cleanup();
  household.cleanup();
});
