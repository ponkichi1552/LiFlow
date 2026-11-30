import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { AppButton, palette, typography } from '../../components/planner-ui';
import { formatJapaneseDate } from '../../domain/scheduling/local-date';
import { customRecurrenceLabel, validateCustomRecurrence } from '../../domain/calendar/recurrence';
import { googleImportedEvent } from './google-event-import';
import { minuteLabel, recurrenceLabel, type EventDraft } from './events';
import type { PersonalGoogleCalendarSync } from './personal-google-sync';

export type GoogleCalendarConflict = Awaited<ReturnType<PersonalGoogleCalendarSync['readConflicts']>>[number];
export type GoogleConflictChoice = 'local' | 'google';

function exactRecurrenceLabel(value: EventDraft) {
  if (value.recurrence !== 'custom' || !value.customRecurrence) return recurrenceLabel(value);
  const rule = validateCustomRecurrence(value.customRecurrence);
  if (rule.unit === 'month' && rule.on === 'dates' && rule.days.length > 5) {
    const period = rule.interval === 1 ? '毎月' : `${rule.interval}か月ごと`;
    return `${period}（${rule.days.join('・')}日）`;
  }
  return customRecurrenceLabel(rule, value.startDate);
}

export function GoogleConflictComparison({ row, onChoose, busy = false }: {
  row: GoogleCalendarConflict; onChoose?: (choice: GoogleConflictChoice) => void; busy?: boolean;
}) {
  const compact = Boolean(onChoose);
  const canceled = row.remote.status === 'cancelled';
  let google: EventDraft | undefined;
  if (!canceled) {
    try { google = googleImportedEvent(row.remote, row.local?.categoryId ?? 'personal', row.local?.timeZone); } catch { /* Keep the original Google values visible below. */ }
  }
  const local = row.local;
  const showTimeZone = !compact || !local || !google || local.timeZone !== google.timeZone;
  const commonDay = compact && local && google && local.startDate === local.endDate && google.startDate === google.endDate
    && local.startDate === google.startDate ? formatJapaneseDate(local.startDate, { year: true }) : null;
  const recurrencePatternDiffers = !local || !google || exactRecurrenceLabel(local) !== exactRecurrenceLabel(google);
  const recurrence = (value: EventDraft) => (recurrencePatternDiffers ? exactRecurrenceLabel(value) : recurrenceLabel(value))
    + (value.untilDate ? ` · ${formatJapaneseDate(value.untilDate, { year: true })}まで` : '');
  const clock = (value: EventDraft) => {
    const time = `${minuteLabel(value.startMinute)}〜${minuteLabel(value.endMinute)}${showTimeZone ? `（${value.timeZone}）` : ''}`;
    if (commonDay) return value.allDay ? '終日' : time;
    const date = formatJapaneseDate(value.startDate, { year: true });
    if (value.allDay) return value.startDate === value.endDate ? `${date} · 終日` : `${date}〜${formatJapaneseDate(value.endDate, { year: true })} · 終日`;
    const end = value.endDate === value.startDate ? minuteLabel(value.endMinute) : `${formatJapaneseDate(value.endDate, { year: true })} ${minuteLabel(value.endMinute)}`;
    return `${date} ${minuteLabel(value.startMinute)}〜${end}${showTimeZone ? `（${value.timeZone}）` : ''}`;
  };
  const showLocation = local?.location !== (google?.location ?? row.remote.location ?? '');
  const showNotes = local?.notes !== (google?.notes ?? row.remote.description ?? '');
  const showRepeat = !google || (local ? recurrencePatternDiffers || local.untilDate !== google.untilDate : google.recurrence !== 'none');
  const remoteTitle = google?.title ?? row.remote.summary ?? '無題の予定';
  const remoteClock = google ? clock(google) : [row.remote.start?.date ?? row.remote.start?.dateTime, row.remote.end?.date ?? row.remote.end?.dateTime].filter(Boolean).join('〜');
  const localClock = local ? clock(local) : '';
  const titlesDiffer = Boolean(local && !canceled && local.title !== remoteTitle);
  const showTitle = !compact || titlesDiffer;
  const showClock = !compact || canceled || !local || localClock !== remoteClock;
  const commonTitle = titlesDiffer ? null : local?.title || (canceled ? row.remote.summary || '削除した予定' : remoteTitle);
  const commonClock = commonDay ? [commonDay, !showClock && localClock].filter(Boolean).join(' ') : !showClock ? localClock : null;
  const body = { ...typography.caption, color: palette.ink };
  const divider = { borderTopWidth: 1, borderColor: palette.border, paddingTop: 8 };
  const candidate = (name: 'Google' | 'LiFlow', choice: GoogleConflictChoice, primary: ReactNode, details: ReactNode, separated: boolean) =>
    <View style={[{ gap: 3 }, separated && divider]}>
      <View style={compact ? { flexDirection: 'row', alignItems: 'center', gap: 10 } : undefined}>
        <View style={[{ gap: 3 }, compact && { flex: 1, minWidth: 0 }]}>
          <Text style={{ ...typography.label, fontWeight: compact ? '600' : '400', color: palette.ink }}>{name}</Text>
          {primary}
        </View>
        {onChoose && (choice === 'google' || row.canKeepLocal) ? <AppButton title="採用" accessibilityLabel={`${name}を採用`}
          variant="secondary" compact disabled={busy} onPress={() => onChoose(choice)} /> : null}
      </View>
      {details}
    </View>;
  const app = candidate('LiFlow', 'local', local ? <>
    {showTitle && <Text style={body}>{local.title}</Text>}
    {showClock && <Text style={body}>{localClock}</Text>}
  </> : <Text style={body}>削除</Text>, local ? <>
    {showLocation && <Text style={body}>場所　{local.location || 'なし'}</Text>}
    {showNotes && <Text style={body}>メモ　{local.notes || 'なし'}</Text>}
    {showRepeat && <Text style={body}>{recurrence(local)}</Text>}
  </> : null, compact);
  const googleCandidate = candidate('Google', 'google', canceled ? <Text style={body}>削除</Text> : <>
        {showTitle && <Text style={body}>{remoteTitle}</Text>}
        {showClock && remoteClock ? <Text style={body}>{remoteClock}</Text> : null}
      </>, canceled ? null : <>
        {showLocation && <Text style={body}>場所　{(google?.location ?? row.remote.location) || 'なし'}</Text>}
        {showNotes && <Text style={body}>メモ　{(google?.notes ?? row.remote.description) || 'なし'}</Text>}
        {showRepeat && <Text style={body}>{google ? recurrence(google) : row.remote.recurrence?.length ? 'Google上で繰り返しを確認してください。' : '繰り返さない'}</Text>}
      </>, !compact);
  if (!compact) return <>{app}{googleCandidate}</>;
  return <>
    {commonTitle ? <Text style={{ ...typography.body, color: palette.ink, fontWeight: '600' }}>{commonTitle}</Text> : null}
    {commonClock ? <Text style={{ ...typography.caption, color: palette.muted }}>{commonClock}</Text> : null}
    {googleCandidate}{app}
  </>;
}
