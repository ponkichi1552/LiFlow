import type { Recipe } from './catalog.ts';

export const sideRecipes: readonly Recipe[] = [
  {
    id: 'tomato-shiso-salad', title: 'トマトの青じそあえ', category: 'スープ・副菜', flavor: 'レモン',
    mainIngredient: 'トマト', meals: [], difficulty: 'かんたん', minutes: 4, maxServings: 4,
    portionMinutes: [3, 4, 5, 5],
    ingredients: [['トマト', 180, 'g'], ['青じそ', 4, '枚'], ['レモン汁', 10, 'g'], ['オリーブ油', 1, '小さじ'], ['塩', 0.5, 'g']],
    steps: [
      'トマトと青じそを流水で洗い、水気を切る。トマトはひと口大に切り、青じそはちぎる。',
      'レモン汁に塩を溶かして油を混ぜ、食べる直前にトマトと青じそをあえる。',
    ],
  },
  {
    id: 'cabbage-nori-salad', title: 'キャベツののりあえ', category: 'スープ・副菜', flavor: 'しょうゆ・ごま',
    mainIngredient: 'キャベツ', meals: [], difficulty: 'かんたん', minutes: 4, maxServings: 4,
    portionMinutes: [3, 4, 4, 5],
    menuPrepNote: 'そのまま食べられる千切りキャベツを使う',
    ingredients: [['千切りキャベツ', 160, 'g'], ['焼きのり', 1, '枚'], ['ごま油', 1, '小さじ'], ['しょうゆ', 1, '小さじ']],
    steps: [
      'そのまま食べられる千切りキャベツをごま油としょうゆであえる。',
      '焼きのりを小さくちぎり、食べる直前に混ぜる。',
    ],
  },
  {
    id: 'carrot-lemon-salad', title: 'にんじんのレモンサラダ', category: 'スープ・副菜', flavor: 'レモン',
    mainIngredient: 'にんじん', meals: [], difficulty: 'かんたん', minutes: 5, maxServings: 4,
    portionMinutes: [4, 5, 6, 6],
    ingredients: [['にんじん', 160, 'g'], ['レモン汁', 12, 'g'], ['オリーブ油', 2, '小さじ'], ['塩', 0.5, 'g']],
    steps: [
      'にんじんを流水でよく洗い、ピーラーで薄い帯状に削る。太い帯は縦半分に切る。',
      'ボウルでレモン汁と塩を混ぜ、にんじんをあえてから油をなじませる。',
    ],
  },
  {
    id: 'daikon-sesame-salad', title: '大根のごましょうゆサラダ', category: 'スープ・副菜', flavor: 'しょうゆ・ごま',
    mainIngredient: '大根', meals: [], difficulty: 'かんたん', minutes: 5, maxServings: 4,
    portionMinutes: [4, 5, 6, 7],
    ingredients: [['大根', 160, 'g'], ['白すりごま', 1, '大さじ'], ['しょうゆ', 1, '小さじ'], ['ごま油', 1, '小さじ']],
    steps: [
      '大根を流水で洗って皮をむく。斜めに薄く切ってから、少しずつ重ねて細切りにする。',
      'ごま、しょうゆ、ごま油を混ぜておき、食べる直前に大根を加えてさっとあえる。',
    ],
  },
  {
    id: 'chickpea-carrot-salad', title: 'ひよこ豆とにんじんのサラダ', category: 'スープ・副菜', flavor: 'レモン',
    mainIngredient: 'ひよこ豆', meals: [], difficulty: 'かんたん', minutes: 5, maxServings: 4,
    portionMinutes: [4, 5, 6, 7],
    ingredients: [
      ['ひよこ豆水煮（食塩不使用・水切り後）', 120, 'g'], ['にんじん', 60, 'g'],
      ['レモン汁', 12, 'g'], ['オリーブ油', 2, '小さじ'], ['塩', 0.5, 'g'],
    ],
    steps: [
      '水煮のひよこ豆をざるに上げる。にんじんは流水で洗い、おろし器の粗い目で削る。',
      'レモン汁、油、塩を混ぜて豆とにんじんをあえる。',
    ],
  },
  {
    id: 'tomato-grated-daikon-salad', title: 'トマトのおろし大根あえ', category: 'スープ・副菜', flavor: 'しょうゆ',
    mainIngredient: 'トマト', meals: [], difficulty: 'かんたん', minutes: 5, maxServings: 4,
    portionMinutes: [4, 5, 6, 7],
    ingredients: [['トマト', 130, 'g'], ['大根', 80, 'g'], ['レモン汁', 8, 'g'], ['しょうゆ', 1, '小さじ']],
    steps: [
      'トマトと大根を流水で洗う。トマトはひと口大に切り、大根は皮をむいてすりおろす。',
      '大根おろしの余分な汁を軽く切る。しょうゆとレモン汁を混ぜ、トマトと大根おろしを加えてさっとあえる。',
    ],
  },
  {
    id: 'tomato-chilled-tofu', title: 'トマトの冷ややっこ', category: 'スープ・副菜', flavor: 'しょうゆ・ごま',
    mainIngredient: '豆腐', meals: [], difficulty: 'かんたん', minutes: 5, maxServings: 4,
    portionMinutes: [4, 5, 6, 6],
    ingredients: [['木綿豆腐', 100, 'g'], ['トマト', 150, 'g'], ['長ねぎ', 12, 'g'], ['しょうゆ', 1, '小さじ'], ['ごま油', 1, '小さじ']],
    steps: [
      '冷蔵しておいた生食できる豆腐を開け、水気を切って器に分ける。',
      '流水で洗ったトマトは角切り、長ねぎはみじん切りにする。しょうゆとごま油であえ、豆腐にのせてすぐに食べる。',
    ],
  },
  {
    id: 'cabbage-ginger-salt-salad', title: '塩もみキャベツのしょうがあえ', category: 'スープ・副菜', flavor: '塩',
    mainIngredient: 'キャベツ', meals: [], difficulty: 'かんたん', minutes: 5, maxServings: 4,
    portionMinutes: [4, 5, 6, 6],
    menuPrepNote: 'そのまま食べられる千切りキャベツを使う',
    ingredients: [['千切りキャベツ', 180, 'g'], ['しょうが', 5, 'g'], ['塩', 1, 'g'], ['レモン汁', 8, 'g']],
    steps: [
      'そのまま食べられる千切りキャベツに塩を振り、清潔な手でもむ。しんなりしたら水気を軽く絞る。',
      'しょうがをすりおろしてレモン汁とともにキャベツに混ぜ、そのまま食卓に出す。',
    ],
  },
  {
    id: 'carrot-kinpira', title: 'にんじんのきんぴら', category: 'スープ・副菜', flavor: 'しょうゆ',
    mainIngredient: 'にんじん', meals: [], difficulty: 'かんたん', minutes: 10, maxServings: 4,
    portionMinutes: [8, 10, 12, 14],
    ingredients: [
      ['にんじん', 160, 'g'], ['ごま油', 2, '小さじ'], ['しょうゆ', 1.5, '小さじ'],
      ['みりん', 2, '小さじ'], ['白いりごま', 1, '小さじ'],
    ],
    steps: [
      'にんじんは長さ4cmほどの細切りにする。広いフライパンにごま油を温め、中火でにんじんを炒める。',
      'にんじんがしんなりしたらしょうゆとみりんを回し入れ、汁気がほぼなくなるまで混ぜ、白ごまを振る。',
    ],
  },
  {
    id: 'komatsuna-carrot-ohitashi', title: '小松菜とにんじんのおひたし', category: 'スープ・副菜', flavor: 'しょうゆ',
    mainIngredient: '小松菜', meals: [], difficulty: 'かんたん', minutes: 12, maxServings: 4,
    portionMinutes: [10, 12, 14, 15],
    ingredients: [['小松菜', 130, 'g'], ['にんじん', 50, 'g'], ['かつおだし（食塩不使用）', 40, 'ml'], ['しょうゆ', 1, '小さじ']],
    steps: [
      '小松菜は根元の土まで洗い、茎と葉を分けて3cm幅に切る。にんじんは細切りにする。',
      '沸いた湯に細切りのにんじんを入れ、続いて小松菜の茎、葉を順に加える。にんじんと茎がやわらかくなり、葉がしんなりしたら冷水に取る。',
      '野菜の水気をよく切り、だしとしょうゆを合わせてあえ、器に盛る。',
    ],
  },
  {
    id: 'garlic-steamed-cabbage', title: 'キャベツのにんにく蒸し', category: 'スープ・副菜', flavor: '塩・オイル',
    mainIngredient: 'キャベツ', meals: [], difficulty: 'かんたん', minutes: 10, maxServings: 4,
    portionMinutes: [8, 10, 12, 14],
    ingredients: [['キャベツ', 200, 'g'], ['にんにく', 1, 'かけ'], ['オリーブ油', 2, '小さじ'], ['水', 40, 'ml'], ['塩', 0.5, 'g']],
    steps: [
      'キャベツは葉をひと口大、硬い芯は薄切りにする。薄切りのにんにくを油とともにフライパンに入れ、弱火で香りを出す。',
      'キャベツと水40mlを加え、ふたをして中火にかける。蒸気が出てキャベツがしんなりしてきたら上下を返し、さらに2〜3分蒸す。芯まで好みの硬さになったら塩を振る。',
    ],
  },
  {
    id: 'potato-soy-butter', title: 'じゃがいものバターしょうゆ', category: 'スープ・副菜', flavor: 'しょうゆ',
    mainIngredient: 'じゃがいも', meals: [], difficulty: 'かんたん', minutes: 16, maxServings: 4,
    portionMinutes: [14, 16, 18, 20],
    ingredients: [['じゃがいも', 200, 'g'], ['バター', 8, 'g'], ['しょうゆ', 1, '小さじ'], ['水', 400, 'ml']],
    steps: [
      'じゃがいもは皮をむき、芽は根元ごと、緑色の部分は周りまで厚く取り除く。2cm角に切る。',
      '鍋にじゃがいもとかぶるくらいの水を入れて中火にかける。沸騰したら弱火にし、竹串がすっと通るまでゆでる。',
      '湯を切って鍋に戻し、中火で鍋を揺すって水気を飛ばす。火を止め、バターとしょうゆを絡める。',
    ],
  },
  {
    id: 'daikon-dashi-simmer', title: '大根のだし煮', category: 'スープ・副菜', flavor: 'しょうゆ',
    mainIngredient: '大根', meals: [], difficulty: 'かんたん', minutes: 20, maxServings: 4,
    portionMinutes: [17, 20, 22, 24],
    ingredients: [['大根', 220, 'g'], ['かつおだし（食塩不使用）', 180, 'ml'], ['しょうゆ', 1, '小さじ'], ['みりん', 2, '小さじ']],
    steps: [
      '大根の皮をむき、厚さ7mmほどの半月切りにする。太い場合はいちょう切りにする。',
      '大根、だし、しょうゆ、みりんを小鍋に入れて中火で煮立てる。弱火にして落としぶたをし、大根に竹串がすっと通るまで煮る。',
    ],
  },
  {
    id: 'cabbage-egg-soup', title: 'キャベツのかきたまスープ', category: 'スープ・副菜', flavor: 'しょうゆ',
    mainIngredient: 'キャベツ', meals: [], difficulty: 'かんたん', minutes: 12, maxServings: 4,
    portionMinutes: [10, 12, 14, 16],
    ingredients: [
      ['キャベツ', 150, 'g'], ['卵', 1, '個'], ['中華だし（食塩不使用）', 350, 'ml'],
      ['しょうゆ', 1, '小さじ'], ['ごま油', 1, '小さじ'],
    ],
    steps: [
      'キャベツを短い細切りにする。鍋にごま油を中火で熱してキャベツをさっと炒め、だしとしょうゆを加える。煮立ったら2〜3分を目安に煮て、キャベツがしんなりするまで加熱する。',
      '汁を煮立てて溶き卵を細く流し入れる。卵に液状の部分がなくなり、汁が再び煮立ってから、ふつふつとした状態で1分以上加熱する。',
    ],
  },
  {
    id: 'tomato-onion-soup', title: 'トマトと玉ねぎのスープ', category: 'スープ・副菜', flavor: 'トマト',
    mainIngredient: 'トマト', meals: [], difficulty: 'かんたん', minutes: 13, maxServings: 4,
    portionMinutes: [11, 13, 15, 17],
    ingredients: [
      ['トマト', 130, 'g'], ['玉ねぎ', 60, 'g'], ['中華だし（食塩不使用）', 350, 'ml'],
      ['オリーブ油', 1, '小さじ'], ['塩', 0.7, 'g'],
    ],
    steps: [
      'トマトはひと口大、玉ねぎは薄切りにする。小鍋に油を温め、玉ねぎが透き通るまで炒める。',
      'だしを加えて煮立て、トマトを加えて弱めの中火で2〜3分煮る。塩で調える。',
    ],
  },
  {
    id: 'daikon-carrot-miso-soup', title: '大根とにんじんのみそ汁', category: 'スープ・副菜', flavor: 'みそ',
    mainIngredient: '大根', meals: [], difficulty: 'かんたん', minutes: 14, maxServings: 4,
    portionMinutes: [12, 14, 16, 18],
    ingredients: [['大根', 100, 'g'], ['にんじん', 60, 'g'], ['かつおだし（食塩不使用）', 350, 'ml'], ['みそ', 1.5, '大さじ']],
    steps: [
      '大根とにんじんの皮をむき、厚さ3mmほどのいちょう切りにする。',
      'だしと野菜を小鍋に入れて中火にかける。煮立ったら弱火にして5分ほど煮る。大根とにんじんに箸がすっと通るまで加熱し、火を止めてみそを溶く。',
    ],
  },
  {
    id: 'potato-onion-miso-soup', title: 'じゃがいもと玉ねぎのみそ汁', category: 'スープ・副菜', flavor: 'みそ',
    mainIngredient: 'じゃがいも', meals: [], difficulty: 'かんたん', minutes: 16, maxServings: 4,
    portionMinutes: [14, 16, 18, 20],
    ingredients: [['じゃがいも', 110, 'g'], ['玉ねぎ', 60, 'g'], ['かつおだし（食塩不使用）', 350, 'ml'], ['みそ', 1.5, '大さじ']],
    steps: [
      'じゃがいもは皮と芽の根元を除き、緑色の部分は周りまで厚くむく。厚さ8mmほどのいちょう切りにし、玉ねぎは薄切りにする。',
      '野菜とだしを中火で煮立て、弱火にしてふたをし、8〜10分を目安に煮る。じゃがいもに竹串がすっと通ったら火を止め、みそを溶く。',
    ],
  },
  {
    id: 'komatsuna-ginger-soup', title: '小松菜と長ねぎのしょうがスープ', category: 'スープ・副菜', flavor: 'しょうゆ',
    mainIngredient: '小松菜', meals: [], difficulty: 'かんたん', minutes: 11, maxServings: 4,
    portionMinutes: [9, 11, 13, 15],
    ingredients: [
      ['小松菜', 120, 'g'], ['長ねぎ', 45, 'g'], ['しょうが', 5, 'g'],
      ['中華だし（食塩不使用）', 350, 'ml'], ['しょうゆ', 1, '小さじ'], ['ごま油', 1, '小さじ'],
    ],
    steps: [
      '小松菜は根元まで洗って茎と葉を分け、3cm幅に切る。長ねぎは薄い斜め切り、しょうがは細切りにする。',
      '鍋でだしを沸かし、小松菜の茎、ねぎ、しょうがを入れて2分ほど煮る。葉を加え、しんなりしたらしょうゆとごま油で仕上げる。',
    ],
  },
];
