import type { router } from 'expo-router';
import type { Meal } from './catalog';
import type { RecipeServings } from './recommendations';

type RecipeRouter = typeof router;

export function openRecipes(router: RecipeRouter, preview: boolean) {
  router.push({ pathname: '/recipes', params: { demo: preview ? 'preview' : undefined } });
}

export function openRecipe(router: RecipeRouter, id: string, preview: boolean, servings: RecipeServings, meal?: Meal, fromCombination = false) {
  router.push({ pathname: '/recipes/[id]', params: { id, demo: preview ? 'preview' : undefined, servings: String(servings), ...(meal && { meal }), ...(fromCombination && { combination: '1' }) } });
}

export function openRecipePreferences(router: RecipeRouter, preview: boolean) {
  router.push({ pathname: '/recipes/preferences', params: { demo: preview ? 'preview' : undefined } });
}

export function backFromRecipes(router: RecipeRouter, preview: boolean, fromCatalog = false) {
  if (router.canGoBack()) router.back();
  else if (fromCatalog) router.replace('/');
  else router.replace({ pathname: '/recipes', params: { demo: preview ? 'preview' : undefined } });
}
