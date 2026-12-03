import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { WorkspaceContext } from '@/contexts/workspace-context';
import { openSharedWorkspace, subscribeSharingChanges } from '@/platform/sharing/workspaces';
import type { SharedWorkspace } from '@/platform/sharing/workspace-types';
import { NavigationSwipeExclusion, NavigationSwipeSurface } from '@/components/navigation-swipe-surface';
import { GroupChoreBack } from './group-chore-back';
import { PlannerLoadState } from '@/components/planner-load-state';
import { createV2SettingsSession } from './group-chore-settings-source';
import { V2GroupScreen } from '../sharing/v2-ui/group-screen';
import { readOptionsForView, type V2GroupScreenProps } from '../sharing/v2-ui/group-screen';
import { useOptionalWorkspaceDisplay } from '../sharing/v2-ui/workspace-data';
import type { ChoreAudienceSelection } from '../chores/audience-selection';
import { backOrReplace } from './settings-back';

export function GroupChoreSettingsScreen() {
  const context = useContext(WorkspaceContext);
  const params = useLocalSearchParams<{ id: string; groupId: string; matchName?: string; matchCategory?: string }>();
  const back = () => backOrReplace(router, '/sharing');
  if (!context?.ready || !context.group && context.restoration === 'waiting') return <PlannerLoadState title="グループの家事設定"
    message="所属グループを確認中…" error={null} onBack={back} onEdgeBack={back} />;
  if (!context.userId || typeof params.groupId !== 'string' || typeof params.id !== 'string'
    || !(context.group?.userId === context.userId && context.group.groupId === params.groupId && ['active', 'creating'].includes(context.group.status))) {
    return <PlannerLoadState title="グループの家事設定" message="所属グループを確認してください。" error="このグループは現在編集できません。" onBack={back} onEdgeBack={back} />;
  }
  const selection = typeof params.matchName === 'string' && typeof params.matchCategory === 'string'
    ? { name: params.matchName, category: params.matchCategory } : undefined;
  const opened = context.active?.userId === context.userId && context.active.groupId === params.groupId ? context.active : undefined;
  return <SelectedGroupChoreSettings key={JSON.stringify([context.userId, params.groupId, context.group.localGeneration])} userId={context.userId} groupId={params.groupId} choreId={params.id} selection={selection} initialWorkspace={opened} />;
}
export function SelectedGroupChoreSettings({ userId, groupId, choreId, selection, initialView = 'details', initialWorkspace }: { userId: string; groupId: string; choreId: string; selection?: ChoreAudienceSelection; initialView?: 'details' | 'history'; initialWorkspace?: SharedWorkspace }) {
  const display = useOptionalWorkspaceDisplay();
  const [workspace, setWorkspace] = useState<SharedWorkspace | null>(display?.workspace?.userId === userId && display.workspace.groupId === groupId ? display.workspace
    : initialWorkspace?.userId === userId && initialWorkspace.groupId === groupId ? initialWorkspace : null);
  const [error, setError] = useState<string | null>(null); const [retry, setRetry] = useState(0);
  const back = () => backOrReplace(router, { pathname: '/sharing/group/[groupId]', params: { groupId } });
  useEffect(() => {
    let current = true;
    void openSharedWorkspace({ userId, groupId }).then(async value => {
      await value.record(); if (current) { setWorkspace(value); setError(null); }
    }).catch(cause => { if (current) setError(cause instanceof Error ? cause.message : 'グループを読み込めませんでした。'); });
    return () => { current = false; };
  }, [userId, groupId, retry]);
  const title = initialView === 'history' ? '実施履歴' : 'グループの家事設定';
  if (!workspace) return <PlannerLoadState title={title} message={initialView === 'history' ? '履歴を読み込んでいます。' : '設定を読み込んでいます。'} error={error} retry={async () => setRetry(value => value + 1)} onBack={back} onEdgeBack={back} />;
  if (workspace.protocol === 2) return <V2GroupChoreSettings workspace={workspace} choreId={choreId} selection={selection} initialView={initialView} onExit={back} />;
  return <PlannerLoadState title={title} message="所属グループを確認中…" error="共有グループの引き継ぎが必要です。" onBack={back} onEdgeBack={back} retryTitle="共有グループを開く" retry={async () => router.replace('/sharing')} />;
}
/** A detached editor always targets the named group, including when another workspace is open. */
function V2GroupChoreSettings({ workspace, choreId, selection, initialView, onExit }: { workspace: Extract<SharedWorkspace, { protocol: 2 }>; choreId: string; selection?: ChoreAudienceSelection; initialView: 'details' | 'history'; onExit(): void }) {
  const binding = useOptionalWorkspaceDisplay();
  const display = binding?.workspace === workspace ? binding : null;
  const [view, setView] = useState<V2GroupScreenProps['view']>(initialView);
  const loadSession = useCallback(async () => {
    await workspace.record();
    return display ? display.loadSession() : createV2SettingsSession(workspace);
  }, [workspace, display]);
  const subscribe = useCallback((refresh: () => void) => display ? display.subscribe(refresh) : subscribeSharingChanges(scope => {
    if (scope?.userId === workspace.userId && scope.groupId === workspace.groupId) refresh();
  }), [workspace, display]);
  const editorBack = useRef<(() => void) | null>(null);
  const registerBack = useCallback((action: () => void) => {
    editorBack.current = action;
    return () => { if (editorBack.current === action) editorBack.current = null; };
  }, []);
  const openConfiguration = useCallback(() => setView('configuration'), []);
  const onBack = () => {
    if (view === initialView) onExit();
    else setView(view === 'details' ? initialView : 'details');
  };
  const previous = () => (editorBack.current ?? onBack)();
  return <GroupChoreBack.Provider value={registerBack}><NavigationSwipeExclusion style={{ flex: 1 }}>
    <NavigationSwipeSurface onPrevious={previous}><V2GroupScreen purpose="workspace" view={view} choreId={choreId} settingsSelection={selection} loadSession={loadSession} subscribe={subscribe} lifecycleManaged={Boolean(display)} initialDisplay={display?.peek(readOptionsForView(view, undefined, choreId))}
    onBack={onBack} onConfiguration={openConfiguration} onHistory={() => setView('history')} onDetails={() => setView('details')}
    onGroupPolicy={() => setView('groupPolicy')} onDateRights={() => setView('dateRights')} /></NavigationSwipeSurface>
  </NavigationSwipeExclusion></GroupChoreBack.Provider>;
}
