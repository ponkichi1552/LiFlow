/** Firestore can retain writes while offline. Bound the caller without claiming cancellation.
 * A late successful immutable upload is recovered by its exact operation ID/ciphertext on retry.
 */
/** A timed-out SDK request may finish later; stop its next page/read/write from starting. */
export function sharingSequenceGuard(checkAccount: () => void, milliseconds = 25_000) {
  const deadline = Date.now() + milliseconds;
  return () => {
    checkAccount();
    if (Date.now() >= deadline) throw Object.assign(new Error('Sharing request timed out; progress remains unconfirmed'), { code: 'unavailable' });
  };
}

export function sharingCloudWithDeadline<T extends object>(cloud: T, milliseconds = 30_000,
  operationDeadline?: (name: keyof T, args: unknown[]) => number | undefined): T {
  if (!Number.isFinite(milliseconds) || milliseconds < 1) throw new Error('Invalid sharing network deadline');
  const wrapped = { ...cloud };
  for (const key of Object.keys(cloud) as (keyof T)[]) {
    const method = cloud[key];
    if (typeof method !== 'function') continue;
    wrapped[key] = ((...args: unknown[]) => {
      const result = Reflect.apply(method, cloud, args);
      if (typeof result?.then !== 'function') return result;
      const pending = Promise.resolve(result);
      const timeout = operationDeadline?.(key, args) ?? milliseconds;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Object.assign(new Error('Sharing request timed out; delivery remains unconfirmed'), { code: 'unavailable' })), timeout);
        pending.then((value) => {
          clearTimeout(timer);
          resolve(value);
        }, (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });
    }) as T[keyof T];
  }
  return wrapped;
}
