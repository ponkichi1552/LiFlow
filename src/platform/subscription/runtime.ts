import { entitlementSigningText, hasSubscriptionAccess, verifySubscriptionEntitlement } from '../../features/subscription/entitlement';
import type { SignedSubscriptionEntitlement } from '../../features/subscription/entitlement';

export const subscriptionRequired = process.env.EXPO_PUBLIC_LIFLOW_SUBSCRIPTIONS === 'required';
export interface SubscriptionSnapshot {
  phase: 'checking' | 'signedOut' | 'locked' | 'active'; userId: string | null;
  accountLabel?: string;
  entitlement: SignedSubscriptionEntitlement | null; error: string | null;
  account: { appAccountToken: string; obfuscatedAccountId: string } | null;
  purchaseStores?: { apple: boolean; google: boolean };
}
let snapshot: SubscriptionSnapshot = { phase: 'checking', userId: null, entitlement: null, error: null, account: null };
const observers = new Set<() => void>();
let generation = 0; let started: Promise<void> | undefined; let refreshPending: Promise<void> | undefined;
let forcedRefresh = false;
let auth: import('firebase/auth').Auth | undefined;
let vault: typeof import('../sharing/secure-store').sharingSecureVault | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastWall = 0;
let initializationGeneration = 0;
let serverClock: { at: number; monotonicAt: number } | undefined;
const acceptanceQueues = new Map<string, Promise<SignedSubscriptionEntitlement>>();
const acceptedProofs = new Map<string, SignedSubscriptionEntitlement>();
let selecting: { userId: string | null; promise: Promise<void> } | undefined;
let cachedRead: Promise<void> | undefined;
export const subscriptionSnapshot = () => snapshot;
export function subscribeSubscription(listener: () => void) {
  observers.add(listener);
  return () => { observers.delete(listener); };
}
function publish(next: SubscriptionSnapshot) {
  snapshot = next;
  for (const observer of observers) { try { observer(); } catch { /* A disposed view cannot interrupt grant persistence or expiry. */ } }
}
/** Abort also bounds identity-provider promises, which do not accept fetch's AbortSignal themselves. */
function bounded<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('契約の確認がタイムアウトしました。'));
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error('契約の確認がタイムアウトしました。'));
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(operation).then(value => {
      signal.removeEventListener('abort', abort);
      resolve(value);
    },
      error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}
function serverNow() { return serverClock && serverClock.at + Math.max(0, performance.now() - serverClock.monotonicAt); }
function now() {
  lastWall = Math.max(Math.floor(serverNow() ?? Date.now()), lastWall);
  return lastWall;
}
export const subscriptionCurrentTime = () => now();
function acceptServerTime(entitlement: SignedSubscriptionEntitlement, receivedAt: number) {
  // Only a fresh response from the authenticated HTTPS request may repair an
  // untrusted wall clock. A saved or caller-provided certificate cannot do so.
  const monotonicAt = performance.now();
  const at = Math.max(entitlement.body.checkedAt + Math.floor(Math.max(0, monotonicAt - receivedAt)), Math.floor(serverNow() ?? 0));
  serverClock = { at, monotonicAt }; lastWall = at;
}
function key(userId: string) {
  if (!/^[A-Za-z0-9_.:@-]{1,128}$/u.test(userId)) throw new Error('利用者を確認できません。');
  return `subscription-certificate:${userId}`;
}
function configuration() {
  const base = process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL?.trim().replace(/\/+$/, '');
  const publicKey = process.env.EXPO_PUBLIC_SUBSCRIPTION_PUBLIC_KEY;
  if (!base || !publicKey || !/^[a-f0-9]{64}$/u.test(publicKey)) throw new Error('月額契約の接続先は準備中です。');
  const url = new URL(base);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('契約確認の接続先を確認できません。');
  return { base, publicKey };
}
export async function startSubscriptions(): Promise<void> {
  if (!subscriptionRequired) return;
  if (started) return started;
  const attempt = ++initializationGeneration;
  let unsubscribe: (() => void) | undefined;
  const work = (async () => {
    const [services, secure, { onIdTokenChanged }] = await Promise.all([
      import('../sharing/firebase-services'), import('../sharing/secure-store'), import('firebase/auth'),
    ]);
    auth = services.getSharingServices().auth; vault = secure.sharingSecureVault;
    unsubscribe = onIdTokenChanged(auth, user => { if (attempt === initializationGeneration) void selectAccount(user); });
    await auth.authStateReady();
    await selectAccount(auth.currentUser);
  })().catch(() => {
    unsubscribe?.();
    if (attempt !== initializationGeneration) return;
    initializationGeneration++; generation++; selecting = undefined; started = undefined;
    publish({ phase: 'locked', userId: null, entitlement: null, account: null, error: '契約状態を確認できませんでした。' });
  });
  started = work; return work;
}
function subscriptionAccountLabel(user: import('firebase/auth').User): string | undefined {
  const email = user.email?.trim() || user.providerData?.find(provider => provider.email)?.email?.trim();
  const at = email?.lastIndexOf('@') ?? -1;
  if (email && at > 0 && at < email.length - 1) {
    const name = Array.from(email.slice(0, at));
    return `${name[0]}•••${name.length > 2 ? name.at(-1) : ''}${email.slice(at)}`;
  }
  return user.displayName?.trim() || undefined;
}
function selectAccount(user: import('firebase/auth').User | null): Promise<void> {
  const userId = user && !user.isAnonymous ? user.uid : null;
  const accountLabel = user && userId ? subscriptionAccountLabel(user) : undefined;
  if (snapshot.userId === userId && snapshot.accountLabel !== accountLabel) publish({ ...snapshot, accountLabel });
  if (selecting?.userId === userId) return selecting.promise;
  if (snapshot.userId === userId && (userId !== null || snapshot.phase !== 'checking')) return Promise.resolve();
  const promise = selectAccountImpl(userId, accountLabel); selecting = { userId, promise };
  void promise.finally(() => { if (selecting?.promise === promise) selecting = undefined; }).catch(() => undefined);
  return promise;
}
async function selectAccountImpl(userId: string | null, accountLabel?: string) {
  const current = ++generation; refreshPending = undefined; forcedRefresh = false; cachedRead = undefined; clearTimeout(timer);
  publish({ phase: userId ? 'checking' : 'signedOut', userId, accountLabel, entitlement: null, error: null, account: null });
  if (!userId) return;
  const cache = restoreCachedEntitlement(userId, current);
  void refreshSubscription();
  await cache.catch(() => {
    if (current === generation) publish({ ...snapshot, phase: 'locked', error: '契約状態を確認できませんでした。' });
  });
}
function restoreCachedEntitlement(userId: string, current: number): Promise<void> {
  if (cachedRead) return cachedRead;
  const work = (async () => {
    const saved = await vault!.getItem(key(userId));
    if (current !== generation || !saved) return;
    // An unreadable vault may contain a newer signed revocation. Retry the read
    // on the next request. A successfully read but invalid certificate grants no rights.
    let signed: SignedSubscriptionEntitlement;
    try {
      const record = JSON.parse(saved);
      signed = verifyForAccount(record.entitlement, userId, record.entitlement?.body?.checkedAt);
      if (!serverClock && Number.isSafeInteger(record.lastWall)) lastWall = Math.max(lastWall, record.lastWall);
    } catch { return; }
    if (!serverClock && (signed.body.status === 'active' || signed.body.status === 'grace')) {
      publish({ ...snapshot, entitlement: signed });
    } else apply(signed, snapshot.error);
  })();
  cachedRead = work;
  void work.catch(() => { if (cachedRead === work) cachedRead = undefined; });
  return work;
}
function apply(entitlement: SignedSubscriptionEntitlement, error: string | null = null) {
  clearTimeout(timer);
  // The saved signature proves the grant and its deadline, but after a
  // process restart there is no trusted elapsed time for that deadline.
  const active = Boolean(serverClock) && hasSubscriptionAccess(entitlement.body, now());
  publish({ ...snapshot, phase: active ? 'active' : 'locked', entitlement, error });
  const current = generation;
  if (active) timer = setTimeout(() => {
    if (current !== generation || snapshot.entitlement?.signature !== entitlement.signature) return;
    apply(entitlement);
    if (snapshot.phase !== 'active') void refreshSubscription().catch(() => undefined);
  }, Math.max(1, entitlement.body.validUntil - now()));
}
function verifyForAccount(input: unknown, userId: string, at: number) {
  const previous = [snapshot.entitlement, acceptedProofs.get(userId)].filter((proof): proof is SignedSubscriptionEntitlement => Boolean(proof))
    .sort((left, right) => right.body.revision - left.body.revision)[0];
  const entitlement = verifySubscriptionEntitlement(input, { userId, publicKey: configuration().publicKey, now: at,
    lastRevision: previous?.body.revision, lastCheckedAt: previous?.body.checkedAt });
  if (previous?.body.revision === entitlement.body.revision && entitlementSigningText(previous.body) !== entitlementSigningText(entitlement.body)) throw new Error('同じ版の契約情報が一致しません。');
  return entitlement;
}
export async function acceptSubscription(input: unknown): Promise<void> {
  await persistEntitlement(input);
}
function persistEntitlement(input: unknown, response?: { checkedAt: number; receivedAt: number }): Promise<SignedSubscriptionEntitlement> {
  const userId = snapshot.userId; const current = generation;
  const ensureCurrent = () => {
    if (!userId || current !== generation || snapshot.userId !== userId || auth?.currentUser?.uid !== userId) throw new Error('購入時のアカウントで確認してください。');
  };
  try { ensureCurrent(); } catch (error) { return Promise.reject(error); }
  const work = (acceptanceQueues.get(userId!) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    ensureCurrent();
    await restoreCachedEntitlement(userId!, current);
    ensureCurrent();
    const entitlement = verifyForAccount(input, userId!, response ? response.checkedAt : now());
    if (response) acceptServerTime(entitlement, response.receivedAt);
    const remember = () => {
      acceptedProofs.set(userId!, entitlement);
      if (acceptedProofs.size > 32) acceptedProofs.delete(acceptedProofs.keys().next().value!);
    };
    const denied = !hasSubscriptionAccess(entitlement.body, now());
    if (denied) { remember(); apply(entitlement); }
    try { await vault!.setItem(key(userId!), JSON.stringify({ entitlement, lastWall: now() })); }
    catch (error) {
      if (denied) {
        // Removing a stale grant is a second, independently retryable safeguard.
        // A total storage outage cannot be made durable by a memory-only lock.
        try { await vault!.removeItem(key(userId!)); } catch { /* Keep the verified denial in memory and report the failed save. */ }
        if (current === generation) publish({ ...snapshot, error: '契約状態を確認してください。' });
      }
      throw error;
    }
    remember(); ensureCurrent(); apply(entitlement);
    return entitlement;
  });
  acceptanceQueues.set(userId!, work);
  void work.finally(() => { if (acceptanceQueues.get(userId!) === work) acceptanceQueues.delete(userId!); }).catch(() => undefined);
  return work;
}
export async function subscriptionRequest(path: 'status' | 'verify', evidence?: { store: 'apple' | 'google'; proof: string }, force = false) {
  const user = auth?.currentUser; const current = generation;
  if (!user || user.uid !== snapshot.userId) throw new Error('GoogleまたはAppleでログインしてください。');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const token = await bounded(() => user.getIdToken(), controller.signal);
    if (current !== generation || auth?.currentUser?.uid !== user.uid) throw new Error('ログインしているアカウントが変わりました。');
    const response = await bounded(() => fetch(`${configuration().base}/api/subscriptions/${path}${force ? '?refresh=true' : ''}`, { method: evidence ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, ...(evidence ? { 'content-type': 'application/json' } : {}) },
      ...(evidence ? { body: JSON.stringify(evidence) } : {}), signal: controller.signal, redirect: 'error' }), controller.signal);
    const value = await bounded(() => response.json(), controller.signal);
    const receivedAt = performance.now();
    if (!response.ok) throw Object.assign(new Error(typeof value?.message === 'string' && value.message.length < 500 ? value.message : 'ストアの購入情報を確認できませんでした。'),
      { code: typeof value?.code === 'string' ? value.code : undefined });
    if (current !== generation || auth?.currentUser?.uid !== user.uid) throw new Error('購入時のアカウントで確認してください。');
    await bounded(() => restoreCachedEntitlement(user.uid, current), controller.signal);
    if (current !== generation || auth?.currentUser?.uid !== user.uid) throw new Error('購入時のアカウントで確認してください。');
    const checkedAt = value.entitlement?.body?.checkedAt;
    const entitlement = path === 'status' ? await persistEntitlement(value.entitlement, { checkedAt, receivedAt })
      : verifyForAccount(value.entitlement, user.uid, checkedAt);
    if (path === 'verify') acceptServerTime(entitlement, receivedAt);
    if (typeof value.account?.appAccountToken !== 'string' || !/^[0-9a-f-]{36}$/u.test(value.account.appAccountToken)
      || !/^[a-f0-9]{64}$/u.test(value.account.obfuscatedAccountId)) throw new Error('購入するアカウントを確認できません。');
    if (current !== generation || auth?.currentUser?.uid !== user.uid) throw new Error('購入時のアカウントで確認してください。');
    publish({ ...snapshot, account: { ...value.account }, ...(path === 'status' ? {
      purchaseStores: { apple: value.purchaseStores?.apple === true, google: value.purchaseStores?.google === true },
    } : {}) }); return entitlement;
  } finally { clearTimeout(timeout); }
}
export function refreshSubscription(options: { force?: boolean } = {}): Promise<void> {
  if (!subscriptionRequired) return Promise.resolve();
  if (refreshPending && (!options.force || forcedRefresh)) return refreshPending;
  const current = generation;
  const previous = refreshPending;
  const work = (previous ?? Promise.resolve()).then(() => {
    if (current !== generation) return;
    return subscriptionRequest('status', undefined, options.force === true);
  }).then(() => undefined).catch(() => {
    if (current === generation) publish({ ...snapshot, phase: snapshot.phase === 'checking' && snapshot.userId ? 'locked' : snapshot.phase,
      error: '契約状態を確認できませんでした。' });
  });
  refreshPending = work; forcedRefresh = options.force === true;
  void work.finally(() => { if (refreshPending === work) {
    refreshPending = undefined;
    forcedRefresh = false;
  } });
  return work;
}
export async function subscriptionAccessDeadline(): Promise<number> {
  if (!subscriptionRequired) return Infinity;
  await startSubscriptions();
  if (snapshot.userId && snapshot.phase !== 'active') await refreshSubscription();
  if (auth?.currentUser?.uid !== snapshot.userId || snapshot.phase !== 'active'
    || !hasSubscriptionAccess(snapshot.entitlement?.body ?? null, now())) return 0;
  return snapshot.entitlement!.body.validUntil;
}
export async function assertSubscriptionAccess(): Promise<void> {
  if (await subscriptionAccessDeadline() <= now()) throw new Error('有効なLiFlowの契約が必要です。購入・復元画面で確認してください。');
}

/** A network pass belongs to the current account for its entire lifetime. */
export function captureSubscriptionAccess(): () => void {
  if (!subscriptionRequired) return () => {};
  const owner = snapshot.userId;
  const startedIn = generation;
  return () => {
    if (startedIn !== generation || !owner || auth?.currentUser?.uid !== owner
      || snapshot.phase !== 'active' || !hasSubscriptionAccess(snapshot.entitlement?.body ?? null, now())) {
      throw Object.assign(new Error('契約状態が変わったため同期を中断しました。'), { name: 'AbortError' });
    }
  };
}

export function bindSubscriptionToOperation(operation: { cancel(): void; onClose(work: () => void): void }) {
  if (!subscriptionRequired) return;
  const assertAccess = captureSubscriptionAccess();
  const check = () => { try { assertAccess(); } catch { operation.cancel(); } };
  operation.onClose(subscribeSubscription(check));
  check();
}
