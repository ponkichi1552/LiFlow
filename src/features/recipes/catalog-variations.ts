import type { Recipe, RecipeIngredient } from './catalog.ts';

type Variation = Pick<Recipe, 'id' | 'flavor' | 'steps'> & {
  variation: string;
  changeNote: string;
  add: readonly RecipeIngredient[];
  omit?: readonly string[];
  minutes?: number;
  searchAliases?: readonly string[];
};

// Keep the original recipe and its saved ID intact. Quantities here are for two.
function vary(base: Recipe, { add, omit = [], ...changes }: Variation): Recipe {
  return {
    ...base, ...changes, baseId: base.id, title: base.title + '（' + changes.variation + '）',
    ingredients: [...base.ingredients.filter(([name]) => !omit.includes(name)), ...add],
  };
}

export function everydayVariations(recipes: readonly Recipe[]): readonly Recipe[] {
  const byId = new Map(recipes.map(recipe => [recipe.id, recipe]));
  const chicken = byId.get('chicken-teriyaki')!;
  const stew = byId.get('nikujaga')!;
  const pasta = byId.get('cabbage-pasta')!;
  const egg = byId.get('rolled-egg')!;
  const burdock = byId.get('kinpira-burdock')!;
  const soup = byId.get('tonjiru')!;

  return [
    vary(chicken, {
      id: 'chicken-teriyaki-lemon', variation: 'レモン照り焼き', flavor: 'レモン',
      searchAliases: ['レモンチキン'],
      changeNote: '甘辛だれにレモンを加え、後味をさっぱりと。',
      add: [['レモン汁', 15, 'g']],
      steps: [
        'しょうゆ、みりん、砂糖、レモン汁を混ぜる。鶏肉は厚いところを切り開いて厚さをそろえる。',
        chicken.steps[1], chicken.steps[2],
      ],
    }),
    vary(stew, {
      id: 'nikujaga-curry', variation: 'カレー味', flavor: 'カレー',
      searchAliases: ['カレー肉じゃが', '肉じゃがカレー味'],
      changeNote: 'だしの風味を残しながら、カレー粉でスパイシーに。',
      add: [['カレー粉', 1, '小さじ']],
      steps: [
        stew.steps[0], stew.steps[1],
        'カレー粉を少量の煮汁で溶いて鍋に戻す。砂糖、みりん、しょうゆを加える。',
        '落としぶたをして弱めの中火で15〜20分煮る。じゃがいもに竹串がすっと通ったら火を止める。',
      ],
    }),
    vary(pasta, {
      id: 'cabbage-pasta-cream', variation: 'ミルククリーム', flavor: 'クリーム', minutes: 25,
      searchAliases: ['クリームパスタ', 'ツナクリーム'],
      changeNote: '生クリームを使わず、牛乳とバターでコクのあるソースに。',
      omit: ['オリーブ油', '塩'],
      add: [['バター', 10, 'g'], ['薄力粉', 8, 'g'], ['牛乳', 200, 'ml'], ['塩', 1, 'g']],
      steps: [
        'キャベツはひと口大、にんにくはみじん切りにする。ツナの汁を切り、スパゲッティをたっぷりの湯で袋の表示時間を目安にゆで始める。',
        'フライパンにバターとにんにくを入れて弱火で熱し、香りが立ったらキャベツとツナを中火で炒める。',
        'キャベツがしんなりしたら薄力粉を振り、粉っぽさが消えるまで炒める。牛乳を少しずつ加え、その都度よく混ぜる。',
        '弱めの中火で鍋底を混ぜながら加熱する。ふつふつと煮立ち、へらからとろりと流れ落ちる程度になったら塩を加え、湯を切ったスパゲッティを絡める。',
      ],
    }),
    vary(egg, {
      id: 'rolled-egg-nori-cheese', variation: 'のりチーズ', flavor: 'チーズ', minutes: 12,
      searchAliases: ['海苔チーズ', 'のりチーズ卵焼き'],
      changeNote: 'のりとチーズを巻き込み、中心はとろりと。',
      add: [['焼きのり', 2, 'g'], ['ピザ用モッツァレラ', 16, 'g']],
      steps: [
        egg.steps[0],
        '卵焼き器に油を薄く引いて中火で熱し、卵液の約1/3を広げる。半熟になったら、端を少し空けてのりとチーズをのせる。',
        '弱火で奥から巻き、奥に寄せる。残りの卵液を2回に分けて巻き、中心の卵が固まるまで焼く。',
      ],
    }),
    vary(burdock, {
      id: 'kinpira-burdock-miso', variation: 'みそ仕立て', flavor: 'みそ',
      searchAliases: ['みそきんぴら', 'みそきんぴらごぼう'],
      changeNote: 'しょうゆと砂糖をみそと酒に替え、香ばしく炒めます。',
      omit: ['しょうゆ', '砂糖', '水'],
      add: [['みそ', 2, '小さじ'], ['酒', 2, '小さじ'], ['水', 10, 'ml']],
      steps: [
        burdock.steps[0],
        'みそをみりん、酒、水で溶く。フライパンにごま油を中火で熱し、ごぼうを5分ほど炒めてからにんじんを加え、さらに2〜3分、しんなりするまで炒める。',
        '合わせみそを加え、焦げないように混ぜながら汁気を飛ばす。仕上げに白ごまを振る。',
      ],
    }),
    vary(soup, {
      id: 'tonjiru-milk', variation: 'ミルク豚汁', flavor: 'みそ', minutes: 27,
      searchAliases: ['牛乳豚汁'],
      changeNote: 'だしの一部を牛乳に替え、みそを控えめにしてまろやかに。',
      omit: ['かつおだし（食塩不使用）', 'みそ'],
      add: [['かつおだし（食塩不使用）', 250, 'ml'], ['牛乳', 150, 'ml'], ['みそ', 1.5, '大さじ']],
      steps: [
        soup.steps[0], soup.steps[1],
        '豚肉に火が通り、根菜が柔らかくなったら長ねぎと牛乳を加える。弱火で温め、沸騰する前に火を止めてみそを溶く。',
      ],
    }),
  ];
}
