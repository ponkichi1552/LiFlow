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

// Called in short idle slices while browsing the catalog. Selection also works before any slice has run.
export function prepareMenuIngredients(catalog: readonly Recipe[], from: number, count: number) {
  const end = Math.min(catalog.length, from + count);
  for (let i = from; i < end; i++) if (!catalog[i].nutritionUnavailable) recipeComposition(catalog[i]);
  return end;
}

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

// Snacks are searchable and recordable, but should never fill a meal role.
function fitsMeal(recipe: Recipe, meal: Meal, servings: RecipeServings) {
  return recipe.category !== 'おやつ' && recipe.maxServings >= servings && (!recipe.meals.length || recipe.meals.includes(meal));
}

function menuItems(catalog: readonly Recipe[], plan: MealPlan, profile: RecipeProfile, meal: Meal, servings: RecipeServings): Candidate[] {
  const ordered = new Set(rankRecipes(catalog, plan, profile, meal));
  for (const recipe of catalog) if (!recipe.meals.length) ordered.add(recipe);
  return [...ordered]
    .filter(recipe => fitsMeal(recipe, meal, servings))
    .map(recipe => {
      const composition = recipeComposition(recipe);
      return { recipe, composition, roles: rolesForAmounts(composition.amounts) };
    });
}

export function suggestMealSide(catalog: readonly Recipe[], recipe: Recipe, plan: MealPlan, profile: RecipeProfile, meal: Meal, servings: RecipeServings): Pairing | undefined {
  const slots = plan.windows.find(window => window.meal === meal)?.slots;
  if (!slots?.length || recipe.category === 'おやつ') return;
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

const breakfastTargets = { minKcal: 300, maxKcal: 750, protein: 12, fiber: 3, salt: 2 };
const otherTargets = { minKcal: 400, maxKcal: 850, protein: 15, fiber: 4, salt: 2.5 };

function balancedNutrition(items: readonly Pick<Candidate, 'composition'>[], meal: Meal): MealNutrition | undefined {
  return balancedComposition(items.length === 1 ? items[0].composition : combineRecipeCompositions(items.map(item => item.composition)), meal);
}

function balancedComposition({ amounts, nutrition }: RecipeComposition, meal: Meal): MealNutrition | undefined {
  if (!nutrition) return;
  const breakfast = meal === 'breakfast';
  // 候補の選別に使う一般成人の一食の目安。個人の摂取基準としては扱わない。
  const target = breakfast ? breakfastTargets : otherTargets;
  if (nutrition.kcal < target.minKcal || nutrition.kcal > target.maxKcal || nutrition.protein < target.protein
    || nutrition.fiber < target.fiber || nutrition.salt > target.salt) return;
  const hasProduce = amounts.side >= 70 || (breakfast && amounts.fruit >= 80 && amounts.dairy >= 100);
  const hasMain = amounts.main >= 6 || (breakfast && amounts.dairy >= 100);
  if (amounts.staple >= 40 && hasProduce && hasMain) return nutrition;
}

// Recheck the whole meal, including any variations already selected for the other dishes.
export function applyMenuVersions(menu: MenuSuggestion, selected: readonly Recipe[], plan: MealPlan, meal: Meal, servings: RecipeServings): MenuSuggestion | undefined {
  if (!selected.length) return menu;
  const dishes = menu.items.map(({ recipe }) => selected.find(choice => choice.baseId === recipe.id) ?? recipe);
  return refitMenu(menu, dishes, plan, meal, servings);
}

function refitMenu(menu: MenuSuggestion, dishes: Recipe[], plan: MealPlan, meal: Meal, servings: RecipeServings) {
  const slots = plan.windows.find(window => window.meal === meal)?.slots;
  if (!slots) return;
  const fit = fitDishes(dishes, slots, servings);
  if (!fit || fit.start !== menu.start) return;
  const items = dishes.map(recipe => {
    const composition = recipeComposition(recipe);
    return { recipe, composition, roles: rolesForAmounts(composition.amounts) };
  });
  const nutrition = balancedNutrition(items, meal);
  if (nutrition) return { ...fit, nutrition, items: items.map(({ recipe, roles }) => ({ recipe, roles })) };
}

export function menuVersions(menu: MenuSuggestion, plan: MealPlan, meal: Meal, servings: RecipeServings, index = 0) {
  const current = menu.items[index].recipe;
  return versionsFor(current).flatMap(recipe => {
    if (recipe.id === current.id) return [menu];
    const dishes = menu.items.map((item, i) => i === index ? recipe : item.recipe);
    const updated = refitMenu(menu, dishes, plan, meal, servings);
    return updated ? [updated] : [];
  });
}

type Dish = {
  recipe: Recipe;
  earliest: number; minutes: number; order: number; composition: RecipeComposition & { nutrition: MealNutrition };
  quickestPair?: Dish; tags?: string[]; checked?: { capacity: number; result?: MenuSuggestion };
};
type DishRange = {
  first: Dish; children?: [DishRange, DishRange]; count: number; order: number;
  ingredient?: string; allStaple: boolean; minutes: number; salt: number; minKcal: number; maxKcal: number;
  protein: number; fiber: number; staple: number; main: number; side: number; fruit: number; dairy: number;
};

// 栄養や所要時間が近い料理をまとめる。上限・下限は枝を除くためだけに使う。
function dishRange(dishes: Dish[], from = 0, to = dishes.length): DishRange {
  const first = dishes[from];
  if (to - from === 1) {
    const { nutrition, amounts } = first.composition;
    return { first, count: 1, order: first.order, ingredient: first.recipe.mainIngredient, allStaple: amounts.staple >= 40,
      minutes: first.minutes, minKcal: nutrition.kcal, maxKcal: nutrition.kcal, salt: nutrition.salt,
      protein: nutrition.protein, fiber: nutrition.fiber, ...amounts };
  }
  const middle = (from + to) >>> 1;
  const a = dishRange(dishes, from, middle);
  const b = dishRange(dishes, middle, to);
  return { first, children: [a, b], count: to - from, order: Math.min(a.order, b.order),
    ingredient: a.ingredient === b.ingredient ? a.ingredient : undefined,
    allStaple: a.allStaple && b.allStaple, minutes: Math.min(a.minutes, b.minutes), salt: Math.min(a.salt, b.salt),
    minKcal: Math.min(a.minKcal, b.minKcal), maxKcal: Math.max(a.maxKcal, b.maxKcal),
    protein: Math.max(a.protein, b.protein), fiber: Math.max(a.fiber, b.fiber),
    staple: Math.max(a.staple, b.staple), main: Math.max(a.main, b.main), side: Math.max(a.side, b.side),
    fruit: Math.max(a.fruit, b.fruit), dairy: Math.max(a.dairy, b.dairy) };
}

function compareMenus(first: MenuSuggestion, second: MenuSuggestion) {
  return first.start - second.start || first.items.length - second.items.length
    || first.minutes - second.minutes || first.nutrition.salt - second.nutrition.salt;
}

function menuItem({ recipe, composition }: Dish): MenuItem {
  return { recipe, roles: rolesForAmounts(composition.amounts) };
}

function menuFor(dishes: Dish[], slots: readonly MealSpan[], meal: Meal, servings: RecipeServings) {
  const nutrition = balancedNutrition(dishes, meal);
  if (!nutrition) return;
  const fit = fitDishes(dishes.map(item => item.recipe), slots, servings);
  if (fit) return { ...fit, nutrition, items: dishes.map(menuItem) };
}

// 表示用には各主料理の先頭の献立だけが必要。全品を対象に、最短時間でも入らない、
// 栄養が届かない、またはすでに見つけた案に勝てない枝をまとめて除外する。
function bestMenu(anchor: Dish, pool: MenuPool, slots: readonly MealSpan[], meal: Meal, servings: RecipeServings,
  maxMinutes: number, accept?: (menu: MenuSuggestion) => boolean) {
  const { nutrition, amounts } = anchor.composition;
  const breakfast = meal === 'breakfast';
  const target = breakfast ? breakfastTargets : otherTargets;
  let best: MenuSuggestion | undefined;
  let firstOrder = Infinity, secondOrder = Infinity;
  let limit = maxMinutes;
  function search(a: DishRange, b?: DishRange) {
    const minutes = prepAndCleanupMinutes + anchor.minutes + a.minutes + (b?.minutes ?? 0);
    if (minutes > limit || a.ingredient === anchor.recipe.mainIngredient || b?.ingredient === anchor.recipe.mainIngredient
      || (b && a.ingredient !== undefined && a.ingredient === b.ingredient)
      || (a.allStaple && b?.allStaple) || (amounts.staple >= 40 && (a.allStaple || b?.allStaple))) return;
    // 献立の料理順で合計し、同点なら従来の嗜好順を保つ。
    const salt = b && b.order < a.order ? nutrition.salt + b.salt + a.salt : nutrition.salt + a.salt + (b?.salt ?? 0);
    if (best && minutes === best.minutes) {
      const first = b ? Math.min(a.order, b.order) : a.order;
      const second = b ? Math.max(a.order, b.order) : 0;
      if (salt > best.nutrition.salt || (salt === best.nutrition.salt
        && (first > firstOrder || (first === firstOrder && second >= secondOrder)))) return;
    }
    const dairy = breakfast && amounts.dairy + a.dairy + (b?.dairy ?? 0) >= 100;
    if (amounts.staple + a.staple + (b?.staple ?? 0) < 40
      || (amounts.main + a.main + (b?.main ?? 0) < 6 && !dairy)
      || (amounts.side + a.side + (b?.side ?? 0) < 70 && !(dairy && amounts.fruit + a.fruit + (b?.fruit ?? 0) >= 80))
      || salt > target.salt
      || nutrition.kcal + a.minKcal + (b?.minKcal ?? 0) > target.maxKcal
      || nutrition.kcal + a.maxKcal + (b?.maxKcal ?? 0) < target.minKcal
      || nutrition.protein + a.protein + (b?.protein ?? 0) < target.protein
      || nutrition.fiber + a.fiber + (b?.fiber ?? 0) < target.fiber) return;

    if (a.children && a === b) {
      const [left, right] = a.children;
      search(left, left);
      search(left, right);
      search(right, right);
    } else if (a.children && a.count >= (b?.count ?? 0)) {
      for (const child of a.children) search(child, b);
    } else if (b?.children) {
      for (const child of b.children) search(a, child);
    } else {
      const [first, second] = b && b.first.order < a.first.order ? [b.first, a.first] : [a.first, b?.first];
      if (accept && second && balancedNutrition([anchor, first], meal)) return;
      const candidate = menuFor(second ? [anchor, first, second] : [anchor, first], slots, meal, servings);
      if (!candidate || (accept && !accept(candidate))) return;
      best = candidate;
      firstOrder = first.order;
      secondOrder = second?.order ?? 0;
      limit = candidate.minutes;
    }
  }
  const other = anchor.quickestPair;
  if (other && anchor.minutes + other.minutes + prepAndCleanupMinutes <= limit) {
    if (other.recipe.mainIngredient !== anchor.recipe.mainIngredient && !(amounts.staple >= 40 && other.composition.amounts.staple >= 40)) {
      best = menuFor([anchor, other], slots, meal, servings);
      if (best && accept && !accept(best)) best = undefined;
    }
    if (!best) search(companionTree(pool));
  }
  // 2品が入れば、それより早い枠に入る3品だけを探せばよい。
  if (best) {
    if (accept) return best;
    limit = 0;
    for (const slot of slots) if (slot.start < best.start) limit = Math.max(limit, (slot.end - slot.start) / 60000);
  }
  if (anchor.minutes + 2 * pool.companions[0].minutes + prepAndCleanupMinutes <= limit) {
    const tree = companionTree(pool);
    search(tree, tree);
  }
  return best;
}

type MenuPool = {
  singles: Dish[]; partial: Dish[]; companions: Dish[];
  tree?: DishRange; stapleCount: number; maxPartialStaple: number;
};

// The ranking array changes with the catalog, date, meal, preferences, history or servings.
// Calendar slots change independently. Recheck start times when a selected slot changes.
const pools = new WeakMap<readonly Recipe[], MenuPool>();

function menuPool(ranked: readonly Recipe[], meal: Meal, servings: RecipeServings): MenuPool {
  const cached = pools.get(ranked);
  if (cached) return cached;
  const pool: MenuPool = { singles: [], partial: [], companions: [], stapleCount: 0, maxPartialStaple: 0 };
  const target = meal === 'breakfast' ? breakfastTargets : otherTargets;
  let maxPartialStaple = 0, maxSideWithStaple = 0;
  let quickest: Dish | undefined, staple: Dish | undefined;
  const earlier = (a: Dish, b: Dish) => a.minutes < b.minutes
    || (a.minutes === b.minutes && a.composition.nutrition.salt < b.composition.nutrition.salt);
  for (let order = 0; order < ranked.length; order++) {
    const recipe = ranked[order];
    if (recipe.nutritionUnavailable || !fitsMeal(recipe, meal, servings)) continue;
    const composition = recipeComposition(recipe);
    const { nutrition, amounts } = composition;
    if (!nutrition || nutrition.kcal > target.maxKcal || nutrition.salt > target.salt) continue;
    const minutes = mealRecipeMinutes(recipe, servings);
    const dish: Dish = { recipe, composition: { amounts, nutrition }, minutes, order, earliest: minutes };
    if (!recipe.meals.length) {
      pool.companions.push(dish);
      if (!quickest || earlier(dish, quickest)) quickest = dish;
      if (amounts.staple >= 40) {
        pool.stapleCount++;
        if (!staple || earlier(dish, staple)) staple = dish;
        maxSideWithStaple = Math.max(maxSideWithStaple, amounts.side);
      } else maxPartialStaple = Math.max(maxPartialStaple, amounts.staple);
    } else if (balancedComposition(composition, meal)) pool.singles.push(dish);
    else pool.partial.push(dish);
  }
  pool.maxPartialStaple = maxPartialStaple;
  pool.companions.sort((a, b) => a.minutes - b.minutes);
  for (let i = 0; i < pool.companions.length; i++) pool.companions[i].order = i;
  // Count fractional staple contributions from both possible companions before requiring a full serving.
  for (const dish of pool.partial) {
    const amounts = dish.composition.amounts;
    if (amounts.staple + maxPartialStaple >= 40) dish.quickestPair = quickest;
    else if (meal === 'breakfast' || amounts.side + maxSideWithStaple >= 70) dish.quickestPair = staple;
    const required = amounts.staple + maxPartialStaple + maxPartialStaple < 40 ? staple : quickest;
    const tripleTime = (required?.minutes ?? Infinity) + (quickest?.minutes ?? Infinity);
    dish.earliest += Math.min(dish.quickestPair?.minutes ?? Infinity, tripleTime);
  }
  pool.singles.sort((a, b) => a.minutes - b.minutes || a.composition.nutrition.salt - b.composition.nutrition.salt);
  pool.partial.sort((a, b) => a.earliest - b.earliest);
  pools.set(ranked, pool);
  return pool;
}

function companionTree(pool: MenuPool) {
  if (!pool.tree) {
    const sorted = [...pool.companions].sort((a, b) => {
      if (a.recipe.mainIngredient !== b.recipe.mainIngredient) return a.recipe.mainIngredient < b.recipe.mainIngredient ? -1 : 1;
      return a.minutes - b.minutes || a.composition.nutrition.salt - b.composition.nutrition.salt
        || a.composition.nutrition.kcal - b.composition.nutrition.kcal;
    });
    pool.tree = dishRange(sorted);
  }
  return pool.tree;
}

function ingredientGroup(recipe: Recipe) {
  return ['さば', 'ツナ', 'しらす'].includes(recipe.mainIngredient) ? '魚' : recipe.mainIngredient;
}

function menuTags(items: readonly { recipe: Recipe }[]) {
  const main = items[0].recipe;
  const vegetables = new Set<string>();
  for (const item of items) {
    for (const [name, amount, unit] of item.recipe.ingredients) {
      if (mealFoods[name]?.[8] === 'side' && unit === 'g' && amount && amount >= 100) {
        vegetables.add(name.replace('千切り', '').replace(/^(ミニトマト|カットトマト缶)$/, 'トマト'));
      }
    }
  }
  return [ingredientGroup(main), main.flavor, ...vegetables, ...items.slice(1).map(item => item.recipe.id)];
}

function largeMenus(pool: MenuPool, slots: readonly MealSpan[], meal: Meal, servings: RecipeServings, maxMinutes: number) {
  const { singles, partial, companions } = pool;
  const evaluated = new Map<Dish, MenuSuggestion | undefined>();
  const featured: MenuSuggestion[] = [];
  const used = new Set<string>();
  const selected = new Set<Dish>();
  const candidates = new Map<string, MenuSuggestion>();
  const available = maxMinutes - prepAndCleanupMinutes;

  function evaluate(dish: Dish) {
    if (evaluated.has(dish)) return evaluated.get(dish);
    // 一つの空き枠で最短の2品が判明していれば、枠が伸びても順位は変わらない。
    // 短くなった枠では、前回の3品が入らない場合も含めて再確認する。
    const checked = slots.length === 1 ? dish.checked : undefined;
    const previous = checked?.result;
    if (previous && previous.minutes <= maxMinutes && (previous.items.length === 2 || maxMinutes <= checked!.capacity)) {
      return { ...previous, start: slots[0].start };
    }
    if (checked && !previous && maxMinutes <= checked.capacity) return;
    const menu = bestMenu(dish, pool, slots, meal, servings, maxMinutes);
    if (slots.length === 1) dish.checked = { capacity: maxMinutes, result: menu };
    evaluated.set(dish, menu);
    return menu;
  }

  function mainOverlap(dish: Dish) {
    if (!used.size) return 0;
    const tags = dish.tags ?? (dish.tags = menuTags([dish]));
    let count = 0;
    for (let i = 0; i < tags.length; i++) if (used.has(tags[i])) count++;
    return count;
  }

  // 単品から選び、開始枠・食材の重複・品数・時間で上位に入れる場合だけ副菜を探す。
  while (featured.length < 3) {
    let bestDish: Dish | undefined;
    let penalty = Infinity;
    let start = Infinity;
    for (let i = 0; i < singles.length; i++) {
      const dish = singles[i];
      if (dish.minutes > available) break;
      if (selected.has(dish)) continue;
      const slot = slots.length === 1 ? slots[0] : cookingSlot(slots, dish.minutes + prepAndCleanupMinutes)!;
      if (slot.start > start) break;
      const overlap = mainOverlap(dish);
      if (overlap >= penalty) continue;
      bestDish = dish;
      start = slot.start;
      penalty = overlap;
      if (!penalty) break;
    }
    let best = bestDish && menuFor([bestDish], slots, meal, servings);
    for (let i = 0; i < partial.length; i++) {
      const dish = partial[i];
      if (dish.earliest > available) break;
      if (selected.has(dish)) continue;
      const minutes = dish.earliest + prepAndCleanupMinutes;
      const earliest = slots.length === 1 ? slots[0].start : cookingSlot(slots, minutes)!.start;
      if (earliest > start) break;
      if (best && earliest === start) {
        if (!penalty && (best.items.length === 1 || (best.items.length === 2 && minutes > best.minutes))) break;
        const overlap = mainOverlap(dish);
        if (overlap > penalty || (overlap === penalty && best.items.length === 1)) continue;
        if (overlap === penalty && best.items.length === 2) {
          const other = dish.quickestPair;
          if (!other) continue;
          const time = dish.minutes + other.minutes + prepAndCleanupMinutes;
          const salt = dish.composition.nutrition.salt + other.composition.nutrition.salt;
          if (time > best.minutes || (time === best.minutes && (salt > best.nutrition.salt
            || (salt === best.nutrition.salt && dish.order > bestDish!.order)))) continue;
        }
      }
      const menu = evaluate(dish);
      if (!menu || menu.start > start) continue;
      const overlap = used.size ? menuTags(menu.items).filter(tag => used.has(tag)).length : 0;
      if (best && menu.start === start && (overlap > penalty || (overlap === penalty
        && (compareMenus(menu, best) || dish.order - bestDish!.order) >= 0))) continue;
      best = menu;
      bestDish = dish;
      start = menu.start;
      penalty = overlap;
    }
    if (!best || !bestDish) break;
    featured.push(best);
    selected.add(bestDish);
    candidates.set(menuKey(best), best);
    for (const tag of menuTags(best.items)) used.add(tag);
  }

  // 一品だけ替える候補を優先する。別の主料理と組み合わせる場合も同じ開始枠を保つ。
  for (const start of new Set(featured.map(menu => menu.start))) {
    let count = 0;
    for (const list of [singles, partial]) {
      for (const dish of list) {
        if (count === 5 || dish.earliest > available) break;
        const menu = list === singles ? menuFor([dish], slots, meal, servings) : evaluate(dish);
        if (menu?.start !== start) continue;
        candidates.set(menuKey(menu), menu);
        count++;
      }
    }
  }
  for (const menu of featured) {
    if (menu.items.length === 1) continue;
    const dishes = menu.items.map(({ recipe }, i) => (i ? companions : partial).find(dish => dish.recipe === recipe)!);
    for (const position of dishes.keys()) {
      let count = 0;
      const retained = dishes.filter((_, i) => i !== position);
      const staple = retained.reduce((total, item) => total + item.composition.amounts.staple, 0);
      const spare = maxMinutes - menu.minutes + dishes[position].minutes;
      for (const other of position ? companions : partial) {
        if (other === dishes[position] || other.minutes > spare || staple + other.composition.amounts.staple < 40) continue;
        if (retained.some(item => item.recipe.mainIngredient === other.recipe.mainIngredient
          || (item.composition.amounts.staple >= 40 && other.composition.amounts.staple >= 40))) continue;
        const changed = dishes.slice();
        changed[position] = other;
        if (changed[2] && changed[2].order < changed[1].order) [changed[1], changed[2]] = [changed[2], changed[1]];
        if (changed[2] && balancedNutrition(changed.slice(0, 2), meal)) continue;
        const result = menuFor(changed, slots, meal, servings);
        if (!result || result.start !== menu.start) continue;
        candidates.set(menuKey(result), result);
        if (++count === 4) break;
      }
      // 主食が一種類しかない場合などは、主料理も替える従来の選択肢を残す。
      if (position && count < 4) {
        const removed = dishes[position];
        const onlyStaple = removed.composition.amounts.staple >= 40 && pool.stapleCount === 1;
        const possible = (dish: Dish) => !onlyStaple
          || dish.composition.amounts.staple + pool.maxPartialStaple + pool.maxPartialStaple >= 40;
        const matches = (result: MenuSuggestion) => result.start === menu.start
          && !result.items.some(item => item.recipe === removed.recipe)
          && result.items.slice(1).some(item => !retained.some(dish => dish.recipe === item.recipe));
        for (const other of partial) {
          if (other.earliest > available) break;
          if (!possible(other)) continue;
          const result = evaluate(other);
          if (!result || !matches(result)) continue;
          candidates.set(menuKey(result), result);
          if (++count === 4) break;
        }
        // 別の主料理の最短案が早い空き枠に入る場合など、同じ枠で成立する次点を探す。
        if (!count) {
          for (const other of partial) {
            if (other.earliest > available) break;
            if (!possible(other) || !evaluate(other)) continue;
            const result = bestMenu(other, pool, slots, meal, servings, maxMinutes, matches);
            if (!result) continue;
            candidates.set(menuKey(result), result);
            break;
          }
        }
      }
    }
  }
  return { suggestions: featured, candidates: [...candidates.values()].sort(compareMenus) };
}

function menusForMeal(catalog: readonly Recipe[], plan: MealPlan, profile: RecipeProfile, meal: Meal, servings: RecipeServings) {
  const slots = plan.windows.find(window => window.meal === meal)?.slots;
  if (!slots?.length) return { suggestions: [], candidates: [] };
  // 今日の完了記録で、調理中の献立の順位を変えない。
  const cookingSlots = slots;
  const maxMinutes = Math.max(...slots.map(slot => (slot.end - slot.start) / 60000));
  if (!Number.isFinite(maxMinutes) || maxMinutes <= prepAndCleanupMinutes) return { suggestions: [], candidates: [] };
  const priorProfile = { ...profile, servings, history: profile.history.filter(record => record.date < plan.date) };
  const ranked = rankRecipes(catalog, plan, priorProfile, meal);
  const pool = menuPool(ranked, meal, servings);
  const combinations = (pool.singles.length + pool.partial.length) * pool.companions.length * (pool.companions.length + 1) / 2;
  if (combinations > 75_000) return largeMenus(pool, slots, meal, servings, maxMinutes);

  // 小さい候補群では従来どおり全候補を嗜好順に列挙する。
  const companions = pool.companions;
  const anchors = [...pool.singles, ...pool.partial].filter(dish => dish.minutes + prepAndCleanupMinutes <= maxMinutes)
    .sort((a, b) => a.order - b.order);
  const candidates: MenuSuggestion[] = [];

  function add(items: Dish[], minutes: number, next: number) {
    const menu = menuFor(items, cookingSlots, meal, servings);
    if (menu) {
      candidates.push(menu);
      return; // すでに一食の条件を満たした献立に余分な副菜を足さない。
    }
    if (items.length === 3) return;
    const hasStaple = items.some(item => item.composition.amounts.staple >= 40);
    for (let i = next; i < companions.length; i++) {
      const other = companions[i];
      if (minutes + other.minutes > maxMinutes) break;
      if (hasStaple && other.composition.amounts.staple >= 40) continue;
      if (items.some(item => item.recipe.mainIngredient === other.recipe.mainIngredient)) continue;
      // 最後の一品を足しても主食量が足りない組み合わせを除く。
      if (items.length === 2 && items[0].composition.amounts.staple + items[1].composition.amounts.staple
        + other.composition.amounts.staple < 40) continue;
      add([...items, other], minutes + other.minutes, i + 1);
    }
  }

  for (const anchor of anchors) add([anchor], anchor.minutes + prepAndCleanupMinutes, 0);
  candidates.sort(compareMenus);
  return { candidates, suggestions: featuredMenus(candidates) };
}

function featuredMenus(candidates: readonly MenuSuggestion[]) {
  const remaining = new Map<string, MenuSuggestion>();
  for (const menu of candidates) if (!remaining.has(menu.items[0].recipe.id)) remaining.set(menu.items[0].recipe.id, menu);
  const featured: MenuSuggestion[] = [];
  const used = new Set<string>();
  while (remaining.size && featured.length < 3) {
    let best: MenuSuggestion | undefined;
    let overlap = Infinity;
    for (const menu of remaining.values()) {
      if (best && menu.start > best.start) break;
      const penalty = menuTags(menu.items).filter(tag => used.has(tag)).length;
      if (penalty < overlap) {
        best = menu;
        overlap = penalty;
        if (!penalty) break;
      }
    }
    if (!best) break;
    featured.push(best);
    remaining.delete(best.items[0].recipe.id);
    for (const tag of menuTags(best.items)) used.add(tag);
  }
  return featured;
}

export function suggestMenus(catalog: readonly Recipe[], plan: MealPlan, profile: RecipeProfile, meal: Meal, servings: RecipeServings) {
  return menusForMeal(catalog, plan, profile, meal, servings).suggestions;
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
    const result = menusForMeal(catalog, plan, profile, meal, servings);
    if (result.candidates.length) return { meal, ...result };
  }
  return { meal: selected ?? plan.windows[0]?.meal ?? plan.currentMeal, candidates: [], suggestions: [] };
}
