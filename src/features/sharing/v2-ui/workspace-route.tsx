import { useEffect } from 'react';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { AppButton, BackButton, Card, Page, typography } from '../../../components/planner-ui';
import { Text } from 'react-native';
import { PlannerLoadState } from '../../../components/planner-load-state';
import { useWorkspace } from '../../../hooks/use-workspace';
import { usePlannerData } from '../../../hooks/use-planner-data';
import { V2GroupScreen } from './group-screen';
import { readOptionsForView, workspaceViewHasBack, type V2GroupScreenProps } from './group-screen';
import { useWorkspaceDisplay } from './workspace-data';
import { sharingFailureMessage } from '@/platform/sharing/workspaces';
import { calendarRegistrationDate } from '../../calendar/registration-date';
import { useLocalCalendar } from '../../calendar/use-local-calendar';
import { usePersonalApplianceLibrary } from '../../appliance-care/personal-appliance-library';
import type { SQLiteDatabase } from 'expo-sqlite';

function ApplianceWorkspaceScreen(props: V2GroupScreenProps) {
  const personal = usePersonalApplianceLibrary();
  return <V2GroupScreen {...props} applianceScope={props.applianceScope && { ...props.applianceScope, personal }} />;
}

function CalendarWorkspaceScreen({ database, ...props }: V2GroupScreenProps & { database: SQLiteDatabase }) {
  const localCalendar = useLocalCalendar(database);
  return <V2GroupScreen {...props} localCalendar={localCalendar} />;
}

/** Only an explicitly selected, authenticated v2 workspace reaches these controls. */
export function V2WorkspaceRoute({ view }: { view: V2GroupScreenProps['view'] }) {
  const context = useWorkspace();
  const { database: personalDatabase, snapshot: personalSnapshot, refresh: refreshPersonal, readError: readPersonalError } = usePlannerData({ personal: true });
  const router = useRouter();
  const params = useLocalSearchParams<{ groupId?: string; choreId?: string; occurrenceId?: string; subjectId?: string; anchorDate?: string; targetDate?: string; applianceId?: string; workId?: string; source?: string; productName?: string; returnTo?: string; scheduleId?: string; scheduleDate?: string }>();
  const navigation = useNavigation() as { addListener(event: 'tabPress', callback: () => void): () => void };
  useEffect(() => {
    if (view !== 'chores' && view !== 'guide') return;
    return navigation.addListener('tabPress', () => router.setParams({ choreId: undefined, source: undefined, returnTo: undefined, scheduleId: undefined, scheduleDate: undefined }));
  }, [navigation, router, view]);
  const active = context.active?.protocol === 2 ? context.active : null;
  const { loadSession, subscribe, peek, sharedCompletion, personalCompletion, invalidate } = useWorkspaceDisplay();
  const selected = active ?? context.startupDisplay?.record;
  const back = () => {
    if (view === 'guide') {
      if (params.returnTo === 'home') router.navigate('/(tabs)');
      else if (params.returnTo === 'calendar') router.navigate('/(tabs)/explore');
      else router.setParams({ choreId: undefined, source: undefined, returnTo: undefined, scheduleId: undefined, scheduleDate: undefined });
    } else if (view !== 'home' && router.canGoBack()) router.back();
    else router.replace('/sharing');
  };
  if (!context.ready || !selected && context.restoration === 'waiting') return <PlannerLoadState
    message="所属グループを確認中…" error={null} onBack={workspaceViewHasBack(view, params.choreId) ? back : undefined} />;
  if (!selected || selected.userId !== context.userId || (params.groupId !== undefined && params.groupId !== selected.groupId)) return <Page header={workspaceViewHasBack(view, params.choreId) ? <BackButton onPress={back} /> : undefined}><Card><Text style={typography.body}>所属グループを確認してください。</Text>
    <AppButton title="共有グループへ" onPress={() => router.replace('/sharing')} /></Card></Page>;
  const text = (value: unknown) => typeof value === 'string' ? value : undefined;
  const scheduleId = text(params.scheduleId);
  const scheduleDate = calendarRegistrationDate(params.scheduleDate);
  const guideSchedule = view === 'guide' && (params.returnTo === 'home' || params.returnTo === 'calendar') && scheduleId && scheduleDate
    ? { scheduleId, scheduleDate } : undefined;
  const focus = text(params.anchorDate); const anchorContext = focus ? { anchorDate: focus } : {};
  const record = context.group;
  const Screen = view === 'calendar' ? CalendarWorkspaceScreen : view === 'appliances' ? ApplianceWorkspaceScreen : V2GroupScreen;
  return <Screen key={`${selected.userId}:${selected.groupId}:${context.group?.localGeneration ?? 'initial'}`} database={personalDatabase} purpose="workspace" view={view} loadSession={loadSession} subscribe={subscribe} sharedCompletion={sharedCompletion} personalCompletion={personalCompletion} invalidateCompletionDisplay={invalidate} lifecycleManaged initialDisplay={peek(readOptionsForView(view, focus, text(params.choreId), text(params.applianceId)))}
    onCalendarNavigate={tab => router.navigate(({ home: '/(tabs)', calendar: '/(tabs)/explore', chores: '/(tabs)/guide', appliances: '/(tabs)/manual' } as const)[tab])}
    workspaceName={record?.displayName} workspaceError={context.error ?? (view !== 'home' && view !== 'calendar' && record?.lastErrorCode
      ? sharingFailureMessage({ code: record.lastErrorCode }) : undefined)}
    anchorDate={focus} targetDate={text(params.targetDate)} calendarAdd={view === 'addChore' && params.returnTo === 'calendar'} choreId={text(params.choreId)} occurrenceId={text(params.occurrenceId)} subjectId={text(params.subjectId)} applianceId={text(params.applianceId)}
    analysisDatabase={personalDatabase} analysisWorkId={text(params.workId)}
    personalHistoryPending={view === 'history' && !params.choreId && !personalSnapshot}
    personalHistoryError={view === 'history' && !params.choreId && !personalSnapshot ? readPersonalError?.() : undefined}
    onRetryPersonalHistory={refreshPersonal}
    applianceScope={view === 'appliances' ? { userId: selected.userId, groupId: selected.groupId, personal: null } : undefined}
    personalGuide={personalSnapshot ? { snapshot: personalSnapshot, database: personalDatabase, refresh: refreshPersonal, readError: readPersonalError } : undefined} guideSource={text(params.source) === 'personal' ? 'personal' : 'shared'}
    guideSchedule={guideSchedule}
    onGuide={(choreId, source, schedule) => router.navigate({ pathname: '/(tabs)/guide', params: { choreId, source, scheduleId: schedule?.scheduleId, scheduleDate: schedule?.scheduleDate, returnTo: view === 'home' ? 'home' : view === 'calendar' ? 'calendar' : undefined } })}
    onManage={() => router.push({ pathname: '/sharing/group/[groupId]', params: { groupId: selected.groupId } })}
    onPersonalSetup={() => router.push({ pathname: '/settings', params: { section: 'personal-setup' } })}
    onBack={back}
    onRound={(occurrenceId, subjectId, anchorDate) => router.push({ pathname: '/group-v2/round', params: { occurrenceId, subjectId, ...(anchorDate ? { anchorDate } : anchorContext) } })}
    onDate={(occurrenceId, subjectId, targetDate, anchorDate) => router.push({ pathname: '/group-v2/date', params: { occurrenceId, subjectId, ...anchorContext, ...(anchorDate ? { anchorDate } : {}), ...(targetDate ? { targetDate } : {}) } })}
    onAssignment={(occurrenceId, subjectId, day) => router.push({ pathname: '/group-v2/assignment', params: { occurrenceId, ...(subjectId ? { subjectId } : {}), ...(day ? { anchorDate: day } : anchorContext) } })}
    onConfiguration={(choreId) => router.push({ pathname: '/group-v2/configuration', params: { choreId } })}
    onDetails={(choreId) => router.push({ pathname: '/group-v2/details', params: { choreId } })}
    onChoreCreated={(choreId) => { if (params.returnTo === 'calendar') router.back(); else router.replace({ pathname: '/group-v2/details', params: { choreId } }); }}
    onManageChores={() => router.navigate('/(tabs)/guide')} onAddChore={date => router.push({ pathname: '/group-v2/add-chore', params: date ? { anchorDate: date, returnTo: 'calendar' } : {} })}
    onGroupPolicy={() => router.push('/group-v2/group-rules')}
    onNotifications={() => router.push('/group-v2/notifications')}
    onGoogleTasks={() => router.push('/group-v2/google-tasks')}
    onPersonalCopy={() => router.push('/group-v2/personal-copy')}
    onWaste={() => router.push('/group-v2/waste')}
    onAppliances={() => router.navigate('/(tabs)/manual')}
    onAppliance={(applianceId) => router.push({ pathname: '/group-v2/appliance', params: { applianceId } })}
    onApplianceReview={(applianceId, workId) => router.push({ pathname: '/manual/shared-review', params: { ...(applianceId ? { applianceId } : {}), ...(workId ? { workId } : {}) } })}
    onPersonalAppliance={id => router.push({ pathname: '/manual/appliances/[id]', params: { id, returnTo: '/manual' } })}
    onPersonalApplianceReview={(applianceId, workId) => router.push({ pathname: '/manual/appliance-care', params: { applianceId, ...(workId ? { workId } : {}), returnTo: '/manual' } })}
    onDateRights={(choreId) => router.push({ pathname: '/group-v2/date-rights', params: { choreId } })}
    onCalendar={() => router.navigate('/(tabs)/explore')} onHistory={() => router.push('/group-v2/history')}
    onRequests={() => router.push('/group-v2/requests')} onAssignmentRequests={() => router.push('/group-v2/assignment-requests')} />;
}
