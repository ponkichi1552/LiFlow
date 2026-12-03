import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';

for (const platform of ['ios', 'android']) {
  test(`${platform} the cold personal home can retry its failed first read without restarting`, async t => {
    let error = 'synthetic unavailable';
    const reads = [];
    const screen = screenHarness('src/app/(tabs)/index.tsx', { platform, mocks: {
      '@/hooks/use-planner-data': { usePlannerData: () => ({
        snapshot: null, database: undefined, loading: false, error,
        readError: () => error, readSnapshot: () => null,
        refresh: async options => { reads.push(options); error = null; },
      }) },
    } });
    t.after(() => screen.unmount());
    assert.match(screen.text(), /家事を読み込めませんでした/u);
    await screen.press('もう一度読み込む');
    assert.deepEqual(reads, [{ force: true }]);
    assert.doesNotMatch(screen.text(), /読み込めませんでした/u);
  });

  for (const cold of [true, false]) test(`${platform} ${cold ? 'cold' : 'open'} personal recording recovers a failed read without replaying a committed check or undo`, async t => {
    const today = '2026-12-02';
    const chore = { id: 'custom-chore-test', name: '合成家事', category: 'テスト', enabled: false };
    const receipt = { id: 'private-receipt', choreId: chore.id, completedLocalDate: today, outcome: 'completed', manualRecord: true };
    const saved = { today, settings: { setupCompleted: true }, chores: [chore], completions: [] };
    let snapshot = cold ? null : { ...saved, completions: [] };
    let error = cold ? 'synthetic first read failure' : null;
    let readFails = false;
    const writes = [];
    const reads = [];
    const screen = screenHarness('src/app/record-chore.tsx', { platform, effectDependencies: true,
      effect: run => run(), mocks: {
        '@/hooks/use-workspace': { useWorkspace: () => ({ ready: true }) },
        '@/features/sharing/v2-ui/workspace-data': { useWorkspaceDisplay: () => ({}) },
        '@/hooks/use-planner-data': { usePlannerData: () => ({
          snapshot, database: {}, error, readError: () => error, readSnapshot: () => snapshot,
          refresh: async options => {
            reads.push(options);
            error = readFails ? 'synthetic refresh failure' : null;
            if (!error) snapshot = { ...saved, completions: [...saved.completions] };
          },
        }) },
        '@/platform/storage/repository': {
          recordPersonalChore: async () => { writes.push('save'); saved.completions = [receipt]; return receipt; },
          undoCompletionReceipt: async (_db, current) => {
            assert.equal(current.id, receipt.id);
            writes.push('undo');
            saved.completions = [];
            return true;
          },
        },
        '@/features/google-sync/coordinator': { syncGoogleTasksAfterLocalCompletion() {} },
      },
    });
    t.after(() => screen.unmount());
    const check = () => screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === chore.name);
    const tapCheck = async () => { check().props.onPress(); await screen.flush(); };
    if (cold) {
      assert.match(screen.text(), /家事を読み込めませんでした/u);
      await screen.press('もう一度読み込む');
      assert.equal(writes.length, 0);
    }
    await screen.press('テスト、1件');
    assert.deepEqual(check().props.accessibilityState, { checked: false, disabled: false });
    for (const [operation, checked] of [['save', true], ['undo', false]]) {
      readFails = true;
      await tapCheck();
      assert.deepEqual(check().props.accessibilityState, { checked, disabled: true }, operation);
      assert.doesNotMatch(screen.text(), /取り消す/u);
      assert.equal(check().props.accessibilityHint, undefined);
      const previous = [...writes];
      await tapCheck();
      assert.deepEqual(writes, previous);
      readFails = false;
      await screen.press('もう一度読み込む');
      assert.deepEqual(writes, previous);
      assert.deepEqual(check().props.accessibilityState, { checked, disabled: false });
      assert.equal(screen.text().includes('取り消す'), checked);
      assert.equal(check().props.accessibilityHint, checked ? '選んだ日の記録を取り消します' : undefined);
    }
    assert.deepEqual(writes, ['save', 'undo']);
    assert.deepEqual(reads, Array.from({ length: cold ? 5 : 4 }, () => ({ force: true })));
  });
}
