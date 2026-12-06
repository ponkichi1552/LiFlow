export type RecipeIngredient = readonly [name: string, amount: number | null, unit: string];

export type Recipe = {
  id: string;
  title: string;
  category: string;
  flavor: string;
  difficulty: 'かんたん' | 'ふつう';
  minutes: number;
  maxServings: 2 | 4;
  ingredients: readonly RecipeIngredient[];
  steps: readonly string[];
  prepAhead?: boolean;
};

export const recipes: readonly Recipe[] = [
  {
    id: 'ginger-pork', title: '豚のしょうが焼き', category: '主菜', flavor: 'しょうゆ', difficulty: 'かんたん',
    minutes: 20, maxServings: 4,
    ingredients: [['豚ロース薄切り', 240, 'g'], ['しょうが', 15, 'g'], ['しょうゆ', 1.5, '大さじ'], ['みりん', 1.5, '大さじ'], ['油', 1, '小さじ']],
    steps: ['しょうがをすりおろし、しょうゆとみりんを混ぜる。', 'フライパンに油を熱し、豚肉を重ねずに並べる。両面を焼き、中心まで火を通す。', 'たれを加え、肉にからめながら軽く煮詰める。'],
  },
  {
    id: 'chicken-teriyaki', title: '鶏ももの照り焼き', category: '主菜', flavor: 'しょうゆ', difficulty: 'ふつう',
    minutes: 25, maxServings: 4,
    ingredients: [['鶏もも肉', 300, 'g'], ['しょうゆ', 1.5, '大さじ'], ['みりん', 1.5, '大さじ'], ['砂糖', 2, '小さじ']],
    steps: ['しょうゆ・みりん・砂糖を混ぜる。鶏肉は厚い部分を開き、厚さをそろえる。', '皮を下にして中火で焼く。裏返し、中心が75℃に達してから1分以上加熱する。', '余分な脂を拭き、たれを加える。とろみがついたら皮にもたれをからめる。'],
  },
  {
    id: 'mackerel-tomato', title: 'さば缶のトマト煮', category: '主菜', flavor: 'トマト', difficulty: 'かんたん',
    minutes: 20, maxServings: 4, prepAhead: true,
    ingredients: [['さば水煮缶', 190, 'g'], ['カットトマト缶', 240, 'g'], ['玉ねぎ', 0.5, '個'], ['にんにく', 1, 'かけ'], ['オリーブ油', 2, '小さじ']],
    steps: ['玉ねぎを薄切りにし、刻んだにんにくと一緒に油で炒める。', 'トマトとさばを加え、身を大きめにほぐす。ふたをせずに8分ほど煮る。', '作り置きする分は浅い容器に小分けし、早めに冷蔵する。'],
  },
  {
    id: 'tuna-rice', title: 'ツナと卵のチャーハン', category: 'ごはんもの', flavor: 'しょうゆ', difficulty: 'かんたん',
    minutes: 15, maxServings: 2,
    ingredients: [['ごはん', 320, 'g'], ['ツナ缶', 70, 'g'], ['卵', 2, '個'], ['長ねぎ', 40, 'g'], ['油', 2, '小さじ'], ['しょうゆ', 2, '小さじ']],
    steps: ['長ねぎを刻み、ツナは汁気を切る。冷たいごはんは先に温める。', '油を熱して溶き卵を入れ、すぐにごはんを加えてほぐしながら炒める。', 'ツナと長ねぎを加え、卵に火が通ったら鍋肌からしょうゆを回し入れる。'],
  },
  {
    id: 'cabbage-pasta', title: 'キャベツとツナのパスタ', category: '麺', flavor: '塩・オイル', difficulty: 'かんたん',
    minutes: 20, maxServings: 2,
    ingredients: [['スパゲッティ', 160, 'g'], ['キャベツ', 150, 'g'], ['ツナ缶', 70, 'g'], ['にんにく', 1, 'かけ'], ['オリーブ油', 1, '大さじ'], ['塩', null, '少々']],
    steps: ['スパゲッティをゆで、表示時間の2分前にひと口大のキャベツを入れる。ゆで汁を少し取って湯を切る。', 'フライパンで刻んだにんにくを油で温める。ツナ、麺、キャベツ、ゆで汁を加えて混ぜる。', '水分が麺にからんだら塩で味を調える。'],
  },
  {
    id: 'miso-udon', title: '卵と長ねぎのみそうどん', category: '麺', flavor: 'みそ', difficulty: 'かんたん',
    minutes: 15, maxServings: 4,
    ingredients: [['冷凍うどん', 2, '玉'], ['卵', 2, '個'], ['長ねぎ', 60, 'g'], ['だし', 600, 'ml'], ['みそ', 2, '大さじ']],
    steps: ['だしを沸かし、斜め切りにした長ねぎを2分ほど煮る。', '表示どおりに温めたうどんを加え、溶き卵を回し入れて火を通す。', '火を止め、みそを汁で溶いて加える。'],
  },
  {
    id: 'komatsuna-namul', title: '小松菜のごまナムル', category: 'スープ・副菜', flavor: '塩・ごま', difficulty: 'かんたん',
    minutes: 10, maxServings: 4,
    ingredients: [['小松菜', 200, 'g'], ['ごま油', 2, '小さじ'], ['白いりごま', 2, '小さじ'], ['塩', null, '少々']],
    steps: ['小松菜を茎から湯に入れ、20秒ほどして葉も沈める。葉がしんなりしたら冷水に取る。', '水気を絞って3cmほどに切り、塩とごま油であえ、ごまを散らす。'],
  },
  {
    id: 'minestrone', title: 'キャベツと豆のミネストローネ', category: 'スープ・副菜', flavor: 'トマト', difficulty: 'かんたん',
    minutes: 30, maxServings: 4, prepAhead: true,
    ingredients: [['キャベツ', 120, 'g'], ['ミックスビーンズ', 100, 'g'], ['玉ねぎ', 0.5, '個'], ['カットトマト缶', 200, 'g'], ['水', 400, 'ml'], ['オリーブ油', 2, '小さじ'], ['塩', null, '少々']],
    steps: ['キャベツと玉ねぎを1cmほどに切り、油で炒める。', '豆、トマト、水を加え、弱火で15分ほど煮る。塩で調える。', '作り置きする分は浅い容器に小分けし、早めに冷蔵する。'],
  },
  {
    id: 'chickpea-curry', title: 'ひよこ豆とじゃがいものカレー', category: 'ごはんもの', flavor: 'カレー', difficulty: 'ふつう',
    minutes: 35, maxServings: 4, prepAhead: true,
    ingredients: [['ひよこ豆水煮', 150, 'g'], ['じゃがいも', 1, '個'], ['玉ねぎ', 0.5, '個'], ['カットトマト缶', 150, 'g'], ['カレー粉', 2, '小さじ'], ['水', 160, 'ml'], ['油', 2, '小さじ'], ['塩', null, '少々'], ['ごはん', 320, 'g']],
    steps: ['玉ねぎを刻み、じゃがいもを2cm角に切る。', '玉ねぎを油で炒め、カレー粉を混ぜる。豆、じゃがいも、トマト、水を加える。', 'ふたをしてじゃがいもが柔らかくなるまで煮る。塩で調え、ごはんにかける。'],
  },
];

export const recipeCategories = [...new Set(recipes.map(recipe => recipe.category))];
export const recipeFlavors = [...new Set(recipes.map(recipe => recipe.flavor))];
export const commonIngredients = ['豚肉', '鶏肉', '卵', 'ツナ', 'キャベツ', '玉ねぎ', 'じゃがいも'];
