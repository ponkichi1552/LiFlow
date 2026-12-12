import assert from 'node:assert/strict';
import test from 'node:test';
import { recipes } from '../src/features/recipes/catalog.ts';
import { createRecipeSearch, filterRecipes, mealPlan, rankRecipes, recipeMinutesForServings, recommendMeals, savedRecipeServings, toggleCooked } from '../src/features/recipes/recommendations.ts';

const zone = 'Asia/Tokyo';
const at = (day, time) => Date.parse(`2026-12-${day}T${time}:00+09:00`);
const span = (day, start, end) => ({ start: at(day, start), end: at(day, end) });
const empty = { servings: 2, preferences: { ingredients: [], dishes: [], categories: [] }, history: [] };
const neutral = { date: '2026-12-07', tomorrowBusy: false };

test('uses uninterrupted remaining time, coalesces overlapping appointments, and checks tomorrow', () => {
  const plan = mealPlan(at('07', '18:00'), zone, [
    span('07', '19:00', '23:00'), span('08', '17:00', '22:45'), span('07', '18:35', '19:15'),
  ]);
  assert.deepEqual(plan.windows, [{ meal: 'dinner', slots: [span('07', '18:00', '18:25')] }]);
  assert.equal(plan.tomorrowBusy, true);
  const suggestions = recommendMeals(recipes, plan, empty).choices.map(choice => choice.recipe);
  assert.equal(suggestions[0].id, 'mackerel-tomato');
  assert.ok(suggestions.every(recipe => recipe.minutes <= 20));
  assert.equal(new Set(suggestions.map(recipe => recipe.flavor)).size, suggestions.length);
});

test('falls back from an almost over lunch window to dinner and distinguishes unknown from no time', () => {
  const fallback = recommendMeals(recipes, mealPlan(at('07', '13:51'), zone, [span('07', '14:00', '14:30')]), empty);
  assert.equal(fallback.meal, 'dinner');
  assert.equal(fallback.choices[0].start, at('07', '17:00'));
  assert.equal(recommendMeals(recipes, mealPlan(at('07', '23:00'), zone, []), empty), undefined);
  assert.equal(recommendMeals(recipes, mealPlan(at('07', '18:00'), zone, [span('07', '17:00', '23:00')]), empty), undefined);
  const unknown = recommendMeals(recipes, mealPlan(at('07', '18:00'), zone), empty);
  assert.equal(unknown.meal, 'dinner');
  assert.ok(unknown.choices.every(choice => choice.start === undefined));
});

test('checks the pause before an appointment just outside the cooking window', () => {
  const plan = mealPlan(at('07', '22:40'), zone, [span('07', '23:02', '23:45')]);
  assert.deepEqual(plan.windows[0].slots, [span('07', '22:40', '22:52')]);
  assert.equal(recommendMeals(recipes.filter(r => r.minutes >= 8), plan, empty), undefined);
  assert.ok(recommendMeals(recipes, plan, empty).choices.every(c => c.recipe.minutes + 5 <= 12));
});

const householdPatterns = [
  { label: 'early commuter with 10 minutes', now: '05:50', servings: 1, busy: [['06:10', '16:00']], expectedMeal: 'breakfast', start: '05:50', first: 'natto-nori-rice' },
  { label: 'family breakfast for four', now: '07:00', servings: 4, expectedMeal: 'breakfast', start: '07:00' },
  { label: 'weekend late breakfast', now: '10:12', servings: 2, expectedMeal: 'breakfast', start: '10:12' },
  { label: 'remote work lunch between meetings', now: '12:10', servings: 2, busy: [['12:40', '17:00']], expectedMeal: 'lunch', start: '12:10' },
  { label: 'student with a fifteen-minute lunch gap', now: '11:30', servings: 1, busy: [['11:55', '14:30']], expectedMeal: 'lunch', start: '11:30' },
  { label: 'short lunch followed by a family dinner', now: '12:05', servings: 4, busy: [['12:30', '17:30']], expectedMeal: 'lunch', start: '12:05' },
  { label: 'late lunch still has room to cook', now: '14:05', servings: 3, expectedMeal: 'lunch', start: '14:05' },
  { label: 'split lunch gaps cannot be added up', now: '12:00', servings: 1, busy: [['12:25', '12:45'], ['13:10', '13:30'], ['13:55', '14:30']], expectedMeal: 'lunch', start: '12:00' },
  { label: 'cooking after an evening sports practice', now: '17:30', servings: 2, busy: [['17:45', '20:00']], expectedMeal: 'dinner', start: '20:00' },
  { label: 'late shift cooking for three', now: '18:00', servings: 3, busy: [['18:00', '22:15']], expectedMeal: 'dinner', start: '22:15' },
  { label: 'all-day appointment leaves only search', now: '09:00', servings: 2, busy: [['00:00', '23:59']] },
  { label: 'after closing the last cooking window', now: '23:50', servings: 1 },
];
for (const { label, now, servings, busy = [], expectedMeal, start, first } of householdPatterns) {
  test(label, () => {
    const appointments = busy.map(([from, to]) => span('07', from, to));
    const plan = mealPlan(at('07', now), zone, appointments);
    const result = recommendMeals(recipes, plan, { ...empty, servings });
    assert.equal(result?.meal, expectedMeal);
    if (!result) return;
    assert.ok(result.choices.length >= 1 && result.choices.length <= 3);
    assert.equal(result.choices[0].start, at('07', start));
    if (first) assert.equal(result.choices[0].recipe.id, first);
    for (const choice of result.choices) {
      assert.ok(choice.recipe.maxServings >= servings && choice.recipe.meals.includes(expectedMeal));
      assert.ok(choice.start >= at('07', now));
      const finished = choice.start + (recipeMinutesForServings(choice.recipe, servings) + 5) * 60_000;
      assert.ok(appointments.every(appointment => choice.start >= appointment.end || finished + 10 * 60_000 <= appointment.start));
    }
  });
}

test('keeps time slots in the requested local zone and resets after midnight', () => {
  const zone = 'America/Los_Angeles';
  const result = mealPlan(Date.parse('2026-12-07T08:30:27Z'), zone, []);
  assert.equal(result.date, '2026-12-07');
  assert.equal(result.currentMeal, 'dinner');
  assert.equal(result.windows[0].slots[0].start, Date.parse('2026-12-07T13:30:00Z'));
  assert.equal(recommendMeals(recipes, result, empty).meal, 'breakfast');
  const midday = mealPlan(Date.parse('2026-12-07T20:00:27Z'), zone, []);
  assert.equal(midday.currentMeal, 'lunch');
  assert.equal(midday.windows[0].slots[0].start, Date.parse('2026-12-07T20:01:00Z'));
});

test('keeps a favorite first and diversifies both main ingredients and flavors', () => {
  const plan = mealPlan(at('07', '18:00'), zone, []);
  const profile = { ...empty, preferences: { ...empty.preferences, dishes: ['cabbage-pasta', 'tuna-rice'] } };
  const result = recommendMeals(recipes, plan, profile).choices.map(choice => choice.recipe);
  assert.equal(result[0].id, 'tuna-rice');
  assert.equal(new Set(result.map(recipe => recipe.mainIngredient)).size, 3);
  assert.equal(new Set(result.map(recipe => recipe.flavor)).size, 3);
  const brief = recommendMeals(recipes, mealPlan(at('07', '12:00'), zone, [span('07', '12:30', '14:30')]), { ...empty, servings: 4 });
  assert.equal(brief.meal, 'lunch');
  assert.equal(brief.choices.length, 3);
  assert.ok(brief.choices.every(c => recipeMinutesForServings(c.recipe, 4) <= 15));
});

test('puts an immediately usable dish ahead of a favorite that must wait hours', () => {
  const now = at('07', '18:00');
  const plan = mealPlan(now, zone, [span('07', '18:35', '21:00')]);
  const profile = { ...empty, preferences: { ...empty.preferences, dishes: ['hamburg-steak'] } };
  const result = recommendMeals(recipes, plan, profile);
  assert.equal(result.choices[0].start, now);
  assert.notEqual(result.choices[0].recipe.id, 'hamburg-steak');
  assert.equal(recommendMeals(recipes.filter(r => ['ginger-pork', 'hamburg-steak'].includes(r.id)), plan, profile).choices[0].recipe.id, 'ginger-pork');
});

test('never exceeds a cooking window or available portions across mixed schedules', () => {
  const midnight = at('07', '00:00');
  const cookingWindows = { breakfast: [330, 630], lunch: [660, 870], dinner: [1020, 1380] };
  const minute = 60_000;
  for (const servings of [1, 2, 3, 4]) {
    for (let hour = 5; hour < 24; hour++) {
      for (const shift of [0, 25, 155, 435]) {
        const now = midnight + hour * 60 * minute;
        const busy = [
          { start: midnight + (390 + shift) * minute, end: midnight + (500 + shift) * minute },
          { start: midnight + (680 + shift) * minute, end: midnight + (830 + shift) * minute },
          { start: midnight + (1060 + shift) * minute, end: midnight + (1230 + shift) * minute },
        ];
        const plan = mealPlan(now, zone, busy);
        const result = recommendMeals(recipes, plan, { ...empty, servings });
        if (!result) continue;
        const [windowStart, windowEnd] = cookingWindows[result.meal];
        for (const { recipe, start } of result.choices) {
          const end = start + (recipeMinutesForServings(recipe, servings) + 5) * minute;
          assert.ok(recipe.maxServings >= servings && recipe.meals.includes(result.meal));
          assert.ok(start >= now && start >= midnight + windowStart * minute && end <= midnight + windowEnd * minute);
          assert.ok(busy.every(appointment => start >= appointment.end || end + 10 * minute <= appointment.start));
        }
      }
    }
  }
});

test('uses two portions for legacy profiles and recognizes all supported household sizes', () => {
  assert.deepEqual([undefined, null, -1, 0, '4', 5, 1, 2, 3, 4].map(savedRecipeServings), [2, 2, 2, 2, 2, 2, 1, 2, 3, 4]);
});

test('combines text, ingredient, flavor, difficulty, time and supported servings filters', () => {
  const filters = { query: 'つな', ingredients: ['キャベツ'], minutes: 25, servings: 2, flavor: '塩・オイル', difficulty: 'かんたん' };
  assert.deepEqual(filterRecipes(recipes, filters).map(recipe => recipe.id), ['cabbage-pasta']);
  assert.deepEqual(filterRecipes(recipes, { ...filters, servings: 4 }), []);
  assert.deepEqual(filterRecipes(recipes, { ...filters, ingredients: ['卵', 'キャベツ'] }), []);
  assert.deepEqual(filterRecipes(recipes, { query: '豚肉', ingredients: [], servings: 2 }).map(recipe => recipe.id),
    filterRecipes(recipes, { query: '', ingredients: ['豚肉'], servings: 2 }).map(recipe => recipe.id));
  assert.deepEqual(filterRecipes(recipes, { query: 'さば', ingredients: ['みそ'], servings: 4, minutes: 25 }).map(recipe => recipe.id),
    ['miso-mackerel']);
});

test('tuna searches and preferences exclude the ending of komatsuna but keep dishes with both', () => {
  const filters = { query: '', ingredients: ['ツナ'], servings: 2 };
  const tuna = recipes.filter(recipe => recipe.maxServings >= 2 && recipe.ingredients.some(([name]) => name.includes('ツナ')));
  assert.ok(tuna.length > 0);
  assert.deepEqual(filterRecipes(recipes, filters).map(r => r.id), tuna.map(r => r.id));
  const vegetable = { ...recipes[0], id: 'greens', title: '小松菜の炒め物', mainIngredient: '小松菜', ingredients: [['小松菜', 100, 'g']] };
  const both = { ...vegetable, id: 'both', title: '小松菜とツナ', ingredients: [...vegetable.ingredients, ['ツナ缶', 1, '缶']] };
  const rows = [vegetable, both];
  const search = createRecipeSearch(rows);
  for (const query of ['つ', 'つな', 'ツナ', 'ﾂﾅ', 'こまつな', '小松菜 ツナ']) {
    const expected = ['つ', 'こまつな'].includes(query) ? rows : [both];
    assert.deepEqual(search({ ...filters, query, ingredients: [] }), expected, query);
  }
  const profile = { ...empty, preferences: { ...empty.preferences, ingredients: ['ツナ'] } };
  assert.equal(rankRecipes(rows, neutral, profile)[0].id, both.id);
});

test('uses preferences and recorded cooking while supporting same-day undo', () => {
  const profile = { ...empty, preferences: { ingredients: ['キャベツ'], dishes: ['cabbage-pasta'], categories: ['麺'] } };
  assert.equal(rankRecipes(recipes, neutral, profile)[0].id, 'cabbage-pasta');
  const recorded = toggleCooked(profile, 'cabbage-pasta', neutral.date, 'lunch');
  assert.ok(!rankRecipes(recipes, neutral, recorded).some(recipe => recipe.id === 'cabbage-pasta'));
  assert.deepEqual(toggleCooked(recorded, 'cabbage-pasta', neutral.date, 'lunch'), profile);
  const recordedTomorrow = toggleCooked(recorded, 'cabbage-pasta', '2026-12-08', 'dinner');
  assert.equal(recordedTomorrow.history.length, 2);
  assert.equal(recordedTomorrow.history[0].date, '2026-12-08');
  const priorSoy = { ...empty, history: [{ id: 'tuna-rice', date: '2026-12-06' }] };
  const suggestions = rankRecipes(recipes, neutral, priorSoy);
  assert.ok(suggestions.findIndex(recipe => recipe.id === 'miso-udon') < suggestions.findIndex(recipe => recipe.id === 'ginger-pork'));
});


test('tracks a repeated recipe per meal and keeps a morning record out of dinner ranking', () => {
  const today = neutral.date;
  const breakfast = toggleCooked(empty, 'miso-udon', today, 'breakfast');
  assert.deepEqual(rankRecipes(recipes, neutral, breakfast, 'dinner'), rankRecipes(recipes, neutral, empty, 'dinner'));
  assert.ok(!rankRecipes(recipes, neutral, breakfast, 'breakfast').some(recipe => recipe.id === 'miso-udon'));
  const lunch = toggleCooked(breakfast, 'miso-udon', today, 'lunch');
  assert.deepEqual(lunch.history.map(record => record.meal), ['lunch', 'breakfast']);
  assert.deepEqual(toggleCooked(lunch, 'miso-udon', today, 'lunch'), breakfast);
  const old = { ...empty, history: [{ id: 'miso-udon', date: today }] };
  assert.deepEqual(toggleCooked(old, 'miso-udon', today, undefined), empty);
  assert.deepEqual(toggleCooked(empty, 'miso-udon', today, undefined), empty);
  assert.deepEqual(toggleCooked(old, 'miso-udon', today, 'breakfast'), breakfast);
});

test('catalog recipes have distinct identifiers, scalable portions and complete ingredient rows', () => {
  assert.equal(new Set(recipes.map(recipe => recipe.id)).size, recipes.length);
  for (const recipe of recipes) {
    assert.ok(recipe.steps.length >= 2 && recipe.steps.every(step => step.trim().length > 0), recipe.id);
    assert.equal(new Set(recipe.ingredients.map(([name]) => name)).size, recipe.ingredients.length, recipe.id);
    assert.ok(recipe.ingredients.every(([name, amount, unit]) => name && unit && (amount === null || Number.isFinite(amount) && amount > 0)), recipe.id);
    assert.ok(recipe.mainIngredient, recipe.id);
    assert.ok(Number.isInteger(recipe.minutes) && recipe.minutes > 0, recipe.id);
  }
});

test('ingredient search finds familiar names for cuts and oats without treating milk as beef', () => {
  const search = query => filterRecipes(recipes, { query, ingredients: [], servings: 2 });
  assert.ok(search('牛肉').some(r => r.title === '肉じゃが'));
  assert.ok(search('牛肉').every(r => r.ingredients.some(([name]) => name.includes('牛') && name !== '牛乳')));
  assert.ok(search('オートミール').some(r => r.title.includes('オーツ')));
});

test('searches the entire recipe catalog by title, ingredient readings and alternate spellings', () => {
  const search = query => filterRecipes(recipes, { query, ingredients: [], servings: 2 });
  for (const recipe of recipes) {
    assert.equal(search(recipe.title)[0]?.id, recipe.id, recipe.title);
    for (const [name] of recipe.ingredients) assert.ok(search(name).includes(recipe), recipe.title + ' ' + name);
  }
  for (const [query, spelling] of [['ﾀﾏｺﾞ', '卵'], ['玉葱', 'たまねぎ'], ['とりにく', '鶏肉'], ['鯖　味噌', 'サバ みそ']]) {
    assert.ok(search(query).length, query);
    assert.deepEqual(search(query), search(spelling));
  }
  assert.equal(search('おやこどん')[0]?.title, '親子丼');
  assert.ok(!search('鶏むね肉').some(recipe => recipe.title === '親子丼'));
  assert.ok(search('肉').every(recipe => recipe.ingredients.some(([name]) => /(?:[牛鶏豚]|鴨|合い?びき|いのしし|ラム(?:肉|肩|チョップ|もも|ロース)|羊肉|マトン|ささ身|ささみ|七面鳥)/u.test(name) && name !== '牛乳')));
  assert.ok(search('丼').every(recipe => recipe.title.includes('丼')));
});

test('meat search accepts bone-in cuts but not fish, stock, fruit or seasonings', () => {
  const names = ['骨付き鶏肉', 'ゆで豚バラ肉', '牛肩肉', '鴨ロース肉', '豚スペアリブ', '鶏肉エキス', '魚肉ソーセージ', 'ふなひき肉', '梅肉', '黄肉じゃがいも',
    '牛肉だし', '豚骨スープ', '豚だし', '鶏がらスープ', '牛乳', '焼肉のたれ', 'ガラムマサラ', '水（肉だね用）'];
  const rows = names.map(name => ({ ...recipes[0], title: name, id: name, mainIngredient: name, ingredients: [[name, 10, 'g']] }));
  const search = (query, ingredients = []) => filterRecipes(rows, { query, ingredients, servings: 2 }).map(r => r.id);
  for (const query of ['肉', 'にく']) assert.deepEqual(search(query), names.slice(0, 5));
  assert.deepEqual(search('', ['ひき肉']), []);
  assert.deepEqual(search('', ['鶏肉']), ['骨付き鶏肉']);
  assert.deepEqual(search('', ['豚肉']), ['ゆで豚バラ肉', '豚スペアリブ']);
  assert.deepEqual(search('魚肉'), ['魚肉ソーセージ']);
  const live = createRecipeSearch(rows);
  for (const query of ['牛肉', '牛肉だし', 'ぎゅうにく', 'ぎゅうにくだし']) {
    assert.deepEqual(live({ query, servings: 2, ingredients: [] }).map(r => r.id),
      [query.endsWith('だし') ? '牛肉だし' : '牛肩肉']);
  }
});
