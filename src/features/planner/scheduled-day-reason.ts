import type { AdaptiveRoundPlacement } from '../../domain/scheduling/adaptive/placement';
import { formatJapaneseDate } from '../../domain/scheduling/local-date.ts';
import type { LocalDate } from '../../domain/shared/types';
import type { V2PlannedOccurrence } from '../sharing/v2/common-plan';

export interface GuideSchedule { scheduleId: string; scheduleDate: LocalDate }
export interface ScheduledDayReason extends GuideSchedule { text: string }

export function personalDayReason(plan?: AdaptiveRoundPlacement | null): ScheduledDayReason | undefined {
  if (!plan) return;
  const date = formatJapaneseDate(plan.recommendedDate);
  let text: string;
  if (plan.manualDate === plan.recommendedDate) {
    text = `${date}が実施日に指定されています。`;
  } else if (plan.manualDate || plan.manualTime) {
    return;
  } else if (plan.fallback && !plan.slot && plan.recommendedDate === plan.originalBaseDate) {
    text = `作業する時間帯が未定のため、基準日の${date}を使いました。`;
  } else if (!plan.fallback && plan.slot) {
    const minutes = (plan.slot.end - plan.slot.start) / 60_000;
    if (!Number.isSafeInteger(minutes) || minutes <= 0) return;
    text = `${date}に${minutes}分続けて作業する時間が取れました。`;
  } else {
    return;
  }
  return { scheduleId: plan.id, scheduleDate: plan.recommendedDate, text };
}

export function personalGuideDayReason(reason: ScheduledDayReason | undefined, id?: string, date?: string) {
  return reason && reason.scheduleId === id && reason.scheduleDate === date ? reason.text : undefined;
}

export function sharedGuideDayReason(rounds: readonly V2PlannedOccurrence[], viewerId: string, choreId: string, schedule: GuideSchedule) {
  const { scheduleId, scheduleDate } = schedule;
  for (const round of rounds) {
    if (round.choreId !== choreId || !round.activeInPeriod) continue;
    const subject = round.subjects.find(item => item.id === scheduleId);
    if (!subject || subject.completed || subject.suggestedDate !== scheduleDate || subject.cooldownSuppressed
      || subject.dependencyBlocked || subject.requestReviewIds.length || subject.pendingCompletionIds.length) continue;
    const owns = subject.subjectUserId !== null ? subject.subjectUserId === viewerId
      : !round.assigneeIds.length || round.assigneeIds.includes(viewerId);
    if (owns && subject.formalDate.kind === 'manual' && subject.formalDate.mode !== 'deadline') {
      return `共有の実施日が${formatJapaneseDate(subject.suggestedDate)}に指定されています。`;
    }
  }
}
