import { mealDemoEnabled } from './enabled';

export function HomeMeals({ preview = false }: { preview?: boolean }) {
  if (!mealDemoEnabled) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { MealSuggestions } = require('./home-meal-suggestions') as typeof import('./home-meal-suggestions');
  return <MealSuggestions preview={preview} />;
}
