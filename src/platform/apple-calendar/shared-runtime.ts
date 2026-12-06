import { getAppleCalendarGateway } from './binding';
import type { createV2EventRepository } from '../storage/sharing-v2-events';
import { createSharedCalendarExportStore } from '../storage/sharing-v2-calendar-export';
import { createAppleSharedExport } from './shared';
export function nativeSharedApple(input: {
  userId: string;
  groupId: string;
  repository: ReturnType<typeof createV2EventRepository>;
  assertAccess(): Promise<void>;
}) {
  const gateway = getAppleCalendarGateway();
  if (!gateway) return null;
  return createAppleSharedExport(
    {
      owner: input.userId,
      group: input.groupId,
      assertAccess: input.assertAccess,
      local: input.repository.withPrivateStorage,
      readItems: createSharedCalendarExportStore(input.repository).readItems,
    },
    gateway
  );
}
