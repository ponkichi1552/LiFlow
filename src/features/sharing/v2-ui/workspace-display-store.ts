import type { V2GroupUiSession } from './screen-session';
import { sharedLocalDate } from '../group-clock.ts';
import { traceStartup } from '../../../platform/diagnostics/startup-timing.ts';
import { addDays, parseLocalDate } from '../../../domain/scheduling/local-date.ts';
import { v2CalendarMonthBounds } from './calendar-projection.ts';
import { v2CalendarDisplayRange } from './calendar-range.ts';
import { AdaptiveOwnerInputsChangedError } from '../../../platform/storage/adaptive-owner-inputs.ts';

type Options = Parameters<V2GroupUiSession['readModel']>[0];
type Model = Awaited<ReturnType<V2GroupUiSession['readModel']>>;
export interface WorkspaceDisplayValue { session: V2GroupUiSession; model: Model }

export function commonWorkspaceDisplay(options: Options) {
  return !options || (!options.sharedOnly && !options.focusDate && !options.detailChoreId && !options.choreSettings && !options.groupPolicy
    && !options.permissionsChoreId && !options.applianceId && !options.reminders
    && !options.copiedHistory && !options.assignmentReview && !(options.management && options.calendarMonth)
    && (!options.wasteCalendarPolicy || Boolean(options.calendarMonth)));
}

export function sharedCatalogDisplay(options: Options) {
  return Boolean(options?.management && options.sharedOnly
    && Object.keys(options).every(key => key === 'sharedOnly' || key === 'management' || key === 'appliances'));
}

/** Reuse only a fully covered presentation; editing still takes its own authority read. */
function coversDisplay(value: WorkspaceDisplayValue, options: Options) {
  if (sharedCatalogDisplay(options)) return !options?.appliances || Boolean(value.model.appliances);
  if (options?.sharedOnly
    && Object.keys(options).every(key => key === 'sharedOnly' || key === 'focusDate' || key === 'waste')) {
    // These forms use the shared rounds and requests only. A prepared calendar can
    // cover the entire requested range, including a round opened on another date.
    const range = value.model.plan.range;
    const day = (options.focusDate ?? range.asOfDate) as typeof range.asOfDate;
    try {
      const from = addDays(day, -14); const through = addDays(day, 14);
      const waste = value.model.waste?.range;
      return range.from <= from && range.through >= through
        && (!options.waste || Boolean(waste && waste.from <= from && waste.through >= through));
    } catch { return false; }
  }
  if (!commonWorkspaceDisplay(options) || !value.model.waste || !value.model.appliances) return false;
  const { model } = value; const date = model.plan.range.asOfDate;
  try {
    if (options?.calendarRange && !options.calendarMonth) return false;
    // A February grid can fit inside the home range, which omits long-cycle rows and collection policy.
    if (options?.calendarMonth && model.calendarLong === undefined) return false;
    const calendar = options?.calendarMonth ? v2CalendarMonthBounds(options.calendarMonth === 'current' ? date : options.calendarMonth as typeof date) : null;
    const range = calendar ? options?.calendarRange ?? v2CalendarDisplayRange(calendar.month) : { from: addDays(date, -14), through: addDays(date, 14) };
    parseLocalDate(range.from); parseLocalDate(range.through);
    if (range.from > range.through || range.through > addDays(range.from, 366)
      || calendar && (range.from > calendar.from || range.through < calendar.through)) return false;
    const contains = (actual: { from: string; through: string }) => actual.from <= range.from && actual.through >= range.through;
    return contains(model.plan.range) && contains(model.waste!.range)
      && (model.privateOverlay?.status !== 'ready' || contains(model.privateOverlay.range));
  } catch { return false; }
}

/** The four main tabs share one prepared view; editing keeps its own authority read. */
export function workspaceDisplayOptions(options: Options): Options {
  // The first home must not wait for several months of calendar preparation.
  return commonWorkspaceDisplay(options) ? { calendarMonth: options?.calendarMonth, calendarRange: options?.calendarRange, waste: true, appliances: true } : options;
}

/** Memory-only, bounded, and owned by one authenticated workspace/provider lifetime. */
export function createWorkspaceDisplayStore(initialLoad?: () => Promise<V2GroupUiSession>, now: () => Date = () => new Date()) {
  let load = initialLoad;
  let generation = 0; let disposed = false;
  let identity: { userId: string; groupId: string } | undefined;
  const values = new Map<string, WorkspaceDisplayValue & { generation: number; sharedOnly: boolean }>();
  const pending = new Map<string, Promise<WorkspaceDisplayValue>>();
  const listeners = new Set<() => void>();
  const key = (options: Options) => JSON.stringify(workspaceDisplayOptions(options) ?? {});
  const notify = () => { for (const listener of listeners) listener(); };
  const fresh = (value: WorkspaceDisplayValue & { generation: number }) => value.generation === generation
    && sharedLocalDate(now(), value.model.plan.timeZone) === value.model.plan.range.asOfDate
    && !(value.model.privateOverlay?.status === 'unavailable' && value.model.privateOverlay.retryable !== false)
    && (value.model.privateOverlay?.status !== 'ready' || sharedLocalDate(now(), value.model.privateOverlay.timeZone) === value.model.privateOverlay.today);
  const covering = (options: Options) => [...values.values()].reverse().find(value => fresh(value) && (!value.sharedOnly || options?.sharedOnly) && coversDisplay(value, options));
  const assertSource = (source: V2GroupUiSession) => {
    if (disposed || identity && (identity.userId !== source.userId || identity.groupId !== source.groupId)) {
      throw new Error('表示するアカウント・グループが変わりました。');
    }
    identity ??= { userId: source.userId, groupId: source.groupId };
    return source;
  };
  const store = {
    bind(loader: () => Promise<V2GroupUiSession>) { load = loader; },
    peek(options?: Options): WorkspaceDisplayValue | undefined { return disposed ? undefined : values.get(key(options)) ?? covering(options); },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    invalidate() { generation++; },
    async read(options?: Options): Promise<WorkspaceDisplayValue> {
      if (disposed) throw new Error('表示するアカウント・グループが変わりました。');
      const normalized = workspaceDisplayOptions(options); const cacheKey = key(normalized);
      // Access is checked even for a prepared display. Cache identity is never an authorization token.
      if (!load) throw new Error('共有表示の準備が完了していません。');
      const source = assertSource(await traceStartup('display.access', load));
      const current = values.get(cacheKey);
      if (current && fresh(current)) return current;
      const retained = covering(normalized); if (retained) return retained;
      const existing = pending.get(cacheKey); if (existing) return existing;
      const work = (async () => {
        let revision: number; let model: Model;
        let currentSource = source; let lastOwnerError: AdaptiveOwnerInputsChangedError | undefined;
        // One coalesced display read owns this budget, including generation
        // changes. Native private composition takes one protected read per pass.
        for (let attempt = 0; ; attempt++) {
          if (disposed) throw new Error('表示するアカウント・グループが変わりました。');
          if (attempt) {
            if (!load) throw new Error('共有表示の準備が完了していません。');
            currentSource = assertSource(await traceStartup('display.access', load));
          }
          revision = generation;
          try { model = await traceStartup(normalized?.management ? 'display.settings' : 'display.plan', () => currentSource.readModel(normalized)); }
          catch (cause) {
            if (disposed) throw new Error('表示するアカウント・グループが変わりました。');
            if (!(cause instanceof AdaptiveOwnerInputsChangedError) || attempt >= 2) throw cause;
            lastOwnerError = cause; continue;
          }
          assertSource(currentSource);
          if (typeof identity?.userId === 'string' && model.viewerUserId !== identity.userId
            || typeof identity?.groupId === 'string' && model.plan.groupId !== identity.groupId) {
            throw new Error('表示するアカウント・グループが変わりました。');
          }
          if (revision === generation) break;
          if (attempt >= 2) throw lastOwnerError ?? new AdaptiveOwnerInputsChangedError();
        }
        const session: V2GroupUiSession = { ...currentSource, invalidate: store.invalidate,
          readModel: async next => (await store.read(next)).model };
        const value = { session, model, generation: revision, sharedOnly: normalized?.sharedOnly === true };
        values.delete(cacheKey); values.set(cacheKey, value);
        while (values.size > 6) values.delete(values.keys().next().value!);
        notify(); return value;
      })();
      pending.set(cacheKey, work);
      try { return await work; } finally { if (pending.get(cacheKey) === work) pending.delete(cacheKey); }
    },
    dispose() { disposed = true; generation++; values.clear(); listeners.clear(); },
  };
  return store;
}
