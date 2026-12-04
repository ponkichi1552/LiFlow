import type { ChoreDefinition } from '../../domain/chores/types';
import type { LaundryDryingWindow } from '../../domain/scheduling/adaptive/placement';
// Reviewed work meanings from catalog 6, not a substring match for equipment
// cleaning such as washing-machine filters. Seasonal storage never uses weather.
const weatherRecipes = new Set([7, 8, 10, 11, 15, 16, 17, 18, 21, 22, 23, 69, 72, 73, 74, 75, 76, 79, 80]
  .map(value => `liflow-catalog-6.${String(value).padStart(3, '0')}`));
export function personalChoreUsesWeather(chore: ChoreDefinition) {
  if (chore.personalSchedulingKind === 'seasonal' || chore.laundryDryingPreference === 'indoors') return false;
  return Boolean(chore.personalRecipeId && weatherRecipes.has(chore.personalRecipeId) || chore.laundryDryingPreference);
}

const laundryRecipes = new Set([7, 8, 15, 16, 17, 18, 21, 22, 23, 72, 73, 74, 75, 76, 79, 80]
  .map(value => `liflow-catalog-6.${String(value).padStart(3, '0')}`));

const longDryingRecipes = new Set(['015', '016', '017', '018', '021', '022', '023', '076', '079']
  .map(id => `liflow-catalog-6.${id}`));

export function personalLaundryDryingWindow(chore: ChoreDefinition): LaundryDryingWindow | undefined {
  if (!personalChoreUsesWeather(chore) || !choreMayNeedOutdoorLaundryDrying(chore)) return undefined;
  const recipe = chore.personalRecipeId ?? chore.id;
  return { minutes: longDryingRecipes.has(recipe) ? 360 : 240, allowsIndoor: chore.laundryDryingPreference === 'either' };
}

export function choreMayNeedOutdoorLaundryDrying(chore: ChoreDefinition) {
  if (chore.laundryDryingPreference === 'indoors') return false;
  if (chore.laundryDryingPreference || laundryRecipes.has(chore.personalRecipeId ?? chore.id.split('.').slice(-2).join('.'))) return true;
  return /(?:^洗濯$|(?:の|・)洗濯$|洗濯して干す$|^洗濯物を干す$)/u.test(chore.name.trim());
}
