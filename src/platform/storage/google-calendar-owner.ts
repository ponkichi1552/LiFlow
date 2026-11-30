import type { Auth } from 'firebase/auth';

let calendarAuth: Auth | undefined;
const ownerListeners = new Set<() => void>();
export function readGoogleCalendarOwnerScope() { return calendarAuth?.currentUser?.uid ?? null; }
export function subscribeGoogleCalendarOwner(listener: () => void) {
  ownerListeners.add(listener);
  return () => { ownerListeners.delete(listener); };
}

/** The connection is local, but the imported data follows its LiFlow account. */
export async function googleCalendarOwner(): Promise<{ uid: string | null; mayReadLegacy: boolean }> {
  const configured = Boolean(process.env.EXPO_PUBLIC_FIREBASE_API_KEY && process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID
    && process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN && process.env.EXPO_PUBLIC_FIREBASE_APP_ID);
  if (!configured) return { uid: null, mayReadLegacy: true };
  const { auth } = (await import('../sharing/firebase-services')).getSharingServices();
  if (!calendarAuth) {
    calendarAuth = auth;
    auth.onAuthStateChanged(() => { for (const listener of ownerListeners) listener(); });
  }
  await auth.authStateReady();
  return { uid: auth.currentUser?.uid ?? null, mayReadLegacy: false };
}

export async function canReadGoogleCalendarConnection(control: { ownerUid?: unknown; subject?: unknown }) {
  if (typeof control.subject !== 'string' || !control.subject) return false;
  try {
    const { uid, mayReadLegacy } = await googleCalendarOwner();
    return control.ownerUid === undefined ? mayReadLegacy : control.ownerUid === uid;
  } catch {
    return false;
  }
}
