import type { ChoreDefinition } from '../../domain/chores/types';
import { normalizeSearchText } from '../../domain/search/normalized-search';
import { laundryMaterials, laundrySymbols } from './laundry-care-reference-data';
import { groupedGuideFor } from './grouped-guides';
import { practicalGuideForChore } from './practical-guide-content';
import { viewedGuideLine, viewedGuideLines, viewedGuideProcedure, viewedGuideTriviaEntries } from './practical-guide-copy';

const laundrySearchLines = ['洗濯表示', '洗濯マーク',
  ...laundrySymbols.flatMap(([, title, body]) => [title, body]), ...laundryMaterials.flat()];

export function normalizeGuideSearch(text: string) {
  return normalizeSearchText(text)
    .replace(/水垢/gu, '水あか')
    .replace(/(?:臭い|匂い)/gu, 'におい')
    .replace(/黴/gu, 'かび')
    .replace(/羊毛/gu, 'うーる')
    .replace(/絹/gu, 'しるく');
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
