import { useSyncExternalStore } from 'react';
import Storage from 'expo-sqlite/kv-store';
import { commonIngredients, isMeal, recipeCategories, allRecipeVersions } from './catalog';
import { savedRecipeServings, type RecipeProfile } from './recommendations';

type DemoSnapshot = { profile: RecipeProfile; loaded: boolean; error?: string };

const emptyProfile: RecipeProfile = { history: [], preferences: { ingredients: [], dishes: [], categories: [] }, servings: savedRecipeServings(undefined) };
const recipeIds = new Set(allRecipeVersions.map(recipe => recipe.id));

function readProfile(raw: string | null): RecipeProfile {
  if (!raw) return emptyProfile;
  const data = JSON.parse(raw) as Partial<RecipeProfile> | null;
  const choices = (values: unknown, allowed: Iterable<string>) => {
    if (!Array.isArray(values) || !values.length) return [];
    const selected = new Set(values);
    const valid: string[] = [];
    for (const value of allowed) if (selected.has(value)) valid.push(value);
    return valid;
  };
  return {
    servings: savedRecipeServings(data?.servings),
    history: Array.isArray(data?.history) ? data.history.filter(record =>
      record && recipeIds.has(record.id) && typeof record.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(record.date),
    ).map(({ id, date, meal }) => ({ id, date, meal: isMeal(meal) ? meal : undefined }))
      .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 90) : [],
    preferences: {
      ingredients: choices(data?.preferences?.ingredients, commonIngredients),
      dishes: choices(data?.preferences?.dishes, recipeIds),
      categories: choices(data?.preferences?.categories, recipeCategories),
    },
  };
}

function createDemoStore(key: string) {
  let state: DemoSnapshot = { profile: emptyProfile, loaded: false };
  let committed = emptyProfile;
  let started = false;
  let revision = 0;
  let writes = Promise.resolve();
  const listeners = new Set<() => void>();
  const publish = (snapshot: DemoSnapshot) => {
    state = snapshot;
    listeners.forEach(listener => listener());
  };
  const load = () => {
    if (started) return;
    started = true;
    void Storage.getItemAsync(key).then(raw => {
      committed = readProfile(raw);
      publish({ profile: committed, loaded: true });
    }).catch(() => {
      started = false;
      publish({ profile: committed, loaded: false, error: '記録を読み込めませんでした。' });
    });
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      load();
      return () => { listeners.delete(listener); };
    },
    snapshot: () => state,
    retry: load,
    update(change: (previous: RecipeProfile) => RecipeProfile) {
      if (!state.loaded) return;
      const edited = change(state.profile);
      const currentRevision = ++revision;
      publish({ profile: edited, loaded: true });
      writes = writes.then(async () => {
        await Storage.setItemAsync(key, JSON.stringify(edited));
        committed = edited;
      }).catch(() => {
        if (revision === currentRevision) {
          publish({ profile: committed, loaded: true, error: '保存できませんでした。もう一度操作してください。' });
        }
      });
    },
  };
}

const liveDemo = createDemoStore('liflow.recipe-demo.v1');
const fixtureDemo = createDemoStore('liflow.recipe-demo.preview.v1');

export function useRecipeDemo(preview: boolean) {
  const store = preview ? fixtureDemo : liveDemo;
  return { ...useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot), update: store.update, retry: store.retry };
}
