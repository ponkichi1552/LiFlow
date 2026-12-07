import { router } from 'expo-router';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { HomeNavigationCard, HomeNavigationRow } from '@/components/home-ui';
import { AppButton, SectionHeading } from '@/components/planner-ui';
import { recipes } from './catalog';
import { useRecipeDemo } from './demo-store';
import { homeRecipeChoices, rankRecipes } from './recommendations';
import { openRecipe, openRecipes } from './recipe-navigation';
import { useMealPlan } from './use-meal-plan';

export function MealSuggestions({ preview }: { preview: boolean }) {
  const { profile } = useRecipeDemo(preview);
  const plan = useMealPlan(preview);
  const suggestions = useMemo(() => homeRecipeChoices(rankRecipes(recipes, plan, profile)), [plan, profile]);
  if (!suggestions.length) return <HomeNavigationCard>
    <HomeNavigationRow title="料理を探す" onPress={() => openRecipes(router, preview)} />
  </HomeNavigationCard>;
  return <View style={styles.section}>
    <SectionHeading title="料理のおすすめ" level="subsection" trailing={<AppButton title="料理を探す" variant="quiet"
      compact onPress={() => openRecipes(router, preview)} />} />
    <HomeNavigationCard testID="home-recipe-suggestions">
      {suggestions.map(recipe => <HomeNavigationRow key={recipe.id} title={recipe.title} onPress={() => openRecipe(router, recipe.id, preview)} />)}
    </HomeNavigationCard>
  </View>;
}

const styles = StyleSheet.create({ section: { gap: 3 } });
