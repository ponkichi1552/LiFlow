import { memo, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, View, useColorScheme, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { Chevron } from '@/components/chevron';
import { NavigationSwipeExclusion } from '@/components/navigation-swipe-surface';
import { AppButton, Card, ChoiceChip, Page, ScreenHeading, SectionHeading, palette, typography } from '@/components/planner-ui';
import { plannerColorsForScheme } from '@/components/planner-theme';
import { SearchField } from '@/components/search-field';
import { SettingsSegments } from '@/components/settings-controls';
import { SettingsHeader } from '@/components/settings-header';
import { allRecipeVersions, recipeVariations, versionsFor, commonIngredients, isMeal, mealLabels, recipeCategories, recipeFlavors, recipes, type Meal, type Recipe } from './catalog';
import { useRecipeDemo } from './demo-store';
import { mealRoleLabels, recipeComposition, type MealNutrition, type MealRole } from './meal-composition';
import { mealMenuReplacements, mealRecipeMinutes, menuKey, menuVersions, selectMealMenus, suggestMealSide, type MenuSuggestion } from './meal-menus';
import { filterRecipes, rankRecipes, recipeMinutesForServings, recommendMeals, savedRecipeServings, servingOptions, toggleCooked, type MealPlan, type RecipeFilters, type RecipePreferences, type RecipeProfile, type RecipeServings } from './recommendations';
import { backFromRecipes, openRecipe, openRecipePreferences } from './recipe-navigation';
import { useMealPlan } from './use-meal-plan';

const catalogModes = [
  { id: 'all', label: 'すべて', accessibilityLabel: 'すべて' },
  { id: 'menu', label: '献立', accessibilityLabel: '献立' },
  { id: 'favorites', label: 'お気に入り', accessibilityLabel: 'お気に入り' },
] as const;
const timeOptions = [15, 25, 40] as const;
const meals = (Object.keys(mealLabels) as Meal[]).map(id => ({ id, label: mealLabels[id], accessibilityLabel: mealLabels[id] }));
type FilterPanel = 'ingredients' | 'servings' | 'minutes' | 'flavor';
const defaultFilters: Omit<RecipeFilters, 'servings'> = { query: '', ingredients: [] };
const panelNames: Record<FilterPanel, string> = { ingredients: '食材', servings: '人数', minutes: '時間', flavor: '味・難易度' };

function usePreviewRecipe() {
  return useLocalSearchParams<{ demo?: string }>().demo === 'preview';
}

function toggled<T>(items: T[], value: T) {
  return items.includes(value) ? items.filter(item => item !== value) : [...items, value];
}

function Choices<T extends string | number>({ values, label, selected, onPress, inline = false, disabled = false }: {
  values: readonly T[]; label: (value: T) => string; selected: (value: T) => boolean; onPress: (value: T) => void; inline?: boolean; disabled?: boolean;
}) {
  return <View style={[styles.chips, inline && styles.inlineChoices]}>{values.map(value => <ChoiceChip key={value} label={label(value)}
    selected={selected(value)} onPress={() => onPress(value)} compact={inline} disabled={disabled} tone="quiet" />)}</View>;
}

function RecipeRow({ recipe, roles, onPress, inMenu = false, servings = 2 }: { recipe: Recipe; roles?: MealRole[]; onPress: () => void; inMenu?: boolean; servings?: RecipeServings }) {
  const colors = plannerColorsForScheme(useColorScheme());
  const description = roles ? roles.map(role => mealRoleLabels[role]).join('・') : `${recipe.difficulty} · ${recipe.flavor}`;
  const minutes = recipeMinutesForServings(recipe, servings);
  const label = roles ? [recipe.title, description].filter(Boolean).join('、') : `${recipe.title}、約${minutes}分、${recipe.difficulty}、${recipe.flavor}`;
  return <Pressable accessibilityRole="button" accessibilityLabel={label}
    onPress={onPress} style={({ pressed }) => [styles.row, inMenu && styles.menuRowRecipe, { backgroundColor: pressed ? colors.accentSoft : colors.surface }]}>
    <View style={styles.rowText}>
      <Text style={styles.rowTitle}>{recipe.title}</Text>
      {description ? <Text style={styles.meta}>{description}</Text> : null}
    </View>
    {roles ? null : <Text style={styles.meta}>{`約${minutes}分`}</Text>}
    <Chevron />
  </Pressable>;
}

const CatalogRow = memo(function CatalogRow({ recipe, preview, servings }: { recipe: Recipe; preview: boolean; servings: RecipeServings }) {
  const portions = servings <= recipe.maxServings ? servings : recipe.maxServings;
  return <RecipeRow recipe={recipe} servings={portions} onPress={() => openRecipe(router, recipe.id, preview, portions)} />;
});

function RecipeRows({ entries, preview, servings }: { entries: readonly Recipe[]; preview: boolean; servings: RecipeServings }) {
  return <View style={styles.list}>{entries.map(recipe => <CatalogRow key={recipe.id} recipe={recipe} preview={preview} servings={servings} />)}</View>;
}

function RecipeFavoriteButton({ selected, disabled, onPress }: { selected: boolean; disabled: boolean; onPress: () => void }) {
  const colors = plannerColorsForScheme(useColorScheme());
  const materialSymbol = selected ? 'favorite' : 'favorite_border';
  return <Pressable accessibilityRole="button" accessibilityLabel={selected ? 'お気に入りから外す' : 'お気に入りに追加'}
    accessibilityState={{ selected, disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.favoriteButton, pressed && { backgroundColor: colors.accentSoft }]}>
    <SymbolView name={{ ios: selected ? 'heart.fill' : 'heart', android: materialSymbol, web: materialSymbol }}
      tintColor={disabled ? colors.disabled : colors.accentControl} size={24} />
  </Pressable>;
}

function cookingTimeLabel(plan: MealPlan, start: number, minutes: number, prefix: string) {
  const duration = `${prefix}約${minutes}分`;
  if (start - plan.now < 5 * 60_000) return duration;
  const time = new Date(start).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: plan.timeZone });
  return `${time}から · ${duration}`;
}

function RecipeMenus({ plan, profile, preview }: { plan: MealPlan; profile: RecipeProfile; preview: boolean }) {
  const [pickedMeal, setMeal] = useState<Meal>();
  const [servingOverride, setServings] = useState<RecipeServings>();
  const [showServings, setShowServings] = useState(false);
  const { fontScale } = useWindowDimensions();
  const servings = servingOverride ?? profile.servings;
  const { meal, suggestions, candidates } = useMemo(() => selectMealMenus(recipes, plan, profile, servings, pickedMeal),
    [plan, profile, servings, pickedMeal]);
  const window = plan.windows.find(window => window.meal === meal);
  const emptyMessage = !window ? `今日の${mealLabels[meal]}の時間帯は過ぎました`
    : !window.slots ? '予定の空き時間を確認できません' : '空き時間に収まる献立がありません';

  return <>
    <View style={styles.menuOptions}>
      <SettingsSegments<Meal> options={meals} value={meal} onValueChange={setMeal} tone="inset" fullWidth />
      <SectionHeading title={`${mealLabels[meal]}の献立`} level="subsection" trailing={<RecipeDisclosure title={`${servings}人分`}
        accessibilityLabel={`献立の人数、${servings}人分`} expanded={showServings} onPress={() => setShowServings(open => !open)} />} />
      {showServings ? <PortionOptions servings={servings} max={4} stacked={fontScale > 1.45}
        onChange={count => { setServings(count); setShowServings(false); }} /> : null}
    </View>
    <MealMenuResults key={`${plan.date}/${meal}/${servings}`} plan={plan} meal={meal} servings={servings} preview={preview}
      suggestions={suggestions} candidates={candidates} />
    {suggestions.length === 0 ? <View style={styles.empty}>
      <Text accessibilityLiveRegion="polite" style={styles.meta}>{emptyMessage}</Text>
    </View> : null}
  </>;
}

function MealMenuResults({ plan, meal, servings, preview, suggestions, candidates }: {
  plan: MealPlan; meal: Meal; servings: RecipeServings; preview: boolean;
  suggestions: MenuSuggestion[]; candidates: MenuSuggestion[];
}) {
  const [replacements, setReplacements] = useState<Record<string, string>>({});
  const menus = suggestions.map(suggestion => {
    const anchor = suggestion.items[0].recipe.id;
    const replacement = candidates.find(menu => menuKey(menu) === replacements[anchor]);
    return { anchor, menu: replacement ?? suggestion, replaced: Boolean(replacement) };
  });
  const replacedKeys = new Set(menus.filter(row => row.replaced).map(row => menuKey(row.menu)));
  return menus.filter(row => row.replaced || !replacedKeys.has(menuKey(row.menu))).map(({ anchor, menu }) =>
    <RecipeMenuCard key={anchor} menu={menu} candidates={candidates} plan={plan} meal={meal} servings={servings} preview={preview}
      onReplace={replacement => setReplacements(previous => {
        const key = menuKey(replacement);
        const next = { ...previous };
        for (const id of Object.keys(next)) if (next[id] === key) delete next[id];
        return { ...next, [anchor]: key };
      })} />);
}

function RecipeMenuCard({ menu: original, candidates, plan, meal, servings, preview, onReplace }: {
  menu: MenuSuggestion; candidates: MenuSuggestion[]; plan: MealPlan; meal: Meal; servings: RecipeServings;
  preview: boolean; onReplace: (menu: MenuSuggestion) => void;
}) {
  const [openSwap, setOpenSwap] = useState<string>();
  const [versionId, setVersionId] = useState<string>();
  const options = useMemo(() => menuVersions(original, plan, meal, servings), [original, plan, meal, servings]);
  const menu = options.find(option => option.items[0].recipe.id === versionId) ?? original;
  const { fontScale } = useWindowDimensions();
  const { items, start, minutes, usesCookedRice, nutrition } = menu;
  const needsWarmRice = items.some(({ recipe }) => recipe.ingredients.some(([name]) => name === '温かいごはん'));
  const prepNotes = [...new Set(items.flatMap(({ recipe }) => [recipe.menuPrepNote, servings >= 3 ? recipe.largePortionNote : undefined]).filter(Boolean))];
  const replacementChoices = useMemo(() => new Map(items.map(({ recipe }) =>
    [recipe.id, mealMenuReplacements(candidates, original, recipe.baseId ?? recipe.id)])), [candidates, items, original]);


  return <Card style={styles.menuCard}>
    <View style={styles.menuCardHeader}>
      <Text accessibilityLiveRegion="polite" style={styles.menuTime}>{cookingTimeLabel(plan, start, minutes, '合計')}</Text>
      {usesCookedRice ? <Text style={styles.meta}>{needsWarmRice ? '温かいごはんを使う' : '炊いたごはんを使う'}</Text> : null}
      {prepNotes.map(note => <Text key={note} style={styles.meta}>{note}</Text>)}
    </View>
    <View style={styles.list}>{items.map(({ recipe, roles }) => {
      const choices = replacementChoices.get(recipe.id) ?? [];
      const expanded = openSwap === recipe.id;
      return <View key={recipe.id}>
        <View style={[styles.menuRow, fontScale > 1.45 && styles.menuRowStacked]}>
          <RecipeRow recipe={recipe} roles={roles} inMenu onPress={() => openRecipe(router, recipe.id, preview, servings, meal, true)} />
          {choices.length ? <AppButton title="入れ替え" variant="quiet" compact style={styles.menuSwap}
            accessibilityLabel={`${recipe.title}を入れ替え`} accessibilityState={{ expanded }}
            onPress={() => setOpenSwap(expanded ? undefined : recipe.id)} /> : null}
        </View>
        {expanded ? <View style={styles.menuReplacementOptions}>{choices.map(({ recipe: replacement, menu: next }) => {
          const remaining = new Set(items.map(item => item.recipe.id));
          const added = next.items.filter(item => item.recipe.id !== replacement.id && !remaining.has(item.recipe.id))
            .map(item => item.recipe.title);
          const suffix = added.length ? `（${added.join('・')}付き）` : '';
          return <AppButton key={replacement.id} title={`${replacement.title}${suffix}`} variant="neutral" compact
            accessibilityLabel={`${replacement.title}に変更${suffix}`} onPress={() => { onReplace(next); setVersionId(undefined); setOpenSwap(undefined); }} />;
        })}</View> : null}
      </View>;
    })}</View>
    {options.length > 1 ? <View style={styles.menuVariants}>
      <RecipeVersions options={options.map(option => option.items[0].recipe)} selected={items[0].recipe}
        onChange={id => { setVersionId(id); setOpenSwap(undefined); }} />
    </View> : null}
    <NutritionDetails nutrition={nutrition} />
  </Card>;
}

function RecipeVersions({ options, selected, onChange }: {
  options: readonly Recipe[]; selected: Recipe; onChange: (id: string) => void;
}) {
  const { width, fontScale } = useWindowDimensions();
  return <SettingsSegments options={options.map(({ id, variation }) => ({
    id, label: variation ?? '基本', accessibilityLabel: variation ?? '基本',
  }))} value={selected.id} onValueChange={onChange} tone="inset" fullWidth stacked={width / fontScale < 345} />;
}

function NutritionDetails({ nutrition }: { nutrition: MealNutrition }) {
  const [showNutrition, setShowNutrition] = useState(false);
  const format = (value: number, unit: string) => `${Number(value.toFixed(1))}${unit}`;
  return (
    <View style={styles.menuNutrition}>
      <RecipeDisclosure title="1人分の栄養の目安" expanded={showNutrition} onPress={() => setShowNutrition(open => !open)} />
      {showNutrition ? <View style={styles.nutritionValues} accessibilityLiveRegion="polite">
        {[
          ['エネルギー', `${Math.round(nutrition.kcal)}kcal`],
          ['たんぱく質', format(nutrition.protein, 'g')], ['脂質', format(nutrition.fat, 'g')],
          ['炭水化物', format(nutrition.carbohydrate, 'g')], ['食物繊維', format(nutrition.fiber, 'g')],
          ['食塩相当量', format(nutrition.salt, 'g')], ['カルシウム', `${Math.round(nutrition.calcium)}mg`],
        ].map(([label, value]) => <View key={label} style={styles.nutritionRow}>
          <Text style={styles.meta}>{label}</Text><Text style={styles.nutritionValue}>{value}</Text>
        </View>)}
      </View> : null}
    </View>
  );
}

export function RecipeCatalogScreen() {
  const preview = usePreviewRecipe();
  const { profile, loaded, error, retry } = useRecipeDemo(preview);
  const plan = useMealPlan(preview);
  const [mode, setMode] = useState<(typeof catalogModes)[number]['id']>('all');
  const [favoriteQuery, setFavoriteQuery] = useState('');
  const favoritesOnly = mode === 'favorites';
  const menusOnly = mode === 'menu';
  const [searchFilters, setFilters] = useState<Omit<RecipeFilters, 'servings'> & { servings?: RecipeFilters['servings'] }>(defaultFilters);
  const preferredServings = savedRecipeServings(profile.servings);
  const filters = useMemo(() => ({ ...searchFilters, servings: searchFilters.servings ?? preferredServings }), [searchFilters, preferredServings]);
  const [panel, setPanel] = useState<FilterPanel | 'all'>();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const showAllFilters = panel === 'all';
  const [onlyPrepAhead, setOnlyPrepAhead] = useState(false);
  const ordered = useMemo(() => {
    const suggested = recommendMeals(recipes, plan, { ...profile, servings: filters.servings })?.choices.map(choice => choice.recipe) ?? [];
    return [...new Set([...suggested, ...rankRecipes(recipes, plan, { ...profile, servings: filters.servings }), ...recipes])];
  }, [filters.servings, plan, profile]);
  const { results, groups } = useMemo(() => {
    const results = filterRecipes(ordered, filters).filter(recipe => !onlyPrepAhead || recipe.prepAhead);
    if (filters.query.trim() || filters.flavor) {
      const shown = new Set(results.map(recipe => recipe.id));
      for (const variant of filterRecipes(recipeVariations, filters)) {
        if (variant.baseId && !shown.has(variant.baseId) && (!onlyPrepAhead || variant.prepAhead)) {
          results.push(variant);
          shown.add(variant.baseId);
        }
      }
    }
    const groups = [...new Set(results.map(recipe => recipe.category))].map(category => ({
      category, recipes: results.filter(recipe => recipe.category === category),
    }));
    return { results, groups };
  }, [filters, onlyPrepAhead, ordered]);
  const favorites = useMemo(() => allRecipeVersions.filter(recipe => profile.preferences.dishes.includes(recipe.id)), [profile.preferences.dishes]);
  const favoriteResults = useMemo(() => filterRecipes(favorites, { ...defaultFilters, query: favoriteQuery, servings: 1 }), [favoriteQuery, favorites]);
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
  const selectMode = (next: typeof mode) => {
    if (next === mode) return;
    showResults();
    setMode(next);
    scroll.current?.scrollTo({ y: 0, animated: false });
  };
  const hasFilters = Boolean(filters.ingredients.length || filters.servings !== preferredServings
    || filters.minutes || filters.flavor || filters.easy || onlyPrepAhead);
  const clearFilters = () => {
    setFilters({ ...defaultFilters, query: filters.query });
    setOnlyPrepAhead(false);
    showResults();
  };
  const choices = {
    ingredients: <Choices values={commonIngredients} label={name => name} inline={showAllFilters}
      selected={name => filters.ingredients.includes(name)} onPress={name => change('ingredients', toggled(filters.ingredients, name))} />,
    servings: <Choices values={servingOptions} label={count => `${count}人分`} inline={showAllFilters}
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
    difficulty: <ChoiceChip label="かんたん" tone="quiet" compact={showAllFilters} selected={Boolean(filters.easy)} onPress={() => change('easy', !filters.easy)} />,
  };
  const header = <View style={styles.catalogHeader}>
    <SettingsHeader title="料理を探す" wrapTitle onBack={() => backFromRecipes(router, preview, true)}
      action={{ title: '好み', accessibilityLabel: '料理の好みを設定', onPress: () => openRecipePreferences(router, preview) }} />
    <SettingsSegments options={catalogModes} value={mode} onValueChange={selectMode} tone="inset" fullWidth />
    {menusOnly ? null : <SearchField placeholder="料理名・食材で検索" accessibilityLabel="料理名・食材で検索" value={favoritesOnly ? favoriteQuery : filters.query}
      onChangeText={query => {
        if (favoritesOnly) setFavoriteQuery(query);
        else {
          change('query', query);
          setPanel(undefined);
        }
        scroll.current?.scrollTo({ y: 0, animated: false });
      }}
      onFocus={() => {
        if (!favoritesOnly) setPanel('all');
        scroll.current?.scrollTo({ y: 0, animated: false });
      }}
      onSubmitEditing={showResults} />}
  </View>;
  const contentStyle = [styles.page, styles.catalogPage];
  if (menusOnly) return <Page contentStyle={contentStyle} header={header} scrollProps={{ ref: scroll }}>
    <RecipeMenus plan={plan} profile={profile} preview={preview} />
  </Page>;
  if (favoritesOnly) return <Page keyboardAware contentStyle={contentStyle} header={header} scrollProps={{ ref: scroll }}>
    {error ? <RecipeSaveStatus error={error} onRetry={loaded ? undefined : retry} /> : null}
    {favoriteResults.length ? <RecipeRows entries={favoriteResults} preview={preview} servings={preferredServings} /> : loaded ? <View style={styles.empty}>
      <Text accessibilityLiveRegion="polite" style={styles.meta}>{favorites.length ? '条件に合うお気に入りがありません' : 'お気に入りの料理はまだありません'}</Text>
      {favorites.length ? <AppButton title="検索語を消す" variant="quiet" onPress={() => { setFavoriteQuery(''); showResults(); }} />
        : <AppButton title="料理を探す" variant="quiet" onPress={() => selectMode('all')} />}
    </View> : null}
  </Page>;
  return <Page keyboardAware contentStyle={contentStyle} header={header} scrollProps={{ ref: scroll }}>
    <View style={styles.filters}>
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
            || (key === 'servings' && filters.servings !== preferredServings) || (key === 'minutes' && Boolean(filters.minutes))
            || (key === 'flavor' && Boolean(filters.flavor || filters.easy))}
          onPress={key => {
            Keyboard.dismiss();
            setPanel(old => old === key ? undefined : key);
          }} />
        {panel ? <View style={styles.filterPanel}>
          {choices[panel]}
          {panel === 'flavor' ? choices.difficulty : null}
        </View> : null}
      </>}
    </View>
    {plan.tomorrowBusy ? <View style={styles.chips}><ChoiceChip label="明日が忙しい日の作り置き" tone="quiet" selected={onlyPrepAhead}
      onPress={() => setOnlyPrepAhead(value => !value)} /></View> : null}
    {!showAllFilters && results.length && (hasFilters || filters.query.trim()) ? <View style={styles.resultsBar}>
      <Text accessibilityLiveRegion="polite" style={styles.meta}>{results.length}件</Text>
      {hasFilters ? <AppButton title="条件を解除" variant="quiet" compact onPress={clearFilters} /> : null}
    </View> : null}
    {groups.map(group => <RecipeSection key={group.category} title={group.category}>
      <RecipeRows entries={group.recipes} preview={preview} servings={filters.servings} />
    </RecipeSection>)}
    {!results.length ? <View style={styles.empty}>
      <Text accessibilityLiveRegion="polite" style={styles.meta}>条件に合う料理がありません</Text>
      <AppButton title={hasFilters ? '条件を解除' : '検索語を消す'} variant="quiet"
        onPress={hasFilters ? clearFilters : () => { change('query', ''); showResults(); }} />
    </View> : null}
  </Page>;
}

export function RecipeDetailScreen() {
  const preview = usePreviewRecipe();
  const { id, servings: requestedServings, meal: suggestedMeal, combination } = useLocalSearchParams<{
    id: string; servings?: string; meal?: string; combination?: string;
  }>();
  const initial = allRecipeVersions.find(entry => entry.id === id);
  const options = useMemo(() => initial ? versionsFor(initial) : [], [initial]);
  const [selection, select] = useState<{ route: string; version: string }>();
  const recipe = (selection && selection.route === id && options.find(entry => entry.id === selection.version)) || initial;
  const nutrition = useMemo(() => recipe && options.length ? recipeComposition(recipe).nutrition : undefined, [recipe, options]);
  const canVary = options.length > 1 && combination !== '1';
  const [portionOverride, setServings] = useState<RecipeFilters['servings']>();
  const plan = useMealPlan(preview);
  const { date, currentMeal } = plan;
  const [meal, setMeal] = useState<Meal>(() => isMeal(suggestedMeal) ? suggestedMeal : currentMeal);
  const [openControl, setOpenControl] = useState<'meal' | 'servings'>();
  const { fontScale } = useWindowDimensions();
  const { profile, loaded, error, retry, update } = useRecipeDemo(preview);
  const servings = portionOverride ?? servingOptions.find(value => String(value) === requestedServings && value <= (recipe?.maxServings ?? 2))
    ?? (profile.servings <= (recipe?.maxServings ?? 2) ? profile.servings : 2);
  const side = useMemo(() => recipe && combination !== '1'
    ? suggestMealSide(recipes, recipe, plan, profile, meal, servings) : undefined, [recipe, combination, plan, profile, meal, servings]);
  const todaysRecords = profile.history.filter(record => record.id === recipe?.id && record.date === date);
  const cooked = todaysRecords.some(record => record.meal === meal);
  const legacyRecord = todaysRecords.some(record => !record.meal);
  const header = <SettingsHeader title="レシピ" onBack={() => backFromRecipes(router, preview)}
    trailingContent={recipe ? <RecipeFavoriteButton selected={profile.preferences.dishes.includes(recipe.id)} disabled={!loaded}
      onPress={() => update(latest => ({ ...latest, preferences: { ...latest.preferences, dishes: toggled(latest.preferences.dishes, recipe.id) } }))} /> : undefined} />;
  if (!recipe) return <Page header={header}>
    <Text accessibilityRole="alert" style={styles.meta}>このレシピは見つかりませんでした。</Text>
  </Page>;
  return <Page contentStyle={styles.page} header={header} footer={<View style={styles.footer}>
    {error ? <RecipeSaveStatus error={error} onRetry={loaded ? undefined : retry} /> : null}
    {legacyRecord ? <AppButton title="食事未指定の記録を取り消す" compact variant="quiet"
      onPress={() => update(latest => toggleCooked(latest, recipe.id, date, undefined))} /> : null}
    {openControl === 'meal' ? <SettingsSegments<Meal> options={meals} value={meal}
      onValueChange={value => { setMeal(value); setOpenControl(undefined); }} tone="inset" fullWidth /> : null}
    <View style={styles.recordActions}>
      <RecipeDisclosure title={mealLabels[meal]} accessibilityLabel={`記録する食事、${mealLabels[meal]}`}
        expanded={openControl === 'meal'} onPress={() => setOpenControl(openControl === 'meal' ? undefined : 'meal')} />
      <AppButton title={cooked ? '記録を取り消す' : '作った'} compact style={styles.recordButton}
        accessibilityLabel={cooked ? `${mealLabels[meal]}に作った記録を取り消す` : `${mealLabels[meal]}に作った料理として記録`}
        accessibilityState={{ selected: cooked }} variant={cooked ? 'secondary' : 'primary'} disabled={!loaded}
        onPress={() => update(latest => toggleCooked(latest, recipe.id, date, meal))} />
    </View>
  </View>}>
    <ScreenHeading title={canVary ? options[0].title : recipe.title} description={`約${combination === '1' ? mealRecipeMinutes(recipe, servings) : recipeMinutesForServings(recipe, servings)}分 · ${recipe.difficulty} · ${recipe.flavor}`} />
    {canVary ? <View style={styles.section}>
      <RecipeVersions options={options} selected={recipe} onChange={version => select({ route: id, version })} />
      {recipe.changeNote ? <Text style={styles.meta} accessibilityLiveRegion="polite">{recipe.changeNote}</Text> : null}
    </View> : null}
    <RecipeSection title="材料" trailing={<RecipeDisclosure title={`${servings}人分`} accessibilityLabel={`分量、${servings}人分`}
      expanded={openControl === 'servings'} onPress={() => setOpenControl(openControl === 'servings' ? undefined : 'servings')} />}>
      {openControl === 'servings' ? <PortionOptions servings={servings} max={recipe.maxServings} stacked={fontScale > 1.45}
        onChange={value => { setServings(value); setOpenControl(undefined); }} /> : null}
      <View style={styles.ingredientList}>{recipe.ingredients.map(([name, amount, unit]) => <View key={name} style={styles.ingredient}>
        <Text style={styles.ingredientName}>{name}</Text>
        <Text style={styles.quantity}>{amount === null ? unit : unit === '大さじ' || unit === '小さじ'
          ? `${unit}${amount * servings / 2}` : `${amount * servings / 2}${unit}`}</Text>
      </View>)}</View>
    </RecipeSection>
    {nutrition ? <NutritionDetails nutrition={nutrition} /> : null}
    <RecipeSection title="作り方">
      {recipe.steps.map((step, index) => <View key={step} style={styles.step}>
        <Text style={styles.stepNumber}>{index + 1}</Text>
        <Text style={styles.stepText}>{step}</Text>
      </View>)}
    </RecipeSection>
    {side ? <RecipeSection title="合わせる一品">
      <Text style={styles.meta}>{cookingTimeLabel(plan, side.start, side.minutes, '合わせて')}</Text>
      {side.usesCookedRice ? <Text style={styles.meta}>炊いたごはんを使う</Text> : null}
      <Card style={styles.menuCard}>
        <RecipeRow recipe={side.item.recipe} servings={servings} onPress={() => openRecipe(router, side.item.recipe.id, preview, servings, meal, true)} />
      </Card>
    </RecipeSection> : null}
  </Page>;
}

export function RecipePreferencesScreen() {
  const preview = usePreviewRecipe();
  const { profile, loaded, error, retry, update } = useRecipeDemo(preview);
  const [expanded, setExpanded] = useState<keyof RecipePreferences>();
  const { fontScale } = useWindowDimensions();
  const sections: { key: keyof RecipePreferences; title: string; values: string[]; label: (value: string) => string }[] = [
    { key: 'ingredients', title: '好きな食材', values: commonIngredients, label: value => value },
    { key: 'categories', title: '好きな料理のカテゴリ', values: recipeCategories, label: value => value },
    { key: 'dishes', title: '好きな料理', values: allRecipeVersions.map(recipe => recipe.id), label: value => allRecipeVersions.find(recipe => recipe.id === value)!.title },
  ];
  return <Page contentStyle={styles.page} header={<SettingsHeader title="料理の好み" onBack={() => backFromRecipes(router, preview)} />}>
    {error ? <RecipeSaveStatus error={error} onRetry={loaded ? undefined : retry} /> : null}
    <RecipeSection title="普段の人数">
      <PortionOptions servings={profile.servings} max={4} stacked={fontScale > 1.45} disabled={!loaded}
        onChange={servings => update(latest => ({ ...latest, servings }))} />
    </RecipeSection>
    <View style={styles.preferenceList}>
      {sections.map(({ key, title, values, label }) => {
        const selected = profile.preferences[key];
        return <View key={key} style={styles.preferenceSection}>
          <RecipeDisclosure title={title} detail={selected.length ? `${selected.length}件` : undefined} wide
            expanded={expanded === key} onPress={() => setExpanded(expanded === key ? undefined : key)} />
          {expanded === key ? <Choices values={values} label={label} selected={value => selected.includes(value)} disabled={!loaded}
            onPress={value => update(latest => ({ ...latest, preferences: { ...latest.preferences, [key]: toggled(latest.preferences[key], value) } }))} /> : null}
        </View>;
      })}
    </View>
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

function RecipeDisclosure({ title, detail, wide = false, accessibilityLabel, expanded, onPress }: {
  title: string; detail?: string; wide?: boolean; accessibilityLabel?: string; expanded: boolean; onPress: () => void;
}) {
  const colors = plannerColorsForScheme(useColorScheme());
  return <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
    accessibilityLabel={accessibilityLabel ?? (detail ? `${title}、${detail}` : title)} onPress={onPress}
    style={({ pressed }) => [styles.disclosure, wide && styles.wideDisclosure,
      { backgroundColor: pressed || expanded ? colors.accentSoft : colors.elevated }]}>
    <Text style={[styles.disclosureTitle, wide && styles.wideDisclosureTitle, { color: wide ? colors.ink : colors.accent }]}>{title}</Text>
    {detail ? <Text style={styles.meta}>{detail}</Text> : null}
    <Chevron direction={expanded ? 'up' : 'down'} />
  </Pressable>;
}

function PortionOptions({ servings, max, onChange, stacked, disabled }: {
  servings: RecipeServings; max: number; onChange: (servings: RecipeServings) => void; stacked: boolean; disabled?: boolean;
}) {
  return <SettingsSegments options={servingOptions.filter(count => count <= max).map(count => ({ id: String(count), label: `${count}人分`, accessibilityLabel: `${count}人分` }))}
    value={String(servings)} onValueChange={id => onChange(savedRecipeServings(Number(id)))}
    tone="inset" fullWidth stacked={stacked} disabled={disabled} />;
}

function RecipeSection({ title, children, trailing }: { title: string; children: ReactNode; trailing?: ReactNode }) {
  return <View style={styles.section}><SectionHeading title={title} level="subsection" trailing={trailing} />{children}</View>;
}

function RecipeSaveStatus({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return <View>
    <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
    {onRetry ? <AppButton title="再試行" variant="quiet" compact onPress={onRetry} /> : null}
  </View>;
}

const styles = StyleSheet.create({
  page: { gap: 22, paddingBottom: 36 },
  favoriteButton: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  catalogHeader: { width: '100%', maxWidth: 820, alignSelf: 'center', gap: 4 },
  catalogPage: { paddingTop: 8, gap: 16 },
  menuOptions: { gap: 4 },
  menuCard: { padding: 0, gap: 0, overflow: 'hidden' },
  menuCardHeader: { paddingHorizontal: 13, paddingTop: 12, paddingBottom: 5, gap: 4 },
  menuRow: { flexDirection: 'row', alignItems: 'center' },
  menuRowRecipe: { flexGrow: 1, flexShrink: 1 },
  menuRowStacked: { flexDirection: 'column', alignItems: 'stretch' },
  menuSwap: { minHeight: 44, marginEnd: 6, flexShrink: 0 },
  menuReplacementOptions: { paddingHorizontal: 13, paddingBottom: 8, gap: 6 },
  menuVariants: { paddingHorizontal: 12, paddingVertical: 6 },
  menuNutrition: { alignItems: 'flex-start', paddingHorizontal: 13, paddingBottom: 10, paddingTop: 2 },
  nutritionValues: { alignSelf: 'stretch', paddingHorizontal: 4, paddingTop: 8, gap: 5 },
  nutritionRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 8 },
  nutritionValue: { ...typography.label, color: palette.ink },
  menuTime: { ...typography.label, color: palette.ink, fontWeight: '600' },
  filters: { gap: 8 },
  resultsBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  disclosure: { minHeight: 44, paddingHorizontal: 10, borderRadius: 10, flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 },
  wideDisclosure: { gap: 8, paddingHorizontal: 12 },
  disclosureTitle: { ...typography.label, fontWeight: '600', flexShrink: 1 },
  wideDisclosureTitle: { flexGrow: 1 },
  preferenceList: { gap: 8 },
  preferenceSection: { gap: 8 },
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
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 7 },
  stepNumber: { ...typography.body, color: palette.accent, fontWeight: '700', minWidth: 15 },
  stepText: { ...typography.body, color: palette.ink, flex: 1 },
  footer: { gap: 6, paddingTop: 6 },
  recordActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  recordButton: { flexGrow: 1 },
  error: { ...typography.caption, color: palette.warning },
});
