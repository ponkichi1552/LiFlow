import type { LocalDate } from '@/domain/shared/types';
import type { V2GroupScreenModel } from '../sharing/v2/controller';
import type { V2PlannedOccurrence, V2SubjectPlan } from '../sharing/v2/common-plan';
import { sharedLocalDate } from '../sharing/group-clock.ts';
import { v2CanShowCompletion } from '../sharing/v2-ui/round-visibility.ts';
import type { SharedCompletionTarget } from './completion-command';
import { supportsHistoryOnlyCompletions } from '../sharing/v2/payload-schema.ts';
import { v2HistoryOnlyCompletionId } from '../sharing/v2/history-only-completion.ts';

type Slot = { round: V2PlannedOccurrence; subject: V2SubjectPlan };
type RecordRow = {
  key: string; checked: boolean; locked: boolean; overdue?: boolean; status?: string; target: SharedCompletionTarget;
};

export function sharedChoreRecordTargets(model: V2GroupScreenModel, day: LocalDate) {
  const { plan, viewerUserId } = model;
  const rows = new Map<string, RecordRow>();
  if (!plan.initialized || !plan.members.some(member => member.active && member.userId === viewerUserId)) return rows;
  const slots = new Map<string, Slot>();
  const available = new Map<string, Slot[]>();
  const overdue = new Map<string, Slot>();
  const configurations = new Map(model.configurations.map(entry => [entry.choreId, entry.candidates.map(candidate => candidate.operationId)]));
  const makeRow = ({ round, subject }: Slot, checked: boolean, observedCompletionIds: string[], status?: string): RecordRow => ({
    key: `shared:${subject.id}`, checked, locked: checked && !observedCompletionIds.length, status,
    target: { kind: 'shared', ref: { choreId: round.choreId, anchorDate: round.anchorDate, ruleVersion: round.ruleVersion,
      subjectUserId: subject.subjectUserId, expectedConfigurationIds: configurations.get(round.choreId), expectedTimeZone: plan.timeZone },
      expectedAssigneeIds: subject.assigneeIds, observedCompletionIds },
  });
  const availableRow = (slot: Slot) => {
    const assignees = slot.subject.assigneeIds;
    const substitutes = assignees.length > 0 && !assignees.includes(viewerUserId);
    return makeRow(slot, false, [], substitutes ? plan.policy?.allowSubstitution ? '代行' : '代行・承認が必要' : undefined);
  };
  for (const round of plan.occurrences) for (const subject of round.subjects) {
    const slot = { round, subject };
    slots.set(subject.id, slot);
    if (!round.activeInPeriod || round.assignmentConflictIds.length || !subject.required
      || subject.subjectUserId !== null && subject.subjectUserId !== viewerUserId
      || subject.completed || subject.pendingCompletionIds.length
      || subject.formalDate.kind === 'conflict' || subject.formalDate.kind === 'review'
      || day < subject.executionWindowStart
      || subject.formalDate.kind === 'manual' && subject.formalDate.mode === 'fixed'
        && subject.formalDate.target.precision !== 'interval' && subject.suggestedDate !== day) continue;
    if (day > subject.executionWindowEnd) {
      if (day === plan.range.asOfDate && subject.automaticBacklog === 'pending' && subject.formalDate.kind === 'automatic') overdue.set(round.choreId, slot);
      continue;
    }
    const candidates = available.get(round.choreId) ?? [];
    candidates.push(slot);
    available.set(round.choreId, candidates);
  }
  for (const [id, candidates] of available) {
    const dated = candidates.filter(({ round, subject }) => day === (subject.formalDate.kind === 'manual' ? subject.suggestedDate : round.anchorDate));
    const slot = dated.length === 1 ? dated[0] : candidates.length === 1 ? candidates[0] : undefined;
    if (!slot) continue;
    rows.set(id, availableRow(slot));
  }
  for (const [id, slot] of overdue) {
    if (!available.has(id)) rows.set(id, { ...availableRow(slot), overdue: true });
  }
  const sameDay = new Map<string, typeof plan.history>();
  const ownHistoryOnly = new Map<string, string[]>();
  for (const record of plan.history) {
    if (record.historyOnly) {
      if (record.active && record.recorderUserId === viewerUserId && record.anchorDate === day) {
        const ids = ownHistoryOnly.get(record.choreId) ?? [];
        ids.push(record.operationId); ownHistoryOnly.set(record.choreId, ids);
      }
      continue;
    }
    if (!record.active || record.outcome !== 'completed' || record.acceptance === 'rejected'
      || record.subjectUserId !== null && record.subjectUserId !== viewerUserId
      || !v2CanShowCompletion(model, record) || sharedLocalDate(new Date(record.performedAt), plan.timeZone) !== day) continue;
    const records = sameDay.get(record.choreId) ?? [];
    records.push(record);
    sameDay.set(record.choreId, records);
  }
  for (const [id, records] of sameDay) {
    const own = records.filter(record => record.recorderUserId === viewerUserId);
    const record = (own.length ? own : records).at(-1)!;
    const slot = slots.get(record.subjectOccurrenceId);
    if (!slot) continue;
    const targets = own.filter(entry => entry.subjectOccurrenceId === record.subjectOccurrenceId).map(entry => entry.operationId);
    rows.set(id, makeRow(slot, true, targets, record.acceptance === 'pending' ? '承認待ち' : undefined));
  }
  for (const slot of slots.values()) {
    const { round, subject } = slot;
    const retained = subject.retainedCompletion;
    if (!rows.get(round.choreId)?.checked && retained?.completedDate === day
      && (retained.recorderUserIds.includes(viewerUserId) || (subject.subjectUserId === null || subject.subjectUserId === viewerUserId)
        && (plan.policy?.showCompletionStatus || !subject.assigneeIds.length || subject.assigneeIds.includes(viewerUserId)))) {
      rows.set(round.choreId, makeRow(slot, true, []));
    }
  }
  if (supportsHistoryOnlyCompletions(plan.algorithm)) {
    const eligible = model.historyOnly?.date === day ? model.historyOnly.choreIds
      : day === plan.range.asOfDate ? plan.chores.filter(chore => !configurations.get(chore.id)?.length && !chore.archived).map(chore => chore.id) : [];
    for (const id of new Set([...eligible, ...ownHistoryOnly.keys()])) {
      const operationIds = ownHistoryOnly.get(id) ?? [];
      if (rows.has(id) && !operationIds.length) continue;
      rows.set(id, { key: `shared:${v2HistoryOnlyCompletionId(plan.groupId, id, day, viewerUserId)}`, checked: operationIds.length > 0, locked: false,
        target: { kind: 'shared', ref: { historyOnly: true, choreId: id, anchorDate: day, subjectUserId: viewerUserId, expectedTimeZone: plan.timeZone },
          observedCompletionIds: operationIds } });
    }
  }
  return rows;
}
