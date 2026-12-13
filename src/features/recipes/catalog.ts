import { householdRecipes } from './catalog-household.ts';
import { breakfastRecipes } from './catalog-breakfast.ts';
import { familyRecipes, tacoRiceVariations } from './catalog-family.ts';
import { soyRecipes } from './catalog-soy.ts';
import { everydayVariations } from './catalog-variations.ts';
import { sideRecipes } from './catalog-sides.ts';

export type RecipeIngredient = readonly [name: string, amount: number | null, unit: string];

export const mealLabels = { breakfast: '朝食', lunch: '昼食', dinner: '夕食' } as const;
export type Meal = keyof typeof mealLabels;
export function isMeal(value: unknown): value is Meal {
  return typeof value === 'string' && Object.hasOwn(mealLabels, value);
}

export const recipeDifficulties = ['かんたん', 'ふつう'] as const;

export type Recipe = {
  id: string;
  title: string;
  baseId?: string;
  variation?: string;
  searchAliases?: readonly string[];
  changeNote?: string;
  category: string;
  flavor: string;
  mainIngredient: string;
  meals: readonly Meal[];
  difficulty: typeof recipeDifficulties[number];
  minutes: number;
  maxServings: 2 | 4;
  menuOnly?: true;
  menuPrepNote?: string;
  largePortionNote?: string;
  portionMinutes?: readonly [one: number, two: number, three: number, four: number];
  ingredients: readonly RecipeIngredient[];
  // 鍋に張る油。生地や炒め用を先に取り分ける場合は別途用意する。
  fryingOil?: string;
  extraCookingOil?: true;
  // 分量が鍋に入れる量でなく、料理に残る油の推定量の場合。
  absorbedOil?: string;
  steps: readonly string[];
  prepAhead?: boolean;
  stepQuantitiesForTwo?: true;
  // 調理油やゆで汁など、摂取量を算出できないときは栄養を表示・提案に使わない。
  nutritionUnavailable?: true;
  // Detail only. Values override purchased quantities with grams consumed by two people.
  estimatedIntake?: Readonly<Record<string, number | undefined>>;
  // 漬けだれなど、調理に使う量のうち食べる割合が分かる材料だけ指定する。
  consumedFraction?: Readonly<Record<string, number | undefined>>;
  drainedNoodles?: true;
};

export const recipes: readonly Recipe[] = [
  {
    id: 'ginger-pork', title: '豚のしょうが焼き', category: '主菜', flavor: 'しょうゆ', difficulty: 'かんたん',
    mainIngredient: '豚肉', meals: ['lunch', 'dinner'],
    minutes: 20, maxServings: 4,
    ingredients: [['豚ロース薄切り', 200, 'g'], ['しょうが', 5, 'g'], ['しょうゆ', 1, '大さじ'], ['みりん', 1, '大さじ'], ['油', 3, '小さじ']],
    steps: ['豚肉の脂身と赤身の境に切り込みを入れる。すりおろしたしょうがにしょうゆとみりんを混ぜる。', 'フライパンに油を中火で熱し、豚肉を重ねずに広げる。両面を焼き、中心まで火を通す。', 'たれを回し入れ、豚肉を返しながら煮絡める。肉に照りが出たら火を止める。'],
  },
  {
    id: 'chicken-teriyaki', title: '鶏ももの照り焼き', category: '主菜', flavor: 'しょうゆ', difficulty: 'ふつう',
    mainIngredient: '鶏肉', meals: ['lunch', 'dinner'],
    minutes: 25, maxServings: 4,
    ingredients: [['鶏もも肉', 300, 'g'], ['しょうゆ', 1.5, '大さじ'], ['みりん', 1.5, '大さじ'], ['砂糖', 2, '小さじ']],
    steps: ['しょうゆ・みりん・砂糖を混ぜる。鶏肉は厚い部分を開き、厚さをそろえる。', '皮を下にして中火で約3分焼く。焼き色がついたら裏返し、ふたをして弱めの中火で4〜5分焼く。厚みに応じて加熱を延ばし、中心が75℃に達してから1分以上加熱する。', '余分な脂を拭き、たれを加える。とろみがついたら皮にもたれをからめる。'],
  },
  {
    id: 'mackerel-tomato', title: 'さば缶のトマト煮', category: '主菜', flavor: 'トマト', difficulty: 'かんたん',
    mainIngredient: 'さば', meals: ['lunch', 'dinner'],
    minutes: 20, maxServings: 4, prepAhead: true,
    ingredients: [['さば水煮缶（水気を切った身）', 190, 'g'], ['カットトマト缶', 240, 'g'], ['玉ねぎ', 0.5, '個'], ['にんにく', 1, 'かけ'], ['オリーブ油', 2, '小さじ']],
    steps: ['玉ねぎを薄切り、にんにくをみじん切りにする。フライパンにオリーブ油を入れ、玉ねぎとにんにくを中火で炒め、玉ねぎがしんなりするまで火を通す。', 'トマトと汁を切ったさばを加えて身を大きめにほぐす。中火で煮立て、ふたをせず、軽く煮立つ火加減で8分ほど煮る。ときどき混ぜ、全体が温まり汁気が少し減ったら火を止める。', '作り置きする分は浅い容器に小分けし、早めに冷蔵する。'],
  },
  {
    id: 'tuna-rice', title: 'ツナと卵のチャーハン', category: 'ごはんもの', flavor: 'しょうゆ', difficulty: 'かんたん',
    mainIngredient: 'ツナ', meals: ['lunch', 'dinner'],
    minutes: 15, maxServings: 2,
    ingredients: [['ごはん', 400, 'g'], ['ツナ缶（水煮）', 70, 'g'], ['卵', 2, '個'], ['長ねぎ', 40, 'g'], ['油', 2, '小さじ'], ['しょうゆ', 2, '小さじ']],
    steps: ['長ねぎを刻む。冷たいごはんは先に温める。', 'フライパンに油を入れて中火で熱し、溶き卵を流し入れる。すぐにごはんを加え、強火でほぐしながら、ごはんの粒がばらけるまで炒める。', 'ごはんを端に寄せ、空いたところでツナを汁ごと長ねぎと炒める。汁気が飛んだら全体を混ぜ、卵に火が通ったら鍋肌からしょうゆを回し入れる。'],
  },
  {
    id: 'cabbage-pasta', title: 'キャベツとツナのパスタ', category: '麺', flavor: '塩・オイル', difficulty: 'かんたん',
    mainIngredient: 'ツナ', meals: ['lunch', 'dinner'],
    minutes: 20, maxServings: 2,
    ingredients: [['スパゲッティ（乾）', 160, 'g'], ['キャベツ', 150, 'g'], ['ツナ缶（水煮）', 70, 'g'], ['にんにく', 1, 'かけ'], ['オリーブ油', 1, '大さじ'], ['塩', 0.5, 'g']],
    steps: ['スパゲッティをゆで、表示時間の2分前にひと口大のキャベツを入れる。ゆで汁を少し取って湯を切る。', 'フライパンで刻んだにんにくを油で温める。ツナ、麺、キャベツ、ゆで汁を加えて混ぜる。', '水分が麺にからんだら塩で味を調える。'],
  },
  {
    id: 'miso-udon', title: '卵と長ねぎのみそうどん', category: '麺', flavor: 'みそ', difficulty: 'かんたん',
    mainIngredient: '卵', meals: ['breakfast', 'lunch', 'dinner'],
    minutes: 15, maxServings: 4,
    ingredients: [['冷凍うどん', 400, 'g'], ['卵', 2, '個'], ['長ねぎ', 60, 'g'], ['かつおだし（食塩不使用）', 600, 'ml'], ['みそ', 2, '大さじ']],
    steps: ['だしを沸かし、斜め切りにした長ねぎを2分ほど煮る。', '表示どおりに温めたうどんを加え、溶き卵を回し入れて火を通す。', '火を止め、みそを汁で溶いて加える。'],
  },
  {
    id: 'komatsuna-namul', title: '小松菜のごまナムル', category: 'スープ・副菜', flavor: '塩・ごま', difficulty: 'かんたん',
    mainIngredient: '小松菜', meals: [],
    minutes: 10, maxServings: 4,
    ingredients: [['小松菜', 200, 'g'], ['ごま油', 2, '小さじ'], ['白いりごま', 2, '小さじ'], ['塩', 0.5, 'g']],
    steps: ['小松菜を茎から湯に入れ、20秒ほどして葉も沈める。葉がしんなりしたら冷水に取る。', '水気を絞って3cmほどに切り、塩とごま油であえ、ごまを散らす。'],
  },
  {
    id: 'minestrone', title: 'キャベツと豆のミネストローネ', category: 'スープ・副菜', flavor: 'トマト', difficulty: 'かんたん',
    mainIngredient: '豆', meals: [],
    minutes: 30, maxServings: 4, prepAhead: true,
    ingredients: [['キャベツ', 120, 'g'], ['ひよこ豆水煮（食塩不使用・水切り後）', 100, 'g'], ['玉ねぎ', 0.5, '個'], ['カットトマト缶', 200, 'g'], ['水', 400, 'ml'], ['オリーブ油', 2, '小さじ'], ['塩', 0.5, 'g']],
    steps: ['玉ねぎとキャベツを1cm角に切る。油で玉ねぎを透き通るまで炒め、キャベツも加えてしんなりさせる。', '豆、トマト、水を加えて煮立てる。ふたをせず弱火で約15分、野菜がやわらかくなるまで煮て、塩で調える。', '作り置きする分は浅い容器に小分けし、早めに冷蔵する。'],
  },
  {
    id: 'chickpea-curry', title: 'ひよこ豆とじゃがいものカレー', category: 'ごはんもの', flavor: 'カレー', difficulty: 'ふつう',
    mainIngredient: '豆', meals: ['lunch', 'dinner'],
    minutes: 35, maxServings: 4, prepAhead: true,
    ingredients: [['ひよこ豆水煮（食塩不使用・水切り後）', 150, 'g'], ['じゃがいも', 1, '個'], ['玉ねぎ', 0.5, '個'], ['カットトマト缶', 150, 'g'], ['カレー粉', 2, '小さじ'], ['水', 160, 'ml'], ['油', 2, '小さじ'], ['塩', 0.5, 'g'], ['ごはん', 320, 'g']],
    steps: [
      '玉ねぎを刻む。じゃがいもは芽と緑色の部分を周囲ごと取り除き、2cm角に切る。',
      '鍋に油を中火で熱し、玉ねぎを約5分炒める。しんなりしたら弱火にし、カレー粉を加えて香りが立つまで混ぜる。',
      'じゃがいも、トマト、水を加えて煮立て、ふたをして弱めの中火で合計20〜25分煮る。途中で混ぜ、煮詰まりすぎたら水を少し足す。',
      'じゃがいもがやわらかくなり始めたら、ひよこ豆を加えて一緒に煮る。豆が温まり、じゃがいもに竹串がすっと通ったら塩で調え、ごはんにかける。',
    ],
  },

  {
    id: 'nikujaga', title: '肉じゃが', category: '主菜', flavor: 'しょうゆ', difficulty: 'ふつう',
    mainIngredient: '牛肉', meals: ['dinner'],
    minutes: 30, maxServings: 4, prepAhead: true,
    ingredients: [
      ['牛こま切れ肉', 120, 'g'], ['じゃがいも', 300, 'g'], ['玉ねぎ', 120, 'g'], ['にんじん', 60, 'g'],
      ['かつおだし（食塩不使用）', 250, 'ml'], ['しょうゆ', 1.5, '大さじ'], ['みりん', 1.5, '大さじ'], ['砂糖', 2, '小さじ'], ['油', 1, '小さじ'],
    ],
    steps: [
      'じゃがいもは芽と緑色の部分を周囲ごと取り除き、3cm角に切る。にんじんは小さめの乱切り、玉ねぎはくし切りにする。',
      '鍋に油を中火で熱し、野菜を炒める。油が回ったら牛肉をほぐし入れる。だしを加えて煮立て、アクを取る。',
      '砂糖・みりん・しょうゆを加え、落としぶたをして弱めの中火で15〜20分。じゃがいもに竹串がすっと通ったら火を止める。',
    ],
  },
  {
    id: 'miso-mackerel', title: 'さばのみそ煮', category: '主菜', flavor: 'みそ', difficulty: 'ふつう',
    mainIngredient: 'さば', meals: ['lunch', 'dinner'],
    minutes: 25, maxServings: 4,
    ingredients: [
      ['生さばの切り身', 180, 'g'], ['しょうが', 12, 'g'], ['水', 140, 'ml'],
      ['酒', 2, '大さじ'], ['みりん', 1, '大さじ'], ['砂糖', 1, '大さじ'], ['みそ', 2, '大さじ'],
    ],
    steps: [
      'さばの皮に浅く切り目を入れる。ざるにのせて熱湯をかけ、水気を拭く。',
      'さばが重ならないフライパンで、水・酒・みりん・砂糖・薄切りにしたしょうがを煮立てる。さばを皮を上にして並べ、落としぶたをして中火で約10分煮る。',
      'みそを煮汁で溶いて戻し、弱めの中火で3〜5分、煮汁をかけながら煮る。さばの厚い部分に火が通り、煮汁に軽くとろみがついたら火を止める。',
    ],
  },
  {
    id: 'hamburg-steak', title: 'ハンバーグ', category: '主菜', flavor: 'ケチャップ', difficulty: 'ふつう',
    mainIngredient: '合いびき肉', meals: ['dinner'],
    minutes: 30, maxServings: 4,
    ingredients: [
      ['牛豚合いびき肉（牛・豚各50%）', 240, 'g'], ['玉ねぎ', 60, 'g'], ['卵', 0.5, '個'], ['パン粉', 3, '大さじ'],
      ['牛乳', 1.5, '大さじ'], ['塩', 1.5, 'g'], ['油', 2, '小さじ'], ['水', 20, 'ml'],
      ['ケチャップ', 2, '大さじ'], ['ウスターソース', 1, '大さじ'],
    ],
    steps: [
      '玉ねぎをみじん切りにし、油の半量でしんなりするまで炒めて冷ます。パン粉は牛乳に浸す。',
      '冷たいひき肉に塩を加え、粘りが出るまで混ぜる。玉ねぎ、パン粉、溶き卵を混ぜて人数分に分ける。厚みをそろえて小判形にし、中央を軽くへこませる。',
      '残りの油で両面に中火で焼き色をつける。水を加えてふたをし、弱火で蒸し焼きにする。中心が75℃に達してから1分以上加熱する。',
      '肉を取り出し、フライパンにケチャップとウスターソースを入れてさっと温め、ハンバーグにかける。',
    ],
  },
  {
    id: 'mapo-tofu', title: '麻婆豆腐', category: '主菜', flavor: 'ピリ辛', difficulty: 'ふつう',
    mainIngredient: '豆腐', meals: ['lunch', 'dinner'],
    minutes: 20, maxServings: 4,
    ingredients: [
      ['木綿豆腐', 300, 'g'], ['豚ひき肉', 100, 'g'], ['長ねぎ', 40, 'g'], ['にんにく', 1, 'かけ'],
      ['しょうが', 5, 'g'], ['豆板醤', 0.5, '小さじ'], ['中華だし（食塩不使用）', 170, 'ml'], ['みそ', 1, '大さじ'],
      ['しょうゆ', 1.5, '小さじ'], ['砂糖', 1, '小さじ'], ['片栗粉', 2, '小さじ'], ['水', 4, '小さじ'], ['油', 2, '小さじ'],
    ],
    steps: [
      '豆腐は2cm角に切る。長ねぎ・にんにく・しょうがは刻む。中華だしにみそ・しょうゆ・砂糖を混ぜる。',
      '油を熱し、中火で豚ひき肉を細かくほぐしながら炒める。にんにく・しょうが・豆板醤を加え、香りが立ったらスープと豆腐を加え、煮立ってから4〜5分煮る。',
      '長ねぎを加えて火を弱める。片栗粉を分量の水で溶き、よく混ぜてすぐに回し入れる。豆腐を崩さないように混ぜ、とろみがついたら再び煮立てて1分ほど加熱する。',
    ],
  },
  {
    id: 'oyakodon', title: '親子丼', category: 'ごはんもの', flavor: 'しょうゆ', difficulty: 'かんたん',
    mainIngredient: '鶏肉', meals: ['lunch', 'dinner'],
    minutes: 20, maxServings: 4,
    ingredients: [
      ['鶏もも肉', 150, 'g'], ['玉ねぎ', 80, 'g'], ['卵', 2, '個'], ['温かいごはん', 360, 'g'],
      ['かつおだし（食塩不使用）', 150, 'ml'], ['しょうゆ', 1.5, '大さじ'], ['みりん', 1.5, '大さじ'], ['砂糖', 1, '小さじ'],
    ],
    steps: [
      '玉ねぎを薄切りにし、鶏肉は2cm角に切る。卵は白身を切るように溶く。',
      'だし・しょうゆ・みりん・砂糖を煮立て、玉ねぎを中火で2分ほど煮る。鶏肉を加え、中心が75℃に達してから1分以上加熱する。',
      '弱火にして卵の約2/3を回し入れる。縁が固まったら残りの卵を加え、ふたをして液状の部分がなくなるまで加熱し、ごはんにのせる。',
    ],
  },
  {
    id: 'omurice', title: 'オムライス', category: 'ごはんもの', flavor: 'ケチャップ', difficulty: 'ふつう',
    mainIngredient: '鶏肉', meals: ['lunch', 'dinner'],
    minutes: 25, maxServings: 2,
    ingredients: [
      ['温かいごはん', 320, 'g'], ['鶏もも肉', 100, 'g'], ['玉ねぎ', 70, 'g'], ['卵', 4, '個'],
      ['ケチャップ', 3, '大さじ'], ['油', 2, '小さじ'], ['バター', 10, 'g'], ['塩', 0.5, 'g'], ['こしょう', 0.2, 'g'],
    ],
    steps: [
      '玉ねぎはみじん切り、鶏肉は1cm角に切る。油を中火で熱して玉ねぎと鶏肉を約3分炒める。鶏肉の中心が75℃に達してから1分以上加熱する。',
      '具を端に寄せ、空いたところでケチャップを少し煮詰める。ごはんをほぐしながら手早く炒め合わせ、塩・こしょうで味を調えて皿に盛る。',
      '卵を2個ずつ溶き、1人分ずつ焼く。バター5gを中火で溶かして卵液を広げ、表面に液状の卵が残らなくなったらごはんにかぶせる。残りも同様に作る。',
    ],
  },
  {
    id: 'tonjiru', title: '豚汁', category: 'スープ・副菜', flavor: 'みそ', difficulty: 'かんたん',
    mainIngredient: '豚肉', meals: [],
    minutes: 25, maxServings: 4,
    ingredients: [
      ['豚バラ薄切り肉', 100, 'g'], ['大根', 100, 'g'], ['にんじん', 50, 'g'], ['ごぼう', 40, 'g'], ['長ねぎ', 30, 'g'],
      ['かつおだし（食塩不使用）', 400, 'ml'], ['みそ', 2, '大さじ'], ['ごま油', 1, '小さじ'],
    ],
    steps: [
      '大根とにんじんは厚さ5mmほどのいちょう切り、ごぼうは薄い斜め切り、長ねぎは小口切りにする。豚肉は3cm幅に切る。',
      '鍋にごま油を熱し、中火で豚肉と根菜を炒める。だしを加え、煮立ったらアクを取り、弱火で10〜12分煮る。',
      '大根とにんじんが箸で切れるくらいになったら、長ねぎを加えてひと煮立ちさせる。火を止めてみそを溶く。',
    ],
  },
  {
    id: 'spinach-goma-ae', title: 'ほうれん草のごま和え', category: 'スープ・副菜', flavor: '塩・ごま', difficulty: 'かんたん',
    mainIngredient: 'ほうれん草', meals: [],
    minutes: 10, maxServings: 4,
    ingredients: [['ほうれん草', 180, 'g'], ['白すりごま', 2, '大さじ'], ['しょうゆ', 2, '小さじ'], ['砂糖', 1, '小さじ'], ['塩', 0.5, 'g']],
    steps: [
      '塩を入れた熱湯に、葉を持って根元から入れる。少し待って葉まで沈め、全体で1分ほどゆでて冷水に取る。',
      '水気をよく絞って3cm幅に切る。すりごま・しょうゆ・砂糖を混ぜ、食べる直前に和える。',
    ],
  },
  {
    id: 'kinpira-burdock', title: 'きんぴらごぼう', category: 'スープ・副菜', flavor: 'しょうゆ', difficulty: 'かんたん',
    mainIngredient: 'ごぼう', meals: [],
    minutes: 20, maxServings: 4, prepAhead: true,
    ingredients: [
      ['ごぼう', 100, 'g'], ['にんじん', 40, 'g'], ['ごま油', 2, '小さじ'], ['しょうゆ', 2, '小さじ'],
      ['みりん', 2, '小さじ'], ['砂糖', 1, '小さじ'], ['水', 30, 'ml'], ['白いりごま', 1, '小さじ'],
    ],
    steps: [
      'ごぼうとにんじんを細切りにする。ごぼうは水にさっとさらし、水気を切る。',
      'ごま油を中火で熱し、ごぼうを2〜3分炒める。にんじんを加えてさらに約2分炒め、全体がしんなりしたら水、砂糖、しょうゆ、みりんを加える。',
      '中火のまま混ぜながら、汁気がほとんどなくなるまで2〜5分を目安に炒め煮にし、白ごまを散らす。',
    ],
  },
  {
    id: 'tofu-wakame-miso-soup', title: '豆腐とわかめのみそ汁', category: 'スープ・副菜', flavor: 'みそ', difficulty: 'かんたん',
    mainIngredient: '豆腐', meals: [],
    minutes: 10, maxServings: 4,
    ingredients: [['豆腐', 80, 'g'], ['乾燥カットわかめ', 1.5, 'g'], ['長ねぎ', 15, 'g'], ['かつおだし（食塩不使用）', 300, 'ml'], ['みそ', 1.5, '大さじ']],
    steps: [
      '豆腐を1.5cm角に切り、煮立てただしに入れて中火で1分ほど温める。',
      'わかめと小口切りの長ねぎを加え、わかめが開いたら火を止める。みそをだしで溶いて加える。',
    ],
  },
  {
    id: 'natto-nori-rice', title: '納豆とのりのごはん', category: 'ごはんもの', flavor: 'しょうゆ', difficulty: 'かんたん',
    mainIngredient: '納豆', meals: ['breakfast'],
    minutes: 5, maxServings: 4,
    ingredients: [['温かいごはん', 300, 'g'], ['納豆', 90, 'g'], ['焼きのり', 0.5, '枚'], ['長ねぎ', 15, 'g'], ['しょうゆ', 1, '小さじ']],
    steps: ['長ねぎを刻み、納豆としょうゆに混ぜる。納豆の付属のたれを使う場合はしょうゆを省く。', 'ごはんに納豆をのせ、のりをちぎって散らす。'],
  },
  {
    id: 'banana-yogurt-oats', title: 'バナナヨーグルトのオートミール', category: '朝食', flavor: '甘め', difficulty: 'かんたん',
    mainIngredient: 'オートミール', meals: ['breakfast'],
    minutes: 10, maxServings: 4, portionMinutes: [8, 10, 12, 14],
    ingredients: [['クイックオーツ', 120, 'g'], ['牛乳', 350, 'ml'], ['バナナ', 2, '本'], ['無糖ヨーグルト', 120, 'g']],
    steps: ['小鍋で牛乳を温め、ふつふつしたらオーツを加える。弱火で混ぜながら、製品の表示時間を目安に煮る。', '器に分け、輪切りのバナナとヨーグルトをのせる。'],
  },
  {
    id: 'shirasu-rice-balls', title: 'しらすとごまのおにぎり', category: 'ごはんもの', flavor: '塩・ごま', difficulty: 'かんたん',
    mainIngredient: 'しらす', meals: ['breakfast'],
    minutes: 10, maxServings: 4,
    ingredients: [['温かいごはん', 320, 'g'], ['釜揚げしらす', 40, 'g'], ['白いりごま', 2, '小さじ'], ['青じそ', 4, '枚']],
    steps: ['青じそを細切りにし、ごはんにしらすとごまと一緒に混ぜる。', '1人2個を目安に分け、ラップで包んで軽く握る。'],
  },
  {
    id: 'tomato-cheese-toast', title: 'トマトチーズトースト', category: '朝食', flavor: 'チーズ', difficulty: 'かんたん',
    mainIngredient: 'トマト', meals: ['breakfast'],
    minutes: 10, maxServings: 2,
    ingredients: [['食パン', 2, '枚'], ['ミニトマト', 6, '個'], ['ピザ用モッツァレラ', 60, 'g'], ['オリーブ油', 1, '小さじ']],
    steps: ['ミニトマトを半分に切り、切り口の水気を拭く。パンにトマトとチーズをのせて油をかける。', 'トースター（1000W）で3〜4分を目安に焼く。チーズが溶け、パンの縁に焼き色がついたら取り出す。'],
  },
  {
    id: 'heated-rice', title: 'パックごはん', category: '主食', flavor: 'プレーン', difficulty: 'かんたん',
    mainIngredient: 'ごはん', meals: [],
    minutes: 8, maxServings: 4,
    ingredients: [['パックごはん', 300, 'g']],
    steps: ['製品の表示に従って電子レンジで温める。複数個は対応した方法で温める。', '蒸気に気をつけて開け、1人150gを目安に茶わんによそう。'],
  },
  {
    id: 'rolled-egg', title: '卵焼き', category: '主菜', flavor: '塩', difficulty: 'かんたん',
    mainIngredient: '卵', meals: [],
    minutes: 10, maxServings: 4,
    ingredients: [['卵（殻を除く）', 110, 'g'], ['水', 2, '小さじ'], ['塩', 0.5, 'g'], ['油', 1, '小さじ']],
    steps: ['卵に水と塩を加え、白身を切るように混ぜる。', '卵焼き器に油を薄く引いて中火で熱する。卵液を少量落とすとすぐ固まるようになったら、全量の約1/3を流す。表面が固まりかけたら奥から手前へ巻き、奥に寄せる。残りの卵液も2回に分け、巻いた卵の下にも流して同様に焼く。中心に液状の卵が残らないように火を通す。'],
  },
  {
    id: 'quick-mackerel-tomato-rice', title: 'さばと豆のトマト丼', category: 'ごはんもの', flavor: 'レモン',
    mainIngredient: 'さば', meals: ['lunch', 'dinner'], difficulty: 'かんたん', minutes: 11, maxServings: 4,
    menuOnly: true, portionMinutes: [9, 11, 13, 15],
    menuPrepNote: '600Wで2分以内のパックごはんを使う',
    ingredients: [
      ['パックごはん', 360, 'g'], ['さば水煮缶（水気を切った身）', 160, 'g'], ['ひよこ豆水煮（食塩不使用・水切り後）', 100, 'g'],
      ['ミニトマト', 140, 'g'], ['レモン汁', 15, 'g'], ['オリーブ油', 6, 'g'],
    ],
    steps: [
      '電子レンジ600Wで1食2分以内の180gのパックごはんを、表示どおりに温める。',
      '温めている間にトマトを洗って半分に切る。さばの汁と豆の水気を切り、さばをほぐす。',
      'さば、豆、トマトをレモン汁と油であえ、ごはんにのせる。',
    ],
  },
  {
    id: 'quick-tuna-shiso-rice', title: 'ツナと青じその混ぜごはん', category: 'ごはんもの', flavor: 'しょうゆ',
    mainIngredient: 'ツナ', meals: ['lunch', 'dinner'], difficulty: 'かんたん', minutes: 7, maxServings: 4,
    menuOnly: true, portionMinutes: [6, 7, 8, 9],
    ingredients: [
      ['温かいごはん', 360, 'g'], ['ツナ缶（水煮）', 140, 'g'], ['青じそ', 4, 'g'],
      ['白いりごま', 8, 'g'], ['しょうゆ', 4, 'g'], ['ごま油', 6, 'g'],
    ],
    steps: ['青じそを洗って細く切り、ツナは缶汁を軽く切る。', '温かいごはんにツナ、青じそ、ごま、しょうゆ、ごま油を混ぜ、人数分に盛る。'],
  },
  {
    id: 'quick-mackerel-sesame-rice', title: 'さばとごまの混ぜごはん', category: 'ごはんもの', flavor: '塩・ごま',
    mainIngredient: 'さば', meals: ['breakfast', 'lunch', 'dinner'], difficulty: 'かんたん', minutes: 7, maxServings: 4,
    menuOnly: true, portionMinutes: [6, 7, 8, 9],
    ingredients: [
      ['温かいごはん', 360, 'g'], ['さば水煮缶（水気を切った身）', 160, 'g'], ['白いりごま', 10, 'g'], ['レモン汁', 10, 'g'],
    ],
    steps: ['さばの汁を切り、ほぐす。', '温かいごはんに材料を混ぜ、人数分に盛る。'],
  },
  {
    id: 'quick-cabbage-chickpea-salad', title: 'キャベツと豆のレモンあえ', category: 'スープ・副菜', flavor: 'レモン',
    mainIngredient: 'キャベツ', meals: [], difficulty: 'かんたん', minutes: 5, maxServings: 4,
    menuOnly: true, portionMinutes: [4, 5, 6, 6],
    menuPrepNote: 'そのまま食べられる千切りキャベツを使う',
    ingredients: [
      ['千切りキャベツ', 140, 'g'], ['ひよこ豆水煮（食塩不使用・水切り後）', 100, 'g'], ['レモン汁', 15, 'g'], ['オリーブ油', 8, 'g'], ['塩', 0.5, 'g'],
    ],
    steps: ['そのまま食べられる千切りキャベツと、水気を切った豆をボウルに入れる。', 'レモン汁、油、塩を加えてあえ、人数分に取り分ける。'],
  },
  {
    id: 'quick-tomato-chickpea-salad', title: 'トマトと豆のごまあえ', category: 'スープ・副菜', flavor: 'しょうゆ・ごま',
    mainIngredient: 'トマト', meals: [], difficulty: 'かんたん', minutes: 5, maxServings: 4,
    menuOnly: true, portionMinutes: [4, 5, 6, 6],
    ingredients: [
      ['トマト', 180, 'g'], ['ひよこ豆水煮（食塩不使用・水切り後）', 100, 'g'],
      ['白いりごま', 6, 'g'], ['しょうゆ', 6, 'g'], ['ごま油', 8, 'g'],
    ],
    steps: ['トマトを洗い、へたを除いてひと口大に切る。', '水気を切った豆と、しょうゆ、ごま油、ごまを加えてあえる。'],
  },
  ...breakfastRecipes, ...soyRecipes, ...sideRecipes, ...familyRecipes, ...householdRecipes,
];

// Search and recommendations keep one entry per dish. Saved choices retain the exact version.
export const recipeVariations = [...tacoRiceVariations, ...everydayVariations(recipes)];
export const allRecipeVersions = [...recipes, ...recipeVariations];
const recipesById = new Map(allRecipeVersions.map(recipe => [recipe.id, recipe]));
export function baseRecipeId(id: string) {
  return recipesById.get(id)?.baseId ?? id;
}

const families = new Map<string, Recipe[]>();
for (const variant of recipeVariations) {
  const parent = recipesById.get(variant.baseId!);
  if (!parent) throw new Error('Missing base recipe for ' + variant.id);
  const group = families.get(parent.id) ?? [parent];
  group.push(variant);
  families.set(parent.id, group);
}

export function versionsFor(recipe: Recipe): readonly Recipe[] {
  return families.get(recipe.baseId ?? recipe.id) ?? [];
}

export const recipeCategories = [...new Set(recipes.map(recipe => recipe.category))];
export const recipeFlavors = [...new Set(allRecipeVersions.map(recipe => recipe.flavor))];
export const ingredientGroups = [
  { title: '定番', items: ['豚肉', '鶏肉', '牛肉', '卵', 'ツナ', 'キャベツ', '玉ねぎ', 'じゃがいも'] },
  { title: '肉', items: ['豚肉', '鶏肉', '牛肉', 'ひき肉', '鶏もも肉', '鶏むね肉', '豚バラ肉', 'ベーコン', 'ハム', 'ウインナー'] },
  { title: '魚介', items: ['鮭', 'さば', 'ツナ', 'えび', 'いか', 'まぐろ', 'しらす', 'あさり', 'ぶり'] },
  { title: '野菜', items: ['玉ねぎ', 'にんじん', '長ねぎ', 'キャベツ', 'じゃがいも', '大根', 'トマト', 'きゅうり', 'ピーマン', 'もやし', 'なす', '白菜', '小松菜', 'ほうれん草', 'ブロッコリー', 'かぼちゃ', 'きのこ'] },
  { title: '卵・豆・乳', items: ['卵', '豆腐', '納豆', '油揚げ', '厚揚げ', '豆乳', '牛乳', 'チーズ', 'ヨーグルト'] },
  { title: '主食', items: ['ごはん', '食パン', 'うどん', 'パスタ', 'そうめん', '中華麺', 'オートミール'] },
];
export const commonIngredients = [...new Set(ingredientGroups.flatMap(group => group.items))];
