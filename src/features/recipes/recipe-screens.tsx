import { useMemo, useState, type ReactNode } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Chevron } from '@/components/chevron';
import { NavigationSwipeExclusion } from '@/components/navigation-swipe-surface';
import { AppButton, ChoiceChip, Page, ScreenHeading, SectionHeading, palette, typography } from '@/components/planner-ui';
import { plannerColorsForScheme } from '@/components/planner-theme';
import { SearchField } from '@/components/search-field';
import { SettingsHeader } from '@/components/settings-header';
import { commonIngredients, recipeCategories, recipeFlavors, recipes, type Recipe } from './catalog';
import { useRecipeDemo } from './demo-store';
import { filterRecipes, rankRecipes, toggleCooked, type RecipeFilters, type RecipePreferences } from './recommendations';
import { backFromRecipes, openRecipe, openRecipePreferences } from './recipe-navigation';
import { useMealPlan } from './use-meal-plan';

const servingsOptions = [1, 2, 4] as const;
const timeOptions = [15, 25, 40] as const;
type FilterPanel = 'ingredients' | 'servings' | 'minutes' | 'flavor';
const defaultFilters: RecipeFilters = { query: '', ingredients: [], servings: 2 };
const panelNames: Record<FilterPanel, string> = { ingredients: '食材', servings: '人数', minutes: '時間', flavor: '味・難易度' };

function usePreviewRecipe() {
  return useLocalSearchParams<{ demo?: string }>().demo === 'preview';
}

function toggled<T>(items: T[], value: T) {
  return items.includes(value) ? items.filter(item => item !== value) : [...items, value];
}

function Choices<T extends string | number>({ values, label, selected, onPress, inline = false }: {
  values: readonly T[]; label: (value: T) => string; selected: (value: T) => boolean; onPress: (value: T) => void; inline?: boolean;
}) {
  return <View style={[styles.chips, inline && styles.inlineChoices]}>{values.map(value => <ChoiceChip key={value} label={label(value)}
    selected={selected(value)} onPress={() => onPress(value)} compact={inline} />)}</View>;
}

function RecipeRow({ recipe, onPress }: { recipe: Recipe; onPress: () => void }) {
  const colors = plannerColorsForScheme(useColorScheme());
  return <Pressable accessibilityRole="button" accessibilityLabel={`${recipe.title}、約${recipe.minutes}分、${recipe.difficulty}`}
    onPress={onPress} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.accentSoft : colors.surface }]}>
    <View style={styles.rowText}>
      <Text style={styles.rowTitle}>{recipe.title}</Text>
      <Text style={styles.meta}>{`約${recipe.minutes}分 · ${recipe.difficulty} · ${recipe.flavor}`}</Text>
    </View>
    <Chevron />
  </Pressable>;
}

export function RecipeCatalogScreen() {
  const preview = usePreviewRecipe();
  const { profile } = useRecipeDemo(preview);
  const plan = useMealPlan(preview);
  const [filters, setFilters] = useState<RecipeFilters>(defaultFilters);
  const [panel, setPanel] = useState<FilterPanel | 'all'>();
  const showAllFilters = panel === 'all';
  const [onlyPrepAhead, setOnlyPrepAhead] = useState(false);
  const { results, groups } = useMemo(() => {
    const recommended = rankRecipes(recipes, plan, profile);
    const ordered = [...recommended, ...recipes.filter(recipe => !recommended.includes(recipe))];
    const results = filterRecipes(ordered, filters).filter(recipe => !onlyPrepAhead || recipe.prepAhead);
    const groups = [...new Set(results.map(recipe => recipe.category))].map(category => ({
      category, recipes: results.filter(recipe => recipe.category === category),
    }));
    return { results, groups };
  }, [filters, onlyPrepAhead, plan, profile]);
  const change = <K extends keyof RecipeFilters,>(key: K, value: RecipeFilters[K]) =>
    setFilters(previous => ({ ...previous, [key]: value }));
  const filterLabels: Record<FilterPanel, string> = {
    ingredients: filters.ingredients.length ? `食材 ${filters.ingredients.length}種` : '食材',
    servings: `${filters.servings}人分`,
    minutes: filters.minutes ? `${filters.minutes}分以内` : '時間',
    flavor: [filters.flavor, filters.easy && 'かんたん'].filter(Boolean).join('・') || '味・難易度',
  };
  const showResults = () => {
    setPanel(undefined);
    Keyboard.dismiss();
  };
  const choices = {
    ingredients: <Choices values={commonIngredients} label={name => name} inline={showAllFilters}
      selected={name => filters.ingredients.includes(name)} onPress={name => change('ingredients', toggled(filters.ingredients, name))} />,
    servings: <Choices values={servingsOptions} label={count => `${count}人分`} inline={showAllFilters}
      selected={count => filters.servings === count} onPress={count => {
        change('servings', count);
        if (!showAllFilters) setPanel(undefined);
      }} />,
    minutes: <Choices values={timeOptions} label={minutes => `${minutes}分以内`} inline={showAllFilters}
      selected={minutes => filters.minutes === minutes} onPress={minutes => {
        change('minutes', filters.minutes === minutes ? undefined : minutes);
        if (!showAllFilters) setPanel(undefined);
      }} />,
    flavor: <Choices values={recipeFlavors} label={name => name} inline={showAllFilters}
      selected={name => filters.flavor === name} onPress={name => change('flavor', filters.flavor === name ? undefined : name)} />,
    difficulty: <ChoiceChip label="かんたん" compact={showAllFilters} selected={Boolean(filters.easy)} onPress={() => change('easy', !filters.easy)} />,
  };
  return <Page keyboardAware contentStyle={styles.page} header={<SettingsHeader title="料理を探す" wrapTitle
    onBack={() => backFromRecipes(router, preview, true)}
    action={{ title: '好み', accessibilityLabel: '料理の好みを設定', onPress: () => openRecipePreferences(router, preview) }} />}>
    <View style={styles.filters}>
      <SearchField placeholder="料理名・食材で検索" accessibilityLabel="料理名・食材で検索" value={filters.query}
        onChangeText={query => change('query', query)} onFocus={() => setPanel('all')} onSubmitEditing={showResults} />
      {showAllFilters ? <View style={styles.filterPanel}>
        <RecipeFilterRow title="食材">{choices.ingredients}</RecipeFilterRow>
        <RecipeFilterRow title="時間">{choices.minutes}</RecipeFilterRow>
        <RecipeFilterRow title="難易度">{choices.difficulty}</RecipeFilterRow>
        <RecipeFilterRow title="味">{choices.flavor}</RecipeFilterRow>
        <RecipeFilterRow title="人数">{choices.servings}</RecipeFilterRow>
        <AppButton title="結果を見る" compact variant="quiet" style={styles.showResults} onPress={showResults} />
      </View> : <>
        <Choices values={Object.keys(panelNames) as FilterPanel[]} label={key => filterLabels[key]}
          selected={key => panel === key || (key === 'ingredients' && filters.ingredients.length > 0)
            || (key === 'servings' && filters.servings !== 2) || (key === 'minutes' && Boolean(filters.minutes))
            || (key === 'flavor' && Boolean(filters.flavor || filters.easy))}
          onPress={key => setPanel(old => old === key ? undefined : key)} />
        {panel ? <View style={styles.filterPanel}>
          {choices[panel]}
          {panel === 'flavor' ? choices.difficulty : null}
        </View> : null}
      </>}
    </View>
    {plan.tomorrowBusy ? <View style={styles.chips}><ChoiceChip label="明日が忙しい日の作り置き" selected={onlyPrepAhead}
      onPress={() => setOnlyPrepAhead(value => !value)} /></View> : null}
    {groups.map(group => <RecipeSection key={group.category} title={group.category}>
      <View style={styles.list}>{group.recipes.map(recipe =>
        <RecipeRow key={recipe.id} recipe={recipe} onPress={() => openRecipe(router, recipe.id, preview, filters.servings)} />)}</View>
    </RecipeSection>)}
    {!results.length ? <View style={styles.empty}>
      <Text accessibilityLiveRegion="polite" style={styles.meta}>条件に合う料理がありません</Text>
      <AppButton title="絞り込みを解除" variant="quiet" onPress={() => { setFilters(defaultFilters); setOnlyPrepAhead(false); showResults(); }} />
    </View> : null}
  </Page>;
}

export function RecipeDetailScreen() {
  const preview = usePreviewRecipe();
  const { id, servings: requestedServings } = useLocalSearchParams<{ id: string; servings?: string }>();
  const recipe = recipes.find(entry => entry.id === id);
  const [servings, setServings] = useState<RecipeFilters['servings']>(() =>
    servingsOptions.find(value => String(value) === requestedServings && value <= (recipe?.maxServings ?? 2)) ?? 2);
  const date = useMealPlan(preview).date;
  const { profile, loaded, error, retry, update } = useRecipeDemo(preview);
  const cooked = profile.history.some(record => record.id === recipe?.id && record.date === date);
  const header = <SettingsHeader title="レシピ" onBack={() => backFromRecipes(router, preview)} />;
  if (!recipe) return <Page header={header}>
    <Text accessibilityRole="alert" style={styles.meta}>このレシピは見つかりませんでした。</Text>
  </Page>;
  return <Page contentStyle={styles.page} header={header} footer={<View style={styles.footer}>
    {error ? <RecipeSaveStatus error={error} onRetry={loaded ? undefined : retry} /> : null}
    <AppButton title={cooked ? '作った ✓' : '作った'} accessibilityLabel={cooked ? '作った記録を取り消す' : '今日作った料理として記録'}
      accessibilityState={{ selected: cooked }} variant={cooked ? 'secondary' : 'primary'} disabled={!loaded}
      onPress={() => update(latest => toggleCooked(latest, recipe.id, date))} />
  </View>}>
    <ScreenHeading title={recipe.title} description={`約${recipe.minutes}分 · ${recipe.difficulty} · ${recipe.flavor}`} />
    <RecipeSection title="材料">
      <Choices values={servingsOptions.filter(value => value <= recipe.maxServings)} label={value => `${value}人分`}
        selected={value => servings === value} onPress={setServings} />
      <View style={styles.ingredientList}>{recipe.ingredients.map(([name, amount, unit]) => <View key={name} style={styles.ingredient}>
        <Text style={styles.ingredientName}>{name}</Text>
        <Text style={styles.quantity}>{amount === null ? unit : unit === '大さじ' || unit === '小さじ'
          ? `${unit}${amount * servings / 2}` : `${amount * servings / 2}${unit}`}</Text>
      </View>)}</View>
    </RecipeSection>
    <RecipeSection title="作り方">
      {recipe.steps.map((step, index) => <View key={step} style={styles.step}>
        <Text style={styles.stepNumber}>{index + 1}</Text>
        <Text style={styles.stepText}>{step}</Text>
      </View>)}
    </RecipeSection>
  </Page>;
}

export function RecipePreferencesScreen() {
  const preview = usePreviewRecipe();
  const { profile, loaded, error, retry, update } = useRecipeDemo(preview);
  const sections: { key: keyof RecipePreferences; title: string; values: string[]; label: (value: string) => string }[] = [
    { key: 'ingredients', title: '好きな食材', values: commonIngredients, label: value => value },
    { key: 'categories', title: '好きな料理のカテゴリ', values: recipeCategories, label: value => value },
    { key: 'dishes', title: '好きな料理', values: recipes.map(recipe => recipe.id), label: value => recipes.find(recipe => recipe.id === value)!.title },
  ];
  return <Page contentStyle={styles.page} header={<SettingsHeader title="料理の好み" onBack={() => backFromRecipes(router, preview)} />}>
    {error ? <RecipeSaveStatus error={error} onRetry={loaded ? undefined : retry} /> : null}
    {sections.map(({ key, title, values, label }) => <RecipeSection key={key} title={title}>
      <View style={styles.chips}>{values.map(value => <ChoiceChip key={value} label={label(value)}
        selected={profile.preferences[key].includes(value)} disabled={!loaded}
        onPress={() => update(latest => ({ ...latest, preferences: { ...latest.preferences, [key]: toggled(latest.preferences[key], value) } }))} />)}</View>
    </RecipeSection>)}
  </Page>;
}

function RecipeFilterRow({ title, children }: { title: string; children: ReactNode }) {
  return <View style={styles.filterRow}>
    <Text accessibilityRole="header" style={styles.filterLabel}>{title}</Text>
    <NavigationSwipeExclusion style={styles.filterOptions}>
      <ScrollView horizontal keyboardShouldPersistTaps="handled" nestedScrollEnabled bounces={false}>
        {children}
      </ScrollView>
    </NavigationSwipeExclusion>
  </View>;
}

function RecipeSection({ title, children }: { title: string; children: ReactNode }) {
  return <View style={styles.section}><SectionHeading title={title} level="subsection" />{children}</View>;
}

function RecipeSaveStatus({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return <View>
    <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
    {onRetry ? <AppButton title="再試行" variant="quiet" compact onPress={onRetry} /> : null}
  </View>;
}

const styles = StyleSheet.create({
  page: { gap: 22, paddingBottom: 36 },
  filters: { gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'flex-start' },
  inlineChoices: { flexWrap: 'nowrap' },
  filterRow: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'stretch' },
  filterLabel: { ...typography.caption, color: palette.ink, fontWeight: '600', width: 50 },
  filterOptions: { flex: 1, minWidth: 0 },
  showResults: { alignSelf: 'flex-end' },
  filterPanel: { alignItems: 'flex-start', gap: 8, backgroundColor: palette.elevated, borderRadius: 12, padding: 10 },
  meta: { ...typography.caption, color: palette.muted },
  section: { gap: 7 },
  empty: { alignItems: 'center', paddingVertical: 14 },
  list: { overflow: 'hidden', borderRadius: 16, backgroundColor: palette.elevated, gap: StyleSheet.hairlineWidth },
  row: { minHeight: 56, paddingVertical: 8, paddingHorizontal: 13, flexDirection: 'row', gap: 12, alignItems: 'center' },
  rowText: { flex: 1, minWidth: 0, gap: 3 },
  rowTitle: { ...typography.body, fontWeight: '600', color: palette.ink },
  ingredientList: { backgroundColor: palette.elevated, borderRadius: 16, paddingHorizontal: 13, paddingVertical: 7, marginTop: 4 },
  ingredient: { minHeight: 34, paddingVertical: 5, flexDirection: 'row', gap: 8, justifyContent: 'space-between', alignItems: 'center' },
  ingredientName: { ...typography.body, color: palette.ink, flex: 1 },
  quantity: { ...typography.body, fontWeight: '600', color: palette.ink },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 11, paddingVertical: 5 },
  stepNumber: { ...typography.body, color: palette.accent, fontWeight: '700', minWidth: 15 },
  stepText: { ...typography.body, color: palette.ink, flex: 1 },
  footer: { gap: 6 },
  error: { ...typography.caption, color: palette.warning },
});
