import { addDays } from '../../domain/scheduling/local-date.ts';
import { pinnedClockAt } from '../../domain/scheduling/zoned-clock.ts';
import { v2WallTimeCandidates } from '../sharing/v2/local-time.ts';
import type { LocalDate } from '../../domain/shared/types.ts';
import { cuisineOf, matchesDishType, otherSearchTerms, typeOfDish } from './catalog-classification.ts';
import { baseRecipeId, commonIngredients, recipeVariations, versionsFor, type Meal, type Recipe } from './catalog.ts';

export const servingOptions = [1, 2, 3, 4] as const;
export type RecipeServings = typeof servingOptions[number];
export function savedRecipeServings(value: unknown): RecipeServings {
  return servingOptions.find(count => count === value) ?? 2;
}

export type MealSpan = { start: number; end: number };
export type MealWindow = { meal: Meal; slots?: MealSpan[] };
export type MealPlan = {
  date: LocalDate; now: number; timeZone: string; currentMeal: Meal; windows: MealWindow[]; tomorrowBusy: boolean; busy?: readonly MealSpan[];
};
export type RecipeHistory = { id: string; date: LocalDate; meal?: Meal };
export type RecipePreferences = { ingredients: string[]; dishes: string[]; categories: string[] };
export type RecipeProfile = { preferences: RecipePreferences; history: RecipeHistory[]; servings: RecipeServings };
export type RecipeFilters = {
  query: string; ingredients: string[]; servings: RecipeServings; minutes?: number; flavor?: string; cuisine?: string; dishType?: string; difficulty?: Recipe['difficulty'];
};

export const prepAndCleanupMinutes = 5;
const appointmentBufferMinutes = 10;
const minuteMs = 60_000;

export function recipeMinutesForServings(recipe: Recipe, servings: RecipeServings): number {
  return recipe.portionMinutes?.[servings - 1] ?? recipe.minutes;
}

export function cookingSlot(slots: readonly MealSpan[] | undefined, minutes: number) {
  return slots?.find(slot => slot.end - slot.start >= minutes * minuteMs);
}
const mealHours = [
  { meal: 'breakfast', start: 330, end: 630 },
  { meal: 'lunch', start: 660, end: 870 },
  { meal: 'dinner', start: 1020, end: 1380 },
] as const;

function availableSlots(start: number, end: number, busy: readonly MealSpan[]) {
  const slots: MealSpan[] = [];
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return slots;
  let next = start;
  for (const span of busy) {
    if (span.end <= next) continue;
    const freeUntil = Math.min(end, span.start - appointmentBufferMinutes * minuteMs);
    if (freeUntil > next) slots.push({ start: next, end: freeUntil });
    if (span.start >= end) return slots;
    next = span.end;
    if (next >= end) return slots;
  }
  if (next < end) slots.push({ start: next, end });
  return slots;
}

export function mealPlan(now: number, timeZone: string, busy?: readonly MealSpan[]): MealPlan {
  const { date, minute } = pinnedClockAt(now, timeZone);
  const ordered = busy?.filter(span => Number.isFinite(span.start) && Number.isFinite(span.end) && span.start < span.end)
    .sort((first, second) => first.start - second.start);
  const [breakfast, lunch, dinner] = mealHours;
  const currentMeal = minute < breakfast.start || minute >= dinner.start ? 'dinner' : minute < lunch.start ? 'breakfast' : 'lunch';
  return planForDate(date, minute, now, timeZone, currentMeal, ordered);
}

// Only the menu picker rolls elapsed meals forward. Today's recommendations
// and cooking records continue to use the real local date and clock.
export function menuPlan(today: MealPlan, meal?: Meal): MealPlan {
  if (meal ? today.windows.some(window => window.meal === meal) : today.windows.length) return today;
  return planForDate(addDays(today.date, 1), 0, today.now, today.timeZone, meal ?? 'breakfast', today.busy);
}

function planForDate(date: LocalDate, minute: number, now: number, timeZone: string, currentMeal: Meal, ordered?: readonly MealSpan[]): MealPlan {
  const dinner = mealHours[2];
  const boundary = (day: LocalDate, time: number) =>
    v2WallTimeCandidates({ date: day, hour: Math.floor(time / 60), minute: time % 60, timeZone })[0];
  const windows = mealHours.filter(window => minute < window.end).map(({ meal, start, end }) => ({
    meal, slots: ordered && availableSlots(Math.max(boundary(date, start), Math.ceil(now / minuteMs) * minuteMs), boundary(date, end), ordered),
  }));
  const tomorrow = addDays(date, 1);
  const tomorrowBusy = ordered !== undefined
    && !availableSlots(boundary(tomorrow, dinner.start), boundary(tomorrow, dinner.end), ordered)
      .some(slot => slot.end - slot.start >= 30 * minuteMs);
  return { date, now, timeZone, currentMeal, windows, tomorrowBusy, busy: ordered };
}

function normalized(text: string) {
  // Common Japanese labels are already in NFKC and have no uppercase letters.
  // Avoid two native Unicode calls per title on Android. Mixed scripts still use NFKC.
  const raw = /[^ぁ-んァ-ヶー一-鿿々0-9a-z ]/u.test(text) ? text.normalize('NFKC').toLowerCase() : text;
  let kana = '';
  let from = 0;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x30a1 || code > 0x30f6) continue;
    kana += raw.slice(from, i) + String.fromCharCode(code - 0x60);
    from = i + 1;
  }
  return (from ? kana + raw.slice(from) : raw).trim();
}

// Index the bundled recipes lazily. Keep the original spelling searchable alongside readings.
const readings: Readonly<Record<string, string>> = {
  卵: 'たまご', 玉子: 'たまご', 玉ねぎ: 'たまねぎ', 玉葱: 'たまねぎ', 豆腐: 'とうふ', 納豆: 'なっとう',
  鶏: 'とり', 豚: 'ぶた', 牛: 'ぎゅう', 肉: 'にく', 鯖: 'さば', 味噌: 'みそ', 醤油: 'しょうゆ',
  生姜: 'しょうが', 人参: 'にんじん', 大根: 'だいこん', 小松菜: 'こまつな', ほうれん草: 'ほうれんそう',
  主菜: 'しゅさい', 副菜: 'ふくさい', 主食: 'しゅしょく', 朝食: 'ちょうしょく', 麺: 'めん', 粉もの: 'こなもの',
  牛乳: 'ぎゅうにゅう', 豆乳: 'とうにゅう', 白菜: 'はくさい', 長ねぎ: 'ながねぎ', 鮭: 'さけ', 油揚げ: 'あぶらあげ', 厚揚げ: 'あつあげ',
  親子丼: 'おやこどん', 麻婆: 'まーぼー', 豚汁: 'とんじる', 焼き: 'やき', 丼: 'どん',
};
// Prefer longer matches (豚汁 before 豚). Only test words that start at
// the current character, avoiding a global replacement callback per match.
const readingWords = new Map<number, string[]>();
for (const word of Object.keys(readings).sort((a, b) => b.length - a.length)) {
  const first = word.charCodeAt(0);
  const words = readingWords.get(first) ?? [];
  words.push(word);
  readingWords.set(first, words);
}

function reading(text: string) {
  let kana = '';
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const words = readingWords.get(text.charCodeAt(i));
    if (!words) continue;
    for (let j = 0; j < words.length; j++) {
      const word = words[j];
      if (!text.startsWith(word, i)) continue;
      kana += text.slice(from, i) + readings[word];
      from = i + word.length;
      i = from - 1;
      break;
    }
  }
  const result = from ? kana + text.slice(from) : text;
  return result.includes('ぼ') ? result.replace(/まー?ぼー?/gu, 'まーぼー') : result;
}

// Standalone readings would also match にんにく and うどん.
function searchTerm(text: string) {
  if (text === 'にく' || text === '肉') return '肉';
  if (text === 'どん' || text === '丼') return '丼';
  return reading(text);
}

// 小松菜の読みの末尾はツナではない。両方を含む料理では次の一致を探す。
function termIndex(text: string, term: string) {
  let at = text.indexOf(term);
  if (at >= 2 && term.startsWith('つな')) {
    while (at >= 2 && text.startsWith('こま', at - 2)) at = text.indexOf(term, at + 1);
  }
  return at;
}

// Only catalog values belong in this shared spelling table.
const spellings = new Map<string, string>();
function searchable(text: string) {
  let value = spellings.get(text);
  if (value === undefined) {
    const raw = normalized(text);
    const kana = reading(raw);
    value = raw === kana ? raw : raw + '\n' + kana;
    spellings.set(text, value);
  }
  return value;
}

// Filter chips and preferences match ingredients, never dish names or flavor text.
const beefCut = /牛(?!乳|脂|油|骨|だし|スープ|肉(?:だし|エキス|スープ|ブイヨン))(?:[^（）]*肉|シマチョウ|ホルモン|もつ|タン|カルビ|レバー|すじ)/u;
const porkCut = /豚(?!骨|脂|油|だし|スープ|肉(?:だし|エキス|スープ|ブイヨン))(?:[^（）]*肉|もつ|バラ|ロース|肩|こま|切り落とし|ヒレ|スペアリブ|足|レバー)|焼き?豚/u;
const poultryCut = /鶏(?!肉(?:だし|エキス|スープ|ブイヨン))(?:[^（）]*肉|ささ|手羽|レバー|砂肝|もも|むね)|^ささ(?:み|身)/u;
const otherMeat = /^(?:肉$|合?鴨|合い?びき|いのしし|ラム(?:肉|肩|チョップ|もも|ロース)|マトン|羊肉|七面鳥)/u;
const ingredientAliases = new Map<string, RegExp>([
  ['牛肉', beefCut], ['豚肉', porkCut], ['鶏肉', poultryCut],
  ['ひき肉', /^(?!.*(?:魚|ふな|いわし|まぐろ|鮭|大豆)).*(?:ひき肉|挽き?肉|合いびき肉)/u], ['豚バラ肉', /^豚バラ/u],
  ['鮭', /鮭|サーモン/u], ['パスタ', /スパゲッティ|リングイネ|ペンネ|マカロニ|(?:ショート|粒状|乾燥|生)パスタ|^パスタ(?:$|（)/u],
  ['きのこ', /きのこ|しめじ|しいたけ|まいたけ|えのき|エリンギ|マッシュルーム|ひらたけ|なめこ/u],
  ['ごはん', /ごはん|ご飯/u], ['オートミール', /オートミール|オーツ/u], ['チーズ', /チーズ|モッツァレラ/u],
]);
const specificIngredients = new Map<string, RegExp>([
  ...ingredientAliases,
  ['卵', /^(?:ゆで)?卵(?!豆腐)/u], ['豆腐', /^(?:木綿|絹ごし|焼き|ゆし)?豆腐/u],
  ['白菜', /^白菜(?!キムチ)/u], ['大根', /^大根(?!の葉)/u], ['玉ねぎ', /玉ねぎ(?!ドレッシング)/u], ['トマト', /^(?:ミニ|ミディ)?トマト(?:$|（)/u],
  ['いか', /^(?:するめ)?いか(?:$|の胴|（)/u], ['うどん', /^(?!皿).*うどん/u],
]);
const chipNames = new Set(commonIngredients);
const rawNames = new WeakMap<Recipe, string>();
function ingredientMatcher(label: string) {
  const pattern = specificIngredients.get(label);
  if (pattern) return (recipe: Recipe) => recipe.ingredients.some(([name]) => pattern.test(name));
  if (!chipNames.has(label)) {
    const term = searchTerm(normalized(label));
    return (recipe: Recipe) => termIndex(ingredientText(recipe), term) >= 0;
  }
  return (recipe: Recipe) => {
    let names = rawNames.get(recipe);
    if (names === undefined) {
      names = recipe.ingredients.map(([name]) => name).join('\n');
      rawNames.set(recipe, names);
    }
    return names.includes(label);
  };
}

const preferenceReadings: Record<string, string> = { 鮭: 'しゃけ さーもん', 鶏肉: 'けいにく', パスタ: 'すぱげってぃ', ひき肉: '挽肉 ミンチ' };
export function matchingPreferences(values: readonly string[], query: string) {
  const terms = normalized(query).split(/\s+/u).filter(Boolean).map(searchTerm);
  return values.filter(value => {
    const text = searchable(value) + '\n' + normalized(preferenceReadings[value] ?? '');
    return terms.every(term => termIndex(text, term) >= 0);
  });
}

const ingredientSpellings = new Map<string, string>();
function ingredientSpelling(name: string) {
  let text = ingredientSpellings.get(name);
  if (text === undefined) {
    text = searchable(name);
    for (const [label, pattern] of ingredientAliases) {
      if (pattern.test(name) && !name.includes(label)) text += '\n' + searchable(label);
    }
    if (name.includes('鮭') || name.includes('サーモン')) text += '\nしゃけ';
    ingredientSpellings.set(name, text);
  }
  return text;
}

const ingredientIndex = new WeakMap<Recipe, string>();
function ingredientText(recipe: Recipe) {
  let text = ingredientIndex.get(recipe);
  if (text === undefined) {
    // Meat labels also cover by-products such as 牛油かす. Use actual cuts for meat searches.
    const names = /^(牛|豚|鶏)肉$/u.test(recipe.mainIngredient) ? [] : [searchable(recipe.mainIngredient)];
    for (let i = 0; i < recipe.ingredients.length; i++) names.push(ingredientSpelling(recipe.ingredients[i][0]));
    text = names.join('\n');
    ingredientIndex.set(recipe, text);
  }
  return text;
}

type SearchEntry = { title: string; text: string };
const recipeIndex = new WeakMap<Recipe, SearchEntry>();
function searchEntry(recipe: Recipe) {
  let entry = recipeIndex.get(recipe);
  if (!entry) {
    const raw = normalized(recipe.title);
    const title = reading(raw);
    const fields = [title, searchable(recipe.category), searchable(typeOfDish(recipe)), searchable(cuisineOf(recipe) ?? ''), searchable(otherSearchTerms(recipe)), searchable(recipe.flavor), ingredientText(recipe)];
    if (raw !== title) fields.push(raw);
    if (recipe.searchAliases) for (const alias of recipe.searchAliases) fields.push(searchable(alias));
    if (versionsFor(recipe).length) fields.push('あれんじ');
    const text = fields.join('\n');
    entry = { title, text };
    recipeIndex.set(recipe, entry);
  }
  return entry;
}

// The same recipes can appear in a ranked list, the original catalog and favorites.
// Keep only references to the shared entries in each order and release abandoned lists.
const searchIndexes = new WeakMap<readonly Recipe[], SearchEntry[]>();
function searchIndex(catalog: readonly Recipe[]) {
  let index = searchIndexes.get(catalog);
  if (!index) {
    index = [];
    searchIndexes.set(catalog, index);
  }
  return index;
}

export function prepareRecipeSearch(catalog: readonly Recipe[], from: number, count: number) {
  const entries = searchIndex(catalog);
  const end = Math.min(catalog.length, from + count);
  for (let i = from; i < end; i++) entries[i] ??= searchEntry(catalog[i]);
  return end;
}

type SearchSession = { previous?: { options: string; terms: string[]; positions: number[] } };

// One session per list on screen. Keep only the previous normalized terms and the
// original positions, never the displayed exact-title promotion or added variants.
export function createRecipeSearch(catalog: readonly Recipe[], prioritizeTitles = false) {
  const session: SearchSession = {};
  return (filters: RecipeFilters) => matchingRecipes(catalog, filters, session, prioritizeTitles);
}

export function filterRecipes(catalog: readonly Recipe[], filters: RecipeFilters) {
  return matchingRecipes(catalog, filters);
}

// A cut named on its own must be present. Longer terms like 牛肉だし still use full text.
const meatSearch = new Map<string, RegExp>([
  ['ぎゅうにく', beefCut], ['ぶたにく', porkCut], ['とりにく', poultryCut],
]);
function matchingRecipes(catalog: readonly Recipe[], filters: RecipeFilters, session?: SearchSession, prioritizeTitles = false) {
  const ingredients = filters.ingredients.map(ingredientMatcher);
  const cuts: string[] = [];
  const terms: string[] = [];
  for (const word of normalized(filters.query).split(/\s+/)) {
    if (!word) continue;
    const term = searchTerm(word);
    const cut = meatSearch.get(term);
    if (cut) ingredients.push(recipe => recipe.ingredients.some(([name]) => cut.test(name)));
    else if (term === '肉') ingredients.push(recipe => recipe.ingredients.some(([name]) =>
      beefCut.test(name) || porkCut.test(name) || poultryCut.test(name) || otherMeat.test(name)));
    else {
      terms.push(term);
      continue;
    }
    cuts.push(term);
  }
  const entries = terms.length ? searchIndex(catalog) : undefined;
  const options = session && entries
    ? JSON.stringify([catalog.length, filters.servings, filters.flavor, filters.minutes, filters.difficulty, filters.cuisine, filters.dishType, filters.ingredients, cuts]) : '';
  const previous = session?.previous;
  // Adding a kana can change a reading (にく → にくじゃが). Only reuse candidates
  // when each previous term is still contained in the term at the same position.
  const positions = previous && previous.options === options
    && previous.terms.every((old, i) => terms[i] !== undefined && termIndex(terms[i], old) >= 0) ? previous.positions : undefined;
  const next = session && entries ? { options, terms, positions: [] as number[] } : undefined;
  const results: Recipe[] = [];
  const count = positions?.length ?? catalog.length;
  // Keep source positions intact for the next keystroke. Only the displayed list
  // gives dish names priority over e.g. chicken stock in a soup.
  const titleTerm = prioritizeTitles && terms.length === 1 ? terms[0] : undefined;
  const prefixes: Recipe[] = [];
  const partials: Recipe[] = [];
  let exact = -1;
  recipes: for (let row = 0; row < count; row++) {
    const i = positions ? positions[row] : row;
    const recipe = catalog[i];
    if (recipe.maxServings < filters.servings || (filters.minutes && recipeMinutesForServings(recipe, filters.servings) > filters.minutes)
      || (filters.cuisine && cuisineOf(recipe) !== filters.cuisine) || (filters.dishType && !matchesDishType(recipe, filters.dishType))
      || (filters.flavor && recipe.flavor !== filters.flavor) || (filters.difficulty && recipe.difficulty !== filters.difficulty)) continue;
    if (ingredients.length) {
      for (let j = 0; j < ingredients.length; j++) if (!ingredients[j](recipe)) continue recipes;
    }
    if (entries) {
      const entry = entries[i] ?? (entries[i] = searchEntry(recipe));
      for (let j = 0; j < terms.length; j++) if (termIndex(entry.text, terms[j]) < 0) continue recipes;
      if (titleTerm) {
        const at = termIndex(entry.title, titleTerm);
        if (at >= 0) {
          next?.positions.push(i);
          if (entry.title === titleTerm) prefixes.unshift(recipe);
          else if (!at) prefixes.push(recipe);
          else partials.push(recipe);
          continue;
        }
      } else if (terms.length === 1 && exact < 0 && entry.title === terms[0]) exact = results.length;
    }
    next?.positions.push(i);
    results.push(recipe);
  }
  if (session) session.previous = next;
  if (prefixes.length || partials.length) return prefixes.concat(partials, results);
  // A complete dish name outranks dishes that only use the same ingredient.
  if (exact > 0) results.unshift(...results.splice(exact, 1));
  return results;
}

// Each immutable catalog has its own lookup, including when tests or menus use a subset.
const catalogLookups = new WeakMap<readonly Recipe[], { length: number; byId: Map<string, Recipe> }>();
function historyLookup(catalog: readonly Recipe[]) {
  const current = catalogLookups.get(catalog);
  if (current?.length === catalog.length) return current.byId;
  const byId = new Map<string, Recipe>();
  for (const recipe of catalog) byId.set(recipe.id, recipe);
  for (const variant of recipeVariations) if (byId.has(baseRecipeId(variant.id))) byId.set(variant.id, variant);
  catalogLookups.set(catalog, { length: catalog.length, byId });
  return byId;
}

type ScorePlan = Pick<MealPlan, 'date' | 'tomorrowBusy'>;
type MealChoice = { recipe: Recipe; start?: number };
type Ranking = {
  key: string;
  favoritesKey: string;
  updateFavorites: (dishes: readonly string[]) => void;
  scoreFor: (index: number, servings: RecipeServings) => number;
  orders: Partial<Record<RecipeServings, readonly Recipe[]>>;
  home?: { key: string; choices: MealChoice[] };
};

// Only keep the latest profile per catalog and meal. The store can replace individual
// arrays on a favorite/record change, while the same values arrive in fresh objects too.
const rankings = new WeakMap<readonly Recipe[], Map<Meal | undefined, Ranking>>();
function rankingFor(catalog: readonly Recipe[], plan: ScorePlan, profile: RecipeProfile, meal?: Meal) {
  const { ingredients, categories, dishes } = profile.preferences;
  const key = JSON.stringify([catalog.length, plan.date, plan.tomorrowBusy, ingredients, categories, profile.history]);
  const favoritesKey = JSON.stringify(dishes);
  let meals = rankings.get(catalog);
  if (!meals) {
    meals = new Map();
    rankings.set(catalog, meals);
  }
  const current = meals.get(meal);
  if (current?.key === key) {
    if (current.favoritesKey !== favoritesKey) {
      current.updateFavorites(dishes);
      current.favoritesKey = favoritesKey;
      current.orders = {};
      current.home = undefined;
    }
    return current;
  }
  const ranking: Ranking = { key, favoritesKey, orders: {}, ...recipeScorer(catalog, plan, profile, meal) };
  meals.set(meal, ranking);
  return ranking;
}

function recipeScorer(catalog: readonly Recipe[], plan: ScorePlan, profile: RecipeProfile, meal?: Meal) {
  const history = profile.history.filter(record => record.date <= plan.date && (!meal || !record.meal || record.meal === meal));
  const byId = history.length ? historyLookup(catalog) : undefined;
  const flavorPenalty = new Map<string, number>();
  const dishPenalty = new Map<string, number>();
  for (let i = 0; i < Math.min(history.length, 3); i++) {
    const recipe = byId?.get(history[i].id);
    if (!recipe) continue;
    const id = recipe.baseId ?? recipe.id;
    flavorPenalty.set(recipe.flavor, (flavorPenalty.get(recipe.flavor) ?? 0) + 5 - i);
    dishPenalty.set(id, (dishPenalty.get(id) ?? 0) + 4);
  }
  const cooked = new Set(history.filter(record => record.date === plan.date).map(record => baseRecipeId(record.id)));
  const favorites = profile.preferences;
  let favoriteIds = new Set(favorites.dishes.map(baseRecipeId));
  const preferredIngredients = favorites.ingredients.map(ingredientMatcher);
  const familiarIngredients = new Map<string, number>();
  const staples = new Set(['油', '塩', '水', 'だし', 'しょうゆ', 'みりん', '砂糖', 'オリーブ油', 'ごはん', '温かいごはん']);
  for (const record of history.slice(0, 20)) {
    for (const [name] of byId?.get(record.id)?.ingredients ?? []) {
      if (!staples.has(name)) familiarIngredients.set(name, Math.min(2, (familiarIngredients.get(name) ?? 0) + 1));
    }
  }
  // Cache only dishes actually scored. Keep the time deduction before the recent
  // dish penalty to preserve the exact floating point ordering of close scores.
  const scores: (number | undefined)[] = new Array(catalog.length);
  // A star only affects that dish and its variations. Preserve exact scoring
  // order on invalidated rows instead of adding a delta to rounded scores.
  function updateFavorites(dishes: readonly string[]) {
    const next = new Set(dishes.map(baseRecipeId));
    for (let i = 0; i < catalog.length; i++) {
      if (scores[i] === undefined) continue;
      const id = catalog[i].baseId ?? catalog[i].id;
      if (favoriteIds.has(id) !== next.has(id)) scores[i] = undefined;
    }
    favoriteIds = next;
  }
  const penalties = new Uint8Array(catalog.length);
  const divisor = meal === 'dinner' || !meal ? 10 : 5;
  function baseScore(recipe: Recipe, index: number) {
    const id = recipe.baseId ?? recipe.id;
    if (cooked.has(id)) return -Infinity;
    penalties[index] = (flavorPenalty.get(recipe.flavor) ?? 0) + (dishPenalty.get(id) ?? 0);
    let familiar = 0;
    if (familiarIngredients.size) {
      // Each catalog ingredient is listed once, including when its quantity scales.
      for (let i = 0; i < recipe.ingredients.length; i++) {
        familiar += (familiarIngredients.get(recipe.ingredients[i][0]) ?? 0) * 0.4;
      }
    }
    let preferred = 0;
    if (preferredIngredients.length) {
      for (let i = 0; i < preferredIngredients.length; i++) if (preferredIngredients[i](recipe)) preferred += 2;
    }
    return (favoriteIds.has(id) ? 7 : 0)
      + (favorites.categories.includes(recipe.category) ? 2 : 0)
      + preferred
      + familiar
      + (plan.tomorrowBusy && recipe.prepAhead && (!meal || meal === 'dinner') ? 5 : 0)
      + (recipe.difficulty === 'かんたん' ? 2 : 0)
      + (meal === 'dinner' && recipe.category === '主菜' ? 2 : 0)
      + (meal === 'lunch' && (recipe.category === '麺' || recipe.category === 'ごはんもの') ? 2 : 0);
  }
  function scoreFor(index: number, servings: RecipeServings) {
    const recipe = catalog[index];
    const score = scores[index] ?? (scores[index] = baseScore(recipe, index));
    return score - recipeMinutesForServings(recipe, servings) / divisor - penalties[index];
  }
  return { scoreFor, updateFavorites };
}

export function rankRecipes(catalog: readonly Recipe[], plan: ScorePlan, profile: RecipeProfile, meal?: Meal): readonly Recipe[] {
  const { orders, scoreFor } = rankingFor(catalog, plan, profile, meal);
  const servings = profile.servings;
  const current = orders[servings];
  if (current) return current;
  // Preferences and whole-minute durations create many ties. Sort distinct scores,
  // keeping catalog order inside each bucket, without rounding or limiting results.
  const buckets = new Map<number, Recipe[]>();
  for (let i = 0; i < catalog.length; i++) {
    const score = scoreFor(i, servings);
    if (score === -Infinity) continue;
    const bucket = buckets.get(score);
    if (bucket) bucket.push(catalog[i]);
    else buckets.set(score, [catalog[i]]);
  }
  const ranked: Recipe[] = [];
  for (const score of [...buckets.keys()].sort((a, b) => b - a)) {
    const entries = buckets.get(score)!;
    for (let i = 0; i < entries.length; i++) ranked.push(entries[i]);
  }
  orders[servings] = ranked;
  return ranked;
}

type ScoredChoice = MealChoice & { score: number };

// Select only the three shown on home. Ties keep the original catalog order.
function variedChoices(eligible: ScoredChoice[]) {
  const choices: MealChoice[] = [];
  while (eligible.length && choices.length < 3) {
    let best = 0;
    let leastOverlap = Infinity;
    for (let i = 0; i < eligible.length; i++) {
      const candidate = eligible[i];
      let overlap = 0;
      for (let j = 0; j < choices.length; j++) {
        const { recipe } = choices[j];
        if (candidate.recipe.mainIngredient === recipe.mainIngredient) overlap++;
        if (candidate.recipe.flavor === recipe.flavor) overlap++;
      }
      const earlier = (candidate.start ?? 0) - (eligible[best].start ?? 0);
      if (overlap < leastOverlap || (overlap === leastOverlap && (earlier < 0 || (earlier === 0 && candidate.score > eligible[best].score)))) {
        best = i;
        leastOverlap = overlap;
      }
    }
    const [{ recipe, start }] = eligible.splice(best, 1);
    choices.push({ recipe, start });
  }
  return choices;
}

export function recommendMeals(catalog: readonly Recipe[], plan: MealPlan, profile: RecipeProfile) {
  for (const { meal, slots } of plan.windows) {
    if (slots?.length === 0) continue;
    const ranking = rankingFor(catalog, plan, profile, meal);
    const key = JSON.stringify([profile.servings, slots]);
    if (ranking.home?.key === key) {
      if (ranking.home.choices.length) return { meal, choices: ranking.home.choices };
      continue;
    }
    const eligible: ScoredChoice[] = [];
    for (let index = 0; index < catalog.length; index++) {
      const recipe = catalog[index];
      if (recipe.menuOnly || recipe.maxServings < profile.servings || !recipe.meals.includes(meal)) continue;
      const slot = cookingSlot(slots, recipeMinutesForServings(recipe, profile.servings) + prepAndCleanupMinutes);
      if (slots && !slot) continue;
      const score = ranking.scoreFor(index, profile.servings);
      if (score !== -Infinity) eligible.push({ recipe, start: slot?.start, score });
    }
    const choices = variedChoices(eligible);
    ranking.home = { key, choices };
    if (choices.length) return { meal, choices };
  }
}

export function toggleCooked(profile: RecipeProfile, id: string, date: LocalDate, meal: Meal | undefined): RecipeProfile {
  const sameRecord = (record: RecipeHistory) => record.date === date && record.id === id && record.meal === meal;
  if (profile.history.some(sameRecord)) return { ...profile, history: profile.history.filter(record => !sameRecord(record)) };
  if (!meal) return profile;
  const previous = profile.history.filter(record => record.meal || record.date !== date || record.id !== id);
  const history = [{ id, date, meal }, ...previous].sort((first, second) => second.date.localeCompare(first.date));
  return { ...profile, history: history.slice(0, 90) };
}
