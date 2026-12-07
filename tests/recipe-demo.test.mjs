import assert from 'node:assert/strict';
import test from 'node:test';
import { recipes } from '../src/features/recipes/catalog.ts';
import { filterRecipes, homeRecipeChoices, mealPlan, rankRecipes, toggleCooked } from '../src/features/recipes/recommendations.ts';

const zone = 'Asia/Tokyo';
const at = (day, time) => Date.parse(`2026-12-${day}T${time}:00+09:00`);
const span = (day, start, end) => ({ start: at(day, start), end: at(day, end) });
const empty = { preferences: { ingredients: [], dishes: [], categories: [] }, history: [] };
const neutral = { date: '2026-12-07', tomorrowBusy: false };

test('uses uninterrupted remaining time, coalesces overlapping appointments, and checks tomorrow', () => {
  const plan = mealPlan(at('07', '18:00'), zone, [
    span('07', '19:00', '21:00'), span('08', '17:30', '20:45'), span('07', '18:35', '19:15'),
  ]);
  assert.deepEqual(plan, { date: '2026-12-07', minutes: 25, tomorrowBusy: true });
  const suggestions = homeRecipeChoices(rankRecipes(recipes, plan, empty));
  assert.equal(suggestions[0].id, 'mackerel-tomato');
  assert.ok(suggestions.every(recipe => recipe.minutes <= 20));
  assert.equal(new Set(suggestions.map(recipe => recipe.flavor)).size, suggestions.length);
});

test('falls back from an almost over lunch window to dinner and distinguishes unknown from no time', () => {
  assert.equal(mealPlan(at('07', '13:51'), zone, []).minutes, 210);
  assert.equal(mealPlan(at('07', '21:01'), zone, []).minutes, 0);
  assert.equal(mealPlan(at('07', '18:00'), zone).minutes, undefined);
  const blocked = mealPlan(at('07', '18:00'), zone, [span('07', '17:30', '21:00')]);
  assert.deepEqual(rankRecipes(recipes, blocked, empty), []);
  assert.ok(rankRecipes(recipes, { ...neutral, minutes: undefined }, empty).length > 0);
});

test('checks the pause before an appointment just outside the cooking window', () => {
  const plan = mealPlan(at('07', '20:40'), zone, [span('07', '21:02', '22:00')]);
  assert.equal(plan.minutes, 12);
});

test('combines text, ingredient, flavor, difficulty, time and supported servings filters', () => {
  const filters = { query: 'つな', ingredients: ['キャベツ'], minutes: 25, servings: 2, flavor: '塩・オイル', easy: true };
  assert.deepEqual(filterRecipes(recipes, filters).map(recipe => recipe.id), ['cabbage-pasta']);
  assert.deepEqual(filterRecipes(recipes, { ...filters, servings: 4 }), []);
  assert.deepEqual(filterRecipes(recipes, { ...filters, ingredients: ['卵', 'キャベツ'] }), []);
  assert.deepEqual(filterRecipes(recipes, { query: '豚肉', ingredients: [], servings: 2 }).map(recipe => recipe.id),
    ['ginger-pork', 'mapo-tofu', 'tonjiru']);
  assert.deepEqual(filterRecipes(recipes, { query: 'さば', ingredients: ['みそ'], servings: 4, minutes: 25 }).map(recipe => recipe.id),
    ['miso-mackerel']);
});

test('uses preferences and recorded cooking while supporting same-day undo', () => {
  const profile = { ...empty, preferences: { ingredients: ['キャベツ'], dishes: ['cabbage-pasta'], categories: ['麺'] } };
  assert.equal(rankRecipes(recipes, neutral, profile)[0].id, 'cabbage-pasta');
  const recorded = toggleCooked(profile, 'cabbage-pasta', neutral.date);
  assert.ok(!rankRecipes(recipes, neutral, recorded).some(recipe => recipe.id === 'cabbage-pasta'));
  assert.deepEqual(toggleCooked(recorded, 'cabbage-pasta', neutral.date), profile);
  const recordedTomorrow = toggleCooked(recorded, 'cabbage-pasta', '2026-12-08');
  assert.equal(recordedTomorrow.history.length, 2);
  assert.equal(recordedTomorrow.history[0].date, '2026-12-08');
  const priorSoy = { ...empty, history: [{ id: 'tuna-rice', date: '2026-12-06' }] };
  const suggestions = rankRecipes(recipes, neutral, priorSoy);
  assert.ok(suggestions.findIndex(recipe => recipe.id === 'miso-udon') < suggestions.findIndex(recipe => recipe.id === 'ginger-pork'));
});


test('catalog recipes have distinct identifiers, scalable portions and complete ingredient rows', () => {
  assert.equal(new Set(recipes.map(recipe => recipe.id)).size, recipes.length);
  for (const recipe of recipes) {
    assert.ok(recipe.steps.length >= 2 && recipe.steps.every(step => step.trim().length > 0), recipe.id);
    assert.equal(new Set(recipe.ingredients.map(([name]) => name)).size, recipe.ingredients.length, recipe.id);
    assert.ok(recipe.ingredients.every(([name, amount, unit]) => name && unit && (amount === null || Number.isFinite(amount) && amount > 0)), recipe.id);
    assert.ok(Number.isInteger(recipe.minutes) && recipe.minutes > 0, recipe.id);
  }
});
