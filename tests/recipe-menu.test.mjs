import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { recipes } from '../src/features/recipes/catalog.ts';
import { recipeMealRoles } from '../src/features/recipes/meal-composition.ts';
import { selectMealMenus, suggestMealSide, suggestMenus } from '../src/features/recipes/meal-menus.ts';
import { mealPlan, toggleCooked } from '../src/features/recipes/recommendations.ts';

const timeZone = 'Asia/Tokyo';
const at = time => Date.parse(`2026-12-07T${time}:00+09:00`);
const busy = (start, end) => ({ start: at(start), end: at(end) });
const profile = { servings: 2, history: [], preferences: { ingredients: [], dishes: [], categories: [] } };
const byId = id => recipes.find(recipe => recipe.id === id);

test('meal roles use measured ingredients and known composition instead of catalog categories', () => {
  assert.deepEqual(recipeMealRoles(byId('oyakodon')), ['staple', 'main']);
  assert.deepEqual(recipeMealRoles(byId('mackerel-tomato')), ['main']);
  assert.deepEqual(recipeMealRoles(byId('cabbage-pasta')), ['staple', 'side']);
  assert.deepEqual(recipeMealRoles(byId('natto-nori-rice')), ['staple', 'main']);
  assert.deepEqual(recipeMealRoles(byId('rolled-egg')), ['main']);
  assert.deepEqual(recipeMealRoles(byId('spinach-goma-ae')), ['side']);
  assert.deepEqual(recipeMealRoles(byId('tofu-wakame-miso-soup')), []);
  assert.deepEqual(recipeMealRoles({ ...byId('oyakodon'), ingredients: [['温かいごはん', 150, 'g'], ['鶏もも肉', 60, 'g']] }), []);
  assert.deepEqual(recipeMealRoles({ ...byId('oyakodon'), ingredients: [['温かいごはん', 2, '杯'], ['鶏もも肉', 2, '枚']] }), []);
});

test('a side requires a known uninterrupted slot for both dishes and cleanup', () => {
  const main = byId('mackerel-tomato');
  const exact = mealPlan(at('18:00'), timeZone, [busy('18:45', '23:30')]);
  const pair = suggestMealSide(recipes.filter(recipe => recipe.id !== 'heated-rice'), main, exact, profile, 'dinner', 2);
  assert.equal(pair.item.roles[0], 'side');
  assert.deepEqual({ start: pair.start, minutes: pair.minutes }, { start: at('18:00'), minutes: 35 });
  const split = mealPlan(at('18:00'), timeZone, [busy('18:35', '19:00'), busy('19:35', '23:30')]);
  assert.equal(suggestMealSide(recipes, main, split, profile, 'dinner', 2), undefined);
  assert.equal(suggestMealSide(recipes, main, exact, profile, 'dinner', 4), undefined);
  assert.equal(suggestMealSide(recipes, main, mealPlan(at('18:00'), timeZone), profile, 'dinner', 2), undefined);
  const delayed = mealPlan(at('18:00'), timeZone, [busy('18:35', '21:00')]);
  const laterPair = suggestMealSide(recipes, main, { ...delayed, tomorrowBusy: true }, profile, 'dinner', 2);
  assert.equal(laterPair.start, at('21:00'));
  assert.equal(laterPair.minutes, 35);
  assert.equal(suggestMealSide(recipes, main, delayed, profile, 'lunch', 2), undefined);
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
        assert.deepEqual([...new Set(menu.items.flatMap(item => item.roles))].sort(), ['main', 'side', 'staple']);
        assert.ok(menu.items.every(({ recipe }) => recipe.maxServings >= servings));
        const end = menu.start + menu.minutes * 60_000;
        assert.ok(appointments.every(appointment => menu.start >= appointment.end || end + 10 * 60_000 <= appointment.start));
      }
    }
  }
});

test('finishing the first recipe does not replace the displayed menu', () => {
  const plan = mealPlan(at('12:00'), timeZone, []);
  const menus = suggestMenus(recipes, plan, profile, 'lunch', 2);
  assert.equal(menus[0].items.length, 2);
  const late = suggestMenus(recipes, mealPlan(at('18:00'), timeZone, [busy('18:35', '21:00')]), profile, 'dinner', 2);
  assert.equal(late[0].items[0].recipe.id, 'oyakodon');
  assert.ok(late[0].minutes <= late[1].minutes);
  const recorded = toggleCooked(profile, menus[0].items[0].recipe.id, plan.date, 'lunch');
  assert.deepEqual(suggestMenus(recipes, plan, recorded, 'lunch', 2), menus);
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
  assert.deepEqual(selectMealMenus(recipes, emptyLunch, profile, 2, 'lunch'), { meal: 'lunch', suggestions: [] });
});

for (const platform of ['ios', 'android']) {
  test(`${platform} menu mode and meal sides carry the meal and portions to individual recipes`, async t => {
    const routes = [];
    const noon = mealPlan(at('12:00'), timeZone, []);
    const getScreen = (exportName, params = {}, plan = noon) => {
      const screen = screenHarness('src/features/recipes/recipe-screens.tsx', { exportName, platform, params,
        navigate: (action, route) => routes.push([action, route]),
        mocks: { './demo-store': { useRecipeDemo: () => ({ profile, loaded: true }) }, './use-meal-plan': { useMealPlan: () => plan } },
      });
      t.after(() => screen.unmount());
      return screen;
    };
    const catalog = getScreen('RecipeCatalogScreen');
    await catalog.change('料理名・食材で検索', 'さば');
    await catalog.press('献立');
    assert.match(catalog.text(), /昼食の献立/);
    assert.match(catalog.text(), /炊いたごはんを使う/);
    await catalog.press('献立の人数、2人分');
    await catalog.press('4人分');
    await catalog.press('親子丼、主食・主菜');
    const [action, route] = routes.at(-1);
    assert.equal(action, 'push');
    assert.deepEqual(route.params, { id: 'oyakodon', demo: undefined, servings: '4', meal: 'lunch', combination: '1' });
    const fromMenu = getScreen('RecipeDetailScreen', route.params);
    assert.ok(fromMenu.button('分量、4人分'));
    assert.doesNotMatch(fromMenu.text(), /合わせる一品/);
    const individual = getScreen('RecipeDetailScreen', { id: 'oyakodon', servings: '2', meal: 'lunch' });
    assert.match(individual.text(), /合わせる一品/);
    assert.match(individual.text(), /合わせて約35分/);
    await individual.press('小松菜のごまナムル、約10分、かんたん、塩・ごま');
    assert.deepEqual(routes.at(-1)[1].params, { id: 'komatsuna-namul', demo: undefined, servings: '2', meal: 'lunch', combination: '1' });
    const blocked = getScreen('RecipeDetailScreen', { id: 'oyakodon', servings: '2', meal: 'lunch' },
      mealPlan(at('12:00'), timeZone, [busy('12:35', '17:00')]));
    assert.doesNotMatch(blocked.text(), /合わせる一品/);
    await catalog.press('朝食');
    assert.match(catalog.text(), /今日の朝食の時間帯は過ぎました/);
    await catalog.press('すべて');
    assert.equal(catalog.nodes().find(n => n.type === 'TextInput' && n.props.accessibilityLabel === '料理名・食材で検索').props.value, 'さば');
  });
}
