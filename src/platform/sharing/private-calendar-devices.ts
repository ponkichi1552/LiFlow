import { getSharingServices } from './firebase-services';
import { createPrivateCalendarCloud } from './private-calendar-cloud';
import { nativePrivateCalendarAuthorityWriter, nativePrivateCalendarPairingExchange } from './private-calendar-authority-api';
import { createPrivateCalendarConnectionCloud } from './private-calendar-connection-cloud';
import { nativePrivateCalendarCrypto } from './native-private-calendar-crypto';
import { nativePrivateCalendarSecrets, nativePrivateCalendarRootSetup, nativePrivateCalendarAuthorityIntents,
  nativePrivateCalendarPairing, nativePrivateCalendarConnections, nativePrivateCalendarKeyOutbox, nativePrivateCalendarCache,
  nativePrivateCalendarHistoryPrefix } from './private-calendar-secrets';
import { createPrivateCalendarDeviceSession } from '../../features/sharing/private-calendar/device-session';
import type { PrivateCalendarDeviceSession } from '../../features/sharing/private-calendar/device-session';
import { assertSharedIdentifier } from '../../features/sharing/identifier';

import { getNativeSharingXWing } from './native-xwing';
import { createPrivateCalendarEnrollment } from '../../features/sharing/private-calendar/key-enrollment';
import { createPrivateCalendarEnrollmentCloud } from './private-calendar-key-enrollment';

const sessions = new Map<string, PrivateCalendarDeviceSession>();
/** Lazy, authenticated, UID-only composition. No QA app, personal DB or group key is used. */
export function openPrivateCalendarDevices(userId: string): PrivateCalendarDeviceSession {
  assertSharedIdentifier(userId); const { auth, firestore } = getSharingServices();
  const assertOwner = () => { if (auth.currentUser?.uid !== userId) throw new Error('本人用Calendarのアカウントが変わりました。'); };
  assertOwner(); const previous = sessions.get(userId); if (previous) return previous;
  const kem = getNativeSharingXWing();
  const stage = process.env.EXPO_PUBLIC_PRIVATE_CALENDAR_KEY_ROLLOUT;
  const enrollment = kem ? createPrivateCalendarEnrollment({ kem, crypto: nativePrivateCalendarCrypto, secrets: nativePrivateCalendarSecrets,
    stage: stage === 'activate' || stage === 'enroll' ? stage : 'read', cloud: createPrivateCalendarEnrollmentCloud(firestore, userId, assertOwner, nativePrivateCalendarPairingExchange(auth, userId, assertOwner)) }) : undefined;
  const session = createPrivateCalendarDeviceSession({ userId, assertOwner, enrollment, secrets: nativePrivateCalendarSecrets,
    roots: nativePrivateCalendarRootSetup(userId), intents: nativePrivateCalendarAuthorityIntents(userId),
    candidates: nativePrivateCalendarPairing(userId), outbox: nativePrivateCalendarKeyOutbox(userId), cache: nativePrivateCalendarCache(userId),
    historyPrefix: nativePrivateCalendarHistoryPrefix(userId),
    cloud: createPrivateCalendarCloud(firestore, userId, () => auth.currentUser?.uid ?? null, nativePrivateCalendarCrypto,
      undefined, nativePrivateCalendarAuthorityWriter(auth, userId)),
    connections: { store: nativePrivateCalendarConnections(userId), crypto: nativePrivateCalendarCrypto,
      cloud: createPrivateCalendarConnectionCloud(firestore, userId, () => auth.currentUser?.uid ?? null) } });
  sessions.set(userId, session); return session;
}
