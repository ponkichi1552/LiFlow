import type { ChoreDefinition } from '../../domain/chores/types';
import { normalizeSearchText } from '../../domain/search/normalized-search';
import { laundryMaterials, laundrySymbols } from './laundry-care-reference-data';
import { practicalGuideForChore } from './practical-guide-content';
import { viewedGuideLine, viewedGuideTrivia } from './practical-guide-copy';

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
  const guide = practicalGuideForChore(chore);
  const steps = (lines: readonly string[]) => lines.map(line => viewedGuideLine(chore, 'instructions', line)).filter(line => line.trim());
  const sections = (chore.procedureSections ?? []).flatMap(section => {
    const lines = steps(section.steps);
    return lines.length ? [section.title, ...lines] : [];
  });
  return normalizeGuideSearch([
    viewedGuideLine(chore, 'description', chore.description ?? ''),
    ...(chore.tools ?? []),
    ...(sections.length ? sections : steps(chore.instructions ?? [])),
    ...(chore.cautions ?? []).map(line => viewedGuideLine(chore, 'cautions', line)),
    ...(guide?.tips.flat() ?? []),
    ...(chore.trivia ?? []).flatMap(item => {
      const revised = viewedGuideTrivia(chore, item);
      return revised ? [revised.title, revised.body] : [];
    }),
    ...(guide?.laundry ? laundrySearchLines : []),
  ].join('\n'));
}
