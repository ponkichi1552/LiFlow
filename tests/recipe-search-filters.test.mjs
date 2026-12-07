import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';

const searchLabel = '料理名・食材で検索';
const preferenceProfile = { preferences: { ingredients: [], dishes: [], categories: [] }, history: [] };

for (const platform of ['ios', 'android']) {
  test(`${platform} focusing recipe search opens all direct filters and preserves choices when showing results`, async t => {
    const routes = [];
    const ui = screenHarness('src/features/recipes/recipe-screens.tsx', {
      exportName: 'RecipeCatalogScreen', platform,
      mocks: {
        './demo-store': { useRecipeDemo: () => ({ profile: preferenceProfile }) },
        './use-meal-plan': { useMealPlan: () => ({ date: '2026-12-07', tomorrowBusy: false }) },
      },
      navigate: (...route) => routes.push(route),
    });
    t.after(() => ui.unmount());
    const search = () => ui.nodes().find(node => node.type === 'TextInput' && node.props.accessibilityLabel === searchLabel);
    assert.throws(() => ui.button('卵'), /missing button/);
    await ui.press('時間');
    assert.ok(ui.button('15分以内'), 'the compact time shortcut remains usable');
    search().props.onFocus();
    await ui.flush();
    for (const filter of ['卵', '15分以内', 'かんたん', 'みそ', '4人分']) {
      await ui.press(filter);
      assert.equal(ui.button(filter).props.accessibilityState.selected, true);
    }
    await ui.change(searchLabel, 'うどん');
    assert.ok(ui.button('卵と長ねぎのみそうどん、約15分、かんたん'));
    assert.doesNotMatch(ui.text(), /キャベツとツナのパスタ/u);

    await ui.press('結果を見る');
    assert.throws(() => ui.button('かんたん'), /missing button/);
    assert.equal(search().props.value, 'うどん');
    assert.equal(ui.button('食材 1種').props.accessibilityState.selected, true);
    assert.equal(ui.button('4人分').props.accessibilityState.selected, true);

    search().props.onFocus();
    await ui.flush();
    assert.equal(ui.button('みそ').props.accessibilityState.selected, true);
    search().props.onSubmitEditing();
    await ui.flush();
    assert.throws(() => ui.button('結果を見る'), /missing button/);
    await ui.press('卵と長ねぎのみそうどん、約15分、かんたん');
    assert.equal(routes.at(-1)[1].params.servings, '4');
  });
}
