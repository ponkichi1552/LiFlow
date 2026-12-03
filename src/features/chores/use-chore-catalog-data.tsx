import { useContext } from 'react';
import { WorkspaceContext } from '@/contexts/workspace-context';
import { usePersonalSettingsData } from '@/hooks/use-personal-settings-data';
import { usePlannerData } from '@/hooks/use-planner-data';
import { sharedRepositoryAdapter } from '@/platform/storage/shared-repository-adapter';

/** Personal guides need saved definitions before their adaptive schedule is ready. */
export function useChoreCatalogData(personal: boolean) {
  const workspace = useContext(WorkspaceContext);
  const planner = usePlannerData({ personal });
  const local = !planner.snapshot?.sharing && !sharedRepositoryAdapter(planner.database)
    && (personal || !workspace?.active && !workspace?.startupDisplay);
  const needsDefinitions = local && (!planner.snapshot || Boolean(planner.error));
  const definitions = usePersonalSettingsData({ enabled: needsDefinitions });
  const data = needsDefinitions ? definitions : planner;
  const householdId = needsDefinitions ? definitions.snapshot?.settings.householdId ?? planner.snapshot?.household.id : planner.snapshot?.household.id;
  return { ...data, householdId, personalCadences: planner.snapshot?.personalCadences };
}
