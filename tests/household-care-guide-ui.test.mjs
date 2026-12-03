import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createHouseholdChoreDefinitions, HOUSEHOLD_CARE_IDS } from '../src/domain/chores/catalog.ts';
import { HOUSEHOLD_CARE_GUIDE } from '../src/domain/chores/household-care-guide.ts';
import { viewedGuideLine } from '../src/features/chores/practical-guide-copy.ts';
import { createPersonalChoreDefinitions } from '../src/domain/chores/personal-catalog.ts';

for (const platform of ['ios', 'android']) {
  test(`${platform} opening the plumbing guide from search shows gas emergency advice before routine checks`, async t => {
    const chore = createHouseholdChoreDefinitions('test-household').find(row => row.id === 'builtin-chore-43');
    const snapshot = { household: { id: 'test-household' }, settings: { frequencyMode: 'balanced' }, chores: [chore] };
    const screen = screenHarness('src/app/(tabs)/guide.tsx', { platform, snapshot: () => snapshot,
      mocks: { '@/components/workspace-tab': { WorkspaceTab: ({ children }) => children } } });
    t.after(() => screen.unmount());
    const search = screen.nodes().find(node => node.type === 'TextInput' && node.props.accessibilityLabel === '家事、素材、困りごとを検索');
    assert.match(search.props.placeholder, /素材.*困りごと/u);
    await screen.change('家事、素材、困りごとを検索', '水回り ガス');
    await screen.press('水回り設備の点検の説明を開く');
    const warning = 'ガス事業者の緊急窓口へすぐ連絡する。';
    assert.ok(screen.text().includes(warning), 'Emergency advice is visible without opening the detailed steps');
    assert.ok(screen.text().indexOf(warning) < screen.text().indexOf('判断のポイント'));
    await screen.press('詳しい手順・注意点を開く');
    assert.equal(screen.text().split(warning).length - 1, 1);
    assert.ok(screen.text().includes('家事の手順'));
  });
  test(`${platform} bundled guide visuals appear in the matching expanded instructions`, async t => {
    const chores = createPersonalChoreDefinitions('test');
    for (const [suffix, label] of [
      ['086', '残り物を小分けし、ふた付きの容器に入れて冷蔵した例'],
      ['090', '穴あきボタンの側面。ボタンと布の間を通る糸を、横から巻いて束ねた部分が糸足です。'],
    ]) {
      const chore = chores.find(item => item.id.endsWith(suffix));
      const screen = screenHarness('src/features/chores/chore-guide.tsx', { exportName: 'ChoreGuide', platform, props: { chore, mode: 'balanced' },
        mocks: { '../../../assets/images/chore-leftovers-storage.jpg': 1 } });
      t.after(() => screen.unmount());
      assert.ok(!screen.nodes().some(node => node.props.accessibilityLabel === label));
      await screen.press('詳しい手順・注意点を開く');
      assert.ok(screen.nodes().some(node => node.props.accessibilityLabel === label));
    }
  });
  test(`${platform} a directly opened guide document and library reveal their laid-out content without requiring the home screen first`, () => {
    const chores = createHouseholdChoreDefinitions('local-household').slice(0, 1);
    for (const [file, exportName, path, props] of [
      ['src/components/chore-book.tsx', 'ChoreBook', '../platform/diagnostics/startup-splash', { chores, selectedId: chores[0].id, title: '家事の説明', renderChore: chore => chore.description, onBack() {} }],
      ['src/features/chores/chore-library.tsx', 'ChoreLibrary', '../../platform/diagnostics/startup-splash', { chores, onOpen() {} }],
    ]) {
      let revealed = 0;
      const screen = screenHarness(file, { exportName, platform, props, mocks: { [path]: { finishStartupDisplay: () => { revealed++; } } } });
      assert.equal(revealed, 0);
      const surface = screen.nodes().find(node => typeof node.props.onLayout === 'function');
      assert.ok(surface, `${exportName} must release the native splash when its own surface is ready`);
      surface.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 700 } } });
      assert.equal(revealed, 1);
    }
  });
  test(`${platform} all 36 guides render the document cadence conditions and fixed table minutes`, async () => {
    const catalog = createHouseholdChoreDefinitions('local-household');
    for (const [index, source] of HOUSEHOLD_CARE_GUIDE.entries()) {
      const chore = catalog.find(row => row.id === HOUSEHOLD_CARE_IDS[index]);
      const screen = screenHarness('src/features/chores/chore-guide.tsx', { exportName: 'ChoreGuide', platform, props: { chore, mode: 'balanced' } });
      const text = screen.text();
      assert.ok(text.includes(source.name));
      assert.ok(text.includes('判断のポイント'));
      assert.ok(!text.includes('確認に使った資料'));
      assert.ok(!text.includes('家事の手順'));
      assert.ok(text.includes(source.frequency)); if (source.conditions) assert.ok(text.includes(source.conditions));
      assert.ok(text.includes(`目安 約${source.estimatedMinutes}分`));
      await screen.press('詳しい手順・注意点を開く');
      const opened = screen.text();
      const description = viewedGuideLine(chore, 'description', source.description);
      if (description) assert.ok(opened.includes(description));
      for (const step of source.instructions) {
        const revised = viewedGuideLine(chore, 'instructions', step);
        if (revised) assert.ok(opened.includes(revised), `${source.number} shows the reviewed instruction`);
        else assert.ok(!opened.includes(step), `${source.number} omits the removed duplicate`);
      }
    }
  });
  test(`${platform} a cadence-free guide opens its configuration before any enable write and respects read-only access`, async () => {
    let configured = 0; let saves = 0;
    const props = { name: '暖房器具の使用前点検', enabled: false, requiresCycleSelection: true,
      onConfigure: () => { configured++; }, save: async () => { saves++; } };
    const screen = screenHarness('src/features/chores/chore-plan-toggle.tsx', { exportName: 'ChorePlanToggle', platform, props });
    const control = () => screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === '暖房器具の使用前点検を定期予定に入れる');
    control().props.onPress(); await screen.flush();
    assert.equal(configured, 1); assert.equal(saves, 0); assert.equal(control().props.accessibilityState.checked, false);
    props.readOnly = true; screen.render();
    const checkbox = control();
    assert.equal(checkbox.props.accessibilityRole, 'checkbox'); assert.equal(checkbox.props.accessibilityState.disabled, true);
    checkbox.props.onPress(); await screen.flush();
    assert.equal(configured, 1); assert.equal(saves, 0);
  });

  test(`${platform} a guide checkbox preserves the setting after a failed save and submits only one in-flight change`, async t => {
    const saved = []; let release;
    const props = { name: '部屋の清掃', enabled: false, save: value => {
      saved.push(value);
      return new Promise((resolve, reject) => { release = { resolve, reject }; });
    } };
    const screen = screenHarness('src/features/chores/chore-plan-toggle.tsx', { exportName: 'ChorePlanToggle', platform, props });
    t.after(() => screen.unmount());
    const control = () => screen.nodes().find(node => node.props.accessibilityRole === 'checkbox');
    const initial = control(); initial.props.onPress(); initial.props.onPress(); await screen.flush();
    assert.deepEqual(saved, [true]); assert.equal(control().props.accessibilityState.disabled, true);
    release.reject(new Error('保存に失敗')); await screen.flush();
    assert.equal(control().props.accessibilityState.checked, false);
    assert.equal(control().props.accessibilityState.disabled, false);
    assert.ok(screen.text().includes('予定の設定を保存できませんでした'));
    control().props.onPress(); await screen.flush(); props.enabled = true; release.resolve(); await screen.flush();
    assert.deepEqual(saved, [true, true]);
    assert.equal(control().props.accessibilityState.checked, true);
    assert.equal(control().props.accessibilityState.disabled, false);
  });
}
