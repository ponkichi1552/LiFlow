import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';

for (const platform of ['ios', 'android']) {
  test(`${platform} home chore selection finds Japanese names and locations across scripts while retaining its category`, async t => {
    let locationReads = 0;
    const chores = [
      { id: 'sink', name: 'シンクを洗う', category: '台所', location: 'キッチンA' },
      { id: 'wall', name: '壁を洗う', category: '浴室', location: '浴室' },
      { id: 'retired', name: 'シンク（旧）', category: '台所', location: 'キッチンA', archived: true },
    ].map(({ location, ...chore }) => ({ ...chore, enabled: false, frequencyDaysByMode: { balanced: 7 },
      get locationOrAppliance() { locationReads++; return location; },
    }));
    const calls = [];
    const ui = screenHarness('src/app/chores/index.tsx', { platform, navigate: (...args) => calls.push(args),
      snapshot: () => ({ chores, appliances: [], scheduleEntries: [], settings: { frequencyMode: 'balanced' } }),
      mocks: { '@/hooks/use-workspace': { useWorkspace: () => ({ userId: null }) } },
    });
    t.after(() => ui.unmount());
    const ids = () => ui.nodes().find(node => node.type === 'FlatList').props.data.map(chore => chore.id);
    assert.deepEqual(ids(), ['sink', 'wall']);
    assert.equal(locationReads, 0);
    await ui.change('家事を検索', 'しんく');
    assert.deepEqual(ids(), ['sink']);
    const scanned = locationReads;
    await ui.change('家事を検索', 'ｷｯﾁﾝａ　しんく');
    assert.deepEqual(ids(), ['sink']);
    await ui.press('浴室');
    assert.deepEqual(ids(), []);
    await ui.press('すべて');
    assert.equal(locationReads, scanned);
    await ui.press('個別設定');
    assert.deepEqual(calls.at(-1), ['push', { pathname: '/settings/chore/[id]', params: { id: 'sink' } }]);
  });
}
