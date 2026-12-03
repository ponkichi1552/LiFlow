import { builtInChoreCatalogEntry } from '../../domain/chores/catalog.ts';
import { presentedChoreRecipe, type PresentedChore } from '../../domain/chores/chore-presentation.ts';
import type { ChoreDefinition, ChoreTrivia } from '../../domain/chores/types';
import { reviewedChoreGuideCopy } from './practical-guide-copy-data.ts';
import { editorialGuideCopy } from './practical-guide-editorial-data.ts';
import { practicalGuideSafetyCopy } from './practical-guide-safety-copy.ts';

type GuideChore = PresentedChore & Pick<ChoreDefinition, 'id' | 'customPersonal'>;
type Field = 'description' | 'instructions' | 'cautions' | 'trivia' | 'tools' | 'tips';
type ListField = 'instructions' | 'cautions' | 'tools';
type Changes = Partial<Record<Field, readonly (readonly [before: string, after: string])[]>>;
const revisions: Readonly<Record<string, Changes>> = reviewedChoreGuideCopy;

type GuideSection = { title: string; steps: readonly string[] };
type GuideTips = readonly (readonly [title: string, body: string])[];

interface EditorialCopy {
  omitDefaultGuide?: boolean;
  description?: string;
  instructions?: readonly string[];
  tools?: readonly string[];
  cautions?: readonly string[];
  sections?: readonly GuideSection[];
  emergency?: GuideSection;
  tips?: GuideTips;
  trivia?: Readonly<Record<string, readonly [before: readonly string[], after: Readonly<ChoreTrivia> | null]>>;
  addition?: Readonly<ChoreTrivia>;
}
const editorial: Readonly<Record<string, EditorialCopy>> = editorialGuideCopy;

function recipeFor(chore: GuideChore) {
  if (chore.archived || chore.customPersonal || chore.applianceId || chore.applianceCareSource) return undefined;
  return presentedChoreRecipe(chore) ?? builtInChoreCatalogEntry(chore.id);
}

export function omitsDefaultGuide(chore: GuideChore) {
  const recipe = recipeFor(chore);
  return Boolean(recipe && editorial[recipe.id]?.omitDefaultGuide);
}

export function viewedGuideLine(chore: GuideChore, field: Exclude<Field, 'trivia'>, text: string) {
  const recipe = recipeFor(chore);
  if (recipe) {
    const description = 'scope' in recipe ? recipe.scope : recipe.description;
    const revised = editorial[recipe.id]?.description;
    if (field === 'description' && revised !== undefined && text === description) return revised;
    const edit = revisions[recipe.id]?.[field]?.find(([before]) => before === text);
    if (edit) return edit[1];
  }
  return practicalGuideSafetyCopy(chore, text);
}

export function viewedGuideLines(chore: GuideChore, field: ListField, lines: readonly string[]) {
  const recipe = recipeFor(chore);
  if (recipe) {
    const edition = editorial[recipe.id]?.[field];
    if (edition && matchesLines(lines, recipe[field])) return edition;
  }
  return lines.map(line => viewedGuideLine(chore, field, line).trim()).filter(Boolean);
}

function matchesLines(lines: readonly string[], expected: readonly string[]) {
  return lines.length === expected.length && lines.every((line, index) => line === expected[index]);
}

export function viewedGuideProcedure(chore: GuideChore & Pick<ChoreDefinition, 'instructions' | 'procedureSections'>) {
  const recipe = recipeFor(chore);
  const instructions = chore.instructions ?? [];
  // Only replace bundled procedures. A saved structured procedure takes precedence.
  const review = recipe && !chore.procedureSections?.length && matchesLines(instructions, recipe.instructions)
    ? editorial[recipe.id] : undefined;
  if (review?.sections) return { emergency: review.emergency, sections: review.sections };

  const authored = (chore.procedureSections ?? [])
    .map(({ title, steps }) => ({ title, steps: viewedGuideLines(chore, 'instructions', steps) }))
    .filter(section => section.steps.length > 0);
  if (authored.length) return { emergency: undefined, sections: authored };

  const standalone = viewedGuideLines(chore, 'instructions', instructions);
  return { emergency: review?.emergency, sections: standalone.length ? [{ title: '', steps: standalone }] : [] };
}

export function viewedGuideTips(chore: GuideChore, tips: GuideTips): GuideTips {
  const recipeId = recipeFor(chore)?.id;
  return (recipeId ? editorial[recipeId]?.tips : undefined) ?? tips.flatMap(([title, body]) => {
    const revised = viewedGuideLine(chore, 'tips', body);
    return revised ? [[title, revised] as const] : [];
  });
}

/** Personal recipes store a title and body on one line. Earlier definitions may still use that line verbatim. */
export function bundledGuideTrivia(item: { title?: string; body: string }) {
  if (item.title !== undefined) return { title: item.title, body: item.body };
  const parts = /^([^：:]+)[：:]\s*([\s\S]*)$/u.exec(item.body);
  return { title: parts?.[1] ?? '', body: parts?.[2] ?? item.body };
}

function viewedGuideTrivia(chore: GuideChore, trivia: ChoreTrivia, recipeId?: string): ChoreTrivia | undefined {
  const edits = recipeId ? revisions[recipeId]?.trivia : undefined;
  const titled = trivia.title ? edits?.find(([before]) => before === `${trivia.title}：${trivia.body}`) : undefined;
  if (titled) {
    if (!titled[1]) return undefined;
    const parsed = /^([^：:]+)[：:]\s*([\s\S]*)$/u.exec(titled[1]);
    return { ...trivia, title: parsed?.[1] ?? trivia.title, body: parsed?.[2] ?? titled[1] };
  }
  const body = edits?.find(([before]) => before === trivia.body)?.[1] ?? practicalGuideSafetyCopy(chore, trivia.body);
  return body ? { ...trivia, body } : undefined;
}

/** Presentation additions also appear on existing installations without rewriting saved work. */
export function viewedGuideTriviaEntries(chore: GuideChore & Pick<ChoreDefinition, 'trivia'>): ChoreTrivia[] {
  const recipe = recipeFor(chore);
  const recipeId = recipe?.id;
  const review = recipeId ? editorial[recipeId] : undefined;
  const entries = (chore.trivia ?? []).flatMap((item, index) => {
    const revised = viewedGuideTrivia(chore, item, recipeId);
    if (!revised) return [];
    const edit = review?.trivia?.[item.id];
    const article = edit && (edit[0].includes(item.body) || edit[0].includes(revised.body)) ? edit[1] : revised;
    if (!article) return [];
    const bundled = article !== revised && recipe?.trivia?.find(source => source.id === item.id);
    const editedTitle = bundled && item.title !== bundledGuideTrivia(bundled).title
      && (item.title || item.body !== bundled.body);
    return [{ ...article, id: item.id || String(index), title: editedTitle ? item.title : article.title }];
  });
  const addition = review?.addition;
  if (addition && !entries.some(item => item.id === addition.id)) entries.push(addition);
  return entries;
}
