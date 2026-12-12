import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import * as catalog from '../src/features/recipes/catalog.ts';
import { recipeComposition } from '../src/features/recipes/meal-composition.ts';
import { menuVersions, selectMealMenus } from '../src/features/recipes/meal-menus.ts';
import { mealPlan, rankRecipes, recipeMinutesForServings } from '../src/features/recipes/recommendations.ts';

const base = catalog.recipes.find(recipe => recipe.id === 'pork-chickpea-taco-rice');
const [, mild, baked] = catalog.versionsFor(base);
const plan = mealPlan(Date.parse('2026-12-07T18:00:00+09:00'), 'Asia/Tokyo', []);
const empty = { servings: 2, history: [], preferences: { ingredients: [], dishes: [], categories: [] } };
const file = 'src/features/recipes/recipe-screens.tsx';

test('versions have distinct keys and recalculate quantities, heat steps, nutrients and kitchen time', () => {
  assert.equal(new Set(catalog.allRecipeVersions.map(r => r.id)).size, catalog.allRecipeVersions.length);
  assert.deepEqual(catalog.versionsFor(baked), [base, mild, baked]);
  const kcal = r => recipeComposition(r).nutrition.kcal;
  assert.ok(Math.abs(kcal(base) - kcal(mild) - 3 * 338 / 200) < 1e-8);
  assert.ok(Math.abs(kcal(baked) - kcal(base) - 10 * 269 / 200) < 1e-8);
  for (const recipe of [base, mild, baked]) assert.match(recipe.steps.join(''), /75℃以上を1分以上/);
  assert.doesNotMatch(mild.steps.join(''), /カレー粉/);
  assert.equal(mild.ingredients.some(([name]) => name === 'カレー粉'), false);
  for (const servings of [1, 2, 3, 4]) {
    const minutes = recipeMinutesForServings(baked, servings) + 5;
    const window = duration => ({ ...plan, windows: [{ meal: 'dinner', slots: [{ start: plan.now, end: plan.now + duration * 60000 }] }] });
    const original = selectMealMenus([base], window(minutes), empty, servings, 'dinner').suggestions[0];
    const options = menuVersions(original, window(minutes), 'dinner', servings);
    assert.deepEqual(options.map(m => m.items[0].recipe.id), [base.id, mild.id, baked.id]);
    assert.equal(options[2].minutes, minutes);
    assert.equal(options[2].nutrition.kcal, kcal(baked));
    assert.equal(menuVersions(original, window(minutes - 1), 'dinner', servings).length, 2);
  }
});

for (const platform of ['ios', 'android']) {
  test(platform + ' opens an exact favorite, changes portions and keeps the base recipe independent', async t => {
    let profile = { ...empty, preferences: { ...empty.preferences, dishes: [base.id] } };
    const routes = [];
    const open = (exportName, params = {}) => {
      const screen = screenHarness(file, { exportName, platform, params, navigate: (_, route) => routes.push(route),
        mocks: { './demo-store': { useRecipeDemo: () => ({ profile, loaded: true, update: fn => { profile = fn(profile); } }) },
          './use-meal-plan': { useMealPlan: () => plan } } });
      t.after(() => screen.unmount());
      return screen;
    };
    const library = open('RecipeCatalogScreen');
    await library.change('料理名・食材で検索', 'タコライス');
    assert.equal(library.text().match(/タコライス/g)?.length, 1);
    await library.change('料理名・食材で検索', '焼きチーズ');
    assert.match(library.text(), /タコライス（焼きチーズ）/);
    const detail = open('RecipeDetailScreen', { id: base.id, servings: '2', meal: 'dinner' });
    await detail.press('1人分の栄養の目安');
    assert.match(detail.text(), /598kcal/);
    await detail.press('辛さ控えめ');
    assert.match(detail.text(), /593kcal/);
    await detail.press('焼きチーズ');
    assert.match(detail.text(), /約23分.*40g.*612kcal.*トースター/s);
    await detail.press('分量、2人分');
    await detail.press('4人分');
    assert.match(detail.text(), /約36分.*80g.*612kcal/s);
    await detail.press('お気に入りに追加');
    await detail.press('夕食に作った料理として記録');
    assert.equal(profile.history[0].id, baked.id);
    assert.equal(rankRecipes([base], plan, profile, 'dinner').length, 0);
    assert.equal(rankRecipes([base], plan, profile, 'lunch').length, 1);
    await detail.press('基本');
    assert.ok(detail.button('お気に入りから外す'));
    assert.match(detail.text(), /約20分.*60g.*598kcal/s);
    await library.press('お気に入り');
    await library.press(baked.title + '、約23分、かんたん、ピリ辛');
    assert.equal(routes.at(-1).params.id, baked.id);
    const again = open('RecipeDetailScreen', routes.at(-1).params);
    assert.equal(again.button('焼きチーズ').props.accessibilityState.selected, true);
    await again.press('夕食に作った記録を取り消す');
    await again.press('お気に入りから外す');
    assert.deepEqual(profile.history, []);
    assert.deepEqual(profile.preferences.dishes, [base.id]);
  });
  test(platform + ' switching a menu version updates totals and opens its matching instructions', async t => {
    const routes = [];
    const screen = screenHarness(file, { exportName: 'RecipeCatalogScreen', platform,
      navigate: (_, route) => routes.push(route),
      mocks: { './catalog': { ...catalog, recipes: [base] }, './demo-store': { useRecipeDemo: () => ({ profile: empty, loaded: true }) },
        './use-meal-plan': { useMealPlan: () => plan } } });
    t.after(() => screen.unmount());
    await screen.press('献立');
    await screen.press('1人分の栄養の目安');
    await screen.press('焼きチーズ');
    assert.match(screen.text(), /合計約28分.*612kcal/s);
    await screen.press(baked.title + '、主食・主菜・副菜');
    assert.equal(routes.at(-1).params.id, baked.id);
    await screen.press('基本');
    assert.match(screen.text(), /合計約20分.*598kcal/s);
  });
}
