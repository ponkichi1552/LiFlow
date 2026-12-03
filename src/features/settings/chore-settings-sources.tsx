import { router } from 'expo-router';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { WorkspaceContext } from '@/contexts/workspace-context';
import { usePersonalSettingsData } from '@/hooks/use-personal-settings-data';
import { resetAllChoreSchedules, setChoresEnabled } from '@/platform/storage/repository';
import { ScheduleResetAction } from '@/components/schedule-reset-action';
import type { SharingSelection } from '../sharing/workspace-selection';
import { palette, typography } from '@/components/planner-ui';
import { GroupIcon, PersonIcon } from '@/components/group-icon';
import { plannerColorsForScheme } from '@/components/planner-theme';
import { ChoreToggleList } from './chore-toggle-list';
import { useGroupChoreSettings } from './use-group-chore-settings';
import { personalChoiceSourceId } from './group-personal-chore-choices';
import { SettingsAction } from '@/components/settings-controls';
import { hasChoreScheduleSettings } from '@/domain/chores/cycle-policy';
import { canConfigureChoreSchedule } from '@/features/chores/manual-calendar-recipes';
import { V2WasteScreen } from '../sharing/v2-ui/waste-screen';
import type { V2MutationOutcome } from '../sharing/v2-ui/mutation-outcome';

export type ChoreSettingsSource = 'personal' | 'group';
type ChoreSettingsLayout = (content: ReactNode, add?: ReactNode) => ReactNode;
const inlineLayout: ChoreSettingsLayout = content => content;
export function useChoreSettingsGroup(group?: SharingSelection) {
  const context = useContext(WorkspaceContext);
  const record = context?.group;
  const available = record && record.userId === context?.userId && ['active', 'creating'].includes(record.status) && (!group || record.groupId === group.groupId);
  return available ? record : undefined;
}
export function ChoreSettingsSourcePicker({ value, onChange, disabled = false }: {
  value: ChoreSettingsSource; onChange(source: ChoreSettingsSource): void; disabled?: boolean;
}) {
  const colors = plannerColorsForScheme(useColorScheme());
  return <View accessibilityRole="tablist" accessibilityLabel="家事設定の対象" style={styles.picker}>
    {(['personal', 'group'] as const).map(source => <Pressable key={source} accessibilityRole="tab" accessibilityLabel={source === 'personal' ? '個人用の家事設定' : 'グループ用の家事設定'}
      accessibilityState={{ selected: value === source, disabled }} disabled={disabled} onPress={() => onChange(source)}
      style={({ pressed }) => [styles.tab, { borderBottomColor: value === source ? colors.accent : colors.border }, pressed && { backgroundColor: colors.accentSoft }]}>
      <View aria-hidden>{source === 'personal' ? <PersonIcon size={17} /> : <GroupIcon size={22} />}</View>
      <Text style={[styles.tabText, value === source && { color: colors.accent, fontWeight: '700' }]}>{source === 'personal' ? '個人用' : 'グループ用'}</Text>
    </Pressable>)}
  </View>;
}

/** A controlled source lets the standalone page keep its selector outside the scroll area. */
export function ChoreSettingsSources({ first = 'personal', group, source, onPendingChange, renderPage }: {
  first?: ChoreSettingsSource; group?: SharingSelection; source?: ChoreSettingsSource; onPendingChange?(pending: boolean): void;
  renderPage?: ChoreSettingsLayout;
}) {
  const record = useChoreSettingsGroup(group);
  const [selected, setSelected] = useState(first);
  const [personalExpanded, setPersonalExpanded] = useState<Set<string>>(new Set());
  const [groupExpanded, setGroupExpanded] = useState<Set<string>>(new Set());
  const pendingChanged = (value: boolean) => { onPendingChange?.(value); };
  const groupPane = record ? <GroupChoreSettings key={`${record.userId}:${record.groupId}:${record.localGeneration}`} selection={record}
    expanded={groupExpanded} setExpanded={setGroupExpanded} onPendingChange={pendingChanged} includeWaste={Boolean(group)} renderPage={renderPage} /> : null;
  if (group) return groupPane;
  const active = record ? source ?? selected : 'personal';
  const pane = active === 'group' ? groupPane : <PersonalChoreSettings shared={Boolean(record)} expanded={personalExpanded} setExpanded={setPersonalExpanded} onPendingChange={pendingChanged} renderPage={renderPage} />;
  if (renderPage) return pane;
  return <View style={styles.body}>
    {record && source === undefined ? <ChoreSettingsSourcePicker value={active} onChange={setSelected} /> : null}
    {pane}
  </View>;
}

type PaneProps = Pick<Parameters<typeof ChoreToggleList>[0], 'expanded' | 'setExpanded' | 'onPendingChange'> & { renderPage?: ChoreSettingsLayout };
function PersonalChoreSettings({ shared = false, expanded, setExpanded, onPendingChange, renderPage }: PaneProps & { shared?: boolean }) {
  const data = usePersonalSettingsData();
  const layout = renderPage ?? inlineLayout;
  if (!data.snapshot) return layout(<View style={styles.body}>{data.error ? <>
    <Text accessibilityRole="alert" style={styles.error}>{data.error}</Text>
    <SettingsAction title="家事の設定を再読込" placement="page" onPress={() => void data.refresh()} />
  </> : <Text style={styles.hint}>設定を読み込んでいます。</Text>}</View>);
  const add = <SettingsAction title="家事を追加" accessibilityLabel="新しい個人家事を追加" intent="primary" placement="page" compact={false} onPress={() => router.push('/settings/add-chore')} />;
  const readyToEnable = new Set(data.snapshot.chores.filter(hasChoreScheduleSettings).map(chore => chore.id));
  return layout(<View style={styles.body}>{shared ? <Text style={styles.hint}>共通の家事はグループ設定を優先</Text> : null}
    <ChoreToggleList chores={data.snapshot.chores.filter(canConfigureChoreSchedule)} expanded={expanded} setExpanded={setExpanded} personalSelection onPendingChange={onPendingChange}
      requiresSchedule={id => !readyToEnable.has(id)}
      save={async (ids, enabled) => {
        await setChoresEnabled(data.database, ids, enabled);
        await data.refresh();
        return { refreshed: !data.readError() };
      }}
      retryRead={async () => { await data.refresh({ settingsOnly: true }); return !data.readError(); }}
      onOpen={id => router.push({ pathname: '/settings/chore/[id]', params: { id, source: 'personal' } })} />
    {!renderPage ? add : null}
    <ScheduleResetAction all onReset={async () => {
      onPendingChange?.(true);
      try {
      await resetAllChoreSchedules(data.database);
      await data.refresh();
      if (data.readError()) throw new Error(data.readError()!);
    } finally { onPendingChange?.(false); }
    }} />
  </View>, renderPage ? add : undefined);
}

function GroupChoreSettings({ selection, expanded, setExpanded, onPendingChange, includeWaste = false, renderPage }: PaneProps & { selection: SharingSelection; includeWaste?: boolean }) {
  const data = useGroupChoreSettings(selection, includeWaste);
  const layout = renderPage ?? inlineLayout;
  const [choreBusy, setChoreBusy] = useState(false);
  const choreSaving = useRef(false);
  const [wasteBusy, setWasteBusy] = useState(false);
  const wasteSaving = useRef(false);
  const pendingChanged = (pending: boolean) => {
    choreSaving.current = pending;
    setChoreBusy(pending);
    onPendingChange?.(pending);
  };
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const value = data.snapshot;
  if (!value) return layout(<View style={styles.body}>{data.loading ? <ActivityIndicator color={palette.accentControl} /> : <>
    <Text accessibilityRole="alert" style={styles.error}>{data.error}</Text>
    <SettingsAction title="グループの家事設定を再読込" placement="page" onPress={() => void data.source.refresh()} /></>}</View>);
  const readOnly = value.model.viewerUserId !== value.model.adminUserId;
  const configured = new Set(value.model.configurations.filter(row => row.configuration || row.candidates.length).map(row => row.choreId));
  const open = (id: string) => {
    const personalId = personalChoiceSourceId(id);
    router.push({ pathname: '/settings/chore/[id]', params: personalId
      ? { id: personalId, source: 'personal' }
      : { id, source: 'shared', groupId: selection.groupId } });
  };
  const performWaste = async (work: () => Promise<unknown>): Promise<V2MutationOutcome> => {
    if (wasteSaving.current || choreSaving.current) return { committed: false, refreshed: false, error: new Error('変更を保存中です。') };
    wasteSaving.current = true; setWasteBusy(true); onPendingChange?.(true);
    try { return await data.source.perform(work); }
    finally {
      wasteSaving.current = false;
      if (alive.current) {
      setWasteBusy(false);
      onPendingChange?.(false);
    }
    }
  };
  const add = <SettingsAction title="家事を追加" accessibilityLabel="新しい共有家事を追加" intent="primary" placement="page" compact={false} onPress={() => router.push('/group-v2/add-chore')} />;
  const groupChores = [...value.model.plan.chores, ...(value.personalChoices ?? [])];
  const readyToEnable = new Set(groupChores.filter(chore => configured.has(chore.id) || hasChoreScheduleSettings(chore)).map(chore => chore.id));
  return layout(<View style={styles.body}>{readOnly ? <Text style={styles.hint}>有効・無効と周期は管理者が変更できます。</Text> : null}
    {value.personalChoicesError ? <><Text accessibilityRole="alert" style={styles.error}>{value.personalChoicesError}</Text>
      <SettingsAction title="追加できる家事を再読込" placement="page" onPress={() => void data.source.refresh()} /></> : null}
    <ChoreToggleList chores={groupChores.filter(chore => readyToEnable.has(chore.id) || canConfigureChoreSchedule(chore))}
      expanded={expanded} setExpanded={setExpanded} readOnly={readOnly || wasteBusy} onPendingChange={pendingChanged}
      requiresSchedule={id => !readyToEnable.has(id)}
      save={data.source.saveEnabled} retryRead={async () => {
        await data.source.refresh();
        return !data.source.getSnapshot().error;
      }}
      onOpen={open} pendingGroupAddition={id => Boolean(personalChoiceSourceId(id))} />
    {!renderPage ? add : null}
    {!readOnly ? <ScheduleResetAction all disabled={wasteBusy} onReset={async () => {
      pendingChanged(true);
      try { await data.source.resetSchedules(); } finally { pendingChanged(false); }
    }} /> : null}
    {includeWaste ? <View style={{ gap: 12, marginTop: 20 }}><Text accessibilityRole="header" style={[typography.label, { color: palette.ink, fontWeight: '600' }]}>ゴミ収集日</Text>
      <V2WasteScreen embedded model={value.model} actions={value.workspace.session.controller.actions} busy={wasteBusy || choreBusy} perform={performWaste} onBack={() => {}} />
    </View> : null}
  </View>, renderPage ? add : undefined);
}
const styles = StyleSheet.create({
  body: { gap: 10 }, picker: { flexDirection: 'row', gap: 10 },
  tab: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, borderBottomWidth: 2 },
  tabText: { ...typography.label, color: palette.muted },
  hint: { ...typography.caption, color: palette.muted }, error: { ...typography.caption, color: palette.warning },
});
