import { addDays } from '../../domain/scheduling/local-date.ts';
import { pinnedClockAt } from '../../domain/scheduling/zoned-clock.ts';
import { v2WallTimeCandidates } from '../sharing/v2/local-time.ts';
import type { LocalDate } from '../../domain/shared/types.ts';
import type { Recipe } from './catalog.ts';

export type MealSpan = { start: number; end: number };
export type MealPlan = { date: LocalDate; minutes?: number; tomorrowBusy: boolean };
export type RecipeHistory = { id: string; date: LocalDate };
export type RecipePreferences = { ingredients: string[]; dishes: string[]; categories: string[] };
export type RecipeProfile = { preferences: RecipePreferences; history: RecipeHistory[] };
export type RecipeFilters = {
  query: string; ingredients: string[]; servings: 1 | 2 | 4; minutes?: number; flavor?: string; easy?: boolean;
};

const prepAndCleanupMinutes = 5;
const appointmentBufferMinutes = 10;
const minuteMs = 60_000;

export function mealPlan(now: number, timeZone: string, busy?: readonly MealSpan[]): MealPlan {
  const { date, minute } = pinnedClockAt(now, timeZone);
  if (!busy) return { date, tomorrowBusy: false };
  const ordered = busy.filter(span => Number.isFinite(span.start) && Number.isFinite(span.end) && span.start < span.end)
    .sort((first, second) => first.start - second.start);
  const tomorrow = addDays(date, 1);
  const windowMinutes = (day: LocalDate, startMinute: number, endMinute: number, earliest?: number) => {
    const boundary = (time: number) => v2WallTimeCandidates({ date: day, hour: Math.floor(time / 60), minute: time % 60, timeZone })[0];
    const start = Math.max(boundary(startMinute), earliest ?? -Infinity);
    const end = boundary(endMinute);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
    const pause = appointmentBufferMinutes * minuteMs;
    let next = start;
    let longest = 0;
    for (const span of ordered) {
      if (span.end <= next) continue;
      if (span.start >= end) {
        return Math.floor(Math.max(longest, Math.min(end, span.start - pause) - next) / minuteMs);
      }
      longest = Math.max(longest, span.start - pause - next);
      next = Math.max(next, span.end);
      if (next >= end) return Math.floor(longest / minuteMs);
    }
    return Math.floor(Math.max(longest, end - next) / minuteMs);
  };
  const lunch = minute < 14 * 60 ? windowMinutes(date, 11 * 60 + 30, 14 * 60, now) : 0;
  return {
    date,
    minutes: lunch >= 15 ? lunch : windowMinutes(date, 17 * 60 + 30, 21 * 60, now),
    tomorrowBusy: windowMinutes(tomorrow, 17 * 60 + 30, 21 * 60) < 30,
  };
}

function normalized(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, char => String.fromCharCode(char.charCodeAt(0) - 0x60)).trim();
}

function hasIngredient(recipe: Recipe, query: string) {
  const ingredient = normalized(query);
  return recipe.ingredients.some(([name]) => normalized(name).includes(ingredient)
    || (ingredient === '豚肉' && name.startsWith('豚')) || (ingredient === '鶏肉' && name.startsWith('鶏')));
}

export function filterRecipes(catalog: readonly Recipe[], filters: RecipeFilters) {
  const terms = normalized(filters.query).split(/\s+/).filter(Boolean);
  return catalog.filter(recipe => {
    if (recipe.maxServings < filters.servings || (filters.minutes && recipe.minutes > filters.minutes)
      || (filters.flavor && recipe.flavor !== filters.flavor) || (filters.easy && recipe.difficulty !== 'かんたん')) return false;
    const labels = normalized([recipe.title, recipe.category, recipe.flavor].join(' '));
    return filters.ingredients.every(ingredient => hasIngredient(recipe, ingredient))
      && terms.every(term => labels.includes(term) || hasIngredient(recipe, term));
  });
}

export function rankRecipes(catalog: readonly Recipe[], plan: MealPlan, profile: RecipeProfile) {
  const byId = new Map(catalog.map(recipe => [recipe.id, recipe]));
  const history = profile.history.filter(record => record.date <= plan.date);
  const recent = history.slice(0, 3).map(record => byId.get(record.id));
  const cooked = new Set(history.filter(record => record.date === plan.date).map(record => record.id));
  const favorites = profile.preferences;
  return catalog.map(recipe => {
    const ingredientUse = new Set(recipe.ingredients.map(([name]) => name));
    const familiarIngredients = new Map<string, number>();
    for (const record of history.slice(0, 20)) {
      for (const [name] of byId.get(record.id)?.ingredients ?? []) {
        // Seasonings available in most recipes should not dominate the history.
        if (ingredientUse.has(name) && !['油', '塩', '水', 'だし', 'しょうゆ', 'みりん', '砂糖', 'オリーブ油', 'ごはん'].includes(name)) {
          familiarIngredients.set(name, (familiarIngredients.get(name) ?? 0) + 1);
        }
      }
    }
    const familiar = [...familiarIngredients.values()].reduce((sum, count) => sum + Math.min(2, count) * 0.4, 0);
    const score = (favorites.dishes.includes(recipe.id) ? 7 : 0)
      + (favorites.categories.includes(recipe.category) ? 2 : 0)
      + favorites.ingredients.filter(ingredient => hasIngredient(recipe, ingredient)).length * 2
      + familiar
      + (plan.tomorrowBusy && recipe.prepAhead ? 5 : 0)
      + (recipe.difficulty === 'かんたん' ? 2 : 0)
      - recipe.minutes / 10
      - recent.reduce((penalty, entry, index) => penalty + (entry?.flavor === recipe.flavor ? 5 - index : 0) + (entry?.id === recipe.id ? 4 : 0), 0);
    return { recipe, score };
  }).filter(({ recipe }) => !cooked.has(recipe.id) && (plan.minutes === undefined || recipe.minutes + prepAndCleanupMinutes <= plan.minutes))
    .sort((first, second) => second.score - first.score).map(({ recipe }) => recipe);
}

export function homeRecipeChoices(ranked: readonly Recipe[], limit = 3) {
  const seen = new Set<string>();
  const uniqueFlavors = ranked.filter(recipe => {
    if (seen.has(recipe.flavor)) return false;
    seen.add(recipe.flavor);
    return true;
  });
  const mains = uniqueFlavors.filter(recipe => recipe.category !== 'スープ・副菜');
  // A side dish remains discoverable even when it is the only thing that fits.
  const rankedVariety = mains.length ? mains : uniqueFlavors;
  return [...rankedVariety, ...ranked.filter(recipe => !rankedVariety.includes(recipe))].slice(0, limit);
}

export function toggleCooked(profile: RecipeProfile, id: string, date: LocalDate): RecipeProfile {
  const sameDay = (record: RecipeHistory) => record.date === date && record.id === id;
  if (profile.history.some(sameDay)) return { ...profile, history: profile.history.filter(record => !sameDay(record)) };
  const history = [{ id, date }, ...profile.history].sort((first, second) => second.date.localeCompare(first.date));
  return { ...profile, history: history.slice(0, 90) };
}
