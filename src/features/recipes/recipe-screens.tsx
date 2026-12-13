import { memo, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { FlatList, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, View, useColorScheme, useWindowDimensions, type ListRenderItem } from 'react-native';
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { router, useLocalSearchParams } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { Chevron } from '@/components/chevron';
import { NavigationSwipeExclusion } from '@/components/navigation-swipe-surface';
import { AppButton, Card, ChoiceChip, NavigationHeader, Page, PageNotices, ScreenHeading, SectionHeading, palette, typography } from '@/components/planner-ui';
import { plannerColorsForScheme } from '@/components/planner-theme';
import { SafeAreaView } from '@/components/screen-safe-area';
import { finishStartupDisplay } from '@/platform/diagnostics/startup-splash';
import { SearchField } from '@/components/search-field';
import { SettingsSegments } from '@/components/settings-controls';
import { SettingsHeader } from '@/components/settings-header';
import { cuisineOptions, isSnackFilter, recipeFilterGroups, snackOptions, typeOfDish } from './catalog-classification';
import { allRecipeVersions, recipeVariations, versionsFor, commonIngredients, ingredientGroups, isMeal, mealLabels, recipeCategories, recipeDifficulties, recipeFlavors, recipes, type Meal, type Recipe } from './catalog';
import { useRecipeDemo } from './demo-store';
import { mealRoleLabels, recipeDetailNutrition, type MealNutrition, type MealRole } from './meal-composition';
import { applyMenuVersions, mealMenuReplacements, mealRecipeMinutes, menuKey, menuVersions, prepareMenuIngredients, selectMealMenus, suggestMealSide, type MenuSuggestion } from './meal-menus';
import { createRecipeSearch, matchingPreferences, menuPlan, prepareRecipeSearch, rankRecipes, recipeMinutesForServings, recommendMeals, savedRecipeServings, servingOptions, toggleCooked, type MealPlan, type RecipeFilters, type RecipePreferences, type RecipeProfile, type RecipeServings } from './recommendations';
import { backFromRecipes, openRecipe, openRecipePreferences } from './recipe-navigation';
import { useMealPlan } from './use-meal-plan';

const catalogModes = [
  { id: 'all', label: 'すべて', accessibilityLabel: 'すべて' },
  { id: 'menu', label: '献立', accessibilityLabel: '献立' },
  { id: 'favorites', label: 'お気に入り', accessibilityLabel: 'お気に入り' },
] as const;
const timeOptions = [15, 25, 40] as const;
const meals = (Object.keys(mealLabels) as Meal[]).map(id => ({ id, label: mealLabels[id], accessibilityLabel: mealLabels[id] }));
type FilterPanel = 'ingredients' | 'classification' | 'servings' | 'minutes' | 'flavor';
type SearchOptions = Omit<RecipeFilters, 'query' | 'servings'> & { servings?: RecipeServings };
const defaultFilters: SearchOptions = { ingredients: [] };
const panelNames: Record<FilterPanel, string> = { ingredients: '食材', classification: 'カテゴリ', servings: '人数', minutes: '時間', flavor: '難易度・味' };

const quickTypes = ['主菜', '副菜', '揚げ物', 'おやつ', '丼もの', 'パスタ', 'うどん', 'そば', '汁物', 'パン'];
function dishLabel(value: string) {
  return value === '汁物' ? 'スープ・汁物' : value;
}

function usePreviewRecipe() {
  return useLocalSearchParams<{ demo?: string }>().demo === 'preview';
}

function toggled<T>(items: T[], value: T) {
  return items.includes(value) ? items.filter(item => item !== value) : [...items, value];
}

function Choices<T extends string | number>({ values, label, selected, onPress, inline = false, compact = inline, disabled = false }: {
  values: readonly T[]; label: (value: T) => string; selected: (value: T) => boolean; onPress: (value: T) => void; inline?: boolean; compact?: boolean; disabled?: boolean;
}) {
  return <View style={[styles.chips, inline && styles.inlineChoices]}>{values.map(value => <ChoiceChip key={value} label={label(value)}
    selected={selected(value)} onPress={() => onPress(value)} compact={compact} disabled={disabled} tone="quiet" />)}</View>;
}

function IngredientPicker({ selected, onPress, disabled = false, inline = false }: {
  selected: string[]; onPress: (ingredient: string) => void; disabled?: boolean; inline?: boolean;
}) {
  const [group, setGroup] = useState(ingredientGroups[0]);
  const choices = <Choices values={group.items} label={name => name} selected={name => selected.includes(name)}
    onPress={onPress} disabled={disabled} inline={inline} compact={inline || group.items.length > 8} />;
  return <View style={styles.ingredientPicker}>
    <View style={styles.ingredientGroups}>
      {ingredientGroups.map(option => <Pressable key={option.title} accessibilityRole="button" accessibilityLabel={option.title}
        accessibilityState={{ selected: group === option }} onPress={() => setGroup(option)}
        style={({ pressed }) => [styles.ingredientGroup, pressed && styles.pressed]}>
        <Text style={[styles.ingredientLabel, group === option && styles.chosenMeal]}>{option.title}</Text>
        {group === option ? <View style={styles.mealIndicator} /> : null}
      </Pressable>)}
    </View>
    {inline ? <RecipeFilterRow key={group.title} title="食材">{choices}</RecipeFilterRow> : choices}
  </View>;
}

function durationText(minutes: number) {
  if (minutes < 60) return `${minutes}分`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)}時間` + (rest ? `${rest}分` : '');
}

function ingredientLabel(name: string, recipe: Recipe) {
  if (name === recipe.absorbedOil) return name + '（吸油量の目安）';
  if (name === 'はちみつ') return 'はちみつ（加熱後も1歳未満には与えない）';
  return name;
}

function portionLabel(amount: number | null, unit: string, servings: number) {
  if (amount === null) return unit;
  const value = Number((amount * servings / 2).toFixed(3));
  if (unit === '大さじ' || unit === '小さじ') return unit + value;
  if (value < 0.1 && unit === 'g') return '0.1g未満';
  return value + unit;
}

function RecipeRow({ recipe, roles, onPress, inMenu = false, minutes = recipe.minutes, hasVariations = false, grouped = false }: { recipe: Recipe; hasVariations?: boolean; roles?: MealRole[]; onPress: () => void; inMenu?: boolean; minutes?: number; grouped?: boolean }) {
  const colors = plannerColorsForScheme(useColorScheme());
  const pressedRecipe = useRef<string | null>(null);
  const description = roles ? roles.map(role => mealRoleLabels[role]).join('・') : `${recipe.difficulty} · ${recipe.flavor}`;
  const label = roles ? [recipe.title, description].filter(Boolean).join('、') : `${recipe.title}、約${durationText(minutes)}、${recipe.difficulty}、${recipe.flavor}`;
  return <Pressable accessibilityRole="button" accessibilityLabel={label}
    accessibilityHint={hasVariations ? 'アレンジも選べます' : undefined}
    onPressIn={() => { pressedRecipe.current = recipe.id; }}
    onPress={event => {
      // A touch must not open a different dish if the results changed beneath it.
      // Accessibility clicks can arrive without a corresponding touch.
      if (event?.nativeEvent?.changedTouches?.length && pressedRecipe.current !== recipe.id) return;
      onPress();
    }} style={({ pressed }) => [styles.row, inMenu && styles.menuRowRecipe, { backgroundColor: pressed ? colors.accentSoft : grouped ? colors.elevated : colors.surface }]}>
    <View style={styles.rowText}>
      <Text style={styles.rowTitle}>{recipe.title}</Text>
      {!roles ? <View style={styles.rowFacts}>
        <Text style={styles.duration}>{`約${durationText(minutes)}`}</Text>
        <Text style={styles.meta}>{description}{hasVariations ? ' · アレンジあり' : ''}</Text>
      </View> : roles.length > 0 && roles.length < 3 ? <Text style={styles.meta}>{description}</Text> : null}
    </View>
    <Chevron />
  </Pressable>;
}

const CatalogRow = memo(function CatalogRow({ recipe, preview, servings, first, last, showCategory, pending, groupSize }: {
  recipe: Recipe; preview: boolean; servings: RecipeServings; first: boolean; last: boolean; showCategory: boolean; pending: boolean;
  groupSize?: number;
}) {
  const portions = servings <= recipe.maxServings ? servings : recipe.maxServings;
  const type = typeOfDish(recipe);
  const title = dishLabel(type);
  return <>
    {showCategory ? <View style={groupSize ? styles.browseHeading : styles.category}>
      <SectionHeading title={title} level="subsection" trailing={groupSize && groupSize > previewSize ?
        <Pressable accessibilityRole="button" accessibilityLabel={`${title}をすべて見る、${groupSize}品`}
          disabled={pending} style={({ pressed }) => [styles.seeAll, pressed && styles.pressed]}
          onPress={() => router.push({ pathname: '/recipes', params: {
            section: type, servings: String(servings), demo: preview ? 'preview' : undefined,
          } })}>
          <Text style={styles.actionText}>すべて見る</Text><Chevron />
        </Pressable> : null} />
    </View> : null}
    <View pointerEvents={pending ? 'none' : 'auto'} accessibilityElementsHidden={pending}
      importantForAccessibility={pending ? 'no-hide-descendants' : 'auto'}
      style={[styles.catalogRow, !!groupSize && styles.browseCard, first && styles.firstRow, last && styles.lastRow]}>
      {!first ? <View style={styles.rule} /> : null}
      <RecipeRow recipe={recipe} grouped={!!groupSize} minutes={recipeMinutesForServings(recipe, portions)} hasVariations={!recipe.baseId && versionsFor(recipe).length > 1}
        onPress={() => openRecipe(router, recipe.id, preview, portions)} />
    </View>
  </>;
});

const recipeKey = (recipe: Recipe) => recipe.id;
// Reuse only the top results on Android. Keep distant variable-height measurements
// tied to the dish and retain identity for favorites and preference controls.
const resultKey = (recipe: Recipe, index: number) => index < 32 ? 'slot:' + index : 'dish:' + recipe.id;

function RecipeListPage({ header, listHeader, entries, empty, renderItem, scroll, pending = false, reuseResults = false, mode }: {
  mode?: CatalogMode;
  header: ReactNode; listHeader: ReactNode; entries: readonly Recipe[]; empty?: ReactNode;
  renderItem: ListRenderItem<Recipe>; scroll?: Ref<FlatList<Recipe>>; pending?: boolean; reuseResults?: boolean;
}) {
  return <SafeAreaView style={styles.safe} edges={['top']} onLayout={finishStartupDisplay}>
    <NavigationHeader>{header}</NavigationHeader>
    {mode === 'menu' ? <ScrollView contentContainerStyle={[styles.listContent, styles.catalogPage]}>
      <PageNotices />
      {listHeader}
    </ScrollView> : <FlatList key={mode} ref={scroll} data={entries} keyExtractor={reuseResults && Platform.OS === 'android' ? resultKey : recipeKey} renderItem={renderItem}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets
      contentContainerStyle={styles.listContent} windowSize={mode && Platform.OS === 'android' ? 3 : 7}
      accessibilityState={{ busy: pending }}
      ListHeaderComponent={<><PageNotices />{listHeader}</>}
      ListEmptyComponent={pending ? undefined : <>{empty}</>} />}
  </SafeAreaView>;
}

function useRecipeSearch(catalog: readonly Recipe[], includeMenus = false) {
  useEffect(() => {
    if (!catalog.length || typeof requestIdleCallback !== 'function') return;
    // Search takes priority. The menu can warm its ingredient cache within the
    // same idle budget once every recipe is ready to match.
    const tasks = includeMenus ? [prepareRecipeSearch, prepareMenuIngredients] : [prepareRecipeSearch];
    let task = 0;
    let from = 0;
    let handle: number;
    const prepare = (deadline: IdleDeadline) => {
      const until = performance.now() + Math.min(4, deadline.timeRemaining());
      do {
        from = tasks[task](catalog, from, 16);
        if (from === catalog.length) {
          task++;
          from = 0;
        }
      } while (task < tasks.length && performance.now() < until);
      if (task < tasks.length) handle = requestIdleCallback(prepare);
    };
    handle = requestIdleCallback(prepare);
    return () => cancelIdleCallback(handle);
  }, [catalog, includeMenus]);
  return useMemo(() => createRecipeSearch(catalog, true), [catalog]);
}

const previewSize = 2;

function groupRecipes(results: Recipe[], summarize: boolean, dishType?: string) {
  const groups = new Map<string, Recipe[]>();
  if (dishType === 'おやつ' || dishType === 'デザート') groups.set('お菓子', []);
  for (const recipe of results) {
    const type = typeOfDish(recipe);
    const group = groups.get(type);
    if (group) group.push(recipe);
    else groups.set(type, [recipe]);
  }
  const sizes = new Map<string, number>();
  const entries: Recipe[] = [];
  for (const [type, group] of groups) {
    if (summarize && groups.size > 1) {
      sizes.set(type, group.length);
      entries.push(...group.slice(0, previewSize));
    } else {
      for (const recipe of group) entries.push(recipe);
    }
  }
  return { entries, sizes, total: results.length };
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
  const duration = `${prefix}約${durationText(minutes)}（準備・片付け込み）`;
  if (start - plan.now < 5 * 60_000) return duration;
  const time = new Date(start).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: plan.timeZone });
  return `${time}〜 ${duration}`;
}

function RecipeMenus({ plan: today, profile, preview }: { plan: MealPlan; profile: RecipeProfile; preview: boolean }) {
  const [pickedMeal, setMeal] = useState<Meal>();
  const [servingOverride, setServings] = useState<RecipeServings>();
  const [showServings, setShowServings] = useState(false);
  const { width, fontScale } = useWindowDimensions();
  const stackControls = fontScale > 1.35 || width / fontScale < (today.windows.length ? 365 : 395);
  const servings = servingOverride ?? profile.servings;
  const plan = useMemo(() => menuPlan(today, pickedMeal), [today, pickedMeal]);
  const { meal, suggestions, candidates } = useMemo(() => selectMealMenus(recipes, plan, profile, servings, pickedMeal),
    [plan, profile, servings, pickedMeal]);
  const window = plan.windows.find(window => window.meal === meal);
  const emptyMessage = !window?.slots ? '予定の空き時間を確認できません' : '空き時間に収まる献立がありません';

  return <>
    <View style={styles.menuOptions}>
      <View style={[styles.mealControls, stackControls && styles.menuRowStacked]}>
        <View style={[styles.mealTabs, !stackControls && styles.inlineTabs]}>
          {meals.map(({ id, label }) => {
            const tomorrow = !today.windows.some(window => window.meal === id);
            return <Pressable key={id} accessibilityRole="button" accessibilityLabel={label}
              accessibilityValue={{ text: tomorrow ? '明日' : '今日' }}
              accessibilityState={{ selected: id === meal }} onPress={() => { setMeal(id); setShowServings(false); }}
              style={({ pressed }) => [styles.mealTab, tomorrow && styles.nextMealTab, pressed && styles.pressed]}>
              <Text style={[styles.mealLabel, id === meal && styles.chosenMeal]}>{tomorrow ? `明日の${label}` : label}</Text>
              {id === meal ? <View style={styles.mealIndicator} /> : null}
            </Pressable>;
          })}
        </View>
        <RecipeDisclosure title={`${servings}人分`} accessibilityLabel={`献立の人数、${servings}人分`}
          expanded={showServings} onPress={() => setShowServings(open => !open)} />
      </View>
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
  const [selected, setSelected] = useState<Recipe[]>([]);
  const menu = useMemo(() => applyMenuVersions(original, selected, plan, meal, servings) ?? original,
    [original, selected, plan, meal, servings]);
  const { fontScale } = useWindowDimensions();
  const { items, start, minutes, usesCookedRice, nutrition } = menu;
  const needsWarmRice = items.some(({ recipe }) => recipe.ingredients.some(([name]) => name === '温かいごはん'));
  const prepNotes = [...new Set(items.flatMap(({ recipe }) => [recipe.menuPrepNote, servings >= 3 ? recipe.largePortionNote : undefined]).filter(Boolean))];
  const replacementChoices = useMemo(() => new Map(items.map(({ recipe }) =>
    [recipe.id, mealMenuReplacements(candidates, original, recipe.baseId ?? recipe.id)])), [candidates, items, original]);

  return <Card style={styles.menuCard}>
    <View style={styles.menuCardHeader}>
      <SymbolView name={{ ios: 'clock', android: 'schedule', web: 'schedule' }} size={16} tintColor={palette.accentControl} />
      <Text accessibilityLiveRegion="polite" style={styles.menuTime}>{cookingTimeLabel(plan, start, minutes, '合計')}</Text>
    </View>
    <View>{items.map(({ recipe, roles }, index) => {
      const options = menuVersions(menu, plan, meal, servings, index);
      const choices = replacementChoices.get(recipe.id) ?? [];
      const expanded = openSwap === recipe.id;
      return <View key={recipe.baseId ?? recipe.id}>
        {index > 0 ? <View style={styles.rule} /> : null}
        <View style={[styles.menuRow, fontScale > 1.35 && styles.menuRowStacked]}>
          <RecipeRow recipe={recipe} roles={roles} inMenu onPress={() => openRecipe(router, recipe.id, preview, servings, meal, true)} />
          {choices.length ? <Pressable accessibilityRole="button"
            accessibilityLabel={`${recipe.title}を入れ替え`} accessibilityState={{ expanded }}
            style={({ pressed }) => [styles.menuSwap, (pressed || expanded) && styles.pressed]}
            onPress={() => setOpenSwap(expanded ? undefined : recipe.id)}>
            <SymbolView name={{ ios: 'arrow.left.arrow.right', android: 'swap_horiz', web: 'swap_horiz' }}
              size={17} tintColor={palette.accentControl} />
            <Text style={styles.actionText}>{expanded ? '閉じる' : '入れ替え'}</Text>
          </Pressable> : null}
        </View>
        {expanded ? <View style={styles.menuReplacementOptions}>{choices.map(({ recipe: replacement, menu: next }) => {
          const remaining = new Set(original.items.map(item => item.recipe.id));
          const added = next.items.filter(item => item.recipe.id !== replacement.id && !remaining.has(item.recipe.id))
            .map(item => item.recipe.title);
          const suffix = added.length ? `（${added.join('・')}付き）` : '';
          return <AppButton key={replacement.id} title={`${replacement.title}${suffix}`} variant="neutral" compact
            accessibilityLabel={`${replacement.title}に変更${suffix}`} onPress={() => {
              onReplace(next);
              setSelected(items.map(item => item.recipe).filter(r => next.items.some(item => item.recipe.id === r.baseId)));
              setOpenSwap(undefined);
            }} />;
        })}</View> : null}
        {options.length > 1 ? <View style={styles.menuVariants}>
          <RecipeVersions options={options.map(option => option.items[index].recipe)} selected={recipe}
            onChange={id => {
              const next = options.find(option => option.items[index].recipe.id === id);
              if (next) setSelected(next.items.map(item => item.recipe).filter(r => r.baseId));
              setOpenSwap(undefined);
            }} />
        </View> : null}
      </View>;
    })}</View>
    {usesCookedRice || prepNotes.length ? <View style={styles.prepNotes}>
      {usesCookedRice ? <Text style={styles.meta}>{needsWarmRice ? '温かいごはんを使う' : '炊いたごはんを使う'}</Text> : null}
      {prepNotes.map(note => <Text key={note} style={styles.meta}>{note}</Text>)}
    </View> : null}
    <View style={styles.rule} />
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

function NutritionDetails({ nutrition, estimate = false }: { nutrition: MealNutrition; estimate?: boolean }) {
  const [showNutrition, setShowNutrition] = useState(false);
  const format = (value: number, unit: string) => `${Number(value.toFixed(1))}${unit}`;
  return (
    <View style={styles.menuNutrition}>
      <Pressable accessibilityRole="button" accessibilityLabel="1人分の栄養の目安" accessibilityState={{ expanded: showNutrition }}
        accessibilityValue={{ text: `${Math.round(nutrition.kcal)}kcal` }} onPress={() => setShowNutrition(open => !open)}
        style={({ pressed }) => [styles.nutritionToggle, pressed && styles.pressed]}>
        <Text style={[styles.meta, { flexGrow: 1 }]}>1人分の栄養{estimate ? '（概算）' : ''}</Text>
        <Text style={styles.actionText}>{estimate ? '約' : ''}{Math.round(nutrition.kcal)}kcal</Text>
        <Chevron direction={showNutrition ? 'up' : 'down'} />
      </Pressable>
      {showNutrition ? <View style={styles.nutritionValues} accessibilityLiveRegion="polite">
        {[
          ['たんぱく質', format(nutrition.protein, 'g')], ['脂質', format(nutrition.fat, 'g')],
          ['炭水化物', format(nutrition.carbohydrate, 'g')], [nutrition.partialFiber ? '食物繊維（判明分）' : '食物繊維', format(nutrition.fiber, 'g')],
          ['食塩相当量', format(nutrition.salt, 'g')], ['カルシウム', `${Math.round(nutrition.calcium)}mg`],
        ].map(([label, value]) => <View key={label} style={styles.nutritionRow}>
          <Text style={styles.meta}>{label}</Text><Text style={styles.nutritionValue}>{value}</Text>
        </View>)}
      </View> : null}
    </View>
  );
}

type CatalogMode = (typeof catalogModes)[number]['id'];

function CatalogTabs({ mode, select, position }: {
  mode: CatalogMode; select: (mode: CatalogMode) => void; position: SharedValue<number>;
}) {
  const colors = plannerColorsForScheme(useColorScheme());
  const indicator = useAnimatedStyle(() => ({
    transform: [{ translateX: `${position.get() * 100}%` as const }],
  }));
  return <View style={styles.catalogTabs}>
    <View pointerEvents="none" style={[styles.tabTrack, { backgroundColor: colors.border }]} />
    <Animated.View pointerEvents="none" style={[styles.tabSlot, indicator]}>
      <View style={[styles.tabSelection, { backgroundColor: colors.accentSoft }]} />
    </Animated.View>
    {catalogModes.map(({ id, label }) => <Pressable key={id} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ selected: id === mode }} style={styles.catalogTab}
      onPress={() => select(id)}>
      <Text style={[styles.tabLabel, { color: id === mode ? colors.accent : colors.ink }, id === mode && styles.chosenMeal]}>{label}</Text>
    </Pressable>)}
  </View>;
}

export function RecipeCatalogScreen() {
  const preview = usePreviewRecipe();
  const params = useLocalSearchParams<{ section?: string; servings?: string }>();
  const section = useMemo(() => params.section && recipes.some(recipe => typeOfDish(recipe) === params.section)
    ? params.section : undefined, [params.section]);
  const { profile, loaded, error, retry } = useRecipeDemo(preview);
  const plan = useMealPlan(preview);
  const colors = plannerColorsForScheme(useColorScheme());
  const [mode, setMode] = useState<CatalogMode>('all');
  const [query, setQuery] = useState('');
  const [favoriteQuery, setFavoriteQuery] = useState('');
  const appliedQuery = useDeferredValue(query);
  const appliedFavoriteQuery = useDeferredValue(favoriteQuery);
  const favoritesOnly = mode === 'favorites';
  const menusOnly = mode === 'menu';
  const [searchFilters, setFilters] = useState<SearchOptions>(defaultFilters);
  const preferredServings = section && params.servings ? savedRecipeServings(Number(params.servings)) : savedRecipeServings(profile.servings);
  const filters = useMemo(() => ({ ...searchFilters, query: appliedQuery, servings: searchFilters.servings ?? preferredServings }),
    [searchFilters, appliedQuery, preferredServings]);
  const [panel, setPanel] = useState<FilterPanel | 'all'>();
  const scroll = useRef<FlatList<Recipe>>(null);
  const showAllFilters = panel === 'all';
  const [allTypes, setAllTypes] = useState(false);
  const [onlyPrepAhead, setOnlyPrepAhead] = useState(false);
  const ordered = useMemo(() => {
    const suggested = recommendMeals(recipes, plan, { ...profile, servings: filters.servings })?.choices.map(choice => choice.recipe) ?? [];
    const ranked = [...new Set([...suggested, ...rankRecipes(recipes, plan, { ...profile, servings: filters.servings }), ...recipes])];
    return section ? ranked.filter(recipe => typeOfDish(recipe) === section) : ranked;
  }, [filters.servings, plan, profile, section]);
  const search = useRecipeSearch(ordered, true);
  const searchVariations = useRecipeSearch(recipeVariations);
  const { entries: results, sizes, total } = useMemo(() => {
    const matches = search(filters);
    const results = onlyPrepAhead ? matches.filter(recipe => recipe.prepAhead) : matches;
    if (filters.query.trim() || filters.flavor || filters.cuisine || filters.dishType || filters.ingredients.length) {
      const shown = new Set(results.map(recipe => recipe.id));
      for (const variant of searchVariations(filters)) {
        if (section && typeOfDish(variant) !== section) continue;
        if (variant.baseId && !shown.has(variant.baseId) && (!onlyPrepAhead || variant.prepAhead)) {
          results.push(variant);
          shown.add(variant.baseId);
        }
      }
    }
    const summarize = !section && !onlyPrepAhead && !filters.query.trim() && !filters.ingredients.length
      && !filters.cuisine && !filters.dishType && !filters.minutes && !filters.flavor && !filters.difficulty;
    return groupRecipes(results, summarize, filters.dishType);
  }, [filters, onlyPrepAhead, search, searchVariations, section]);
  const favorites = useMemo(() => {
    const ids = new Set(profile.preferences.dishes);
    return ids.size ? allRecipeVersions.filter(recipe => ids.has(recipe.id)) : [];
  }, [profile.preferences.dishes]);
  const searchFavorites = useRecipeSearch(favorites);
  const favoriteResults = useMemo(() => searchFavorites({ ...defaultFilters, query: appliedFavoriteQuery, servings: 1 }),
    [appliedFavoriteQuery, searchFavorites]);
  const change = <K extends keyof SearchOptions,>(key: K, value: SearchOptions[K]) =>
    setFilters(previous => ({ ...previous, [key]: value }));
  const { width, fontScale } = useWindowDimensions();
  const twoRows = width / fontScale < 385;
  const selectedConditions = [...filters.ingredients, filters.cuisine, filters.dishType, filters.minutes && `${filters.minutes}分以内`,
    filters.difficulty, filters.flavor].filter(Boolean).join('・');
  const filterLabels: Record<FilterPanel, string> = {
    ingredients: filters.ingredients.length ? `食材 ${filters.ingredients.length}種` : '食材',
    servings: `${filters.servings}人分`,
    minutes: filters.minutes ? `${filters.minutes}分以内` : '時間',
    classification: section ? 'ジャンル' : panelNames.classification,
    flavor: panelNames.flavor,
  };
  const showResults = () => {
    setPanel(undefined);
    Keyboard.dismiss();
  };
  const reduceMotion = useReducedMotion();
  const tabPosition = useSharedValue(0);
  const requestedMode = useRef(mode);
  const selectMode = (next: CatalogMode) => {
    if (next === requestedMode.current) return;
    requestedMode.current = next;
    const index = catalogModes.findIndex(option => option.id === next);
    // Start feedback on the UI thread before rendering the next list.
    tabPosition.set(reduceMotion ? index : withTiming(index, {
      duration: 155, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System,
    }));
    showResults();
    setMode(next);
  };
  const hasFilters = Boolean(filters.ingredients.length || filters.servings !== preferredServings
    || filters.minutes || filters.flavor || filters.difficulty || filters.cuisine || filters.dishType || onlyPrepAhead);
  const clearFilters = () => {
    setFilters(defaultFilters);
    setAllTypes(false);
    setOnlyPrepAhead(false);
    showResults();
  };
  const snackMode = isSnackFilter(filters.dishType);
  const chooseType = (type: string) => {
    change('dishType', filters.dishType === type ? undefined : type);
    if (type !== 'おやつ') setAllTypes(false);
  };
  const cuisines = <RecipeFilterRow title="ジャンル">
      <Choices values={cuisineOptions} label={value => value} inline
        selected={value => filters.cuisine === value} onPress={value => change('cuisine', filters.cuisine === value ? undefined : value)} />
    </RecipeFilterRow>;
  const classification = section ? cuisines : <>
    {cuisines}
    <View style={styles.filterDivider} />
    {allTypes ? recipeFilterGroups.map(([title, values]) =>
      <View key={title} style={styles.categoryGroup}>
        <Text accessibilityRole="header" style={styles.shortcutText}>{title}</Text>
        <Choices<string> values={values} label={dishLabel} compact
          selected={value => filters.dishType === value} onPress={chooseType} />
      </View>) : <Choices<string> values={quickTypes} label={dishLabel} compact
        selected={value => value === 'おやつ' ? snackMode : filters.dishType === value}
        onPress={value => {
          if (value === 'おやつ' && snackMode) change('dishType', undefined);
          else chooseType(value);
        }} />}
    {snackMode ? <>
      <View style={styles.filterDivider} />
      <Choices<string> values={snackOptions} compact label={value => value}
        selected={value => filters.dishType === value}
        onPress={value => change('dishType', filters.dishType === value ? 'おやつ' : value)} />
    </> : null}
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: allTypes }}
      accessibilityLabel={allTypes ? '種類を閉じる' : 'ほかの種類も見る'}
      style={styles.typeToggle} onPress={() => setAllTypes(open => !open)}>
      <Text style={styles.actionText}>{allTypes ? '種類を閉じる' : 'ほかの種類も見る'}</Text>
      <Chevron direction={allTypes ? 'up' : 'down'} color={colors.accentControl} />
    </Pressable>
  </>;
  const choices = {
    classification,
    ingredients: <IngredientPicker inline={showAllFilters} selected={filters.ingredients}
      onPress={name => change('ingredients', toggled(filters.ingredients, name))} />,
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
    difficulty: <Choices values={recipeDifficulties} label={name => name} inline={showAllFilters}
      selected={name => filters.difficulty === name} onPress={name => change('difficulty', filters.difficulty === name ? undefined : name)} />,
  };
  const difficultyAndFlavor = <>
    <RecipeFilterRow title="難易度">{choices.difficulty}</RecipeFilterRow>
    <View style={styles.filterDivider} />
    {showAllFilters ? <RecipeFilterRow title="味">{choices.flavor}</RecipeFilterRow> : <>
      <Text accessibilityRole="header" style={styles.filterLabel}>味</Text>
      {choices.flavor}
    </>}
  </>;
  const header = <View style={styles.catalogHeader}>
    <SettingsHeader title={section ? dishLabel(section) : '料理を探す'} wrapTitle onBack={() => backFromRecipes(router, preview, !section)}
      action={{ title: '好み', accessibilityLabel: '料理の好みを設定', onPress: () => openRecipePreferences(router, preview) }} />
    {section ? null : <CatalogTabs mode={mode} select={selectMode} position={tabPosition} />}
    {menusOnly ? null : <SearchField placeholder={section ? `${dishLabel(section)}から検索` : '料理名・食材で検索'} accessibilityLabel="料理名・食材で検索" value={favoritesOnly ? favoriteQuery : query}
      onChangeText={query => {
        if (favoritesOnly) setFavoriteQuery(query);
        else {
          setQuery(query);
          setPanel(undefined);
        }
        scroll.current?.scrollToOffset({ offset: 0, animated: false });
      }}
      onFocus={() => {
        if (!favoritesOnly) setPanel('all');
        scroll.current?.scrollToOffset({ offset: 0, animated: false });
      }}
      onSubmitEditing={showResults} />}
  </View>;
  const entries = menusOnly ? [] : favoritesOnly ? favoriteResults : results;
  const pending = favoritesOnly ? favoriteQuery !== appliedFavoriteQuery : query !== appliedQuery;
  const listHeader = menusOnly ? <RecipeMenus plan={plan} profile={profile} preview={preview} /> : favoritesOnly ? <View style={styles.catalogPage}>
    {error ? <RecipeSaveStatus error={error} onRetry={loaded ? undefined : retry} /> : null}
  </View> : <View style={styles.catalogPage}>
    <View style={styles.filters}>
      {showAllFilters ? <View style={styles.filterPanel}>
        {choices.ingredients}
        {classification}
        <RecipeFilterRow title="時間">{choices.minutes}</RecipeFilterRow>
        {difficultyAndFlavor}
        <RecipeFilterRow title="人数">{choices.servings}</RecipeFilterRow>
        <AppButton title="結果を見る" compact variant="quiet" style={styles.showResults} onPress={showResults} />
      </View> : <>
        <View style={styles.shortcuts}>{(Object.keys(panelNames) as FilterPanel[]).map(key => {
          const active = panel === key || (key === 'ingredients' && filters.ingredients.length > 0)
            || (key === 'servings' && filters.servings !== preferredServings) || (key === 'minutes' && Boolean(filters.minutes))
            || (key === 'classification' && Boolean(filters.cuisine || filters.dishType))
            || (key === 'flavor' && Boolean(filters.flavor || filters.difficulty));
          return <Pressable key={key} accessibilityRole="button" accessibilityLabel={filterLabels[key]}
            accessibilityState={{ selected: active, expanded: panel === key }}
            style={({ pressed }) => [styles.shortcut, twoRows ? styles.shortcutThird
              : key === 'flavor' ? styles.shortcutWide : key === 'classification' ? styles.shortcutGenre : key === 'servings' && styles.shortcutServings,
              { backgroundColor: active || pressed ? colors.accentSoft : colors.elevated }]}
            onPress={() => {
              Keyboard.dismiss();
              setPanel(old => old === key ? undefined : key);
            }}>
            <Text style={[styles.shortcutText, active && styles.chosenMeal]}>{key === 'servings' || key === 'classification' ? filterLabels[key] : panelNames[key]}</Text>
            <View style={styles.shortcutArrow}>
              <Chevron direction={panel === key ? 'up' : 'down'} color={active ? colors.accentControl : colors.muted} />
            </View>
          </Pressable>;
        })}</View>
        {panel ? <View style={styles.filterPanel}>
          {panel === 'flavor' ? difficultyAndFlavor : choices[panel]}
        </View> : null}
      </>}
    </View>
    {plan.tomorrowBusy || onlyPrepAhead ? <View style={styles.chips}>
      <ChoiceChip label={plan.tomorrowBusy ? '明日が忙しい日の作り置き' : '作り置き'} tone="quiet" selected={onlyPrepAhead}
        onPress={() => setOnlyPrepAhead(value => !value)} />
    </View> : null}
    {!pending && (!showAllFilters || !results.length) && (hasFilters || (results.length > 0 && filters.query.trim())) ? <View style={styles.resultsBar}>
      <Text accessibilityLiveRegion="polite" style={[styles.meta, styles.resultsCount]}>{total}件{selectedConditions ? `　${selectedConditions}` : ''}</Text>
      {hasFilters ? <AppButton title="条件を解除" variant="quiet" compact onPress={clearFilters} /> : null}
    </View> : null}
  </View>;
  const empty = favoritesOnly ? (loaded ? <View style={styles.empty}>
    <Text accessibilityLiveRegion="polite" style={styles.meta}>{favorites.length ? '条件に合うお気に入りがありません' : 'お気に入りの料理はまだありません'}</Text>
    {favorites.length ? <AppButton title="検索語を消す" variant="quiet" onPress={() => { setFavoriteQuery(''); showResults(); }} />
      : <AppButton title="料理を探す" variant="quiet" onPress={() => selectMode('all')} />}
  </View> : null) : <View style={styles.empty}>
    <Text accessibilityLiveRegion="polite" style={styles.meta}>条件に合う料理がありません</Text>
    {!hasFilters ? <AppButton title="検索語を消す" variant="quiet" onPress={() => { setQuery(''); showResults(); }} /> : null}
  </View>;
  return <RecipeListPage mode={mode} header={header} entries={entries} reuseResults={!favoritesOnly} scroll={scroll} pending={pending} listHeader={listHeader} empty={empty}
    renderItem={({ item, index }) => {
      const first = index === 0 || (!favoritesOnly && typeOfDish(entries[index - 1]) !== typeOfDish(item));
      const last = index === entries.length - 1 || (!favoritesOnly && typeOfDish(entries[index + 1]) !== typeOfDish(item));
      return <CatalogRow recipe={item} preview={preview} servings={favoritesOnly ? preferredServings : filters.servings}
        first={first} last={last} showCategory={first && !favoritesOnly && !section} pending={pending}
        groupSize={favoritesOnly ? undefined : sizes.get(typeOfDish(item))} />;
    }} />;
}

export function RecipeDetailScreen() {
  const preview = usePreviewRecipe();
  const { id, servings: requestedServings, meal: suggestedMeal, combination } = useLocalSearchParams<{
    id: string; servings?: string; meal?: string; combination?: string;
  }>();
  const initial = useMemo(() => allRecipeVersions.find(entry => entry.id === id), [id]);
  const options = useMemo(() => initial ? versionsFor(initial) : [], [initial]);
  const [selection, select] = useState<{ route: string; version: string }>();
  const recipe = (selection && selection.route === id && options.find(entry => entry.id === selection.version)) || initial;
  const nutrition = useMemo(() => recipe ? recipeDetailNutrition(recipe) : undefined, [recipe]);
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
    <View style={styles.recipeHeading}>
      <ScreenHeading title={canVary ? options[0].title : recipe.title} />
      <View style={styles.rowFacts}>
        <SymbolView name={{ ios: 'clock', android: 'schedule', web: 'schedule' }} size={16} tintColor={palette.accentControl} />
        <Text style={styles.menuTime}>{`約${durationText(combination === '1' ? mealRecipeMinutes(recipe, servings) : recipeMinutesForServings(recipe, servings))}`}</Text>
        <Text style={styles.meta}>{recipe.difficulty} · {recipe.flavor}</Text>
      </View>
    </View>
    {canVary ? <View style={styles.section}>
      <RecipeVersions options={options} selected={recipe} onChange={version => select({ route: id, version })} />
      {recipe.changeNote ? <Text style={styles.meta} accessibilityLiveRegion="polite">{recipe.changeNote}</Text> : null}
    </View> : null}
    <RecipeSection title="材料" trailing={<RecipeDisclosure title={`${servings}人分`} accessibilityLabel={`分量、${servings}人分`}
      expanded={openControl === 'servings'} onPress={() => setOpenControl(openControl === 'servings' ? undefined : 'servings')} />}>
      {openControl === 'servings' ? <PortionOptions servings={servings} max={recipe.maxServings} stacked={fontScale > 1.45}
        onChange={value => { setServings(value); setOpenControl(undefined); }} /> : null}
      <View style={styles.ingredientList}>{recipe.ingredients.map(([name, amount, unit], index) => <View key={name}
        style={[styles.ingredient, index > 0 && styles.ingredientDivider]}>
        <Text style={styles.ingredientName}>{ingredientLabel(name, recipe)}</Text>
        <Text style={styles.quantity}>{name === recipe.fryingOil
          ? (recipe.extraCookingOil ? '調理分＋鍋の指定量' : '鍋・機器の指定量')
          : portionLabel(amount, unit, servings)}</Text>
      </View>)}</View>
    </RecipeSection>
    {nutrition ? <View style={styles.detailNutrition}><NutritionDetails nutrition={nutrition} estimate={!!recipe.estimatedIntake} /></View> : null}
    <RecipeSection title="作り方">
      {servings !== 2 && recipe.stepQuantitiesForTwo ? <Text style={styles.meta}>手順内の分量・加熱時間は2人分の目安です。</Text> : null}
      {recipe.steps.map((step, index) => <View key={index} style={styles.step}>
        <View style={styles.stepMarker}><Text style={styles.stepNumber}>{index + 1}</Text></View>
        <Text style={styles.stepText}>{step}</Text>
      </View>)}
    </RecipeSection>
    {side ? <RecipeSection title="合わせる一品">
      <Text style={styles.meta}>{cookingTimeLabel(plan, side.start, side.minutes, '合わせて')}</Text>
      {side.usesCookedRice ? <Text style={styles.meta}>炊いたごはんを使う</Text> : null}
      <Card style={styles.menuCard}>
        <RecipeRow recipe={side.item.recipe} minutes={mealRecipeMinutes(side.item.recipe, servings)}
          onPress={() => openRecipe(router, side.item.recipe.id, preview, servings, meal, true)} />
      </Card>
    </RecipeSection> : null}
  </Page>;
}

export function RecipePreferencesScreen() {
  const preview = usePreviewRecipe();
  const { profile, loaded, error, retry, update } = useRecipeDemo(preview);
  const [expanded, setExpanded] = useState<keyof RecipePreferences>();
  const { fontScale } = useWindowDimensions();
  const [query, setQuery] = useState('');
  const appliedQuery = useDeferredValue(query);
  const scroll = useRef<FlatList<Recipe>>(null);
  const searching = Boolean(appliedQuery.trim());
  const pending = appliedQuery !== query;
  const searchDishes = useRecipeSearch(allRecipeVersions);
  const dishes = useMemo(() => {
    if (appliedQuery.trim()) return searchDishes({ ...defaultFilters, query: appliedQuery, servings: 1 });
    return expanded === 'dishes' ? allRecipeVersions : [];
  }, [expanded, appliedQuery, searchDishes]);
  const selectedDishes = useMemo(() => new Set(profile.preferences.dishes), [profile.preferences.dishes]);
  const sections = [
    { key: 'ingredients', title: '好きな食材' },
    { key: 'categories', title: '好きな料理のカテゴリ' },
    { key: 'dishes', title: '好きな料理' },
  ] as const;
  const toggle = (key: keyof RecipePreferences, value: string) =>
    update(latest => ({ ...latest, preferences: { ...latest.preferences, [key]: toggled(latest.preferences[key], value) } }));
  const ingredients = useMemo(() => matchingPreferences(commonIngredients, appliedQuery), [appliedQuery]);
  const categories = useMemo(() => matchingPreferences(recipeCategories, appliedQuery), [appliedQuery]);
  const choices = (key: 'ingredients' | 'categories', values: string[]) => <Choices values={values} label={value => value}
    selected={value => profile.preferences[key].includes(value)} disabled={!loaded || pending} onPress={value => toggle(key, value)} />;
  const listHeader = <View style={styles.preferences}>
    {error ? <RecipeSaveStatus error={error} onRetry={loaded ? undefined : retry} /> : null}
    {searching ? <>
      {ingredients.length ? <RecipeSection title="好きな食材">{choices('ingredients', ingredients)}</RecipeSection> : null}
      {categories.length ? <RecipeSection title="好きな料理のカテゴリ">{choices('categories', categories)}</RecipeSection> : null}
      {dishes.length ? <SectionHeading title="好きな料理" level="subsection" /> : null}
    </> : <>
      <RecipeSection title="普段の人数">
        <PortionOptions servings={profile.servings} max={4} stacked={fontScale > 1.45} disabled={!loaded}
          onChange={servings => update(latest => ({ ...latest, servings }))} />
      </RecipeSection>
      <View style={styles.preferenceList}>
        {sections.map(section => {
          const { key, title } = section;
          const selected = profile.preferences[key];
          return <View key={key} style={styles.preferenceSection}>
            <RecipeDisclosure title={title} detail={selected.length ? `${selected.length}件` : undefined} wide
              expanded={expanded === key} onPress={() => setExpanded(expanded === key ? undefined : key)} />
            {expanded !== key || section.key === 'dishes' ? null : section.key === 'ingredients'
              ? <IngredientPicker selected={selected} onPress={value => toggle('ingredients', value)} disabled={!loaded || pending} />
              : choices('categories', recipeCategories)}
          </View>;
        })}
      </View>
    </>}
  </View>;
  return <RecipeListPage header={<View style={styles.catalogHeader}>
    <SettingsHeader title="料理の好み" onBack={() => backFromRecipes(router, preview)} />
    <SearchField placeholder="食材・カテゴリ・料理名で検索" accessibilityLabel="食材・カテゴリ・料理名で検索" value={query}
      onChangeText={text => { setQuery(text); scroll.current?.scrollToOffset({ offset: 0, animated: false }); }} />
  </View>} scroll={scroll} pending={pending} entries={dishes} listHeader={listHeader}
    empty={searching && !ingredients.length && !categories.length
      ? <Text style={styles.meta} accessibilityLiveRegion="polite">一致する項目がありません</Text> : null}
    renderItem={({ item }) => <View style={styles.dishChoice}>
      <ChoiceChip label={item.title} selected={selectedDishes.has(item.id)} disabled={!loaded || query !== appliedQuery}
        tone="quiet" onPress={() => toggle('dishes', item.id)} />
    </View>} />;
}

function RecipeFilterRow({ title, children }: { title: string; children: ReactNode }) {
  const { width, fontScale } = useWindowDimensions();
  const stacked = width / fontScale < 275;
  const labelWidth = Math.ceil((typography.caption.fontSize * 4 + 6) * fontScale);
  return <View style={stacked ? styles.filterRowStacked : styles.filterRow}>
    <Text accessibilityRole="header" style={[styles.filterLabel, !stacked && { minWidth: labelWidth }]}>{title}</Text>
    <NavigationSwipeExclusion style={stacked ? styles.filterOptionsStacked : styles.filterOptions}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" nestedScrollEnabled bounces={false}>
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
  page: { gap: 16, paddingBottom: 36, paddingTop: 10 },
  recipeHeading: { gap: 6 },
  rowFacts: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 9, rowGap: 2 },
  duration: { ...typography.caption, fontWeight: '600', color: palette.ink, fontVariant: ['tabular-nums'] },
  rule: { marginHorizontal: 13, height: StyleSheet.hairlineWidth, backgroundColor: palette.border },
  shortcuts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 6, rowGap: 6 },
  shortcut: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2, flex: 1, minHeight: 44, borderRadius: 12, paddingHorizontal: 3 },
  shortcutWide: { flex: 1.68 },
  shortcutGenre: { flex: 1.44 },
  shortcutServings: { flex: 1.23 },
  shortcutArrow: { width: 16, alignItems: 'center' },
  shortcutThird: { flexBasis: '30%' },
  resultsCount: { flexShrink: 1 },
  shortcutText: { ...typography.caption, fontWeight: '600', color: palette.ink, flexShrink: 1 },
  mealControls: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  mealTabs: { flexDirection: 'row', alignItems: 'stretch' },
  inlineTabs: { flex: 1, minWidth: 0 },
  mealTab: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  nextMealTab: { flex: 1.6 },
  mealLabel: { ...typography.label, color: palette.muted },
  chosenMeal: { color: palette.accent, fontWeight: '700' },
  mealIndicator: { position: 'absolute', bottom: 1, width: 24, height: 3, borderRadius: 2, backgroundColor: palette.accentControl },
  actionText: { ...typography.caption, color: palette.accent, fontWeight: '600', flexShrink: 1 },
  pressed: { backgroundColor: palette.accentSoft },
  safe: { flex: 1, backgroundColor: palette.background },
  listContent: { width: '100%', maxWidth: 820, alignSelf: 'center', paddingHorizontal: 20, paddingBottom: 36 },
  category: { marginTop: 16, marginBottom: 7 },
  browseHeading: { marginTop: 6, minHeight: 44, justifyContent: 'center' },
  browseCard: { backgroundColor: palette.elevated },
  seeAll: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 3, paddingLeft: 8, borderRadius: 10 },
  catalogRow: { overflow: 'hidden' },
  firstRow: { borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  lastRow: { borderBottomLeftRadius: 16, borderBottomRightRadius: 16 },
  preferences: { gap: 22, paddingTop: 18, paddingBottom: 8 },
  dishChoice: { marginBottom: 6 },
  favoriteButton: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  catalogTabs: { flexDirection: 'row', overflow: 'hidden' },
  tabTrack: { ...StyleSheet.absoluteFill, top: 5, bottom: 5, borderRadius: 10, opacity: 0.65 },
  tabSlot: { position: 'absolute', top: 7, bottom: 7, left: 0, width: '33.333333%' },
  tabSelection: { flex: 1, marginHorizontal: 2, borderRadius: 8 },
  catalogTab: { flex: 1, minHeight: 44, justifyContent: 'center', paddingHorizontal: 10, paddingVertical: 8 },
  tabLabel: { ...typography.label, textAlign: 'center' },
  catalogHeader: { width: '100%', maxWidth: 820, alignSelf: 'center', gap: 4 },
  catalogPage: { paddingTop: 8, gap: 16 },
  menuOptions: { gap: 4 },
  menuCard: { padding: 0, gap: 0, overflow: 'hidden' },
  menuCardHeader: { paddingHorizontal: 13, paddingTop: 12, flexDirection: 'row', alignItems: 'center', gap: 6 },
  prepNotes: { paddingHorizontal: 13, paddingBottom: 9, gap: 2 },
  menuRow: { flexDirection: 'row', alignItems: 'center' },
  menuRowRecipe: { flexGrow: 1, flexShrink: 1 },
  menuRowStacked: { flexDirection: 'column', alignItems: 'stretch' },
  menuSwap: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minHeight: 44, gap: 4, borderRadius: 10, paddingHorizontal: 6, marginEnd: 6 },
  menuReplacementOptions: { paddingHorizontal: 13, paddingBottom: 8, gap: 6 },
  menuVariants: { paddingHorizontal: 12, paddingVertical: 6 },
  detailNutrition: { backgroundColor: palette.elevated, borderRadius: 12, overflow: 'hidden', marginTop: -8 },
  menuNutrition: { alignSelf: 'stretch' },
  nutritionToggle: { alignContent: 'center', paddingHorizontal: 13, minHeight: 44, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap' },
  nutritionValues: { alignSelf: 'stretch', paddingHorizontal: 13, paddingBottom: 12, gap: 5 },
  nutritionRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 8 },
  nutritionValue: { ...typography.label, color: palette.ink },
  menuTime: { ...typography.caption, color: palette.accent, fontWeight: '600', flexShrink: 1 },
  ingredientPicker: { width: '100%', gap: 8 },
  ingredientGroups: { flexDirection: 'row', flexWrap: 'wrap' },
  ingredientGroup: { minHeight: 44, minWidth: 44, flexGrow: 1, paddingHorizontal: 4, justifyContent: 'center', alignItems: 'center' },
  ingredientLabel: { ...typography.caption, fontWeight: '600', color: palette.muted },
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
  filterRowStacked: { alignSelf: 'stretch', gap: 4 },
  filterOptionsStacked: { alignSelf: 'stretch' },
  filterLabel: { ...typography.caption, color: palette.ink, fontWeight: '600' },
  categoryGroup: { gap: 6, alignSelf: 'stretch' },
  typeToggle: { flexDirection: 'row', gap: 4, alignItems: 'center', justifyContent: 'center', minHeight: 44, alignSelf: 'stretch' },
  filterDivider: { alignSelf: 'stretch', height: StyleSheet.hairlineWidth, backgroundColor: palette.border },
  filterOptions: { flex: 1, minWidth: 0 },
  showResults: { alignSelf: 'flex-end' },
  filterPanel: { alignItems: 'flex-start', gap: 8, backgroundColor: palette.elevated, borderRadius: 12, padding: 10 },
  meta: { ...typography.caption, color: palette.muted },
  section: { gap: 7 },
  empty: { alignItems: 'center', paddingVertical: 14 },
  list: { overflow: 'hidden', borderRadius: 16, backgroundColor: palette.elevated, gap: StyleSheet.hairlineWidth },
  row: { minHeight: 52, paddingVertical: 10, paddingHorizontal: 13, flexDirection: 'row', gap: 12, alignItems: 'center' },
  rowText: { flex: 1, minWidth: 0, gap: 3 },
  rowTitle: { ...typography.body, fontWeight: '600', color: palette.ink },
  ingredientList: { backgroundColor: palette.elevated, borderRadius: 16, paddingHorizontal: 13, paddingVertical: 7, marginTop: 4 },
  ingredient: { minHeight: 34, paddingVertical: 5, flexDirection: 'row', gap: 8, justifyContent: 'space-between', alignItems: 'center' },
  ingredientDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
  ingredientName: { ...typography.body, color: palette.ink, flex: 1 },
  quantity: { ...typography.body, fontWeight: '600', color: palette.ink, maxWidth: '60%', textAlign: 'right' },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 7 },
  stepMarker: { minWidth: 26, minHeight: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.accentSoft },
  stepNumber: { ...typography.label, color: palette.accent, fontWeight: '700' },
  stepText: { ...typography.body, color: palette.ink, flex: 1 },
  footer: { gap: 6, paddingTop: 6 },
  recordActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  recordButton: { flexGrow: 1 },
  error: { ...typography.caption, color: palette.warning },
});
