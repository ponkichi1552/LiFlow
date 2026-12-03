import { hasChoreScheduleSettings } from '../../domain/chores/cycle-policy.ts';
import { presentedChoreRecipe } from '../../domain/chores/chore-presentation.ts';
import type { ChoreDefinition } from '../../domain/chores/types.ts';

const manualCalendarRecipes = new Set([
  'liflow-catalog-6.023', // 枕本体の洗濯
  'liflow-catalog-6.064', // 浴槽だけの清掃
  'liflow-catalog-6.091', // よく使う物を定位置に戻す
  'liflow-catalog-6.095', // 家計・支払いの期限を確認する
]);

export function isManualCalendarRecipe(chore: Omit<ChoreDefinition, 'householdId'>) {
  return manualCalendarRecipes.has(presentedChoreRecipe(chore)?.id ?? '');
}

export function canConfigureChoreSchedule(chore: Omit<ChoreDefinition, 'householdId'>) {
  return !chore.archived && (hasChoreScheduleSettings(chore) || isManualCalendarRecipe(chore));
}
