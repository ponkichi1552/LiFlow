import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { allRecipeVersions, recipes } from '../src/features/recipes/catalog.ts';
import { householdRecipes } from '../src/features/recipes/catalog-household.ts';
import { householdFoods } from '../src/features/recipes/meal-foods-household.ts';
import { recipeComposition } from '../src/features/recipes/meal-composition.ts';
import { createRecipeSearch, filterRecipes, prepareRecipeSearch } from '../src/features/recipes/recommendations.ts';

const opts = query => ({ query, servings: 2, ingredients: [] });
test('researched dishes keep scalable portions and source records out of the mobile catalog', () => {
  for (const dish of householdRecipes) {
    assert.ok(recipes.includes(dish));
    assert.match(dish.id, /^dish-[0-9a-f]{14}$/);
    assert.doesNotMatch(JSON.stringify(dish), /https?:|liflow-\d|jsonl|dummy-test-/i);
    assert.equal(dish.portionMinutes.length, 4);
    assert.equal(dish.meals.length === 0, ['スープ・副菜', 'おやつ'].includes(dish.category), dish.title);
    assert.equal(dish.maxServings, 4);
    if (dish.fryingOil || dish.absorbedOil) {
      assert.notEqual(dish.fryingOil, dish.absorbedOil, dish.title);
      for (const oil of [dish.fryingOil, dish.absorbedOil].filter(Boolean)) {
        assert.equal(dish.ingredients.filter(([name]) => name === oil).length, 1, dish.title);
      }
    }
    assert.ok(new Set(dish.steps).size === dish.steps.length, dish.title);
    assert.ok(dish.ingredients.every(([name, quantity]) => name.trim() && Number.isFinite(quantity) && quantity > 0));
  }
});

test('unmeasured foods and discarded cooking oil never silently produce menu nutrition', () => {
  for (const [name, [code, ...values]] of Object.entries(householdFoods)) {
    assert.match(code, /^(?:\d{5}|FDC:\d{6}|11089\+11163)$/, name);
    assert.ok(values.slice(0, 7).every((n, index) => (index === 4 && n === null) || (Number.isFinite(n) && n >= 0)), name);
  }
  const known = householdRecipes.find(dish => dish.title === 'ぶりの照り焼き');
  assert.ok(recipeComposition(known).nutrition);
  assert.equal(recipeComposition({ ...known, nutritionUnavailable: true }).nutrition, undefined);
  assert.ok(recipeComposition(known).nutrition);
  assert.equal(recipeComposition(householdRecipes.find(dish => dish.title === '鶏の唐揚げ')).nutrition, undefined);
});

test('portion labels for the same ingredient preserve totals without guessing unfamiliar foods', () => {
  const nutrients = ingredients => recipeComposition({ ingredients }).nutrition;
  assert.deepEqual(nutrients([['バター（具用）', 7, 'g'], ['バター（ソース用）', 15, 'g']]),
    nutrients([['バター', 7, 'g'], ['バター', 15, 'g']]));
  assert.deepEqual(nutrients([['フランクフルトソーセージ（加熱済み）', 220, 'g']]),
    nutrients([['フランクフルトソーセージ', 220, 'g']]));
  assert.equal(nutrients([['バター（未登録の代替品）', 7, 'g']]), undefined);
  const pudding = recipes.find(dish => dish.id === 'dish-08e2de93844f75');
  const egg = pudding.ingredients.find(([name]) => name === '卵');
  assert.deepEqual(egg, ['卵', 1, '個']);
  assert.deepEqual(nutrients([egg]), nutrients([['卵', 50, 'g']]));
});

test('incremental kana, conversion, replacement, filters and backspace keep the full result order', () => {
  const find = createRecipeSearch(recipes);
  const ids = rows => rows.map(dish => dish.id);
  prepareRecipeSearch(recipes, 0, 16);
  for (const term of ['た', 'たま', 'たまご', '卵', '卵 焼', '卵 焼き', '卵', '', 'さ', 'さば', '鯖', '鯖　み', 'さば みそ', 'チキン南蛮']) {
    const filters = opts(term);
    assert.deepEqual(ids(find(filters)), ids(filterRecipes(recipes, filters)), term);
  }
  for (const servings of [4, 1, 2]) {
    for (const minutes of [15, 40, undefined]) {
      const filters = { ...opts('鶏肉'), servings, minutes, ingredients: ['しょうゆ'] };
      assert.deepEqual(ids(find(filters)), ids(filterRecipes(recipes, filters)));
    }
  }
  assert.equal(find(opts('チキン南蛮'))[0].title, 'チキン南蛮');
  const chicken = find(opts('鶏肉'));
  assert.ok(chicken.some(r => r.title === 'チキン南蛮'));
  assert.ok(!chicken.some(r => r.title === '酸辣湯'));
  const mixed = find(opts('豚肉'));
  assert.ok(mixed.some(r => r.id === 'hamburg-steak'));
  assert.ok(find(opts('牛肉')).some(r => r.id === 'hamburg-steak'));
});

test('spice fiber is never invented or counted towards the menu minimum', () => {
  const dish = householdRecipes.find(r => !r.nutritionUnavailable && r.ingredients.some(([name]) => name === 'こしょう'));
  assert.ok(dish);
  const without = recipeComposition({ ...dish, ingredients: dish.ingredients.filter(([name]) => name !== 'こしょう') });
  const { nutrition } = recipeComposition(dish);
  assert.equal(nutrition.partialFiber, true);
  assert.equal(nutrition.fiber, without.nutrition.fiber);
  assert.ok(nutrition.kcal > without.nutrition.kcal);
  const extra = recipeComposition({ ...dish, ingredients: [...dish.ingredients, ['こしょう', 3, 'g']] });
  assert.equal(extra.nutrition.partialFiber, true);
  assert.equal(extra.nutrition.fiber, nutrition.fiber);
  assert.ok(extra.nutrition.kcal > nutrition.kcal);
  const baking = recipeComposition({ ...dish, ingredients: [...dish.ingredients, ['ベーキングパウダー', 8, 'g']] });
  assert.equal(baking.nutrition.partialFiber, true);
  assert.equal(baking.nutrition.fiber, nutrition.fiber);
  assert.ok(Math.abs(baking.nutrition.salt - nutrition.salt - 17.3 * 8 / 200) < 1e-8);
  const unknown = recipeComposition({ ...dish, ingredients: [...dish.ingredients, ['未登録の調味料', 8, 'g']] });
  assert.equal(unknown.nutrition, undefined);
});

test('at least 3,000 distinct base dishes remain without menu-only rows or variations', () => {
  const visible = recipes.filter(dish => !dish.menuOnly && !dish.baseId);
  assert.ok(new Set(visible.map(dish => dish.title)).size >= 3000);
  assert.deepEqual(new Set(filterRecipes(recipes, opts('')).filter(dish => !dish.menuOnly)), new Set(visible));
});

test('live search puts chicken dishes above recipes containing chicken stock, including after deletion', () => {
  const soup = recipes.find(dish => dish.title === '麩のストラッチャテッラ');
  const rows = [soup, ...recipes.filter(dish => dish !== soup)];
  const search = createRecipeSearch(rows, true);
  for (const word of ['チキン', 'チキン南', 'チキン南蛮', 'ちきん', 'ﾁｷﾝ']) {
    const matches = search(opts(word));
    assert.ok(matches[0].title.startsWith('チキン'));
    if (word.includes('南')) assert.equal(matches[0].title, 'チキン南蛮');
    else assert.ok(matches.includes(soup));
    assert.deepEqual(new Set(matches), new Set(filterRecipes(rows, opts(word))));
  }
});

test('water labeled by purpose leaves nutrients unchanged without treating broth as water', () => {
  const dish = recipes.find(r => recipeComposition(r).nutrition);
  const withLiquid = name => recipeComposition({ ...dish, ingredients: [...dish.ingredients, [name, 100, 'ml']] });
  assert.deepEqual(withLiquid('水（生地用）'), recipeComposition(dish));
  assert.equal(withLiquid('水（ゆで汁）').nutrition, undefined);
});

test('weighed ingredients include both meats and retain measurable nutrients for small seasonings', () => {
  const recipe = recipes.find(dish => dish.id === 'hamburg-steak');
  const meat = recipe.ingredients.find(([name]) => name.includes('合いびき肉'));
  const total = recipeComposition(recipe).nutrition;
  const other = recipeComposition({ ...recipe, ingredients: recipe.ingredients.filter(row => row !== meat) }).nutrition;
  assert.equal(meat[1], 240);
  assert.ok(Math.abs(total.kcal - other.kcal - (251 + 209) * 0.6) < 1e-6);
  assert.ok(Math.abs(total.protein - other.protein - (17.1 + 17.7) * 0.6) < 1e-6);
  assert.ok(recipeComposition(recipes.find(dish => dish.id === 'omurice')).nutrition);
});

test('separately boiled noodles use drained weight and discarded brine is never counted as eaten', () => {
  const dish = recipes.find(item => item.title === '五目そうめん');
  assert.equal(dish.drainedNoodles, true);
  for (const [name, kcal, salt] of [
    ['そうめん（乾燥）', 114 * 2.7, 0.2 * 2.7],
    ['そば（乾燥）', 113 * 2.6, 0.1 * 2.6],
    ['うどん（乾燥）', 117 * 2.4, 0.5 * 2.4],
  ]) {
    const sample = { ...dish, ingredients: [[name, 200, 'g']] };
    const { nutrition } = recipeComposition(sample);
    assert.ok(Math.abs(nutrition.salt - salt) < 1e-8);
    assert.ok(Math.abs(nutrition.kcal - kcal) < 1e-8);
    assert.ok(recipeComposition({ ...sample, drainedNoodles: false }).nutrition.salt > salt);
  }
  assert.equal(recipeComposition(recipes.find(item => item.title === 'そら豆の塩ゆで')).nutrition, undefined);
});

test('cuisine and dish type compose with ingredients and invalidate incremental search', async () => {
  const { typeOfDish, cuisineOf, dishTypeOptions, cuisineOptions } = await import('../src/features/recipes/catalog-classification.ts');
  const { allRecipeVersions } = await import('../src/features/recipes/catalog.ts');
  for (const row of allRecipeVersions) {
    assert.ok(dishTypeOptions.includes(typeOfDish(row)), row.title);
    if (cuisineOf(row)) assert.ok(cuisineOptions.includes(cuisineOf(row)), row.title);
    assert.ok(row.ingredients.every(([, amount, unit]) => Number.isFinite(amount) && amount > 0 && unit), row.title);
    assert.ok(row.minutes > 0 && (!row.portionMinutes || row.minutes === row.portionMinutes[1]), row.title);
  }
  const find = createRecipeSearch(recipes, true);
  const criteria = { ...opts('豆腐'), cuisine: '中華', dishType: '主菜' };
  const chinese = find(criteria);
  assert.ok(chinese.some(d => d.title === '麻婆豆腐'));
  assert.ok(chinese.every(d => cuisineOf(d) === '中華' && typeOfDish(d) === '主菜'));
  const soup = find({ ...criteria, cuisine: '和食', dishType: '汁物' });
  assert.ok(soup.some(d => d.title === '豆腐とわかめのみそ汁'));
  assert.ok(soup.every(d => !chinese.includes(d)));
  assert.ok(find(opts('豆腐')).length > soup.length);
});

test('bone-in or shell-on weights count only the edible share, already edible ingredients stay unchanged', () => {
  const per100 = name => recipeComposition({ ingredients: [[name, 200, 'g']] }).nutrition;
  for (const [whole, edible, rate] of [
    ['鶏手羽先（骨付き）', '鶏手羽先（可食部）', 0.6],
    ['鶏手羽元（骨付き）', '鶏手羽元', 0.7],
    ['あさり（砂抜き済み・殻付き）', 'あさりむき身', 0.3],
  ]) {
    const before = per100(edible);
    assert.ok(before.protein > 0);
    for (const name of ['kcal', 'protein', 'salt', 'calcium']) {
      assert.ok(Math.abs(per100(whole)[name] - before[name] * rate) < 1e-8, whole);
    }
  }
});

test('tap categories separate noodle ingredients, snacks and cooking methods', async () => {
  const { matchesDishType, recipeFilterGroups, snackOptions, cuisineOptions } = await import('../src/features/recipes/catalog-classification.ts');
  const find = createRecipeSearch(recipes, true);
  for (const dishType of [...recipeFilterGroups.flatMap(([, values]) => values), ...snackOptions]) {
    const rows = find({ ...opts(''), dishType });
    assert.ok(rows.length, dishType);
    assert.ok(rows.every(r => matchesDishType(r, dishType)), dishType);
  }
  for (const cuisine of cuisineOptions) assert.ok(find({ ...opts(''), cuisine }).length, cuisine);
  const titles = dishType => find({ ...opts(''), dishType }).map(r => r.title);
  assert.ok(titles('そば').includes('ざるそば'));
  assert.ok(!titles('そば').some(title => /焼きそば|油そば|中華そば/.test(title)));
  assert.ok(!titles('うどん').includes('長崎皿うどん'));
  assert.ok(titles('揚げ物').includes('とんかつ'));
  assert.ok(!titles('揚げ物').includes('しょうがと油揚げの炊き込みご飯'));
  assert.ok(titles('冷たいお菓子').includes('コーヒーゼリー'));
  assert.ok(titles('焼き菓子').includes('バタークッキー'));
  assert.ok(titles('和菓子').includes('みたらし団子'));
  assert.ok(titles('軽食').every(title => !titles('デザート').includes(title)));
  assert.ok(find(opts('間食')).some(r => r.title === 'ティラミス'));
  assert.ok(find(opts('スープ')).some(r => r.title === '豆腐とわかめのみそ汁'));
});

test('detail estimates cap cooking inputs and stay out of nutrition-constrained menus', async () => {
  const { recipeDetailNutrition } = await import('../src/features/recipes/meal-composition.ts');
  const estimated = recipes.filter(r => r.estimatedIntake);
  assert.ok(estimated.length > 700);
  for (const dish of estimated) {
    assert.ok(dish.nutritionUnavailable);
    assert.equal(recipeComposition(dish).nutrition, undefined);
    const n = recipeDetailNutrition(dish);
    assert.ok(n, dish.title);
    for (const key of ['kcal', 'protein', 'fat', 'carbohydrate', 'fiber', 'salt', 'calcium']) {
      assert.ok(Number.isFinite(n[key]) && n[key] >= 0, dish.title);
    }
    for (const key of Object.keys(dish.estimatedIntake)) {
      assert.equal(dish.ingredients.filter(([name]) => name === key).length, 1, dish.title);
    }
  }
  const dish = recipes.find(r => r.title === 'とんかつ');
  assert.equal(dish.ingredients.find(([n]) => n === '油')[1], 300);
  assert.equal(dish.estimatedIntake.油, 25);
  const kcal = recipeDetailNutrition(dish).kcal;
  assert.ok(kcal > 250 && kcal < 800);
  assert.equal(recipeDetailNutrition({ ...dish, estimatedIntake: { 油: 310 } }), undefined);
  assert.equal(recipeDetailNutrition({ ...dish, ingredients: [...dish.ingredients, ['未知の食材', 5, 'g']] }), undefined);
  const pasta = recipes.find(r => r.id === 'pork-tomato-meat-sauce-pasta');
  assert.ok(recipeDetailNutrition(pasta).salt < 3);
});

test('nanbanzuke reserves marinating time and counts only the consumed marinade', () => {
  const dish = householdRecipes.find(row => row.title === '豆あじの南蛮漬け');
  assert.equal(dish.minutes, 160);
  assert.ok(dish.portionMinutes.every(n => n > 120));
  assert.match(dish.steps.at(-1), /2時間以上/);
  const marinade = ['しょうゆ', 'みりん', '酢', '砂糖'];
  const ingredients = dish.ingredients.map(([name, amount, unit]) =>
    [name, marinade.includes(name) ? amount / 2 : amount, unit]);
  const measured = recipeComposition(dish).nutrition;
  const full = recipeComposition({ ...dish, consumedFraction: undefined }).nutrition;
  assert.ok(measured.salt < full.salt && measured.kcal < full.kcal);
  assert.deepEqual(measured, recipeComposition({ ...dish, ingredients, consumedFraction: undefined }).nutrition);
  assert.equal(dish.ingredients.find(([name]) => name === 'しょうゆ')[1], 54);
  for (const invalid of [-1, 1.5, NaN]) {
    assert.equal(recipeComposition({ ...dish, consumedFraction: { しょうゆ: invalid } }).nutrition, undefined);
  }
});

test('lemon teriyaki keeps its own sauce and the same chicken cooking endpoint', () => {
  const base = recipes.find(dish => dish.id === 'chicken-teriyaki');
  const lemon = allRecipeVersions.find(dish => dish.id === 'chicken-teriyaki-lemon');
  assert.match(lemon.steps[0], /レモン汁/);
  assert.notEqual(base.steps[0], lemon.steps[0]);
  assert.deepEqual(lemon.steps.slice(1), base.steps.slice(1));
  assert.match(base.steps[1], /4〜5分.*75℃.*1分以上/);
});

test('Ise udon uses the reviewed two-serving sauce ratio and adds stock after boiling', () => {
  const dish = recipes.find(item => item.id === 'dish-4bd382a0f1e770');
  assert.deepEqual(dish.ingredients.slice(1, 5), [
    ['しょうゆ', 54, 'g'], ['みりん', 54, 'g'], ['かつおだし', 30, 'g'], ['砂糖', 4.5, 'g'],
  ]);
  assert.match(dish.steps[1], /煮立てる。だしを加え/);
});
