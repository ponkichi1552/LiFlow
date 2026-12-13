import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { allRecipeVersions, commonIngredients, ingredientGroups, recipes } from '../src/features/recipes/catalog.ts';
import { filterRecipes, mealPlan, rankRecipes, recommendMeals } from '../src/features/recipes/recommendations.ts';
import { screenHarness } from './helpers/screen-harness.mjs';

const searchLabel = '料理名・食材で検索';
const preferenceProfile = { servings: 2, preferences: { ingredients: [], dishes: [], categories: [] }, history: [] };

for (const platform of ['ios', 'android']) {
  test(`${platform} focusing recipe search opens all direct filters and preserves choices when showing results`, async t => {
    const routes = [];
    const ui = screenHarness('src/features/recipes/recipe-screens.tsx', {
      exportName: 'RecipeCatalogScreen', platform,
      mocks: {
        './demo-store': { useRecipeDemo: () => ({ profile: preferenceProfile }) },
        './use-meal-plan': { useMealPlan: () => mealPlan(Date.parse('2026-12-07T18:00:00+09:00'), 'Asia/Tokyo', []) },
      },
      navigate: (...route) => routes.push(route),
    });
    t.after(() => ui.unmount());
    const search = () => ui.nodes().find(node => node.type === 'TextInput' && node.props.accessibilityLabel === searchLabel);
    assert.throws(() => ui.button('卵'), /missing button/);
    await ui.press('難易度・味');
    const headings = () => ui.nodes().filter(n => n.props.accessibilityRole === 'header').map(n => n.props.children).filter(title => ['難易度', '味'].includes(title));
    assert.deepEqual(headings(), ['難易度', '味']);
    for (const difficulty of ['かんたん', 'ふつう']) {
      await ui.press(difficulty);
      const count = recipes.filter(recipe => recipe.difficulty === difficulty && recipe.maxServings >= 2).length;
      assert.ok(ui.text().includes(`${count}件　${difficulty}`));
    }
    assert.equal(ui.button('かんたん').props.accessibilityState.selected, false);
    await ui.press('しょうゆ');
    assert.match(ui.text(), /ふつう・しょうゆ/);
    await ui.press('ふつう');
    assert.equal(ui.button('しょうゆ').props.accessibilityState.selected, true);
    await ui.press('条件を解除');
    await ui.press('時間');
    assert.ok(ui.button('15分以内'), 'the compact time shortcut remains usable');
    search().props.onFocus();
    await ui.flush();
    assert.ok(ui.button('ふつう'));
    assert.deepEqual(headings(), ['難易度', '味']);
    for (const filter of ['卵', '15分以内', 'かんたん', 'みそ', '4人分']) {
      await ui.press(filter);
      assert.equal(ui.button(filter).props.accessibilityState.selected, true);
    }
    await ui.change(searchLabel, 'うどん');
    assert.ok(ui.button('卵と長ねぎのみそうどん、約15分、かんたん、みそ'));
    assert.doesNotMatch(ui.text(), /キャベツとツナのパスタ/u);

    assert.throws(() => ui.button('結果を見る'), /missing button/);
    assert.throws(() => ui.button('かんたん'), /missing button/);
    assert.equal(search().props.value, 'うどん');
    assert.match(ui.text(), /卵・15分以内・かんたん・みそ/);
    assert.match(ui.text(), /難易度・味/);
    assert.equal(ui.button('食材 1種').props.accessibilityState.selected, true);
    assert.equal(ui.button('4人分').props.accessibilityState.selected, true);

    search().props.onFocus();
    await ui.flush();
    assert.equal(ui.button('みそ').props.accessibilityState.selected, true);
    await ui.press('結果を見る');
    search().props.onFocus();
    await ui.flush();
    search().props.onSubmitEditing();
    await ui.flush();
    assert.throws(() => ui.button('結果を見る'), /missing button/);
    await ui.press('卵と長ねぎのみそうどん、約15分、かんたん、みそ');
    assert.equal(routes.at(-1)[1].params.servings, '4');
    await ui.change(searchLabel, 'トマト煮');
    assert.match(ui.text(), /条件に合う料理がありません/);
    await ui.press('条件を解除');
    assert.equal(search().props.value, 'トマト煮');
    assert.ok(ui.button('さば缶のトマト煮、約20分、かんたん、トマト'));
  });
}

for (const platform of ['ios', 'android']) {
  test(`${platform} home carries saved portions and the proposed meal through to recording`, async t => {
    const routes = [];
    let profile = preferenceProfile;
    const now = Date.parse('2026-12-07T12:30:00+09:00');
    const busy = [{ start: now, end: Date.parse('2026-12-07T20:00:00+09:00') }];
    const mocks = {
      './demo-store': { useRecipeDemo: () => ({ profile, loaded: true, update: change => { profile = change(profile); } }) },
      './use-meal-plan': { useMealPlan: () => mealPlan(now, 'Asia/Tokyo', busy) },
    };
    const preferences = screenHarness('src/features/recipes/recipe-screens.tsx', {
      exportName: 'RecipePreferencesScreen', platform, mocks,
    });
    t.after(() => preferences.unmount());
    await preferences.press('4人分');
    assert.equal(profile.servings, 4);
    await preferences.press('好きな料理');
    await preferences.press('豚のしょうが焼き');
    await preferences.press('好きな料理、1件');
    assert.throws(() => preferences.button('豚のしょうが焼き'), /missing button/);
    const home = screenHarness('src/features/recipes/home-meal-suggestions.tsx', {
      exportName: 'MealSuggestions', platform, mocks,
      navigate: (...route) => routes.push(route),
    });
    t.after(() => home.unmount());
    assert.match(home.text(), /夕食のおすすめ/);
    assert.equal(home.text().match(/20:00から/g).length, 1);
    await home.press('豚のしょうが焼き、20:00から · 約20分');
    const params = routes.at(-1)[1].params;
    assert.deepEqual(params, { id: 'ginger-pork', demo: undefined, servings: '4', meal: 'dinner' });
    const detail = screenHarness('src/features/recipes/recipe-screens.tsx', {
      exportName: 'RecipeDetailScreen', platform, params, mocks,
    });
    t.after(() => detail.unmount());
    assert.equal(detail.button('分量、4人分').props.accessibilityState.expanded, false);
    assert.match(detail.text(), /400g/);
    await detail.press('分量、4人分');
    assert.equal(detail.nodes().find(node => node.props.accessibilityLabel === '4人分').props.accessibilityState.selected, true);
    await detail.press('3人分');
    assert.match(detail.text(), /300g/);
    assert.equal(profile.servings, 4);
    assert.equal(detail.button('記録する食事、夕食').props.accessibilityState.expanded, false);
    await detail.press('記録する食事、夕食');
    assert.equal(detail.nodes().find(node => node.props.accessibilityLabel === '夕食').props.accessibilityState.selected, true);
    await detail.press('昼食');
    await detail.press('昼食に作った料理として記録');
    await detail.press('記録する食事、昼食');
    await detail.press('夕食');
    await detail.press('夕食に作った料理として記録');
    await detail.press('夕食に作った記録を取り消す');
    assert.deepEqual(profile.history, [{ id: 'ginger-pork', date: '2026-12-07', meal: 'lunch' }]);
  });
}

test('the chosen recording meal stays visible when the clock crosses a meal boundary', async t => {
  let now = Date.parse('2026-12-07T16:55:00+09:00');
  const detail = screenHarness('src/features/recipes/recipe-screens.tsx', {
    exportName: 'RecipeDetailScreen',
    params: { id: 'ginger-pork' },
    mocks: {
      './demo-store': { useRecipeDemo: () => ({ profile: preferenceProfile, loaded: true }) },
      './use-meal-plan': { useMealPlan: () => mealPlan(now, 'Asia/Tokyo', []) },
    },
  });
  t.after(() => detail.unmount());
  assert.ok(detail.button('昼食に作った料理として記録'));
  now = Date.parse('2026-12-07T17:01:00+09:00');
  await detail.flush();
  assert.ok(detail.button('昼食に作った料理として記録'));
});

for (const platform of ['ios', 'android']) {
  test(`${platform} recipe favorites share saved preferences and remain visible across serving sizes`, async t => {
    const routes = [];
    const oldPreferences = { ...preferenceProfile.preferences, dishes: ['hamburg-steak'] };
    let profile = { ...preferenceProfile, servings: 4, preferences: oldPreferences };
    const plan = mealPlan(Date.parse('2026-12-07T18:00:00+09:00'), 'Asia/Tokyo', []);
    const mocks = {
      './demo-store': { useRecipeDemo: () => ({ profile, loaded: true, update: change => { profile = change(profile); } }) },
      './use-meal-plan': { useMealPlan: () => plan },
    };
    const makeScreen = (exportName, options = {}) => {
      const ui = screenHarness('src/features/recipes/recipe-screens.tsx', { exportName, platform, mocks, ...options });
      t.after(() => ui.unmount());
      return ui;
    };
    const catalog = makeScreen('RecipeCatalogScreen', { navigate: (...route) => routes.push(route) });
    await catalog.change(searchLabel, 'さば');
    await catalog.press('お気に入り');
    assert.ok(catalog.button('ハンバーグ、約30分、ふつう、ケチャップ'));
    const detail = makeScreen('RecipeDetailScreen', { params: { id: 'cabbage-pasta', servings: '2' } });
    const pastaRank = () => rankRecipes(recipes, plan, profile, 'dinner').findIndex(recipe => recipe.id === 'cabbage-pasta');
    const before = pastaRank();
    await detail.press('お気に入りに追加');
    assert.equal(detail.button('お気に入りから外す').props.accessibilityState.selected, true);
    assert.ok(pastaRank() < before);
    assert.equal(recommendMeals(recipes, plan, { ...profile, servings: 2 }).choices[0].recipe.id, 'cabbage-pasta');
    assert.ok(recommendMeals(recipes, plan, profile).choices.every(({ recipe }) => recipe.maxServings >= 4));
    await catalog.flush();
    const pastaLabel = 'キャベツとツナのパスタ、約20分、かんたん、塩・オイル';
    await catalog.press(pastaLabel);
    assert.equal(routes.at(-1)[1].params.servings, '2');
    await catalog.change(searchLabel, 'キャベツ');
    assert.ok(catalog.button(pastaLabel));
    await catalog.press('すべて');
    const input = () => catalog.nodes().find(node => node.type === 'TextInput' && node.props.accessibilityLabel === searchLabel);
    assert.equal(input().props.value, 'さば');
    await catalog.press('お気に入り');
    assert.equal(input().props.value, 'キャベツ');
    await detail.press('お気に入りから外す');
    assert.equal(detail.button('お気に入りに追加').props.accessibilityState.selected, false);
    assert.deepEqual(profile.preferences, oldPreferences);
    assert.equal(pastaRank(), before);
    await catalog.flush();
    assert.match(catalog.text(), /条件に合うお気に入りがありません/);
    await catalog.press('検索語を消す');
    assert.ok(catalog.button('ハンバーグ、約30分、ふつう、ケチャップ'));
    assert.throws(() => catalog.button(pastaLabel), /missing button/);
  });
}

test('ingredient choices have matches and use the ingredient list, including mixed mince and alternate names', () => {
  const find = (...ingredients) => filterRecipes(allRecipeVersions, { query: '', ingredients, servings: 2 });
  assert.ok(ingredientGroups[0].items.includes('牛肉'));
  for (const ingredient of commonIngredients) assert.ok(find(ingredient).length, ingredient);
  const beef = allRecipeVersions.filter(r => r.maxServings >= 2 && r.ingredients.some(([name]) => !/(?:だし|エキス|スープ)/u.test(name) && /牛(?:[^（）]*肉|シマチョウ|ホルモン|もつ|タン|カルビ|レバー|すじ)/u.test(name)));
  assert.deepEqual(find('牛肉'), beef);
  assert.deepEqual(filterRecipes(allRecipeVersions, { query: 'ぎゅうにく', ingredients: [], servings: 2 }), beef);
  assert.ok(find('牛肉', '豚肉', 'ひき肉').some(r => r.ingredients.some(([n]) => n.startsWith('牛豚合いびき肉'))));
  assert.ok(find('鮭').some(r => r.ingredients.some(([n]) => n.includes('サーモン'))));
  assert.ok(find('チーズ').some(r => r.ingredients.some(([n]) => n === 'ピザ用モッツァレラ')));
  assert.ok(find('パスタ').every(r => r.ingredients.some(([n]) => /スパゲッティ|ペンネ|マカロニ|リングイネ|(?:ショート|粒状|乾燥|生)パスタ|^パスタ(?:$|（)/u.test(n))));
  assert.ok(find('トマト').every(r => r.ingredients.some(([n]) => /^(ミニ|ミディ)?トマト$/u.test(n))));
  assert.ok(!find('白菜').some(r => r.ingredients.some(([n]) => n === '白菜キムチ')));
});

for (const platform of ['ios', 'android']) {
  test(platform + ' preferences search is available before opening a section and clearing keeps saved choices', async t => {
    let profile = structuredClone(preferenceProfile);
    const ui = screenHarness('src/features/recipes/recipe-screens.tsx', {
      exportName: 'RecipePreferencesScreen', platform,
      mocks: { './use-meal-plan': { useMealPlan: () => undefined }, './demo-store': { useRecipeDemo: () => ({ profile, loaded: true, update: fn => { profile = fn(profile); } }) } },
    });
    t.after(() => ui.unmount());
    const change = query => ui.change('食材・カテゴリ・料理名で検索', query);
    await change('ぎゅうにく');
    await ui.press('牛肉');
    assert.ok(ui.nodes().find(node => node.type === 'FlatList').props.data.length);
    await change('しゅさい');
    await ui.press('主菜');
    await change('豚のしょうが焼き');
    await ui.press('豚のしょうが焼き');
    await change('つな');
    assert.ok(ui.button('ツナ'));
    assert.throws(() => ui.button('小松菜'), /missing button/);
    await change('該当しない料理の名前');
    assert.match(ui.text(), /一致する項目がありません/);
    await ui.press('検索語を消去');
    assert.deepEqual(profile.preferences, { ingredients: ['牛肉'], categories: ['主菜'], dishes: ['ginger-pork'] });
    await ui.press('好きな食材、1件');
    assert.equal(ui.button('牛肉').props.accessibilityState.selected, true);
    await ui.press('肉');
    await ui.press('牛肉');
    assert.deepEqual(profile.preferences.ingredients, []);
  });

  test(platform + ' ingredient groups retain combined filters across group changes', async t => {
    const plan = mealPlan(Date.parse('2026-12-07T18:00:00+09:00'), 'Asia/Tokyo', []);
    const ui = screenHarness('src/features/recipes/recipe-screens.tsx', {
      exportName: 'RecipeCatalogScreen', platform,
      mocks: { './demo-store': { useRecipeDemo: () => ({ profile: preferenceProfile }) }, './use-meal-plan': { useMealPlan: () => plan } },
    });
    t.after(() => ui.unmount());
    await ui.press('食材');
    await ui.press('牛肉');
    await ui.press('野菜');
    await ui.press('にんじん');
    const results = ui.nodes().find(node => node.type === 'FlatList').props.data;
    assert.ok(results.length);
    assert.ok(results.every(r => r.ingredients.some(([n]) => !/(?:だし|エキス|スープ)/u.test(n) && /牛(?:[^（）]*肉|シマチョウ|ホルモン|もつ|タン|カルビ|レバー|すじ)/u.test(n)) && r.ingredients.some(([n]) => n.includes('にんじん'))));
    await ui.press('定番');
    assert.equal(ui.button('牛肉').props.accessibilityState.selected, true);
    await ui.press('条件を解除');
    assert.ok(ui.button('食材'));
  });
}

for (const platform of ['ios', 'android']) {
  test(platform + ' a selected prep-ahead filter stays removable when the calendar changes', async t => {
    const now = Date.parse('2026-12-07T18:00:00+09:00');
    let plan = mealPlan(now, 'Asia/Tokyo', [{
      start: Date.parse('2026-12-08T17:00:00+09:00'), end: Date.parse('2026-12-08T23:00:00+09:00'),
    }]);
    const ui = screenHarness('src/features/recipes/recipe-screens.tsx', {
      exportName: 'RecipeCatalogScreen', platform,
      mocks: {
        './demo-store': { useRecipeDemo: () => ({ profile: preferenceProfile }) },
        './use-meal-plan': { useMealPlan: () => plan },
      },
    });
    t.after(() => ui.unmount());
    const results = () => ui.nodes().find(node => node.type === 'FlatList').props.data;
    await ui.change(searchLabel, '鶏肉');
    await ui.press('難易度・味');
    await ui.press('かんたん');
    const ids = new Set(results().map(recipe => recipe.id));
    await ui.press('明日が忙しい日の作り置き');
    assert.ok(results().length < ids.size);
    plan = mealPlan(now, 'Asia/Tokyo', []);
    await ui.flush();
    assert.ok(ui.button('作り置き').props.accessibilityState.selected);
    assert.ok(results().every(recipe => recipe.prepAhead));
    await ui.press('作り置き');
    assert.deepEqual(new Set(results().map(recipe => recipe.id)), ids);
    assert.throws(() => ui.button('作り置き'), /missing button/);
  });

  test(platform + ' cuisine and type filter together, clear and reopen independently', async t => {
    const ui = screenHarness('src/features/recipes/recipe-screens.tsx', {
      exportName: 'RecipeCatalogScreen', platform,
      mocks: {
        './demo-store': { useRecipeDemo: () => ({ profile: preferenceProfile }) },
        './use-meal-plan': { useMealPlan: () => mealPlan(Date.parse('2026-12-07T18:00:00+09:00'), 'Asia/Tokyo', []) },
      },
    });
    t.after(() => ui.unmount());
    await ui.press('カテゴリ');
    await ui.press('和食');
    await ui.press('スープ・汁物');
    assert.match(ui.text(), /件　和食・汁物/);
    await ui.press('カテゴリ');
    assert.ok(ui.button('カテゴリ').props.accessibilityState.selected);
    await ui.press('条件を解除');
    assert.equal(ui.button('カテゴリ').props.accessibilityState.selected, false);
    await ui.press('カテゴリ');
    for (const name of ['揚げ物', 'そば', 'パスタ', 'うどん', '丼もの', 'パン', 'スープ・汁物', 'おやつ']) {
      await ui.press(name);
      assert.ok(ui.button(name).props.accessibilityState.selected);
    }
    const topDish = () => ui.nodes().find(node => node.type === 'FlatList').props.data[0].title;
    assert.doesNotMatch(topDish(), /おにぎり/);
    await ui.press('デザート');
    assert.match(ui.text(), /件　デザート/);
    await ui.press('軽食');
    assert.match(ui.text(), /件　軽食/);
    assert.match(topDish(), /おにぎり/);
    await ui.press('ほかの種類も見る');
    await ui.press('蒸し物');
    assert.match(ui.text(), /件　蒸し物/);
  });
}
