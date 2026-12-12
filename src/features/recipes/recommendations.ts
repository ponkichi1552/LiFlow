import { addDays } from '../../domain/scheduling/local-date.ts';
import { pinnedClockAt } from '../../domain/scheduling/zoned-clock.ts';
import { v2WallTimeCandidates } from '../sharing/v2/local-time.ts';
import type { LocalDate } from '../../domain/shared/types.ts';
import { baseRecipeId, recipeVariations, type Meal, type Recipe } from './catalog.ts';

export const servingOptions = [1, 2, 3, 4] as const;
export type RecipeServings = typeof servingOptions[number];
export function savedRecipeServings(value: unknown): RecipeServings {
  return servingOptions.find(count => count === value) ?? 2;
}

export type MealSpan = { start: number; end: number };
export type MealWindow = { meal: Meal; slots?: MealSpan[] };
export type MealPlan = {
  date: LocalDate; now: number; timeZone: string; currentMeal: Meal; windows: MealWindow[]; tomorrowBusy: boolean;
};
export type RecipeHistory = { id: string; date: LocalDate; meal?: Meal };
export type RecipePreferences = { ingredients: string[]; dishes: string[]; categories: string[] };
export type RecipeProfile = { preferences: RecipePreferences; history: RecipeHistory[]; servings: RecipeServings };
export type RecipeFilters = {
  query: string; ingredients: string[]; servings: RecipeServings; minutes?: number; flavor?: string; easy?: boolean;
};

export const prepAndCleanupMinutes = 5;
const appointmentBufferMinutes = 10;
const minuteMs = 60_000;

export function recipeMinutesForServings(recipe: Recipe, servings: RecipeServings): number {
  return recipe.portionMinutes?.[servings - 1] ?? recipe.minutes;
}

export function cookingSlot(slots: readonly MealSpan[] | undefined, minutes: number) {
  return slots?.find(slot => slot.end - slot.start >= minutes * minuteMs);
}
const mealHours = [
  { meal: 'breakfast', start: 330, end: 630 },
  { meal: 'lunch', start: 660, end: 870 },
  { meal: 'dinner', start: 1020, end: 1380 },
] as const;

function availableSlots(start: number, end: number, busy: readonly MealSpan[]) {
  const slots: MealSpan[] = [];
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return slots;
  let next = start;
  for (const span of busy) {
    if (span.end <= next) continue;
    const freeUntil = Math.min(end, span.start - appointmentBufferMinutes * minuteMs);
    if (freeUntil > next) slots.push({ start: next, end: freeUntil });
    if (span.start >= end) return slots;
    next = span.end;
    if (next >= end) return slots;
  }
  if (next < end) slots.push({ start: next, end });
  return slots;
}

export function mealPlan(now: number, timeZone: string, busy?: readonly MealSpan[]): MealPlan {
  const { date, minute } = pinnedClockAt(now, timeZone);
  const ordered = busy?.filter(span => Number.isFinite(span.start) && Number.isFinite(span.end) && span.start < span.end)
    .sort((first, second) => first.start - second.start);
  const boundary = (day: LocalDate, time: number) =>
    v2WallTimeCandidates({ date: day, hour: Math.floor(time / 60), minute: time % 60, timeZone })[0];
  const windows = mealHours.filter(window => minute < window.end).map(({ meal, start, end }) => ({
    meal, slots: ordered && availableSlots(Math.max(boundary(date, start), Math.ceil(now / minuteMs) * minuteMs), boundary(date, end), ordered),
  }));
  const [breakfast, lunch, dinner] = mealHours;
  const currentMeal = minute < breakfast.start || minute >= dinner.start ? 'dinner' : minute < lunch.start ? 'breakfast' : 'lunch';
  const tomorrow = addDays(date, 1);
  const tomorrowBusy = ordered !== undefined
    && !availableSlots(boundary(tomorrow, dinner.start), boundary(tomorrow, dinner.end), ordered)
      .some(slot => slot.end - slot.start >= 30 * minuteMs);
  return { date, now, timeZone, currentMeal, windows, tomorrowBusy };
}

function normalized(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, char => String.fromCharCode(char.charCodeAt(0) - 0x60)).trim();
}

// Index the bundled recipes lazily. Keep the original spelling searchable alongside readings.
const readings: Readonly<Record<string, string>> = {
  卵: 'たまご', 玉子: 'たまご', 玉ねぎ: 'たまねぎ', 玉葱: 'たまねぎ', 豆腐: 'とうふ', 納豆: 'なっとう',
  鶏: 'とり', 豚: 'ぶた', 牛: 'ぎゅう', 肉: 'にく', 鯖: 'さば', 味噌: 'みそ', 醤油: 'しょうゆ',
  生姜: 'しょうが', 人参: 'にんじん', 大根: 'だいこん', 小松菜: 'こまつな', ほうれん草: 'ほうれんそう',
  親子丼: 'おやこどん', 麻婆: 'まーぼー', 豚汁: 'とんじる', 焼き: 'やき', 丼: 'どん',
};
const readingPattern = new RegExp(Object.keys(readings).sort((a, b) => b.length - a.length).join('|'), 'gu');
function reading(text: string) {
  return text.replace(readingPattern, word => readings[word]).replace(/まー?ぼー?/gu, 'まーぼー');
}

// Standalone readings would also match にんにく and うどん.
function searchTerm(text: string) {
  if (text === 'にく' || text === '肉') return '肉';
  if (text === 'どん' || text === '丼') return '丼';
  return reading(text);
}

function searchable(text: string) {
  const raw = normalized(text);
  return raw + '\n' + reading(raw);
}

const recipeIndex = new WeakMap<Recipe, { title: string; labels: string; ingredients: string }>();
function searchEntry(recipe: Recipe) {
  let entry = recipeIndex.get(recipe);
  if (!entry) {
    const names = recipe.ingredients.map(([name]) => name);
    const cuts = names.flatMap(name => {
      if (name.startsWith('牛') && name !== '牛乳') return ['牛肉'];
      if (name.startsWith('豚')) return ['豚肉'];
      if (name.startsWith('鶏')) return ['鶏肉'];
      return [];
    });
    entry = {
      title: reading(normalized(recipe.title)),
      labels: searchable([recipe.title, recipe.category, recipe.flavor].join('\n')),
      ingredients: searchable([recipe.mainIngredient, ...names, ...cuts].join('\n')),
    };
    recipeIndex.set(recipe, entry);
  }
  return entry;
}

export function filterRecipes(catalog: readonly Recipe[], filters: RecipeFilters) {
  const terms = normalized(filters.query).split(/\s+/).filter(Boolean).map(searchTerm);
  const ingredients = filters.ingredients.map(name => searchTerm(normalized(name)));
  const results = catalog.filter(recipe => {
    if (recipe.maxServings < filters.servings || (filters.minutes && recipeMinutesForServings(recipe, filters.servings) > filters.minutes)
      || (filters.flavor && recipe.flavor !== filters.flavor) || (filters.easy && recipe.difficulty !== 'かんたん')) return false;
    if (!terms.length && !ingredients.length) return true;
    const entry = searchEntry(recipe);
    return ingredients.every(term => entry.ingredients.includes(term))
      && terms.every(term => entry.labels.includes(term) || entry.ingredients.includes(term));
  });
  if (terms.length === 1 && results.length > 1) {
    // A complete dish name outranks dishes that only use the same ingredient.
    const exact = results.findIndex(recipe => searchEntry(recipe).title === terms[0]);
    if (exact > 0) results.unshift(...results.splice(exact, 1));
  }
  return results;
}

export function rankRecipes(catalog: readonly Recipe[], plan: Pick<MealPlan, 'date' | 'tomorrowBusy'>, profile: RecipeProfile, meal?: Meal) {
  const byId = new Map(catalog.map(recipe => [recipe.id, recipe]));
  const history = profile.history.filter(record => record.date <= plan.date && (!meal || !record.meal || record.meal === meal));
  for (const variant of recipeVariations) if (byId.has(baseRecipeId(variant.id))) byId.set(variant.id, variant);
  const recent = history.slice(0, 3).map(record => byId.get(record.id));
  const cooked = new Set(history.filter(record => record.date === plan.date).map(record => baseRecipeId(record.id)));
  const favorites = profile.preferences;
  const favoriteIds = new Set(favorites.dishes.map(baseRecipeId));
  const preferredIngredients = favorites.ingredients.map(name => normalized(name));
  const familiarIngredients = new Map<string, number>();
  const staples = new Set(['油', '塩', '水', 'だし', 'しょうゆ', 'みりん', '砂糖', 'オリーブ油', 'ごはん', '温かいごはん']);
  for (const record of history.slice(0, 20)) {
    for (const [name] of byId.get(record.id)?.ingredients ?? []) {
      if (!staples.has(name)) familiarIngredients.set(name, Math.min(2, (familiarIngredients.get(name) ?? 0) + 1));
    }
  }
  return catalog.filter(recipe => !cooked.has(recipe.baseId ?? recipe.id)).map(recipe => {
    let familiar = 0;
    for (const name of new Set(recipe.ingredients.map(([ingredient]) => ingredient))) {
      familiar += (familiarIngredients.get(name) ?? 0) * 0.4;
    }
    const score = (favoriteIds.has(recipe.baseId ?? recipe.id) ? 7 : 0)
      + (favorites.categories.includes(recipe.category) ? 2 : 0)
      + preferredIngredients.filter(ingredient => searchEntry(recipe).ingredients.includes(ingredient)).length * 2
      + familiar
      + (plan.tomorrowBusy && recipe.prepAhead && (!meal || meal === 'dinner') ? 5 : 0)
      + (recipe.difficulty === 'かんたん' ? 2 : 0)
      + (meal === 'dinner' && recipe.category === '主菜' ? 2 : 0)
      + (meal === 'lunch' && (recipe.category === '麺' || recipe.category === 'ごはんもの') ? 2 : 0)
      - recipeMinutesForServings(recipe, profile.servings) / (meal === 'dinner' || !meal ? 10 : 5)
      - recent.reduce((penalty, entry, index) => penalty + (entry?.flavor === recipe.flavor ? 5 - index : 0) + ((entry?.baseId ?? entry?.id) === (recipe.baseId ?? recipe.id) ? 4 : 0), 0);
    return { recipe, score };
  }).sort((first, second) => second.score - first.score).map(({ recipe }) => recipe);
}

type MealChoice = { recipe: Recipe; start?: number };

function variedChoices(ranked: MealChoice[], limit: number) {
  const choices: MealChoice[] = [];
  const usedFlavors = new Map<string, number>();
  const usedIngredients = new Map<string, number>();
  const overlap = ({ recipe }: MealChoice) =>
    (usedIngredients.get(recipe.mainIngredient) ?? 0) + (usedFlavors.get(recipe.flavor) ?? 0);
  while (ranked.length && choices.length < limit) {
    const best = ranked.reduce((first, choice, index) => overlap(choice) < overlap(ranked[first]) ? index : first, 0);
    const [choice] = ranked.splice(best, 1);
    choices.push(choice);
    const { mainIngredient, flavor } = choice.recipe;
    usedIngredients.set(mainIngredient, (usedIngredients.get(mainIngredient) ?? 0) + 1);
    usedFlavors.set(flavor, (usedFlavors.get(flavor) ?? 0) + 1);
  }
  return choices;
}

export function recommendMeals(catalog: readonly Recipe[], plan: MealPlan, profile: RecipeProfile) {
  for (const { meal, slots } of plan.windows) {
    if (slots?.length === 0) continue;
    const ranked = rankRecipes(catalog, plan, profile, meal);
    const eligible = ranked.flatMap(recipe => {
      if (recipe.menuOnly || recipe.maxServings < profile.servings || !recipe.meals.includes(meal)) return [];
      const slot = cookingSlot(slots, recipeMinutesForServings(recipe, profile.servings) + prepAndCleanupMinutes);
      return !slots || slot ? [{ recipe, start: slot?.start }] : [];
    });
    if (eligible.length) {
      eligible.sort((first, second) => (first.start ?? 0) - (second.start ?? 0));
      return { meal, choices: variedChoices(eligible, 3) };
    }
  }
}

export function toggleCooked(profile: RecipeProfile, id: string, date: LocalDate, meal: Meal | undefined): RecipeProfile {
  const sameRecord = (record: RecipeHistory) => record.date === date && record.id === id && record.meal === meal;
  if (profile.history.some(sameRecord)) return { ...profile, history: profile.history.filter(record => !sameRecord(record)) };
  if (!meal) return profile;
  const previous = profile.history.filter(record => record.meal || record.date !== date || record.id !== id);
  const history = [{ id, date, meal }, ...previous].sort((first, second) => second.date.localeCompare(first.date));
  return { ...profile, history: history.slice(0, 90) };
}
