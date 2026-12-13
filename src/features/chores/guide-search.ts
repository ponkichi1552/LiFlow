import type { ChoreDefinition } from '../../domain/chores/types';
import { normalizeSearchText, searchTerms } from '../../domain/search/normalized-search';
import { laundryMaterials, laundrySymbols } from './laundry-care-reference-data';
import { groupedGuideFor, windowTrackTerms } from './grouped-guides';
import { practicalGuideForChore } from './practical-guide-content';
import { viewedGuideLine, viewedGuideLines, viewedGuideProcedure, viewedGuideTriviaEntries } from './practical-guide-copy';

const symbolHeadings = ['洗濯表示の見方', '洗濯マーク'];
const materialHeading = '素材別の洗い方・しまい方';
const laundrySearchLines = [...symbolHeadings, materialHeading,
  ...laundrySymbols.flatMap(([, title, body]) => [title, body]), ...laundryMaterials.flat()];

export function normalizeGuideSearch(text: string) {
  return normalizeSearchText(text)
    .replace(/せんたく/gu, '洗濯')
    .replace(/ひょうじ/gu, '表示')
    .replace(/お?(?:風呂|ふろ)/gu, '浴室')
    .replace(/排水溝|はいすいこう/gu, '排水口')
    .replace(/(?:の)?(?:お?掃除|お?そうじ|清掃)(?!機|き)/gu, '清掃')
    .replace(/水垢/gu, '水あか')
    .replace(/(?:臭い|匂い)/gu, 'におい')
    .replace(/黴/gu, 'かび')
    .replace(/羊毛/gu, 'うーる')
    .replace(/絹/gu, 'しるく');
}

export function choreSearchName(name: string) {
  const label = normalizeGuideSearch(name);
  if (label.startsWith('れんじふーど')) return label + '\n換気扇 きっちん 台所';
  if (label.startsWith('浴室換気設備')) return label + '\n換気扇';
  if (name === 'サッシ・レールの清掃') return label + '\n' + normalizeGuideSearch(windowTrackTerms.join(' '));
  return label;
}

export type LaundryLookup = { section: 'symbols' | 'materials'; title?: string };

export function laundryLookupForSearch(query: string): LaundryLookup | undefined {
  // A plain chore name opens its overview. A more specific search can open a reference.
  const terms = searchTerms(normalizeGuideSearch(query)).filter(term => term !== '洗濯');
  if (!terms.length) return undefined;
  const matches = (text: string) => terms.some(term => normalizeGuideSearch(text).includes(term));
  const material = laundryMaterials.find(([title]) => matches(title));
  if (material) return { section: 'materials', title: material[0] };
  if (symbolHeadings.some(matches)) return { section: 'symbols' };
  if (matches(materialHeading)) return { section: 'materials' };
  const symbol = laundrySymbols.find(([, title]) => matches(title));
  if (symbol) return { section: 'symbols', title: symbol[1] };
  return undefined;
}

/** Search only help the reader can find in the guide, excluding internal source metadata. */
export function guideSearchText(chore: ChoreDefinition) {
  const groupedGuide = groupedGuideFor(chore);
  if (groupedGuide) return normalizeGuideSearch([
    ...groupedGuide.sections.flatMap(section => [section.title, ...section.lines]),
    ...(groupedGuide.searchTerms ?? []),
    ...(groupedGuide.laundry ? laundrySearchLines : []),
  ].join('\n'));
  const guide = practicalGuideForChore(chore);
  const { emergency, sections } = viewedGuideProcedure(chore);
  return normalizeGuideSearch([
    viewedGuideLine(chore, 'description', chore.description ?? ''),
    ...viewedGuideLines(chore, 'tools', chore.tools ?? []),
    ...(emergency ? [emergency.title, ...emergency.steps] : []),
    ...sections.flatMap(section => [section.title, ...section.steps]),
    ...viewedGuideLines(chore, 'cautions', chore.cautions ?? []),
    ...(guide?.tips.flat() ?? []),
    ...viewedGuideTriviaEntries(chore).flatMap(item => [item.title, item.body]),
    ...(guide?.laundry ? laundrySearchLines : []),
  ].join('\n'));
}
