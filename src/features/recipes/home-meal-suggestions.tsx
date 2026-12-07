import { router } from 'expo-router';
import { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HomeNavigationCard, HomeNavigationRow, useHomeSupportingColor } from '@/components/home-ui';
import { AppButton, SectionHeading, typography } from '@/components/planner-ui';
import { mealLabels, recipes } from './catalog';
import { useRecipeDemo } from './demo-store';
import { recipeMinutesForServings, recommendMeals } from './recommendations';
import { openRecipe, openRecipes } from './recipe-navigation';
import { useMealPlan } from './use-meal-plan';

export function MealSuggestions({ preview }: { preview: boolean }) {
  const { profile } = useRecipeDemo(preview);
  const supportingColor = useHomeSupportingColor();
  const plan = useMealPlan(preview);
  const suggestions = useMemo(() => recommendMeals(recipes, plan, profile), [plan, profile]);
  if (!suggestions) return <HomeNavigationCard>
    <HomeNavigationRow title="料理を探す" onPress={() => openRecipes(router, preview)} />
  </HomeNavigationCard>;
  const startLabels = suggestions.choices.map(({ start }) => start !== undefined && start - plan.now >= 5 * 60_000
    ? `${new Date(start).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: plan.timeZone })}から`
    : undefined);
  const sharedStart = startLabels.length > 1 && startLabels.every(label => label === startLabels[0]) ? startLabels[0] : undefined;
  return <View style={styles.section}>
    <SectionHeading title={`${mealLabels[suggestions.meal]}のおすすめ`} level="subsection" trailing={<AppButton title="料理を探す" variant="quiet"
      compact onPress={() => openRecipes(router, preview)} />} />
    {sharedStart ? <Text style={[styles.start, { color: supportingColor }]}>{sharedStart}</Text> : null}
    <HomeNavigationCard testID="home-recipe-suggestions">
      {suggestions.choices.map(({ recipe }, index) => {
        const start = startLabels[index];
        const duration = `約${recipeMinutesForServings(recipe, profile.servings)}分`;
        return <HomeNavigationRow key={recipe.id} title={recipe.title} subtitle={sharedStart ? undefined : start} detail={duration}
          accessibilityLabel={start ? `${recipe.title}、${start} · ${duration}` : `${recipe.title}、${duration}`}
          onPress={() => openRecipe(router, recipe.id, preview, profile.servings, suggestions.meal)} />;
      })}
    </HomeNavigationCard>
  </View>;
}

const styles = StyleSheet.create({ section: { gap: 3 }, start: { ...typography.caption, marginBottom: 4 } });
