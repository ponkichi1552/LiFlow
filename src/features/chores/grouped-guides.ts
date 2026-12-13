import { bundledGuideTrivia } from './practical-guide-copy.ts';
import { presentedChoreRecipe } from '../../domain/chores/chore-presentation.ts';
import type { ChoreDefinition } from '../../domain/chores/types.ts';

interface GroupedGuide {
  title: string;
  sections: readonly { title: string; lines: readonly string[] }[];
  searchTerms?: readonly string[];
  laundry?: boolean;
}

const laundryGuide: GroupedGuide = {
  title: '洗濯',
  laundry: true,
  searchTerms: ['洗濯表示', '洗濯マーク', '洗濯機', '衣類だけ', 'タオルだけ', '厚手カーテン', 'レースカーテン'],
  sections: [
    { title: '洗う・乾かす前に', lines: [
      '洗濯おけの記号と乾燥機の記号は別。四角の中の丸に×があれば、タンブル乾燥はできない。',
      '洗濯機が禁止する防水性の衣類やマットは、脱水だけでも入れない。',
      '食用油や美容オイルが付いた布は、洗濯後でも乾燥機に入れない。残った油が発火することがある。',
      '洗剤を自動投入する場合は、手動投入口から重ねて入れない。',
    ] },
    { title: '衣類・タオル', lines: [
      '濃色の新品や毛羽が出るタオルは、淡色の服や摩擦に弱い服と分ける。',
      'タオルの吸水性が落ちたときは、柔軟剤の量を減らす。干す前に振ってパイルを立てると、硬さを抑えやすい。',
      '角ハンガーは長い物を外側、短い物を中央に掛けると、内側まで風が通りやすい。',
    ] },
    { title: '寝具カバー・シーツ', lines: [
      '大きなシーツは、竿1本なら斜めに、2本ならM字に掛けると布の重なりを減らせる。',
      'ひも式の掛け布団カバーは、裏返して布団に重ね、角のひもを結んでから表に返す。',
    ] },
    { title: '毛布・タオルケット・枕', lines: [
      '毛布コースには機種別の素材・重量の上限がある。洗濯キャップや専用ネットが指定された場合は使う。電気毛布は通常の毛布と洗い方が異なる。',
      '枕カバーが洗えても、枕本体や中材、高さ調整シートは別。洗った中材は中心まで乾かしてから組み直す。',
    ] },
    { title: '厚手・レースのカーテン', lines: [
      'フックを外し、ひだに沿って蛇腹にたたむ。短い脱水を選べる場合は、表示が許す範囲で短くするとシワを抑えやすい。',
      '日差しで弱ったレースに裂けがある場合は無理に洗わない。濡れて重い厚手のカーテンはレールに掛けず、耐荷重の足りる物干しを使う。',
    ] },
    { title: 'バスマット・キッチンマット・ラグ', lines: [
      '硬い珪藻土マットは洗濯機に入れない。柔らかいタイプも、製品の手洗い・洗濯機の可否に合わせる。',
      '裏ゴム付きや厚手のマットは、洗濯機が認める素材・サイズ・重量を確認する。ぬれ干し指定のものは脱水せずに干す。',
    ] },
  ],
};

const roomGuide: GroupedGuide = {
  title: '部屋の清掃',
  sections: [
    { title: '床', lines: [
      '細かなほこりは乾いたモップで集める。畳は目に沿って吸い、毛足のあるカーペットは毛の流れと逆向きに吸う。',
      '木質床は水拭き対応の面だけ、固く絞った布で拭く。',
    ] },
    { title: '家具・棚', lines: [
      '仕上げが分からない木部は柔らかい布で乾拭きする。アルコールや薬剤付きの化学ぞうきんは使わない。',
    ] },
  ],
};

const bathroomGuide: GroupedGuide = {
  title: '浴室の清掃',
  sections: [
    { title: '浴槽・床', lines: [
      '浴槽の皮脂汚れは乾く前のほうが落としやすい。床の凹凸は、床材に合う柔らかいブラシで洗う。',
    ] },
    { title: '排水口', lines: [
      '目皿の髪は排水管へ流さない。外したトラップを正しい向きで戻し、水を流して封水を戻す。',
      '塩素系カビ取り剤は単独で使う。排水口に別の洗剤が残っているか分からないときは使わない。',
    ] },
    { title: '鏡・水栓', lines: [
      'くもり止め加工の鏡には、研磨剤や鏡クリーナーが使えない製品がある。水栓の根元の水滴を取ると水あかが付きにくい。',
    ] },
  ],
};

const sinkGuide: GroupedGuide = {
  title: 'シンクの清掃',
  sections: [
    { title: 'シンク・水栓', lines: [
      'コーティングが不明なシンクは、柔らかいスポンジと中性洗剤までにする。研磨剤や硬いスポンジは加工を傷めることがある。',
      '水栓の根元やシンク表面に水滴を残さないと、水あかが付きにくい。',
    ] },
    { title: '排水口・ごみかご', lines: [
      'ごみかごの網目に残るぬめりは柔らかいブラシで取る。',
      '塩素系の薬剤は他の洗剤と混ぜない。別の薬剤が残っているか分からないときは使わない。',
    ] },
  ],
};

export const windowTrackTerms = ['窓のレール', '窓レール', '窓のサッシ', '窓サッシ'] as const;

const windowGuide: GroupedGuide = {
  title: '窓まわりの清掃',
  searchTerms: windowTrackTerms,
  sections: [
    { title: '窓ガラス', lines: [
      '砂ぼこりを湿らせた布で先に取り除く。フィルムやコーティングがある面は、研磨剤や金属ベラでこすらない。',
      '水が乾きやすい日差しの強い時間を避け、1枚ずつ仕上げると拭き跡を抑えやすい。',
    ] },
    { title: '網戸', lines: [
      '網は強く押さえない。巻き取り式は水拭きできる機種だけ、絞った布を軽く当てる。',
    ] },
    { title: 'サッシ・レール', lines: [
      '溝と戸車が走るレール上面の砂を吸う。水抜き穴は周囲の砂や葉を取るだけにし、鋭い道具を差し込まない。',
    ] },
  ],
};

const groupedRecipes: readonly [GroupedGuide, readonly string[]][] = [
  [laundryGuide, ['007', '008', '015', '016', '017', '018', '021', '022', '023', '072', '073', '074', '075', '076', '079', '080']],
  [roomGuide, ['001', '062', '063']],
  [bathroomGuide, ['002', '064', '065', '066']],
  [sinkGuide, ['005', '067', '068']],
  [windowGuide, ['010', '069', '070', '071']],
];
const guideGroups = new Map<string, GroupedGuide>(groupedRecipes.flatMap(([guide, numbers]) =>
  numbers.map(number => [`liflow-catalog-6.${number}`, guide] as const)));

export function groupedGuideFor(chore: ChoreDefinition) {
  if (chore.archived || chore.customPersonal || chore.applianceId || chore.applianceCareSource || chore.procedureSections?.length) return undefined;
  const id = chore.id.replace(/^(personal|shared):/u, '');
  const recipe = presentedChoreRecipe({ ...chore, id });
  const guide = recipe && guideGroups.get(recipe.id);
  if (!recipe || !guide || chore.name !== recipe.name || chore.description !== recipe.scope) return undefined;
  const unchanged = (['instructions', 'tools', 'cautions'] as const).every(field => {
    const saved = chore[field];
    return saved?.length === recipe[field].length && saved.every((line, index) => line === recipe[field][index]);
  });
  if (!unchanged) return undefined;
  for (const article of chore.trivia ?? []) {
    const original = recipe.trivia.find(item => item.id === article.id);
    if (!original) return undefined;
    // Older definitions may retain the complete source line without a separate title.
    if (!article.title && article.body === original.body) continue;
    const expected = bundledGuideTrivia(original);
    if (article.title !== expected.title || article.body !== expected.body) return undefined;
  }
  return guide;
}

export function guideDisplayName(chore: ChoreDefinition) {
  return groupedGuideFor(chore)?.title ?? chore.name;
}

/** A scheduled entry keeps its own ID when it opens the common guide directly. */
export function groupGuideEntries(chores: readonly ChoreDefinition[], selectedId?: string) {
  return collectGuideEntries(chores, selectedId).entries;
}

/** Keep the original names searchable only while their unedited guides are combined. */
export function collectGuideEntries(chores: readonly ChoreDefinition[], selectedId?: string) {
  const groups = new Map<GroupedGuide, { representative: ChoreDefinition; members: ChoreDefinition[] }>();
  const rows = chores.map(chore => {
    const group = groupedGuideFor(chore);
    if (!group) return { chore };
    const existing = groups.get(group);
    if (!existing) {
      groups.set(group, { representative: chore, members: [chore] });
    } else {
      existing.members.push(chore);
      if (chore.id === selectedId) existing.representative = chore;
    }
    return { chore, group };
  });
  const labels = new Map<ChoreDefinition, { title: string; members: ChoreDefinition[] }>();
  for (const [group, { representative, members }] of groups) labels.set(representative, { title: group.title, members });
  const entries = rows.filter(({ chore, group }) => !group || groups.get(group)?.representative === chore).map(({ chore }) => chore);
  return { entries, labels };
}
