import type { Appliance, ApplianceCareAnalysisDraft, ApplianceCareTaskDraft } from './contracts';
import { preserveApplianceIdentity } from './appliance-identity.ts';
import type { ChoreDefinition } from '../../domain/chores/types';
import type { EntityId } from '../../domain/shared/types';
import type { ApprovedApplianceCareTask, ApplianceCareProductIdentity } from './to-chore-definition';
import { applianceCareChoreName, toApplianceCareChore } from './to-chore-definition.ts';
import { applianceDisplayName } from './display-name.ts';
import { applianceNickname } from './appliance-nickname.ts';

export function effectiveApplianceIntervalDays(
  manufacturerIntervalDays?: number,
  userIntervalDays?: number,
): number | undefined {
  return userIntervalDays ?? manufacturerIntervalDays;
}

export function shouldScheduleApplianceCareTask(
  task: ApplianceCareTaskDraft,
  userIntervalDays?: number,
): boolean {
  return effectiveApplianceIntervalDays(task.recommendedIntervalDays, userIntervalDays) !== undefined;
}

export function hasExactChoreNameDuplicate(
  existingChores: readonly Pick<ChoreDefinition, 'id' | 'name'>[],
  proposedName: string,
  exceptChoreId?: EntityId,
): boolean {
  return existingChores.some((chore) => chore.id !== exceptChoreId && chore.name === proposedName);
}

/** Callers scope the candidates to this device, including older records linked by product identity. */
export function findApplianceTaskChore(product: Pick<Appliance, 'productName' | 'category'>, chores: readonly ChoreDefinition[], taskName: string) {
  const active = chores.filter(chore => !chore.archived);
  const linked = active.filter(chore => chore.applianceTaskName === taskName);
  if (linked.length) return linked.length === 1 ? linked[0] : undefined;
  const displayName = applianceCareChoreName(product, taskName);
  const legacy = active.filter(chore => !chore.applianceTaskName && (chore.name === displayName || chore.name === taskName));
  return legacy.length === 1 ? legacy[0] : undefined;
}

/** Settings on another screen can change the same cadence while the editor is open. */
export function applianceTaskCadenceKey(chore?: ChoreDefinition) {
  return chore ? JSON.stringify([chore.id, chore.userIntervalDays, chore.recommendedCycleDays, chore.manufacturerRecommendedIntervalDays,
    chore.frequencyDaysByMode, chore.requiresCycleSelection, chore.personalSchedule?.once, chore.personalSchedule?.monthlyDay]) : null;
}

export class ApplianceTaskCycleConflict extends Error {}

export function buildReviewedApplianceChore(options: {
  id: EntityId;
  householdId: EntityId;
  applianceId: EntityId;
  product: Omit<ApplianceCareProductIdentity, 'applianceId'>;
  analysis: ApplianceCareAnalysisDraft;
  approved: ApprovedApplianceCareTask;
  existing?: ChoreDefinition;
}): { definition: ChoreDefinition; hasCycle: boolean } {
  const existing = options.existing;
  const userIntervalDays = options.approved.resetUserInterval ? undefined : options.approved.userIntervalDays
    ?? existing?.userIntervalDays
    ?? existing?.recommendedCycleDays;
  const definition = toApplianceCareChore(
    options.id,
    options.householdId,
    { ...options.product, applianceId: options.applianceId },
    options.analysis,
    { task: options.approved.task, ...(userIntervalDays !== undefined ? { userIntervalDays } : {}) },
  );
  const hasCycle = shouldScheduleApplianceCareTask(options.approved.task, definition.userIntervalDays)
    || Boolean(existing?.personalSchedule?.once || existing?.personalSchedule?.monthlyDay !== undefined);
  if (!existing) return { definition, hasCycle };

  return {
    hasCycle,
    definition: {
      ...definition,
      enabled: hasCycle && !existing.archived
        && (existing.enabled || Boolean(existing.requiresCycleSelection)),
      ...(existing.archived !== undefined ? { archived: existing.archived } : {}),
      ...(existing.personalSchedule ? { personalSchedule: existing.personalSchedule } : {}),
      ...(existing.personalScheduleDefaults ? { personalScheduleDefaults: existing.personalScheduleDefaults } : {}),
      load: existing.load,
      windowRadiusDays: existing.windowRadiusDays,
      ...(existing.userWindowRadiusDays !== undefined ? { userWindowRadiusDays: existing.userWindowRadiusDays } : {}),
      maxShiftDays: existing.maxShiftDays,
      holidayPriority: existing.holidayPriority,
      ...(existing.laundryDryingPreference !== undefined ? { laundryDryingPreference: existing.laundryDryingPreference } : {}),
      requiresCycleSelection: !hasCycle,
    },
  };
}

export function retireApplianceTaskSnapshot(chore: ChoreDefinition): ChoreDefinition {
  const { applianceCareSource: _previousSource, ...userDataAndDefinition } = chore;
  return {
    ...userDataAndDefinition,
    enabled: false,
    description: 'この項目は最新のメーカー公式解析結果に含まれていません。過去の実施履歴は保持しています。',
    instructions: [],
    tools: [],
    cautions: [],
    manufacturerRecommendedIntervalDays: undefined,
    manufacturerRecommendedConditions: undefined,
    estimatedMinutes: undefined,
  };
}

/** The same review/dedup/reanalysis policy serves personal SQL and encrypted shared events. */
export function planReviewedApplianceSave(options: {
  householdId: string; applianceId: string; now: string;
  product: Omit<ApplianceCareProductIdentity, 'applianceId'>;
  analysis: ApplianceCareAnalysisDraft; approvedTasks: readonly ApprovedApplianceCareTask[];
  existingAppliance?: Pick<Appliance, 'manufacturer' | 'productName' | 'modelNumber' | 'createdAt'> & { displayName?: string; category?: string | null; manualDigest?: string | null };
  allChores: readonly ChoreDefinition[]; newChoreId: (taskName: string) => string;
}) {
  const { approvedTasks, allChores, applianceId, existingAppliance: existing } = options;
  const { product, analysis } = preserveApplianceIdentity(options.product, options.analysis, existing);
  if (approvedTasks.length > 40 || analysis.tasks.length === 0 || analysis.tasks.length > 40) throw new RangeError('お手入れ項目は1〜40件の範囲で保存してください。');
  if (new Set(analysis.tasks.map((task) => task.name)).size !== analysis.tasks.length
    || new Set(approvedTasks.map((item) => item.task.name)).size !== approvedTasks.length
    || approvedTasks.some((item) => !analysis.tasks.some((task) => task.name === item.task.name && JSON.stringify(task) === JSON.stringify(item.task)))) {
    throw new Error('確認対象のお手入れ項目が解析結果と一致しません。');
  }
  if (existing && (existing.manufacturer !== product.manufacturer || existing.productName !== product.productName || existing.modelNumber !== product.modelNumber)) {
    throw new Error('保存済み家電のメーカー・製品名・型番は再解析で変更できません。別の家電として登録してください。');
  }
  const appliance: Appliance = { id: applianceId, householdId: options.householdId, manufacturer: product.manufacturer,
    productName: product.productName, modelNumber: product.modelNumber, category: product.category ?? undefined,
    displayName: (existing && applianceNickname(existing, existing.displayName)) || applianceDisplayName(product), officialProductUrl: product.officialProductUrl, officialManualUrl: product.manualUrl,
    analysis, createdAt: existing?.createdAt ?? options.now, updatedAt: options.now };
  const previous = allChores.filter((chore) => chore.applianceId === applianceId || (!chore.applianceId && product.manufacturer && product.productName && product.modelNumber
    && chore.applianceCareSource?.manufacturer === product.manufacturer && chore.applianceCareSource.productName === product.productName
    && chore.applianceCareSource.modelNumber === product.modelNumber));
  const matchedIds = new Set<string>();
  const definitions = new Map<string, ChoreDefinition>();
  const newChoreIds = new Set<string>();
  const namesById = new Map(allChores.map(chore => [chore.id, chore.name]));
  const nameCounts = new Map<string, number>();
  for (const name of namesById.values()) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  const retain = (definition: ChoreDefinition) => {
    const old = namesById.get(definition.id);
    if (old !== undefined) nameCounts.set(old, nameCounts.get(old)! - 1);
    namesById.set(definition.id, definition.name);
    nameCounts.set(definition.name, (nameCounts.get(definition.name) ?? 0) + 1);
    definitions.set(definition.id, definition);
  };
  const approvedByName = new Map(approvedTasks.map((item) => [item.task.name, item]));
  const currentNames = new Set(analysis.tasks.map((task) => task.name));
  let scheduledTaskCount = 0; let duplicateTaskCount = 0; let noCycleTaskCount = 0;
  for (const task of analysis.tasks) {
    const approved = approvedByName.get(task.name);
    let matched = previous.find((chore) => !matchedIds.has(chore.id)
      && (chore.applianceTaskName === task.name || (!chore.applianceTaskName && chore.name === task.name)));
    if (!matched) {
      const expectedName = applianceCareChoreName(product, task.name);
      const same = previous.filter(chore => !matchedIds.has(chore.id) && namesById.get(chore.id) === expectedName);
      // A provider may add/remove an already displayed appliance prefix. Only
      // an unambiguous task of this same product can retain the prior identity.
      if (same.length === 1) matched = same[0];
    }
    if (!approved && !matched) continue;
    const { definition, hasCycle } = buildReviewedApplianceChore({ id: matched?.id ?? options.newChoreId(task.name),
      householdId: options.householdId, applianceId, product, analysis, approved: approved ?? { task }, ...(matched ? { existing: matched } : {}) });
    if (matched) matchedIds.add(matched.id);
    if (!approved || !hasCycle) {
      if (approved && !hasCycle) noCycleTaskCount++;
      if (matched) retain({ ...definition, enabled: false });
      continue;
    }
    if ((nameCounts.get(definition.name) ?? 0) - (matched && namesById.get(matched.id) === definition.name ? 1 : 0) > 0) {
      duplicateTaskCount++;
      if (matched) retain({ ...definition, name: matched.name, enabled: false });
      continue;
    }
    retain(definition); if (!matched) newChoreIds.add(definition.id);
    if (definition.enabled) scheduledTaskCount++;
  }
  for (const chore of previous) if (!matchedIds.has(chore.id)) definitions.set(chore.id,
    currentNames.has(chore.applianceTaskName ?? chore.name) ? { ...chore, enabled: false } : retireApplianceTaskSnapshot(chore));
  return { appliance, definitions: [...definitions.values()], newChoreIds,
    result: { applianceId, scheduledTaskCount, duplicateTaskCount, noCycleTaskCount } };
}
