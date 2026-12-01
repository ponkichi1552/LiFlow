import type { DocumentReference, Firestore } from 'firebase/firestore';
import type { parseSharedCloudGroup } from '../../features/sharing/cloud-contract';
import type { SharingDeliveryRelay } from './firestore-delivery';

import type { RecoveryLockAction, SignedV2RecoveryLock } from '../../features/sharing/v2/recovery-lock.ts';

export type WriteRecoveryLock = (action: RecoveryLockAction, lock: SignedV2RecoveryLock, checkCurrent: () => void) => Promise<void>;

export interface SharingCloudContext {
  firestore: Firestore; userId: string; checkAccount: () => void;
  /** Enable only against verified Rules supporting ownerRecoveryV1. Existing deployments make no new path reads. */
  recoveryEnabled?: boolean;
  writeRecoveryLock?: WriteRecoveryLock;
  deliveryRelay?: () => SharingDeliveryRelay | undefined;
  reference: (groupId: string) => DocumentReference;
  readGroup: (groupId: string) => Promise<ReturnType<typeof parseSharedCloudGroup>>;
}
