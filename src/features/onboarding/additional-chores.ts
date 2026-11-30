import { personalChoreRecipe } from '@/domain/chores/personal-catalog';
import type { ChoreDefinition } from '@/domain/chores/types';

/** Independent chores that can be added without configuring or replacing another chore. */
export function personalOnboardingAdditionalChores(chores: readonly ChoreDefinition[]): ChoreDefinition[] {
  return chores.filter(chore => {
    if (chore.archived || chore.requiresCycleSelection || !chore.personalRecipeId) return false;
    const recipe = personalChoreRecipe(chore.personalRecipeId);
    return recipe?.availability === 'available' && !recipe.initialEnabled && !recipe.splitParentId && !recipe.replacesRecipeIds.length
      && Object.values(recipe.modes).every(cadence => cadence.kind === 'days' || cadence.kind === 'seasonal');
  });
}
