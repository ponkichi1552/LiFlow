import { AdaptiveOwnerInputsChangedError } from './adaptive-owner-inputs.ts';

export const plannerReadRetryDelays = [400, 1_200, 3_000] as const;

/** Retry a read without replaying the action that preceded it. */
export function retryPlannerDisplayRead(read: () => Promise<boolean>, settled: (recovered: boolean) => void) {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout>;
  const schedule = (attempt: number) => {
    timer = setTimeout(async () => {
      if (cancelled) return;
      const recovered = await Promise.resolve().then(read).catch(() => false);
      if (cancelled) return;
      if (recovered || attempt === plannerReadRetryDelays.length - 1) settled(recovered);
      else schedule(attempt + 1);
    }, plannerReadRetryDelays[attempt]);
  };
  schedule(0);
  return () => { cancelled = true; clearTimeout(timer); };
}

/** Keep the previous display while a fresh, scoped read is retried. */
export function readWithDisplayRetry<T>(read: (isCurrent: () => boolean) => Promise<T>, show: (value: T) => void, fail: () => void) {
  let cancelled = false;
  let cancelRetries: (() => void) | undefined;
  const attempt = async () => {
    try {
      const value = await read(() => !cancelled);
      if (!cancelled) show(value);
      return true;
    } catch { return false; }
  };
  void attempt().then(ok => {
    if (!ok && !cancelled) cancelRetries = retryPlannerDisplayRead(attempt, recovered => { if (!recovered) fail(); });
  });
  return () => { cancelled = true; cancelRetries?.(); };
}

export class PlannerInputsChangedError extends Error {
  constructor() { super('別の処理で家事が更新されました。表示を読み直してください。'); }
}

/** SQLite can be momentarily locked by another connection or unavailable during resume. */
export function isTransientPlannerRead(error: unknown) {
  if (error instanceof PlannerInputsChangedError || error instanceof AdaptiveOwnerInputsChangedError) return true;
  if (!(error instanceof Error)) return false;
  const code = 'code' in error ? String(error.code) : '';
  return /\b(?:ERR_)?SQLITE_(?:BUSY|LOCKED|CANTOPEN|IOERR|INTERRUPT)(?:_\w+)?\b|database (?:table )?is locked|unable to open database file|disk i\/o error/iu.test(`${code} ${error.message}`);
}
