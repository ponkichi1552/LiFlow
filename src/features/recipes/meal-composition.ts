import { approximateFoods } from './meal-foods-household.ts';
import type { Recipe } from './catalog.ts';
import { mealFoods, type Food } from './meal-foods.ts';

const servingSize = { staple: 40, main: 6, side: 70 } as const;
export type MealRole = keyof typeof servingSize;
export type MealGroup = MealRole | 'fruit' | 'dairy';
export const mealRoleLabels: Record<MealRole, string> = { staple: '主食', main: '主菜', side: '副菜' };
export const mealRoles: readonly MealRole[] = ['staple', 'main', 'side'];

const nutrientKeys = ['kcal', 'protein', 'fat', 'carbohydrate', 'fiber', 'salt', 'calcium'] as const;
type Nutrient = typeof nutrientKeys[number];
export type MealNutrition = Record<Nutrient, number> & { partialFiber?: true };
type GroupAmounts = Record<MealGroup, number>;
export type RecipeComposition = { amounts: GroupAmounts; nutrition?: MealNutrition };

const groupKeys: readonly MealGroup[] = [...mealRoles, 'fruit', 'dairy'];
const emptyAmounts = (): GroupAmounts => ({ staple: 0, main: 0, side: 0, fruit: 0, dairy: 0 });
const emptyNutrition = (): MealNutrition => ({ kcal: 0, protein: 0, fat: 0, carbohydrate: 0, fiber: 0, salt: 0, calcium: 0 });

// レシピに記載した単位に対する、一般的な可食量の目安。gで指定した材料は換算しない。
const servingWeights: Readonly<Record<string, readonly [unit: string, grams: number] | undefined>> = {
  卵: ['個', 50], 玉ねぎ: ['個', 180], じゃがいも: ['個', 120], にんにく: ['かけ', 5],
  焼きのり: ['枚', 3], バナナ: ['本', 90], 青じそ: ['枚', 0.7], 食パン: ['枚', 60], ミニトマト: ['個', 15],
};
const teaspoonWeights: Readonly<Record<string, number | undefined>> = {
  水: 5, 牛乳: 5.15, しょうゆ: 6, みりん: 6, 砂糖: 3, 酒: 5, 油: 4, ごま油: 4, オリーブ油: 4,
  白いりごま: 3, 白すりごま: 2, パン粉: 1, ケチャップ: 5, ウスターソース: 6,
  豆板醤: 6, みそ: 6, 片栗粉: 3, カレー粉: 2,
};

function ingredientGrams(name: string, amount: number, unit: string) {
  if (unit === 'g') return amount;
  if (unit === 'ml') {
    if (name === '牛乳') return amount * 1.03;
    if (name === '水' || name === 'かつおだし（食塩不使用）' || name === '中華だし（食塩不使用）') return amount;
  }
  const teaspoon = teaspoonWeights[name];
  if (teaspoon && (unit === '小さじ' || unit === '大さじ')) return amount * teaspoon * (unit === '大さじ' ? 3 : 1);
  const item = servingWeights[name];
  if (item?.[0] === unit) return amount * item[1];
}

export function rolesForAmounts(amounts: GroupAmounts) {
  return mealRoles.filter(role => amounts[role] >= servingSize[role]);
}

// 文科省「日本食品標準成分表（八訂）増補2023年」調理による重量変化率表。
// 別ゆでし、ゆで汁を使わないレシピだけ、乾麺の重さを湯切り後の重さに換算する。
const drainedByDryCode: Readonly<Record<string, readonly [number, Food] | undefined>> = {
  '01041': [2.4, ['01042', 117, 3.1, 0.5, 25.8, 0.7, 0.5, 7, 'staple']],
  '01043': [2.7, ['01044', 114, 3.5, 0.4, 25.8, 0.9, 0.2, 6, 'staple']],
  '01129': [2.6, ['01130', 113, 4.8, 0.7, 22.1, 1.5, 0.1, 12, 'staple']],
};

// Purchased weights only. MEXT 11285 / 11286 / 10281 and USDA SR28 NDB 10088 / 05075.
// Explicit edible weights and shelled ingredients keep their full amount.
const edibleShare: Readonly<Record<string, number | undefined>> = {
  '鶏手羽先（骨付き）': 0.60, '鶏手羽元（骨付き）': 0.70, 'あさり（砂抜き済み・殻付き）': 0.30,
  '豚スペアリブ（骨付き）': 0.70, '骨付き鶏もも肉（皮付き・脚全体）': 0.73,
};

// 表示上の用途・切り方だけが違う材料に限定する。乾燥・加熱後重量などの区別は残す。
const foodAliases: Readonly<Record<string, string | undefined>> = {
  'フランクフルトソーセージ（加熱済み）': 'フランクフルトソーセージ',
  '牛フランク肉（巻けるように開いたもの）': '牛薄切りかたまり肉（フランク）',
  'するめ（そのまま食べられるもの）': 'するめ',
  'ほたて（加熱用・むき身の重量）': 'ほたて（加熱用）',
  '長ねぎ（煮込み用）': '長ねぎ', '長ねぎ（薬味用）': '長ねぎ',
  '酒（みそ用）': '酒', '酒（煮魚用）': '酒',
  '片栗粉（下味用）': '片栗粉', '片栗粉（衣用）': '片栗粉',
  '砂糖（しいたけ用）': '砂糖', '砂糖（卵用）': '砂糖',
  '砂糖（酢飯用）': '砂糖', '砂糖（れんこん用）': '砂糖',
  '砂糖（下煮用）': '砂糖', '砂糖（たれ用）': '砂糖',
  'しょうゆ（しいたけ用）': 'しょうゆ', 'しょうゆ（卵用）': 'しょうゆ',
  'バター（具用）': 'バター', 'バター（ソース用）': 'バター',
  'ごま油（肉だね用）': 'ごま油', 'ごま油（仕上げ用）': 'ごま油',
};

// Ingredients are immutable two-serving quantities. Portion and date changes only affect scheduling.
const compositionByRecipe = new WeakMap<Recipe, RecipeComposition>();

export function recipeComposition(recipe: Recipe): RecipeComposition {
  const cached = compositionByRecipe.get(recipe);
  if (cached) return cached;
  const result = calculateComposition(recipe);

  compositionByRecipe.set(recipe, result);
  return result;
}

export function recipeDetailNutrition(recipe: Recipe) {
  if (!recipe.nutritionUnavailable) return recipeComposition(recipe).nutrition;
  if (!recipe.estimatedIntake) return undefined;
  return calculateComposition(recipe, recipe.estimatedIntake).nutrition;
}

function calculateComposition(recipe: Recipe, intake?: Recipe['estimatedIntake']): RecipeComposition {
  const amounts = emptyAmounts();
  const nutrition = emptyNutrition();
  let complete = !recipe.nutritionUnavailable || !!intake;
  for (const [name, amount, unit] of recipe.ingredients) {
    if (name === '水' || /^水（[^（）]+用）$/u.test(name)) continue;
    const foodName = foodAliases[name] ?? name;
    const supplied = amount === null ? undefined : ingredientGrams(foodName, amount, unit);
    const fraction = recipe.consumedFraction?.[name] ?? 1;
    if (!(fraction > 0 && fraction <= 1)) return { amounts };
    const grams = intake?.[name] ?? (supplied === undefined ? undefined : supplied * fraction);
    if (intake && (supplied === undefined || grams === undefined || grams > supplied)) return { amounts };
    const food = mealFoods[foodName] ?? (intake ? approximateFoods[foodName] : undefined);
    if (!food || grams === undefined || !Number.isFinite(grams) || grams <= 0) {
      complete = false;
      continue;
    }
    const cooked = recipe.drainedNoodles ? drainedByDryCode[food[0]] : undefined;
    const [, kcal, protein, fat, carbohydrate, fiber, salt, calcium, group] = cooked?.[1] ?? food;
    // レシピは2人分。人数を変えても1食当たりの分量は等倍になる。
    const edibleGrams = grams * (edibleShare[foodName] ?? 1);
    const factor = edibleGrams * (cooked?.[0] ?? 1) / 200;
    nutrition.kcal += kcal * factor;
    nutrition.protein += protein * factor;
    nutrition.fat += fat * factor;
    nutrition.carbohydrate += carbohydrate * factor;
    nutrition.salt += salt * factor;
    nutrition.calcium += calcium * factor;
    // 食物繊維は下限だけで判定する。未測定の材料は加算せず、判明分と明示する。
    if (fiber === null) nutrition.partialFiber = true;
    else nutrition.fiber += fiber * factor;
    if (group === 'staple') amounts.staple += carbohydrate * factor;
    if (group === 'main') amounts.main += protein * factor;
    if (group === 'side' || group === 'fruit') amounts[group] += edibleGrams / 2;
    if (group === 'dairy') amounts.dairy += calcium * factor;
  }
  return { amounts, nutrition: complete ? nutrition : undefined };
}

export function recipeMealRoles(recipe: Recipe): MealRole[] {
  return rolesForAmounts(recipeComposition(recipe).amounts);
}

export function combineRecipeCompositions(compositions: readonly RecipeComposition[]): RecipeComposition {
  const amounts = emptyAmounts();
  const nutrition = emptyNutrition();
  let complete = true;
  for (const dish of compositions) {
    for (const key of groupKeys) amounts[key] += dish.amounts[key];
    const values = dish.nutrition;
    if (values) {
      for (const key of nutrientKeys) nutrition[key] += values[key];
      if (values.partialFiber) nutrition.partialFiber = true;
    } else complete = false;
  }
  return { amounts, nutrition: complete ? nutrition : undefined };
}
