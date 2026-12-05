import { pinnedClockAt } from '../../domain/scheduling/zoned-clock.ts';
import { writeScheduleCacheDiffInside, saveScopedScheduleCacheInside } from './schedule-cache-diff.ts';
import { checkedChoreCalendarTiming, choreCalendarSpan, type ChoreCalendarTiming } from '../../domain/chores/calendar-timing.ts';
import { normalizeStoredWeatherLocation, resolveWeatherMunicipality } from '../../features/weather/municipality-search.ts';
import { MetServerForecastProvider, weatherCacheFreshness, weatherPlanningIntervals } from '../../features/weather/met-server-provider.ts';
import { publishRegionalWeatherCache, readRegionalWeatherInside, saveRegionalWeatherInside } from './regional-weather.ts';
import { personalChoreUsesWeather } from '../../features/weather/chore-weather.ts';
import type { SQLiteDatabase } from 'expo-sqlite';
import { createGoogleTaskCreateJournal, reserveGoogleTaskCreateInside, rejectGoogleTaskCreateInside, linkGoogleTaskCreateInside, deleteGoogleTaskCreateInside } from './google-task-create-intents.ts';
import type { GoogleTaskCreateIdentity, GoogleTaskCreateIntent } from '../../features/google-sync/task-create-intent';
import { createGoogleTaskReadCache } from './google-task-read-cache.ts';
import { withIsolatedSqliteTransaction } from './isolated-transaction.ts';
import { supportsSeparateSqliteConnection, withReadOnlySqliteConnection } from './read-only-connection.ts';
import { PlannerInputsChangedError } from './planner-read-retry.ts';
import { actionCycleDate, previousCompletionState, appendCompletionActionInside, appendCompletionUndoInside, readCompletionJournalInside, seedCompletionJournalInside } from './completion-journal.ts';
import { choreHistoryCutoff, personalChoreHistoryCutoffInstant } from '../../domain/chores/history-retention.ts';
import { localDayBoundary } from '../../domain/scheduling/local-day-boundary.ts';
import { personalCadenceUsesHistory, type AdaptiveHistoryPolicy } from '../../domain/scheduling/adaptive/history.ts';

import { compareBuiltInChoreOrder } from '@/domain/chores/catalog';
import { choreScheduleDefaults, resetChoreSchedule } from '@/domain/chores/schedule-defaults';
import { validateChoreToggle } from '@/domain/chores/chore-groups';
import { applyPersonalChoreSettingsPatch, type PersonalChoreSettingsPatch } from '@/domain/chores/personal-settings-patch';
import type {
  ChoreCompletion,
  ChoreDefinition,
  ChoreDependency,
  ChoreScheduleEntry,
  ChoreState,
  FrequencyMode,
  HouseholdPlannerSettings,
} from '@/domain/chores/types';
import { householdSettingsFromRow } from './personal-settings-view.ts';
import type { HouseholdSettingsRow } from './personal-settings-view';
import { completionCycleDate, completionWasRecordedBeforeWindow } from '@/domain/scheduling/completion-matching';
import { createDateTaskSelector, selectDateTasks } from '@/domain/scheduling/date-tasks';
import type { DateTask } from '@/domain/scheduling/date-tasks';
import { dateTaskRevision, dateTaskOccurrenceReference, sameDateTaskOccurrence } from '@/domain/scheduling/date-task-reference';
import type { PersonalDateTaskCommand } from '@/domain/scheduling/date-task-reference';
import type { ScheduleGenerationInput } from '@/domain/scheduling/contracts';
import { generateHouseworkScheduleResult, wouldCreateDependencyCycle } from '@/domain/scheduling/engine';
import { addDays, daysBetween, localDateFromDate, localDateFromISODateTime, parseLocalDate } from '@/domain/scheduling/local-date';
import type { CalendarCountColors, CalendarCountDisplayMode, EntityId, Household, HouseholdMember, LocalDate, WeatherLocation, Weekday } from '@/domain/shared/types';
import type { WasteRecurrence, WasteScheduleInput, WeeklyWasteSchedule } from '@/features/waste/contracts';
import { mergeWasteScheduleEdits, normalizeWasteSchedule } from '@/features/waste/schedule-policy';
import type { GoogleSyncEntry, GoogleSyncState, GoogleTaskCompletion, GoogleTaskLink, GoogleTaskStatus, GoogleTaskStatusChange } from '@/features/google-sync/contracts';
import { googleTaskImportAction, parseGoogleCompletedAt } from '@/features/google-sync/google-completion-policy';
import type { GoogleSyncStatus } from '@/features/google-sync/sync-policy';
import { GoogleAccountMismatchError } from '@/features/google-sync/account-binding';
import { generateWeeklyCollectionDates } from '@/features/waste/weekly-scheduler';
import { splitWasteOccurrencesByVisibility } from '@/features/waste/occurrence-visibility';
import type { Appliance, ApplianceCareAnalysisDraft } from '@/features/appliance-care/contracts';
import type { UploadedManualInput } from '@/features/appliance-care/api-contracts';
import { removeUnreferencedApplianceManualInside, storeApplianceManualInside } from './appliance-manual-storage';
import { canReadLocalAppliance, type LocalAppliance } from './appliance-access.ts';
import { applianceDisplayName } from '@/features/appliance-care/display-name';
import { applianceDisplayNameForNickname } from '@/features/appliance-care/appliance-nickname';
import { toApplianceCareChore, type ApprovedApplianceCareTask, type ApplianceCareProductIdentity } from '@/features/appliance-care/to-chore-definition';
import { ApplianceTaskCycleConflict, applianceTaskCadenceKey, findApplianceTaskChore, planReviewedApplianceSave } from '@/features/appliance-care/persistence-policy';
import { isRenderableApplianceAnalysis } from '@/features/appliance-care/analysis-validation';
import type { WeatherScheduleOutcome } from '@/features/weather/optimize-laundry-schedule';
import { optimizeLaundryScheduleForWeather } from '@/features/weather/optimize-laundry-schedule';
import { WEATHER_FORECAST_CACHE_TTL_MS } from '@/features/weather/contracts';
import { migrateLocalDatabase } from '@/platform/storage/migrations';
import type { CalendarAvailabilityDay, CalendarAvailabilityState, CalendarQueryRange } from '@/features/google-sync/calendar-availability';
import { CALENDAR_AVAILABILITY_MAX_AGE_MS, calendarAvailabilitySignature, freshCalendarAvailability, getDeviceTimeZone } from '@/features/google-sync/calendar-availability';
import { sharedRepositoryAdapter } from './shared-repository-adapter';
import type { SharedRepositoryMutation } from './shared-repository-adapter';
import { stagePendingGoogleTaskStatus } from './google-task-link-state';
import { readPlanningInputRevision } from './planning-input-revision';
import { commonChoreLinks, sharedMirrorEntryId, parseSharedMirrorEntryId } from '../../features/planner/common-chore-links.ts';
import type { CommonCompletionSource } from '../../features/planner/common-chore-links';
import { validateWidgetCompletionOperation } from '../../features/widgets/completion-operation.ts';
import type { WidgetCompletionOperation } from '../../features/widgets/completion-operation.ts';
import { sharedDocumentDigest } from '../../features/sharing/crypto.ts';
import { readScopedCalendarEventRows } from './calendar-event-rows';
import { combineCalendarAvailability, localCalendarAvailability } from '../../features/calendar/local-availability';
import { notifyGooglePlannerChanges } from '../../features/google-sync/planner-change-events';
import { choreOccurrenceName } from '../../domain/chores/occurrence-name.ts';
import { planPersonalChoreSelection } from '../../features/planner/personal-catalog-selection.ts';
import { comparePersonalChoreOrder, PERSONAL_CHORE_CATALOG_VERSION, usesPersonalAdaptivePlanner } from '../../domain/chores/personal-catalog.ts';
import { installPersonalCatalogInside } from './personal-catalog.ts';
import { createCustomPersonalChore, customChoreOptions } from '../../domain/chores/custom-chore.ts';
import type { CustomChoreOptions } from '../../domain/chores/custom-chore';
import { personalCadenceView } from '../../features/planner/adaptive-cadence.ts';
import { personalFixedRecordDate, type PersonalCadenceView } from '../../features/planner/adaptive-cadence.ts';
import { readPersonalAdaptiveContextInside } from './repository-adaptive.ts';
import { PERSONAL_HOUSEHOLD_ID as LOCAL_HOUSEHOLD_ID } from '../../domain/chores/cycle-policy.ts';
import { adaptiveOwnerClock, readAdaptiveOwnerInputs, withAdaptiveOwnerInputScope, withAdaptiveOwnerTransaction, adaptiveOwnerReaderIdentity, AdaptiveOwnerInputsChangedError } from './adaptive-owner-inputs.ts';
import { adaptiveOwnerCalendarClock } from './calendar-planning-clock.ts';
import { snapshotPersonalPlacementPreferences } from '../../features/planner/personal-placement-preferences.ts';
import { completionHistoryDay } from '../../features/planner/history-selection.ts';
import type { PersonalPlacementPreferences } from '../../features/planner/personal-placement-preferences';
import type { AdaptiveOwnerInputs, AdaptiveOwnerReader } from './adaptive-owner-inputs';
import type { CapturedSharedPlanning } from '../../features/planner/shared-adaptive-load';
import { sharedLocalDate } from '../../features/sharing/group-clock.ts';
import { synchronizePersonalAdaptiveInside, applyPersonalAdaptiveInside, personalAdaptiveEntries } from './personal-adaptive-planner.ts';
import { readAdaptivePersonalInside, moveAdaptivePersonalRoundInside } from './adaptive-personal-chores.ts';
import { synchronizePersonalSeasonalInside, readPersonalSeasonalInside, applyPersonalSeasonalInside, personalSeasonalEntries, movePersonalSeasonalInside } from './personal-seasonal-chores.ts';

export { PERSONAL_HOUSEHOLD_ID as LOCAL_HOUSEHOLD_ID } from '../../domain/chores/cycle-policy.ts';
export const LOCAL_MEMBER_ID = 'local-member';

export function plannerGenerationRange(today: LocalDate) {
  return { from: today, through: addDays(today, 180) };
}

type HouseholdIdentity = Pick<Household, 'id' | 'createdAt'>;
type InitializedHousehold = HouseholdIdentity & { setupCompleted: boolean };
const initializedHouseholds = new WeakMap<SQLiteDatabase, InitializedHousehold>();
/** Captured by the personal database bootstrap, before a planner snapshot is ready. */
export function initializedPersonalHousehold(database: SQLiteDatabase): InitializedHousehold | undefined {
  return initializedHouseholds.get(database);
}
const operationTails = new WeakMap<SQLiteDatabase, Promise<unknown>>();
const plannerVersions = new WeakMap<SQLiteDatabase, number>();
const snapshotVersions = new WeakMap<PlannerSnapshot, number>();
const snapshotDataVersions = new WeakMap<PlannerSnapshot, number>();
async function plannerDataVersion(database: SQLiteDatabase): Promise<number> {
  const row = await database.getFirstAsync<{ data_version: number }>('PRAGMA data_version');
  if (!Number.isSafeInteger(row?.data_version) || row!.data_version < 1) throw new Error('保存データの更新状態を確認できません。');
  return row!.data_version;
}
async function assertPlannerDataVersion(database: SQLiteDatabase, expected: number) {
  if (await plannerDataVersion(database) !== expected) throw new PlannerInputsChangedError();
}
const isPlannerReadRace = (error: unknown) => error instanceof PlannerInputsChangedError || error instanceof AdaptiveOwnerInputsChangedError
  || error instanceof Error && /SQLITE_BUSY|SQLITE_LOCKED|database (?:table )?is locked/iu.test(error.message);
type WeatherOptimizer = typeof optimizeLaundryScheduleForWeather;
interface WeatherAssessment {
  result: PlannerSnapshot;
  baseSchedule: ChoreScheduleEntry[];
  optimize: WeatherOptimizer;
  context: string;
  assessedAt: number;
  expiresAt: number;
}
const weatherAssessments = new WeakMap<PlannerSnapshot, WeatherAssessment>();
const pendingWeather = new WeakMap<PlannerSnapshot, {
  optimize: WeatherOptimizer; context: string; promise: ReturnType<WeatherOptimizer>;
}>();
const regionalWeatherProvider = new MetServerForecastProvider();
const cachedPlannerSnapshots = new WeakMap<SQLiteDatabase, {
  snapshot: PlannerSnapshot; today: LocalDate; timeZone: string; savedAt: number; expiresAt: number; owner?: AdaptiveOwnerInputs | null; ownerReader?: AdaptiveOwnerReader;
}>();

/** Optimistic display cache. Derived writes separately verify SQLite's connection-local data version. */
export function readCachedPlannerSnapshot(database: SQLiteDatabase, now = new Date()): PlannerSnapshot | null {
  if (sharedRepositoryAdapter(database)) return null;
  const cached = cachedPlannerSnapshots.get(database);
  if (cached?.ownerReader !== adaptiveOwnerReaderIdentity(database)) return null;
  try { cached?.owner?.assertCurrent(); } catch { return null; }
  if (!cached || cached.today !== (cached.owner?.preferences ? sharedLocalDate(now, cached.timeZone) : localDateFromDate(now))
    || !cached.owner?.preferences && cached.timeZone !== getDeviceTimeZone()
    || now.getTime() < cached.savedAt || now.getTime() > cached.expiresAt
    || snapshotVersions.get(cached.snapshot) !== (plannerVersions.get(database) ?? 0)) return null;
  return cached.snapshot;
}
/** Refresh only appliance metadata; saved schedules, weather assessment and periods stay reusable. */
export function refreshCachedApplianceLibrary(database: SQLiteDatabase): Promise<void> {
  return withPlannerDatabaseOperation(database, async () => {
    if (!readCachedPlannerSnapshot(database)) return;
    const rows = await database.getAllAsync<ApplianceRow>('SELECT * FROM appliances WHERE household_id=? ORDER BY display_name', LOCAL_HOUSEHOLD_ID);
    const cached = cachedPlannerSnapshots.get(database);
    if (!cached || !readCachedPlannerSnapshot(database)) return;
    const appliances = rows.map(applianceFromRow);
    if (JSON.stringify(appliances) === JSON.stringify(cached.snapshot.appliances)) return;
    const snapshot = { ...cached.snapshot, appliances };
    snapshotVersions.set(snapshot, snapshotVersions.get(cached.snapshot) ?? 0);
    const dataVersion = snapshotDataVersions.get(cached.snapshot);
    if (dataVersion !== undefined) snapshotDataVersions.set(snapshot, dataVersion);
    const weather = weatherAssessments.get(cached.snapshot);
    if (weather) {
      const result = weather.result === cached.snapshot ? snapshot : { ...weather.result, appliances };
      snapshotVersions.set(result, snapshotVersions.get(weather.result) ?? 0);
      const resultDataVersion = snapshotDataVersions.get(weather.result);
      if (resultDataVersion !== undefined) snapshotDataVersions.set(result, resultDataVersion);
      const refreshed = { ...weather, result };
      weatherAssessments.set(snapshot, refreshed);
      weatherAssessments.set(result, refreshed);
    }
    cachedPlannerSnapshots.set(database, { ...cached, snapshot });
  });
}
/** Local event edits invalidate recommendations without uploading their private contents. */
export function invalidateLocalCalendarPlan(database: SQLiteDatabase) {
  plannerVersions.set(database, (plannerVersions.get(database) ?? 0) + 1);
  cachedPlannerSnapshots.delete(database);
  notifyGooglePlannerChanges();
}

function runDatabaseOperation<T>(database: SQLiteDatabase, operation: () => Promise<T>): Promise<T> {
  const previous = operationTails.get(database) ?? Promise.resolve();
  const run = () => withAdaptiveOwnerInputScope(database, operation);
  const pending = previous.then(run, run);
  const tail = pending.then(() => undefined, () => undefined);
  operationTails.set(database, tail);
  void tail.then(() => {
    if (operationTails.get(database) === tail) operationTails.delete(database);
  });
  return pending;
}

function serializePlannerOperation<Args extends unknown[], Result>(
  operation: (database: SQLiteDatabase, ...args: Args) => Promise<Result>,
  sharedMutation?: SharedRepositoryMutation,
): (database: SQLiteDatabase, ...args: Args) => Promise<Result> {
  return (database, ...args) => runDatabaseOperation(database, () => {
    plannerVersions.set(database, (plannerVersions.get(database) ?? 0) + 1);
    const adapter = sharedMutation ? sharedRepositoryAdapter(database) : undefined;
    if (adapter) return adapter.mutate(sharedMutation!, args) as Promise<Result>;
    return operation(database, ...args);
  });
}

function serializeDatabaseOperation<Args extends unknown[], Result>(
  operation: (database: SQLiteDatabase, ...args: Args) => Promise<Result>,
  sharedMutation?: SharedRepositoryMutation,
): (database: SQLiteDatabase, ...args: Args) => Promise<Result> {
  return (database, ...args) => runDatabaseOperation(database, () => {
    const adapter = sharedMutation ? sharedRepositoryAdapter(database) : undefined;
    if (adapter) {
      plannerVersions.set(database, (plannerVersions.get(database) ?? 0) + 1);
      return adapter.mutate(sharedMutation!, args) as Promise<Result>;
    }
    return operation(database, ...args);
  });
}

/** Retrying a captured owner read must start a new operation scope. Never replay a mutation here. */
function retryOwnerRead<Args extends unknown[], Result>(read: (database: SQLiteDatabase, ...args: Args) => Promise<Result>) {
  return async (database: SQLiteDatabase, ...args: Args): Promise<Result> => {
    for (let attempt = 0; ; attempt++) {
      try { return await read(database, ...args); }
      catch (error) { if (attempt >= 2 || !(error instanceof AdaptiveOwnerInputsChangedError)) throw error; }
    }
  };
}

export function withPlannerDatabaseOperation<T>(database: SQLiteDatabase, work: () => Promise<T>): Promise<T> {
  return runDatabaseOperation(database, work);
}
export async function drainPlannerDatabaseOperations(database: SQLiteDatabase): Promise<void> { await operationTails.get(database); }

export interface PlannerSnapshot {
  /** Shared clock, or an explicitly selected private owner clock. Otherwise use the device clock. */
  today?: LocalDate;
  timeZone?: string;
  sharing?: { groupId: string; activeMemberIds: string[]; issues: { entityType: string; entityId: string; fields: string[]; kind: string }[] };
  household: Household;
  settings: HouseholdPlannerSettings;
  chores: ChoreDefinition[];
  personalCadences?: Record<string, PersonalCadenceView>;
  sharedManagedPersonalChoreIds?: string[];
  widgetCompletionGenerations?: Record<string, number>;
  planningInputRevision?: number;
  personalSharedPlanning?: CapturedSharedPlanning;
  appliances: LocalAppliance[];
  states: ChoreState[];
  members: HouseholdMember[];
  assignments: { choreId: EntityId; memberIds: EntityId[] }[];
  dependencies: ChoreDependency[];
  scheduleEntries: ChoreScheduleEntry[];
  completions: ChoreCompletion[];
  wasteSchedules: WeeklyWasteSchedule[];
  upcomingWasteDates: ReturnType<typeof generateWeeklyCollectionDates>;
  hiddenWasteDates: ReturnType<typeof generateWeeklyCollectionDates>;
  /** Includes dates outside the upcoming list so month navigation can respect manual exceptions. */
  hiddenWasteOccurrenceKeys: string[];
  weatherOutcome: WeatherScheduleOutcome;
  weatherAdjustmentCount: number;
  externalAvailabilityByDate?: ScheduleGenerationInput['externalAvailabilityByDate'];
}

export interface ApplianceCareReviewContext {
  appliance: Appliance;
  chores: ChoreDefinition[];
  frequencyMode?: FrequencyMode;
}

interface HouseholdRow {
  id: string;
  name: string;
  created_at: string;
}

type SettingsRow = HouseholdSettingsRow;

interface DefinitionRow {
  id: string;
  enabled: number;
  definition_json: string;
}

interface StateRow {
  chore_id: string;
  last_completed_date: LocalDate | null;
  last_completed_estimated: number;
  initial_pending: number;
  initial_scheduled_date: string | null;
  unknown_reason: 'unknown' | 'skipped' | null;
}

interface CompletionRow {
  id: string;
  household_id: string;
  chore_id: string;
  completed_at: string;
  completed_local_date?: string | null;
  completed_time_zone?: string | null;
  adaptive_operation_id?: string | null;
  seasonal_work?: ChoreCompletion['seasonalWork'] | null;
  manual_record?: number;
  completed_by_member_id: string | null;
  outcome: ChoreCompletion['outcome'];
  source: ChoreCompletion['source'] | null;
  schedule_entry_id: string | null;
  scheduled_date: string | null;
  scheduled_window_start: string | null;
  scheduled_window_end: string | null;
}

function completionFromRow(row: CompletionRow): ChoreCompletion {
  return {
    id: row.id, householdId: row.household_id, choreId: row.chore_id, completedAt: row.completed_at,
    completedByMemberId: row.completed_by_member_id ?? undefined, outcome: row.outcome, source: row.source ?? undefined,
    scheduleEntryId: row.schedule_entry_id ?? undefined,
    ...(row.completed_local_date ? { completedLocalDate: row.completed_local_date as LocalDate } : {}),
    ...(row.completed_time_zone ? { completedTimeZone: row.completed_time_zone } : {}),
    ...(row.adaptive_operation_id ? { adaptiveOperationId: row.adaptive_operation_id } : {}),
    ...(row.seasonal_work ? { seasonalWork: row.seasonal_work } : {}),
    ...(row.manual_record === 2 ? { timeUnknown: true } : {}),
    ...(row.manual_record ? { manualRecord: true } : {}),
    scheduledDate: (row.manual_record ? undefined : row.scheduled_date ?? undefined) as LocalDate | undefined,
    scheduledWindowStart: (row.manual_record ? undefined : row.scheduled_window_start ?? undefined) as LocalDate | undefined,
    scheduledWindowEnd: (row.manual_record ? undefined : row.scheduled_window_end ?? undefined) as LocalDate | undefined,
    ...(row.source === 'googleTasks' ? { estimatedDate: false } : {}),
  };
}

interface ScheduleEntryRow {
  entry_json: string;
}

interface DependencyRow {
  id: string;
  predecessor_chore_id: string;
  successor_chore_id: string;
  policy_json: string | null;
}

interface MemberRow {
  id: string;
  household_id: string;
  display_name: string;
}

interface AssignmentRow {
  chore_id: string;
  member_id: string;
}

interface WasteRow {
  id: string;
  household_id: string;
  label: string;
  weekdays_json: string;
  recurrence: WasteRecurrence;
  anchor_date: string | null;
  monthly_day: number | null;
}

interface ApplianceRow {
  id: string;
  household_id: string;
  manufacturer: string;
  product_name: string;
  model_number: string;
  category: string | null;
  display_name: string;
  official_product_url: string | null;
  official_manual_url: string;
  analysis_json: string;
  local_owner_uid: string | null;
  created_at: string;
  updated_at: string;
}

interface HiddenWasteRow {
  schedule_id: string;
  occurrence_date: string;
}

const localWasteScheduleQuery = 'SELECT id, household_id, label, weekdays_json, recurrence, anchor_date, monthly_day FROM weekly_waste_schedules WHERE household_id = ? ORDER BY label';
const localHiddenWasteQuery = `SELECT h.schedule_id, h.occurrence_date FROM hidden_waste_occurrences h
  JOIN weekly_waste_schedules w ON w.id = h.schedule_id WHERE w.household_id = ?`;

function storedWasteSchedule(row: WasteRow): WeeklyWasteSchedule {
  return {
    id: row.id, householdId: row.household_id, label: row.label, collectionWeekdays: parseJson<Weekday[]>(row.weekdays_json, []),
    recurrence: row.recurrence, anchorDate: (row.anchor_date ?? undefined) as LocalDate | undefined, monthlyDay: row.monthly_day ?? undefined,
  };
}

function wasteScheduleSettings(wasteRows: WasteRow[], hiddenRows: HiddenWasteRow[], today: LocalDate) {
  const wasteSchedules = wasteRows.map(storedWasteSchedule);
  const through = addDays(today, 35);
  const dates = wasteSchedules.flatMap(schedule => generateWeeklyCollectionDates(schedule, today, through));
  const hidden = new Set(hiddenRows.map(row => `${row.schedule_id}:${row.occurrence_date}`));
  const { visible, hidden: hiddenDates } = splitWasteOccurrencesByVisibility(dates, hidden);
  return { today, wasteSchedules, upcomingWasteDates: visible, hiddenWasteDates: hiddenDates, hiddenWasteOccurrenceKeys: [...hidden] };
}

async function readWasteScheduleSettingsImpl(database: SQLiteDatabase, referenceDate?: LocalDate): Promise<Pick<PlannerSnapshot, 'today' | 'wasteSchedules' | 'upcomingWasteDates' | 'hiddenWasteDates'>> {
  if (sharedRepositoryAdapter(database)) throw new Error('個人のゴミ収集日を開いてください。');
  const [schedules, hidden] = await Promise.all([
    database.getAllAsync<WasteRow>(localWasteScheduleQuery, LOCAL_HOUSEHOLD_ID),
    database.getAllAsync<HiddenWasteRow>(localHiddenWasteQuery, LOCAL_HOUSEHOLD_ID),
  ]);
  return wasteScheduleSettings(schedules, hidden, referenceDate ?? localDateFromDate(new Date()));
}

async function initializeLocalDatabaseImpl(database: SQLiteDatabase): Promise<void> {
  await migrateLocalDatabase(database);
  await ensureLocalHouseholdImpl(database);
}

async function ensureLocalHouseholdImpl(database: SQLiteDatabase): Promise<void> {
  if (sharedRepositoryAdapter(database)) return;
  if (initializedHouseholds.has(database)) return;
  if (await database.getFirstAsync("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sharing_workspace_metadata'")) {
    throw new Error('共有DBはアカウントとグループを確認してから開いてください。');
  }
  const existing = await database.getFirstAsync<HouseholdIdentity & { built_in_chore_catalog_version: number; setup_completed: number }>(
    `SELECT h.id,h.created_at AS createdAt,s.built_in_chore_catalog_version,s.setup_completed FROM household_settings s
     JOIN households h ON h.id=s.household_id
     JOIN household_members m ON m.household_id=h.id AND m.id=?
     WHERE s.household_id=?`, LOCAL_MEMBER_ID, LOCAL_HOUSEHOLD_ID,
  );
  if (existing && existing.built_in_chore_catalog_version >= PERSONAL_CHORE_CATALOG_VERSION) {
    initializedHouseholds.set(database, { id: existing.id, createdAt: existing.createdAt, setupCompleted: existing.setup_completed === 1 });
    return;
  }
  const now = new Date().toISOString();
  const household = await withAdaptiveOwnerTransaction(database, async () => {
    await database.runAsync(
      'INSERT OR IGNORE INTO households (id, name, created_at) VALUES (?, ?, ?)',
      LOCAL_HOUSEHOLD_ID, 'わが家', now,
    );
    await database.runAsync(
      'INSERT OR IGNORE INTO household_members (id, household_id, display_name) VALUES (?, ?, ?)',
      LOCAL_MEMBER_ID, LOCAL_HOUSEHOLD_ID, '自分',
    );
    await database.runAsync(
      `INSERT OR IGNORE INTO household_settings
       (household_id, frequency_mode, rest_days_json, heavy_daily_limit, normal_daily_limit,
        notification_hour, notification_minute, setup_completed, updated_at)
       VALUES (?, 'balanced', '[6,7]', 1, 2, 9, 0, 0, ?)`,
      LOCAL_HOUSEHOLD_ID, now,
    );

    await installPersonalCatalogInside(database, LOCAL_HOUSEHOLD_ID, LOCAL_MEMBER_ID);
    // Catalogue6 removes retired built-ins, but custom/appliance history survives.
    // Preserve the one-time repair required by older private completion records.
    if (existing && existing.built_in_chore_catalog_version < 2) await repairRetainedFutureCompletionStates(database);
    const row = await database.getFirstAsync<HouseholdIdentity & { setup_completed: number }>(`SELECT h.id,h.created_at AS createdAt,s.setup_completed
      FROM households h JOIN household_settings s ON s.household_id=h.id WHERE h.id=?`, LOCAL_HOUSEHOLD_ID);
    if (!row) throw new Error('Local household could not be initialized');
    return { id: row.id, createdAt: row.createdAt, setupCompleted: row.setup_completed === 1 };
  });
  initializedHouseholds.set(database, household);
}

async function repairRetainedFutureCompletionStates(database: SQLiteDatabase): Promise<void> {
  const today = localDateFromDate(new Date());
  const rows = await database.getAllAsync<{
    chore_id: string; completed_at: string; scheduled_date: string | null;
    scheduled_window_start: string | null; previous_chore_state_json: string | null;
  }>(`SELECT chore_id, completed_at, scheduled_date, scheduled_window_start, previous_chore_state_json
    FROM chore_completions WHERE household_id=? AND outcome='completed'
      AND adaptive_operation_id IS NULL AND seasonal_work IS NULL ORDER BY completed_at DESC, rowid DESC`, LOCAL_HOUSEHOLD_ID);
  const byChore = new Map<string, typeof rows>();
  for (const row of rows) {
    const history = byChore.get(row.chore_id) ?? [];
    history.push(row);
    byChore.set(row.chore_id, history);
  }
  const future = (row: (typeof rows)[number]) => {
    const timing = { completedAt: row.completed_at, scheduledDate: (row.scheduled_date ?? undefined) as LocalDate | undefined,
      scheduledWindowStart: (row.scheduled_window_start ?? undefined) as LocalDate | undefined };
    return completionWasRecordedBeforeWindow(timing) && completionCycleDate(timing) > today;
  };
  for (const [choreId, history] of byChore) {
    const latest = history[0];
    if (!future(latest) || latest.previous_chore_state_json === null) continue;
    const state = await database.getFirstAsync<StateRow>(`SELECT chore_id, last_completed_date, last_completed_estimated,
      initial_pending, initial_scheduled_date, unknown_reason FROM chore_state WHERE chore_id=?`, choreId);
    if (!state || state.initial_pending || state.last_completed_estimated
      || state.last_completed_date !== localDateFromDate(new Date(latest.completed_at))) continue;
    let previous = JSON.parse(latest.previous_chore_state_json) as ChoreState | null; let before = 1;
    while (previous?.lastCompletedDate) {
      const date = previous.lastCompletedDate;
      const index = history.findIndex((row, position) => position >= before && localDateFromDate(new Date(row.completed_at)) === date);
      const record = history[index];
      if (!record || !future(record) || record.previous_chore_state_json === null) break;
      previous = JSON.parse(record.previous_chore_state_json) as ChoreState | null; before = index + 1;
    }
    await restoreChoreState(database, choreId, previous);
  }
}

function applianceFromRow(row: ApplianceRow): LocalAppliance { return {
    id: row.id,
    householdId: row.household_id,
    ...(row.local_owner_uid != null ? { localOwnerUid: row.local_owner_uid } : {}),
    manufacturer: row.manufacturer || null,
    productName: row.product_name || null,
    modelNumber: row.model_number || null,
    ...(row.category ? { category: row.category } : {}),
    displayName: applianceDisplayName({ manufacturer: row.manufacturer, productName: row.product_name, modelNumber: row.model_number }, row.display_name),
    ...(row.official_product_url ? { officialProductUrl: row.official_product_url } : {}),
    officialManualUrl: row.official_manual_url,
    analysis: JSON.parse(row.analysis_json) as ApplianceCareAnalysisDraft,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }; }

async function loadApplianceCareReviewContextImpl(
  database: SQLiteDatabase,
  applianceId: EntityId,
  viewer: string | null = null,
): Promise<ApplianceCareReviewContext | null> {
  const row = await database.getFirstAsync<ApplianceRow & { frequency_mode: FrequencyMode | null }>(
    `SELECT a.id, a.household_id, a.manufacturer, a.product_name, a.model_number, a.category, a.display_name,
     a.official_product_url, a.official_manual_url, a.analysis_json, a.local_owner_uid, a.created_at, a.updated_at, s.frequency_mode
     FROM appliances a LEFT JOIN household_settings s ON s.household_id=a.household_id
     WHERE a.id=? AND a.household_id=?`, applianceId, LOCAL_HOUSEHOLD_ID,
  );
  if (!row || !canReadLocalAppliance(row.local_owner_uid, viewer)) return null;
  const definitionRows = await database.getAllAsync<DefinitionRow>(
    `SELECT id, enabled, definition_json FROM chore_definitions WHERE household_id=? AND (
       json_extract(definition_json,'$.applianceId')=? OR (
         COALESCE(json_extract(definition_json,'$.applianceId'),'')='' AND
         json_extract(definition_json,'$.applianceCareSource.manufacturer')=? AND
         json_extract(definition_json,'$.applianceCareSource.productName')=? AND
         json_extract(definition_json,'$.applianceCareSource.modelNumber')=?))`,
    LOCAL_HOUSEHOLD_ID, applianceId, row.manufacturer || null, row.product_name || null, row.model_number || null,
  );
  return {
    frequencyMode: row.frequency_mode ?? 'balanced',
    appliance: applianceFromRow(row),
    chores: definitionRows.map((definitionRow) => ({
      ...(JSON.parse(definitionRow.definition_json) as ChoreDefinition),
      id: definitionRow.id,
      enabled: Boolean(definitionRow.enabled),
    })),
  };
}

async function loadPlannerSnapshotImpl(
  database: SQLiteDatabase,
  today = localDateFromDate(new Date()),
  calendarNow = new Date(),
  timeZone = getDeviceTimeZone(),
): Promise<PlannerSnapshot> {
  if (!sharedRepositoryAdapter(database)) ({ today, timeZone } = await adaptiveOwnerClock(database, calendarNow, { today, timeZone }));
  for (let attempt = 0; ; attempt++) {
    try { return await loadPlannerSnapshotOnce(database, today, calendarNow, timeZone); }
    catch (error) { if (attempt >= 2 || error instanceof AdaptiveOwnerInputsChangedError || !isPlannerReadRace(error)) throw error; }
  }
}
async function loadPlannerSnapshotOnce(database: SQLiteDatabase, today: LocalDate, calendarNow: Date, timeZone: string, savedOnly = false): Promise<PlannerSnapshot> {
  const shared = sharedRepositoryAdapter(database);
  if (shared) return shared.readSnapshot(calendarNow);
  if (!savedOnly) await ensureLocalHouseholdImpl(database);
  const dataVersion = await plannerDataVersion(database);
  // The adopted adaptive-scheduling specification retains personal source history
  // for learning and exact undo. Presentation may use a shorter date range.
  const householdRow = await database.getFirstAsync<HouseholdRow & SettingsRow & { connection_changes: number }>(
    `SELECT h.id, h.name, h.created_at, total_changes() AS connection_changes,
            frequency_mode, rest_days_json, heavy_daily_limit, normal_daily_limit,
            notification_hour, notification_minute, notifications_enabled, setup_completed, weather_municipality_id, weather_region, weather_region_name,
            weather_latitude, weather_longitude, calendar_count_colors_json, calendar_count_display_mode, planner_calendar_signature
     FROM households h JOIN household_settings s ON s.household_id = h.id WHERE h.id = ?`, LOCAL_HOUSEHOLD_ID,
  );
  if (!householdRow) throw new Error('Local household could not be initialized');

  const [definitionRows, stateRows, memberRows, assignmentRows, dependencyRows, completionRows, scheduleEntryRows, wasteRows, applianceRows, hiddenWasteRows] = await Promise.all([
    database.getAllAsync<DefinitionRow & { storage_order: number }>(
      'SELECT id, enabled, definition_json, rowid AS storage_order FROM chore_definitions WHERE household_id = ? ORDER BY name', LOCAL_HOUSEHOLD_ID,
    ),
    database.getAllAsync<StateRow>(
      `SELECT s.chore_id, s.last_completed_date, s.last_completed_estimated, s.initial_pending,
              s.initial_scheduled_date, s.unknown_reason
       FROM chore_state s JOIN chore_definitions d ON d.id = s.chore_id WHERE d.household_id = ?`, LOCAL_HOUSEHOLD_ID,
    ),
    database.getAllAsync<MemberRow>(
      'SELECT id, household_id, display_name FROM household_members WHERE household_id = ? ORDER BY display_name', LOCAL_HOUSEHOLD_ID,
    ),
    database.getAllAsync<AssignmentRow>(
      `SELECT a.chore_id, a.member_id FROM chore_assignments a
       JOIN chore_definitions d ON d.id = a.chore_id WHERE d.household_id = ?`, LOCAL_HOUSEHOLD_ID,
    ),
    database.getAllAsync<DependencyRow>(
      'SELECT id, predecessor_chore_id, successor_chore_id, policy_json FROM chore_dependencies WHERE household_id = ?', LOCAL_HOUSEHOLD_ID,
    ),
    database.getAllAsync<CompletionRow>(
      `SELECT id, household_id, chore_id, completed_at, completed_local_date, completed_time_zone, adaptive_operation_id, seasonal_work, manual_record, completed_by_member_id, source, schedule_entry_id,
              scheduled_date, scheduled_window_start, scheduled_window_end, outcome
       FROM chore_completions WHERE household_id = ? AND
         (julianday(completed_at) >= julianday(?) OR scheduled_date >= ? OR scheduled_window_start >= ?) ORDER BY julianday(completed_at) DESC`,
      LOCAL_HOUSEHOLD_ID, personalChoreHistoryCutoffInstant(today, timeZone), today, today,
    ),
    database.getAllAsync<ScheduleEntryRow & { id: string }>(
      'SELECT id, entry_json FROM chore_schedule_entries WHERE household_id = ?', LOCAL_HOUSEHOLD_ID,
    ),
    database.getAllAsync<WasteRow>(localWasteScheduleQuery, LOCAL_HOUSEHOLD_ID),
    database.getAllAsync<ApplianceRow>(
      `SELECT id, household_id, manufacturer, product_name, model_number, category, display_name,
       official_product_url, official_manual_url, analysis_json, local_owner_uid, created_at, updated_at
       FROM appliances WHERE household_id = ? ORDER BY display_name`, LOCAL_HOUSEHOLD_ID,
    ),
    database.getAllAsync<HiddenWasteRow>(localHiddenWasteQuery, LOCAL_HOUSEHOLD_ID),
  ]);

  const household: Household = {
    id: householdRow.id,
    name: householdRow.name,
    createdAt: householdRow.created_at,
  };
  const settings = householdSettingsFromRow(householdRow.id, householdRow);
  const definitions = definitionRows.map((row) => ({
    ...(JSON.parse(row.definition_json) as ChoreDefinition),
    enabled: Boolean(row.enabled),
  }));
  const chores = [...definitions].sort((a, b) => comparePersonalChoreOrder(a, b) || compareBuiltInChoreOrder(a, b));
  const adaptiveChoreIds = new Set(chores.filter(usesPersonalAdaptivePlanner).map(chore => chore.id));
  let states = stateRows.map((row): ChoreState => ({
    choreId: row.chore_id,
    lastCompletedDate: (row.last_completed_date ?? undefined) as LocalDate | undefined,
    lastCompletedEstimated: Boolean(row.last_completed_estimated),
    initialPending: Boolean(row.initial_pending),
    initialScheduledDate: (row.initial_scheduled_date ?? undefined) as LocalDate | undefined,
    unknownReason: row.unknown_reason ?? undefined,
  }));
  const members = memberRows.map((row): HouseholdMember => ({
    id: row.id,
    householdId: row.household_id,
    displayName: row.display_name,
  }));
  const assignmentMap = new Map<EntityId, EntityId[]>();
  for (const assignment of assignmentRows) {
    assignmentMap.set(assignment.chore_id, [...(assignmentMap.get(assignment.chore_id) ?? []), assignment.member_id]);
  }
  const assignments = [...assignmentMap].map(([choreId, memberIds]) => ({ choreId, memberIds }));
  const dependencies: ChoreDependency[] = dependencyRows.map((row) => ({
    id: row.id,
    predecessorChoreId: row.predecessor_chore_id,
    successorChoreId: row.successor_chore_id,
    policyData: row.policy_json ? parseJson(row.policy_json, undefined) : undefined,
  }));
  const completions = completionRows.map(completionFromRow);
  const previousScheduleEntries = scheduleEntryRows
    .map((row) => parseJson<ChoreScheduleEntry | undefined>(row.entry_json, undefined))
    .filter((entry): entry is ChoreScheduleEntry => Boolean(entry?.id && entry.choreId));
  const appliances = applianceRows.map(applianceFromRow);

  const enabledChores = savedOnly ? new Set(chores.filter(chore => chore.enabled && !chore.archived).map(chore => chore.id)) : undefined;
  let scheduleEntries = enabledChores ? previousScheduleEntries.filter(entry => enabledChores.has(entry.choreId)) : [];
  const personalCadences: Record<string, PersonalCadenceView> = {};
  const weatherOutcome: WeatherScheduleOutcome = settings.weatherLocation ? 'current' : 'disabled';
  const weatherAdjustmentCount = 0;
  // Availability is optional: corrupt/unavailable cache never prevents normal planning or completion.
  const { google: googleAvailability, combined: externalAvailabilityByDate, localCalendar } = savedOnly ? {} : await plannerCalendarAvailability(database, today, calendarNow, timeZone);
  if (settings.setupCompleted && !savedOnly) {
    // Repair records made by the old enable path, which left an unknown first date non-pending.
    const statesById = new Map(states.map((state) => [state.choreId, state]));
    const repairedStates: ChoreState[] = [];
    for (const chore of chores.filter((item) => item.enabled && !item.archived && !usesPersonalAdaptivePlanner(item))) {
      const state = statesById.get(chore.id);
      const previousInitial = previousScheduleEntries.find((entry) => entry.id === `${chore.id}:initial` && entry.choreId === chore.id);
      if (state?.lastCompletedDate || (state?.initialPending && (state.initialScheduledDate || !previousInitial))
        || completions.some((item) => item.choreId === chore.id && item.outcome === 'completed' && completionCycleDate(item) <= today)) continue;
      const repaired: ChoreState = { choreId: chore.id, lastCompletedDate: undefined, initialScheduledDate: state?.initialScheduledDate ?? previousInitial?.suggestedDate,
        initialPending: true, lastCompletedEstimated: false, unknownReason: state?.unknownReason ?? 'unknown' };
      repairedStates.push(repaired);
      statesById.set(chore.id, repaired);
    }
    states = [...statesById.values()];
    const input: ScheduleGenerationInput = {
      householdId: household.id,
      ...plannerGenerationRange(today),
      today,
      chores: chores.filter(chore => !adaptiveChoreIds.has(chore.id)),
      states: states.filter(state => !adaptiveChoreIds.has(state.choreId)),
      assignments,
      dependencies: dependencies.filter(link => !adaptiveChoreIds.has(link.predecessorChoreId) && !adaptiveChoreIds.has(link.successorChoreId)),
      completions: completions.filter(row => !adaptiveChoreIds.has(row.choreId)),
      previousScheduleEntries: previousScheduleEntries.filter(entry => !adaptiveChoreIds.has(entry.choreId)),
      externalAvailabilityByDate,
      settings: {
        frequencyMode: settings.frequencyMode,
        restDays: settings.restDays as Weekday[],
        loadLimits: {
          heavyDailyLimit: settings.heavyDailyLimit,
          normalDailyLimit: settings.normalDailyLimit,
        },
      },
    };
    const scheduleResult = generateHouseworkScheduleResult(input);
    scheduleEntries = scheduleResult.entries;
    const stateById = new Map(states.map((state) => [state.choreId, state]));
    // Advancing an estimated cycle anchor must not erase the same still-open occurrence's
    // missed-cycle count or rewrite its cache on the next identical read.
    if (scheduleEntries.some(entry => entry.status === 'overdue' && stateById.get(entry.choreId)?.lastCompletedEstimated)) {
      const previousById = new Map(previousScheduleEntries.map(entry => [entry.id, entry]));
      for (const entry of scheduleEntries) {
        const previous = previousById.get(entry.id);
        if (entry.status === 'overdue' && stateById.get(entry.choreId)?.lastCompletedEstimated && previous?.status === 'overdue'
          && previous.choreId === entry.choreId && previous.cycleBaseDate === entry.cycleBaseDate
          && previous.windowStart === entry.windowStart && previous.windowEnd === entry.windowEnd
          && (previous.overdueCycles ?? 0) > (entry.overdueCycles ?? 0)) entry.overdueCycles = previous.overdueCycles;
      }
    }
    const missingInitialDates = scheduleEntries.filter((entry) => entry.id === `${entry.choreId}:initial`
      && stateById.get(entry.choreId)?.initialPending && !stateById.get(entry.choreId)?.initialScheduledDate);
    const calendarSignature = calendarAvailabilitySignature(externalAvailabilityByDate);
    scheduleEntries = await replaceGeneratedSchedule(database, household.id, scheduleEntries, scheduleResult.simulatedCompletions, missingInitialDates,
      { dataVersion, repairedStates, previous: { rows: scheduleEntryRows, connectionChanges: householdRow.connection_changes },
        calendarSignature: householdRow.planner_calendar_signature === calendarSignature ? undefined : calendarSignature,
        ...(chores.some(usesPersonalAdaptivePlanner) ? { additionalEntries: async () => {
          // The outer read already loaded these inputs. The surrounding transaction checks foreign
          // commits. Check writes on this connection too before reusing its captured household rows.
          const current = await database.getFirstAsync<{ changes: number }>('SELECT total_changes() AS changes');
          if (current?.changes !== householdRow.connection_changes) throw new PlannerInputsChangedError();
          const context = await readPersonalAdaptiveContextInside(database, { householdId: household.id, memberId: LOCAL_MEMBER_ID, today,
            now: calendarNow, timeZone, assertInputsCurrent: () => assertPlannerDataVersion(database, dataVersion) }, {
            chores: definitions.map((chore, i) => ({ chore, order: definitionRows[i].storage_order }))
              .sort((a, b) => a.order - b.order).map(row => row.chore),
            settings: householdRow, stateRows, entryRows: scheduleEntryRows, assignmentRows, localCalendar,
          });
          if (!context) return [];
          const seasonal = await synchronizeSeasonalRepositoryInside(database, context);
          const views = await synchronizePersonalAdaptiveInside(database, context);
          for (const chore of context.chores) {
            const view = views.get(chore.id);
            if (view) personalCadences[chore.id] = personalCadenceView(chore, view.state, view.plan);
          }
          return [...seasonal, ...personalAdaptiveEntries(context, views)];
        } } : {}) });
    const initialDates = new Map(scheduleEntries.filter((entry) => entry.id === `${entry.choreId}:initial`)
      .map((entry) => [entry.choreId, entry.suggestedDate]));
    states = states.map((state) => state.initialPending && !state.initialScheduledDate && initialDates.has(state.choreId)
      ? { ...state, initialScheduledDate: initialDates.get(state.choreId) } : state);
    if (scheduleResult.simulatedCompletions.length > 0) {
      const simulatedDateByChore = new Map(scheduleResult.simulatedCompletions.map(({ choreId, date }) => [choreId, date]));
      states = states.map((state) => {
        const date = simulatedDateByChore.get(state.choreId);
        if (!date || (state.lastCompletedDate && date <= state.lastCompletedDate)) return state;
        return {
          ...state,
          lastCompletedDate: date,
          lastCompletedEstimated: true,
          initialPending: false,
          initialScheduledDate: undefined,
          unknownReason: undefined,
        };
      });
    }
  }

  const { wasteSchedules, upcomingWasteDates, hiddenWasteDates, hiddenWasteOccurrenceKeys } = wasteScheduleSettings(wasteRows, hiddenWasteRows, today);

  const widgetGenerations = await database.getAllAsync<{ schedule_entry_id: string; generation: number }>('SELECT * FROM widget_completion_generations');
  const snapshot: PlannerSnapshot = {
    household,
    settings,
    chores,
    ...(Object.keys(personalCadences).length ? { personalCadences } : {}),
    appliances,
    states,
    members,
    assignments,
    dependencies,
    scheduleEntries,
    completions,
    widgetCompletionGenerations: Object.fromEntries(widgetGenerations.map(row => [row.schedule_entry_id, row.generation])),
    wasteSchedules,
    upcomingWasteDates,
    hiddenWasteDates,
    hiddenWasteOccurrenceKeys,
    weatherOutcome,
    weatherAdjustmentCount,
    externalAvailabilityByDate,
  };
  const calendarState = googleAvailability ? await loadCalendarAvailabilityStateImpl(database) : null;
  const fetchedAt = calendarState?.lastSuccessfulSyncAt ? Date.parse(calendarState.lastSuccessfulSyncAt) : NaN;
  snapshot.planningInputRevision = await readPlanningInputRevision(database);
  await assertPlannerDataVersion(database, dataVersion);
  const owner = await readAdaptiveOwnerInputs(database, calendarNow); owner?.assertCurrent();
  if (owner?.preferences) { snapshot.today = today; snapshot.timeZone = timeZone; }
  if (owner?.sharedPlanning) snapshot.personalSharedPlanning = owner.sharedPlanning;
  if (owner?.common && owner.ownerUserId) snapshot.sharedManagedPersonalChoreIds = commonChoreLinks(chores, owner.common.chores).map(link => link.personalChoreId);
  if (savedOnly) return snapshot;
  snapshotVersions.set(snapshot, plannerVersions.get(database) ?? 0);
  snapshotDataVersions.set(snapshot, dataVersion);
  cachedPlannerSnapshots.set(database, { snapshot, today, timeZone, owner, ownerReader: adaptiveOwnerReaderIdentity(database),
    savedAt: calendarNow.getTime(), expiresAt: googleAvailability
      ? Number.isFinite(fetchedAt) ? fetchedAt + CALENDAR_AVAILABILITY_MAX_AGE_MS : calendarNow.getTime()
      : Infinity });
  return snapshot;
}

/** Only the lifecycle refresh invokes HTTP. Ordinary snapshot/guide/calendar reads
 * consume the durable regional cache and do not start a forecast request. */
export async function applyRegionalWeatherToPlannerSnapshot(database: SQLiteDatabase, snapshot: PlannerSnapshot,
  canCommit: () => boolean = () => true, provider: Pick<MetServerForecastProvider, 'refresh'> = regionalWeatherProvider,
  clock: () => Date = () => new Date(), showForecast = false): Promise<PlannerSnapshot | null> {
  const location = snapshot.settings.weatherLocation;
  if (!snapshot.settings.setupCompleted || !location) return snapshot;
  const adjustsChores = snapshot.chores.some(chore => chore.enabled && !chore.archived && personalChoreUsesWeather(chore));
  if (!adjustsChores && !showForecast) return snapshot;
  const region = resolveWeatherMunicipality(location);
  if (!region) return { ...snapshot, weatherOutcome: 'unavailable', weatherAdjustmentCount: 0 };
  const version = snapshotVersions.get(snapshot) ?? plannerVersions.get(database) ?? 0;
  const expected = snapshotDataVersions.get(snapshot);
  const zone = snapshot.timeZone ?? getDeviceTimeZone();
  const day = snapshot.timeZone ? sharedLocalDate(clock(), zone) : localDateFromDate(clock());
  const sourceOwner = cachedPlannerSnapshots.get(database)?.snapshot === snapshot ? cachedPlannerSnapshots.get(database)?.owner : undefined;
  try {
    sourceOwner?.assertCurrent();
    await sourceOwner?.assertCommitCurrent?.();
  } catch (error) {
    if (isPlannerReadRace(error)) return null;
    throw error;
  }
  if (snapshot.today && snapshot.today !== day) return null;
  if (!canCommit() || expected === undefined || await plannerDataVersion(database) !== expected) return null;
  const prior = await readRegionalWeatherInside(database, region.id);
  const incoming = await provider.refresh(location, prior);
  return runDatabaseOperation(database, async () => {
    const assertCurrent = () => {
      sourceOwner?.assertCurrent();
      if (!canCommit() || (snapshot.timeZone ? sharedLocalDate(clock(), zone) : localDateFromDate(clock())) !== day || !snapshot.timeZone && getDeviceTimeZone() !== zone
        || version !== (plannerVersions.get(database) ?? 0)) throw new PlannerInputsChangedError();
    };
    try {
      assertCurrent(); await assertPlannerDataVersion(database, expected);
      let changed = false;
      let saved = false;
      if (incoming && incoming.revision !== prior?.revision) await withIsolatedSqliteTransaction(database, async transaction => {
        await sourceOwner?.assertCommitCurrent?.();
        assertCurrent(); await assertPlannerDataVersion(database, expected);
        saved = await saveRegionalWeatherInside(transaction, incoming);
        const stamp = clock().getTime();
        changed = adjustsChores && saved && (!prior || JSON.stringify(weatherPlanningIntervals(prior.forecast)) !== JSON.stringify(weatherPlanningIntervals(incoming.forecast))
          || weatherCacheFreshness(prior, stamp).placement !== weatherCacheFreshness(incoming, stamp).placement);
        if (changed) await synchronizeAdaptiveRepositoryInside(transaction, { now: clock(), assertInputsCurrent: assertCurrent });
        assertCurrent(); await sourceOwner?.assertCommitCurrent?.();
      });
      if (incoming && saved) publishRegionalWeatherCache(database, incoming);
      let current = snapshot;
      if (changed) {
        plannerVersions.set(database, version + 1); cachedPlannerSnapshots.delete(database);
        current = await loadPlannerSnapshotImpl(database, day, clock(), zone);
      } else if (saved) cachedPlannerSnapshots.delete(database);
      const freshness = weatherCacheFreshness(incoming ?? prior, clock().getTime());
      const usable = adjustsChores ? freshness.placement : freshness.display;
      const oldDates = changed ? new Map(snapshot.scheduleEntries.map(entry => [entry.id, entry.suggestedDate])) : null;
      const count = oldDates ? current.scheduleEntries.filter(entry => oldDates.has(entry.id) && oldDates.get(entry.id) !== entry.suggestedDate).length : 0;
      const outcome = usable ? count ? 'adjusted' : 'current' : 'unavailable';
      if (current.weatherOutcome === outcome && current.weatherAdjustmentCount === count) return current;
      const result: PlannerSnapshot = { ...current, weatherOutcome: outcome, weatherAdjustmentCount: count };
      snapshotVersions.set(result, snapshotVersions.get(current) ?? plannerVersions.get(database) ?? 0);
      const dataVersion = snapshotDataVersions.get(current);
      if (dataVersion !== undefined) snapshotDataVersions.set(result, dataVersion);
      const cached = cachedPlannerSnapshots.get(database);
      if (cached?.snapshot === current) cachedPlannerSnapshots.set(database, { ...cached, snapshot: result });
      return result;
    } catch (error) { if (isPlannerReadRace(error)) return null; throw error; }
  });
}

/** Applies weather after the normal snapshot is ready, so forecast latency never blocks offline screens. */
export async function applyWeatherToPlannerSnapshot(
  database: SQLiteDatabase,
  snapshot: PlannerSnapshot,
  canCommit: () => boolean = () => true,
  optimize = optimizeLaundryScheduleForWeather,
  clock: () => Date = () => new Date(),
  showForecast = false,
): Promise<PlannerSnapshot | null> {
  if (!snapshot.settings.setupCompleted || !snapshot.settings.weatherLocation) {
    if (snapshot.weatherOutcome === 'disabled' && snapshot.weatherAdjustmentCount === 0) return snapshot;
    return { ...snapshot, weatherOutcome: 'disabled', weatherAdjustmentCount: 0 };
  }
  if (optimize === optimizeLaundryScheduleForWeather && !sharedRepositoryAdapter(database)) {
    return applyRegionalWeatherToPlannerSnapshot(database, snapshot, canCommit, regionalWeatherProvider, clock, showForecast);
  }

  const version = snapshotVersions.get(snapshot) ?? plannerVersions.get(database) ?? 0;
  const now = clock();
  const today = localDateFromDate(now);
  const context = `${today}:${getDeviceTimeZone()}`;
  const prior = weatherAssessments.get(snapshot);
  const reusable = (assessment: WeatherAssessment | undefined, instant: Date) => {
    const cached = cachedPlannerSnapshots.get(database);
    return assessment && assessment.optimize === optimize
      && assessment.context === `${localDateFromDate(instant)}:${getDeviceTimeZone()}`
      && instant.getTime() >= assessment.assessedAt && instant.getTime() < assessment.expiresAt
      && snapshotVersions.get(assessment.result) === (plannerVersions.get(database) ?? 0)
      && (!cached || (cached.snapshot === snapshot || cached.snapshot === assessment.result)
        && cached.today === today && cached.timeZone === getDeviceTimeZone() && instant.getTime() <= cached.expiresAt);
  };
  if (!canCommit()) return null;
  const dataVersion = snapshotDataVersions.get(snapshot);
  if (dataVersion === undefined || await plannerDataVersion(database) !== dataVersion) return null;
  if (reusable(prior, now)) return prior!.result;
  const currentCache = cachedPlannerSnapshots.get(database);
  if (version !== (plannerVersions.get(database) ?? 0)
    || (currentCache && (currentCache.snapshot !== snapshot || currentCache.today !== today
      || currentCache.timeZone !== getDeviceTimeZone() || now.getTime() > currentCache.expiresAt))) return null;
  const baseSchedule = prior?.baseSchedule ?? snapshot.scheduleEntries;
  const input = {
    householdId: snapshot.household.id,
    today,
    location: snapshot.settings.weatherLocation,
    chores: snapshot.chores,
    completions: snapshot.completions,
    dependencies: snapshot.dependencies,
    settings: {
      frequencyMode: snapshot.settings.frequencyMode,
      restDays: snapshot.settings.restDays as Weekday[],
      loadLimits: {
        heavyDailyLimit: snapshot.settings.heavyDailyLimit,
        normalDailyLimit: snapshot.settings.normalDailyLimit,
      },
    },
    schedule: baseSchedule,
    externalAvailabilityByDate: snapshot.externalAvailabilityByDate,
  };
  let pending = pendingWeather.get(snapshot);
  if (!pending || pending.optimize !== optimize || pending.context !== context) {
    const promise = Promise.resolve().then(() => optimize(input)).finally(() => {
      if (pendingWeather.get(snapshot)?.promise === promise) pendingWeather.delete(snapshot);
    });
    pending = { optimize, context, promise };
    pendingWeather.set(snapshot, pending);
  }
  const weatherResult = await pending.promise;

  return runDatabaseOperation(database, async () => {
    const finishedAt = clock();
    if (!canCommit() || context !== `${localDateFromDate(finishedAt)}:${getDeviceTimeZone()}`) return null;
    if (await plannerDataVersion(database) !== dataVersion) return null;
    const existing = weatherAssessments.get(snapshot);
    if (reusable(existing, finishedAt)) return existing!.result;
    const cached = cachedPlannerSnapshots.get(database);
    if (version !== (plannerVersions.get(database) ?? 0) || (cached && cached.snapshot !== snapshot)
      || (cached && (cached.today !== today || cached.timeZone !== getDeviceTimeZone() || finishedAt.getTime() > cached.expiresAt))) return null;
    const changed = JSON.stringify(weatherResult.schedule) !== JSON.stringify(snapshot.scheduleEntries);
    if (changed) try { await replaceGeneratedSchedule(database, snapshot.household.id, weatherResult.schedule, [], [], { dataVersion }); }
    catch (error) { if (isPlannerReadRace(error)) return null; throw error; }
    const result: PlannerSnapshot = !changed && weatherResult.outcome === snapshot.weatherOutcome
      && weatherResult.adjustmentCount === snapshot.weatherAdjustmentCount ? snapshot : {
      ...snapshot,
      scheduleEntries: weatherResult.schedule,
      weatherOutcome: weatherResult.outcome,
      weatherAdjustmentCount: weatherResult.adjustmentCount,
    };
    const nextVersion = version + (changed ? 1 : 0);
    plannerVersions.set(database, nextVersion);
    snapshotVersions.set(result, nextVersion);
    snapshotDataVersions.set(result, dataVersion);
    const assessment: WeatherAssessment = { result, baseSchedule, optimize, context, assessedAt: finishedAt.getTime(),
      expiresAt: finishedAt.getTime() + (weatherResult.outcome === 'unavailable' ? 60_000 : WEATHER_FORECAST_CACHE_TTL_MS) };
    weatherAssessments.set(snapshot, assessment);
    weatherAssessments.set(result, assessment);
    if (cached?.snapshot === snapshot) cachedPlannerSnapshots.set(database, { ...cached, snapshot: result });
    return result;
  });
}

async function replaceGeneratedSchedule(
  database: SQLiteDatabase,
  householdId: EntityId,
  entries: readonly ChoreScheduleEntry[],
  simulatedCompletions: readonly { choreId: EntityId; date: LocalDate }[] = [],
  missingInitialDates: readonly Pick<ChoreScheduleEntry, 'choreId' | 'suggestedDate'>[] = [],
  guard?: { dataVersion: number; repairedStates?: readonly ChoreState[]; calendarSignature?: string; additionalEntries?(): Promise<ChoreScheduleEntry[]>;
    previous?: { rows: readonly (ScheduleEntryRow & { id: string })[]; connectionChanges: number } },
): Promise<ChoreScheduleEntry[]> {
  const materialized = [...entries];
  await withAdaptiveOwnerTransaction(database, async () => {
    // This PRAGMA opens the same SQLite read snapshot as the following diff.
    // An intervening WAL commit then either fails this comparison or prevents
    // promotion to a writer (SQLITE_BUSY_SNAPSHOT); no stale plan is published.
    if (guard) await assertPlannerDataVersion(database, guard.dataVersion);
    if (guard?.additionalEntries) materialized.push(...await guard.additionalEntries());
    // A foreign commit is guarded by the transaction's data_version. Reuse its input rows
    // only if this connection also made no intervening writes, including adaptive repairs.
    const captured = guard?.previous;
    const sameConnection = captured && await database.getFirstAsync<{ changes: number }>('SELECT total_changes() AS changes');
    const previous = captured && sameConnection?.changes === captured.connectionChanges ? captured.rows : await database.getAllAsync<{ id: string; entry_json: string }>(
      'SELECT id, entry_json FROM chore_schedule_entries WHERE household_id = ?', householdId,
    );
    for (const state of guard?.repairedStates ?? []) await restoreChoreState(database, state.choreId, state);
    await writeScheduleCacheDiffInside(database, householdId, previous, materialized);
    for (const entry of missingInitialDates) {
      await database.runAsync(
        `UPDATE chore_state SET initial_scheduled_date = ?
         WHERE chore_id = ? AND initial_pending = 1 AND initial_scheduled_date IS NULL`,
        entry.suggestedDate, entry.choreId,
      );
    }
    for (const { choreId, date } of simulatedCompletions) {
      await database.runAsync(
        `UPDATE chore_state SET last_completed_date = ?, last_completed_estimated = 1,
         initial_pending = 0, initial_scheduled_date = NULL, unknown_reason = NULL
         WHERE chore_id = ? AND (last_completed_date IS NULL OR last_completed_date < ?)`,
        date, choreId, date,
      );
    }
    if (guard?.calendarSignature !== undefined) await database.runAsync(
      'UPDATE household_settings SET planner_calendar_signature = ? WHERE household_id = ?', guard.calendarSignature, householdId);
  });
  return materialized;
}

export interface SetupSubmission {
  frequencyMode: FrequencyMode;
  restDays: Weekday[];
  notificationsEnabled?: boolean;
  enabledChoreIds: EntityId[];
  previousDates: Record<EntityId, { date?: LocalDate; estimated?: boolean; unknownReason?: 'unknown' | 'skipped' }>;
  weatherLocation: WeatherLocation | null;
  wasteSchedules?: readonly WasteScheduleInput[];
  originalWasteSchedules?: readonly WeeklyWasteSchedule[];
  dayTypes?: import('../../features/planner/day-type-capacity').DayTypeCapacity;
}

export class FirstSetupWasteConflict extends Error {
  readonly scheduleId: string;
  readonly latest: WeeklyWasteSchedule | null;

  constructor(original: WeeklyWasteSchedule, latest: WeeklyWasteSchedule | null) {
    super(latest ? `「${original.label}」の収集日が変更されました。最新の内容を確認してください。`
      : `「${original.label}」の収集日は削除されています。必要な場合は追加してください。`);
    this.scheduleId = original.id;
    this.latest = latest;
  }
}

async function applyFirstSetupWaste(database: SQLiteDatabase, schedules: WasteScheduleInput[], originals: readonly WeeklyWasteSchedule[]) {
  const proposals = new Map(schedules.map(schedule => [schedule.id, schedule]));
  for (const original of originals) {
    const proposed = proposals.get(original.id);
    proposals.delete(original.id);
    const originalValue = JSON.stringify(normalizeWasteSchedule(original));
    if (proposed && JSON.stringify(proposed) === originalValue) continue;
    const row = await database.getFirstAsync<WasteRow>('SELECT * FROM weekly_waste_schedules WHERE id=? AND household_id=?', original.id, LOCAL_HOUSEHOLD_ID);
    const latest = row && storedWasteSchedule(row);
    if (!proposed) {
      if (!row || !latest) continue;
      if (JSON.stringify(normalizeWasteSchedule(latest)) !== originalValue) throw new FirstSetupWasteConflict(original, latest);
      await moveWasteScheduleToTrash(database, row);
    } else {
      if (!latest) throw new FirstSetupWasteConflict(original, null);
      let merged: WasteScheduleInput;
      try { merged = mergeWasteScheduleEdits(latest, proposed, original); }
      catch { throw new FirstSetupWasteConflict(original, latest); }
      await saveWeeklyWasteScheduleImpl(database, merged);
    }
  }
  // The unclaimed IDs and all ID-less proposals are new registrations.
  for (const schedule of schedules) {
    if (!schedule.id || proposals.has(schedule.id)) await saveWeeklyWasteScheduleImpl(database, schedule);
  }
}

async function completeFirstSetupImpl(database: SQLiteDatabase, submission: SetupSubmission): Promise<void> {
  const wasteSchedules = (submission.wasteSchedules ?? []).map(normalizeWasteSchedule);
  const weatherLocation = submission.weatherLocation ? normalizeStoredWeatherLocation(submission.weatherLocation) : null;
  const enabled = new Set(submission.enabledChoreIds);
  const now = new Date().toISOString();

  await withAdaptiveOwnerTransaction(database, async () => {
    const definitions = await database.getAllAsync<DefinitionRow>(
      'SELECT id, enabled, definition_json FROM chore_definitions WHERE household_id = ?', LOCAL_HOUSEHOLD_ID,
    );
    for (const row of definitions) {
      const definition = JSON.parse(row.definition_json) as ChoreDefinition;
      if (enabled.has(row.id) && definition.requiresCycleSelection) throw new Error(`「${definition.name}」は周期を設定してから有効にしてください。`);
    }
    // Initial setup is a one-time commit. A lost refresh/reply must never replay
    // its relative dates over subsequent settings or completion history.
    const setup = await database.getFirstAsync<{ setup_completed: number }>('SELECT setup_completed FROM household_settings WHERE household_id=?', LOCAL_HOUSEHOLD_ID);
    if (setup?.setup_completed) return;
    planPersonalChoreSelection([], submission.enabledChoreIds, true);
    if (submission.dayTypes) {
      const current = await loadPersonalPlacementPreferencesImpl(database);
      const preferences = snapshotPersonalPlacementPreferences({ ...current, dayTypes: submission.dayTypes });
      await database.runAsync(`INSERT INTO personal_adaptive_preferences(household_id,revision,preferences_json) VALUES(?,1,?)
        ON CONFLICT(household_id) DO UPDATE SET revision=revision+1,preferences_json=excluded.preferences_json`, LOCAL_HOUSEHOLD_ID, JSON.stringify(preferences));
    }
    await database.runAsync(
      `UPDATE household_settings SET frequency_mode = ?, rest_days_json = ?, notifications_enabled = ?, setup_completed = 1,
       weather_municipality_id = ?, weather_region = ?, weather_region_name = ?, weather_latitude = ?, weather_longitude = ?, updated_at = ?
       WHERE household_id = ?`,
      submission.frequencyMode, JSON.stringify(submission.restDays), submission.notificationsEnabled ? 1 : 0,
      weatherLocation?.municipalityId ?? null, weatherLocation?.region ?? null, weatherLocation?.displayName ?? null,
      weatherLocation?.latitude ?? null, weatherLocation?.longitude ?? null,
      now, LOCAL_HOUSEHOLD_ID,
    );
    for (const row of definitions) {
      const isEnabled = enabled.has(row.id);
      const definition = { ...(JSON.parse(row.definition_json) as ChoreDefinition), enabled: isEnabled };
      await database.runAsync(
        'UPDATE chore_definitions SET enabled = ?, definition_json = ? WHERE id = ?',
        isEnabled ? 1 : 0, JSON.stringify(definition), row.id,
      );
      const previous = submission.previousDates[row.id] ?? { unknownReason: 'skipped' as const };
      await database.runAsync(
        `INSERT INTO chore_state
         (chore_id, last_completed_date, last_completed_estimated, initial_pending, initial_scheduled_date, unknown_reason)
         VALUES (?, ?, ?, ?, NULL, ?)
         ON CONFLICT(chore_id) DO UPDATE SET last_completed_date = excluded.last_completed_date,
         last_completed_estimated = excluded.last_completed_estimated, initial_pending = excluded.initial_pending,
         initial_scheduled_date = NULL, unknown_reason = excluded.unknown_reason`,
        row.id, previous.date ?? null, previous.estimated ? 1 : 0,
        !previous.date ? 1 : 0, !previous.date ? previous.unknownReason ?? 'unknown' : null,
      );
    }
    if (submission.wasteSchedules) await applyFirstSetupWaste(database, wasteSchedules, submission.originalWasteSchedules ?? []);
    await synchronizeAdaptiveRepositoryInside(database, { firstSetup: true });
  });
  const household = initializedHouseholds.get(database);
  if (household) household.setupCompleted = true;
}

async function updatePlannerSettingsImpl(
  database: SQLiteDatabase,
  settings: Pick<HouseholdPlannerSettings, 'frequencyMode' | 'restDays' | 'heavyDailyLimit' | 'normalDailyLimit'>,
  _displayedBase?: Pick<HouseholdPlannerSettings, 'frequencyMode' | 'restDays' | 'heavyDailyLimit' | 'normalDailyLimit'>,
): Promise<void> {
  if (!['frequent', 'balanced', 'relaxed'].includes(settings.frequencyMode)
    || settings.restDays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)
    || !Number.isInteger(settings.heavyDailyLimit) || settings.heavyDailyLimit < 1 || settings.heavyDailyLimit > 10
    || !Number.isInteger(settings.normalDailyLimit) || settings.normalDailyLimit < 1 || settings.normalDailyLimit > 20) {
    throw new RangeError('頻度・休日と、重い家事1〜10件・普通の家事1〜20件の上限を確認してください。');
  }
  await withAdaptiveOwnerTransaction(database, async () => {
  const updated = await database.runAsync(
    `UPDATE household_settings SET frequency_mode = ?, rest_days_json = ?, heavy_daily_limit = ?,
     normal_daily_limit = ?, updated_at = ? WHERE household_id = ?${_displayedBase ? ' AND frequency_mode=? AND rest_days_json=? AND heavy_daily_limit=? AND normal_daily_limit=?' : ''}`,
    settings.frequencyMode, JSON.stringify(settings.restDays), settings.heavyDailyLimit,
    settings.normalDailyLimit, new Date().toISOString(), LOCAL_HOUSEHOLD_ID,
    ...(_displayedBase ? [_displayedBase.frequencyMode, JSON.stringify(_displayedBase.restDays), _displayedBase.heavyDailyLimit, _displayedBase.normalDailyLimit] : []),
  );
  if (_displayedBase && !updated.changes) {
    const current = await database.getFirstAsync<{ frequency_mode: string; rest_days_json: string; heavy_daily_limit: number; normal_daily_limit: number }>('SELECT frequency_mode,rest_days_json,heavy_daily_limit,normal_daily_limit FROM household_settings WHERE household_id=?', LOCAL_HOUSEHOLD_ID);
    if (!current || current.frequency_mode !== settings.frequencyMode || current.rest_days_json !== JSON.stringify(settings.restDays)
      || current.heavy_daily_limit !== settings.heavyDailyLimit || current.normal_daily_limit !== settings.normalDailyLimit) throw new Error('端末の生活リズムが別の操作で更新されています。最新の設定を確認してください。');
  }
  await synchronizeAdaptiveRepositoryInside(database);
  });
}

async function loadPersonalPlacementPreferencesImpl(database: SQLiteDatabase): Promise<PersonalPlacementPreferences> {
  const row = await database.getFirstAsync<{ preferences_json: string }>('SELECT preferences_json FROM personal_adaptive_preferences WHERE household_id=?', LOCAL_HOUSEHOLD_ID);
  return snapshotPersonalPlacementPreferences(row ? JSON.parse(row.preferences_json) : { allowedBands: [], dayOverrides: [] });
}

async function savePersonalPlacementPreferencesImpl(database: SQLiteDatabase, value: PersonalPlacementPreferences, expected: PersonalPlacementPreferences): Promise<void> {
  const own = snapshotPersonalPlacementPreferences(value);
  const before = snapshotPersonalPlacementPreferences(expected);
  await withAdaptiveOwnerTransaction(database, async () => {
    if ((await readAdaptiveOwnerInputs(database, new Date()))?.ownerUserId) throw new AdaptiveOwnerInputsChangedError();
    const current = await loadPersonalPlacementPreferencesImpl(database);
    if (JSON.stringify(current) === JSON.stringify(own)) return;
    if (JSON.stringify(current) !== JSON.stringify(before)) throw new Error('家事の時間・日別設定が別の操作で更新されています。');
    await database.runAsync(`INSERT INTO personal_adaptive_preferences(household_id,revision,preferences_json) VALUES(?,1,?)
      ON CONFLICT(household_id) DO UPDATE SET revision=revision+1,preferences_json=excluded.preferences_json`, LOCAL_HOUSEHOLD_ID, JSON.stringify(own));
    await synchronizeAdaptiveRepositoryInside(database);
  });
}

async function updateCalendarCountDisplayImpl(
  database: SQLiteDatabase,
  settings: { colors: CalendarCountColors; displayMode: CalendarCountDisplayMode },
): Promise<void> {
  const validColors = [settings.colors.low, settings.colors.medium, settings.colors.high];
  if (validColors.some((color) => !/^#[0-9a-f]{6}$/i.test(color))) {
    throw new RangeError('カレンダーの色を選び直してください。');
  }
  if (settings.displayMode !== 'dots') {
    throw new RangeError('カレンダーの表示方法を選び直してください。');
  }
  await database.runAsync(
    'UPDATE household_settings SET calendar_count_colors_json = ?, calendar_count_display_mode = ?, updated_at = ? WHERE household_id = ?',
    JSON.stringify(settings.colors), settings.displayMode, new Date().toISOString(), LOCAL_HOUSEHOLD_ID,
  );
}

async function setNotificationsEnabledImpl(database: SQLiteDatabase, enabled: boolean): Promise<void> {
  await database.runAsync(
    'UPDATE household_settings SET notifications_enabled = ?, updated_at = ? WHERE household_id = ?',
    enabled ? 1 : 0, new Date().toISOString(), LOCAL_HOUSEHOLD_ID,
  );
}

async function setHouseworkNotificationTimeImpl(database: SQLiteDatabase, minute: number): Promise<void> {
  if (!Number.isInteger(minute) || minute < 0 || minute >= 1440) throw new RangeError('通知時刻を選び直してください。');
  await assertPersonalPlannerDatabase(database);
  const hour = Math.floor(minute / 60), remainder = minute % 60;
  await database.runAsync(`UPDATE household_settings SET notification_hour=?, notification_minute=?, updated_at=?
    WHERE household_id=? AND (notification_hour<>? OR notification_minute<>?)`, hour, remainder, new Date().toISOString(), LOCAL_HOUSEHOLD_ID, hour, remainder);
}

async function saveWeatherLocationImpl(
  database: SQLiteDatabase,
  location: WeatherLocation,
): Promise<void> {
  const known = normalizeStoredWeatherLocation(location);
  await database.runAsync(
    `UPDATE household_settings SET weather_municipality_id = ?, weather_region = ?, weather_region_name = ?, weather_latitude = ?, weather_longitude = ?, updated_at = ?
     WHERE household_id = ?`,
    known.municipalityId ?? null, known.region, known.displayName, known.latitude, known.longitude, new Date().toISOString(), LOCAL_HOUSEHOLD_ID,
  );
}

async function clearWeatherLocationImpl(database: SQLiteDatabase): Promise<void> {
  await database.runAsync(
    `UPDATE household_settings SET weather_municipality_id = NULL, weather_region = NULL, weather_region_name = NULL,
     weather_latitude = NULL, weather_longitude = NULL, updated_at = ?
     WHERE household_id = ?`,
    new Date().toISOString(), LOCAL_HOUSEHOLD_ID,
  );
}

async function updateChoreSettingsImpl(database: SQLiteDatabase, choreId: EntityId, patch: PersonalChoreSettingsPatch, _displayedBase?: ChoreDefinition): Promise<boolean> {
  const changed = await withAdaptiveOwnerTransaction(database, async () => {
    const row = await database.getFirstAsync<{ enabled: number; definition_json: string }>(
      'SELECT enabled, definition_json FROM chore_definitions WHERE id = ? AND household_id = ?', choreId, LOCAL_HOUSEHOLD_ID,
    );
    if (!row) throw new Error('家事が見つかりません。');
    const current = { ...JSON.parse(row.definition_json) as ChoreDefinition, enabled: Boolean(row.enabled) };
    if (current.archived) throw new Error('この家事は現在の家事一覧から削除されています。');
    const updated = applyPersonalChoreSettingsPatch(current, patch);
    if (JSON.stringify(current) === JSON.stringify(updated)) return false;
    await updateChoreDefinitionInside(database, updated);
    return true;
  });
  if (changed) plannerVersions.set(database, (plannerVersions.get(database) ?? 0) + 1);
  return changed;
}

async function resetAllChoreSchedulesImpl(database: SQLiteDatabase): Promise<void> {
  // Personal settings never mutate a shared adapter or another household.
  if (sharedRepositoryAdapter(database) || await database.getFirstAsync("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sharing_workspace_metadata'")) throw new Error('個人用の設定を開いてください。');
  let changed = false;
  await withAdaptiveOwnerTransaction(database, async () => {
    const rows = await database.getAllAsync<{ id: string; enabled: number; definition_json: string }>('SELECT id, enabled, definition_json FROM chore_definitions WHERE household_id = ?', LOCAL_HOUSEHOLD_ID);
    for (const row of rows) {
      const current = { ...JSON.parse(row.definition_json) as ChoreDefinition, enabled: Boolean(row.enabled) };
      if (current.archived || !choreScheduleDefaults(current)) continue;
      const next = resetChoreSchedule(current);
      if (choreScheduleSignature(current) === choreScheduleSignature(next)) continue;
      await database.runAsync('UPDATE chore_definitions SET definition_json = ? WHERE id = ? AND household_id = ?', JSON.stringify(next), row.id, LOCAL_HOUSEHOLD_ID);
      await database.runAsync('DELETE FROM chore_schedule_entries WHERE chore_id = ? AND household_id = ?', row.id, LOCAL_HOUSEHOLD_ID);
      changed = true;
    }
    if (changed) await synchronizeAdaptiveRepositoryInside(database);
  });
  if (changed) plannerVersions.set(database, (plannerVersions.get(database) ?? 0) + 1);
}

async function addPersonalChoreImpl(database: SQLiteDatabase, input: { name: string; intervalDays?: number; learnCadenceFromHistory?: boolean } & CustomChoreOptions): Promise<ChoreDefinition> {
  if (sharedRepositoryAdapter(database)) throw new Error('個人用の保存先を確認してください。');
  if (input.learnCadenceFromHistory !== undefined && typeof input.learnCadenceFromHistory !== 'boolean'
    || input.learnCadenceFromHistory && input.intervalDays !== undefined) throw new Error('家事の周期の設定を確認してください。');
  const created = createCustomPersonalChore(createId('custom-chore'), LOCAL_HOUSEHOLD_ID, input.name, input.intervalDays, input);
  const chore: ChoreDefinition = input.learnCadenceFromHistory
    ? { ...created, enabled: true, requiresCycleSelection: false, learnCadenceFromHistory: true } : created;
  await ensureLocalHouseholdImpl(database);
  await withAdaptiveOwnerTransaction(database, async () => {
    const { today } = await adaptiveOwnerClock(database, new Date(), { today: localDateFromDate(new Date()), timeZone: getDeviceTimeZone() });
    await database.runAsync('INSERT INTO chore_definitions(id,household_id,name,enabled,definition_json) VALUES(?,?,?,?,?)',
      chore.id, chore.householdId, chore.name, Number(chore.enabled), JSON.stringify(chore));
    await database.runAsync('INSERT INTO chore_state(chore_id,initial_pending,initial_scheduled_date) VALUES(?,1,?)',
      chore.id, chore.enabled && !chore.learnCadenceFromHistory ? today : null);
    await database.runAsync('INSERT INTO chore_assignments(chore_id,member_id) VALUES(?,?)', chore.id, LOCAL_MEMBER_ID);
    await synchronizeAdaptiveRepositoryInside(database);
  });
  notifyGooglePlannerChanges();
  return chore;
}

export interface PersonalCalendarChoreInput {
  operationId: string; choreId?: string; expectedDefinition?: string; expectedRoundId?: string | null; expectedPlanRevision?: string | null;
  name: string; date: LocalDate; repeat: boolean; intervalDays?: number; monthly?: boolean; options?: CustomChoreOptions;
  timing?: import('../../domain/chores/calendar-timing').ChoreCalendarTiming;
}
async function readPersonalCalendarChoreImpl(database: SQLiteDatabase, choreId: string) {
  await assertPersonalPlannerDatabase(database);
  const row = await database.getFirstAsync<DefinitionRow>('SELECT id,enabled,definition_json FROM chore_definitions WHERE id=? AND household_id=?', choreId, LOCAL_HOUSEHOLD_ID);
  if (!row) throw new Error('この個人家事は見つかりません。');
  const definition = { ...JSON.parse(row.definition_json) as ChoreDefinition, enabled: Boolean(row.enabled) };
  const adaptive = await readAdaptivePersonalInside(database, choreId);
  return { definition, signature: JSON.stringify(definition), roundId: adaptive?.plan?.id ?? null, planRevision: adaptive?.planRevision ?? null };
}
async function readPersonalChoreDateImpl(database: SQLiteDatabase, choreId: string, roundId: string) {
  const value = await readPersonalCalendarChoreImpl(database, choreId);
  if (value.definition.personalSchedulingKind !== 'seasonal') {
    const plan = (await readAdaptivePersonalInside(database, choreId))?.plan;
    const zone = value.definition.personalSchedule?.calendarTiming?.timeZone ?? getDeviceTimeZone();
    const start = plan?.manualTime && plan.slot ? pinnedClockAt(plan.slot.start, zone) : null;
    const end = plan?.manualTime && plan.slot ? pinnedClockAt(plan.slot.end, zone) : null;
    const calendarTiming: ChoreCalendarTiming | null = start && end
      ? { allDay: false, startMinute: start.minute, endMinute: end.minute, endDayOffset: daysBetween(start.date, end.date), timeZone: zone }
      : plan?.manualTime ? value.definition.personalSchedule?.calendarTiming ?? null : null;
    return { ...value, date: plan?.manualDate ?? plan?.recommendedDate, calendarTiming };
  }
  const seasonal = await readPersonalSeasonalInside(database, choreId);
  const round = seasonal && Object.values(seasonal.state.pending).find(row => row.id === roundId);
  return { ...value, roundId: round?.id ?? null, planRevision: round && seasonal ? `seasonal:${seasonal.revision}` : null, date: round?.date, calendarTiming: null };
}
/** Change exactly the captured pending occurrence; cadence and other occurrences stay intact. */
async function movePersonalChoreDateImpl(database: SQLiteDatabase, input: {
  operationId: string; choreId: string; roundId: string; planRevision: string; definition: string; date: LocalDate; recordedAt: string;
  timing?: ChoreCalendarTiming;
}) {
  await assertPersonalPlannerDatabase(database); parseLocalDate(input.date);
  if (!/^calendar-intent\.[A-Za-z0-9.-]{1,100}$/u.test(input.operationId)) throw new Error('家事の変更操作を確認してください。');
  const requestedTiming = input.timing ? checkedChoreCalendarTiming(input.timing) : undefined;
  if (requestedTiming && !requestedTiming.allDay) choreCalendarSpan(input.date, requestedTiming);
  const digest = sharedDocumentDigest(input);
  await withAdaptiveOwnerTransaction(database, async () => {
    const receipt = await database.getFirstAsync<{ chore_id: string; request_digest: string }>('SELECT chore_id,request_digest FROM personal_adaptive_actions WHERE operation_id=?', input.operationId);
    if (receipt) {
      if (receipt.chore_id !== input.choreId || receipt.request_digest !== digest) throw new Error('同じ操作の内容が異なります。');
      return;
    }
    const observed = await readPersonalChoreDateImpl(database, input.choreId, input.roundId);
    if (observed.signature !== input.definition || observed.roundId !== input.roundId || observed.planRevision !== input.planRevision || observed.definition.archived || !observed.definition.enabled) throw new Error('家事の予定が更新されました。開き直してください。');
    const current = await readAdaptivePersonalInside(database, input.choreId);
    const context = await readPersonalAdaptiveContextInside(database, { householdId: LOCAL_HOUSEHOLD_ID, memberId: LOCAL_MEMBER_ID, now: new Date(), timeZone: getDeviceTimeZone() });
    if (!context || context.suppressedChoreIds?.has(input.choreId)) throw new Error('この個人家事の予定は変更できません。表示を更新してください。');
    if (observed.definition.personalSchedulingKind === 'seasonal') {
      if (requestedTiming) throw new Error('この家事は実施日だけ変更できます。');
      const view = await movePersonalSeasonalInside(database, seasonalContext(context, observed.definition), { roundId: input.roundId, revision: Number(input.planRevision.slice('seasonal:'.length)), date: input.date });
      await saveSeasonalChoreCacheInside(database, input.choreId, personalSeasonalEntries(observed.definition, view, context.today, context.assignedMemberIds(input.choreId)));
    } else {
    if (!current?.plan) throw new Error('この回の家事は更新されています。開き直してください。');
    const plan = current.plan;
    const zone = observed.definition.personalSchedule?.calendarTiming?.timeZone ?? getDeviceTimeZone();
    const start = plan.manualTime && plan.slot ? pinnedClockAt(plan.slot.start, zone) : null;
    const end = plan.manualTime && plan.slot ? pinnedClockAt(plan.slot.end, zone) : null;
    if (plan.manualTime && !plan.slot && !observed.definition.personalSchedule?.calendarTiming) throw new Error('この家事の時刻を確認してから日付を変更してください。');
    const timing = requestedTiming ?? (plan.manualTime && !plan.slot ? observed.definition.personalSchedule!.calendarTiming! : { allDay: !start, startMinute: start?.minute ?? 0, endMinute: end?.minute ?? 0, timeZone: zone,
      endDayOffset: start && end ? daysBetween(start.date, end.date) : plan.manualDate ? Math.max(0, daysBetween(plan.displayedWindow?.from ?? plan.recommendedDate, plan.displayedWindow?.through ?? plan.recommendedDate)) : 0 });
    await moveAdaptivePersonalRoundInside(database, input.choreId, { operationId: `${input.operationId}.move`, roundId: input.roundId, planRevision: input.planRevision,
      date: input.date, radius: 0, timing, recordedAt: input.recordedAt }, sharedDocumentDigest);
    await saveAdaptiveChoreCacheInside(database, context, input.choreId);
    }
    await database.runAsync("INSERT INTO personal_adaptive_actions(operation_id,chore_id,action_type,request_digest,receipt_json) VALUES(?,?,'receipt',?,?)", input.operationId, input.choreId, digest, '{}');
  });
  notifyGooglePlannerChanges();
}
/** The definition, actual round, and retry receipt share one private transaction. */
async function registerPersonalCalendarChoreImpl(database: SQLiteDatabase, input: PersonalCalendarChoreInput): Promise<ChoreDefinition> {
  await assertPersonalPlannerDatabase(database); parseLocalDate(input.date);
  if (!/^calendar-intent\.[A-Za-z0-9.-]{1,100}$/u.test(input.operationId) || typeof input.repeat !== 'boolean' || input.monthly && !input.repeat) throw new Error('家事の登録内容を確認してください。');
  if (input.repeat && !input.monthly && (!Number.isSafeInteger(input.intervalDays) || input.intervalDays! < 1 || input.intervalDays! > 3650)) throw new Error('周期を1〜3650日の整数で入力してください。');
  const timing = input.timing ? checkedChoreCalendarTiming(input.timing) : undefined;
  if (timing && !timing.allDay) choreCalendarSpan(input.date, timing);
  const options = customChoreOptions(input.options); const digest = sharedDocumentDigest(input);
  const id = input.choreId ?? `custom-chore-${input.operationId}`; let saved!: ChoreDefinition;
  await withAdaptiveOwnerTransaction(database, async () => {
    const receipt = await database.getFirstAsync<{ chore_id: string; request_digest: string }>('SELECT chore_id,request_digest FROM personal_adaptive_actions WHERE operation_id=?', input.operationId);
    if (receipt) {
      if (receipt.chore_id !== id || receipt.request_digest !== digest) throw new Error('同じ登録操作の内容が異なります。');
      saved = (await readPersonalCalendarChoreImpl(database, id)).definition; return;
    }
    const observed = input.choreId ? await readPersonalCalendarChoreImpl(database, id) : null;
    if (observed && (observed.signature !== input.expectedDefinition || observed.roundId !== input.expectedRoundId || observed.planRevision !== input.expectedPlanRevision)) throw new Error('個人家事が更新されました。家事を選び直してください。');
    if (observed?.definition.archived || observed?.definition.personalSchedulingKind === 'seasonal') throw new Error('この家事は季節ごとの設定から変更してください。');
    if (observed && observed.definition.name !== input.name) throw new Error('選んだ家事を確認してください。');
    const contextBefore = await readPersonalAdaptiveContextInside(database, { householdId: LOCAL_HOUSEHOLD_ID, memberId: LOCAL_MEMBER_ID, now: new Date(), timeZone: getDeviceTimeZone() });
    const configure = !observed || input.repeat || !observed.definition.enabled || !observed.roundId || contextBefore?.suppressedChoreIds?.has(id);
    const period = input.repeat ? input.monthly ? 30 : input.intervalDays : observed?.definition.frequencyDaysByMode.balanced ?? 7;
    let definition = observed?.definition ?? createCustomPersonalChore(id, LOCAL_HOUSEHOLD_ID, input.name, period ?? 7, options);
    if (configure) definition = applyPersonalChoreSettingsPatch(definition, { enabled: true, ...(input.repeat ? { cycleDays: period } : {}), windowRadiusDays: options.windowRadiusDays,
      ...(definition.customPersonal ? { estimatedMinutes: options.estimatedMinutes } : {}), load: options.load, holidayPriority: options.holidayPriority,
      ...(!observed ? { instructions: options.instructions } : {}),
      personalSchedule: { startDate: input.date, ...(input.repeat ? input.monthly ? { monthlyDay: Number(input.date.slice(8)) } : {} : { once: true }), ...(timing ? { calendarTiming: timing } : {}) } });
    if (!observed) {
      definition.personalScheduleDefaults = { ...definition.personalScheduleDefaults!, personalSchedule: definition.personalSchedule ? { ...definition.personalSchedule } : undefined };
      await database.runAsync('INSERT INTO chore_definitions(id,household_id,name,enabled,definition_json) VALUES(?,?,?,?,?)', id, LOCAL_HOUSEHOLD_ID, definition.name, 1, JSON.stringify(definition));
      await database.runAsync('INSERT INTO chore_state(chore_id,initial_pending,initial_scheduled_date) VALUES(?,1,?)', id, input.date);
      await database.runAsync('INSERT INTO chore_assignments(chore_id,member_id) VALUES(?,?)', id, LOCAL_MEMBER_ID);
    } else if (configure) {
      await database.runAsync('UPDATE chore_definitions SET name=?,enabled=1,definition_json=? WHERE id=? AND household_id=?', definition.name, JSON.stringify(definition), id, LOCAL_HOUSEHOLD_ID);
    }
    if (configure) await synchronizeAdaptiveRepositoryInside(database);
    if (!input.repeat) {
      const current = await readAdaptivePersonalInside(database, id);
      if (!current?.plan || !current.planRevision) throw new Error('この家事は完了済みです。開始日を選び直してください。');
      await moveAdaptivePersonalRoundInside(database, id, { operationId: `${input.operationId}.move`, roundId: current.plan.id, planRevision: current.planRevision,
        date: input.date, radius: options.windowRadiusDays, ...(timing ? { timing } : {}), recordedAt: new Date().toISOString() }, sharedDocumentDigest);
      const context = await readPersonalAdaptiveContextInside(database, { householdId: LOCAL_HOUSEHOLD_ID, memberId: LOCAL_MEMBER_ID, now: new Date(), timeZone: getDeviceTimeZone() });
      if (!context) throw new Error('個人家事の保存先を確認してください。');
      await saveAdaptiveChoreCacheInside(database, context, id);
    }
    await database.runAsync("INSERT INTO personal_adaptive_actions(operation_id,chore_id,action_type,request_digest,receipt_json) VALUES(?,?,'receipt',?,?)", input.operationId, id, digest, '{}');
    saved = definition;
  });
  notifyGooglePlannerChanges(); return saved;
}

async function updateChoreDefinitionImpl(
  database: SQLiteDatabase,
  definition: ChoreDefinition,
): Promise<void> {
  await withAdaptiveOwnerTransaction(database, () => updateChoreDefinitionInside(database, definition));
}

async function updateChoreDefinitionInside(
  database: SQLiteDatabase,
  definition: ChoreDefinition,
): Promise<void> {
  if (definition.archived) throw new Error('この家事は現在の家事一覧から削除されています。');
  const previous = await database.getFirstAsync<{ enabled: number; definition_json: string }>(
    'SELECT enabled, definition_json FROM chore_definitions WHERE id = ? AND household_id = ?', definition.id, LOCAL_HOUSEHOLD_ID,
  );
  if (!previous) throw new Error('Chore not found');
  const savedDefinition = JSON.parse(previous.definition_json) as ChoreDefinition;
  if (savedDefinition.customPersonal && (definition.customPersonal !== true || definition.personalSchedulingKind !== savedDefinition.personalSchedulingKind
    || JSON.stringify(definition.personalScheduleDefaults) !== JSON.stringify(savedDefinition.personalScheduleDefaults))) throw new Error('追加した家事の初期設定を上書きできません。');
  if (savedDefinition.personalRecipeId && (definition.personalRecipeId !== savedDefinition.personalRecipeId || definition.personalSchedulingKind !== savedDefinition.personalSchedulingKind
    || JSON.stringify(definition.personalScheduleDefaults) !== JSON.stringify(savedDefinition.personalScheduleDefaults))) throw new Error('家事の初期設定を上書きできません。');
  if (definition.enabled && definition.requiresCycleSelection) throw new Error('周期を設定してから有効にしてください。');
  const scheduleChanged = choreScheduleSignature(savedDefinition) !== choreScheduleSignature(definition);
  if (definition.personalRecipeId && definition.enabled) await disablePersonalCatalogAlternativesInside(database, [definition.id]);
  await database.runAsync(
    'UPDATE chore_definitions SET name = ?, enabled = ?, definition_json = ? WHERE id = ?',
    definition.name, definition.enabled ? 1 : 0, JSON.stringify(definition), definition.id,
  );
  // Cached overdue periods otherwise retain the old width after a scheduling setting is edited.
  if (scheduleChanged) await database.runAsync('DELETE FROM chore_schedule_entries WHERE chore_id = ?', definition.id);
  if (definition.enabled && !previous.enabled) {
    // Re-enabling an unstarted chore creates a new first plan from today; real completion history is retained.
    await database.runAsync(`UPDATE chore_state SET initial_pending = 1, initial_scheduled_date = NULL,
      unknown_reason = COALESCE(unknown_reason, 'unknown') WHERE chore_id = ? AND last_completed_date IS NULL`, definition.id);
  }
  if (usesPersonalAdaptivePlanner(definition) && scheduleChanged) await synchronizeAdaptiveRepositoryInside(database);
}

/** Only the enabled flags/cache change; replacing an aggregate never erases its settings or history. Caller owns the transaction. */
async function disablePersonalCatalogAlternativesInside(database: SQLiteDatabase, selectedIds: readonly string[]): Promise<boolean> {
  const rows = await database.getAllAsync<DefinitionRow>(
    'SELECT id, enabled, definition_json FROM chore_definitions WHERE household_id = ? AND enabled = 1', LOCAL_HOUSEHOLD_ID,
  );
  const selection = new Set(planPersonalChoreSelection(rows.map(row => row.id), selectedIds, true));
  let changed = false;
  for (const row of rows) {
    if (selection.has(row.id)) continue;
    const definition = JSON.parse(row.definition_json) as ChoreDefinition;
    if (definition.personalRecipeId !== row.id) throw new Error('家事カタログの識別子を確認してください。');
    await database.runAsync('UPDATE chore_definitions SET enabled = 0, definition_json = ? WHERE id = ? AND household_id = ?',
      JSON.stringify({ ...definition, enabled: false }), row.id, LOCAL_HOUSEHOLD_ID);
    await database.runAsync('DELETE FROM chore_schedule_entries WHERE chore_id = ? AND household_id = ?', row.id, LOCAL_HOUSEHOLD_ID);
    changed = true;
  }
  return changed;
}

function choreScheduleSignature(chore: ChoreDefinition): string {
  return JSON.stringify([
    chore.enabled, chore.load, chore.everyday, chore.requiresCycleSelection, chore.estimatedMinutes,
    chore.frequencyDaysByMode.frequent, chore.frequencyDaysByMode.balanced, chore.frequencyDaysByMode.relaxed,
    chore.recommendedCycleDays, chore.userIntervalDays, chore.manufacturerRecommendedIntervalDays,
    chore.windowRadiusDays, chore.userWindowRadiusDays, chore.maxShiftDays, chore.holidayPriority, chore.laundryDryingPreference,
    chore.personalSchedule,
  ]);
}

export interface SaveReviewedApplianceResult {
  applianceId: EntityId;
  scheduledTaskCount: number;
  duplicateTaskCount: number;
  noCycleTaskCount: number;
}

async function saveReviewedApplianceCareImpl(
  database: SQLiteDatabase,
  product: Omit<ApplianceCareProductIdentity, 'applianceId'> & { applianceId?: EntityId },
  analysis: ApplianceCareAnalysisDraft,
  approvedTasks: readonly ApprovedApplianceCareTask[],
  manual?: UploadedManualInput,
  expectedUpdatedAt?: string | null,
  owner: string | null = null,
): Promise<SaveReviewedApplianceResult> {
  await ensureLocalHouseholdImpl(database);
  const applianceId = product.applianceId ?? createId('appliance');
  return withAdaptiveOwnerTransaction(database, async () => {
    const existing = await database.getFirstAsync<{ created_at: string; updated_at: string; manufacturer: string; product_name: string; model_number: string; display_name: string; category: string | null; local_owner_uid: string | null; manual_digest: string | null }>(
      `SELECT created_at,updated_at,manufacturer,product_name,model_number,display_name,category,local_owner_uid,
        CASE WHEN json_valid(analysis_json) THEN json_extract(analysis_json,'$.manualSource.sha256') END AS manual_digest
        FROM appliances WHERE id=? AND household_id=?`, applianceId, LOCAL_HOUSEHOLD_ID);
    if (existing && !canReadLocalAppliance(existing.local_owner_uid, owner)
      || expectedUpdatedAt !== undefined && (existing?.updated_at ?? null) !== expectedUpdatedAt) {
      throw new ApplianceTaskCycleConflict('家電の情報が更新されました。保存済みの家電を読み直してください。');
    }
    const rows = await database.getAllAsync<DefinitionRow>('SELECT id, enabled, definition_json FROM chore_definitions WHERE household_id=?', LOCAL_HOUSEHOLD_ID);
    const latestVersion = Date.parse(existing?.updated_at ?? '');
    const now = new Date(Math.max(Date.now(), Number.isFinite(latestVersion) ? latestVersion + 1 : 0)).toISOString();
    const plan = planReviewedApplianceSave({ householdId: LOCAL_HOUSEHOLD_ID, applianceId, now, product, analysis, approvedTasks,
      ...(existing ? { existingAppliance: { createdAt: existing.created_at, displayName: existing.display_name, category: existing.category, manufacturer: existing.manufacturer || null,
        productName: existing.product_name || null, modelNumber: existing.model_number || null, manualDigest: existing.manual_digest } } : {}),
      allChores: rows.map((row) => ({ ...JSON.parse(row.definition_json) as ChoreDefinition, id: row.id, enabled: Boolean(row.enabled) })),
      newChoreId: () => createId('appliance-care') });
    if (manual) {
      if (manual.rightsConfirmed !== true || !analysis.manualSource) throw new Error('解析したPDFの保存を確認してください。');
      await storeApplianceManualInside(database, manual.base64, analysis.manualSource.sha256);
    }
    const appliance = plan.appliance;
    await database.runAsync(`INSERT INTO appliances (id, household_id, manufacturer, product_name, model_number, category, display_name,
      official_product_url, official_manual_url, analysis_json, created_at, updated_at, local_owner_uid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET local_owner_uid=excluded.local_owner_uid, manufacturer=excluded.manufacturer, product_name=excluded.product_name, model_number=excluded.model_number,
      category=excluded.category, display_name=excluded.display_name, official_product_url=excluded.official_product_url,
      official_manual_url=excluded.official_manual_url, analysis_json=excluded.analysis_json, updated_at=excluded.updated_at`, appliance.id, appliance.householdId,
      appliance.manufacturer ?? '', appliance.productName ?? '', appliance.modelNumber ?? '', appliance.category ?? null, appliance.displayName,
      appliance.officialProductUrl ?? null, appliance.officialManualUrl, JSON.stringify(appliance.analysis), appliance.createdAt, appliance.updatedAt, existing?.local_owner_uid ?? owner);
    if (existing?.manual_digest && existing.manual_digest !== appliance.analysis.manualSource?.sha256) {
      await removeUnreferencedApplianceManualInside(database, existing.manual_digest);
    }
    for (const chore of plan.definitions) {
      await database.runAsync(`INSERT INTO chore_definitions (id, household_id, name, enabled, definition_json) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, enabled=excluded.enabled, definition_json=excluded.definition_json`,
        chore.id, chore.householdId, chore.name, chore.enabled ? 1 : 0, JSON.stringify(chore));
      if (plan.newChoreIds.has(chore.id)) {
        await database.runAsync('INSERT INTO chore_state (chore_id, initial_pending, unknown_reason) VALUES (?, 1, ?)', chore.id, 'skipped');
        await database.runAsync('INSERT INTO chore_assignments (chore_id, member_id) VALUES (?, ?)', chore.id, LOCAL_MEMBER_ID);
      }
    }
    await synchronizeAdaptiveRepositoryInside(database);
    return plan.result;
  });
}

async function renamePersonalApplianceImpl(database: SQLiteDatabase, id: string, expectedUpdatedAt: string, nickname: string,
  viewer: string | null, assertViewer: () => void) {
  await assertPersonalPlannerDatabase(database);
  return withIsolatedSqliteTransaction(database, async transaction => {
    assertViewer();
    const row = await transaction.getFirstAsync<Pick<ApplianceRow, 'manufacturer' | 'product_name' | 'model_number' | 'category'>>(
      'SELECT manufacturer, product_name, model_number, category FROM appliances WHERE household_id=? AND id=? AND updated_at=? AND (local_owner_uid IS NULL OR local_owner_uid=?)',
      LOCAL_HOUSEHOLD_ID, id, expectedUpdatedAt, viewer);
    if (!row) throw new ApplianceTaskCycleConflict('家電が更新されました。一覧から開き直してください。');
    const displayName = applianceDisplayNameForNickname({ manufacturer: row.manufacturer || null,
      productName: row.product_name || null, modelNumber: row.model_number || null, category: row.category }, nickname);
    const previousTime = Date.parse(expectedUpdatedAt);
    const updatedAt = new Date(Math.max(Date.now(), Number.isFinite(previousTime) ? previousTime + 1 : 0)).toISOString();
    await transaction.runAsync('UPDATE appliances SET display_name=?, updated_at=? WHERE household_id=? AND id=?',
      displayName, updatedAt, LOCAL_HOUSEHOLD_ID, id);
    assertViewer();
    return { displayName, updatedAt };
  });
}

export interface ApplianceTaskCycleChange {
  analysisUpdatedAt: string;
  taskName: string;
  expectedCadence: string | null;
  days: number;
}

async function setApplianceTaskCycleImpl(database: SQLiteDatabase, id: EntityId, input: ApplianceTaskCycleChange, viewer: string | null = null): Promise<ChoreDefinition> {
  if (!Number.isSafeInteger(input.days) || input.days < 1 || input.days > 3650) throw new RangeError('周期は1〜3650日で入力してください。');
  await assertPersonalPlannerDatabase(database);
  return withIsolatedSqliteTransaction(database, async transaction => {
    const context = await reviewedApplianceForCycle(transaction, id, input.analysisUpdatedAt, viewer);
    return (await setApplianceTaskCycleInside(transaction, context, input))!;
  });
}

type ApplianceReviewCycleEdit = Omit<ApplianceTaskCycleChange, 'analysisUpdatedAt' | 'days'> & { days?: number };

async function reviewedApplianceForCycle(transaction: SQLiteDatabase, id: EntityId, updatedAt: string, viewer: string | null) {
  const context = await loadApplianceCareReviewContextImpl(transaction, id, viewer);
  if (!context || context.appliance.updatedAt !== updatedAt || !isRenderableApplianceAnalysis(context.appliance.analysis)) {
    throw new ApplianceTaskCycleConflict('家電の情報が更新されました。読み直してから設定してください。');
  }
  return context;
}

async function setApplianceTaskCycleInside(transaction: SQLiteDatabase, context: ApplianceCareReviewContext, input: ApplianceReviewCycleEdit) {
  const { appliance, chores } = context;
  const task = appliance.analysis.tasks.find(task => task.name === input.taskName);
  if (!task) throw new ApplianceTaskCycleConflict('このお手入れ項目は更新されました。');
  const current = findApplianceTaskChore(appliance, chores, task.name);
  if (applianceTaskCadenceKey(current) !== input.expectedCadence || current?.personalSchedule?.once || current?.personalSchedule?.monthlyDay !== undefined) {
    throw new ApplianceTaskCycleConflict('周期が更新されました。読み直してから設定してください。');
  }
  if (current) {
    const updated = applyPersonalChoreSettingsPatch(current, {
      cycleDays: input.days === current.manufacturerRecommendedIntervalDays ? null : input.days ?? null,
      ...(current.requiresCycleSelection && input.days !== undefined ? { enabled: true } : {}),
    });
    if (input.days === undefined && current.manufacturerRecommendedIntervalDays === undefined) {
      updated.enabled = false;
      updated.requiresCycleSelection = true;
    }
    await updateChoreDefinitionInside(transaction, updated);
    return updated;
  }
  if (input.days === undefined) return;
  const definition = toApplianceCareChore(createId('appliance-care'), LOCAL_HOUSEHOLD_ID,
    { ...appliance, applianceId: appliance.id, manualUrl: appliance.officialManualUrl }, appliance.analysis, { task, userIntervalDays: input.days });
  if (await transaction.getFirstAsync('SELECT id FROM chore_definitions WHERE household_id = ? AND name = ?', LOCAL_HOUSEHOLD_ID, definition.name)) {
    throw new Error('同じ名前の家事があります。家事一覧から設定を確認してください。');
  }
  await transaction.runAsync('INSERT INTO chore_definitions (id, household_id, name, enabled, definition_json) VALUES (?, ?, ?, 1, ?)',
    definition.id, definition.householdId, definition.name, JSON.stringify(definition));
  await transaction.runAsync('INSERT INTO chore_state (chore_id, initial_pending, unknown_reason) VALUES (?, 1, ?)', definition.id, 'skipped');
  await transaction.runAsync('INSERT INTO chore_assignments (chore_id, member_id) VALUES (?, ?)', definition.id, LOCAL_MEMBER_ID);
  await synchronizeAdaptiveRepositoryInside(transaction);
  return definition;
}

async function saveReviewedApplianceCyclesImpl(database: SQLiteDatabase, id: EntityId, updatedAt: string, edits: readonly ApplianceReviewCycleEdit[], viewer: string | null = null) {
  if (edits.length === 0) return;
  if (new Set(edits.map(edit => edit.taskName)).size !== edits.length || edits.some(edit => edit.days !== undefined
    && (!Number.isSafeInteger(edit.days) || edit.days < 1 || edit.days > 3650))) throw new RangeError('周期は1〜3650日の整数で入力してください。');
  await assertPersonalPlannerDatabase(database);
  await withIsolatedSqliteTransaction(database, async transaction => {
    const context = await reviewedApplianceForCycle(transaction, id, updatedAt, viewer);
    for (const edit of edits) await setApplianceTaskCycleInside(transaction, context, edit);
  });
}

async function setChoreEnabledImpl(database: SQLiteDatabase, choreId: EntityId, enabled: boolean): Promise<void> {
  const row = await database.getFirstAsync<{ definition_json: string }>(
    'SELECT definition_json FROM chore_definitions WHERE id = ?', choreId,
  );
  if (!row) throw new Error('Chore not found');
  const definition = { ...(JSON.parse(row.definition_json) as ChoreDefinition), enabled };
  if (definition.archived) throw new Error('この家事は現在の家事一覧から削除されています。');
  if (enabled && definition.requiresCycleSelection) {
    throw new Error('メーカー指定の周期がありません。周期を設定してから有効にしてください。');
  }
  await updateChoreDefinitionImpl(database, definition);
}

async function setChoresEnabledImpl(database: SQLiteDatabase, choreIds: string[], enabled: boolean): Promise<void> {
  validateChoreToggle(choreIds, enabled);
  // Validate the complete group before writing. Unknown appliance cycles must never be invented.
  await withAdaptiveOwnerTransaction(database, async () => {
    const changes: { chore: ChoreDefinition; wasEnabled: boolean }[] = [];
    const rows = await database.getAllAsync<DefinitionRow>('SELECT id, enabled, definition_json FROM chore_definitions WHERE household_id=? AND id IN (SELECT value FROM json_each(?))', LOCAL_HOUSEHOLD_ID, JSON.stringify(choreIds));
    const byId = new Map(rows.map(row => [row.id, row]));
    for (const id of choreIds) {
      const row = byId.get(id);
      if (!row) throw new Error('家事が見つかりません。最新の一覧を読み直してください。');
      const chore = { ...JSON.parse(row.definition_json) as ChoreDefinition, enabled };
      if (chore.archived) throw new Error('削除済みの家事は変更できません。');
      if (enabled && chore.requiresCycleSelection) throw new Error(`「${chore.name}」の周期を設定してから有効にしてください。`);
      if (Boolean(row.enabled) !== enabled) changes.push({ chore, wasEnabled: Boolean(row.enabled) });
    }
    const alternativesChanged = enabled ? await disablePersonalCatalogAlternativesInside(database, choreIds) : false;
    if (changes.length) {
      const ids = JSON.stringify(changes.map(({ chore }) => chore.id));
      await database.runAsync(`UPDATE chore_definitions SET enabled=?, definition_json=json_set(definition_json,'$.enabled',json(?))
        WHERE household_id=? AND id IN (SELECT value FROM json_each(?))`, enabled ? 1 : 0, enabled ? 'true' : 'false', LOCAL_HOUSEHOLD_ID, ids);
      await database.runAsync('DELETE FROM chore_schedule_entries WHERE chore_id IN (SELECT value FROM json_each(?))', ids);
      if (enabled) await database.runAsync(`UPDATE chore_state SET initial_pending=1, initial_scheduled_date=NULL,
        unknown_reason=COALESCE(unknown_reason,'unknown') WHERE last_completed_date IS NULL AND chore_id IN (SELECT value FROM json_each(?))`, ids);
    }
    if (alternativesChanged || changes.some(row => usesPersonalAdaptivePlanner(row.chore))) await synchronizeAdaptiveRepositoryInside(database);
  });
}

async function completeChoreImpl(
  database: SQLiteDatabase,
  entry: ChoreScheduleEntry,
  memberId?: EntityId,
  source: NonNullable<ChoreCompletion['source']> = 'inApp',
  assertAccess?: () => void | Promise<void>,
): Promise<boolean> {
  await assertAccess?.();
  if (!await isActiveChoreEntry(database, entry)) return false;
  let inserted = false;
  await withAdaptiveOwnerTransaction(database, async () => {
    await assertAccess?.();
    if (!await isActiveChoreEntry(database, entry)) return;
    inserted = await persistChoreCompletion(database, entry, new Date().toISOString(), source, memberId);
    await assertAccess?.();
  });
  return inserted;
}

/** Capture the exact saved fact in the same transaction, for the short-lived Undo action. */
async function completeChoreWithReceiptImpl(database: SQLiteDatabase, entry: ChoreScheduleEntry, assertAccess?: () => void | Promise<void>): Promise<ChoreCompletion | undefined> {
  await assertAccess?.();
  let receipt: ChoreCompletion | undefined;
  await withAdaptiveOwnerTransaction(database, async () => {
    await assertAccess?.();
    if (!await isActiveChoreEntry(database, entry)) return;
    if (!await persistChoreCompletion(database, entry, new Date().toISOString(), 'inApp')) return;
    const row = await database.getFirstAsync<CompletionRow>('SELECT * FROM chore_completions WHERE schedule_entry_id = ?', entry.id);
    if (row) receipt = completionFromRow(row);
    await assertAccess?.();
  });
  return receipt;
}

const personalHistoryEvidencePrefix = 'chore-history-evidence';
function canUsePriorPersonalRecords(policy: AdaptiveHistoryPolicy | undefined) {
  const schedule = policy?.schedule;
  return policy?.kind === 'personal' && policy.enabled && policy.fixedDays === null
    && !schedule?.calendarTiming && !schedule?.once && schedule?.monthlyDay === undefined;
}

/** Record an actual private completion even when its recommended day has not arrived. */
async function recordPersonalChoreImpl(database: SQLiteDatabase, choreId: EntityId, date: LocalDate, now = new Date()) {
  parseLocalDate(date);
  await assertPersonalPlannerDatabase(database);
  let receipt: ChoreCompletion | undefined;
  await withAdaptiveOwnerTransaction(database, async () => {
    const { today, timeZone, owner } = await adaptiveOwnerClock(database, now, { today: localDateFromDate(now), timeZone: getDeviceTimeZone() });
    if (date < choreHistoryCutoff(today) || date > today) throw new Error('今日から1か月以内の実施日を選んでください。');
    const dayStart = localDayBoundary(date, timeZone);
    const dayEnd = localDayBoundary(addDays(date, 1), timeZone);
    if (dayStart >= dayEnd) throw new Error('実施日を選び直してください。');
    const { definition: chore } = await readPersonalCalendarChoreImpl(database, choreId);
    if (chore.archived || chore.personalSchedulingKind === 'seasonal') {
      throw new Error('この家事はここから記録できません。');
    }
    const duplicates = await database.getFirstAsync<{ id: string }>(
      `SELECT id FROM chore_completions WHERE household_id=? AND chore_id=? AND outcome='completed'
       AND (completed_local_date=? OR (completed_local_date IS NULL AND julianday(completed_at)>=julianday(?) AND julianday(completed_at)<julianday(?))) LIMIT 1`,
      LOCAL_HOUSEHOLD_ID, choreId, date, new Date(dayStart).toISOString(), new Date(dayEnd).toISOString(),
    );
    if (duplicates) return;
    const adaptive = chore.enabled && usesPersonalAdaptivePlanner(chore) ? await readAdaptivePersonalInside(database, choreId) : null;
    const context = owner?.common ? await readPersonalAdaptiveContextInside(database, { householdId: LOCAL_HOUSEHOLD_ID, memberId: LOCAL_MEMBER_ID, now, timeZone }) : null;
    if (context?.suppressedChoreIds?.has(choreId)) throw new Error('この家事は共有家事の画面から記録してください。');
    const plan = adaptive?.plan;
    const fixedDate = personalFixedRecordDate(chore, plan);
    const historical = Boolean(adaptive?.state.lastPlanCompletion?.date && date < adaptive.state.lastPlanCompletion.date);
    const plannedRow = plan && !historical && (!fixedDate || fixedDate === date) ? await database.getFirstAsync<ScheduleEntryRow>(
      'SELECT entry_json FROM chore_schedule_entries WHERE id=? AND household_id=? AND chore_id=?', plan.id, LOCAL_HOUSEHOLD_ID, choreId,
    ) : null;
    const learning = adaptive && personalCadenceUsesHistory(adaptive.state.policy);
    const recordForLearning = !plan && learning && (!historical || adaptive.state.lastPlanCompletion?.origin === 'personal');
    const historyOnly = !plannedRow && !recordForLearning && (!chore.enabled || usesPersonalAdaptivePlanner(chore) || Boolean(fixedDate));
    const eligibleOlderRecord = historyOnly && historical && canUsePriorPersonalRecords(adaptive?.state.policy);
    const recordPrefix = eligibleOlderRecord ? personalHistoryEvidencePrefix : historyOnly ? 'chore-history' : 'chore-record';
    const entry: CompletionTarget = plannedRow ? JSON.parse(plannedRow.entry_json)
      : { id: createId(recordPrefix), householdId: LOCAL_HOUSEHOLD_ID, choreId };
    const dateOnly = date !== today;
    const completedAt = new Date(dateOnly ? dayStart : now.getTime()).toISOString();
    if (!await persistChoreCompletion(database, entry, completedAt, 'inApp', undefined, { localDate: date, timeZone,
      dateOnly, useRecordedDay: true, historyOnly, recordedAt: now.toISOString() })) {
      throw new Error('予定が変わりました。家事を選び直してください。');
    }
    const row = await database.getFirstAsync<CompletionRow>('SELECT * FROM chore_completions WHERE schedule_entry_id=?', entry.id);
    if (!row) throw new Error('実施記録を確認できませんでした。');
    receipt = completionFromRow(row);
  });
  return receipt;
}

/** A durable native input uses the same journal and Google intent transaction as an ordinary completion. */
async function commitWidgetCompletionOperationImpl(database: SQLiteDatabase, raw: WidgetCompletionOperation,
  assertAccess: () => void | Promise<void>): Promise<'saved' | 'alreadyApplied' | 'targetChanged'> {
  const operation = validateWidgetCompletionOperation(raw);
  const digest = sharedDocumentDigest(operation);
  await assertAccess(); await assertPersonalPlannerDatabase(database);
  let outcome: 'saved' | 'alreadyApplied' | 'targetChanged' = 'targetChanged';
  await withAdaptiveOwnerTransaction(database, async () => {
    await assertAccess();
    const home = await database.getFirstAsync<HouseholdRow>('SELECT id,name,created_at FROM households WHERE id=?', LOCAL_HOUSEHOLD_ID);
    const sameHome = home?.created_at === operation.householdCreatedAt;
    const received = await database.getFirstAsync<{ target_digest: string }>('SELECT target_digest FROM planner_completion_intents WHERE intent_id=?', operation.id);
    if (received && received.target_digest !== digest) throw new Error('ウィジェット操作の内容が変わっています。');
    if (received) outcome = 'alreadyApplied';
    else {
      const row = await database.getFirstAsync<{ entry_json: string }>('SELECT entry_json FROM chore_schedule_entries WHERE id=? AND household_id=? AND chore_id=?',
        operation.entry.id, LOCAL_HOUSEHOLD_ID, operation.entry.choreId);
      const entry = row ? JSON.parse(row.entry_json) as ChoreScheduleEntry : undefined;
      const generation = await database.getFirstAsync<{ generation: number }>('SELECT generation FROM widget_completion_generations WHERE schedule_entry_id=?', operation.entry.id);
      if (sameHome && (operation.completionGeneration ?? 0) === (generation?.generation ?? 0) && entry && entry.id === operation.entry.id && entry.choreId === operation.entry.choreId
        && entry.cycleBaseDate === operation.entry.cycleBaseDate && await isActiveChoreEntry(database, entry)) {
        const changed = await persistChoreCompletion(database, operation.entry, new Date(operation.acceptedAtMs).toISOString(), 'widget', undefined,
          { localDate: operation.completedLocalDate, timeZone: operation.timeZone });
        outcome = changed ? 'saved' : 'alreadyApplied';
      }
      await database.runAsync('INSERT INTO planner_completion_intents VALUES (?,?)', operation.id, digest);
    }
    if (await database.getFirstAsync("SELECT 1 FROM sqlite_master WHERE name='native_widget_completion_intents'")) {
      const queued = await database.getFirstAsync<{ operation_json: string }>('SELECT operation_json FROM native_widget_completion_intents WHERE operation_id=?', operation.id);
      if (queued && sharedDocumentDigest(validateWidgetCompletionOperation(JSON.parse(queued.operation_json))) !== digest) throw new Error('保存待ち操作の内容が変わっています。');
      await database.runAsync('DELETE FROM native_widget_completion_intents WHERE operation_id=?', operation.id);
    }
    await assertAccess();
  });
  return outcome;
}

async function undoCompletionReceiptImpl(database: SQLiteDatabase, receipt: ChoreCompletion, assertAccess?: () => void | Promise<void>): Promise<boolean> {
  await assertAccess?.();
  let changed = false;
  await withAdaptiveOwnerTransaction(database, async () => {
    await assertAccess?.();
    const row = await database.getFirstAsync<CompletionRow>('SELECT * FROM chore_completions WHERE id = ?', receipt.id);
    if (!row || row.household_id !== LOCAL_HOUSEHOLD_ID || row.household_id !== receipt.householdId
      || row.chore_id !== receipt.choreId || row.schedule_entry_id !== receipt.scheduleEntryId
      || (row.adaptive_operation_id ?? null) !== (receipt.adaptiveOperationId ?? null)
      || row.completed_at !== receipt.completedAt || row.source !== receipt.source || row.outcome !== 'completed') return;
    changed = await undoCompletionInTransaction(database, receipt.id, 'inApp', localDateFromDate(new Date()));
    await assertAccess?.();
  });
  return changed;
}

/** Overlay access must never initialize or mutate a v1/v2 group connection. */
async function assertPersonalPlannerDatabase(database: SQLiteDatabase): Promise<void> {
  if (sharedRepositoryAdapter(database) || await database.getFirstAsync(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('sharing_workspace_metadata', 'sharing_v2_binding') LIMIT 1",
  )) throw new Error('個人の保存先を確認できません。個人モードを開き直してください。');
  const household = await database.getFirstAsync<{ id: string }>('SELECT id FROM households WHERE id = ?', LOCAL_HOUSEHOLD_ID);
  if (!household) throw new Error('個人の家事を読み込んでから再試行してください。');
}

/** Replayed canonical group facts converge locally without copying private definitions into shared events. */
async function mirrorSharedChoreCompletionsImpl(database: SQLiteDatabase, input: CommonCompletionSource,
  assertAccess: () => void | Promise<void>): Promise<number> {
  await assertAccess(); await assertPersonalPlannerDatabase(database);
  let changed = 0;
  await withAdaptiveOwnerTransaction(database, async () => {
    await assertAccess();
    const rows = await database.getAllAsync<DefinitionRow>('SELECT id,enabled,definition_json FROM chore_definitions WHERE household_id=?', LOCAL_HOUSEHOLD_ID);
    const personal = rows.map(row => ({ ...JSON.parse(row.definition_json) as ChoreDefinition, enabled: Boolean(row.enabled) }));
    const ids = new Set(personal.map(chore => chore.id));
    const links = commonChoreLinks(personal, input.chores);
    const existing = await database.getAllAsync<{ id: string; chore_id: string; schedule_entry_id: string; outcome: ChoreCompletion['outcome'] }>(
      "SELECT id,chore_id,schedule_entry_id,outcome FROM chore_completions WHERE household_id=? AND schedule_entry_id LIKE 'shared-home:%'", LOCAL_HOUSEHOLD_ID);
    // A prior name match keeps only its exact mirrored occurrence addressable.
    // Renaming/disabling shared work must not subscribe an old personal chore
    // to every new occurrence of a now-unrelated definition.
    const priorByOccurrence = new Map<string, typeof links>();
    for (const row of existing) {
      const key = parseSharedMirrorEntryId(row.schedule_entry_id);
      if (key?.groupId === input.groupId && key.personalChoreId === row.chore_id && ids.has(row.chore_id)) {
        const occurrence = JSON.stringify([key.sharedChoreId, key.occurrenceId]);
        const previous = priorByOccurrence.get(occurrence) ?? [];
        previous.push(key);
        priorByOccurrence.set(occurrence, previous);
      }
    }
    const known = new Map(existing.map(row => [row.schedule_entry_id, row]));
    const bySharedChore = new Map<string, typeof links>();
    for (const link of links) {
      const values = bySharedChore.get(link.sharedChoreId) ?? [];
      values.push(link);
      bySharedChore.set(link.sharedChoreId, values);
    }
    for (const fact of [...input.completions].sort((a, b) => Date.parse(a.completedAt) - Date.parse(b.completedAt) || a.id.localeCompare(b.id))) {
      if (!fact.scheduleEntryId) continue;
      if (!Number.isFinite(Date.parse(fact.completedAt))) throw new Error('共有家事の実施日時を確認してください。');
      for (const date of [fact.scheduledDate, fact.scheduledWindowStart, fact.scheduledWindowEnd]) if (date) parseLocalDate(date);
      const matches = new Map([...(bySharedChore.get(fact.choreId) ?? []),
        ...(priorByOccurrence.get(JSON.stringify([fact.choreId, fact.scheduleEntryId])) ?? [])].map(link => [link.personalChoreId, link]));
      for (const link of matches.values()) {
        const entryId = sharedMirrorEntryId(input.groupId, fact.choreId, fact.scheduleEntryId, link.personalChoreId);
        const stored = known.get(entryId);
        if (fact.outcome === 'completed') {
          if (stored?.outcome === 'completed') continue;
          if (await persistChoreCompletion(database, { id: entryId, householdId: LOCAL_HOUSEHOLD_ID, choreId: link.personalChoreId,
            suggestedDate: fact.scheduledDate, windowStart: fact.scheduledWindowStart, windowEnd: fact.scheduledWindowEnd }, fact.completedAt, 'inApp')) changed++;
        } else if (stored?.outcome === 'completed' && await undoCompletionInTransaction(database, stored.id, 'inApp', localDateFromDate(new Date()))) changed++;
      }
    }
    await assertAccess();
  });
  if (changed) plannerVersions.set(database, (plannerVersions.get(database) ?? 0) + 1);
  return changed;
}

async function readPersonalPlannerOverlaySnapshotImpl(database: SQLiteDatabase, now = new Date()) {
  await assertPersonalPlannerDatabase(database);
  // Reading the owner clock captures a full shared plan. Reuse the completed
  // personal read only after checking its actual protected inputs and both DBs;
  // never repeat that calculation merely to compose the same home/calendar view.
  const saved = cachedPlannerSnapshots.get(database);
  const reusable = readCachedPlannerSnapshot(database, now);
  if (saved && reusable && snapshotDataVersions.get(reusable) === await plannerDataVersion(database)) {
    try {
      await saved.owner?.assertCommitCurrent?.();
      if (cachedPlannerSnapshots.get(database) === saved && readCachedPlannerSnapshot(database, now) === reusable
        && snapshotDataVersions.get(reusable) === await plannerDataVersion(database)) {
        return { snapshot: reusable, today: saved.today, timeZone: saved.timeZone };
      }
    } catch (error) {
      if (!(error instanceof AdaptiveOwnerInputsChangedError)) throw error;
      if (cachedPlannerSnapshots.get(database) === saved) cachedPlannerSnapshots.delete(database);
    }
  }
  const { today, timeZone } = await adaptiveOwnerClock(database, now, { today: localDateFromDate(now), timeZone: getDeviceTimeZone() });
  const cached = readCachedPlannerSnapshot(database, now);
  const snapshot = cached && snapshotDataVersions.get(cached) === await plannerDataVersion(database)
    ? cached : await loadPlannerSnapshotImpl(database, today, now, timeZone);
  return { snapshot, today, timeZone };
}

/** Copy selection needs definitions and the selected frequency only; never load history or generate schedules here. */
async function readPersonalChoreCopySourceImpl(database: SQLiteDatabase, ids?: readonly string[]) {
  const selected = ids ? [...ids] : undefined;
  if (selected && (!selected.length || selected.length > 20 || new Set(selected).size !== selected.length
    || selected.some(id => typeof id !== 'string' || !id.length || id.length > 512 || id.includes('\0')))) throw new Error('コピーする個人家事を選び直してください。');
  let result!: { householdId: string; frequencyMode: FrequencyMode; chores: ChoreDefinition[] };
  await withAdaptiveOwnerTransaction(database, async () => {
    await assertPersonalPlannerDatabase(database);
    const settings = await database.getFirstAsync<{ frequency_mode: FrequencyMode }>('SELECT frequency_mode FROM household_settings WHERE household_id = ?', LOCAL_HOUSEHOLD_ID);
    if (!settings || !['frequent', 'balanced', 'relaxed'].includes(settings.frequency_mode)) throw new Error('個人家事の頻度設定を確認してください。');
    const rows = await database.getAllAsync<DefinitionRow>(`SELECT id,enabled,definition_json FROM chore_definitions WHERE household_id = ?${selected ? ` AND id IN (${selected.map(() => '?').join(',')})` : ''} ORDER BY name`, LOCAL_HOUSEHOLD_ID, ...(selected ?? []));
    const chores = rows.map(row => {
      const chore = JSON.parse(row.definition_json) as ChoreDefinition;
      if (!chore || chore.id !== row.id || chore.householdId !== LOCAL_HOUSEHOLD_ID || ![0, 1].includes(row.enabled)
        || typeof chore.name !== 'string') throw new Error('個人家事の保存形式を確認してください。');
      return { ...chore, enabled: Boolean(row.enabled) };
    });
    result = { householdId: LOCAL_HOUSEHOLD_ID, frequencyMode: settings.frequency_mode, chores };
  });
  return result;
}

/** Re-select inside the personal queue and transaction; a stale UI can never target a new occurrence. */
export interface PersonalCompletionIntentIdentity { id: string; digest: string; householdCreatedAt: string; createdAt: string }
async function setPersonalDateTaskCompletedImpl(database: SQLiteDatabase, command: PersonalDateTaskCommand,
  assertAccess: () => void | Promise<void>, intent?: PersonalCompletionIntentIdentity): Promise<boolean> {
  parseLocalDate(command.date);
  if (![0, 3].includes(command.graceDays) || typeof command.completed !== 'boolean' || typeof command.revision !== 'string'
    || !command.choreId) throw new Error('表示した個人家事を選び直してください。');
  await assertAccess(); await assertPersonalPlannerDatabase(database);
  if (intent && (!/^completion-intent\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(intent.id)
    || !/^[a-f0-9]{64}$/u.test(intent.digest) || !Number.isFinite(Date.parse(intent.createdAt)))) throw new Error('保存待ちの完了操作を確認できません。');
  let changed = false;
  await withAdaptiveOwnerTransaction(database, async () => {
    if (intent) {
      const household = await database.getFirstAsync<HouseholdRow>('SELECT id, name, created_at FROM households WHERE id=?', LOCAL_HOUSEHOLD_ID);
      if (!household || household.created_at !== intent.householdCreatedAt) throw new Error('個人家事の保存先が変わりました。');
      const previous = await database.getFirstAsync<{ target_digest: string }>('SELECT target_digest FROM planner_completion_intents WHERE intent_id=?', intent.id);
      if (previous) {
        if (previous.target_digest !== intent.digest) throw new Error('保存待ちの完了操作が一致しません。');
        await assertAccess(); return;
      }
    }
    const row = await database.getFirstAsync<DefinitionRow>(
      'SELECT id, enabled, definition_json FROM chore_definitions WHERE id = ? AND household_id = ?', command.choreId, LOCAL_HOUSEHOLD_ID,
    );
    if (!row?.enabled) throw new Error('この個人家事は変更されています。表示を更新してください。');
    const chore = { ...JSON.parse(row.definition_json) as ChoreDefinition, enabled: Boolean(row.enabled) };
    const entries = (await database.getAllAsync<ScheduleEntryRow>(
      'SELECT entry_json FROM chore_schedule_entries WHERE chore_id = ? AND household_id = ?', command.choreId, LOCAL_HOUSEHOLD_ID,
    )).map((entry) => JSON.parse(entry.entry_json) as ChoreScheduleEntry);
    if (chore.id !== command.choreId || chore.householdId !== LOCAL_HOUSEHOLD_ID
      || entries.some((entry) => entry.householdId !== LOCAL_HOUSEHOLD_ID || entry.choreId !== command.choreId)) {
      throw new Error('個人の家事と保存先を確認できません。表示を更新してください。');
    }
    const completions = (await database.getAllAsync<CompletionRow>(
      `SELECT id, household_id, chore_id, completed_at, completed_local_date, completed_time_zone, adaptive_operation_id, seasonal_work, completed_by_member_id, source, schedule_entry_id,
       scheduled_date, scheduled_window_start, scheduled_window_end, outcome FROM chore_completions
       WHERE chore_id = ? AND household_id = ? ORDER BY completed_at DESC`, command.choreId, LOCAL_HOUSEHOLD_ID,
    )).map(completionFromRow);
    const candidates = selectDateTasks(entries, completions, command.date, command.graceDays, [chore], command.graceDays === 3);
    let task: DateTask | undefined = candidates.find(task => dateTaskRevision(task) === command.revision)
      ?? (intent ? candidates.find(task => sameDateTaskOccurrence(command.revision, dateTaskRevision(task))) : undefined);
    if (!task && !intent) {
      const now = new Date();
      const { timeZone } = await adaptiveOwnerClock(database, now, { today: localDateFromDate(now), timeZone: getDeviceTimeZone() });
      const selectByWorkDay = createDateTaskSelector(entries, completions, [chore], record => completionHistoryDay(record, timeZone));
      task = selectByWorkDay(command.date, command.graceDays, command.graceDays === 3).find(candidate => dateTaskRevision(candidate) === command.revision);
    }
    if (intent && (!task || !sameDateTaskOccurrence(command.revision, dateTaskRevision(task)))) {
      // Another overlapping cycle may now sort first. Resolve only the exact
      // original cycle, using current stored entries and actual completion facts.
      const original = dateTaskOccurrenceReference(command.revision);
      const entry = entries.find(value => original !== null && dateTaskOccurrenceReference(dateTaskRevision({ id: value.id, choreId: value.choreId,
        suggestedDate: value.suggestedDate, completed: false, entry: value })) === original);
      const completion = completions.find(value => value.outcome === 'completed' && original !== null
        && dateTaskOccurrenceReference(dateTaskRevision({ id: `completed:${value.id}`, choreId: value.choreId,
          suggestedDate: value.scheduledDate ?? command.date, completed: true, completion: value })) === original);
      task = entry || completion ? { id: entry?.id ?? `completed:${completion!.id}`, choreId: command.choreId,
        suggestedDate: entry?.suggestedDate ?? completion!.scheduledDate ?? command.date, completed: Boolean(completion), entry, completion } : undefined;
    }
    if (!task || (intent ? !sameDateTaskOccurrence(command.revision, dateTaskRevision(task)) : dateTaskRevision(task) !== command.revision)) {
      throw new Error('個人家事の状態が変わっています。表示を更新して選び直してください。');
    }
    await assertAccess();
    if (task.completed !== command.completed) {
      if (command.completed && task.entry && await isActiveChoreEntry(database, task.entry)) changed = await persistChoreCompletion(database, task.entry, intent?.createdAt ?? new Date().toISOString(), 'inApp');
      else if (!command.completed && task.completion) changed = await undoCompletionInTransaction(database, task.completion.id, 'inApp', intent ? localDateFromISODateTime(intent.createdAt) : localDateFromDate(new Date()));
    }
    await assertAccess();
    if (intent) {
      await database.runAsync('INSERT INTO planner_completion_intents VALUES (?, ?)', intent.id, intent.digest);
      await assertAccess();
    }
  });
  return changed;
}

async function isActiveChoreEntry(database: SQLiteDatabase, entry: ChoreScheduleEntry): Promise<boolean> {
  if (entry.householdId !== LOCAL_HOUSEHOLD_ID) return false;
  if (entry.status === 'initialPending' && !entry.id.endsWith(':initial')) {
    const adaptive = entry.id.startsWith('personal-round.') ? await readAdaptivePersonalInside(database, entry.choreId) : null;
    if (adaptive?.plan?.id !== entry.id || adaptive.state.policy.choreId !== entry.choreId || !adaptive.state.policy.enabled) return false;
  }
  const active = await database.getFirstAsync<{ enabled: number }>(
    'SELECT enabled FROM chore_definitions WHERE id = ? AND household_id = ?', entry.choreId, LOCAL_HOUSEHOLD_ID,
  );
  return Boolean(active?.enabled);
}

type CompletionTarget = Pick<ChoreScheduleEntry, 'id' | 'householdId' | 'choreId'>
  & Partial<Pick<ChoreScheduleEntry, 'suggestedDate' | 'windowStart' | 'windowEnd'>>;

async function saveAdaptiveChoreCacheInside(database: SQLiteDatabase, context: NonNullable<Awaited<ReturnType<typeof readPersonalAdaptiveContextInside>>>, choreId: string,
  prepared?: Awaited<ReturnType<typeof readAdaptivePersonalInside>>) {
  const view = prepared ?? await readAdaptivePersonalInside(database, choreId); if (!view) return;
  const entry = personalAdaptiveEntries(context, new Map([[choreId, view]]))[0];
  await saveScopedScheduleCacheInside(database, context.householdId, [choreId], entry ? [entry] : []);
}

async function synchronizeAdaptiveRepositoryInside(database: SQLiteDatabase, options: { now?: Date; assertInputsCurrent?(): void | Promise<void>; firstSetup?: boolean } = {}) {
  const context = await readPersonalAdaptiveContextInside(database, { householdId: LOCAL_HOUSEHOLD_ID, memberId: LOCAL_MEMBER_ID,
    now: options.now ?? new Date(), timeZone: getDeviceTimeZone(), assertInputsCurrent: options.assertInputsCurrent });
  if (!context) return;
  const seasonal = await synchronizeSeasonalRepositoryInside(database, context);
  const views = await synchronizePersonalAdaptiveInside(database, context, options.firstSetup);
  const choreIds = [...new Set([...views.keys(), ...context.chores.filter(chore => chore.personalSchedulingKind === 'seasonal').map(chore => chore.id)])];
  await saveScopedScheduleCacheInside(database, context.householdId, choreIds, [...seasonal, ...personalAdaptiveEntries(context, views)]);
}

type AdaptiveRepositoryContext = NonNullable<Awaited<ReturnType<typeof readPersonalAdaptiveContextInside>>>;
function seasonalContext(context: AdaptiveRepositoryContext, chore: ChoreDefinition) {
  return { chore, region: context.clothingRegion ?? 'nationalFallback', today: context.today, now: context.now,
    fingerprint: context.fingerprint, assertInputsCurrent: context.assertInputsCurrent };
}
async function synchronizeSeasonalRepositoryInside(database: SQLiteDatabase, context: AdaptiveRepositoryContext) {
  const entries: ChoreScheduleEntry[] = [];
  for (const chore of context.chores.filter(chore => chore.personalSchedulingKind === 'seasonal')) {
    const view = await synchronizePersonalSeasonalInside(database, seasonalContext(context, chore));
    entries.push(...personalSeasonalEntries(chore, view, context.today, context.assignedMemberIds(chore.id)));
  }
  const byId = new Map(context.chores.map(chore => [chore.id, chore]));
  context.fixedLoads = [...context.fixedLoads.filter(load => !context.seasonalPendingRoundIds?.has(load.roundId)), ...entries.map(entry => ({ roundId: entry.id, date: entry.suggestedDate,
    load: byId.get(entry.choreId)!.load, minutes: byId.get(entry.choreId)!.estimatedMinutes!, slot: null }))];
  context.sourceRevision = context.fingerprint([context.sourceRevision, entries.map(entry => [entry.id, entry.suggestedDate,
    byId.get(entry.choreId)!.load, byId.get(entry.choreId)!.estimatedMinutes])]);
  return entries;
}
async function saveSeasonalChoreCacheInside(database: SQLiteDatabase, choreId: string, entries: readonly ChoreScheduleEntry[]) {
  await saveScopedScheduleCacheInside(database, LOCAL_HOUSEHOLD_ID, [choreId], entries);
}

async function applyAdaptiveCompletionInside(database: SQLiteDatabase, entry: CompletionTarget, completionId: string,
  completedAt: string, localDate: LocalDate, timeZone: string, recordedAt?: string): Promise<string | false | undefined> {
  if (entry.id.startsWith('seasonal-round.')) {
    const current = await readPersonalSeasonalInside(database, entry.choreId);
    if (!current) return false;
    const context = await readPersonalAdaptiveContextInside(database, { householdId: LOCAL_HOUSEHOLD_ID, memberId: LOCAL_MEMBER_ID,
      now: new Date(), timeZone: getDeviceTimeZone() });
    const chore = context?.chores.find(chore => chore.id === entry.choreId && chore.personalSchedulingKind === 'seasonal');
    if (!context || !chore) throw new Error('対象の季節家事を確認してください。');
    const operationId = createId('seasonal-completion');
    const result = await applyPersonalSeasonalInside(database, seasonalContext(context, chore), { operationId, recordedAt: completedAt,
      type: 'complete', completionId, roundId: entry.id, date: localDate, timeZone, origin: 'personal' });
    if (result.kind !== 'applied') return false;
    await saveSeasonalChoreCacheInside(database, chore.id, personalSeasonalEntries(chore,
      await readPersonalSeasonalInside(database, chore.id), context.today, context.assignedMemberIds(chore.id)));
    return operationId;
  }
  const current = await readAdaptivePersonalInside(database, entry.choreId);
  if (!current) return undefined;
  const context = await readPersonalAdaptiveContextInside(database, { householdId: LOCAL_HOUSEHOLD_ID, memberId: LOCAL_MEMBER_ID,
    now: recordedAt ? new Date(recordedAt) : new Date(), timeZone: getDeviceTimeZone() });
  if (!context) throw new Error('個人家事の実施先を確認してください。');
  const shared = Boolean(parseSharedMirrorEntryId(entry.id));
  if (shared && !current.plan) return undefined;
  const roundId = shared ? current.plan!.id : entry.id;
  const unplanned = recordedAt !== undefined && roundId.startsWith('chore-record-');
  const matchesEntry = (plan: NonNullable<typeof current.plan>) => plan.recommendedDate === entry.suggestedDate
    && (plan.displayedWindow?.from ?? plan.recommendedDate) === entry.windowStart
    && (plan.displayedWindow?.through ?? plan.recommendedDate) === entry.windowEnd;
  const active = current.plan && current.plan.id === roundId && matchesEntry(current.plan);
  let matching = shared || active ? current.planRevision : null;
  if (!matching && !unplanned && !shared) {
    const versions = await database.getAllAsync<{ revision: string; plan_json: string }>(
      'SELECT revision,plan_json FROM personal_adaptive_plans WHERE chore_id=? AND round_id=? ORDER BY rowid DESC', entry.choreId, roundId);
    matching = versions.find(row => matchesEntry(JSON.parse(row.plan_json)))?.revision ?? null;
  }
  const operationId = createId('adaptive-completion');
  if (!shared && localDate === context.today) {
    const chore = context.chores.find(chore => chore.id === entry.choreId);
    if (chore?.estimatedMinutes) context.fixedLoads = [...context.fixedLoads, { roundId: entry.id, date: localDate, minutes: chore.estimatedMinutes, load: chore.load, slot: null }];
  }
  const canUseHistory = !shared && current.state.lastPlanCompletion?.origin === 'personal'
    && (matching || unplanned) && canUsePriorPersonalRecords(current.state.policy);
  const historyEvidence = canUseHistory ? await database.getAllAsync<{ completed_local_date: LocalDate }>(
    `SELECT completed_local_date FROM chore_completions
     WHERE household_id=? AND chore_id=? AND completed_local_date<? AND outcome='completed'
       AND source='inApp' AND schedule_entry_id GLOB ?
     ORDER BY completed_at DESC LIMIT 48`, LOCAL_HOUSEHOLD_ID, entry.choreId, localDate, `${personalHistoryEvidencePrefix}-*`) : [];
  const result = await applyPersonalAdaptiveInside(database, context, entry.choreId, { operationId, recordedAt: recordedAt ?? completedAt, type: 'complete',
    ...(recordedAt && recordedAt !== completedAt ? { completedAt } : {}),
    ...(historyEvidence.length ? { historyEvidenceDates: historyEvidence.map(row => row.completed_local_date) } : {}),
    completionId, roundId, planRevision: unplanned ? null : matching ?? `missing.${sharedDocumentDigest(entry)}`,
    date: localDate, timeZone, origin: shared ? 'shared' : 'personal' });
  if (result.kind !== 'applied') return false;
  await saveAdaptiveChoreCacheInside(database, context, entry.choreId);
  return operationId;
}

/** Shared by app/widget completion and Google import, inside the caller's transaction. */
async function persistChoreCompletion(
  database: SQLiteDatabase,
  entry: CompletionTarget,
  completedAt: string,
  source: NonNullable<ChoreCompletion['source']>,
  memberId?: EntityId,
  recorded?: { localDate: LocalDate; timeZone: string; dateOnly?: boolean; useRecordedDay?: boolean; historyOnly?: boolean; recordedAt?: string },
): Promise<boolean> {
  const instant = Date.parse(completedAt);
  if (!Number.isFinite(instant)) throw new Error('家事の実施日時を確認してください。');
  // Mirror reports can contain a valid RFC3339 offset. Keep the stored local
  // projection canonical while the signed source retains its original bytes.
  completedAt = new Date(instant).toISOString();
  let clock = recorded;
  if (!clock) {
    // A historical Google timestamp determines the completion day, not the
    // shared horizon captured for this current synchronization operation.
    const now = new Date();
    const own = await adaptiveOwnerClock(database, now, { today: localDateFromDate(now), timeZone: getDeviceTimeZone() });
    clock = { localDate: own.owner?.preferences ? sharedLocalDate(new Date(completedAt), own.timeZone) : localDateFromDate(new Date(completedAt)), timeZone: own.timeZone };
  }
  const completedDate = clock.localDate;
  const completedTimeZone = clock.timeZone;
  const manualRecord = recorded?.useRecordedDay ? recorded.dateOnly ? 2 : 1 : 0;
  const previousStateRow = await database.getFirstAsync<StateRow>(
    `SELECT chore_id, last_completed_date, last_completed_estimated, initial_pending,
     initial_scheduled_date, unknown_reason FROM chore_state WHERE chore_id = ?`, entry.choreId,
  );
  const previousState: ChoreState | null = previousStateRow ? {
    choreId: previousStateRow.chore_id,
    lastCompletedDate: (previousStateRow.last_completed_date ?? undefined) as LocalDate | undefined,
    lastCompletedEstimated: Boolean(previousStateRow.last_completed_estimated),
    initialPending: Boolean(previousStateRow.initial_pending),
    initialScheduledDate: (previousStateRow.initial_scheduled_date ?? undefined) as LocalDate | undefined,
    unknownReason: previousStateRow.unknown_reason ?? undefined,
  } : null;
  const previousStateJson = JSON.stringify(previousState);
  const existing = await database.getFirstAsync<{ id: string; outcome: ChoreCompletion['outcome'] }>(
    'SELECT id, outcome FROM chore_completions WHERE schedule_entry_id = ?', entry.id,
  );
  if (existing?.outcome === 'completed') return false;
  const completionId = existing?.id ?? createId('completion');
  const adaptiveOperationId = recorded?.historyOnly ? undefined : await applyAdaptiveCompletionInside(database, entry, completionId, completedAt,
    completedDate, completedTimeZone, recorded?.recordedAt);
  if (adaptiveOperationId === false) return false;
  if (!adaptiveOperationId && !recorded?.historyOnly) await seedCompletionJournalInside(database, entry.choreId, getDeviceTimeZone());
  if (existing) {
    await database.runAsync(
      `UPDATE chore_completions SET outcome = 'completed', completed_at = ?, completed_local_date = ?, completed_time_zone = ?,
       completed_by_member_id = ?, source = ?, scheduled_date = ?,
       scheduled_window_start = ?, scheduled_window_end = ?, previous_chore_state_json = ?, manual_record = ? WHERE id = ?`,
      completedAt, completedDate, completedTimeZone, memberId ?? null, source, entry.suggestedDate ?? null, entry.windowStart ?? null, entry.windowEnd ?? null,
      previousStateJson, manualRecord, completionId,
    );
  } else {
    await database.runAsync(
      `INSERT INTO chore_completions
       (id, household_id, chore_id, completed_at, completed_local_date, completed_time_zone, completed_by_member_id, source, schedule_entry_id,
        scheduled_date, scheduled_window_start, scheduled_window_end, outcome, previous_chore_state_json, manual_record)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`,
      completionId, entry.householdId, entry.choreId, completedAt, completedDate, completedTimeZone, memberId ?? null, source,
      entry.id, entry.suggestedDate ?? null, entry.windowStart ?? null, entry.windowEnd ?? null, previousStateJson, manualRecord,
    );
  }
  if (adaptiveOperationId) {
    const seasonal = adaptiveOperationId.startsWith('seasonal-completion') ? await database.getFirstAsync<{ event_json: string }>(
      'SELECT event_json FROM personal_adaptive_actions WHERE operation_id=? AND chore_id=?', adaptiveOperationId, entry.choreId) : null;
    await database.runAsync('UPDATE chore_completions SET adaptive_operation_id=?,seasonal_work=? WHERE id=?', adaptiveOperationId,
      seasonal ? JSON.parse(seasonal.event_json).work : null, completionId);
  }
  else if (!recorded?.historyOnly) await appendCompletionActionInside(database, { operationId: createId('completion-action'), completionId,
    choreId: entry.choreId, completedAt, localDate: completedDate, timeZone: completedTimeZone,
    scheduledDate: entry.suggestedDate, windowStart: entry.windowStart, previousState, source,
    origin: parseSharedMirrorEntryId(entry.id) ? 'shared' : 'personal' });
  if (recorded?.historyOnly) return true;
  if (source !== 'googleTasks') await markPendingGoogleStatus(database, entry.id, 'completed');
  // Historical Google completions must not move a newer local completion backwards.
  // Future checkmarks retain their actual timestamp but take effect on their scheduled day.
  const windowStart = manualRecord ? undefined : entry.windowStart ?? entry.suggestedDate;
  if ((adaptiveOperationId || !windowStart || completedDate >= windowStart)
    && (!previousState?.lastCompletedDate || completedDate >= previousState.lastCompletedDate)) {
    await database.runAsync(
      `INSERT INTO chore_state (chore_id, last_completed_date, last_completed_estimated, initial_pending, unknown_reason)
       VALUES (?, ?, 0, 0, NULL)
       ON CONFLICT(chore_id) DO UPDATE SET last_completed_date = excluded.last_completed_date,
       last_completed_estimated = 0, initial_pending = 0, initial_scheduled_date = NULL, unknown_reason = NULL`,
      entry.choreId, completedDate,
    );
  }
  return true;
}

async function importGoogleTaskCompletionsImpl(
  database: SQLiteDatabase,
  completions: readonly GoogleTaskCompletion[],
  today: LocalDate = localDateFromDate(new Date()),
  calendarNow = new Date(),
): Promise<number> {
  return importGoogleTaskChangesImpl(database, completions.map((item) => ({ ...item, status: 'completed' })), today, calendarNow);
}

async function importGoogleTaskChangesImpl(
  database: SQLiteDatabase,
  changes: readonly GoogleTaskStatusChange[],
  today: LocalDate = localDateFromDate(new Date()),
  calendarNow = new Date(),
): Promise<number> {
  const links = await listGoogleTaskLinksImpl(database, LOCAL_HOUSEHOLD_ID);
  const linksByTask = new Map(links.map((link) => [JSON.stringify([link.googleTaskListId, link.googleTaskId]), link]));
  const captureIds = [...new Set(changes.flatMap(change => {
    const link = linksByTask.get(JSON.stringify([change.googleTaskListId, change.googleTaskId]));
    return link && link.scheduleEntryId === change.scheduleEntryId ? [link.scheduleEntryId] : [];
  }))];
  const capturedRows = captureIds.length ? await database.getAllAsync<{ schedule_entry_id: string; entry_json: string | null }>(
    `SELECT l.schedule_entry_id,s.entry_json FROM google_task_links l
     JOIN chore_definitions d ON d.id=l.chore_id AND d.household_id=l.household_id
     LEFT JOIN chore_schedule_entries s ON s.id=l.schedule_entry_id AND s.chore_id=d.id AND s.household_id=d.household_id
     WHERE l.household_id=? AND l.schedule_entry_id IN (SELECT value FROM json_each(?))`, LOCAL_HOUSEHOLD_ID, JSON.stringify(captureIds)) : [];
  const capturedById = new Map(capturedRows.map(row => [row.schedule_entry_id, row]));
  const targets: { entry: CompletionTarget; change: GoogleTaskStatusChange }[] = [];
  const seenEntries = new Set<string>();
  // Capture every mapped occurrence before saving any completion or regenerating schedules.
  for (const completion of changes) {
    const completedAt = completion.status === 'completed' ? parseGoogleCompletedAt(completion.completedAt) : undefined;
    const link = linksByTask.get(JSON.stringify([completion.googleTaskListId, completion.googleTaskId]));
    if ((completion.status === 'completed' && !completedAt) || !link || link.scheduleEntryId !== completion.scheduleEntryId || seenEntries.has(link.scheduleEntryId)) continue;
    const row = capturedById.get(link.scheduleEntryId);
    if (!row) continue;
    const saved = row.entry_json ? parseJson<ChoreScheduleEntry | null>(row.entry_json, null) : null;
    const entry: CompletionTarget = saved?.id === link.scheduleEntryId && saved.choreId === link.choreId && saved.householdId === link.householdId
      ? saved
      : { id: link.scheduleEntryId, householdId: link.householdId, choreId: link.choreId, suggestedDate: link.lastSyncedDueDate };
    targets.push({ entry, change: completion.status === 'completed' ? { ...completion, completedAt: completedAt! } : completion });
    seenEntries.add(link.scheduleEntryId);
  }
  if (!targets.length) return 0;
  targets.sort((left, right) => (left.change.status === 'completed' ? Date.parse(left.change.completedAt) : 0)
    - (right.change.status === 'completed' ? Date.parse(right.change.completedAt) : 0));
  let imported = 0;
  await withAdaptiveOwnerTransaction(database, async () => {
    const currentRows = await database.getAllAsync<{ schedule_entry_id: string; google_task_list_id: string; google_task_id: string;
      last_synced_status: string | null; pending_status: string | null; completion_id: string | null; outcome: string | null }>(
      `SELECT l.schedule_entry_id,l.google_task_list_id,l.google_task_id,l.last_synced_status,l.pending_status,c.id AS completion_id,c.outcome
       FROM google_task_links l LEFT JOIN chore_completions c ON c.schedule_entry_id=l.schedule_entry_id
       WHERE l.household_id=? AND l.schedule_entry_id IN (SELECT value FROM json_each(?))`, LOCAL_HOUSEHOLD_ID, JSON.stringify(targets.map(row => row.entry.id)));
    const currentById = new Map(currentRows.map(row => [row.schedule_entry_id, row]));
    for (const { entry, change } of targets) {
      // Recheck inside the same transaction as the import. A local action during network I/O wins.
      const currentLink = currentById.get(entry.id);
      if (!currentLink || currentLink.google_task_list_id !== change.googleTaskListId || currentLink.google_task_id !== change.googleTaskId || currentLink.pending_status) continue;
      const current = currentLink.completion_id ? { id: currentLink.completion_id, outcome: currentLink.outcome ?? undefined } : undefined;
      const action = googleTaskImportAction({ pendingStatus: currentLink.pending_status, lastSyncedStatus: currentLink.last_synced_status }, current?.outcome, change.status);
      if (action === 'complete' && change.status === 'completed') {
        if (await persistChoreCompletion(database, entry, change.completedAt, 'googleTasks')) imported += 1;
      } else if (action === 'undo') {
        if (await undoCompletionInTransaction(database, current!.id, 'googleTasks', today)) imported += 1;
      }
    }
  });
  // Also run after a duplicate-only retry: an earlier process may have stopped after commit.
  await loadPlannerSnapshotImpl(database, today, calendarNow);
  return imported;
}

async function markPendingGoogleStatus(database: SQLiteDatabase, scheduleEntryId: string, status: GoogleTaskStatus): Promise<void> {
  await stagePendingGoogleTaskStatus(database, scheduleEntryId, status, createId('google-status'));
}

async function hasPendingGoogleTaskChangesImpl(
  database: SQLiteDatabase, lastSuccessfulSyncAt?: string, householdId = LOCAL_HOUSEHOLD_ID,
): Promise<boolean> {
  const row = await database.getFirstAsync<{ pending: number }>(
    `SELECT EXISTS(SELECT 1 FROM google_task_links WHERE household_id = ? AND pending_status IS NOT NULL)
       OR EXISTS(SELECT 1 FROM chore_completions WHERE household_id = ? AND source = 'widget'
         AND outcome = 'completed' AND completed_at > ?) AS pending`,
    householdId, householdId, lastSuccessfulSyncAt ?? '',
  );
  return Boolean(row?.pending);
}

async function undoCompletedChoreImpl(database: SQLiteDatabase, completionId: EntityId, assertAccess?: () => void | Promise<void>): Promise<boolean> {
  await assertAccess?.();
  let undone = false;
  await withAdaptiveOwnerTransaction(database, async () => {
    await assertAccess?.();
    undone = await undoCompletionInTransaction(database, completionId, 'inApp', localDateFromDate(new Date()));
    await assertAccess?.();
  });
  return undone;
}

async function invalidateWidgetCompletionGeneration(database: SQLiteDatabase, entryId: string | null) {
  if (entryId) await database.runAsync(`INSERT INTO widget_completion_generations VALUES(?,1)
    ON CONFLICT(schedule_entry_id) DO UPDATE SET generation=generation+1`, entryId);
}

async function undoCompletionInTransaction(
  database: SQLiteDatabase, completionId: EntityId, source: 'inApp' | 'googleTasks', today: LocalDate,
): Promise<boolean> {
  const completion = await database.getFirstAsync<{
    sequence: number;
    chore_id: string;
    outcome: ChoreCompletion['outcome'];
    schedule_entry_id: string | null;
    scheduled_date: string | null;
    scheduled_window_start: string | null;
    completed_at: string;
    previous_chore_state_json: string | null;
    adaptive_operation_id: string | null;
    seasonal_work: ChoreCompletion['seasonalWork'] | null;
  }>(
    `SELECT rowid AS sequence, chore_id, outcome, schedule_entry_id, scheduled_date,
     scheduled_window_start, completed_at, previous_chore_state_json, adaptive_operation_id, seasonal_work
     FROM chore_completions WHERE id = ?`, completionId,
  );
  if (!completion || completion.outcome !== 'completed') return false;
  if (completion.schedule_entry_id?.startsWith('chore-history-')) {
    await database.runAsync("UPDATE chore_completions SET outcome='incomplete' WHERE id=?", completionId);
    return true;
  }
  if (completion.adaptive_operation_id && completion.seasonal_work) {
    const context = await readPersonalAdaptiveContextInside(database, { householdId: LOCAL_HOUSEHOLD_ID, memberId: LOCAL_MEMBER_ID,
      now: new Date(), timeZone: getDeviceTimeZone(), today });
    const chore = context?.chores.find(chore => chore.id === completion.chore_id && chore.personalSchedulingKind === 'seasonal');
    if (!context || !chore) throw new Error('取り消す季節家事の保存先を確認してください。');
    const result = await applyPersonalSeasonalInside(database, seasonalContext(context, chore), { operationId: createId('seasonal-undo'),
      type: 'undo', recordedAt: context.now, completionId, targetOperationId: completion.adaptive_operation_id });
    if (result.kind !== 'applied') return false;
    await database.runAsync("UPDATE chore_completions SET outcome='incomplete',completed_by_member_id=NULL,source=? WHERE id=?", source, completionId);
    if (source !== 'googleTasks' && completion.schedule_entry_id) await markPendingGoogleStatus(database, completion.schedule_entry_id, 'needsAction');
    const remaining = await database.getFirstAsync<{ date: LocalDate | null }>("SELECT MAX(completed_local_date) AS date FROM chore_completions WHERE chore_id=? AND outcome='completed'", chore.id);
    await restoreChoreState(database, chore.id, { choreId: chore.id, lastCompletedDate: remaining?.date ?? undefined,
      lastCompletedEstimated: false, initialPending: !remaining?.date });
    await saveSeasonalChoreCacheInside(database, chore.id, personalSeasonalEntries(chore, await readPersonalSeasonalInside(database, chore.id), context.today, context.assignedMemberIds(chore.id)));
    await invalidateWidgetCompletionGeneration(database, completion.schedule_entry_id);
    return true;
  }
  if (completion.adaptive_operation_id) {
    const context = await readPersonalAdaptiveContextInside(database, { householdId: LOCAL_HOUSEHOLD_ID, memberId: LOCAL_MEMBER_ID,
      now: new Date(), timeZone: getDeviceTimeZone(), today });
    if (!context) throw new Error('取り消す個人家事の保存先を確認してください。');
    context.fixedLoads = context.fixedLoads.filter(load => load.roundId !== completion.schedule_entry_id);
    const result = await applyPersonalAdaptiveInside(database, context, completion.chore_id, { operationId: createId('adaptive-undo'),
      type: 'undo', recordedAt: context.now, completionId, targetOperationId: completion.adaptive_operation_id });
    if (result.kind !== 'applied') return false;
    await database.runAsync("UPDATE chore_completions SET outcome='incomplete',completed_by_member_id=NULL,source=? WHERE id=?", source, completionId);
    if (source !== 'googleTasks' && completion.schedule_entry_id) await markPendingGoogleStatus(database, completion.schedule_entry_id, 'needsAction');
    const view = (await readAdaptivePersonalInside(database, completion.chore_id))!;
    const date = view.state.lastPlanCompletion?.date ?? view.state.policy.planningAnchorDate;
    const original = completion.previous_chore_state_json ? JSON.parse(completion.previous_chore_state_json) as ChoreState | null : null;
    await restoreChoreState(database, completion.chore_id, { choreId: completion.chore_id, lastCompletedDate: date,
      lastCompletedEstimated: Boolean(!view.state.lastPlanCompletion && original?.lastCompletedDate === date && original?.lastCompletedEstimated),
      initialPending: !date, ...(date ? {} : { initialScheduledDate: view.plan?.recommendedDate, unknownReason: 'unknown' }) });
    await saveAdaptiveChoreCacheInside(database, context, completion.chore_id);
    await invalidateWidgetCompletionGeneration(database, completion.schedule_entry_id);
    return true;
  }
  await seedCompletionJournalInside(database, completion.chore_id, getDeviceTimeZone());
  const actionHistory = await readCompletionJournalInside(database, completion.chore_id);
  const targetAction = actionHistory.find(row => row.completion_id === completionId);
  if (!targetAction) throw new Error('完了操作の記録を確認できません。');
  await appendCompletionUndoInside(database, createId('completion-action'), targetAction, completion.chore_id,
    getDeviceTimeZone(), new Date().toISOString(), source);

  await database.runAsync(
    `UPDATE chore_completions SET outcome = 'incomplete',
     completed_by_member_id = NULL, source = ?
     WHERE id = ?`,
    source, completionId,
  );
  if (source !== 'googleTasks' && completion.schedule_entry_id) {
    await markPendingGoogleStatus(database, completion.schedule_entry_id, 'needsAction');
  }
  const completionDate = actionCycleDate(targetAction);
  const wasCheckedEarly = completionWasRecordedBeforeWindow({ completedAt: targetAction.completed_at,
    completedLocalDate: targetAction.completed_local_date, scheduledDate: targetAction.scheduled_date ?? undefined,
    scheduledWindowStart: targetAction.scheduled_window_start ?? undefined });
  if (wasCheckedEarly && completionDate > today) {
    await invalidateWidgetCompletionGeneration(database, completion.schedule_entry_id);
    return true;
  }
  const datedHistory = actionHistory.map(row => ({ ...row,
    outcome: row.completion_id === completionId ? 'incomplete' as const : row.outcome, cycleDate: actionCycleDate(row) }));
  const heads = new Map<string, typeof datedHistory[number]>();
  for (const row of datedHistory) if (!heads.has(row.completion_id)) heads.set(row.completion_id, row);
  const latestRemaining = [...heads.values()]
    .filter((row) => row.outcome === 'completed' && (row.cycleDate <= today || !completionWasRecordedBeforeWindow({
      completedAt: row.completed_at, completedLocalDate: row.completed_local_date,
      scheduledDate: row.scheduled_date ?? undefined, scheduledWindowStart: row.scheduled_window_start ?? undefined })))
    .sort((left, right) => right.cycleDate.localeCompare(left.cycleDate))[0];
  if (targetAction.previous_chore_state_json !== null) {
    let previousState = previousCompletionState(targetAction, actionHistory, heads, datedHistory);
    const remainingDate = latestRemaining?.cycleDate;
    if (remainingDate && (!previousState?.lastCompletedDate || remainingDate >= previousState.lastCompletedDate)) {
      previousState = { choreId: completion.chore_id, lastCompletedDate: remainingDate, lastCompletedEstimated: false, initialPending: false };
    }
    await restoreChoreState(database, completion.chore_id, previousState);
  } else if (latestRemaining) {
    await restoreChoreState(database, completion.chore_id, {
      choreId: completion.chore_id,
      lastCompletedDate: latestRemaining.cycleDate,
      lastCompletedEstimated: false,
      initialPending: false,
    });
  } else {
    await restoreLegacyChoreState(database, completion.chore_id, completion.schedule_entry_id, completion.scheduled_date);
  }
  await invalidateWidgetCompletionGeneration(database, completion.schedule_entry_id);
  return true;
}

async function restoreChoreState(database: SQLiteDatabase, choreId: EntityId, state: ChoreState | null): Promise<void> {
  if (!state) {
    await database.runAsync('DELETE FROM chore_state WHERE chore_id = ?', choreId);
    return;
  }
  await database.runAsync(
    `INSERT INTO chore_state
     (chore_id, last_completed_date, last_completed_estimated, initial_pending, initial_scheduled_date, unknown_reason)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(chore_id) DO UPDATE SET last_completed_date = excluded.last_completed_date,
     last_completed_estimated = excluded.last_completed_estimated, initial_pending = excluded.initial_pending,
     initial_scheduled_date = excluded.initial_scheduled_date, unknown_reason = excluded.unknown_reason`,
    choreId, state.lastCompletedDate ?? null, state.lastCompletedEstimated ? 1 : 0,
    state.initialPending ? 1 : 0, state.initialScheduledDate ?? null, state.unknownReason ?? null,
  );
}


async function restoreLegacyChoreState(
  database: SQLiteDatabase,
  choreId: EntityId,
  scheduleEntryId: string | null,
  scheduledDate: string | null,
): Promise<void> {
  if (scheduleEntryId?.endsWith(':initial')) {
    await restoreChoreState(database, choreId, {
      choreId,
      lastCompletedEstimated: false,
      initialPending: true,
      initialScheduledDate: (scheduledDate ?? undefined) as LocalDate | undefined,
    });
    return;
  }

  const cycleBaseDate = scheduleEntryId?.match(/:(\d{4}-\d{2}-\d{2})$/)?.[1] as LocalDate | undefined;
  if (cycleBaseDate) {
    const config = await database.getFirstAsync<{ definition_json: string; frequency_mode: FrequencyMode }>(
      `SELECT d.definition_json, s.frequency_mode FROM chore_definitions d
       JOIN household_settings s ON s.household_id = ? WHERE d.id = ?`,
      LOCAL_HOUSEHOLD_ID, choreId,
    );
    if (config) {
      const chore = JSON.parse(config.definition_json) as ChoreDefinition;
      const cycleDays = chore.userIntervalDays
        ?? chore.recommendedCycleDays
        ?? chore.manufacturerRecommendedIntervalDays
        ?? chore.frequencyDaysByMode[config.frequency_mode];
      if (cycleDays !== undefined && Number.isInteger(cycleDays) && cycleDays > 0) {
        await restoreChoreState(database, choreId, {
          choreId,
          lastCompletedDate: addDays(cycleBaseDate, -cycleDays),
          lastCompletedEstimated: false,
          initialPending: false,
        });
        return;
      }
    }
  }

  await restoreChoreState(database, choreId, {
    choreId,
    lastCompletedEstimated: false,
    initialPending: true,
    initialScheduledDate: (scheduledDate ?? undefined) as LocalDate | undefined,
  });
}

async function recordIncompleteChoreImpl(
  database: SQLiteDatabase,
  entry: ChoreScheduleEntry,
  memberId?: EntityId,
): Promise<boolean> {
  if (!await isActiveChoreEntry(database, entry)) return false;
  let recorded = false;
  const recordedAt = new Date().toISOString();
  await withAdaptiveOwnerTransaction(database, async () => {
    const existing = await database.getFirstAsync<{ id: string; outcome: ChoreCompletion['outcome'] }>(
      'SELECT id, outcome FROM chore_completions WHERE schedule_entry_id = ?', entry.id,
    );
    if (existing?.outcome === 'completed') return;
    if (existing) {
      await database.runAsync(
        `UPDATE chore_completions SET outcome = 'incomplete', completed_at = ?,
         completed_by_member_id = ?, source = 'inApp', scheduled_date = ?,
         scheduled_window_start = ?, scheduled_window_end = ? WHERE id = ?`,
        recordedAt, memberId ?? null, entry.suggestedDate, entry.windowStart, entry.windowEnd, existing.id,
      );
    } else {
      await database.runAsync(
        `INSERT INTO chore_completions
         (id, household_id, chore_id, completed_at, completed_by_member_id, source, schedule_entry_id,
          scheduled_date, scheduled_window_start, scheduled_window_end, outcome)
         VALUES (?, ?, ?, ?, ?, 'inApp', ?, ?, ?, ?, 'incomplete')`,
        createId('completion'), entry.householdId, entry.choreId, recordedAt, memberId ?? null,
        entry.id, entry.suggestedDate, entry.windowStart, entry.windowEnd,
      );
    }
    recorded = true;
    await markPendingGoogleStatus(database, entry.id, 'needsAction');
  });
  return recorded;
}

async function setChoreAssignmentsImpl(
  database: SQLiteDatabase,
  choreId: EntityId,
  memberIds: readonly EntityId[],
): Promise<void> {
  await withAdaptiveOwnerTransaction(database, async () => {
    await database.runAsync('DELETE FROM chore_assignments WHERE chore_id = ?', choreId);
    for (const memberId of new Set(memberIds)) {
      await database.runAsync(
        'INSERT OR IGNORE INTO chore_assignments (chore_id, member_id) VALUES (?, ?)', choreId, memberId,
      );
    }
  });
}

async function addHouseholdMemberImpl(database: SQLiteDatabase, displayName: string): Promise<EntityId> {
  const normalized = displayName.trim();
  if (!normalized) throw new Error('メンバー名を入力してください');
  const id = createId('member');
  await database.runAsync(
    'INSERT INTO household_members (id, household_id, display_name) VALUES (?, ?, ?)',
    id, LOCAL_HOUSEHOLD_ID, normalized,
  );
  return id;
}

async function replaceChoreDependenciesImpl(
  database: SQLiteDatabase,
  successorChoreId: EntityId,
  predecessorChoreIds: readonly EntityId[],
): Promise<void> {
  const existing = await database.getAllAsync<DependencyRow>(
    'SELECT id, predecessor_chore_id, successor_chore_id, policy_json FROM chore_dependencies WHERE household_id = ?',
    LOCAL_HOUSEHOLD_ID,
  );
  const dependencies: ChoreDependency[] = existing.map((row) => ({
    id: row.id,
    predecessorChoreId: row.predecessor_chore_id,
    successorChoreId: row.successor_chore_id,
  }));
  const nextIds = [...new Set(predecessorChoreIds)];
  const previousIds = dependencies.filter(item => item.successorChoreId === successorChoreId).map(item => item.predecessorChoreId);
  if (nextIds.length === previousIds.length && nextIds.every(id => previousIds.includes(id))) return;
  const retained = dependencies.filter((item) => item.successorChoreId !== successorChoreId);
  const proposed = [...retained];
  for (const predecessorId of nextIds) {
    if (wouldCreateDependencyCycle(proposed, predecessorId, successorChoreId)) {
      throw new Error('家事の依存関係が循環するため保存できません');
    }
    proposed.push({
      id: `proposed-${predecessorId}`,
      predecessorChoreId: predecessorId,
      successorChoreId,
    });
  }

  await withAdaptiveOwnerTransaction(database, async () => {
    await database.runAsync(
      'DELETE FROM chore_dependencies WHERE household_id = ? AND successor_chore_id = ?',
      LOCAL_HOUSEHOLD_ID, successorChoreId,
    );
    for (const predecessorId of nextIds) {
      await database.runAsync(
        `INSERT INTO chore_dependencies (id, household_id, predecessor_chore_id, successor_chore_id)
         VALUES (?, ?, ?, ?)`,
        createId('dependency'), LOCAL_HOUSEHOLD_ID, predecessorId, successorChoreId,
      );
    }
    // These are generated first dates, never a user's explicit Calendar designation.
    // Re-evaluate only the changed successor and its descendants; completed anchors and unrelated first dates stay stable.
    const affected = new Set([successorChoreId]); const pending = [successorChoreId];
    for (let index = 0; index < pending.length; index++) {
      for (const edge of proposed) if (edge.predecessorChoreId === pending[index] && !affected.has(edge.successorChoreId)) {
        affected.add(edge.successorChoreId); pending.push(edge.successorChoreId);
      }
    }
    for (const id of affected) {
      const reset = await database.runAsync(`UPDATE chore_state SET initial_scheduled_date=NULL WHERE chore_id=? AND initial_pending=1
        AND initial_scheduled_date IS NOT NULL AND chore_id IN (SELECT id FROM chore_definitions WHERE household_id=?)`, id, LOCAL_HOUSEHOLD_ID);
      if (reset.changes) await database.runAsync('DELETE FROM chore_schedule_entries WHERE id=? AND chore_id=? AND household_id=?', `${id}:initial`, id, LOCAL_HOUSEHOLD_ID);
    }
  });
}

async function saveWeeklyWasteScheduleImpl(
  database: SQLiteDatabase,
  schedule: WasteScheduleInput,
  base?: WasteScheduleInput,
): Promise<void> {
  const normalized = normalizeWasteSchedule(schedule);
  if (base) {
    await withAdaptiveOwnerTransaction(database, async () => {
      const id = schedule.id ?? '';
      const row = await database.getFirstAsync<{ label: string; weekdays_json: string; recurrence: WasteRecurrence; anchor_date: LocalDate | null; monthly_day: number | null }>(
        'SELECT label, weekdays_json, recurrence, anchor_date, monthly_day FROM weekly_waste_schedules WHERE id=? AND household_id=?', id, LOCAL_HOUSEHOLD_ID);
      if (!row) throw new Error('ゴミ収集日が見つかりません。');
      const edited = mergeWasteScheduleEdits({ id, label: row.label, collectionWeekdays: JSON.parse(row.weekdays_json), recurrence: row.recurrence,
        ...(row.anchor_date ? { anchorDate: row.anchor_date } : {}), ...(row.monthly_day ? { monthlyDay: row.monthly_day } : {}) }, normalized, base);
      await database.runAsync(`UPDATE weekly_waste_schedules SET label=?, weekdays_json=?, recurrence=?, anchor_date=?, monthly_day=?
        WHERE id=? AND household_id=?`, edited.label, JSON.stringify(edited.collectionWeekdays), edited.recurrence, edited.anchorDate ?? null,
      edited.monthlyDay ?? null, id, LOCAL_HOUSEHOLD_ID);
    });
    return;
  }
  const id = schedule.id ?? createId('waste');
  await database.runAsync(
    `INSERT INTO weekly_waste_schedules (id, household_id, label, weekdays_json, recurrence, anchor_date, monthly_day)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET label = excluded.label, weekdays_json = excluded.weekdays_json,
       recurrence = excluded.recurrence, anchor_date = excluded.anchor_date, monthly_day = excluded.monthly_day
       WHERE weekly_waste_schedules.household_id = excluded.household_id`,
    id, LOCAL_HOUSEHOLD_ID, normalized.label, JSON.stringify(normalized.collectionWeekdays), normalized.recurrence,
    normalized.anchorDate ?? null, normalized.monthlyDay ?? null,
  );
}

async function setWasteOccurrenceHiddenImpl(
  database: SQLiteDatabase,
  scheduleId: EntityId,
  occurrenceDate: LocalDate,
  hidden: boolean,
): Promise<void> {
  parseLocalDate(occurrenceDate);
  if (hidden) {
    await database.runAsync(
      'INSERT OR IGNORE INTO hidden_waste_occurrences (schedule_id, occurrence_date) VALUES (?, ?)',
      scheduleId, occurrenceDate,
    );
  } else {
    await database.runAsync(
      'DELETE FROM hidden_waste_occurrences WHERE schedule_id = ? AND occurrence_date = ?',
      scheduleId, occurrenceDate,
    );
  }
}

export interface WasteDeletionReceipt { token: string; label: string }
async function initializeWasteTrash(database: SQLiteDatabase) {
  if (sharedRepositoryAdapter(database)) throw new Error('個人のゴミ収集日は個人の保存先で操作してください。');
  await database.execAsync('CREATE TABLE IF NOT EXISTS deleted_waste_schedules(token TEXT PRIMARY KEY, household_id TEXT NOT NULL, schedule_id TEXT NOT NULL, label TEXT NOT NULL, value_json TEXT NOT NULL, hidden_json TEXT NOT NULL, deleted_at TEXT NOT NULL)');
}
async function moveWasteScheduleToTrash(database: SQLiteDatabase, row: WasteRow): Promise<WasteDeletionReceipt> {
  await initializeWasteTrash(database);
  const hidden = await database.getAllAsync<{ occurrence_date: LocalDate }>('SELECT occurrence_date FROM hidden_waste_occurrences WHERE schedule_id=?', row.id);
  const token = createId('waste-delete');
  await database.runAsync('INSERT INTO deleted_waste_schedules VALUES(?,?,?,?,?,?,?)', token, LOCAL_HOUSEHOLD_ID, row.id, row.label, JSON.stringify(row), JSON.stringify(hidden.map(item => item.occurrence_date)), new Date().toISOString());
  await database.runAsync('DELETE FROM weekly_waste_schedules WHERE id=? AND household_id=?', row.id, LOCAL_HOUSEHOLD_ID);
  return { token, label: row.label };
}
async function deleteWeeklyWasteScheduleImpl(database: SQLiteDatabase, scheduleId: EntityId): Promise<WasteDeletionReceipt | null> {
  return withAdaptiveOwnerTransaction(database, async () => {
    const row = await database.getFirstAsync<WasteRow>('SELECT * FROM weekly_waste_schedules WHERE id=? AND household_id=?', scheduleId, LOCAL_HOUSEHOLD_ID);
    return row ? moveWasteScheduleToTrash(database, row) : null;
  });
}
async function restoreDeletedWasteScheduleImpl(database: SQLiteDatabase, token: string): Promise<void> {
  await initializeWasteTrash(database);
  await withAdaptiveOwnerTransaction(database, async () => {
    const saved = await database.getFirstAsync<{ schedule_id: string; value_json: string; hidden_json: string }>('SELECT * FROM deleted_waste_schedules WHERE token=? AND household_id=?', token, LOCAL_HOUSEHOLD_ID);
    if (!saved) throw new Error('復元する収集日が見つかりません。');
    if (await database.getFirstAsync('SELECT id FROM weekly_waste_schedules WHERE id=?', saved.schedule_id)) throw new Error('同じ収集日が既にあります。現在の内容を保持しています。');
    const row = JSON.parse(saved.value_json);
    const value = normalizeWasteSchedule({ label: row.label, collectionWeekdays: JSON.parse(row.weekdays_json), recurrence: row.recurrence, ...(row.anchor_date ? { anchorDate: row.anchor_date } : {}), ...(row.monthly_day ? { monthlyDay: row.monthly_day } : {}) });
    if (row.id !== saved.schedule_id || row.household_id !== LOCAL_HOUSEHOLD_ID) throw new Error('復元する保存先が一致しません。');
    await database.runAsync('INSERT INTO weekly_waste_schedules(id,household_id,label,weekdays_json,recurrence,anchor_date,monthly_day) VALUES(?,?,?,?,?,?,?)', saved.schedule_id, LOCAL_HOUSEHOLD_ID, value.label, JSON.stringify(value.collectionWeekdays), value.recurrence, value.anchorDate ?? null, value.monthlyDay ?? null);
    for (const date of JSON.parse(saved.hidden_json)) {
      parseLocalDate(date);
      await database.runAsync('INSERT INTO hidden_waste_occurrences(schedule_id,occurrence_date) VALUES(?,?)', saved.schedule_id, date);
    }
    await database.runAsync('DELETE FROM deleted_waste_schedules WHERE token=? AND household_id=?', token, LOCAL_HOUSEHOLD_ID);
  });
}
async function listDeletedWasteSchedulesImpl(database: SQLiteDatabase): Promise<WasteDeletionReceipt[]> {
  await initializeWasteTrash(database);
  return database.getAllAsync<WasteDeletionReceipt>('SELECT token,label FROM deleted_waste_schedules WHERE household_id=? ORDER BY deleted_at DESC LIMIT 100', LOCAL_HOUSEHOLD_ID);
}

async function loadGoogleSyncStateImpl(
  database: SQLiteDatabase,
  householdId: EntityId = LOCAL_HOUSEHOLD_ID,
): Promise<GoogleSyncState | null> {
  const row = await database.getFirstAsync<{
    household_id: string;
    enabled: number;
    task_list_id: string | null;
    account_subject: string | null;
    connection_active: number;
    last_attempt_at: string | null;
    last_successful_sync_at: string | null;
    status: string;
    retry_count: number;
    next_retry_at: string | null;
    last_error_code: string | null;
    last_error_at: string | null;
    updated_at: string;
  }>(
    `SELECT household_id, enabled, task_list_id, account_subject, connection_active, last_attempt_at, last_successful_sync_at,
     status, retry_count, next_retry_at, last_error_code, last_error_at, updated_at
     FROM google_sync_state WHERE household_id = ?`,
    householdId,
  );
  if (!row) return null;
  return {
    householdId: row.household_id,
    enabled: Boolean(row.enabled),
    ...(!row.connection_active ? { disconnected: true } : {}),
    ...(row.task_list_id ? { taskListId: row.task_list_id } : {}),
    ...(row.account_subject ? { accountSubject: row.account_subject } : {}),
    ...(row.last_attempt_at ? { lastAttemptAt: row.last_attempt_at } : {}),
    ...(row.last_successful_sync_at ? { lastSuccessfulSyncAt: row.last_successful_sync_at } : {}),
    status: normalizeGoogleSyncStatus(row.status),
    retryCount: row.retry_count,
    ...(row.next_retry_at ? { nextRetryAt: row.next_retry_at } : {}),
    ...(row.last_error_code ? { lastErrorCode: row.last_error_code } : {}),
    ...(row.last_error_at ? { lastErrorAt: row.last_error_at } : {}),
    updatedAt: row.updated_at,
  };
}

async function saveGoogleSyncStateImpl(database: SQLiteDatabase, state: GoogleSyncState): Promise<void> {
  if (state.enabled && state.disconnected) throw new Error('Googleと再接続してから同期を有効にしてください。');
  if (state.accountSubject !== undefined && (typeof state.accountSubject !== 'string' || !state.accountSubject || state.accountSubject.length > 512)) {
    throw new GoogleAccountMismatchError();
  }
  const result = await database.runAsync(
    `INSERT INTO google_sync_state
     (household_id, enabled, task_list_id, last_attempt_at, last_successful_sync_at, status,
      retry_count, next_retry_at, last_error_code, last_error_at, updated_at, account_subject, connection_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(household_id) DO UPDATE SET enabled = excluded.enabled,
     task_list_id = excluded.task_list_id, last_attempt_at = excluded.last_attempt_at,
     last_successful_sync_at = excluded.last_successful_sync_at, status = excluded.status,
     retry_count = excluded.retry_count, next_retry_at = excluded.next_retry_at,
     last_error_code = excluded.last_error_code, last_error_at = excluded.last_error_at,
     updated_at = excluded.updated_at, connection_active = excluded.connection_active,
     account_subject = COALESCE(google_sync_state.account_subject, excluded.account_subject)
     WHERE excluded.account_subject IS NULL OR google_sync_state.account_subject IS NULL
       OR google_sync_state.account_subject = excluded.account_subject`,
    state.householdId,
    state.enabled ? 1 : 0,
    state.taskListId ?? null,
    state.lastAttemptAt ?? null,
    state.lastSuccessfulSyncAt ?? null,
    state.status,
    state.retryCount,
    state.nextRetryAt ?? null,
    state.lastErrorCode ?? null,
    state.lastErrorAt ?? null,
    state.updatedAt,
    state.accountSubject ?? null,
    state.disconnected ? 0 : 1,
  );
  if (state.accountSubject && result.changes === 0) throw new GoogleAccountMismatchError();
}

async function bindGoogleSyncAccountImpl(database: SQLiteDatabase, subject: string, householdId = LOCAL_HOUSEHOLD_ID): Promise<void> {
  if (typeof subject !== 'string' || !subject || subject.length > 512) throw new GoogleAccountMismatchError();
  const current = await loadGoogleSyncStateImpl(database, householdId);
  await saveGoogleSyncStateImpl(database, { ...(current ?? { householdId, enabled: false, status: 'idle', retryCount: 0,
    updatedAt: new Date().toISOString() }), accountSubject: subject });
}

async function listEntriesForGoogleSyncImpl(
  database: SQLiteDatabase,
  today: LocalDate,
  householdId: EntityId = LOCAL_HOUSEHOLD_ID,
): Promise<GoogleSyncEntry[]> {
  const rows = await database.getAllAsync<{
    entry_json: string;
    definition_json: string;
    completed_at: string | null;
    outcome: string | null;
  }>(
    `SELECT s.entry_json, d.definition_json, c.outcome,
       CASE WHEN c.outcome = 'completed' THEN c.completed_at END AS completed_at
     FROM chore_schedule_entries s
     JOIN chore_definitions d ON d.id = s.chore_id
     LEFT JOIN chore_completions c ON c.schedule_entry_id = s.id
     WHERE s.household_id = ? AND d.enabled = 1`,
    householdId,
  );
  const entries = rows.flatMap((row) => {
    const entry = parseJson<ChoreScheduleEntry | null>(row.entry_json, null);
    const chore = parseJson<ChoreDefinition | null>(row.definition_json, null);
    if (!entry || !chore || entry.status === 'initialPending' && (!usesPersonalAdaptivePlanner(chore) || !entry.id.startsWith('personal-round.'))) return [];
    if (entry.suggestedDate < today && entry.status !== 'overdue' && !row.completed_at) return [];
    return [{ entry, choreName: choreOccurrenceName(chore.name, entry.seasonalWork), ...(row.completed_at ? { completedAt: row.completed_at } : {}),
      ...(row.outcome === 'incomplete' ? { locallyIncomplete: true } : {}) }];
  });

  // Completed occurrences can disappear when the planner regenerates its schedule.
  // Keep linked completion records in the sync input so app-side completion reaches
  // Google before obsolete-link cleanup can remove the mapping.
  const linkedCompletions = await database.getAllAsync<{
    schedule_entry_id: string;
    household_id: string;
    chore_id: string;
    chore_name: string;
    completed_at: string;
    outcome: string;
    scheduled_date: string | null;
    scheduled_window_start: string | null;
    scheduled_window_end: string | null;
    seasonal_work: ChoreCompletion['seasonalWork'] | null;
  }>(
    `SELECT c.schedule_entry_id, c.household_id, c.chore_id, d.name AS chore_name,
       c.completed_at, c.outcome, c.scheduled_date, c.scheduled_window_start, c.scheduled_window_end, c.seasonal_work
     FROM chore_completions c
     JOIN google_task_links l ON l.schedule_entry_id = c.schedule_entry_id
     JOIN chore_definitions d ON d.id = c.chore_id
     WHERE c.household_id = ? AND (c.outcome = 'completed' OR l.pending_status = 'needsAction'
       OR (c.outcome = 'incomplete' AND (l.last_synced_status IS NULL OR l.last_synced_status = 'completed')))
       AND c.schedule_entry_id IS NOT NULL
     GROUP BY c.schedule_entry_id
     ORDER BY MAX(c.completed_at) DESC`,
    householdId,
  );
  const knownEntryIds = new Set(entries.map(({ entry }) => entry.id));
  for (const row of linkedCompletions) {
    if (knownEntryIds.has(row.schedule_entry_id)) continue;
    const scheduledDate = (row.scheduled_date ?? localDateFromDate(new Date(row.completed_at))) as LocalDate;
    const entry: ChoreScheduleEntry = {
      id: row.schedule_entry_id,
      householdId: row.household_id,
      choreId: row.chore_id,
      cycleBaseDate: scheduledDate,
      windowStart: (row.scheduled_window_start ?? scheduledDate) as LocalDate,
      windowEnd: (row.scheduled_window_end ?? scheduledDate) as LocalDate,
      suggestedDate: scheduledDate,
      status: 'scheduled',
      assignedMemberIds: [],
      ...(row.seasonal_work ? { seasonalWork: row.seasonal_work } : {}),
    };
    entries.push({ entry, choreName: choreOccurrenceName(row.chore_name, row.seasonal_work ?? undefined),
      ...(row.outcome === 'completed' ? { completedAt: row.completed_at } : { locallyIncomplete: true }) });
  }
  return entries;
}

async function listGoogleTaskLinksImpl(
  database: SQLiteDatabase,
  householdId: EntityId = LOCAL_HOUSEHOLD_ID,
): Promise<GoogleTaskLink[]> {
  const rows = await database.getAllAsync<{
    schedule_entry_id: string;
    household_id: string;
    chore_id: string;
    google_task_list_id: string;
    google_task_id: string;
    last_synced_title: string | null;
    last_synced_due_date: string | null;
    last_synced_status: GoogleTaskStatus | null;
    pending_status: GoogleTaskStatus | null;
    pending_status_revision: string | null;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT schedule_entry_id, household_id, chore_id, google_task_list_id, google_task_id,
     last_synced_title, last_synced_due_date, last_synced_status, pending_status, pending_status_revision, created_at, updated_at
     FROM google_task_links WHERE household_id = ?`,
    householdId,
  );
  return rows.map((row) => ({
    scheduleEntryId: row.schedule_entry_id,
    householdId: row.household_id,
    choreId: row.chore_id,
    googleTaskListId: row.google_task_list_id,
    googleTaskId: row.google_task_id,
    ...(row.last_synced_title ? { lastSyncedTitle: row.last_synced_title } : {}),
    ...(row.last_synced_due_date ? { lastSyncedDueDate: row.last_synced_due_date as LocalDate } : {}),
    ...(row.last_synced_status ? { lastSyncedStatus: row.last_synced_status } : {}),
    ...(row.pending_status ? { pendingStatus: row.pending_status } : {}),
    ...(row.pending_status_revision ? { pendingStatusRevision: row.pending_status_revision } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

async function upsertGoogleTaskLinkImpl(database: SQLiteDatabase, link: GoogleTaskLink): Promise<void> {
  await database.runAsync(
    `INSERT INTO google_task_links
     (schedule_entry_id, household_id, chore_id, google_task_list_id, google_task_id,
      last_synced_title, last_synced_due_date, created_at, updated_at, last_synced_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(schedule_entry_id) DO UPDATE SET household_id = excluded.household_id,
     chore_id = excluded.chore_id, google_task_list_id = excluded.google_task_list_id,
     google_task_id = excluded.google_task_id, last_synced_title = excluded.last_synced_title,
     last_synced_due_date = excluded.last_synced_due_date, updated_at = excluded.updated_at,
     last_synced_status = CASE WHEN google_task_links.google_task_id = excluded.google_task_id
       AND google_task_links.google_task_list_id = excluded.google_task_list_id
       THEN google_task_links.last_synced_status ELSE NULL END`,
    link.scheduleEntryId,
    link.householdId,
    link.choreId,
    link.googleTaskListId,
    link.googleTaskId,
    link.lastSyncedTitle ?? null,
    link.lastSyncedDueDate ?? null,
    link.createdAt,
    link.updatedAt,
    link.lastSyncedStatus ?? null,
  );
}

async function acknowledgeGoogleTaskStatusImpl(database: SQLiteDatabase, link: GoogleTaskLink, status: GoogleTaskStatus): Promise<void> {
  await database.runAsync(
    `UPDATE google_task_links SET last_synced_status = ?,
     pending_status = CASE WHEN COALESCE(pending_status_revision, '') = ? THEN NULL ELSE pending_status END,
     pending_status_revision = CASE WHEN COALESCE(pending_status_revision, '') = ? THEN NULL ELSE pending_status_revision END
     WHERE schedule_entry_id = ? AND google_task_list_id = ? AND google_task_id = ?`,
    status, link.pendingStatusRevision ?? '', link.pendingStatusRevision ?? '',
    link.scheduleEntryId, link.googleTaskListId, link.googleTaskId,
  );
}

async function deleteGoogleTaskLinkImpl(database: SQLiteDatabase, scheduleEntryId: EntityId): Promise<void> {
  await database.runAsync('DELETE FROM google_task_links WHERE schedule_entry_id = ?', scheduleEntryId);
}

function normalizeGoogleSyncStatus(status: string): GoogleSyncStatus {
  return status === 'syncing' || status === 'retryPending' || status === 'authRequired' || status === 'error'
    ? status
    : 'idle';
}

function createId(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 9);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

async function loadCalendarAvailabilityStateImpl(
  database: SQLiteDatabase, householdId = LOCAL_HOUSEHOLD_ID,
): Promise<CalendarAvailabilityState | null> {
  const row = await database.getFirstAsync<{
    household_id: string; enabled: number; status: CalendarAvailabilityState['status']; retry_count: number;
    last_attempt_at: string | null; last_successful_sync_at: string | null; next_retry_at: string | null;
    last_error_code: string | null; updated_at: string;
  }>('SELECT * FROM calendar_availability_state WHERE household_id = ?', householdId);
  return row ? { householdId: row.household_id, enabled: Boolean(row.enabled), status: row.status,
    retryCount: row.retry_count, lastAttemptAt: row.last_attempt_at ?? undefined,
    lastSuccessfulSyncAt: row.last_successful_sync_at ?? undefined, nextRetryAt: row.next_retry_at ?? undefined,
    lastErrorCode: row.last_error_code ?? undefined, updatedAt: row.updated_at } : null;
}

async function saveCalendarAvailabilityStateImpl(database: SQLiteDatabase, state: CalendarAvailabilityState): Promise<void> {
  await database.runAsync(
    `INSERT INTO calendar_availability_state
     (household_id, enabled, status, retry_count, last_attempt_at, last_successful_sync_at, next_retry_at, last_error_code, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(household_id) DO UPDATE SET enabled=excluded.enabled, status=excluded.status,
     retry_count=excluded.retry_count, last_attempt_at=excluded.last_attempt_at,
     last_successful_sync_at=excluded.last_successful_sync_at, next_retry_at=excluded.next_retry_at,
     last_error_code=excluded.last_error_code, updated_at=excluded.updated_at`,
    state.householdId, state.enabled ? 1 : 0, state.status, state.retryCount, state.lastAttemptAt ?? null,
    state.lastSuccessfulSyncAt ?? null, state.nextRetryAt ?? null, state.lastErrorCode ?? null, state.updatedAt,
  );
}

async function setCalendarAvailabilityEnabledInside(database: SQLiteDatabase, enabled: boolean, now: Date): Promise<void> {
  const previous = await loadCalendarAvailabilityStateImpl(database);
  await saveCalendarAvailabilityStateImpl(database, {
    ...previous, householdId: LOCAL_HOUSEHOLD_ID, enabled, status: 'idle', retryCount: 0,
    nextRetryAt: undefined, lastErrorCode: undefined, updatedAt: now.toISOString(),
  });
  if (!enabled) await database.runAsync('DELETE FROM calendar_availability_days WHERE household_id = ?', LOCAL_HOUSEHOLD_ID);
}

async function setCalendarAvailabilityEnabledImpl(database: SQLiteDatabase, enabled: boolean, now = new Date()): Promise<void> {
  await withAdaptiveOwnerTransaction(database, () => setCalendarAvailabilityEnabledInside(database, enabled, now));
}

function disconnectPersonalGoogleTaskStateImpl(database: SQLiteDatabase, accountSubject: GoogleSyncState['accountSubject'], now = new Date()) {
  if (sharedRepositoryAdapter(database)) throw new Error('共有家事の同期設定を使用してください。');
  return withAdaptiveOwnerTransaction(database, async () => {
    const previous = await loadGoogleSyncStateImpl(database, LOCAL_HOUSEHOLD_ID);
    if (!previous || previous.accountSubject !== accountSubject) throw new GoogleAccountMismatchError();
    const next: GoogleSyncState = { ...previous, enabled: false, disconnected: true, status: 'idle', retryCount: 0,
      nextRetryAt: undefined, lastErrorCode: undefined, lastErrorAt: undefined, updatedAt: now.toISOString() };
    await saveGoogleSyncStateImpl(database, next);
    await setCalendarAvailabilityEnabledInside(database, false, now);
    return next;
  });
}

async function listCalendarAvailabilityDaysImpl(database: SQLiteDatabase, householdId = LOCAL_HOUSEHOLD_ID): Promise<CalendarAvailabilityDay[]> {
  const rows = await database.getAllAsync<{ local_date: LocalDate; busy_minutes: number; time_zone: string; fetched_at: string }>(
    'SELECT local_date, busy_minutes, time_zone, fetched_at FROM calendar_availability_days WHERE household_id = ? ORDER BY local_date', householdId,
  );
  return rows.map((row) => ({ localDate: row.local_date, busyMinutes: row.busy_minutes, timeZone: row.time_zone, fetchedAt: row.fetched_at }));
}

async function getFreshCalendarAvailabilityDaysImpl(database: SQLiteDatabase, now = new Date(), timeZone = getDeviceTimeZone()) {
  const state = await loadCalendarAvailabilityStateImpl(database);
  if (!state?.enabled) return undefined;
  return freshCalendarAvailability(state, await listCalendarAvailabilityDaysImpl(database), now, timeZone);
}

async function readCalendarPlanningSignaturesImpl(database: SQLiteDatabase, now = new Date(), deviceTimeZone = getDeviceTimeZone(),
  deviceToday = localDateFromDate(now)) {
  const { today, timeZone } = await adaptiveOwnerCalendarClock(database, now, { today: deviceToday, timeZone: deviceTimeZone });
  const row = await database.getFirstAsync<{ planner_calendar_signature: string | null }>(
    'SELECT planner_calendar_signature FROM household_settings WHERE household_id = ?', LOCAL_HOUSEHOLD_ID,
  );
  const { combined } = await plannerCalendarAvailability(database, today, now, timeZone);
  return { current: calendarAvailabilitySignature(combined), applied: row?.planner_calendar_signature ?? null };
}

/** The freshness check and planner must hash identical optional sources and coverage. */
async function plannerCalendarAvailability(database: SQLiteDatabase, today: LocalDate, now: Date, timeZone: string) {
  const { from, through } = plannerGenerationRange(today);
  const [google, calendar] = await Promise.all([
    getFreshCalendarAvailabilityDaysImpl(database, now, timeZone).catch(() => undefined),
    readScopedCalendarEventRows(database, { from, through }).catch(() => undefined),
  ]);
  let local;
  try { if (calendar) local = localCalendarAvailability(calendar.rows.events, calendar.rows.exceptions, from, through, timeZone); }
  catch { /* An unreadable optional calendar cannot block the ordinary planner. */ }
  return { google, combined: combineCalendarAvailability(google, local), localCalendar: calendar?.localOnly ? { from, through, timeZone, rows: calendar.rows } : undefined };
}

async function hasFreshCalendarCoverageImpl(database: SQLiteDatabase, range: CalendarQueryRange, now = new Date()): Promise<boolean> {
  const available = await getFreshCalendarAvailabilityDaysImpl(database, now, range.timeZone);
  for (let date = range.from; date <= range.through; date = addDays(date, 1)) {
    if (!available?.[date]) return false;
  }
  return true;
}

async function replaceCalendarAvailabilityRows(
  database: SQLiteDatabase, days: readonly CalendarAvailabilityDay[], householdId: string,
): Promise<void> {
  if (!days.length) throw new Error('Calendar coverage must include every queried day');
  const first = days[0];
  for (const [index, day] of days.entries()) {
    if (day.localDate !== addDays(first.localDate, index) || day.timeZone !== first.timeZone || day.fetchedAt !== first.fetchedAt
      || !Number.isInteger(day.busyMinutes) || day.busyMinutes < 0 || !parseGoogleCompletedAt(day.fetchedAt)) {
      throw new Error('Invalid calendar aggregate coverage');
    }
  }
  await database.runAsync('DELETE FROM calendar_availability_days WHERE household_id = ?', householdId);
  for (let offset = 0; offset < days.length; offset += 100) {
    const chunk = days.slice(offset, offset + 100);
    await database.runAsync(
      `INSERT INTO calendar_availability_days (household_id, local_date, busy_minutes, time_zone, fetched_at) VALUES ${chunk.map(() => '(?,?,?,?,?)').join(',')}`,
      ...chunk.flatMap(day => [householdId, day.localDate, day.busyMinutes, day.timeZone, day.fetchedAt]),
    );
  }
}

async function replaceCalendarAvailabilityDaysImpl(
  database: SQLiteDatabase, days: readonly CalendarAvailabilityDay[], householdId = LOCAL_HOUSEHOLD_ID,
): Promise<void> {
  await withAdaptiveOwnerTransaction(database, () => replaceCalendarAvailabilityRows(database, days, householdId));
}

async function commitCalendarAvailabilitySuccessImpl(
  database: SQLiteDatabase, days: readonly CalendarAvailabilityDay[], state: CalendarAvailabilityState,
): Promise<void> {
  await withAdaptiveOwnerTransaction(database, async () => {
    await replaceCalendarAvailabilityRows(database, days, state.householdId);
    await saveCalendarAvailabilityStateImpl(database, state);
  });
}

export const loadCalendarAvailabilityState = serializeDatabaseOperation(loadCalendarAvailabilityStateImpl);
export const saveCalendarAvailabilityState = serializeDatabaseOperation(saveCalendarAvailabilityStateImpl);
export const setCalendarAvailabilityEnabled = serializePlannerOperation(setCalendarAvailabilityEnabledImpl, 'setCalendarAvailabilityEnabled');
export const disconnectPersonalGoogleTaskState = serializePlannerOperation(disconnectPersonalGoogleTaskStateImpl);
export const listCalendarAvailabilityDays = serializeDatabaseOperation(listCalendarAvailabilityDaysImpl);
export const getFreshCalendarAvailabilityDays = serializeDatabaseOperation(getFreshCalendarAvailabilityDaysImpl);
export const readCalendarPlanningClock = serializeDatabaseOperation(adaptiveOwnerCalendarClock);
export const readCalendarPlanningSignatures = serializeDatabaseOperation(readCalendarPlanningSignaturesImpl);
export const hasFreshCalendarCoverage = serializeDatabaseOperation(hasFreshCalendarCoverageImpl);
export const replaceCalendarAvailabilityDays = serializePlannerOperation(replaceCalendarAvailabilityDaysImpl);
export const commitCalendarAvailabilitySuccess = serializePlannerOperation(commitCalendarAvailabilitySuccessImpl);

// Serialize reads and writes across screens and widget callbacks on this connection.
export const initializeLocalDatabase = serializePlannerOperation(initializeLocalDatabaseImpl);
export const bindGoogleSyncAccount = serializeDatabaseOperation(bindGoogleSyncAccountImpl);
export const ensureLocalHousehold = serializePlannerOperation(ensureLocalHouseholdImpl);
/** Native displays can read the last commit while an unrelated planner write is running. */
function readCommittedPersonalView<T>(database: SQLiteDatabase, read: (connection: SQLiteDatabase) => Promise<T>) {
  return supportsSeparateSqliteConnection(database) && !sharedRepositoryAdapter(database)
    ? withReadOnlySqliteConnection(database, read)
    : withPlannerDatabaseOperation(database, () => read(database));
}
export function loadApplianceCareReviewContext(database: SQLiteDatabase, applianceId: EntityId, viewer: string | null = null) {
  return readCommittedPersonalView(database, connection => loadApplianceCareReviewContextImpl(connection, applianceId, viewer));
}
export const loadPlannerSnapshot = retryOwnerRead(serializePlannerOperation(loadPlannerSnapshotImpl));
/** Cold recovery reads the previously committed plan without recalculating or publishing it. */
export const readSavedPlannerSnapshot = serializeDatabaseOperation(async (database: SQLiteDatabase, now: Date = new Date()) => {
  if (sharedRepositoryAdapter(database)) return null;
  const { today, timeZone } = await adaptiveOwnerClock(database, now, { today: localDateFromDate(now), timeZone: getDeviceTimeZone() });
  const snapshot = await loadPlannerSnapshotOnce(database, today, now, timeZone, true);
  return snapshot.settings.setupCompleted ? snapshot : null;
});
export const completeFirstSetup = serializePlannerOperation(completeFirstSetupImpl, 'completeFirstSetup');
export const updatePlannerSettings = serializePlannerOperation(updatePlannerSettingsImpl, 'updatePlannerSettings');
export const updateCalendarCountDisplay = serializePlannerOperation(updateCalendarCountDisplayImpl);
export const setNotificationsEnabled = serializePlannerOperation(setNotificationsEnabledImpl);
export const setHouseworkNotificationTime = serializePlannerOperation(setHouseworkNotificationTimeImpl);
export const saveWeatherLocation = serializePlannerOperation(saveWeatherLocationImpl);
export const clearWeatherLocation = serializePlannerOperation(clearWeatherLocationImpl);
export const updateChoreDefinition = serializePlannerOperation(updateChoreDefinitionImpl, 'updateChoreDefinition');
export const addPersonalChore = serializePlannerOperation(addPersonalChoreImpl);
export const readPersonalChoreDate = serializeDatabaseOperation(readPersonalChoreDateImpl);
export const movePersonalChoreDate = serializePlannerOperation(movePersonalChoreDateImpl);
export const readPersonalCalendarChore = serializeDatabaseOperation(readPersonalCalendarChoreImpl);
export const registerPersonalCalendarChore = serializePlannerOperation(registerPersonalCalendarChoreImpl);
export const updateChoreSettings = serializeDatabaseOperation(updateChoreSettingsImpl, 'updateChoreSettings');
export const resetAllChoreSchedules = serializeDatabaseOperation(resetAllChoreSchedulesImpl);
export const saveReviewedApplianceCare = serializePlannerOperation(saveReviewedApplianceCareImpl, 'saveReviewedApplianceCare');
export const renamePersonalAppliance = serializeDatabaseOperation(renamePersonalApplianceImpl);
export const setApplianceTaskCycle = serializePlannerOperation(setApplianceTaskCycleImpl);
export const saveReviewedApplianceCycles = serializePlannerOperation(saveReviewedApplianceCyclesImpl);
export const setChoreEnabled = serializePlannerOperation(setChoreEnabledImpl, 'setChoreEnabled');
export const setChoresEnabled = serializePlannerOperation(setChoresEnabledImpl, 'setChoresEnabled');
export const completeChore = serializePlannerOperation(completeChoreImpl, 'completeChore');
export const completeChoreWithReceipt = serializePlannerOperation(completeChoreWithReceiptImpl, 'completeChoreWithReceipt');
export const recordPersonalChore = serializePlannerOperation(recordPersonalChoreImpl);
export const commitWidgetCompletionOperation = serializePlannerOperation(commitWidgetCompletionOperationImpl);
export const undoCompletionReceipt = serializePlannerOperation(undoCompletionReceiptImpl, 'undoCompletionReceipt');
export const mirrorSharedChoreCompletions = serializeDatabaseOperation(mirrorSharedChoreCompletionsImpl);
/** A composed display owns its retry budget across shared and private inputs. */
export const readPersonalPlannerOverlaySnapshotOnce = serializeDatabaseOperation(readPersonalPlannerOverlaySnapshotImpl);
export const readPersonalPlannerOverlaySnapshot = retryOwnerRead(readPersonalPlannerOverlaySnapshotOnce);
export const readPersonalChoreCopySource = serializeDatabaseOperation(readPersonalChoreCopySourceImpl);
export const setPersonalDateTaskCompleted = serializePlannerOperation(setPersonalDateTaskCompletedImpl);
export const setPersonalDateTaskCompletedIntent = serializePlannerOperation((database: SQLiteDatabase, command: PersonalDateTaskCommand,
  intent: PersonalCompletionIntentIdentity, assertAccess: () => void | Promise<void>) => setPersonalDateTaskCompletedImpl(database, command, assertAccess, { ...intent }));
export const importGoogleTaskCompletions = serializePlannerOperation(importGoogleTaskCompletionsImpl, 'importGoogleTaskCompletions');
export const importGoogleTaskChanges = serializePlannerOperation(importGoogleTaskChangesImpl, 'importGoogleTaskChanges');
export function loadPersonalPlacementPreferences(database: SQLiteDatabase) {
  return readCommittedPersonalView(database, loadPersonalPlacementPreferencesImpl);
}
export const savePersonalPlacementPreferences = serializePlannerOperation(savePersonalPlacementPreferencesImpl);
export const undoCompletedChore = serializePlannerOperation(undoCompletedChoreImpl, 'undoCompletedChore');
export const recordIncompleteChore = serializePlannerOperation(recordIncompleteChoreImpl, 'recordIncompleteChore');
export const setChoreAssignments = serializePlannerOperation(setChoreAssignmentsImpl, 'setChoreAssignments');
export const addHouseholdMember = serializePlannerOperation(addHouseholdMemberImpl, 'addHouseholdMember');
export const replaceChoreDependencies = serializePlannerOperation(replaceChoreDependenciesImpl, 'replaceChoreDependencies');
export const readWasteScheduleSettings = serializeDatabaseOperation(readWasteScheduleSettingsImpl);
export const saveWeeklyWasteSchedule = serializePlannerOperation(saveWeeklyWasteScheduleImpl, 'saveWeeklyWasteSchedule');
export const setWasteOccurrenceHidden = serializePlannerOperation(setWasteOccurrenceHiddenImpl, 'setWasteOccurrenceHidden');
export const deleteWeeklyWasteSchedule = serializePlannerOperation(deleteWeeklyWasteScheduleImpl, 'deleteWeeklyWasteSchedule');
export const restoreDeletedWasteSchedule = serializePlannerOperation(restoreDeletedWasteScheduleImpl);
export const listDeletedWasteSchedules = serializeDatabaseOperation(listDeletedWasteSchedulesImpl);
export const loadGoogleSyncState = serializeDatabaseOperation(loadGoogleSyncStateImpl);
export const hasPendingGoogleTaskChanges = serializeDatabaseOperation(hasPendingGoogleTaskChangesImpl);
export const saveGoogleSyncState = serializeDatabaseOperation(saveGoogleSyncStateImpl);
export const listEntriesForGoogleSync = serializeDatabaseOperation(listEntriesForGoogleSyncImpl);
export const listGoogleTaskLinks = serializeDatabaseOperation(listGoogleTaskLinksImpl);
export const upsertGoogleTaskLink = serializeDatabaseOperation(upsertGoogleTaskLinkImpl);
export const acknowledgeGoogleTaskStatus = serializeDatabaseOperation(acknowledgeGoogleTaskStatusImpl);
export const deleteGoogleTaskLink = serializeDatabaseOperation(deleteGoogleTaskLinkImpl);
export const reserveGoogleTaskCreate = serializeDatabaseOperation((database: SQLiteDatabase, identity: GoogleTaskCreateIdentity) =>
  reserveGoogleTaskCreateInside(database, { ...identity, attemptId: createId('google-create'), startedAt: new Date().toISOString() }));
export const rejectGoogleTaskCreate = serializeDatabaseOperation((database: SQLiteDatabase, intent: GoogleTaskCreateIntent) => rejectGoogleTaskCreateInside(database, intent));
export const linkGoogleTaskCreate = serializeDatabaseOperation((database: SQLiteDatabase, identity: GoogleTaskCreateIdentity, taskId: string) => linkGoogleTaskCreateInside(database, identity, taskId));
export const deleteGoogleTaskCreate = serializeDatabaseOperation((database: SQLiteDatabase, identity: GoogleTaskCreateIdentity, taskId: string) => deleteGoogleTaskCreateInside(database, identity, taskId));

const personalTaskReadCaches = new WeakMap<SQLiteDatabase, ReturnType<typeof createGoogleTaskReadCache>>();
export function personalGoogleTaskReadCache(database: SQLiteDatabase) {
  let cache = personalTaskReadCaches.get(database);
  if (!cache) {
    cache = createGoogleTaskReadCache(work => withPlannerDatabaseOperation(database, () => withIsolatedSqliteTransaction(database, work)));
    personalTaskReadCaches.set(database, cache);
  }
  return cache;
}
export function readPersonalGoogleStatusSnapshot(database: SQLiteDatabase, today: LocalDate, householdId = LOCAL_HOUSEHOLD_ID) {
  return withPlannerDatabaseOperation(database, () => withIsolatedSqliteTransaction(database, async tx => {
    const entries = await listEntriesForGoogleSyncImpl(tx, today, householdId);
    const links = await listGoogleTaskLinksImpl(tx, householdId);
    const revisions = new Map(links.filter(link => link.pendingStatusRevision).map(link => [link.scheduleEntryId,link.pendingStatusRevision!]));
    return { entries: entries.map(item => ({ ...item, ...(revisions.has(item.entry.id) ? { localRevision: revisions.get(item.entry.id) } : {}) })),
      links: links.map(link => ({ ...link, ...(revisions.has(link.scheduleEntryId) ? { observedLocalRevision: revisions.get(link.scheduleEntryId) } : {}) })) };
  }));
}
export function personalGoogleTaskCreateJournal(database: SQLiteDatabase) {
  return createGoogleTaskCreateJournal(work => withPlannerDatabaseOperation(database, () => withIsolatedSqliteTransaction(database, work)),
    () => createId('google-create'), () => new Date());
}
