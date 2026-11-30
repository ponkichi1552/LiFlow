import { personalChoreRecipe, planPersonalCatalogToggles } from '../../domain/chores/personal-catalog.ts';

const windowCleaning = 'liflow-catalog-6.010';
const removeScreenCleaning = 'liflow-catalog-6.057';
const additionalPersonalTasks = new Map([[windowCleaning, removeScreenCleaning], [removeScreenCleaning, windowCleaning]]);

/** Removing the screen is separate from routine window work in the personal plan. */
export function planPersonalChoreSelection(selected: readonly string[], ids: readonly string[], enabled: boolean): string[] {
  if (!enabled || !ids.some(id => additionalPersonalTasks.has(id))) return planPersonalCatalogToggles(selected, ids, enabled);
  let next = [...selected];
  for (const id of ids) {
    const additional = additionalPersonalTasks.get(id);
    const preserve = additional !== undefined && next.includes(additional);
    next = planPersonalCatalogToggles(next, [id], true);
    if (preserve && !next.includes(additional)) next.push(additional);
  }
  if (ids.some(id => personalChoreRecipe(id) && !next.includes(id))) throw new Error('同じ作業を含む家事は、どちらか一方を選んでください。');
  return next;
}
