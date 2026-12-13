import type { SQLiteDatabase } from 'expo-sqlite';
import type { ChoreDefinition, ChoreScheduleEntry, ChoreState, FrequencyMode } from '../../domain/chores/types';
import type { LocalDate } from '../../domain/shared/types';
import type { AdaptivePlacementLoad } from '../../domain/scheduling/adaptive/placement';
import type { PersonalAdaptiveRoundPlacement as AdaptiveRoundPlacement } from '../../domain/scheduling/adaptive/personal-models';
import { adaptiveDryingSuitability, adaptivePlacementSearchExtent, adaptiveWindowRadius, unionInstantSpans,
  weeklyAvailabilityDates } from '../../domain/scheduling/adaptive/placement.ts';
import { personalAdaptiveRepresentativeDays, personalAdaptiveNextIntervalDays, personalAdaptiveModelIsDaily } from '../../domain/scheduling/adaptive/personal-models.ts';
import { addDays, daysBetween } from '../../domain/scheduling/local-date.ts';
import { usesPersonalAdaptivePlanner } from '../../domain/chores/personal-catalog.ts';
import { privateChoreHistoryPolicy } from '../../domain/chores/private-cadence-policy.ts';
import { replayAdaptiveHistory } from '../../domain/scheduling/adaptive/history.ts';
import { adaptiveRoundEntry, adaptiveRoundIsProtected, personalAdaptiveSearchesNearby, personalAdaptiveSearchesNextWeeklySlot,
  planPersonalAdaptiveRounds } from '../../features/planner/adaptive-rounds.ts';
import type { AdaptiveRoundRequest } from '../../features/planner/adaptive-rounds';
import type { prepareAdaptivePlacementInput } from '../../features/planner/adaptive-input';
import { adaptivePersonalRoundId, applyAdaptivePersonalOperationInside, initializeAdaptivePersonalChoreInside,
  readAllAdaptivePersonalInside, readAdaptivePersonalInside, replanAdaptivePersonalBatchInside } from './adaptive-personal-chores.ts';
import type { AdaptivePersonalOperation, AdaptivePersonalPlanning, AdaptivePersonalReceipt, AdaptivePersonalView } from './adaptive-personal-chores';
import { personalChoreUsesWeather, personalLaundryDryingWindow } from '../../features/weather/chore-weather.ts';
import { connectedReplanIds } from '../../features/planner/connected-replan-ranges.ts';
import { weatherChangeDays } from '../../features/planner/weather-change-days.ts';
import { createMetWeatherEvaluator } from '../../../server/appliance-care-api/src/weather/forecast.mjs';

type Geometry = ReturnType<typeof prepareAdaptivePlacementInput>;
type Fingerprint = (value: unknown) => string;
export interface PersonalAdaptiveContext {
  clothingRegion?: import('../../domain/scheduling/adaptive/seasonal').ClothingRegion;
  householdId: string; ownerId: string; today: LocalDate; now: string; mode: FrequencyMode;
  chores: readonly ChoreDefinition[]; states: readonly ChoreState[];
  assignedMemberIds(choreId: string): readonly string[];
  /** Original timing/configuration revision, independent of screen render, current hour and today's date. */
  sourceRevision: string;
  prepareGeometry(): Promise<Geometry> | Geometry;
  fixedLoads: readonly AdaptivePlacementLoad[];
  /** Internal cache provenance, kept separate from spent work on the same seasonal round. */
  seasonalPendingRoundIds?: ReadonlySet<string>;
  /** A linked common chore supplies its load once; the private definition/history remains intact. */
  suppressedChoreIds?: ReadonlySet<string>;
  assertInputsCurrent(): Promise<void> | void;
  fingerprint: Fingerprint;
}
interface SavedInput { sourceRevision: string; geometry: Geometry; definitions: Record<string, string>; fixedLoads?: readonly AdaptivePlacementLoad[]; suppressedChoreIds?: readonly string[] }
function definitionSignature(chore: ChoreDefinition, fingerprint: Fingerprint) {
  const outdoorDrying = personalLaundryDryingWindow(chore);
  return fingerprint([chore.enabled, chore.estimatedMinutes, chore.load, chore.holidayPriority, chore.userWindowRadiusDays,
    chore.recommendedCycleDays, chore.userIntervalDays, chore.frequencyDaysByMode, chore.laundryDryingPreference, chore.personalSchedule,
    ...(outdoorDrying ? [outdoorDrying] : [])]);
}
function loadFor(chore: ChoreDefinition, plan: AdaptiveRoundPlacement): AdaptivePlacementLoad {
  return { roundId: plan.id, date: plan.recommendedDate, minutes: chore.estimatedMinutes ?? null, load: chore.load, slot: plan.slot };
}
function requests(input: PersonalAdaptiveContext, views: ReadonlyMap<string, AdaptivePersonalView>, ids: ReadonlySet<string>,
  trigger: AdaptiveRoundRequest['trigger']): AdaptiveRoundRequest[] {
  return input.chores.flatMap(chore => {
    const view = views.get(chore.id);
    return !input.suppressedChoreIds?.has(chore.id) && ids.has(chore.id) && view?.state.policy.enabled && view.state.model ? [{ chore, roundId: adaptivePersonalRoundId(chore.id, view.state, input.fingerprint),
      state: view.state, previous: view.plan, trigger }] : [];
  });
}
function allocate(input: PersonalAdaptiveContext, geometry: Geometry, views: ReadonlyMap<string, AdaptivePersonalView>, tasks: readonly AdaptiveRoundRequest[], spreadInitialLightChores = false) {
  const ids = new Set(tasks.map(task => task.chore.id));
  const fixedLoads = [...input.fixedLoads, ...input.chores.flatMap(chore => {
    const view = views.get(chore.id); const plan = view?.plan;
    return chore.enabled && !chore.archived && view?.state.policy.enabled && !input.suppressedChoreIds?.has(chore.id) && !ids.has(chore.id) && plan ? [loadFor(chore, plan)] : [];
  })];
  const place = (requests: readonly AdaptiveRoundRequest[]) => planPersonalAdaptiveRounds({ requests, geometry,
    ownerId: input.ownerId, today: input.today, now: Date.parse(input.now), fixedLoads, fingerprint: input.fingerprint, spreadInitialLightChores });
  const ordinaryRequests = new Map<string, AdaptiveRoundRequest>();
  const requireNominalWindow = new Set<string>();
  const proposedRequests = tasks.map(request => {
    const { roundId, state, trigger, previous } = request;
    if (trigger === 'complete' && !previous && state.placementFallback?.preserveWindowWidth) {
      const { originalRecommendation, originalLearnedBaseDate } = state.placementFallback;
      if (state.cadenceRecommendation?.confirmedCycle) {
        // The ordinary plan must keep its weekly availability search when a proposed day is busy.
        const ordinary = { ...request, state: { ...state, placementFallback: undefined, cadenceRecommendation: originalRecommendation } };
        const { chore } = request;
        if (personalChoreUsesWeather(chore) || chore.applianceId || chore.applianceCareSource
          || chore.userWindowRadiusDays !== undefined && !chore.customPersonal) return ordinary;
        requireNominalWindow.add(roundId);
        ordinaryRequests.set(roundId, ordinary);
        return request;
      }
      if (state.placementFallback.requireNominalWindow) requireNominalWindow.add(roundId);
      ordinaryRequests.set(roundId, { ...request, state: { ...state, cadenceRecommendation: originalRecommendation,
        ...(originalLearnedBaseDate ? { learnedBaseDate: originalLearnedBaseDate } : {}) } });
    } else if (trigger === 'replan' && previous?.monthlyFallback) {
      const { date, reference } = previous.monthlyFallback;
      if (previous.monthlyFallback.requireNominalWindow) requireNominalWindow.add(roundId);
      if (!previous.cadenceReference) {
        if (!state.learnedBaseDate) return request;
        ordinaryRequests.set(roundId, { ...request, previous: { ...previous, monthlyFallback: undefined },
          state: { ...state, learnedBaseDate: date } });
        return request;
      }
      ordinaryRequests.set(roundId, { ...request,
        previous: { ...previous, cadenceReference: undefined, monthlyFallback: undefined },
        state: { ...state, cadenceRecommendation: reference ? { date, reference } : undefined,
          regularBaseDate: reference ? state.regularBaseDate : date } });
      return { ...request, state: { ...state,
        cadenceRecommendation: { date: previous.originalBaseDate, reference: previous.cadenceReference } } };
    }
    return request;
  });
  const proposed = place(proposedRequests);
  if (!ordinaryRequests.size) return proposed;

  // Evaluate two complete sets of reservations. Taking rows from both could
  // give two chores the same time slot or change a neighbouring chore's width.
  const ordinary = place(tasks.map(request => ordinaryRequests.get(request.roundId) ?? request));
  const width = (plan: AdaptiveRoundPlacement) => plan.displayedWindow
    ? daysBetween(plan.displayedWindow.from, plan.displayedWindow.through) : 0;
  for (const [roundId, plan] of proposed) {
    const usual = ordinary.get(roundId)!;
    if (width(plan) !== width(usual) || !plan.slot && (usual.slot || ordinaryRequests.has(roundId))) return ordinary;
    if (usual.slot && requireNominalWindow.has(roundId)) {
      const from = plan.basicWindow?.from ?? plan.originalBaseDate;
      const through = plan.basicWindow?.through ?? plan.originalBaseDate;
      if (plan.recommendedDate < from || plan.recommendedDate > through) return ordinary;
    }
  }
  for (const roundId of ordinaryRequests.keys()) {
    const plan = proposed.get(roundId)!;
    const usual = ordinary.get(roundId)!;
    if (plan.originalBaseDate !== usual.originalBaseDate) proposed.set(roundId, { ...plan, monthlyFallback: {
      date: usual.originalBaseDate, ...(usual.cadenceReference ? { reference: usual.cadenceReference } : {}),
      ...(requireNominalWindow.has(roundId) ? { requireNominalWindow: true } : {}),
    } });
  }
  return proposed;
}
function planning(input: PersonalAdaptiveContext, geometry: Geometry | (() => Geometry | Promise<Geometry>), views: Map<string, AdaptivePersonalView>, phase: string,
  prepared?: ReadonlyMap<string, AdaptiveRoundPlacement>, globalModeChange = false): AdaptivePersonalPlanning {
  return { today: input.today, now: input.now, inputRevision: input.fingerprint([input.sourceRevision, phase]), assertInputsCurrent: input.assertInputsCurrent,
    async plan({ roundId, state, previous, trigger }) {
      if (prepared?.has(roundId)) return prepared.get(roundId)!;
      const chore = input.chores.find(chore => chore.id === state.policy.choreId);
      if (!chore) throw new Error('対象の個人家事が見つかりません。');
      const prior = trigger === 'settings' && !state.policy.schedule ? views.get(chore.id)?.state.policy.schedule : undefined;
      if (prior && !prior.once && prior.monthlyDay === undefined && !prior.calendarTiming) {
        // Clearing a start date must not undo a calendar move or recycle the cleared date as the initial seed.
        if (previous?.manualDate) return previous;
        if (!state.lastPlanCompletion && !state.policy.planningAnchorDate) previous = null;
      }
      const configured = typeof geometry === 'function' ? await geometry() : geometry;
      const request = { chore, roundId, state, previous, trigger, globalModeChange };
      const suggestion = allocate(input, configured, views, [request]).get(roundId)!;
      const fallback = state.placementFallback;
      if (previous || trigger !== 'complete' || !fallback || fallback.preserveWindowWidth
        || suggestion.slot && (!fallback.exactDate || suggestion.recommendedDate === fallback.exactDate)) return suggestion;
      const ordinary = { ...state, cadenceRecommendation: fallback.originalRecommendation };
      const original = allocate(input, configured, views, [{ ...request, state: ordinary }]).get(roundId)!;
      return suggestion.slot && !original.slot ? suggestion : original;
    } };
}
function searchableDates(view: AdaptivePersonalView, chore: ChoreDefinition, today: LocalDate,
  configuredDays: Parameters<typeof weeklyAvailabilityDates>[0]) {
  if (!view.plan || !view.state.model) return null;
  const anchor = view.state.lastPlanCompletion?.date ?? view.state.policy.planningAnchorDate;
  const period = anchor ? personalAdaptiveNextIntervalDays(view.state.model, anchor, view.state.model.method === 'monthlyDate' ? view.state.lastPlanCompletion?.ruleDate : undefined) : personalAdaptiveRepresentativeDays(view.state.model);
  const radius = chore.userWindowRadiusDays ?? (view.state.learnedBaseDate ? 0 : adaptiveWindowRadius(period));
  const extent = adaptivePlacementSearchExtent(radius, Boolean(anchor) && personalAdaptiveSearchesNearby(chore, view.state.policy));
  const from = addDays(view.plan.originalBaseDate, -extent);
  const through = addDays(view.plan.originalBaseDate, extent);
  const weekly = radius === 0 && chore.estimatedMinutes !== undefined && personalAdaptiveSearchesNextWeeklySlot(chore, view.state)
    && !view.plan.cadenceReference?.recoveredAfterExpiry
    ? weeklyAvailabilityDates(configuredDays, view.plan.originalBaseDate, today, chore.estimatedMinutes)?.alternate.date : undefined;
  const dates = [from, through, view.plan.recommendedDate, ...(weekly ? [weekly] : [])].sort();
  return { from: dates[0], through: dates[dates.length - 1] };
}
function changedGeometryDates(before: Geometry | null, after: Geometry, fingerprint: Fingerprint): Set<LocalDate> {
  const result = new Set<LocalDate>();
  const priorDays = new Map(before?.days.map(day => [day.date, day]) ?? []);
  const nextDays = new Map(after.days.map(day => [day.date, day]));
  const previousBusy = new Set(before?.busy.map(span => JSON.stringify(span)) ?? []);
  const nextBusy = new Set(after.busy.map(span => JSON.stringify(span)));
  const changed = unionInstantSpans([...(before?.busy ?? []).filter(span => !nextBusy.has(JSON.stringify(span))),
    ...after.busy.filter(span => !previousBusy.has(JSON.stringify(span)))]);
  let position = 0;
  const days = [...new Map([...priorDays, ...nextDays]).values()].sort((a, b) => a.date.localeCompare(b.date));
  for (const day of days) {
    const previousDay = priorDays.get(day.date) ?? null;
    const nextDay = nextDays.get(day.date) ?? null;
    // Most days are identical after a calendar edit. Keep canonical equality
    // for saved geometry whose JSON fields were written in a different order.
    if (JSON.stringify(previousDay) !== JSON.stringify(nextDay) && fingerprint(previousDay) !== fingerprint(nextDay)) {
      result.add(day.date);
      continue;
    }
    while (position < changed.length && changed[position].end <= day.bounds.start) position++;
    if (changed[position]?.start < day.bounds.end) result.add(day.date);
  }
  return result;
}
/** Recalculate the connected set sharing candidate dates. Fixed/today/tomorrow rounds are immutable inputs. */
function affected(input: PersonalAdaptiveContext, views: ReadonlyMap<string, AdaptivePersonalView>, previous: SavedInput | null,
  geometry: Geometry, explicitlyChanged: ReadonlySet<string>) {
  const changedDays = changedGeometryDates(previous?.geometry ?? null, geometry, input.fingerprint);
  const priorLoads = new Map((previous?.fixedLoads ?? []).map(load => [load.roundId, load]));
  const nextLoads = new Map(input.fixedLoads.map(load => [load.roundId, load]));
  for (const id of new Set([...priorLoads.keys(), ...nextLoads.keys()])) {
    const before = priorLoads.get(id); const after = nextLoads.get(id);
    if (input.fingerprint(before ?? null) === input.fingerprint(after ?? null)) continue;
    for (const load of [before, after]) if (load) {
      changedDays.add(load.date);
      if (load.slot) for (const day of geometry.days) if (day.bounds.start < load.slot.end && day.bounds.end > load.slot.start) changedDays.add(day.date);
    }
  }
  const newWeather = createMetWeatherEvaluator(geometry.weatherForecast);
  const weatherDays = geometry.weatherForecast ? weatherChangeDays(geometry.days, previous?.geometry?.weatherForecast,
    geometry.weatherForecast, input.fingerprint) : [];
  const configuredDays = new Map(geometry.days.map(day => [day.date, day]));
  const candidates = input.chores.flatMap(chore => {
    const view = views.get(chore.id);
    if (input.suppressedChoreIds?.has(chore.id) || !view?.state.model || !view.plan || !chore.enabled || chore.archived) return [];
    if (adaptiveRoundIsProtected(view.plan, input.today, !view.state.learnedBaseDate && personalAdaptiveModelIsDaily(view.state.model))) return [];
    const range = searchableDates(view, chore, input.today, configuredDays)!;
    const outdoorDrying = personalLaundryDryingWindow(chore);
    const through = outdoorDrying ? addDays(range.through, 1) : range.through;
    const weatherChanged = newWeather && personalChoreUsesWeather(chore) && weatherDays.some(date => date >= range.from && date <= through)
      && (outdoorDrying ? !view.plan.slot || adaptiveDryingSuitability(newWeather, view.plan.slot, outdoorDrying) !== null
        : view.plan.slot && newWeather.evaluate(view.plan.slot.start, view.plan.slot.end).known);
    return [{ chore, range, changed: explicitlyChanged.has(chore.id) || previous?.definitions[chore.id] !== definitionSignature(chore, input.fingerprint)
      || previous?.suppressedChoreIds?.includes(chore.id) || [...changedDays].some(date => date >= range.from && date <= range.through)
      || Boolean(weatherChanged) }];
  });
  return connectedReplanIds(candidates.map(row => ({ id: row.chore.id, ...row.range, changed: row.changed })));
}
async function requireTransaction(database: SQLiteDatabase) {
  if (!await database.isInTransactionAsync()) throw new Error('個人家事と予定は同じトランザクションで保存してください。');
}
async function savedInput(database: SQLiteDatabase, householdId: string): Promise<SavedInput | null> {
  const row = await database.getFirstAsync<{ source_revision: string; geometry_json: string }>('SELECT source_revision,geometry_json FROM personal_adaptive_inputs WHERE household_id=?', householdId);
  if (!row) return null;
  const parsed = JSON.parse(row.geometry_json) as Omit<SavedInput, 'sourceRevision'>;
  if (!parsed.geometry || !parsed.definitions) throw new Error('保存された個人予定の計算版を確認してください。');
  return { ...parsed, sourceRevision: row.source_revision };
}
function currentDefinitions(input: PersonalAdaptiveContext) {
  return Object.fromEntries(input.chores.map(chore => [chore.id, definitionSignature(chore, input.fingerprint)]));
}
async function saveInput(database: SQLiteDatabase, input: PersonalAdaptiveContext, geometry: Geometry) {
  await input.assertInputsCurrent();
  await database.runAsync(`INSERT INTO personal_adaptive_inputs VALUES(?,?,?) ON CONFLICT(household_id)
    DO UPDATE SET source_revision=excluded.source_revision,geometry_json=excluded.geometry_json`, input.householdId, input.sourceRevision,
  JSON.stringify({ geometry, definitions: currentDefinitions(input), fixedLoads: input.fixedLoads, suppressedChoreIds: [...input.suppressedChoreIds ?? []].sort() }));
}

/** Initial generation and legitimate input changes only. Render/day passage reads the durable projection. */
export async function synchronizePersonalAdaptiveInside(database: SQLiteDatabase, input: PersonalAdaptiveContext, firstSetup = false) {
  await requireTransaction(database); const views = await readAllAdaptivePersonalInside(database);
  const ownChores = input.chores.filter(chore => usesPersonalAdaptivePlanner(chore) && !chore.archived && privateChoreHistoryPolicy(chore, input.mode).kind === 'personal');
  if (!ownChores.length) return views;
  const missing = ownChores.filter(chore => chore.enabled && !views.has(chore.id));
  const policyChanged = ownChores.filter(chore => {
    const view = views.get(chore.id); if (!view) return false;
    const policy = privateChoreHistoryPolicy(chore, input.mode);
    return view.state.policy.mode !== input.mode || view.state.policy.enabled !== policy.enabled
      || view.state.policy.fixedDays !== policy.fixedDays || view.state.policy.version !== policy.version
      || JSON.stringify(view.state.policy.schedule ?? null) !== JSON.stringify(policy.schedule ?? null)
      || (['frequent', 'balanced', 'relaxed'] as const).some(mode => view.state.policy.initialDays[mode] !== policy.initialDays[mode]);
  });
  if (!missing.length && !policyChanged.length) {
    // A stable cold read needs only the signatures. Keep half a year of placement geometry
    // and any saved forecast inside SQLite until an input really requires replanning.
    const saved = await database.getFirstAsync<{ definitions: string | null }>(`SELECT json_extract(geometry_json,'$.definitions') AS definitions
      FROM personal_adaptive_inputs WHERE household_id=? AND source_revision=? AND json_type(geometry_json,'$.geometry')='object'`,
    input.householdId, input.sourceRevision);
    if (saved?.definitions) {
      const definitions = JSON.parse(saved.definitions) as Record<string, string>;
      if (ownChores.every(chore => definitions[chore.id] === definitionSignature(chore, input.fingerprint))) return views;
    }
  }
  const previous = await savedInput(database, input.householdId);
  const geometry = await input.prepareGeometry(); const changedIds = new Set<string>();
  const initialRequests = missing.flatMap(chore => {
    if (input.suppressedChoreIds?.has(chore.id)) return [];
    const policy = privateChoreHistoryPolicy(chore, input.mode);
    if (policy.kind !== 'personal') return [];
    const anchor = input.states.find(state => state.choreId === chore.id)?.lastCompletedDate;
    if (anchor) policy.planningAnchorDate = anchor;
    const state = replayAdaptiveHistory({ policy, events: [], forecasts: [], fingerprint: input.fingerprint });
    return state.model ? [{ chore, state, previous: null, roundId: adaptivePersonalRoundId(chore.id, state, input.fingerprint), trigger: 'initial' as const }] : [];
  });
  const initialPlans = allocate(input, geometry, views, initialRequests, firstSetup);
  for (const chore of missing) {
    const policy = privateChoreHistoryPolicy(chore, input.mode);
    if (policy.kind !== 'personal') continue;
    const anchor = input.states.find(state => state.choreId === chore.id)?.lastCompletedDate;
    if (anchor) policy.planningAnchorDate = anchor;
    const view = await initializeAdaptivePersonalChoreInside(database, policy, planning(input, geometry, views, 'initial', initialPlans), input.fingerprint);
    views.set(chore.id, view);
  }
  for (const chore of policyChanged) {
    const current = views.get(chore.id)!;
    const globalModeChange = current.state.policy.mode !== input.mode;
    const policy = privateChoreHistoryPolicy(chore, input.mode);
    const operation: AdaptivePersonalOperation = { operationId: `adaptive-settings.${input.fingerprint([chore.id, current.revision, policy])}`,
      type: 'settings', recordedAt: input.now, mode: input.mode, enabled: policy.enabled, fixedDays: policy.fixedDays,
      initialDays: policy.initialDays, policyVersion: policy.version, schedule: policy.schedule ?? null };
    await applyAdaptivePersonalOperationInside(database, chore.id, operation, planning(input, geometry, views, operation.operationId, undefined, globalModeChange), input.fingerprint);
    views.set(chore.id, (await readAdaptivePersonalInside(database, chore.id))!);
    changedIds.add(chore.id);
  }
  const targets = affected(input, views, previous, geometry, changedIds);
  // An initial plan is already globally allocated. Do not immediately replace
  // its stable first range with ordinary automatic-window exploration.
  for (const chore of missing) targets.delete(chore.id);
  const plans = allocate(input, geometry, views, requests(input, views, targets, 'replan'));
  await replanAdaptivePersonalBatchInside(database, targets, views,
    planning(input, geometry, views, `input:${input.sourceRevision}`, plans), input.fingerprint);
  await saveInput(database, input, geometry);
  return views;
}

async function reopenPersonalPlan(database: SQLiteDatabase, input: PersonalAdaptiveContext,
  views: Map<string, AdaptivePersonalView>, previous: AdaptiveRoundPlacement, state: AdaptivePersonalView['state'], completionOperationId: string) {
  if (!state.model || state.policy.fixedDays !== null || state.policy.schedule || previous.manualTime
    || adaptiveRoundIsProtected(previous, input.today, !state.learnedBaseDate && personalAdaptiveModelIsDaily(state.model))
    || (previous.displayedWindow?.from ?? previous.recommendedDate) <= input.today
    || input.suppressedChoreIds?.has(state.policy.choreId)) return previous;
  const chore = input.chores.find(item => item.id === state.policy.choreId);
  if (!chore || !chore.enabled || chore.archived) return previous;

  // The first publication of the next round records the input version used
  // by this completion. Later replacements and Undo must not change this evidence.
  const next = await database.getFirstAsync<{ input_revision: string }>(`SELECT p.input_revision
    FROM personal_adaptive_actions a JOIN personal_adaptive_plans p ON p.chore_id=a.chore_id
      AND p.round_id=json_extract(a.receipt_json,'$.activeRoundId') AND p.round_id<>a.round_id
    WHERE a.operation_id=? ORDER BY p.rowid LIMIT 1`, completionOperationId);
  if (!next || next.input_revision === input.fingerprint([input.sourceRevision, completionOperationId])) return previous;
  const geometry = await input.prepareGeometry();
  if (!geometry.days.some(day => day.date === previous.recommendedDate)) return previous;
  const plan = allocate(input, geometry, views, [{ chore, state, previous, roundId: previous.id, trigger: 'replan',
    retainFeasibleSlot: true }]).get(previous.id)!;
  if (previous.slot && plan.slot?.start === previous.slot.start && plan.slot.end === previous.slot.end) return previous;
  const width = (value: AdaptiveRoundPlacement) => value.displayedWindow ? daysBetween(value.displayedWindow.from, value.displayedWindow.through) : 0;
  if (plan.slot && width(plan) === width(previous)) return plan;
  return previous.slot ? { ...previous, slot: null, fallback: true } : previous;
}

/** Same transaction as the completion projection and Google pending status; no whole-app refresh or network here. */
export async function applyPersonalAdaptiveInside(database: SQLiteDatabase, input: PersonalAdaptiveContext, choreId: string,
  operation: AdaptivePersonalOperation): Promise<AdaptivePersonalReceipt> {
  await requireTransaction(database);
  const views = await readAllAdaptivePersonalInside(database); const current = views.get(choreId);
  if (!current) throw new Error('実施対象の個人家事を初期化してください。');
  const currentPlanning = planning(input, input.prepareGeometry, views, operation.operationId);
  if (operation.type === 'complete') {
    currentPlanning.recoveryWindowRadius = input.chores.find(chore => chore.id === choreId)?.userWindowRadiusDays;
  }
  if (operation.type === 'undo') currentPlanning.reopenPersonalPlan = (previous, state, completionOperationId) =>
    reopenPersonalPlan(database, input, views, previous, state, completionOperationId);
  const result = await applyAdaptivePersonalOperationInside(database, choreId, operation, currentPlanning, input.fingerprint);
  // Do not refill other rounds after a completion/Undo. Their next legitimate
  // calendar/settings input change will use the new current reservations.
  return result;
}
export function personalAdaptiveEntries(input: Pick<PersonalAdaptiveContext, 'chores' | 'today' | 'assignedMemberIds'>,
  views: ReadonlyMap<string, AdaptivePersonalView>): ChoreScheduleEntry[] {
  return input.chores.flatMap(chore => {
    const view = views.get(chore.id); if (!view) return [];
    const entry = adaptiveRoundEntry({ chore, plan: view.plan, state: view.state, today: input.today, assignedMemberIds: input.assignedMemberIds(chore.id) });
    return entry ? [entry] : [];
  });
}

/** Dates in the input are intentionally absent: advancing the clock is not a placement trigger. */
export function personalAdaptiveSourceRevision(input: { mode: FrequencyMode; timeZone: string; preferences: unknown;
  calendarTiming: unknown; sharedLoads: unknown; weatherRevision?: string }, fingerprint: Fingerprint) {
  return fingerprint(['adaptive-source-v2', input]);
}

