import type { ChoreDefinition } from '../../domain/chores/types';
import { canonicalBuiltInChoreName } from '../../domain/chores/catalog.ts';
import { presentedChoreRecipe } from '../../domain/chores/chore-presentation.ts';
import { hasChoreScheduleSettings } from '../../domain/chores/cycle-policy.ts';
import { sharedDocumentDigest } from '../sharing/crypto.ts';

export const personalChoicePrefix = 'personal-choice:';
export const personalChoiceId = (id: string) => `${personalChoicePrefix}${id}`;
export const personalChoiceSourceId = (id: string) => id.startsWith(personalChoicePrefix) ? id.slice(personalChoicePrefix.length) : undefined;
export const sharedPersonalChoiceId = (userId: string, groupId: string, personalChoreId: string) =>
  `personal-choice.${sharedDocumentDigest({ userId, groupId, personalChoreId })}`;

const comparisonName = (name: string) => canonicalBuiltInChoreName(name).normalize('NFKC').trim();

export function matchingSharedChores(personal: Pick<ChoreDefinition, 'id' | 'name' | 'category' | 'personalRecipeId'>,
  shared: readonly Pick<ChoreDefinition, 'id' | 'name' | 'category' | 'personalRecipeId'>[]) {
  const recipe = presentedChoreRecipe(personal)?.id;
  const name = comparisonName(personal.name);
  return shared.filter(chore => recipe && presentedChoreRecipe(chore)?.id === recipe
    || comparisonName(chore.name) === name);
}

/** Only missing definitions become unchecked choices. No private history or setting is merged into the group. */
export function availablePersonalChoreChoices(userId: string, groupId: string, personal: readonly ChoreDefinition[],
  shared: readonly Pick<ChoreDefinition, 'id' | 'name' | 'category' | 'personalRecipeId'>[]) {
  const configured = personal.filter(hasChoreScheduleSettings);
  if (!configured.length) return [];
  const ids = new Set<string>();
  const recipes = new Set<string>();
  const names = new Set<string>();
  for (const chore of shared) {
    ids.add(chore.id);
    names.add(comparisonName(chore.name));
    const recipe = presentedChoreRecipe(chore);
    if (recipe) recipes.add(recipe.id);
  }
  return configured.filter(chore => {
    if (names.has(comparisonName(chore.name))) return false;
    const recipe = presentedChoreRecipe(chore);
    if (recipe && recipes.has(recipe.id)) return false;
    return !ids.size || !ids.has(sharedPersonalChoiceId(userId, groupId, chore.id));
  }).map(chore => ({ ...chore, id: personalChoiceId(chore.id), enabled: false }));
}
