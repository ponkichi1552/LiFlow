import type { ComponentProps } from 'react';
import { Text } from 'react-native';
import { palette, typography } from '../../components/planner-ui';
import { SettingsGroup } from '../../components/settings-controls';
import { V2DateRequests } from './v2-ui/date-requests';
import { V2AssignmentRequests, visibleV2AssignmentRequests } from './v2-ui/assignment-requests';

type DateRequestProps = ComponentProps<typeof V2DateRequests>;
type AssignmentRequestProps = ComponentProps<typeof V2AssignmentRequests>;

export function GroupRequestLists({ model, actions, busy, run, readOwnCalendar, onResolve, readFailed }: {
  model: DateRequestProps['model']; actions: DateRequestProps['actions'] & AssignmentRequestProps['actions'];
  busy: boolean; run: DateRequestProps['run']; readOwnCalendar?: DateRequestProps['readOwnCalendar'];
  onResolve?: AssignmentRequestProps['onResolve']; readFailed?: boolean;
}) {
  const hasDates = model.requests.length > 0;
  const hasAssignments = visibleV2AssignmentRequests(model).length > 0;
  if (!hasDates && !hasAssignments) return readFailed ? null : <Text style={[typography.caption, { color: palette.muted }]}>申請はありません。</Text>;
  return <>
    {hasDates ? <SettingsGroup title="日時変更"><V2DateRequests embedded model={model} actions={actions} busy={busy} run={run} readOwnCalendar={readOwnCalendar} /></SettingsGroup> : null}
    {hasAssignments ? <SettingsGroup title="担当変更"><V2AssignmentRequests embedded model={model} actions={actions} busy={busy} run={run} onResolve={onResolve} /></SettingsGroup> : null}
  </>;
}
