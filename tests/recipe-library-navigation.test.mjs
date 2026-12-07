import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';

const libraryFile = 'src/features/chores/chore-library.tsx';
const recipeButton = '料理を探す';
const searchLabel = '家事、素材、困りごとを検索';
const chores = [{ id: 'room', name: '部屋の清掃', category: '部屋・玄関', instructions: ['床を拭く'] }];

for (const platform of ['ios', 'android']) {
  test(`${platform} the chore library opens the same recipe catalog as home and keeps its search`, async t => {
    const navigation = [];
    const ui = screenHarness(libraryFile, { exportName: 'ChoreLibrary', platform, props: { chores },
      mocks: { '../recipes/enabled': { mealDemoEnabled: true } },
      navigate: (action, route) => navigation.push([action, route]) });
    t.after(() => ui.unmount());
    await ui.change(searchLabel, '部屋');
    await ui.press(recipeButton);
    assert.deepEqual(navigation, [['push', { pathname: '/recipes', params: { demo: undefined } }]]);
    assert.equal(ui.nodes().find(node => node.props.accessibilityLabel === searchLabel).props.value, '部屋');
    assert.ok(ui.button('部屋の清掃の説明を開く'));
  });
}

test('the recipe entry stays within enabled guide libraries and uses the review profile for fixtures', async t => {
  const open = (mealDemoEnabled, props = {}, navigate) => {
    const ui = screenHarness(libraryFile, { exportName: 'ChoreLibrary', props: { chores: [], ...props }, navigate,
      mocks: { '../recipes/enabled': { mealDemoEnabled } } });
    t.after(() => ui.unmount());
    return ui;
  };

  assert.throws(() => open(false).button(recipeButton), /missing button/);
  const recording = { dateControl: null, checked: () => false, locked: () => false, toggle() {} };
  assert.throws(() => open(true, { recording }).button(recipeButton), /missing button/);

  const navigation = [];
  const preview = open(true, { recipePreview: true }, (...route) => navigation.push(route));
  await preview.press(recipeButton);
  assert.deepEqual(navigation, [['push', { pathname: '/recipes', params: { demo: 'preview' } }]]);
});
