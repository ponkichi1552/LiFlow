import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import * as catalogData from '../src/features/recipes/catalog.ts';
import { combineRecipeCompositions, recipeComposition, recipeMealRoles, rolesForAmounts } from '../src/features/recipes/meal-composition.ts';
import { mealMenuReplacements, selectMealMenus, suggestMealSide, suggestMenus } from '../src/features/recipes/meal-menus.ts';
import { mealPlan, menuPlan, toggleCooked } from '../src/features/recipes/recommendations.ts';

const { recipes } = catalogData;
// Use a fixed selection for exact replacement paths and nutrition values.
const swapCatalog = recipes.filter(r => r.menuOnly || ['oyakodon', 'komatsuna-namul'].includes(r.id));
const timeZone = 'Asia/Tokyo';
const at = time => Date.parse(`2026-12-07T${time}:00+09:00`);
const busy = (start, end) => ({ start: at(start), end: at(end) });
const profile = { servings: 2, history: [], preferences: { ingredients: [], dishes: [], categories: [] } };
const byId = id => recipes.find(recipe => recipe.id === id);

test('meal roles use measured ingredients and known composition instead of catalog categories', () => {
  assert.deepEqual(recipeMealRoles(byId('oyakodon')), ['staple', 'main']);
  assert.deepEqual(recipeMealRoles(byId('mackerel-tomato')), ['main', 'side']);
  assert.deepEqual(recipeMealRoles(byId('cabbage-pasta')), ['staple', 'side']);
  assert.deepEqual(recipeMealRoles(byId('natto-nori-rice')), ['staple', 'main']);
  assert.deepEqual(recipeMealRoles(byId('rolled-egg')), ['main']);
  assert.deepEqual(recipeMealRoles(byId('spinach-goma-ae')), ['side']);
  assert.deepEqual(recipeMealRoles(byId('tofu-wakame-miso-soup')), []);
  assert.deepEqual(recipeMealRoles({ ...byId('oyakodon'), ingredients: [['温かいごはん', 150, 'g'], ['鶏もも肉', 60, 'g']] }), []);
  assert.deepEqual(recipeMealRoles({ ...byId('oyakodon'), ingredients: [['温かいごはん', 2, '杯'], ['鶏もも肉', 2, '枚']] }), []);
});

test('snacks are not paired with a meal even if their ingredients meet a role', () => {
  const main = byId('oyakodon');
  const side = { ...byId('spinach-goma-ae'), category: 'おやつ', meals: [] };
  const plan = mealPlan(at('18:00'), timeZone, []);
  assert.equal(suggestMealSide([main, side], main, plan, profile, 'dinner', 2), undefined);
  assert.equal(suggestMealSide([main, side], side, plan, profile, 'dinner', 2), undefined);
  assert.deepEqual(suggestMenus([main, side], plan, profile, 'dinner', 2), []);
});

test('a side requires a known uninterrupted slot for both dishes and cleanup', () => {
  const main = byId('oyakodon');
  const exact = mealPlan(at('18:00'), timeZone, [busy('18:45', '23:30')]);
  const pair = suggestMealSide(swapCatalog, main, exact, profile, 'dinner', 2);
  assert.equal(pair.item.roles[0], 'side');
  assert.deepEqual({ start: pair.start, minutes: pair.minutes }, { start: at('18:00'), minutes: 35 });
  const split = mealPlan(at('18:00'), timeZone, [busy('18:35', '19:00'), busy('19:35', '23:30')]);
  assert.equal(suggestMealSide(swapCatalog, main, split, profile, 'dinner', 2), undefined);
  assert.equal(suggestMealSide(swapCatalog, main, exact, profile, 'dinner', 4), undefined);
  assert.equal(suggestMealSide(swapCatalog, main, mealPlan(at('18:00'), timeZone), profile, 'dinner', 2), undefined);
  const delayed = mealPlan(at('18:00'), timeZone, [busy('18:35', '21:00')]);
  const laterPair = suggestMealSide(swapCatalog, main, { ...delayed, tomorrowBusy: true }, profile, 'dinner', 2);
  assert.equal(laterPair.start, at('21:00'));
  assert.equal(laterPair.minutes, 35);
  assert.equal(suggestMealSide(swapCatalog, main, delayed, profile, 'lunch', 2), undefined);
});

test('side suggestions skip other main dishes and keep preference order on a tie', () => {
  const main = byId('oyakodon');
  const otherMain = byId('ginger-pork');
  const side = byId('komatsuna-namul');
  const favorite = { ...side, id: 'favorite-side' };
  let reads = 0;
  const catalog = [main, { ...otherMain, get ingredients() { reads++; return otherMain.ingredients; } }, side, favorite];
  const plan = mealPlan(at('18:00'), timeZone, []);
  const preferred = { ...profile, preferences: { ...profile.preferences, dishes: [favorite.id] } };
  assert.equal(suggestMealSide(catalog, main, plan, profile, 'dinner', 2).item.recipe.id, side.id);
  assert.equal(suggestMealSide(catalog, main, plan, preferred, 'dinner', 2).item.recipe.id, favorite.id);
  assert.equal(reads, 0);
});

test('menus cover all three food groups for each selected meal and every portion fits the same slot', () => {
  for (const [meal, time, appointments] of [
    ['breakfast', '06:00', [busy('06:15', '07:00')]],
    ['lunch', '11:30', [busy('11:45', '12:30')]],
    ['dinner', '18:00', [busy('18:35', '21:00')]],
  ]) {
    const plan = mealPlan(at(time), timeZone, appointments);
    for (const servings of [1, 2, 3, 4]) {
      const suggestions = suggestMenus(recipes, plan, profile, meal, servings);
      assert.ok(suggestions.length > 0, `${meal} for ${servings}`);
      for (const menu of suggestions) {
        assert.equal(new Set(menu.items.map(item => item.recipe.id)).size, menu.items.length);
        const { amounts } = combineRecipeCompositions(menu.items.map(item => recipeComposition(item.recipe)));
        const compiled = rolesForAmounts(amounts);
        assert.ok(compiled.includes('staple'));
        assert.ok(compiled.includes('side') || (meal === 'breakfast' && amounts.fruit >= 80 && amounts.dairy >= 100));
        assert.ok(compiled.includes('main') || (meal === 'breakfast' && amounts.dairy >= 100));
        assert.ok(menu.nutrition.protein >= (meal === 'breakfast' ? 12 : 15));
        assert.ok(menu.nutrition.fiber >= (meal === 'breakfast' ? 3 : 4));
        assert.ok(menu.nutrition.salt <= (meal === 'breakfast' ? 2 : 2.5));
        assert.ok(menu.items.every(({ recipe }) => recipe.maxServings >= servings));
        const end = menu.start + menu.minutes * 60_000;
        assert.ok(appointments.every(appointment => menu.start >= appointment.end || end + 10 * 60_000 <= appointment.start));
      }
    }
  }
});

test('finishing the first recipe does not replace the displayed menu', () => {
  const plan = mealPlan(at('12:00'), timeZone, []);
  const menus = suggestMenus(swapCatalog, plan, profile, 'lunch', 2);
  const multiDish = menus.find(menu => menu.items.length > 1);
  assert.ok(multiDish);
  const late = suggestMenus(swapCatalog, mealPlan(at('18:00'), timeZone, [busy('18:35', '21:00')]), profile, 'dinner', 2);
  assert.ok(late.length > 0);
  assert.ok(late[0].start <= late.at(-1).start);
  const recorded = toggleCooked(profile, multiDish.items[0].recipe.id, plan.date, 'lunch');
  assert.deepEqual(suggestMenus(swapCatalog, plan, recorded, 'lunch', 2), menus);
});

test('menus respect selected meal and leave unknown or blocked availability empty', () => {
  for (const appointments of [undefined, [busy('17:00', '23:30')]]) {
    assert.deepEqual(suggestMenus(recipes, mealPlan(at('18:00'), timeZone, appointments), profile, 'dinner', 2), []);
  }
  assert.deepEqual(suggestMenus(recipes, mealPlan(at('18:00'), timeZone, []), profile, 'breakfast', 2), []);
  const emptyLunch = mealPlan(at('12:00'), timeZone, [busy('11:00', '16:00')]);
  assert.deepEqual(suggestMenus(recipes, emptyLunch, profile, 'lunch', 2), []);
  assert.ok(suggestMenus(recipes, emptyLunch, profile, 'dinner', 2).length > 0);
  assert.equal(selectMealMenus(recipes, mealPlan(at('10:28'), timeZone, []), profile, 2).meal, 'lunch');
  assert.deepEqual(selectMealMenus(recipes, emptyLunch, profile, 2, 'lunch'), { meal: 'lunch', suggestions: [], candidates: [] });
});

test('weekday four-serving menus and one-dish replacements fit a twenty-minute window', () => {
  const plan = mealPlan(at('18:00'), timeZone, [busy('18:30', '23:30')]);
  const { candidates, suggestions } = selectMealMenus(swapCatalog, plan, profile, 4, 'dinner');
  assert.ok(suggestions.length >= 2);
  const [meal] = suggestions;
  assert.equal(meal.start, at('18:00'));
  assert.equal(meal.minutes, 20);
  assert.equal(meal.usesCookedRice, false);
  assert.ok(Math.abs(meal.nutrition.kcal - 544.12) < 0.001);
  const replacements = mealMenuReplacements(candidates, meal, 'quick-mackerel-tomato-rice');
  const replacement = replacements.find(entry => entry.recipe.id === 'quick-tuna-shiso-rice').menu;
  assert.deepEqual(replacement.items.map(item => item.recipe.id), ['quick-tuna-shiso-rice', 'quick-cabbage-chickpea-salad']);
  assert.equal(replacement.minutes, 20);
  assert.equal(replacement.usesCookedRice, true);
  assert.ok(Math.abs(replacement.nutrition.kcal - 511.02) < 0.001);
  const mirrored = mealMenuReplacements(candidates, replacement, 'quick-tuna-shiso-rice');
  assert.equal(mirrored[0].retained, 1);
  assert.ok(mirrored[0].menu.items.some(item => item.recipe.id === 'quick-cabbage-chickpea-salad'));
  const [otherSide] = mealMenuReplacements(candidates, replacement, 'quick-cabbage-chickpea-salad');
  assert.equal(otherSide.recipe.id, 'quick-tomato-chickpea-salad');
  assert.equal(otherSide.menu.minutes, 20);
  assert.equal(otherSide.retained, 1);
  const split = mealPlan(at('18:00'), timeZone, [busy('18:30', '21:00')]);
  const later = selectMealMenus(swapCatalog, split, profile, 4, 'dinner');
  assert.ok(later.candidates.some(candidate => candidate.start === at('21:00')));
  assert.ok(mealMenuReplacements(later.candidates, replacement, 'quick-tuna-shiso-rice')
    .every(choice => choice.menu.start === at('18:00')));
  const shortened = mealPlan(at('18:01'), timeZone, [busy('18:30', '23:30')]);
  assert.deepEqual(suggestMenus(swapCatalog, shortened, profile, 'dinner', 4), []);
});

test('nutrition includes seasoning, adds quantities across dishes and marks unknown ingredients', () => {
  const base = byId('quick-mackerel-tomato-rice');
  const { nutrition } = recipeComposition(base);
  assert.ok(Math.abs(nutrition.protein - 26.77) < 0.001);
  assert.ok(Math.abs(nutrition.salt - 0.72) < 0.001);
  const salted = { ...base, ingredients: [...base.ingredients, ['塩', 5, 'g']] };
  assert.ok(recipeComposition(salted).nutrition.salt > 3);
  const plan = mealPlan(at('18:00'), timeZone, []);
  assert.deepEqual(suggestMenus([salted], plan, profile, 'dinner', 4), []);
  const partial = recipeComposition({ ...base, ingredients: [['キャベツ', 80, 'g']] });
  assert.deepEqual(rolesForAmounts(partial.amounts), []);
  assert.deepEqual(rolesForAmounts(combineRecipeCompositions([partial, partial]).amounts), ['side']);
  const unknown = { ...base, ingredients: [...base.ingredients, ['ドレッシング', null, '適量']] };
  assert.equal(recipeComposition(unknown).nutrition, undefined);
  assert.deepEqual(suggestMenus([unknown], plan, profile, 'dinner', 4), []);
});

for (const platform of ['ios', 'android']) {
  test(`${platform} a side shows the same time before and after opening it for the selected portions`, async t => {
    const plan = mealPlan(at('18:00'), timeZone, []);
    const routes = [];
    const open = (exportName, params = {}) => {
      const screen = screenHarness('src/features/recipes/recipe-screens.tsx', {
        platform, exportName, params, navigate: (_, route) => routes.push(route),
        mocks: {
          './catalog': { ...catalogData, recipes: [byId('mackerel-tomato'), byId('heated-rice')] },
          './demo-store': { useRecipeDemo: () => ({ profile, loaded: true }) },
          './use-meal-plan': { useMealPlan: () => plan },
        },
      });
      t.after(() => screen.unmount());
      return screen;
    };
    const catalog = open('RecipeCatalogScreen');
    await catalog.change('料理名・食材で検索', 'さば缶のトマト煮');
    await catalog.press('さば缶のトマト煮、約20分、かんたん、トマト');
    const main = open('RecipeDetailScreen', routes.at(-1).params);
    assert.match(main.text(), /合わせて約33分.*パックごはん約8分/s);
    await main.press('分量、2人分');
    await main.press('4人分');
    assert.match(main.text(), /合わせて約45分.*パックごはん約14分/s);
    await main.press('パックごはん、約14分、かんたん、プレーン');
    const side = open('RecipeDetailScreen', routes.at(-1).params);
    assert.match(side.text(), /パックごはん約14分.*材料4人分.*600g/s);
  });

  test(`${platform} menu mode and meal sides carry the meal and portions to individual recipes`, async t => {
    const routes = [];
    const noon = mealPlan(at('12:00'), timeZone, [busy('12:30', '14:30')]);
    const getScreen = (exportName, params = {}, plan = noon) => {
      const screen = screenHarness('src/features/recipes/recipe-screens.tsx', { exportName, platform, params,
        navigate: (action, route) => routes.push([action, route]),
        mocks: { './catalog': { ...catalogData, recipes: swapCatalog }, './demo-store': { useRecipeDemo: () => ({ profile, loaded: true }) }, './use-meal-plan': { useMealPlan: () => plan } },
      });
      t.after(() => screen.unmount());
      return screen;
    };
    const catalog = getScreen('RecipeCatalogScreen');
    await catalog.change('料理名・食材で検索', 'さば');
    await catalog.press('献立');
    assert.equal(catalog.button('昼食').props.accessibilityState.selected, true);
    assert.equal(catalog.button('夕食').props.accessibilityState.selected, false);
    assert.doesNotMatch(catalog.text(), /昼食の献立/);
    assert.ok(catalog.button('さばと豆のトマト丼を入れ替え'));
    assert.equal(catalog.button('1人分の栄養の目安').props.accessibilityState.expanded, false);
    assert.match(catalog.text(), /温かいごはんを使う/);
    await catalog.press('献立の人数、2人分');
    await catalog.press('4人分');
    await catalog.press('1人分の栄養の目安');
    assert.match(catalog.text(), /544kcal/);
    await catalog.press('さばと豆のトマト丼を入れ替え');
    await catalog.press('ツナと青じその混ぜごはんに変更（キャベツと豆のレモンあえ付き）');
    assert.match(catalog.text(), /511kcal/);
    assert.match(catalog.text(), /キャベツと豆のレモンあえ/);
    await catalog.press('ツナと青じその混ぜごはん、主食・主菜');
    const [action, route] = routes.at(-1);
    assert.equal(action, 'push');
    assert.deepEqual(route.params, { id: 'quick-tuna-shiso-rice', demo: undefined, servings: '4', meal: 'lunch', combination: '1' });
    const fromMenu = getScreen('RecipeDetailScreen', route.params);
    assert.ok(fromMenu.button('分量、4人分'));
    assert.doesNotMatch(fromMenu.text(), /合わせる一品/);
    const individual = getScreen('RecipeDetailScreen', { id: 'oyakodon', servings: '2', meal: 'lunch' }, mealPlan(at('12:00'), timeZone, []));
    assert.match(individual.text(), /合わせる一品/);
    assert.match(individual.text(), /合わせて約35分/);
    await individual.press('小松菜のごまナムル、約10分、かんたん、塩・ごま');
    assert.deepEqual(routes.at(-1)[1].params, { id: 'komatsuna-namul', demo: undefined, servings: '2', meal: 'lunch', combination: '1' });
    const blocked = getScreen('RecipeDetailScreen', { id: 'oyakodon', servings: '2', meal: 'lunch' },
      mealPlan(at('12:00'), timeZone, [busy('12:35', '17:00')]));
    assert.doesNotMatch(blocked.text(), /合わせる一品/);
    await catalog.press('朝食');
    assert.equal(catalog.button('朝食').props.accessibilityState.selected, true);
    assert.equal(catalog.button('昼食').props.accessibilityState.selected, false);
    assert.equal(catalog.button('朝食').props.accessibilityValue.text, '明日');
    assert.match(catalog.text(), /明日の朝食/);
    assert.doesNotMatch(catalog.text(), /時間帯は過ぎました/);
    await catalog.press('すべて');
    assert.equal(catalog.nodes().find(n => n.type === 'TextInput' && n.props.accessibilityLabel === '料理名・食材で検索').props.value, 'さば');
  });
}

test('expanded recipes keep distinct identities, usable portions and complete food composition', () => {
  assert.equal(new Set(recipes.map(r => r.id)).size, recipes.length);
  assert.equal(new Set(recipes.map(r => r.title)).size, recipes.length);
  for (const recipe of recipes) {
    assert.equal(new Set(recipe.ingredients.map(i => i[0])).size, recipe.ingredients.length, recipe.id);
    if (!recipe.portionMinutes) continue;
    assert.equal(recipe.portionMinutes[1], recipe.minutes);
    assert.deepEqual(recipe.portionMinutes, [...recipe.portionMinutes].sort((a, b) => a - b), recipe.id);
    assert.ok(recipe.portionMinutes.every(n => Number.isInteger(n) && n > 0), recipe.id);
    if (recipe.nutritionUnavailable) {
      assert.ok(recipe.id.startsWith('dish-') || recipe.estimatedIntake, recipe.id);
      assert.equal(recipeComposition(recipe).nutrition, undefined, recipe.id);
    } else {
      assert.ok(recipeComposition(recipe).nutrition, recipe.id);
    }
    assert.ok(recipe.steps.length >= 2 && recipe.ingredients.every(([, amount]) => amount > 0), recipe.id);
  }
});

test('twenty minute menus offer different ingredients and flavors and keep swaps inside the same slot', () => {
  for (const [meal, now, next, end] of [['lunch', '12:00', '12:30', '15:00'], ['dinner', '18:00', '18:30', '23:30']]) {
    const plan = mealPlan(at(now), timeZone, [busy(next, end)]);
    const { candidates, suggestions } = selectMealMenus(recipes, plan, profile, 4, meal);
    const anchors = suggestions.map(menu => menu.items[0].recipe);
    assert.equal(new Set(anchors.map(r => r.mainIngredient)).size, 3);
    assert.equal(new Set(anchors.map(r => r.flavor)).size, 3);
    assert.ok(anchors.some(r => !['さば', 'ツナ', 'しらす'].includes(r.mainIngredient)));
    assert.ok(suggestions.every(m => mealMenuReplacements(candidates, m, m.items[0].recipe.id).length));
    for (const menu of candidates) {
      assert.equal(menu.start, at(now));
      assert.ok(menu.minutes <= 20);
      assert.ok(menu.items.every(i => i.recipe.maxServings >= 4));
      assert.ok(menu.nutrition.salt <= 2.5 && menu.nutrition.protein >= 15 && menu.nutrition.fiber >= 4);
    }
    const recorded = toggleCooked(profile, anchors[0].id, plan.date, meal);
    assert.deepEqual(suggestMenus(recipes, plan, recorded, meal, 4), suggestions);
  }
});

for (const platform of ['ios', 'android']) {
  test(platform + ' current catalog supports a real four serving menu swap through the screen', async t => {
    const plan = mealPlan(at('18:00'), timeZone, [busy('18:30', '23:30')]);
    const { candidates, suggestions } = selectMealMenus(recipes, plan, profile, 4, 'dinner');
    const screen = screenHarness('src/features/recipes/recipe-screens.tsx', { exportName: 'RecipeCatalogScreen', platform,
      mocks: { './demo-store': { useRecipeDemo: () => ({ profile: { ...profile, servings: 4 }, loaded: true }) },
        './use-meal-plan': { useMealPlan: () => plan } },
    });
    t.after(() => screen.unmount());
    await screen.press('献立');
    for (const menu of suggestions) assert.ok(screen.text().includes(menu.items[0].recipe.title));
    assert.doesNotMatch(screen.text(), /炊いたごはんと、そのまま/);
    assert.match(screen.text(), /大きめの鍋/);
    await screen.press('献立の人数、4人分');
    await screen.press('2人分');
    assert.doesNotMatch(screen.text(), /大きめの鍋|3〜4人分/);
    await screen.press('献立の人数、2人分');
    await screen.press('4人分');
    const first = suggestions[0].items[0].recipe;
    await screen.press(first.title + 'を入れ替え');
    const choice = mealMenuReplacements(candidates, suggestions[0], first.id)[0];
    const suffix = choice.menu.items.slice(1).map(i => i.recipe.title).join('・');
    await screen.press(choice.recipe.title + 'に変更' + (suffix ? '（' + suffix + '付き）' : ''));
    assert.ok(!screen.text().includes(first.title));
    assert.ok(screen.text().includes(choice.recipe.title));
  });
}


test('only elapsed meal windows roll forward, respecting the next local day and existing appointments', () => {
  const day = 86400000;
  const early = mealPlan(at('14:29'), timeZone, []);
  assert.equal(menuPlan(early, 'lunch'), early);
  const plan = mealPlan(at('14:30'), timeZone, [
    { start: at('11:30') + day, end: at('14:30') + day },
    { start: at('17:00') + 2 * day, end: at('23:00') + 2 * day },
  ]);
  assert.equal(menuPlan(plan), plan);
  assert.equal(menuPlan(plan, 'dinner'), plan);
  const tomorrow = menuPlan(plan, 'lunch');
  assert.equal(tomorrow.date, '2026-12-08');
  assert.equal(tomorrow.tomorrowBusy, true);
  assert.deepEqual(tomorrow.windows[1].slots, [{ start: at('11:00') + day, end: at('11:20') + day }]);
  const meals = selectMealMenus(recipes, tomorrow, profile, 4, 'lunch').suggestions;
  assert.ok(meals.length);
  assert.ok(meals.every(m => m.start === at('11:00') + day && m.minutes <= 20));
  const full = mealPlan(at('12:00'), timeZone, [busy('11:00', '14:30')]);
  assert.equal(menuPlan(full, 'lunch'), full);
  const unknown = menuPlan(mealPlan(at('23:00'), timeZone));
  assert.equal(unknown.date, '2026-12-08');
  assert.ok(unknown.windows.every(w => w.slots === undefined));
  assert.equal(menuPlan(mealPlan(Date.parse('2026-12-31T23:00:00+09:00'), timeZone, [])).date, '2027-01-01');
  const dst = menuPlan(mealPlan(Date.parse('2026-03-07T19:00:00-05:00'), 'America/New_York', []), 'lunch');
  assert.equal(dst.windows[1].slots[0].start, Date.parse('2026-03-08T11:00:00-04:00'));
});

for (const platform of ['android', 'ios']) test(platform + ' catalog tabs switch in every direction, with tomorrow lunch and separate searches', async t => {
  const plan = mealPlan(at('19:00'), timeZone, []);
  const timings = [];
  const ui = screenHarness('src/features/recipes/recipe-screens.tsx', { exportName: 'RecipeCatalogScreen', platform,
    onTiming: (value, config) => timings.push([value, config.duration]),
    mocks: { './demo-store': { useRecipeDemo: () => ({ profile, loaded: true }) }, './use-meal-plan': { useMealPlan: () => plan } },
  });
  t.after(() => ui.unmount());
  await ui.change('料理名・食材で検索', 'さば');
  for (const tab of ['献立','お気に入り','すべて','お気に入り','献立','すべて']) {
    await ui.press(tab);
    for (const label of ['すべて','献立','お気に入り']) assert.equal(ui.button(label).props.accessibilityState.selected, label === tab);
    const input = ui.nodes().find(n => n.type === 'TextInput');
    if (tab === '献立') {
      assert.equal(input, undefined);
      await ui.press('昼食');
      assert.equal(ui.button('昼食').props.accessibilityValue.text, '明日');
      assert.equal(ui.button('夕食').props.accessibilityValue.text, '今日');
      assert.match(ui.text(), /明日の昼食/);
      assert.ok(ui.button('1人分の栄養の目安'));
    } else {
      assert.equal(input.props.value, tab === 'すべて' ? 'さば' : '');
      assert.doesNotMatch(ui.text(), /明日の昼食/);
    }
  }
  assert.deepEqual(timings.filter(([,ms]) => ms === 155).map(([v]) => v), [1,2,0,2,1,0]);
});


test('reduced motion switches directly, including return from empty favorites', async t => {
  const plan = mealPlan(at('12:00'), timeZone, []);
  const timings = [];
  const ui = screenHarness('src/features/recipes/recipe-screens.tsx', {
    exportName: 'RecipeCatalogScreen', reduceMotion: true, onTiming: value => timings.push(value),
    mocks: { './demo-store': { useRecipeDemo: () => ({ profile, loaded: true }) }, './use-meal-plan': { useMealPlan: () => plan } },
  });
  t.after(() => ui.unmount());
  await ui.press('お気に入り');
  await ui.press('料理を探す');
  assert.equal(ui.button('すべて').props.accessibilityState.selected, true);
  assert.deepEqual(timings, []);
});
