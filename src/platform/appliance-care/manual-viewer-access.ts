import { getSharingServices, isSharingConfigured } from '../sharing/firebase-services';

export function isCurrentManualViewer(owner: string | null) {
  if (owner === null) return true;
  try { return isSharingConfigured() && getSharingServices().auth.currentUser?.uid === owner; }
  catch { return false; }
}
