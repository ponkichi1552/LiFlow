import { doc, getDocFromServer, onSnapshot, runTransaction, serverTimestamp, Timestamp } from 'firebase/firestore';
import type { DocumentData, Firestore } from 'firebase/firestore';
import type { XWingDeviceCapability } from '../../features/sharing/xwing-key-delivery.ts';
import type { PrivateCalendarKeyChallenge } from '../../features/sharing/private-calendar/key-challenge.ts';
import type { PrivateCalendarReadiness } from '../../features/sharing/private-calendar/key-confirmation.ts';
import { canonicalJson } from '../../features/sharing/operations.ts';
import { assertSharedIdentifier } from '../../features/sharing/identifier.ts';
import { exactRecord, hexBytes } from '../../features/sharing/private-calendar/validation.ts';
import { sharingCloudWithDeadline } from './network-deadline.ts';

type Records = { keyCapabilities: XWingDeviceCapability; keyChallenges: PrivateCalendarKeyChallenge; keyConfirmations: PrivateCalendarReadiness };
export interface PrivateCalendarEnrollmentCloud {
  enrollmentEnabled(): Promise<boolean>;
  watch(kind: keyof Records, id: string, digest: string | undefined, changed: () => void): () => void;
  read<K extends keyof Records>(kind: K, deviceId: string, authorityDigest?: string): Promise<Records[K] | null>;
  put<K extends keyof Records>(kind: K, deviceId: string, candidate: Records[K], authorityDigest?: string): Promise<Records[K]>;
}

const records = { keyCapabilities: ['capabilityJson', 4000], keyChallenges: ['challengeJson', 6000], keyConfirmations: ['confirmationJson', 3000] } as const;

/** Per-UID immutable exchange. Every result, including a competing first write, is authenticated by its consumer. */
export function createPrivateCalendarEnrollmentCloud(firestore: Firestore, userId: string, assertOwner: () => void): PrivateCalendarEnrollmentCloud {
  assertSharedIdentifier(userId);
  function address(kind: keyof Records, deviceId: string, authorityDigest?: string) {
    if (!/^device-[0-9a-f]{64}$/u.test(deviceId)) throw new Error('本人端末の識別子が異なります。');
    if (kind !== 'keyCapabilities') hexBytes(authorityDigest, 32);
    else if (authorityDigest !== undefined) throw new Error('本人端末の登録先が異なります。');
    return doc(firestore, 'privateCalendars', userId, kind, authorityDigest ? `${authorityDigest}_${deviceId}` : deviceId);
  }
  function parse<K extends keyof Records>(kind: K, data: DocumentData, deviceId: string, authorityDigest?: string): Records[K] {
    const [field, limit] = records[kind];
    exactRecord(data, ['schemaVersion', 'deviceId', field, 'createdAt', ...(authorityDigest ? ['authorityDigest'] : [])]);
    if (!(data.createdAt instanceof Timestamp) || data.schemaVersion !== 1 || data.deviceId !== deviceId || data.authorityDigest !== authorityDigest
      || typeof data[field] !== 'string' || data[field].length > limit) throw new Error('本人端末の鍵確認情報が異なります。');
    return JSON.parse(data[field]) as Records[K];
  }
  return sharingCloudWithDeadline({
    async enrollmentEnabled() {
      assertOwner();
      const snapshot = await getDocFromServer(doc(firestore, 'privateCalendars', userId, 'keyEnrollmentControl', 'policy'));
      assertOwner();
      return snapshot.exists() && snapshot.data().enabled === true;
    },
    watch(kind, deviceId, digest, changed) {
      assertOwner();
      let retry: ReturnType<typeof setTimeout> | undefined;
      const notify = () => {
        try { assertOwner(); } catch { return; }
        changed();
      };
      const unsubscribe = onSnapshot(address(kind, deviceId, digest), { includeMetadataChanges: true }, snapshot => {
        if (snapshot.exists() && !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites) notify();
      }, () => { retry = setTimeout(notify, 30_000); });
      return () => { clearTimeout(retry); unsubscribe(); };
    },
    async read(kind, deviceId, authorityDigest) {
      assertOwner();
      const snapshot = await getDocFromServer(address(kind, deviceId, authorityDigest));
      assertOwner();
      return snapshot.exists() ? parse(kind, snapshot.data(), deviceId, authorityDigest) : null;
    },
    async put(kind, deviceId, candidate, authorityDigest) {
      const [field, limit] = records[kind];
      const json = canonicalJson(candidate);
      if (json.length > limit) throw new Error('本人端末の鍵確認情報が大きすぎます。');
      const target = address(kind, deviceId, authorityDigest);
      assertOwner();
      const result = await runTransaction(firestore, async tx => {
        assertOwner(); const saved = await tx.get(target); assertOwner();
        if (saved.exists()) return parse(kind, saved.data(), deviceId, authorityDigest);
        tx.set(target, { schemaVersion: 1, deviceId, [field]: json, ...(authorityDigest ? { authorityDigest } : {}), createdAt: serverTimestamp() });
        return JSON.parse(json) as typeof candidate;
      });
      assertOwner(); return result;
    },
  } satisfies PrivateCalendarEnrollmentCloud);
}
