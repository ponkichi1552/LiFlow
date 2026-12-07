import type { Recipe } from './catalog.ts';
import { mealFoods } from './meal-foods.ts';

const servingSize = { staple: 40, main: 6, side: 70 } as const;
export type MealRole = keyof typeof servingSize;
export type MealGroup = MealRole | 'fruit' | 'dairy';
export const mealRoleLabels: Record<MealRole, string> = { staple: '主食', main: '主菜', side: '副菜' };
export const mealRoles: readonly MealRole[] = ['staple', 'main', 'side'];

const nutrientKeys = ['kcal', 'protein', 'fat', 'carbohydrate', 'fiber', 'salt', 'calcium'] as const;
type Nutrient = typeof nutrientKeys[number];
export type MealNutrition = Record<Nutrient, number>;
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

export function recipeComposition(recipe: Recipe): RecipeComposition {
  const amounts = emptyAmounts();
  const nutrition = emptyNutrition();
  let complete = true;
  for (const [name, amount, unit] of recipe.ingredients) {
    if (name === '水') continue;
    const grams = amount === null ? undefined : ingredientGrams(name, amount, unit);
    const food = mealFoods[name];
    if (!food || grams === undefined || !Number.isFinite(grams) || grams <= 0) {
      complete = false;
      continue;
    }
    const [, kcal, protein, fat, carbohydrate, fiber, salt, calcium, group] = food;
    // レシピは2人分。人数を変えても1食当たりの分量は等倍になる。
    const factor = grams / 200;
    nutrition.kcal += kcal * factor;
    nutrition.protein += protein * factor;
    nutrition.fat += fat * factor;
    nutrition.carbohydrate += carbohydrate * factor;
    nutrition.salt += salt * factor;
    nutrition.calcium += calcium * factor;
    if (fiber === null) complete = false;
    else nutrition.fiber += fiber * factor;
    if (group === 'staple') amounts.staple += carbohydrate * factor;
    if (group === 'main') amounts.main += protein * factor;
    if (group === 'side' || group === 'fruit') amounts[group] += grams / 2;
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
    if (values) for (const key of nutrientKeys) nutrition[key] += values[key];
    else complete = false;
  }
  return { amounts, nutrition: complete ? nutrition : undefined };
}
