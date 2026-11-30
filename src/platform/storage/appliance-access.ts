import type { Appliance } from '../../features/appliance-care/contracts';
import { sharedDocumentDigest } from '../../features/sharing/crypto.ts';

export type LocalAppliance = Appliance & { localOwnerUid?: string | null };

export function canReadLocalAppliance(owner: string | null | undefined, viewer: string | null | undefined) {
  return owner == null || Boolean(owner && owner === viewer);
}

export function visibleLocalAppliances(appliances: readonly LocalAppliance[], viewer: string | null | undefined) {
  return appliances.filter(appliance => canReadLocalAppliance(appliance.localOwnerUid, viewer));
}

export type ManualReadScope =
  | { kind: 'appliance'; id: string; owner: string | null }
  | { kind: 'shared'; id: string; owner: string; groupId: string }
  | { kind: 'analysis'; id: string; owner: string };

export function retainedApplianceId(owner: string, groupId: string, applianceId: string) {
  return `retained-appliance.source.${sharedDocumentDigest([owner, groupId, applianceId])}`;
}
