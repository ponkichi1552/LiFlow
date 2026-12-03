import { router, useLocalSearchParams } from 'expo-router';
import { useContext } from 'react';
import { WorkspaceContext } from '@/contexts/workspace-context';
import { PlannerLoadState } from '@/components/planner-load-state';
import { backOrReplace } from './settings-back';
import { SelectedGroupChoreSettings } from './group-chore-settings-screen';

export function GroupHistoryScreen() {
  const context = useContext(WorkspaceContext);
  const params = useLocalSearchParams<{ groupId: string; choreId?: string }>();
  const back = () => backOrReplace(router, '/sharing');
  if (!context?.ready || !context.group && context.restoration === 'waiting') return <PlannerLoadState title="実施履歴"
    message="所属グループを確認中…" error={null} onBack={back} onEdgeBack={back} />;
  const record = context.group;
  if (!context.userId || !record || typeof params.groupId !== 'string' || record.userId !== context.userId ||
    record.groupId !== params.groupId || !['active', 'creating'].includes(record.status)) return <PlannerLoadState title="実施履歴"
      message="履歴を読み込んでいます。" error="このグループの参加状態を確認してください。" onBack={back} onEdgeBack={back} />;
  const opened = context.active?.userId === context.userId && context.active.groupId === params.groupId ? context.active : undefined;
  return <SelectedGroupChoreSettings key={JSON.stringify([record.userId, record.groupId, record.localGeneration])}
    userId={record.userId} groupId={record.groupId} choreId={typeof params.choreId === 'string' ? params.choreId : ''}
    initialView="history" initialWorkspace={opened} />;
}
