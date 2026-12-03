import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createHouseholdChoreDefinitions, HOUSEHOLD_CARE_IDS } from '../src/domain/chores/catalog.ts';
import { HOUSEHOLD_CARE_GUIDE } from '../src/domain/chores/household-care-guide.ts';
import { viewedGuideLine, viewedGuideProcedure } from '../src/features/chores/practical-guide-copy.ts';
import { practicalGuideForChore } from '../src/features/chores/practical-guide-content.ts';
import { createPersonalChoreDefinitions } from '../src/domain/chores/personal-catalog.ts';

for (const platform of ['ios', 'android']) {
  test(`${platform} household guides omit the reported filler and put routine cautions after the numbered steps`, t => {
    const chores = createPersonalChoreDefinitions('test');
    const knownFiller = new Map([
      ['002', ['浴槽、床・壁、鏡・蛇口、排水口のごみ受けを掃除します。', 'ぬれた床で滑らないようにし、浴槽のふちに乗らない。']],
      ['003', ['換気をし、床の物をよける。', '道具を片付け、乾燥を確認して']],
      ['007', ['たたむかハンガーに掛けて収納する。', '洗濯機が止まっていることを確認し、使用後清掃が指定された', '必要な道具', '洗濯ばさみ']],
      ['014', ['火と電源を切り、天板や部品が冷めてから始める。']],
      ['077', ['乾いた食器を収納する。']],
      ['078', ['落ちない焦げや部品の分解は通常の拭き取りに含めない。']],
    ]);
    for (const [id, forbidden] of knownFiller) {
      const chore = chores.find(row => row.id.endsWith(id));
      const screen = screenHarness('src/features/chores/chore-guide.tsx', {
        exportName: 'ChoreGuide', platform, props: { chore, mode: 'balanced' },
      });
      t.after(() => screen.unmount());
      const text = screen.text();
      for (const line of forbidden) assert.ok(!text.includes(line), line);
      const steps = text.indexOf('家事の手順');
      const cautions = text.indexOf('注意事項');
      if (id === '002') {
        assert.match(text, /浴槽・床.*排水口.*別の洗剤.*鏡・水栓/u);
      } else if (id !== '007') {
        assert.ok(steps >= 0 && (cautions < 0 || cautions > steps), id);
      }
      if (id === '007') {
        assert.match(text, /洗濯表示の見方.*毛布・タオルケット・枕.*厚手・レースのカーテン/u);
        assert.match(text, /防水性.*脱水だけでも入れない/u);
        assert.match(text, /食用油.*乾燥機.*発火/u);
      }
      if (id === '014') {
        assert.match(text, /ガスコンロ.*バーナーキャップ.*IH.*高温注意表示/u);
      }
    }
  });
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
    const text = screen.text();
    assert.equal(text.split(warning).length - 1, 1);
    assert.ok(text.includes('家事の手順'));
    assert.ok(text.indexOf(warning) < text.indexOf('家事の手順'));
    assert.ok(!text.includes('詳しい手順・注意点'));
  });
  test(`${platform} bundled guide visuals appear in the matching guide on entry`, t => {
    const chores = createPersonalChoreDefinitions('test');
    for (const suffix of ['086', '090']) {
      const chore = chores.find(item => item.id.endsWith(suffix));
      const screen = screenHarness('src/features/chores/chore-guide.tsx', { exportName: 'ChoreGuide', platform, props: { chore, mode: 'balanced' } });
      t.after(() => screen.unmount());
      const figures = screen.nodes().filter(node => node.type === 'Image' || node.props.accessibilityRole === 'image');
      if (suffix === '090') {
        assert.equal(figures.length, 1);
        assert.match(figures[0].props.accessibilityLabel, /穴あきボタンの側面.*糸足/u);
      } else {
        assert.equal(figures.length, 0);
        assert.match(screen.text(), /浅い容器に小分け.*注意事項.*豆知識/u);
      }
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
  test(`${platform} all 36 guides render reviewed instructions on entry with cadence conditions and fixed table minutes`, () => {
    const catalog = createHouseholdChoreDefinitions('local-household');
    for (const [index, source] of HOUSEHOLD_CARE_GUIDE.entries()) {
      const chore = catalog.find(row => row.id === HOUSEHOLD_CARE_IDS[index]);
      const screen = screenHarness('src/features/chores/chore-guide.tsx', { exportName: 'ChoreGuide', platform, props: { chore, mode: 'balanced' } });
      const text = screen.text();
      assert.ok(text.includes(source.name));
      assert.equal(text.includes('判断のポイント'), Boolean(practicalGuideForChore(chore)?.tips.length));
      assert.ok(!text.includes('確認に使った資料'));
      assert.ok(text.includes('家事の手順'));
      assert.ok(!text.includes('詳しい手順・注意点'));
      assert.ok(text.includes(source.frequency)); if (source.conditions) assert.ok(text.includes(source.conditions));
      assert.ok(text.includes(`目安 約${source.estimatedMinutes}分`));
      const description = viewedGuideLine(chore, 'description', source.description);
      if (description) assert.ok(text.includes(description));
      const { emergency, sections } = viewedGuideProcedure(chore);
      assert.ok(sections.length > 0, source.name);
      for (const section of [...(emergency ? [emergency] : []), ...sections]) {
        if (section.title) assert.ok(text.includes(section.title), source.name);
        for (const step of section.steps) assert.ok(text.includes(step), `${source.number} shows the reviewed instruction`);
      }
      screen.unmount();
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
