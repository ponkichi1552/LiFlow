import { router } from 'expo-router';
import { RecordChoreScreen } from '@/features/planner/record-chore-screen';
import { backOrReplace } from '@/features/settings/settings-back';
import { useWorkspace } from '@/hooks/use-workspace';
import { useWorkspaceDisplay } from '@/features/sharing/v2-ui/workspace-data';

export default function RecordChoreRoute() {
  const workspace = useWorkspace();
  const display = useWorkspaceDisplay();
  const selected = (workspace.active?.protocol === 2 ? workspace.active : null) ?? workspace.startupDisplay?.record;
  const shared = workspace.ready && selected && selected.userId === workspace.userId && display.sharedCompletion
    ? { userId: selected.userId, groupId: selected.groupId,
      generation: workspace.group?.localGeneration ?? workspace.startupDisplay?.record.localGeneration,
      initial: display.peek()?.model, loadSession: display.loadSession, runtime: display.sharedCompletion } : undefined;
  return <RecordChoreScreen onBack={() => backOrReplace(router, '/')}
    shared={shared}
    onPersonalSetup={() => router.push({ pathname: '/settings', params: { section: 'personal-setup' } })} />;
}
