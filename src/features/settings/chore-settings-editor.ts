import type { ChoreDefinition, FrequencyMode } from '../../domain/chores/types';
import type { ChoreSettingsPatch } from '../../domain/chores/settings-patch';
import { parseSettingInteger } from '../../domain/chores/settings-patch.ts';
import { applyPersonalChoreSettingsPatch } from '../../domain/chores/personal-settings-patch.ts';
import { createAutosaveQueue } from './autosave-queue.ts';
import { createDraftNavigation } from './draft-navigation.ts';
import { hasChoreScheduleSettings, registeredChoreCycleDays } from '../../domain/chores/cycle-policy.ts';
import type { PersonalCadenceView } from '../planner/adaptive-cadence';
import { usesPersonalAdaptivePlanner } from '../../domain/chores/personal-catalog.ts';
import { privateChoreHistoryPolicy } from '../../domain/chores/private-cadence-policy.ts';
import { isManualCalendarRecipe } from '../chores/manual-calendar-recipes.ts';

const cycleTextFor = (chore: ChoreDefinition, mode: FrequencyMode) => String(registeredChoreCycleDays(chore, mode) ?? '');
type CycleMode = 'automatic' | 'fixed';
const cycleModeFor = (chore: ChoreDefinition): CycleMode => chore.userIntervalDays !== undefined || chore.recommendedCycleDays !== undefined ? 'fixed' : 'automatic';

/** Document-owned draft and retry queue survive a virtual row being unmounted. */
export function createChoreSettingsEditor(chore: ChoreDefinition, mode: FrequencyMode,
  savePatch: (patch: ChoreSettingsPatch, base: ChoreDefinition) => Promise<void>, current?: PersonalCadenceView) {
  const policy = usesPersonalAdaptivePlanner(chore) ? privateChoreHistoryPolicy(chore, mode) : undefined;
  const canChangeCycleMode = policy?.kind === 'personal' && (policy.initialDays[mode] !== null || policy.learnFromHistory === true)
    && !chore.personalSchedule?.once && chore.personalSchedule?.monthlyDay === undefined;
  let draft = {
    cycleText: current?.mode === mode && !chore.personalSchedule?.monthlyDay ? current.days === null ? '' : String(current.days) : cycleTextFor(chore, mode),
    cycleMode: cycleModeFor(chore),
    radiusText: String(current?.mode === mode ? current.windowRadiusDays : chore.windowRadiusDays), load: chore.load, enabled: chore.enabled,
    holidayPriority: chore.holidayPriority, dryingPreference: chore.laundryDryingPreference ?? 'either', minutesText: String(chore.estimatedMinutes ?? ''),
  };
  let enabledTouched = false; let emptyCyclePending = false; let displayedBase = chore;
  let persistedDraft = { ...draft };
  let revision = 0;
  let persistedRevision = 0;
  const draftRevisions = new Map<keyof typeof draft, number>();
  let resetDraft: { generation: number; revisions: Map<keyof typeof draft, number> } | undefined;
  type PendingPatch = ChoreSettingsPatch & { resetGeneration?: number };
  const queue = createAutosaveQueue<PendingPatch>({ save: async pending => {
    const { resetGeneration, ...patch } = pending; const writingRevision = revision;
    await savePatch(patch, displayedBase);
    displayedBase = applyPersonalChoreSettingsPatch(displayedBase, patch);
    const accepted = {
      ...('cycleDays' in patch || patch.resetSchedule ? { cycleText: cycleTextFor(displayedBase, mode) } : {}),
      ...('cycleDays' in patch || patch.resetSchedule ? { cycleMode: cycleModeFor(displayedBase) } : {}),
      ...('windowRadiusDays' in patch || patch.resetSchedule ? { radiusText: String(displayedBase.windowRadiusDays) } : {}),
      ...('estimatedMinutes' in patch ? { minutesText: String(displayedBase.estimatedMinutes ?? '') } : {}),
      ...('enabled' in patch ? { enabled: displayedBase.enabled } : {}),
      ...('load' in patch || patch.resetSchedule ? { load: displayedBase.load } : {}),
      ...('holidayPriority' in patch || patch.resetSchedule ? { holidayPriority: displayedBase.holidayPriority } : {}),
      ...('laundryDryingPreference' in patch || patch.resetSchedule ? { dryingPreference: displayedBase.laundryDryingPreference ?? 'either' } : {}),
    };
    persistedDraft = { ...persistedDraft, ...accepted };
    for (const field of Object.keys(accepted) as (keyof typeof draft)[]) {
      if (!draftRevisions.has(field)) draft = { ...draft, [field]: persistedDraft[field] };
    }
    if (patch.resetSchedule && resetDraft && resetDraft.generation === resetGeneration) {
      const result = { cycleText: cycleTextFor(displayedBase, mode), cycleMode: cycleModeFor(displayedBase),
        radiusText: String(displayedBase.windowRadiusDays), load: displayedBase.load, holidayPriority: displayedBase.holidayPriority, dryingPreference: displayedBase.laundryDryingPreference ?? 'either' };
      for (const field of Object.keys(result) as (keyof typeof result)[]) {
        if (draftRevisions.get(field) === resetDraft.revisions.get(field)) draft = { ...draft, [field]: result[field] };
      }
      resetDraft = undefined;
    }
    persistedRevision = Math.max(persistedRevision, writingRevision);
  } });
  let state = { draft, status: queue.getSnapshot() };
  const listeners = new Set<() => void>();
  const emit = () => {
    state = { draft, status: queue.getSnapshot() };
    for (const fn of listeners) try { fn(); } catch { /* Keep the save queue independent of rendering. */ }
  };
  queue.subscribe(emit);
  const update = (patch: Partial<typeof draft>) => {
    for (const field of Object.keys(patch) as (keyof typeof draft)[]) draftRevisions.set(field, ++revision);
    draft = { ...draft, ...patch };
    emit();
  };
  const resetCycle = () => {
    emptyCyclePending = false;
    const reset = applyPersonalChoreSettingsPatch(displayedBase, { cycleDays: null });
    const enabledPatch = reset.requiresCycleSelection || (isManualCalendarRecipe(reset) && !hasChoreScheduleSettings(reset))
      ? { enabled: false } : {};
    update({ cycleText: cycleTextFor(reset, mode), cycleMode: cycleModeFor(reset), ...enabledPatch });
    queue.enqueue({ cycleDays: null, ...enabledPatch }, true);
  };
  const minutesValid = () => !chore.customPersonal || parseSettingInteger(draft.minutesText, 1, 1440) !== undefined;
  const flush = async () => {
    if (emptyCyclePending) resetCycle();
    return await queue.flush() && minutesValid();
  };
  const discard = () => {
    queue.discard(); draft = { ...persistedDraft }; emptyCyclePending = false; enabledTouched = false;
    resetDraft = undefined; draftRevisions.clear(); revision = persistedRevision; emit();
  };
  const invalidCycle = () => Boolean(draft.cycleText.trim() && parseSettingInteger(draft.cycleText, 1, Number.MAX_SAFE_INTEGER) === undefined);
  const invalidRadius = () => parseSettingInteger(draft.radiusText, 0, 14) === undefined;
  const invalid = () => invalidCycle() || invalidRadius() || !minutesValid();
  const discardInvalid = () => {
    const restore = (field: keyof typeof draft) => {
      draftRevisions.delete(field);
      draft = { ...draft, [field]: persistedDraft[field] };
    };
    if (invalidCycle()) { restore('cycleText'); restore('cycleMode'); }
    if (invalidRadius()) restore('radiusText');
    if (!minutesValid()) restore('minutesText');
    // Remaining edits are guarded by the queue or emptyCyclePending until committed.
    persistedRevision = revision;
  };
  const navigation = createDraftNavigation({ flush, discard, invalid, discardInvalid,
    failed: () => queue.getSnapshot().phase === 'error', publish: emit });
  return {
    getSnapshot: () => state,
    canReload: () => revision === persistedRevision && !emptyCyclePending && ['idle', 'saved'].includes(queue.getSnapshot().phase) && !invalid(),
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    flush, resetCycle, discard, canChangeCycleMode, navigateAfterSave: navigation.navigateAfterSave, resumeNavigation: navigation.resumeNavigation,
    changeCycleMode(value: CycleMode) {
      if (!canChangeCycleMode || value === draft.cycleMode) return;
      if (value === 'automatic') { resetCycle(); return; }
      // Pin the displayed adopted cadence, never the original recipe default.
      const days = parseSettingInteger(draft.cycleText, 1, Number.MAX_SAFE_INTEGER);
      if (days === undefined) return;
      emptyCyclePending = false; update({ cycleMode: 'fixed' });
      queue.enqueue({ cycleDays: days }, true);
    },
    resetSchedule() {
      const reset = applyPersonalChoreSettingsPatch(displayedBase, { resetSchedule: true });
      const enabledPatch = isManualCalendarRecipe(reset) && !hasChoreScheduleSettings(reset) ? { enabled: false } : {};
      emptyCyclePending = false;
      for (const field of ['cycleDays', 'windowRadiusDays', 'load', 'holidayPriority', 'laundryDryingPreference'] as const) queue.remove(field);
      update({ cycleText: cycleTextFor(reset, mode), cycleMode: cycleModeFor(reset),
        radiusText: String(reset.windowRadiusDays), load: reset.load, holidayPriority: reset.holidayPriority,
        dryingPreference: reset.laundryDryingPreference ?? 'either', ...enabledPatch });
      resetDraft = { generation: ++revision, revisions: new Map(draftRevisions) };
      queue.enqueue({ resetSchedule: true, resetGeneration: resetDraft.generation, ...enabledPatch }, true);
      return queue.flush();
    },
    changeCycle(text: string) {
      emptyCyclePending = !text.trim();
      const value = parseSettingInteger(text, 1, Number.MAX_SAFE_INTEGER);
      const autoEnable = value !== undefined && displayedBase.requiresCycleSelection && !enabledTouched;
      update({ cycleText: text, ...(value !== undefined ? { cycleMode: 'fixed' as const } : {}), ...(autoEnable ? { enabled: true } : {}) });
      if (value !== undefined) queue.enqueue({ cycleDays: value, ...(autoEnable ? { enabled: true } : {}) });
      else {
        queue.remove('cycleDays');
        if (!enabledTouched && displayedBase.requiresCycleSelection) {
          queue.remove('enabled');
          update({ enabled: false });
        }
      }
    },
    changeRadius(text: string) {
      update({ radiusText: text }); const value = parseSettingInteger(text, 0, 14);
      if (value !== undefined) queue.enqueue({ windowRadiusDays: value }); else queue.remove('windowRadiusDays');
    },
    changeMinutes(text: string) {
      update({ minutesText: text }); const value = parseSettingInteger(text, 1, 1440);
      if (value !== undefined) queue.enqueue({ estimatedMinutes: value }); else queue.remove('estimatedMinutes');
    },
    changeEnabled(value: boolean) {
      enabledTouched = true;
      if (value === draft.enabled && queue.getSnapshot().phase !== 'error') return;
      update({ enabled: value });
      queue.enqueue({ enabled: value }, true);
    },
    changeLoad(value: typeof draft.load) {
      if (value === draft.load && queue.getSnapshot().phase !== 'error') return;
      update({ load: value });
      queue.enqueue({ load: value }, true);
    },
    changeHoliday(value: boolean) {
      if (value === draft.holidayPriority && queue.getSnapshot().phase !== 'error') return;
      update({ holidayPriority: value });
      queue.enqueue({ holidayPriority: value }, true);
    },
    changeDrying(value: typeof draft.dryingPreference) {
      if (value === draft.dryingPreference && queue.getSnapshot().phase !== 'error') return;
      update({ dryingPreference: value });
      queue.enqueue({ laundryDryingPreference: value }, true);
    },
  };
}
export type ChoreSettingsEditor = ReturnType<typeof createChoreSettingsEditor>;

export function createChoreSettingsDocument(scope: unknown) {
  const editors = new Map<string, { signature: string; editor: ChoreSettingsEditor }>();
  return {
    scope,
    entries: () => [...editors.entries()].map(([id, value]): [string, ChoreSettingsEditor] => [id, value.editor]),
    forget: (id: string) => { editors.delete(id); },
    get(chore: ChoreDefinition, mode: FrequencyMode, save: Parameters<typeof createChoreSettingsEditor>[2], current?: PersonalCadenceView) {
      const signature = JSON.stringify([mode, current, chore.enabled, chore.load, chore.windowRadiusDays,
        chore.holidayPriority, chore.laundryDryingPreference, chore.requiresCycleSelection, chore.recommendedCycleDays,
        chore.userIntervalDays, chore.manufacturerRecommendedIntervalDays, chore.frequencyDaysByMode, chore.personalSchedulingKind, chore.estimatedMinutes, chore.personalSchedule]);
      let value = editors.get(chore.id);
      // Remote or bulk settings and an adopted cadence can replace a settled editor. Never
      // discard invalid input, a pending patch, or a failed write while doing so.
      if (!value || value.signature !== signature && value.editor.canReload()) {
        value = { signature, editor: createChoreSettingsEditor(chore, mode, save, current) };
        editors.set(chore.id, value);
      }
      return value.editor;
    },
  };
}
