import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as catalog from '../src/features/recipes/catalog.ts';
import { typeOfDish } from '../src/features/recipes/catalog-classification.ts';
import * as recommendations from '../src/features/recipes/recommendations.ts';
import { loadNativeModule } from './helpers/native-module.mjs';
import { screenHarness } from './helpers/screen-harness.mjs';

const recipes = Array.from({ length: 10_000 }, (_, index) => {
  const source = catalog.recipes[index % catalog.recipes.length];
  return { ...source, id: 'fixture-' + index, title: source.title + ' 試作' + index };
});
const fixture = { ...catalog, recipes, allRecipeVersions: recipes, recipeVariations: [] };
const plan = recommendations.mealPlan(Date.parse('2026-12-12T18:00:00+09:00'), 'Asia/Tokyo', []);
const profile = { servings: 2, preferences: { ingredients: [], dishes: [], categories: [] }, history: [] };
const label = '料理名・食材で検索';
const id = recipe => recipe.id;
const list = ui => ui.nodes().find(node => node.type === 'FlatList').props;
const visibleRows = ui => ui.nodes().filter(node => node.props.accessibilityLabel?.includes('、約'));
async function scrollTo(ui, index) {
  list(ui).onScroll({ nativeEvent: { contentOffset: { y: index * 60 } } });
  await ui.flush();
}

test('a full saved catalog is restored in catalog order without duplicates or unknown dishes', async () => {
  const ids = recipes.map(id);
  const last = ids.at(-1);
  const saved = JSON.stringify({
    ...profile,
    preferences: { dishes: [last, 'missing', ...ids.toReversed()] },
    history: [{ id: last, date: plan.date, meal: 'dinner' }, { id: 'missing', date: plan.date }],
  });
  const { useRecipeDemo } = loadNativeModule('src/features/recipes/demo-store.ts', {
    './catalog': fixture, './recommendations': recommendations,
    'expo-sqlite/kv-store': { __esModule: true, default: { getItemAsync: async () => saved } },
    react: { useSyncExternalStore: (subscribe, snapshot) => { subscribe(() => {})(); return snapshot(); } },
  });
  useRecipeDemo(true);
  await new Promise(setImmediate);
  const restored = useRecipeDemo(true);
  assert.equal(restored.loaded, true);
  assert.deepEqual(restored.profile.preferences.dishes, ids);
  assert.deepEqual(restored.profile.history, [{ id: last, date: plan.date, meal: 'dinner' }]);
});

test('home considers late entries, earliest slots, flavor diversity and same-day exclusions', () => {
  const source = catalog.recipes.find(recipe => recipe.id === 'ginger-pork');
  const menu = Array.from({ length: 10_000 }, (_, index) => ({ ...source, id: 'meal-' + index }));
  const favorite = menu.at(-1);
  const alternate = menu.at(-2);
  const unavailable = menu.at(-3);
  Object.assign(alternate, { mainIngredient: '鶏肉', flavor: '塩' });
  Object.assign(unavailable, { mainIngredient: '牛肉', flavor: 'みそ' });
  const user = { ...profile, preferences: { ...profile.preferences, dishes: [favorite.id] },
    history: [{ id: unavailable.id, meal: 'dinner', date: plan.date }] };
  assert.equal(recommendations.rankRecipes(menu, plan, user, 'dinner')[0], favorite);
  const choices = () => recommendations.recommendMeals(menu, plan, user).choices.map(choice => choice.recipe.id);
  assert.deepEqual(choices(), [favorite.id, alternate.id, menu[0].id]);
  const split = { ...plan, windows: [{ meal: 'dinner', slots: [{ start: 0, end: 25 * 60_000 }, { start: 36 * 60_000, end: 100 * 60_000 }] }] };
  const lateFavorite = { ...favorite, portionMinutes: [30, 30, 30, 30] };
  const mixed = recommendations.recommendMeals([...menu.slice(0, -1), lateFavorite], split, user);
  assert.equal(mixed.choices[0].recipe.id, menu[0].id);
  assert.equal(mixed.choices[0].start, 0);
});

for (const platform of ['ios', 'android']) {
  test(platform + ' all recipes, favorites and preferences reach the last of 10,000 dishes without mounting every row', async t => {
    let saved = { ...profile, preferences: { ...profile.preferences, dishes: recipes.map(id) } };
    const routes = [];
    let defer = false;
    const open = (exportName, params = {}) => {
      const ui = screenHarness('src/features/recipes/recipe-screens.tsx', {
        platform, exportName, params, flatListItemHeight: 60, navigate: (_, route) => routes.push(route),
        deferredValue: value => defer ? '' : value,
        mocks: { './catalog': fixture, './use-meal-plan': { useMealPlan: () => plan },
          './demo-store': { useRecipeDemo: () => ({ profile: saved, loaded: true, update: fn => { saved = fn(saved); } }) } },
      });
      t.after(() => ui.unmount());
      return ui;
    };
    const ui = open('RecipeCatalogScreen');
    const overview = list(ui).data;
    const groups = Object.groupBy(recipes, typeOfDish);
    assert.deepEqual(new Set(overview.map(typeOfDish)), new Set(Object.keys(groups)));
    for (const [type, group] of Object.entries(groups)) {
      const shown = overview.filter(recipe => typeOfDish(recipe) === type);
      assert.ok(shown.length > 0 && shown.length < group.length, type);
      await scrollTo(ui, overview.indexOf(shown[0]));
      const action = ui.nodes().find(node => node.props.accessibilityLabel?.endsWith('をすべて見る、' + group.length + '品'));
      assert.ok(action, type);
      await ui.press(action.props.accessibilityLabel);
      const route = routes.at(-1);
      assert.equal(route.params.section, type);
      const category = open('RecipeCatalogScreen', route.params);
      const scoped = list(category).data;
      assert.deepEqual(scoped.slice(0, shown.length).map(id), shown.map(id));
      assert.deepEqual(new Set(scoped.map(id)), new Set(group.map(id)));
      await scrollTo(category, scoped.length - 1);
      await category.press(visibleRows(category)[0].props.accessibilityLabel);
      assert.equal(routes.at(-1).params.id, scoped.at(-1).id);
    }
    await scrollTo(ui, 0);
    // A global query matching every title still exposes the full catalog.
    await ui.change(label, '試作');
    for (const mode of ['すべて', 'お気に入り']) {
      if (mode === 'お気に入り') await ui.press(mode);
      const entries = list(ui).data;
      assert.equal(entries.length, recipes.length);
      assert.equal(new Set(entries.map(id)).size, recipes.length);
      assert.ok(visibleRows(ui).length > 0 && visibleRows(ui).length < 100);
      await scrollTo(ui, entries.length - 1);
      await ui.press(visibleRows(ui)[0].props.accessibilityLabel);
      assert.equal(routes.at(-1).params.id, entries.at(-1).id);
      await scrollTo(ui, 0);
      defer = true;
      await ui.change(label, '試作9999');
      assert.equal(ui.nodes().find(node => node.type === 'TextInput').props.value, '試作9999');
      assert.equal(visibleRows(ui).length, 0, 'previous matches cannot be opened while the latest text is pending');
      defer = false;
      await ui.flush();
      assert.deepEqual(list(ui).data.map(id), [recipes.at(-1).id]);
      await ui.press(visibleRows(ui)[0].props.accessibilityLabel);
      assert.equal(routes.at(-1).params.id, recipes.at(-1).id);
      await ui.change(label, '');
    }

    const preferences = open('RecipePreferencesScreen');
    await preferences.press('好きな料理、10000件');
    const last = recipes.at(-1);
    assert.equal(list(preferences).data.length, recipes.length);
    assert.ok(!preferences.text().includes(last.title));
    await scrollTo(preferences, recipes.length - 1);
    await preferences.press(last.title);
    assert.equal(saved.preferences.dishes.includes(last.id), false);
    await scrollTo(preferences, 0);
    await preferences.change('食材・カテゴリ・料理名で検索', '試作9999');
    assert.equal(preferences.button(last.title).props.accessibilityState.selected, false);
    await preferences.press(last.title);
    assert.ok(saved.preferences.dishes.includes(last.id));
  });
}

test('incremental terms read only prior candidates and never inherit an exact-title promotion', () => {
  const base = catalog.recipes.find(row => row.id === 'ginger-pork');
  const entries = [
    { ...base, id: 'other', title: 'たまごごはん' },
    { ...base, id: 'exact', title: '卵' },
    { ...base, id: 'alias', title: '朝ごはん', searchAliases: ['玉子'] },
    ...Array.from({ length: 500 }, (_, i) => ({ ...base, id: 'unrelated-' + i })),
  ];
  let visits = 0;
  const tracked = new Proxy(entries, { get(rows, key) {
    if (typeof key === 'string' && /^\d+$/.test(key)) visits++;
    return rows[key];
  } });
  const search = recommendations.createRecipeSearch(tracked);
  const find = query => search({ query, ingredients: [], servings: 2 }).map(id);
  // An idle slice prepares only the first few entries. Input can arrive mid-slice.
  recommendations.prepareRecipeSearch(tracked, 0, 2);
  assert.deepEqual(find('たま'), ['other', 'exact', 'alias']);
  visits = 0;
  assert.deepEqual(find('たまご'), ['exact', 'other', 'alias']);
  assert.equal(visits, 3);
  assert.deepEqual(find('卵　たま'), ['other', 'exact', 'alias']);
  assert.deepEqual(find('卵　たまごご'), ['other']);
  assert.deepEqual(find('卵　たまごごはん！'), []);
  assert.deepEqual(find('ﾀﾏｺﾞ'), ['exact', 'other', 'alias']);
  assert.equal(find('').length, entries.length);
});

test('deletion, IME conversions, changed filters and partial readings match fresh searches', () => {
  const alternate = { ...recipes[0], id: 'without-meat', title: 'にくじゃが風', searchAliases: ['ﾏｰﾎﾞｰ', 'ＡＢＣ'],
    mainIngredient: 'じゃがいも', ingredients: [['じゃがいも', 200, 'g']] };
  const rows = [alternate, ...catalog.recipes, ...catalog.recipeVariations];
  const search = recommendations.createRecipeSearch(rows);
  const compare = (query, options = {}) => {
    const filters = { query, ingredients: [], servings: 2, ...options };
    const actual = search(filters);
    assert.deepEqual(actual.map(id), recommendations.filterRecipes(rows, filters).map(id), query);
    return actual;
  };
  assert.ok(!compare('にく').includes(alternate));
  assert.ok(compare('にくじ').includes(alternate));
  for (const query of ['にくじゃが', '肉じゃが', '肉', 'どん', 'どんぶり', '丼', '親子丼', 'おやこどん',
    'た', 'たま', 'たまこ', 'たまご', '卵', '卵 焼', '卵 焼き', '卵', '', '豚', '豚汁', 'とんじる', '鯖　味噌', 'サバ', 'アレンジ']) compare(query);
  for (const query of ['まぼ', 'マーボー', '麻婆', 'abc', 'ＡＢＣ']) assert.ok(compare(query).includes(alternate));
  compare('と', { minutes: 15, ingredients: ['豚肉'], servings: 4, difficulty: 'かんたん' });
  compare('と', { minutes: 25, flavor: 'みそ' });
  compare('と', { difficulty: 'かんたん' });
  compare('と', { difficulty: 'ふつう' });
  compare('と');
});

test('ranking reuse keeps portions, favorites, history, day, meal and available slots independent', () => {
  const base = catalog.recipes.find(row => row.id === 'ginger-pork');
  const short = { ...base, id: 'short', portionMinutes: [5, 10, 25, 30] };
  const ahead = { ...base, id: 'ahead', prepAhead: true, portionMinutes: [8, 12, 14, 16] };
  const rows = [short, ahead];
  const user = structuredClone(profile);
  const order = (daily = plan, meal = 'dinner') => recommendations.rankRecipes(rows, daily, user, meal);
  const original = order();
  assert.deepEqual(original.map(id), ['short', 'ahead']);
  user.servings = 4;
  assert.deepEqual(order().map(id), ['ahead', 'short']);
  user.servings = 2;
  assert.equal(order(), original);
  assert.deepEqual(order({ ...plan, tomorrowBusy: true }).map(id), ['ahead', 'short']);
  user.preferences.dishes.push(ahead.id);
  assert.equal(order()[0], ahead);
  user.history.push({ date: plan.date, id: ahead.id, meal: 'dinner' });
  assert.deepEqual(order().map(id), ['short']);
  assert.equal(order(plan, 'lunch')[0], ahead);
  assert.equal(order({ ...plan, date: '2026-12-13' }).length, 2);
  const slot = { start: plan.now, end: plan.now + 15 * 60_000 };
  const daily = { ...plan, windows: [{ meal: 'dinner', slots: [slot] }] };
  const home = () => recommendations.recommendMeals(rows, daily, user);
  assert.equal(home().choices[0].recipe, short);
  slot.end--;
  assert.equal(home(), undefined);
  slot.start -= 60_000;
  assert.equal(home().choices[0].start, slot.start);
});

test('the screen prepares search before typing, yields between slices and cancels pending work on exit', async t => {
  const queue = new Map();
  let next = 0;
  const initialRequest = globalThis.requestIdleCallback;
  const initialCancel = globalThis.cancelIdleCallback;
  globalThis.requestIdleCallback = callback => { queue.set(++next, callback); return next; };
  globalThis.cancelIdleCallback = handle => queue.delete(handle);
  t.after(() => {
    if (initialRequest) globalThis.requestIdleCallback = initialRequest;
    else delete globalThis.requestIdleCallback;
    if (initialCancel) globalThis.cancelIdleCallback = initialCancel;
    else delete globalThis.cancelIdleCallback;
  });
  const touched = new Set();
  let menuStart;
  const rows = recipes.slice(0, 300).map(recipe => ({
    ...recipe, get title() { touched.add(recipe.id); return recipe.title; },
  }));
  const ui = screenHarness('src/features/recipes/recipe-screens.tsx', {
    exportName: 'RecipeCatalogScreen', effectDependencies: true, effect: callback => callback(),
    mocks: {
      './catalog': { ...fixture, recipes: rows, allRecipeVersions: rows },
      './meal-menus': { prepareMenuIngredients: (catalog, from, count) => {
        menuStart ??= touched.size;
        return Math.min(catalog.length, from + count);
      } },
      './demo-store': { useRecipeDemo: () => ({ profile, loaded: true }) },
      './use-meal-plan': { useMealPlan: () => plan },
    },
  });
  touched.clear();
  const [handle, prepare] = queue.entries().next().value;
  queue.delete(handle);
  prepare({ timeRemaining: () => 0 });
  assert.ok(touched.size > 0 && touched.size < rows.length);
  assert.equal(menuStart, undefined);
  assert.ok(queue.size > 0);
  // No debounce or waiting for a second idle callback, even for the very last dish.
  const input = ui.nodes().find(node => node.type === 'TextInput' && node.props.accessibilityLabel === label);
  input.props.onChangeText('試作299');
  ui.render();
  assert.deepEqual(list(ui).data.map(id), [rows.at(-1).id]);
  for (let i = 0; i < rows.length && menuStart === undefined; i++) {
    const [token, callback] = queue.entries().next().value;
    queue.delete(token);
    callback({ timeRemaining: () => 0 });
  }
  assert.equal(menuStart, rows.length, 'menu preparation waits until all search rows are available');
  assert.ok(queue.size > 0);
  ui.unmount();
  assert.equal(queue.size, 0);
});

test('star toggles and saved variations refresh cached orders without changing cold results', () => {
  const rows = catalog.recipes;
  const last = rows.at(-1).id;
  const alternate = catalog.recipeVariations.at(-1);
  const dishes = [];
  const user = { ...profile, preferences: { ...profile.preferences, dishes, ingredients: ['鶏肉', '卵'] },
    history: [{ id: 'tuna-rice', date: '2026-12-12', meal: 'dinner' }] };
  for (const next of [[last], [alternate.id], [alternate.baseId, last], [], ['tuna-rice'], []]) {
    dishes.splice(0, dishes.length, ...next);
    for (const servings of [2, 4]) {
      const settings = { ...user, servings };
      const fresh = rows.slice();
      const rank = data => recommendations.rankRecipes(data, plan, settings, 'dinner').map(id);
      assert.deepEqual(rank(rows), rank(fresh));
      assert.deepEqual(recommendations.recommendMeals(rows, plan, settings), recommendations.recommendMeals(fresh, plan, settings));
    }
  }
});
