import { plannerReadRetryDelays } from '../../platform/storage/planner-read-retry.ts';

export interface PlannerRefreshOptions {
  waitForWeather?: boolean;
  widgetCompletionIds?: readonly string[];
  force?: boolean;
}

export interface PlannerViewState<Snapshot> {
  snapshot: Snapshot | null;
  loading: boolean;
  error: string | null;
  retrying?: boolean;
}

/** One shared refresh queue per provider. Screens only subscribe to the resulting snapshot. */
export function createPlannerRefreshController<Snapshot>(dependencies: {
  load(widgetIds: readonly string[], force: boolean): Promise<{ snapshot: Snapshot; canPublishWidget: boolean }>;
  weather(snapshot: Snapshot, canCommit: () => boolean): Promise<Snapshot | null>;
  publish(snapshot: Snapshot, canPublishWidget: boolean): void | Promise<void>;
  afterFirstDisplay?: () => Promise<void>;
  discardSnapshotOnError?: (error: unknown) => boolean;
  /** Only a read whose captured inputs changed may be retried, once. Never retry mutations here. */
  retryLoadOnError?: (error: unknown) => boolean;
  retryInBackground?: (error: unknown) => boolean;
  readPrevious?: () => Promise<Snapshot | null>;
}) {
  let state: PlannerViewState<Snapshot> = { snapshot: null, loading: true, error: null };
  const listeners = new Set<() => void>();
  let revision = 0;
  let requested: { ids: Set<string>; waitForWeather: boolean; force: boolean } | null = null;
  let running: Promise<void> | null = null;
  let lastCanPublishWidget: boolean | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryCount = 0;
  let finishInitialRead!: () => void;
  const initialRead = new Promise<void>(resolve => { finishInitialRead = resolve; });

  const update = (next: PlannerViewState<Snapshot>) => {
    state = next;
    for (const listener of listeners) try { listener(); } catch { /* One view must not prevent another view or native publication. */ }
    if (!next.loading) finishInitialRead();
  };
  const publish = (snapshot: Snapshot, canPublishWidget: boolean, current: number) => {
    const displayed = state.snapshot === snapshot && !state.loading && state.error === null;
    if (displayed && lastCanPublishWidget === canPublishWidget) return;
    lastCanPublishWidget = canPublishWidget;
    if (!displayed) update({ snapshot, loading: false, error: null });
    if (current !== revision) { lastCanPublishWidget = undefined; return; }
    // Native side effects never turn a successful database read into a screen failure.
    const failed = () => {
      if (state.snapshot === snapshot && lastCanPublishWidget === canPublishWidget) lastCanPublishWidget = undefined;
    };
    try {
      const pending = dependencies.publish(snapshot, canPublishWidget);
      if (pending) void Promise.resolve(pending).catch(failed);
    } catch { failed(); }
  };
  const drain = async () => {
    while (requested) {
      const request = requested;
      requested = null;
      const current = revision;
      try {
        let result: Awaited<ReturnType<typeof dependencies.load>>;
        try {
          result = await dependencies.load([...request.ids], request.force);
        } catch (error) {
          if (current !== revision) continue;
          if (!dependencies.retryLoadOnError?.(error)) throw error;
          if (current !== revision) continue;
          // The failed read did not publish its transaction. Re-capture current
          // inputs without flashing an error or duplicating weather/native output.
          result = await dependencies.load([...request.ids], request.force);
        }
        if (current !== revision) continue;
        retryCount = 0;
        const reconcile = async () => {
          if (current !== revision) return;
          publish(result.snapshot, result.canPublishWidget, current);
          if (current !== revision) return;
          const snapshot = await dependencies.weather(result.snapshot, () => current === revision);
          if (snapshot && current === revision) publish(snapshot, result.canPublishWidget, current);
        };
        const firstDisplay = state.snapshot === null && !request.ids.size && !request.waitForWeather && dependencies.afterFirstDisplay;
        if (firstDisplay) {
          // Let React commit the first usable plan before building native widget and reminder payloads.
          lastCanPublishWidget = undefined;
          update({ snapshot: result.snapshot, loading: false, error: null });
        }
        const weather = (firstDisplay ? firstDisplay().then(reconcile) : reconcile()).catch(() => {
          // The saved plan is already visible. Weather will be checked on the next refresh.
        });
        if (request.waitForWeather) await weather;
      } catch (error) {
        if (current !== revision) continue;
        const discard = dependencies.discardSnapshotOnError?.(error);
        const delay = !discard && dependencies.retryInBackground?.(error) ? plannerReadRetryDelays[retryCount++] : undefined;
        // The first cold failure can still leave a readable committed plan. A
        // presentation fallback never publishes a widget or a notification.
        const saved = delay !== undefined && retryCount === 1 && !state.snapshot
          ? await dependencies.readPrevious?.().catch(() => null) : null;
        if (current !== revision) continue;
        if (delay !== undefined) retryTimer = setTimeout(() => {
          retryTimer = undefined;
          if (current !== revision) return;
          requested = { ids: new Set(), waitForWeather: false, force: true };
          void schedule();
        }, delay);
        update({ snapshot: discard ? null : state.snapshot ?? saved ?? null, loading: false,
          error: error instanceof Error ? error.message : 'データを読み込めませんでした', ...(delay !== undefined ? { retrying: true } : {}) });
      }
    }
  };
  const schedule = (): Promise<void> => {
    running ??= Promise.resolve().then(drain).finally(() => {
      running = null;
      if (requested) return schedule();
    });
    return running;
  };
  return {
    getSnapshot: () => state,
    // Network observers share this read; waiting never starts another calculation.
    waitForInitialRead: () => initialRead,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh(options: PlannerRefreshOptions = {}): Promise<void> {
      clearTimeout(retryTimer); retryCount = 0;
      revision += 1;
      requested ??= { ids: new Set(), waitForWeather: false, force: false };
      for (const id of options.widgetCompletionIds ?? []) requested.ids.add(id);
      requested.waitForWeather ||= options.waitForWeather === true;
      requested.force ||= options.force === true || Boolean(options.widgetCompletionIds?.length);
      return schedule();
    },
    invalidate() {
      clearTimeout(retryTimer); retryCount = 0;
      revision += 1;
      // A deferred drain must not adopt the new revision for a request made
      // before backgrounding/unmounting and recreate obsolete native outputs.
      requested = null;
    },
  };
}
