import type { ChoreDefinition } from '../../domain/chores/types';
import { omitsDefaultGuide, viewedGuideLine, viewedGuideLines, viewedGuideProcedure, viewedGuideTriviaEntries } from './practical-guide-copy.ts';

const written = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const lines = (values?: readonly string[]) => values?.some(written) === true;

/** A schedule-only chore remains usable in plans and settings, without an empty library entry. */
export function hasChoreGuide(chore: Pick<ChoreDefinition, 'id' | 'category' | 'personalRecipeId' | 'archived' | 'customPersonal' | 'applianceId' | 'applianceCareSource' | 'description' | 'instructions' | 'procedureSections' | 'tools' | 'cautions' | 'trivia'>) {
  if (omitsDefaultGuide(chore)) {
    return written(viewedGuideLine(chore, 'description', chore.description))
      || viewedGuideProcedure(chore).sections.length > 0
      || viewedGuideLines(chore, 'tools', chore.tools).length > 0
      || viewedGuideLines(chore, 'cautions', chore.cautions).length > 0
      || viewedGuideTriviaEntries(chore).some(item => written(item.body));
  }
  return written(chore.description) || lines(chore.instructions) || lines(chore.tools) || lines(chore.cautions)
    || chore.procedureSections?.some(section => lines(section.steps)) === true
    || chore.trivia?.some(item => written(item.body)) === true;
}
