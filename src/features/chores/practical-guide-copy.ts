import { builtInChoreCatalogEntry } from '../../domain/chores/catalog.ts';
import { presentedChoreRecipe, type PresentedChore } from '../../domain/chores/chore-presentation.ts';
import type { ChoreDefinition } from '../../domain/chores/types';
import { reviewedChoreGuideCopy } from './practical-guide-copy-data.ts';
import { practicalGuideSafetyCopy } from './practical-guide-safety-copy.ts';

type GuideChore = PresentedChore & Pick<ChoreDefinition, 'id' | 'customPersonal'>;
type Field = 'description' | 'instructions' | 'cautions' | 'trivia' | 'tips';
type Changes = Partial<Record<Field, readonly (readonly [before: string, after: string])[]>>;
const revisions: Readonly<Record<string, Changes>> = reviewedChoreGuideCopy;

function changesFor(chore: GuideChore): Changes | undefined {
  if (chore.archived || chore.customPersonal || chore.applianceId || chore.applianceCareSource) return undefined;
  const id = presentedChoreRecipe(chore)?.id ?? builtInChoreCatalogEntry(chore.id)?.id;
  return id ? revisions[id] : undefined;
}

export function viewedGuideLine(chore: GuideChore, field: Exclude<Field, 'trivia'>, text: string) {
  const edit = changesFor(chore)?.[field]?.find(([before]) => before === text);
  return edit ? edit[1] : practicalGuideSafetyCopy(chore, text);
}

export function viewedGuideTrivia<T extends { title: string; body: string }>(chore: GuideChore, trivia: T): T | undefined {
  const edits = changesFor(chore)?.trivia;
  const titled = trivia.title ? edits?.find(([before]) => before === `${trivia.title}：${trivia.body}`) : undefined;
  if (titled) {
    if (!titled[1]) return undefined;
    const parsed = /^([^：:]+)[：:]\s*([\s\S]*)$/u.exec(titled[1]);
    return { ...trivia, title: parsed?.[1] ?? trivia.title, body: parsed?.[2] ?? titled[1] };
  }
  const body = edits?.find(([before]) => before === trivia.body)?.[1] ?? practicalGuideSafetyCopy(chore, trivia.body);
  return body ? { ...trivia, body } : undefined;
}
