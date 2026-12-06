import { router } from 'expo-router';

export function openRecipes(preview: boolean) {
  router.push({ pathname: '/recipes', params: { demo: preview ? 'preview' : undefined } });
}

export function openRecipe(id: string, preview: boolean, servings: 1 | 2 | 4 = 2) {
  router.push({ pathname: '/recipes/[id]', params: { id, demo: preview ? 'preview' : undefined, servings: String(servings) } });
}

export function openRecipePreferences(preview: boolean) {
  router.push({ pathname: '/recipes/preferences', params: { demo: preview ? 'preview' : undefined } });
}

export function backFromRecipes(preview: boolean, fromCatalog = false) {
  if (router.canGoBack()) router.back();
  else if (fromCatalog) router.replace('/');
  else router.replace({ pathname: '/recipes', params: { demo: preview ? 'preview' : undefined } });
}
