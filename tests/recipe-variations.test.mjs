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

const everyday = [
  ['chicken-teriyaki', 'レモン照り焼き', 'レモン汁', 15, 'g', 341],
  ['nikujaga', 'カレー肉じゃが', 'カレー粉', 1, '小さじ', 329],
  ['cabbage-pasta', 'クリームパスタ', '薄力粉', 8, 'g', 434],
  ['rolled-egg', 'のりチーズ', 'ピザ用モッツァレラ', 16, 'g', 120],
  ['kinpira-burdock', '味噌きんぴら', 'みそ', 2, '小さじ', 111],
  ['tonjiru', 'ミルク豚汁', '牛乳', 150, 'ml', 307],
];
test('everyday variations use measured ingredients without changing the base dish', () => {
  for (const [id, , name, amount, unit, kcal] of everyday) {
    const original = catalog.recipes.find(r => r.id === id);
    const [, option] = catalog.versionsFor(original);
    assert.equal(option.baseId, id);
    assert.deepEqual(option.ingredients.find(row => row[0] === name), [name, amount, unit]);
    assert.ok(!original.ingredients.some(row => row[0] === name));
    assert.equal(new Set(option.ingredients.map(row => row[0])).size, option.ingredients.length);
    assert.equal(Math.round(recipeComposition(option).nutrition.kcal), kcal);
    assert.ok(catalog.recipeFlavors.includes(option.flavor));
    assert.notDeepEqual(option.steps, original.steps);
    assert.ok(option.steps.every(step => step?.length));
  }
  const milk = catalog.recipeVariations.find(r => r.id === 'tonjiru-milk');
  assert.equal(milk.ingredients.filter(([, , unit]) => unit === 'ml').reduce((total, [, ml]) => total + ml, 0), 400);
  assert.equal(milk.ingredients.find(([name]) => name === 'みそ')[1], 1.5);
  const miso = catalog.recipeVariations.find(r => r.id === 'kinpira-burdock-miso');
  assert.doesNotMatch(JSON.stringify([miso.steps, miso.ingredients]), /しょうゆ|砂糖/);
});

const pair = catalog.recipes.filter(r => ['cabbage-pasta', 'rolled-egg'].includes(r.id));
test('a second variation cannot exceed the remaining time after selecting the first', () => {
  for (const minutes of [41, 42]) {
    const window = { ...plan, windows: [{ meal: 'dinner', slots: [{ start: plan.now, end: plan.now + minutes * 60000 }] }] };
    const menu = selectMealMenus(pair, window, empty, 2, 'dinner').suggestions[0];
    const cream = menuVersions(menu, window, 'dinner', 2)[1];
    const options = menuVersions(cream, window, 'dinner', 2, 1);
    assert.deepEqual(options.map(m => m.minutes), minutes === 41 ? [40] : [40, 42]);
    assert.ok(options.every(m => m.start === menu.start && m.items[0].recipe.id === 'cabbage-pasta-cream'));
  }
});

for (const platform of ['ios', 'android']) {
  test(platform + ' standalone search opens each variation directly and switches back without a meal plan', async t => {
    const routes = [];
    const mocks = { './demo-store': { useRecipeDemo: () => ({ profile: empty, loaded: true }) },
      './use-meal-plan': { useMealPlan: () => ({ ...plan, windows: [] }) } };
    const library = screenHarness(file, { platform, exportName: 'RecipeCatalogScreen', mocks,
      navigate: (_, route) => routes.push(route) });
    t.after(() => library.unmount());
    await library.change('料理名・食材で検索', 'アレンジ');
    for (const [id] of everyday) assert.ok(library.text().includes(catalog.recipes.find(r => r.id === id).title));
    assert.doesNotMatch(library.text(), /豚のしょうが焼き/);
    for (const [id, query, ingredient] of everyday) {
      const variant = catalog.recipeVariations.find(r => r.baseId === id);
      await library.change('料理名・食材で検索', query);
      await library.press(variant.title + '、約' + variant.minutes + '分、' + variant.difficulty + '、' + variant.flavor);
      assert.equal(routes.at(-1).params.id, variant.id);
      const detail = screenHarness(file, { platform, exportName: 'RecipeDetailScreen', params: routes.at(-1).params, mocks });
      t.after(() => detail.unmount());
      assert.equal(detail.button(variant.variation).props.accessibilityState.selected, true);
      assert.ok(detail.text().includes(ingredient));
      await detail.press('基本');
      assert.equal(detail.button('基本').props.accessibilityState.selected, true);
      assert.ok(!detail.text().includes(variant.changeNote));
      await detail.press(variant.variation);
      assert.ok(detail.text().includes(variant.changeNote));
    }
  });

  test(platform + ' changing the side keeps the selected main and updates total time and nutrition', async t => {
    const screen = screenHarness(file, { platform, exportName: 'RecipeCatalogScreen',
      mocks: { './catalog': { ...catalog, recipes: pair }, './demo-store': { useRecipeDemo: () => ({ profile: empty, loaded: true }) },
        './use-meal-plan': { useMealPlan: () => plan } } });
    t.after(() => screen.unmount());
    await screen.press('献立');
    await screen.press('1人分の栄養の目安');
    await screen.press('ミルククリーム');
    assert.match(screen.text(), /合計約40分.*530kcal/s);
    await screen.press('のりチーズ');
    assert.match(screen.text(), /合計約42分.*パスタ（ミルククリーム）.*卵焼き（のりチーズ）.*555kcal/s);
  });
}

for (const platform of ['ios', 'android']) {
  test(platform + ' detail scales cooking water and meat, but never multiplies the fryer fill level', async t => {
    const open = id => {
      const detail = screenHarness(file, {
        exportName: 'RecipeDetailScreen', platform, params: { id, servings: '2', meal: 'dinner' },
        mocks: {
          './demo-store': { useRecipeDemo: () => ({ profile: empty, loaded: true }) },
          './use-meal-plan': { useMealPlan: () => plan },
        },
      });
      t.after(() => detail.unmount());
      return detail;
    };
    const fried = open(catalog.recipes.find(dish => dish.title === '鶏の唐揚げ').id);
    const oysters = open(catalog.recipes.find(dish => dish.title === 'かきフライ').id);
    const steamed = open('garlic-steamed-cabbage');
    const samosa = open('dish-e87ba0f7bc5ca9');
    const pepperBun = open('dish-802479124c2968');
    const bakedWithHoney = open('dish-074fc0b5c6058f');
    assert.equal(bakedWithHoney.text().split('1歳未満').length, 2);
    assert.doesNotMatch(steamed.text(), /1歳未満/);
    const pudding = open('dish-08e2de93844f75');
    assert.match(pudding.text(), /卵\s*1個/);
    const puddingCalories = pudding.button('1人分の栄養の目安').props.accessibilityValue.text;
    for (const [before, after] of [[2, 4], [4, 1], [1, 3]]) {
      for (const detail of [fried, steamed, oysters, pudding, samosa, pepperBun]) {
        await detail.press('分量、' + before + '人分');
        await detail.press(after + '人分');
      }
      assert.match(fried.text(), /鍋・機器の指定量/);
      assert.match(samosa.text(), /揚げ油\s*鍋・機器の指定量/);
      assert.match(samosa.text(), new RegExp('炒め油\\s*' + after + 'g'));
      assert.match(pepperBun.text(), new RegExp('水（肉あん用）\\s*' + 7 * after + 'ml'));
      assert.match(pepperBun.text(), new RegExp('水（生地用）\\s*' + 33 * after + 'ml'));
      assert.match(oysters.text(), /油（吸油量の目安）/);
      assert.ok(oysters.text().includes(15 * after + 'g'));
      assert.ok(fried.text().includes(160 * after + 'g'));
      assert.ok(steamed.text().includes(20 * after + 'ml'));
      assert.doesNotMatch(steamed.text(), /水40ml/);
      assert.ok(steamed.text().includes('小さじ' + after));
      assert.ok(pudding.text().includes(after / 2 + '個'));
      assert.ok(pudding.text().includes(after * 65 + 'g'));
      assert.equal(pudding.button('1人分の栄養の目安').props.accessibilityValue.text, puddingCalories);
    }
  });

  test(platform + ' recipe nutrition stays per person as the ingredient amounts change', async t => {
    const detail = screenHarness(file, {
      exportName: 'RecipeDetailScreen', platform, params: { id: 'hamburg-steak', servings: '2', meal: 'dinner' },
      mocks: {
        './demo-store': { useRecipeDemo: () => ({ profile: empty, loaded: true }) },
        './use-meal-plan': { useMealPlan: () => plan },
      },
    });
    t.after(() => detail.unmount());
    const label = '1人分の栄養の目安';
    const kcal = detail.button(label).props.accessibilityValue.text;
    assert.match(kcal, /^[1-9]\d+kcal$/);
    await detail.press(label);
    assert.match(detail.text(), /たんぱく質.*食塩相当量/s);
    for (const [before, after] of [[2, 4], [4, 1]]) {
      await detail.press('分量、' + before + '人分');
      await detail.press(after + '人分');
      assert.ok(detail.text().includes(120 * after + 'g'));
      assert.equal(detail.button(label).props.accessibilityValue.text, kcal);
    }
  });
}
