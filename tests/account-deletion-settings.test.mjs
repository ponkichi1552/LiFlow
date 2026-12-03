import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
const { initializeLocalDatabase } = await import('../src/platform/storage/repository.ts');
const { readPersonalSettingsView } = await import('../src/platform/storage/personal-settings-view.ts');

const followup = '削除の状態を確認';
const settings = 'src/app/settings.tsx';
const flush = async screen => { for (let i = 0; i < 12; i++) await screen.flush(); };

for (const platform of ['ios', 'android']) {
  test(`${platform} account settings reopen a saved deletion receipt after signing out`, async t => {
    const { connection, database } = createDatabase();
    t.after(() => connection.close());
    await initializeLocalDatabase(database);
    const snapshot = { ...await readPersonalSettingsView(database), today: '2026-12-03', timeZone: 'Asia/Tokyo' };
    const workspace = { userId: null, active: null, ready: true };
    let savedReceipt = 'a'.repeat(64);
    let reads = 0, checks = 0;
    const runtime = {
      readSavedAccountDeletionReceipt: async () => { reads++; return savedReceipt; },
      refreshAccountDeletionReceipt: async value => { assert.equal(value, savedReceipt); checks++; return 'completed'; },
      openAccountDeletion: async () => assert.fail('The receipt route must never open an account deletion session'),
    };
    const routes = [];
    const open = section => screenHarness(settings, {
      platform, database, snapshot: () => snapshot, params: { section }, navigate: (...args) => routes.push(args),
      effectDependencies: true, layoutEffect: setup => setup(), effect: setup => setup(), focusDependencies: true,
      mocks: {
        '@/contexts/workspace-context': { WorkspaceContext: { _currentValue: workspace } },
        '@/features/google-sync/background-task': {},
        '@/features/google-sync/google-oauth-config': { getGoogleSyncOAuthConfig: () => ({ configured: false }) },
        '@/platform/google-tasks/google-sign-in-gateway': { hasGoogleTasksSession: async () => false },
        '@/platform/sharing/account-deletion-config': { accountDeletionEnabled: true },
        '../../platform/sharing/account-deletion-config': { accountDeletionEnabled: true },
        '../../platform/sharing/account-deletion': runtime,
        '@/platform/sharing/account-deletion': runtime,
      },
    });

    const primary = open('account');
    t.after(() => primary.unmount());
    await flush(primary);
    assert.ok(primary.button(followup));
    assert.equal(reads, 1);
    assert.equal(checks, 0);
    await primary.press(followup);
    const [navigation, target] = routes.at(-1);
    assert.equal(navigation, 'push');
    assert.equal(target.pathname, '/settings');

    const receipt = open(target.params.section);
    t.after(() => receipt.unmount());
    await flush(receipt);
    assert.match(receipt.text(), /アカウントを削除しました/u);
    assert.ok(!receipt.text().includes(savedReceipt));
    assert.equal(checks, 1);

    savedReceipt = null;
    const absent = open('account');
    t.after(() => absent.unmount());
    await flush(absent);
    assert.throws(() => absent.button(followup), /missing button/u);

    workspace.userId = 'different-account';
    const signedIn = open('account');
    t.after(() => signedIn.unmount());
    await flush(signedIn);
    assert.ok(signedIn.button('アカウントを削除'));
    assert.throws(() => signedIn.button(followup), /missing button/u);
    assert.equal(checks, 1);
  });
}
