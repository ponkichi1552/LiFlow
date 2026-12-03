import { choreHistoryCutoff } from '../../../domain/chores/history-retention.ts';
import { addDays } from '../../../domain/scheduling/local-date.ts';
import type { LocalDate } from '../../../domain/shared/types.ts';
import { sharedDocumentDigest } from '../crypto.ts';
import { sharedLocalDate } from '../group-clock.ts';
import type { SharedOperation } from '../operations.ts';
import { v2ConfigurationTimeline } from './configuration-timeline.ts';
import type { V2HistoryView } from './history-view.ts';

export interface V2HistoryOnlyReference {
  historyOnly: true;
  choreId: string;
  anchorDate: LocalDate;
  subjectUserId: string;
  expectedTimeZone: string;
}

export function v2HistoryOnlyCompletionId(groupId: string, choreId: string, date: LocalDate, userId: string) {
  return `history.${sharedDocumentDigest([groupId, choreId, date, userId])}`;
}

export function v2AllowsHistoryOnlyCompletion(view: V2HistoryView, at: SharedOperation, choreId: string, date: LocalDate) {
  if (view.field('chore', choreId, '$alive', at)?.value !== true || view.field('chore', choreId, 'archived', at)?.value === true) return false;
  const effective = v2ConfigurationTimeline(view, choreId, at).find(slice => slice.from <= date && (!slice.through || date <= slice.through));
  if (!effective) return true;
  if (effective.review || !effective.configuration) return false;
  const config = effective.configuration;
  return config.active === false || config.once === true && date > addDays(config.anchorDate, config.windowAfterDays);
}

export function v2HistoryOnlyDateMatches(date: LocalDate, performedAt: string, recordedAt: string, zone: string) {
  const today = sharedLocalDate(new Date(recordedAt), zone);
  return date >= choreHistoryCutoff(today) && date <= today && date === sharedLocalDate(new Date(performedAt), zone);
}
