import type { Recipe } from './catalog.ts';

export const breakfastRecipes: readonly Recipe[] = [
  {
    id: 'breakfast-shirasu-cabbage-toast', title: 'しらすとキャベツのチーズトースト', category: '朝食',
    flavor: 'チーズ', mainIngredient: 'しらす', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 10, maxServings: 4, portionMinutes: [8, 10, 13, 15],
    ingredients: [
      ['食パン', 180, 'g'], ['千切りキャベツ', 140, 'g'], ['釜揚げしらす', 70, 'g'],
      ['ピザ用モッツァレラ', 50, 'g'], ['オリーブ油', 6, 'g'],
    ],
    steps: [
      '千切りキャベツを耐熱容器に広げ、ふんわりラップしてしんなりするまで加熱する。600Wで2人分は約2分。少量なら短めにし、多ければ分けて加熱する。粗熱を取って水気を切る。',
      '食パンに油を薄く塗り、キャベツ、しらす、チーズの順にのせる。トースター（1000W）で4〜5分を目安に、チーズが溶けてパンの縁が色づくまで焼く。',
    ],
  },
  {
    id: 'breakfast-natto-tomato-toast', title: '納豆とのりのトースト トマト添え', category: '朝食',
    flavor: 'しょうゆ', mainIngredient: '納豆', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 8, maxServings: 4, portionMinutes: [6, 8, 11, 13],
    ingredients: [
      ['食パン', 180, 'g'], ['納豆', 100, 'g'], ['焼きのり', 0.5, '枚'], ['長ねぎ', 15, 'g'],
      ['しょうゆ', 5, 'g'], ['トマト', 160, 'g'],
    ],
    steps: [
      '食パンをトースターで3〜5分を目安に、表面がこんがりするまで焼く。その間にトマトを洗ってくし形に切り、長ねぎを小口切りにする。',
      '納豆に長ねぎとしょうゆを混ぜてトーストに広げ、ちぎったのりを散らす。トマトを添える。',
    ],
  },
  {
    id: 'breakfast-banana-french-toast', title: 'バナナのフレンチトースト', category: '朝食',
    flavor: '甘め', mainIngredient: '卵', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 12, maxServings: 4, portionMinutes: [10, 12, 16, 19],
    ingredients: [
      ['食パン', 180, 'g'], ['卵', 2, '個'], ['牛乳', 120, 'ml'], ['バター', 10, 'g'],
      ['バナナ', 180, 'g'], ['無糖ヨーグルト', 100, 'g'],
    ],
    steps: [
      '卵と牛乳を底の広い器で混ぜる。食パンを半分に切って卵液に並べ、裏返して両面にしみ込ませる。',
      'フライパンにバターを溶かし、パンを重ねず弱めの中火で焼く。返してふたをし、中心が75℃に達してから1分以上焼く。入りきらない分は分けて焼く。',
      '皿に盛り、切ったバナナとヨーグルトを添える。',
    ],
  },
  {
    id: 'breakfast-spinach-egg-sandwich', title: 'ほうれん草と卵のトーストサンド', category: '朝食',
    flavor: 'バター', mainIngredient: '卵', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 11, maxServings: 4, portionMinutes: [9, 11, 15, 17],
    ingredients: [
      ['食パン', 180, 'g'], ['ほうれん草', 80, 'g'], ['卵', 2, '個'], ['ピザ用モッツァレラ', 40, 'g'],
      ['バター', 8, 'g'], ['ミニトマト', 80, 'g'],
    ],
    steps: [
      'ほうれん草とミニトマトを洗う。ほうれん草をさっとゆで、水気を絞って刻む。パンは軽くトーストする。',
      'フライパンにバターを溶かし、溶いた卵、ほうれん草、チーズを入れる。大きく混ぜながら、卵が全体に固まり中心が75℃に達してから1分以上加熱する。',
      'パンに具を挟んで切り、ミニトマトを添える。',
    ],
  },
  {
    id: 'breakfast-tuna-yogurt-sandwich', title: 'ツナとにんじんのヨーグルトサンド', category: '朝食',
    flavor: 'レモン', mainIngredient: 'ツナ', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 9, maxServings: 4, portionMinutes: [7, 9, 11, 13],
    ingredients: [
      ['食パン', 180, 'g'], ['ツナ缶（水煮）', 140, 'g'], ['にんじん', 60, 'g'], ['千切りキャベツ', 80, 'g'],
      ['無糖ヨーグルト', 50, 'g'], ['レモン汁', 8, 'g'], ['オリーブ油', 8, 'g'],
    ],
    steps: [
      'にんじんは細切りにして水気を拭く。ツナは汁気を切り、ヨーグルト、レモン汁、オリーブ油で和える。',
      'パンに千切りキャベツとにんじんを広げ、ツナをのせて挟む。',
    ],
  },
  {
    id: 'breakfast-mackerel-shiso-toast', title: 'さばと青じそのオープンサンド', category: '朝食',
    flavor: 'レモン', mainIngredient: 'さば', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 9, maxServings: 4, portionMinutes: [7, 9, 12, 14],
    ingredients: [
      ['食パン', 180, 'g'], ['さば水煮缶（水気を切った身）', 140, 'g'], ['千切りキャベツ', 140, 'g'],
      ['青じそ', 4, '枚'], ['レモン汁', 10, 'g'], ['オリーブ油', 8, 'g'],
    ],
    steps: [
      'パンをトーストする。青じそを洗って細く切る。さばは缶汁を切ってからほぐし、目立つ骨があれば除く。',
      'さばに青じそ、レモン汁、油を混ぜる。トーストにそのまま食べられる千切りキャベツを広げ、さばをのせる。',
    ],
  },
  {
    id: 'breakfast-chickpea-tomato-sandwich', title: 'ひよこ豆とトマトのサンドイッチ', category: '朝食',
    flavor: 'レモン・ごま', mainIngredient: '豆', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 10, maxServings: 4, portionMinutes: [8, 10, 12, 14],
    ingredients: [
      ['食パン', 180, 'g'], ['ひよこ豆水煮（食塩不使用・水切り後）', 180, 'g'], ['トマト', 100, 'g'],
      ['無糖ヨーグルト', 50, 'g'], ['白すりごま', 8, 'g'], ['レモン汁', 8, 'g'], ['塩', 0.8, 'g'],
    ],
    steps: [
      'ひよこ豆をフォークでつぶし、ヨーグルト、すりごま、レモン汁、塩を混ぜてパンに塗れる固さにする。',
      'トマトを洗って薄切りにし、切り口の水気を拭く。パンに豆のペーストを広げ、トマトを挟む。',
    ],
  },
  {
    id: 'breakfast-tomato-cheese-oats', title: 'オートミールのトマトチーズリゾット', category: '朝食',
    flavor: 'トマト', mainIngredient: 'オートミール', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 11, maxServings: 4, portionMinutes: [9, 11, 13, 15],
    ingredients: [
      ['クイックオーツ', 60, 'g'], ['カットトマト缶', 200, 'g'], ['キャベツ', 80, 'g'],
      ['牛乳', 180, 'ml'], ['ピザ用モッツァレラ', 45, 'g'], ['オリーブ油', 8, 'g'], ['塩', 1.5, 'g'],
    ],
    steps: [
      'キャベツを洗って細かく切り、オリーブ油を熱した鍋で弱火から中火で炒め、しんなりさせる。',
      'トマトと牛乳を加え、ふつふつと煮立ったらオーツを入れる。弱火にし、袋の加熱時間を目安に、鍋底を混ぜながらオーツがやわらかくなるまで煮る。',
      'オーツがやわらかくなったら塩とチーズを混ぜる。チーズが溶けたら火を止める。',
    ],
  },
  {
    id: 'breakfast-carrot-egg-oats', title: 'にんじんと卵のオートミール雑炊', category: '朝食',
    flavor: 'だし', mainIngredient: '卵', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 12, maxServings: 4, portionMinutes: [10, 12, 14, 16],
    ingredients: [
      ['クイックオーツ', 60, 'g'], ['卵', 2, '個'], ['にんじん', 90, 'g'], ['小松菜', 70, 'g'],
      ['かつおだし（食塩不使用）', 400, 'ml'], ['しょうゆ', 8, 'g'], ['ごま油', 6, 'g'],
    ],
    steps: [
      '野菜を洗う。にんじんは薄い半月切り、小松菜は1cm幅に刻む。',
      'だしを煮立て、にんじん、小松菜の茎、葉の順に加える。にんじんがやわらかくなったらオーツとしょうゆを加え、袋の表示を目安に弱火で煮る。',
      '煮立っているところに溶き卵を細く流し、全体が固まって75℃に達してから1分以上加熱する。ごま油を回しかける。',
    ],
  },
  {
    id: 'breakfast-shirasu-daikon-oats', title: 'しらすと大根おろしのだしオーツ', category: '朝食',
    flavor: 'だし', mainIngredient: 'しらす', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 10, maxServings: 4, portionMinutes: [8, 10, 12, 14],
    ingredients: [
      ['クイックオーツ', 120, 'g'], ['釜揚げしらす', 80, 'g'], ['大根', 170, 'g'], ['しょうが', 8, 'g'],
      ['かつおだし（食塩不使用）', 360, 'ml'], ['白いりごま', 12, 'g'],
    ],
    steps: [
      '大根としょうがの皮をむいてすりおろす。だしを煮立ててオーツを入れ、袋の表示を目安に弱火で煮る。',
      'しらす、大根おろし、しょうがを加えて温め直し、器に分けてごまを散らす。',
    ],
  },
  {
    id: 'breakfast-banana-oat-pancakes', title: 'バナナとオーツのパンケーキ', category: '朝食',
    flavor: '甘め', mainIngredient: 'オートミール', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 13, maxServings: 4, portionMinutes: [10, 13, 17, 19],
    ingredients: [
      ['クイックオーツ', 120, 'g'], ['バナナ', 180, 'g'], ['卵', 2, '個'],
      ['牛乳', 100, 'ml'], ['油', 8, 'g'], ['無糖ヨーグルト', 100, 'g'],
    ],
    steps: [
      'バナナをよくつぶして卵、牛乳、オーツを混ぜ、3分ほどおいてなじませる。',
      'フライパンに油を薄く引き、1人2枚を目安に生地を薄く広げる。弱めの中火で返しながら、中心が75℃に達してから1分以上焼く。入りきらない分は分けて焼く。',
      '皿に盛り、ヨーグルトを添える。',
    ],
  },
  {
    id: 'breakfast-natto-komatsuna-oats', title: '納豆と小松菜のみそオートミール', category: '朝食',
    flavor: 'みそ', mainIngredient: '納豆', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 10, maxServings: 4, portionMinutes: [8, 10, 12, 14],
    ingredients: [
      ['クイックオーツ', 120, 'g'], ['納豆', 100, 'g'], ['小松菜', 150, 'g'],
      ['かつおだし（食塩不使用）', 340, 'ml'], ['みそ', 14, 'g'], ['白すりごま', 8, 'g'],
    ],
    steps: [
      '小松菜を洗って1cm幅に切る。だしを煮立て、茎を先に入れ、少ししてから葉とオーツを加える。',
      '袋の表示を目安に弱火で煮る。火を止めてみそを溶き、器に分けて納豆とすりごまをのせる。',
    ],
  },
  {
    id: 'breakfast-mackerel-egg-rice', title: 'さばと小松菜の卵とじ丼', category: 'ごはんもの',
    flavor: 'しょうゆ', mainIngredient: 'さば', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 13, maxServings: 4, portionMinutes: [11, 13, 16, 18],
    ingredients: [
      ['温かいごはん', 320, 'g'], ['さば水煮缶（水気を切った身）', 120, 'g'], ['卵', 2, '個'],
      ['小松菜', 100, 'g'], ['玉ねぎ', 70, 'g'], ['しょうが', 8, 'g'],
      ['かつおだし（食塩不使用）', 160, 'ml'], ['しょうゆ', 10, 'g'],
    ],
    steps: [
      '玉ねぎを薄切り、洗った小松菜を2cm幅、しょうがを細切りにする。',
      '広めの鍋かフライパンでだしとしょうゆを煮立て、玉ねぎとしょうがを煮る。玉ねぎがしんなりしたら、小松菜と粗くほぐしたさばを加える。',
      '全体が温まったら溶き卵を回し入れてふたをする。卵が固まり中心が75℃に達してから1分以上加熱し、ごはんにのせる。',
    ],
  },
  {
    id: 'breakfast-tuna-carrot-rice', title: 'ツナとにんじんのしょうが丼', category: 'ごはんもの',
    flavor: 'しょうが', mainIngredient: 'ツナ', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 11, maxServings: 4, portionMinutes: [9, 11, 13, 15],
    ingredients: [
      ['温かいごはん', 320, 'g'], ['ツナ缶（水煮）', 140, 'g'], ['にんじん', 80, 'g'], ['千切りキャベツ', 80, 'g'],
      ['しょうが', 12, 'g'], ['しょうゆ', 10, 'g'], ['ごま油', 10, 'g'], ['白いりごま', 8, 'g'],
    ],
    steps: [
      'にんじんとしょうがを細切りにする。フライパンでごま油を熱し、中火でにんじんとしょうがを炒める。',
      'にんじんがしんなりしたらキャベツとツナを汁ごと加える。水気を軽く飛ばしてしょうゆで調え、ごはんにのせてごまを散らす。',
    ],
  },
  {
    id: 'breakfast-shirasu-spinach-rice', title: 'しらすとほうれん草のだし雑炊', category: 'ごはんもの',
    flavor: 'だし', mainIngredient: 'しらす', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 12, maxServings: 4, portionMinutes: [10, 12, 14, 16],
    ingredients: [
      ['温かいごはん', 320, 'g'], ['釜揚げしらす', 70, 'g'], ['ほうれん草', 120, 'g'], ['にんじん', 60, 'g'],
      ['かつおだし（食塩不使用）', 420, 'ml'], ['しょうゆ', 5, 'g'], ['白いりごま', 12, 'g'],
    ],
    steps: [
      'ほうれん草を洗い、たっぷりの熱湯（分量外）に茎から入れて30秒ゆで、葉も沈めてさらに1〜1分半ゆでる。冷水に取って水気を絞り、2cm幅に切る。にんじんは薄いいちょう切りにする。',
      'だしを煮立て、にんじんを加えて弱火で5分ほど煮る。やわらかくなったらごはん、ほうれん草、しらす、しょうゆを加え、全体が温まり再び煮立ったら火を止めてごまを散らす。',
    ],
  },
  {
    id: 'breakfast-mackerel-daikon-udon', title: 'さばと大根おろしの温うどん', category: '麺',
    flavor: 'しょうが', mainIngredient: 'さば', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 11, maxServings: 4, portionMinutes: [9, 11, 14, 16],
    ingredients: [
      ['冷凍うどん', 400, 'g'], ['さば水煮缶（水気を切った身）', 140, 'g'], ['大根', 160, 'g'],
      ['しょうが', 10, 'g'], ['長ねぎ', 20, 'g'], ['かつおだし（食塩不使用）', 360, 'ml'], ['しょうゆ', 8, 'g'],
    ],
    steps: [
      '大根としょうがをすりおろし、長ねぎを小口切りにする。冷凍うどんは袋の表示どおりに加熱する。',
      '別の鍋でだしとしょうゆを煮立て、さばを粗くほぐして加える。再び煮立ったら1〜2分煮て、さばの中まで温める。',
      'うどんを器に分けてさばとつゆをかけ、大根おろし、しょうが、長ねぎをのせる。',
    ],
  },
  {
    id: 'breakfast-tuna-tomato-udon', title: 'ツナとトマトのレモンうどん', category: '麺',
    flavor: 'レモン', mainIngredient: 'ツナ', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 10, maxServings: 4, portionMinutes: [8, 10, 13, 15],
    ingredients: [
      ['冷凍うどん', 400, 'g'], ['ツナ缶（水煮）', 140, 'g'], ['トマト', 220, 'g'], ['青じそ', 4, '枚'],
      ['レモン汁', 12, 'g'], ['オリーブ油', 10, 'g'], ['しょうゆ', 8, 'g'], ['白いりごま', 10, 'g'],
    ],
    steps: [
      'トマトと青じそを洗う。トマトは1.5cm角、青じそは細切りにする。',
      '冷凍うどんを袋の表示どおりに加熱して水気を切る。ツナ、トマト、レモン汁、油、しょうゆを混ぜ、温かいうどんとあえる。',
      '器に分け、青じそとごまを散らす。',
    ],
  },
  {
    id: 'breakfast-mackerel-komatsuna-pasta', title: 'さばと小松菜のトマトパスタ', category: '麺',
    flavor: 'トマト', mainIngredient: 'さば', meals: ['breakfast'], difficulty: 'かんたん',
    minutes: 16, maxServings: 4, portionMinutes: [14, 16, 18, 20],
    ingredients: [
      ['スパゲッティ（乾）', 150, 'g'], ['さば水煮缶（水気を切った身）', 140, 'g'],
      ['カットトマト缶', 200, 'g'], ['小松菜', 100, 'g'], ['にんにく', 5, 'g'],
      ['オリーブ油', 10, 'g'], ['塩', 1, 'g'],
    ],
    steps: [
      'たっぷりの湯を沸かし、スパゲッティを表示どおりにゆでる。その間に、小松菜を洗って2cm幅に切り、にんにくを刻む。',
      'フライパンに油とにんにくを入れて弱火で熱す。香りが立ったら小松菜の茎、トマト、さばを入れ、さばを粗くほぐす。中火で煮立ててから2〜3分を目安に煮て、茎が柔らかくなるまで加熱する。',
      '小松菜の葉と塩を混ぜ、葉がしんなりしたら湯を切ったスパゲッティを加えてからめる。',
    ],
  },
];
