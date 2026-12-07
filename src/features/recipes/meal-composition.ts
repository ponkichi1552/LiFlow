import type { Recipe } from './catalog.ts';

const minimum = { staple: 40, main: 6, side: 70 } as const;
export type MealRole = keyof typeof minimum;
export const mealRoleLabels: Record<MealRole, string> = { staple: '主食', main: '主菜', side: '副菜' };
export const mealRoles = Object.keys(minimum) as MealRole[];

// 日本食品標準成分表（八訂）増補2023年から引用。可食部100g当たり。
// 主食は穀類の炭水化物、主菜は魚・肉・卵・大豆製品のたんぱく質。
const composition: Readonly<Partial<Record<string, { role: 'staple' | 'main'; gramsPer100: number }>>> = {
  ごはん: { role: 'staple', gramsPer100: 37.1 }, // 01088 精白米・めし
  温かいごはん: { role: 'staple', gramsPer100: 37.1 },
  パックごはん: { role: 'staple', gramsPer100: 37.1 }, // 精白米の標準値を使う
  'スパゲッティ（乾）': { role: 'staple', gramsPer100: 73.1 }, // 01063
  豚ロース薄切り: { role: 'main', gramsPer100: 19.3 }, // 11123
  鶏もも肉: { role: 'main', gramsPer100: 16.6 }, // 11221 皮付き
  さば水煮缶: { role: 'main', gramsPer100: 20.9 }, // 10164
  木綿豆腐: { role: 'main', gramsPer100: 7 }, // 04032
  納豆: { role: 'main', gramsPer100: 16.5 }, // 04046
  '卵（殻を除く）': { role: 'main', gramsPer100: 12.2 }, // 12004
};

const vegetables = new Set([
  '小松菜', 'ほうれん草', 'キャベツ', '玉ねぎ', 'にんじん', 'ごぼう', '大根', 'じゃがいも', '長ねぎ', 'ひよこ豆水煮',
]);

export function recipeMealRoles(recipe: Recipe): MealRole[] {
  const amounts: Record<MealRole, number> = { staple: 0, main: 0, side: 0 };
  for (const [name, amount, unit] of recipe.ingredients) {
    // 数量が個・玉・目分量の材料は、可食部の重量を仮定しない。
    if (unit !== 'g' || amount === null) continue;
    const known = composition[name];
    if (known) amounts[known.role] += amount * known.gramsPer100 / 100;
    if (vegetables.has(name)) amounts.side += amount;
  }
  // レシピは2人分。人数変更時は材料も同比率で変わる。
  return mealRoles.filter(role => amounts[role] / 2 >= minimum[role]);
}
