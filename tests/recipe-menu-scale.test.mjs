import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { recipes } from '../src/features/recipes/catalog.ts';
import { combineRecipeCompositions, recipeComposition } from '../src/features/recipes/meal-composition.ts';
import { mealMenuReplacements, menuKey, prepareMenuIngredients, selectMealMenus, suggestMenus } from '../src/features/recipes/meal-menus.ts';
import { mealPlan } from '../src/features/recipes/recommendations.ts';

const now = Date.parse('2026-12-14T18:00:00+09:00');
const profile = { servings: 4, history: [], preferences: { ingredients: [], dishes: [], categories: [] } };
const dinner = (minutes, split = false) => mealPlan(now, 'Asia/Tokyo', [{
  start: now + (minutes + 10) * 60_000, end: now + (split ? 120 : 360) * 60_000,
}]);
const byId = id => recipes.find(recipe => recipe.id === id);
function copies(recipe, count) {
  return Array.from({ length: count }, (_, i) => ({ ...recipe, id: recipe.id + '-' + i }));
}

// Below each dish's energy ceiling, but cannot fit with any anchor in these fixtures.
const padding = copies({ ...byId('komatsuna-namul'), ingredients: [['砂糖', 380, 'g']] }, 420);

function checkWideCatalog() {
  const catalog = Array.from({ length: 10_000 }, (_, i) => {
    const recipe = recipes[i % recipes.length];
    return { ...recipe, id: recipe.id + '-' + i, title: recipe.title + i };
  });
  for (const minutes of [20, 300]) {
    const { candidates, suggestions } = selectMealMenus(catalog, dinner(minutes), profile, 4, 'dinner');
    assert.equal(suggestions.length, 3);
    assert.equal(new Set(suggestions.map(menu => menu.items[0].recipe.flavor)).size, 3);
    assert.equal(new Set(suggestions.map(menu => menu.items[0].recipe.mainIngredient)).size, 3);
    assert.ok(candidates.length < 100, 'keep the choices needed for the cards and swaps');
    for (const menu of candidates) {
      assert.equal(menu.start, now);
      assert.ok(menu.minutes <= minutes);
      assert.ok(menu.items.every(item => item.recipe.maxServings >= 4));
      const composition = combineRecipeCompositions(menu.items.map(item => recipeComposition(item.recipe)));
      assert.deepEqual(menu.nutrition, composition.nutrition);
      assert.ok(menu.nutrition.kcal >= 400 && menu.nutrition.kcal <= 850 && menu.nutrition.salt <= 2.5);
      assert.ok(menu.nutrition.protein >= 15 && menu.nutrition.fiber >= 4);
      assert.ok(composition.amounts.staple >= 40 && composition.amounts.main >= 6 && composition.amounts.side >= 70);
    }
  }
}

function checkThreeDishes() {
  const anchors = copies(byId('ginger-pork'), 5_000);
  const sides = copies(byId('komatsuna-namul'), 4_998);
  const plan = dinner(60, true);
  const catalog = [...anchors, ...sides];
  assert.deepEqual(suggestMenus(catalog, plan, profile, 'dinner', 4), []);
  const rice = byId('heated-rice');
  catalog.push(rice, { ...rice, id: 'other-rice' });
  const favorite = anchors.at(-1).id;
  const preferences = { ...profile.preferences, dishes: [favorite] };
  const { suggestions, candidates } = selectMealMenus(catalog, plan, { ...profile, preferences }, 4, 'dinner');
  const first = suggestions[0];
  assert.equal(menuKey(first), [favorite, rice.id, sides[0].id].join('/'));
  assert.equal(first.start, now + 120 * 60_000);
  assert.equal(first.minutes, 61);
  for (const { recipe } of first.items) {
    const [swap] = mealMenuReplacements(candidates, first, recipe.id);
    assert.equal(swap.retained, 2);
    assert.equal(swap.menu.start, first.start);
    assert.ok(!swap.menu.items.some(item => item.recipe.id === recipe.id));
    assert.ok(candidates.includes(swap.menu));
  }
}

// A synchronous regression to full enumeration must not exhaust the test runner's heap.
if (process.argv[2] === '--catalog-scale') {
  checkWideCatalog();
  checkThreeDishes();
} else {
  test('10,000 dishes keep diverse menus and three-dish swaps even with the only staples at the end', () => {
    execFileSync(process.execPath, ['--max-old-space-size=256', fileURLToPath(import.meta.url), '--catalog-scale'],
      { timeout: 10_000, env: {}, stdio: 'pipe' });
  });

  test('large and exhaustive menu searches agree across meals, portions, preferences and split slots', () => {
    const sample = ['ginger-pork', 'komatsuna-namul', 'heated-rice', 'natto-leek-omelet', 'tomato-shiso-salad',
      'cabbage-nori-salad', 'natto-tomato-shiso-rice', 'banana-yogurt-oats', 'quick-mackerel-tomato-rice'].map(byId);
    const padded = [...padding, ...sample];
    const plan = mealPlan(Date.parse('2026-12-14T06:00:00+09:00'), 'Asia/Tokyo', [
      { start: now + 32 * 60_000, end: now + 120 * 60_000 },
    ]);
    for (const meal of ['breakfast', 'lunch', 'dinner']) {
      for (const servings of [1, 4]) {
        const options = { ...profile, preferences: { ...profile.preferences, ingredients: ['納豆'] },
          history: [{ date: '2026-12-13', id: 'ginger-pork', meal }, { date: plan.date, id: 'natto-leek-omelet', meal }] };
        const expected = suggestMenus(sample, plan, options, meal, servings);
        assert.ok(expected.length);
        assert.deepEqual(suggestMenus(padded, plan, options, meal, servings), expected);
      }
    }
  });

  test('cached menus recheck a shifted start and a shorter, longer or split slot', () => {
    const rice = byId('heated-rice');
    const side = byId('komatsuna-namul');
    const slow = { ...rice, id: 'slow', minutes: 45, portionMinutes: [45, 45, 45, 45],
      ingredients: [...rice.ingredients, ...side.ingredients] };
    const unknown = { ...byId('natto-tomato-shiso-rice'), nutritionUnavailable: true };
    const catalog = [...padding, byId('ginger-pork'), rice, side, slow, unknown];
    const meals = plan => suggestMenus(catalog, plan, profile, 'dinner', 4)
      .map(menu => [menuKey(menu), menu.minutes, (menu.start - now) / 60_000]);
    const triple = ['ginger-pork/heated-rice/komatsuna-namul', 61, 0];
    const pair = ['ginger-pork/slow', 76, 0];
    assert.equal(prepareMenuIngredients(catalog, 0, 16), 16);
    assert.deepEqual(meals(dinner(61)), [triple]);
    assert.equal(prepareMenuIngredients(catalog, catalog.length - 3, 16), catalog.length);
    assert.deepEqual(meals(dinner(80)), [pair]);
    const later = dinner(80);
    later.windows[0].slots[0].start += 60_000;
    assert.deepEqual(meals(later), [[pair[0], 76, 1]]);
    assert.deepEqual(meals(dinner(61, true)), [triple]);
    assert.deepEqual(meals(dinner(60, true)), [[pair[0], 76, 120]]);
    assert.deepEqual(meals(dinner(60)), []);
    assert.deepEqual(meals(dinner(80)), [pair]);
    assert.deepEqual(meals(dinner(4)), []);
  });

  test('two partial portions can complete the staple even when neither is a full serving', () => {
    const rice = { ...byId('heated-rice'), ingredients: [['パックごはん', 150, 'g']] };
    const side = byId('komatsuna-namul');
    const half = { ...side, ingredients: [...side.ingredients, ...rice.ingredients] };
    const catalog = [...padding, byId('ginger-pork'), rice, half];
    assert.deepEqual(suggestMenus(catalog, dinner(61), profile, 'dinner', 4).map(menuKey),
      ['ginger-pork/heated-rice/komatsuna-namul']);
  });

  test('swapping the only standalone staple can still replace the pair together', () => {
    const catalog = [...padding, ...copies(byId('natto-tomato-shiso-rice'), 6),
      ...['tofu-komatsuna-ankake-udon', 'spinach-cheese-omelet', 'heated-rice', 'quick-tuna-shiso-rice', 'tomato-shiso-salad'].map(byId)];
    const { suggestions, candidates } = selectMealMenus(catalog, dinner(60), profile, 4, 'dinner');
    const current = suggestions.find(menu => menuKey(menu) === 'spinach-cheese-omelet/heated-rice');
    assert.ok(current);
    const [swap] = mealMenuReplacements(candidates, current, 'heated-rice');
    assert.equal(menuKey(swap.menu), 'quick-tuna-shiso-rice/tomato-shiso-salad');
    assert.equal(swap.menu.start, current.start);
  });

  test('a swap can use a second side when the fastest pair would start in an earlier slot', () => {
    const slow = { ...byId('tomato-shiso-salad'), id: 'late-side', minutes: 35, portionMinutes: [35, 35, 35, 35] };
    const catalog = [...padding, slow, ...['spinach-cheese-omelet', 'heated-rice', 'quick-tuna-shiso-rice', 'tomato-shiso-salad'].map(byId)];
    const { suggestions, candidates } = selectMealMenus(catalog, dinner(20, true), profile, 4, 'dinner');
    const current = suggestions.find(menu => menuKey(menu) === 'spinach-cheese-omelet/heated-rice');
    assert.equal(current.start, now + 120 * 60_000);
    const [swap] = mealMenuReplacements(candidates, current, 'heated-rice');
    assert.equal(menuKey(swap.menu), 'quick-tuna-shiso-rice/late-side');
    assert.equal(swap.menu.start, current.start);
  });
}
