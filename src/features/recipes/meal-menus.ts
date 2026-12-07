import type { Meal, Recipe } from './catalog.ts';
import { mealRoles, recipeMealRoles, type MealRole } from './meal-composition.ts';
import { cookingSlot, prepAndCleanupMinutes, rankRecipes, type MealPlan, type MealSpan, type RecipeProfile, type RecipeServings } from './recommendations.ts';

type MenuItem = { recipe: Recipe; roles: MealRole[] };
type CookingPlan = { start: number; minutes: number; usesCookedRice: boolean };
export type MenuSuggestion = CookingPlan & { items: MenuItem[] };
type Pairing = CookingPlan & { item: MenuItem };
const withCookedRice = new Set(['ごはん', '温かいごはん']);

function fitDishes(dishes: readonly Recipe[], slots: readonly MealSpan[], servings: RecipeServings): CookingPlan | undefined {
  if (dishes.some(recipe => recipe.maxServings < servings)) return;
  // 各品を順に作る。3〜4人分では追加の下ごしらえ時間を取る。
  const extraPerDish = Math.max(0, servings - 2) * 3;
  const minutes = dishes.reduce((total, recipe) => total + recipe.minutes + extraPerDish, prepAndCleanupMinutes);
  const slot = cookingSlot(slots, minutes);
  if (slot) return {
    start: slot.start, minutes,
    usesCookedRice: dishes.some(recipe => recipe.ingredients.some(([name]) => withCookedRice.has(name))),
  };
}

function menuItems(catalog: readonly Recipe[], plan: MealPlan, profile: RecipeProfile, meal: Meal, servings: RecipeServings) {
  const ranked = rankRecipes(catalog, plan, profile, meal);
  const ordered = new Set(ranked);
  // 主食や副菜は、同じ日に作った履歴があっても献立の構成に使える。
  for (const recipe of catalog) if (!recipe.meals.length) ordered.add(recipe);
  return [...ordered].filter(recipe => recipe.maxServings >= servings && (!recipe.meals.length || recipe.meals.includes(meal)))
    .map(recipe => ({ recipe, roles: recipeMealRoles(recipe) }))
    .filter(item => item.roles.length > 0);
}

export function suggestMealSide(catalog: readonly Recipe[], recipe: Recipe, plan: MealPlan, profile: RecipeProfile, meal: Meal, servings: RecipeServings): Pairing | undefined {
  const slots = plan.windows.find(window => window.meal === meal)?.slots;
  if (!slots?.length) return;
  const roles = recipeMealRoles(recipe);
  if (!roles.length || roles.length === mealRoles.length) return;
  const orderedRoles: MealRole[] = ['side', 'main', 'staple'];
  const candidates = menuItems(catalog, plan, profile, meal, servings).flatMap(item => {
    if (item.recipe.id === recipe.id || item.roles.some(role => roles.includes(role))) return [];
    if (recipe.meals.length && item.recipe.meals.length) return [];
    const fit = fitDishes([recipe, item.recipe], slots, servings);
    return fit ? [{ item, ...fit }] : [];
  });
  const rolePriority = ({ item }: Pairing) => orderedRoles.findIndex(role => item.roles.includes(role) && !roles.includes(role));
  return candidates.sort((first, second) => first.start - second.start
    || rolePriority(first) - rolePriority(second) || first.minutes - second.minutes)[0];
}

export function suggestMenus(catalog: readonly Recipe[], plan: MealPlan, profile: RecipeProfile, meal: Meal, servings: RecipeServings): MenuSuggestion[] {
  const slots = plan.windows.find(window => window.meal === meal)?.slots;
  if (!slots?.length) return [];
  // 今日の記録で順位や主料理が変わると、献立内の残りの料理を開きにくくなる。
  const priorProfile = { ...profile, history: profile.history.filter(record => record.date < plan.date) };
  const available = menuItems(catalog, plan, priorProfile, meal, servings);
  const companions = available.filter(item => !item.recipe.meals.length);
  const anchors = available.filter(item => item.recipe.meals.includes(meal) && item.roles.some(role => role !== 'side'));
  const complete = (items: MenuItem[], covered: MealRole[]): MenuSuggestion[] => {
    const fit = fitDishes(items.map(item => item.recipe), slots, servings);
    if (!fit) return [];
    const missing = mealRoles.find(role => !covered.includes(role));
    if (!missing) return [{ items, ...fit }];
    return companions.filter(item => item.roles.includes(missing) && item.roles.every(role => !covered.includes(role)))
      .flatMap(item => complete([...items, item], [...covered, ...item.roles]));
  };
  const results = anchors.flatMap(anchor => {
    const [best] = complete([anchor], anchor.roles).sort((first, second) => first.start - second.start || first.minutes - second.minutes);
    return best ? [best] : [];
  });
  return results.sort((first, second) => first.start - second.start || first.items.length - second.items.length
    || first.minutes - second.minutes
    || Number(second.items[0].roles.includes('main')) - Number(first.items[0].roles.includes('main'))).slice(0, 3);
}

export function selectMealMenus(catalog: readonly Recipe[], plan: MealPlan, profile: RecipeProfile, servings: RecipeServings, selected?: Meal) {
  if (selected) return { meal: selected, suggestions: suggestMenus(catalog, plan, profile, selected, servings) };
  for (const { meal } of plan.windows) {
    const suggestions = suggestMenus(catalog, plan, profile, meal, servings);
    if (suggestions.length) return { meal, suggestions };
  }
  return { meal: plan.windows[0]?.meal ?? plan.currentMeal, suggestions: [] };
}
