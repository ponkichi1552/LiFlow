import { versionsFor, type Meal, type Recipe } from './catalog.ts';
import { mealFoods } from './meal-foods.ts';
import { combineRecipeCompositions, mealRoles, recipeComposition, recipeMealRoles, rolesForAmounts,
  type MealNutrition, type MealRole, type RecipeComposition } from './meal-composition.ts';
import { cookingSlot, prepAndCleanupMinutes, rankRecipes, recipeMinutesForServings, type MealPlan, type MealSpan, type RecipeProfile, type RecipeServings } from './recommendations.ts';

type MenuItem = { recipe: Recipe; roles: MealRole[] };
type Candidate = MenuItem & { composition: RecipeComposition };
type CookingPlan = { start: number; minutes: number; usesCookedRice: boolean };
export type MenuSuggestion = CookingPlan & { items: MenuItem[]; nutrition: MealNutrition };
type Pairing = CookingPlan & { item: MenuItem };
const withCookedRice = new Set(['ごはん', '温かいごはん']);

export function mealRecipeMinutes(recipe: Recipe, servings: RecipeServings): number {
  return recipeMinutesForServings(recipe, servings) + (recipe.portionMinutes ? 0 : Math.max(0, servings - 2) * 3);
}

function fitDishes(dishes: readonly Recipe[], slots: readonly MealSpan[], servings: RecipeServings): CookingPlan | undefined {
  if (dishes.some(recipe => recipe.maxServings < servings)) return;
  const minutes = dishes.reduce((total, recipe) => total + mealRecipeMinutes(recipe, servings), prepAndCleanupMinutes);
  const slot = cookingSlot(slots, minutes);
  if (slot) return {
    start: slot.start, minutes,
    usesCookedRice: dishes.some(recipe => recipe.ingredients.some(([name]) => withCookedRice.has(name))),
  };
}

function menuItems(catalog: readonly Recipe[], plan: MealPlan, profile: RecipeProfile, meal: Meal, servings: RecipeServings): Candidate[] {
  const ordered = new Set(rankRecipes(catalog, plan, profile, meal));
  for (const recipe of catalog) if (!recipe.meals.length) ordered.add(recipe);
  return [...ordered]
    .filter(recipe => recipe.maxServings >= servings && (!recipe.meals.length || recipe.meals.includes(meal)))
    .map(recipe => {
      const composition = recipeComposition(recipe);
      return { recipe, composition, roles: rolesForAmounts(composition.amounts) };
    });
}

export function suggestMealSide(catalog: readonly Recipe[], recipe: Recipe, plan: MealPlan, profile: RecipeProfile, meal: Meal, servings: RecipeServings): Pairing | undefined {
  const slots = plan.windows.find(window => window.meal === meal)?.slots;
  if (!slots?.length) return;
  const roles = recipeMealRoles(recipe);
  if (!roles.length || roles.length === mealRoles.length) return;
  const orderedRoles: MealRole[] = ['side', 'main', 'staple'];
  const candidates = menuItems(catalog, plan, profile, meal, servings).flatMap(({ recipe: other, roles: otherRoles }) => {
    if (other.menuOnly || other.id === recipe.id || !otherRoles.length || otherRoles.some(role => roles.includes(role))) return [];
    if (recipe.meals.length && other.meals.length) return [];
    const fit = fitDishes([recipe, other], slots, servings);
    return fit ? [{ item: { recipe: other, roles: otherRoles }, ...fit }] : [];
  });
  const rolePriority = ({ item }: Pairing) => orderedRoles.findIndex(role => item.roles.includes(role));
  return candidates.sort((first, second) => first.start - second.start
    || rolePriority(first) - rolePriority(second) || first.minutes - second.minutes)[0];
}

function balancedNutrition(items: readonly Candidate[], meal: Meal): MealNutrition | undefined {
  const { amounts, nutrition } = combineRecipeCompositions(items.map(item => item.composition));
  if (!nutrition) return;
  const breakfast = meal === 'breakfast';
  // 候補の選別に使う一般成人の一食の目安。個人の摂取基準としては扱わない。
  if (nutrition.kcal < (breakfast ? 300 : 400) || nutrition.kcal > (breakfast ? 750 : 850)
    || nutrition.protein < (breakfast ? 12 : 15) || nutrition.fiber < (breakfast ? 3 : 4)
    || nutrition.salt > (breakfast ? 2 : 2.5)) return;
  const hasProduce = amounts.side >= 70 || (breakfast && amounts.fruit >= 80 && amounts.dairy >= 100);
  const hasMain = amounts.main >= 6 || (breakfast && amounts.dairy >= 100);
  if (amounts.staple >= 40 && hasProduce && hasMain) return nutrition;
}

// Retain the original dishes and start time when trying another version of the main dish.
export function menuVersions(menu: MenuSuggestion, plan: MealPlan, meal: Meal, servings: RecipeServings) {
  const options = versionsFor(menu.items[0].recipe);
  const slots = plan.windows.find(window => window.meal === meal)?.slots;
  if (!options.length || !slots) return [];
  return options.flatMap(recipe => {
    if (recipe.id === menu.items[0].recipe.id) return [menu];
    const items = [recipe, ...menu.items.slice(1).map(item => item.recipe)].map(dish => {
      const composition = recipeComposition(dish);
      return { recipe: dish, composition, roles: rolesForAmounts(composition.amounts) };
    });
    const nutrition = balancedNutrition(items, meal);
    const fit = fitDishes(items.map(item => item.recipe), slots, servings);
    if (!nutrition || !fit || fit.start !== menu.start) return [];
    return [{ ...fit, nutrition, items: items.map(({ recipe, roles }) => ({ recipe, roles })) }];
  });
}

function mealMenuCandidates(catalog: readonly Recipe[], plan: MealPlan, profile: RecipeProfile, meal: Meal, servings: RecipeServings): MenuSuggestion[] {
  const slots = plan.windows.find(window => window.meal === meal)?.slots;
  if (!slots?.length) return [];
  // 今日の完了記録で、調理中の献立の順位を変えない。
  const cookingSlots = slots;
  const maxMinutes = Math.max(...slots.map(slot => (slot.end - slot.start) / 60000));
  const priorProfile = { ...profile, servings, history: profile.history.filter(record => record.date < plan.date) };
  const available = menuItems(catalog, plan, priorProfile, meal, servings)
    .filter(item => item.composition.nutrition)
    .map(item => ({ ...item, minutes: mealRecipeMinutes(item.recipe, servings) }))
    .filter(item => item.minutes + prepAndCleanupMinutes <= maxMinutes);
  const companions = available.filter(item => !item.recipe.meals.length).sort((a, b) => a.minutes - b.minutes);
  const anchors = available.filter(item => item.recipe.meals.includes(meal));
  const candidates: MenuSuggestion[] = [];

  function add(items: Candidate[], minutes: number, next: number) {
    const nutrition = balancedNutrition(items, meal);
    if (nutrition) {
      const fit = fitDishes(items.map(item => item.recipe), cookingSlots, servings);
      if (fit) candidates.push({ ...fit, nutrition, items: items.map(({ recipe, roles }) => ({ recipe, roles })) });
      return; // すでに一食の条件を満たした献立に余分な副菜を足さない。
    }
    if (items.length === 3) return;
    const hasStaple = items.some(item => item.roles.includes('staple'));
    for (let i = next; i < companions.length; i++) {
      const other = companions[i];
      if (minutes + other.minutes > maxMinutes) break;
      if (hasStaple && other.roles.includes('staple')) continue;
      if (items.some(item => item.recipe.mainIngredient === other.recipe.mainIngredient)) continue;
      // 最後の一品を足しても主食量が足りない組み合わせを除く。
      if (items.length === 2 && items[0].composition.amounts.staple + items[1].composition.amounts.staple
        + other.composition.amounts.staple < 40) continue;
      add([...items, other], minutes + other.minutes, i + 1);
    }
  }

  for (const anchor of anchors) add([anchor], anchor.minutes + prepAndCleanupMinutes, 0);
  return candidates.sort((first, second) => first.start - second.start || first.items.length - second.items.length
    || first.minutes - second.minutes || first.nutrition.salt - second.nutrition.salt);
}

function featuredMenus(candidates: readonly MenuSuggestion[]) {
  const remaining = new Map<string, MenuSuggestion>();
  for (const menu of candidates) if (!remaining.has(menu.items[0].recipe.id)) remaining.set(menu.items[0].recipe.id, menu);
  const featured: MenuSuggestion[] = [];
  const used = new Set<string>();
  const tags = (menu: MenuSuggestion) => {
    const main = menu.items[0].recipe;
    const group = ['さば', 'ツナ', 'しらす'].includes(main.mainIngredient) ? '魚' : main.mainIngredient;
    const vegetables = menu.items.flatMap(item => item.recipe.ingredients
      .filter(([name, amount, unit]) => mealFoods[name]?.[8] === 'side' && unit === 'g' && amount && amount >= 100)
      .map(([name]) => name.replace('千切り', '').replace(/^(ミニトマト|カットトマト缶)$/, 'トマト')));
    return [group, main.flavor, ...new Set(vegetables), ...menu.items.slice(1).map(item => item.recipe.id)];
  };
  while (remaining.size && featured.length < 3) {
    let best: MenuSuggestion | undefined;
    let overlap = Infinity;
    for (const menu of remaining.values()) {
      if (best && menu.start > best.start) break;
      const penalty = tags(menu).filter(tag => used.has(tag)).length;
      if (penalty < overlap) {
        best = menu;
        overlap = penalty;
        if (!penalty) break;
      }
    }
    if (!best) break;
    featured.push(best);
    remaining.delete(best.items[0].recipe.id);
    for (const tag of tags(best)) used.add(tag);
  }
  return featured;
}

export function suggestMenus(catalog: readonly Recipe[], plan: MealPlan, profile: RecipeProfile, meal: Meal, servings: RecipeServings) {
  return featuredMenus(mealMenuCandidates(catalog, plan, profile, meal, servings));
}

export function menuKey(menu: MenuSuggestion): string {
  return menu.items.map(item => item.recipe.id).join('/');
}

export function mealMenuReplacements(candidates: readonly MenuSuggestion[], menu: MenuSuggestion, removeId: string) {
  const removedIndex = menu.items.findIndex(item => item.recipe.id === removeId);
  if (removedIndex < 0) return [];
  const retainedIds = new Set(menu.items.filter(({ recipe }) => recipe.id !== removeId).map(({ recipe }) => recipe.id));
  const byReplacement = new Map<string, { recipe: Recipe; menu: MenuSuggestion; retained: number }>();
  for (const candidate of candidates) {
    if (candidate.start !== menu.start || candidate.items.some(item => item.recipe.id === removeId)) continue;
    for (const [index, { recipe }] of candidate.items.entries()) {
      if ((index === 0) !== (removedIndex === 0) || retainedIds.has(recipe.id)) continue;
      const retained = candidate.items.filter(item => retainedIds.has(item.recipe.id)).length;
      const previous = byReplacement.get(recipe.id);
      if (!previous || retained > previous.retained) byReplacement.set(recipe.id, { recipe, menu: candidate, retained });
    }
  }
  return [...byReplacement.values()].sort((first, second) => second.retained - first.retained
    || first.menu.start - second.menu.start || first.menu.minutes - second.menu.minutes).slice(0, 4);
}

export function selectMealMenus(catalog: readonly Recipe[], plan: MealPlan, profile: RecipeProfile, servings: RecipeServings, selected?: Meal) {
  const meals = selected ? [selected] : plan.windows.map(window => window.meal);
  for (const meal of meals) {
    const candidates = mealMenuCandidates(catalog, plan, profile, meal, servings);
    if (candidates.length) return { meal, candidates, suggestions: featuredMenus(candidates) };
  }
  return { meal: selected ?? plan.windows[0]?.meal ?? plan.currentMeal, candidates: [], suggestions: [] };
}
