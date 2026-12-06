import type { ActiveFamilyKey, FamilyKeyFloor } from './active-family-keys.ts';
import type { WrappedGroupKey } from './crypto.ts';
import type { SignedSharedRoster } from './roster.ts';
import type { EncryptedSharedSnapshot } from './snapshots.ts';

export const ACCOUNT_DELETION_HANDOVER_MAX_BYTES = 6 * 1024 * 1024;
export const ACCOUNT_DELETION_HANDOVER_MAX_CHUNKS = 256;

export type AccountDeletionHandoverPosition = {
  rosterDigest: string;
  familyFloor?: FamilyKeyFloor;
  headSequence: number;
  snapshotId: string | null;
};

export type AccountDeletionGroupAction = { action: 'leave'; groupId: string }
  | { action: 'close'; groupId: string; roster: SignedSharedRoster }
  | { action: 'transfer'; groupId: string; roster: SignedSharedRoster; previousSnapshotId: string | null;
      keys: (WrappedGroupKey | ActiveFamilyKey)[]; snapshot: EncryptedSharedSnapshot };
