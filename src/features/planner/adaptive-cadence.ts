import type { ChoreDefinition, FrequencyMode } from '../../domain/chores/types';
import type { AdaptiveHistoryState } from '../../domain/scheduling/adaptive/history';
import { personalCadenceUsesHistory } from '../../domain/scheduling/adaptive/history.ts';
import { roundedAdaptiveDays } from '../../domain/scheduling/adaptive/models.ts';
import { personalAdaptiveNextIntervalDays, personalAdaptiveRepresentativeDays } from '../../domain/scheduling/adaptive/personal-models.ts';
import { adaptiveWindowRadius } from '../../domain/scheduling/adaptive/placement.ts';
import { choreCadenceLabel } from '../../domain/chores/cycle-policy.ts';
import type { AdaptiveRoundPlacement } from '../../domain/scheduling/adaptive/placement';
import { personalDayReason, type ScheduledDayReason } from './scheduled-day-reason.ts';
import type { LocalDate } from '../../domain/shared/types';
import type { PersonalAdaptiveModel } from '../../domain/scheduling/adaptive/personal-models';

/** Derived display only. Never persist learned parameters in a user override or a shared definition. */
export interface PersonalCadenceView { mode: FrequencyMode; days: number | null; label: string; automatic: boolean; windowRadiusDays: number; calendarModel?: PersonalAdaptiveModel; dayReason?: ScheduledDayReason; fixedRecordDate?: LocalDate; lastPlanCompletionDate?: LocalDate }
export function personalFixedRecordDate(chore: ChoreDefinition, plan?: AdaptiveRoundPlacement | null) {
  const schedule = chore.personalSchedule;
  return plan?.manualDate ?? (schedule?.calendarTiming || schedule?.once || schedule?.monthlyDay ? plan?.recommendedDate ?? schedule.startDate : undefined);
}
export function personalCadenceView(chore: ChoreDefinition, state: AdaptiveHistoryState, plan?: AdaptiveRoundPlacement | null): PersonalCadenceView {
  const model = state.model;
  const anchor = state.lastPlanCompletion?.date ?? state.policy.planningAnchorDate;
  const days = model ? roundedAdaptiveDays(anchor ? personalAdaptiveNextIntervalDays(model, anchor, model.method === 'monthlyDate' ? state.lastPlanCompletion?.ruleDate : undefined) : personalAdaptiveRepresentativeDays(model)) : null;
  const learning = personalCadenceUsesHistory(state.policy);
  const label = !model ? learning ? '履歴から提案' : choreCadenceLabel(chore, state.policy.mode)
    : model.method === 'monthlyDate' ? `毎月${model.day}日`
    : model.method === 'weekly' ? `${model.weeks === 1 ? '毎週' : `${model.weeks}週間ごとの`}${['月', '火', '水', '木', '金', '土', '日'][model.weekday - 1]}曜日`
      : model.method === 'monthEnd' ? model.months === 1 ? '毎月末' : `${model.months}か月ごとの月末`
        : model.method === 'alternating' ? `${roundedAdaptiveDays(model.even)}日・${roundedAdaptiveDays(model.odd)}日ごと`
          : days === 1 ? '毎日' : `${days}日ごと`;
  const dayReason = personalDayReason(plan);
  const fixedRecordDate = personalFixedRecordDate(chore, plan);
  return { ...(fixedRecordDate ? { fixedRecordDate } : {}), ...(state.lastPlanCompletion ? { lastPlanCompletionDate: state.lastPlanCompletion.date } : {}),
    mode: state.policy.mode, days, label, ...(dayReason ? { dayReason } : {}), automatic: !chore.personalSchedule?.once && state.policy.fixedDays === null && model?.method !== 'monthlyDate', ...(model ? { calendarModel: { ...model } } : {}),
    windowRadiusDays: chore.userWindowRadiusDays ?? (learning || days === null ? 0 : adaptiveWindowRadius(days)) };
}
