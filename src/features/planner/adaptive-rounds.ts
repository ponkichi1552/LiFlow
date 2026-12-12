import type { ChoreDefinition, ChoreScheduleEntry } from '../../domain/chores/types';
import type { LocalDate } from '../../domain/shared/types';
import { daysBetween, addDays } from '../../domain/scheduling/local-date.ts';
import type { AdaptiveHistoryPolicy, AdaptiveHistoryState } from '../../domain/scheduling/adaptive/history';
import type { AdaptiveRoundPlacement, AdaptivePlacementLoad, AdaptivePlacementTask } from '../../domain/scheduling/adaptive/placement';
import { initialAdaptiveBaseDate, placeAdaptiveRounds } from '../../domain/scheduling/adaptive/placement.ts';
import { personalAdaptiveRepresentativeDays, personalAdaptiveNextIntervalDays, predictPersonalAdaptiveDate, personalAdaptiveModelIsDaily } from '../../domain/scheduling/adaptive/personal-models.ts';
import type { PersonalAdaptiveRoundPlacement } from '../../domain/scheduling/adaptive/personal-models';
import type { prepareAdaptivePlacementInput } from './adaptive-input';
import { personalChoreUsesWeather, personalLaundryDryingWindow } from '../weather/chore-weather.ts';
import { monthlyDateOnOrAfter, monthlyIntervalAt } from '../../domain/chores/personal-schedule.ts';
import { calendarChorePlacement } from '../../domain/chores/calendar-timing.ts';

export interface AdaptiveRoundRequest {
  roundId: string; chore: ChoreDefinition; state: AdaptiveHistoryState; previous: PersonalAdaptiveRoundPlacement | null;
  trigger: 'initial' | 'replan' | 'settings' | 'complete' | 'undo';
  retainFeasibleSlot?: boolean;
  /** A whole-mode update protects today's/tomorrow's existing round, unlike a direct individual edit. */
  globalModeChange?: boolean;
}

export function personalAdaptiveSearchesNearby(chore: ChoreDefinition, policy: AdaptiveHistoryPolicy) {
  const schedule = policy.schedule;
  return policy.fixedDays === null && chore.userWindowRadiusDays === undefined
    && !schedule?.once && schedule?.monthlyDay === undefined && !schedule?.calendarTiming;
}

export function personalAdaptiveSearchesNextWeeklySlot(chore: ChoreDefinition, state: AdaptiveHistoryState) {
  const { model, policy } = state;
  if (!(state.validUnitCount >= 4) || state.lastPlanCompletion?.origin !== 'personal'
    || policy.kind !== 'personal' || policy.fixedDays !== null || policy.schedule || chore.userWindowRadiusDays !== undefined
    || !model || model.method === 'monthlyDate' || model.method === 'monthEnd' || personalAdaptiveModelIsDaily(model)
    || chore.estimatedMinutes === undefined || chore.applianceId || chore.applianceCareSource || personalChoreUsesWeather(chore)
    || state.placementFallback || state.cadenceRecommendation?.reference.recoveredAfterExpiry) return false;
  const initial = policy.initialDays[policy.mode];
  return initial !== null && initial >= 2 && initial <= 10;
}

/** These are allocation slots, never a requested user start time or a new calendar event. */
export function planPersonalAdaptiveRounds(input: {
  requests: readonly AdaptiveRoundRequest[]; geometry: ReturnType<typeof prepareAdaptivePlacementInput>;
  spreadInitialLightChores?: boolean; ownerId: string; today: LocalDate; now: number; fixedLoads: readonly AdaptivePlacementLoad[]; fingerprint(value: unknown): string;
}): Map<string, PersonalAdaptiveRoundPlacement> {
  const ruleBases = new Map<string, LocalDate>();
  const recommendations = new Map<string, NonNullable<AdaptiveHistoryState['cadenceRecommendation']>>();
  const lateReceiptWindows = new Set<string>();
  const tasks: AdaptivePlacementTask[] = input.requests.map(request => {
    const { state, chore, previous, trigger, roundId } = request; const model = state.model;
    if (!model || !state.policy.enabled || state.policy.kind !== 'personal') throw new Error('定期型の個人家事を確認してください。');
    if (chore.estimatedMinutes !== undefined && (!Number.isFinite(chore.estimatedMinutes) || chore.estimatedMinutes <= 0)) throw new Error('家事の実作業時間を確認してください。');
    if (chore.estimatedMinutes === undefined && !chore.applianceId && !chore.applianceCareSource) throw new Error('家事の実作業時間が未定義です。');
    const schedule = state.policy.schedule;
    const completion = state.lastPlanCompletion;
    const anchor = completion && (!schedule || completion.date >= schedule.startDate || completion.ruleDate && completion.ruleDate >= schedule.startDate) ? completion.date
      : schedule ? undefined : state.policy.planningAnchorDate;
    // History already advances the adopted model's calendar phase. The last
    // completion may still carry a rule date issued by a different model.
    let periodDays = anchor ? personalAdaptiveNextIntervalDays(model, anchor, model.method === 'monthlyDate' ? completion?.ruleDate : undefined) : personalAdaptiveRepresentativeDays(model);
    const baseDate = anchor ? predictPersonalAdaptiveDate(model, anchor, model.method === 'monthlyDate' ? completion?.ruleDate : undefined)
      : schedule ? schedule.monthlyDay !== undefined ? monthlyDateOnOrAfter(schedule.startDate, schedule.monthlyDay) : schedule.startDate
        : previous?.originalBaseDate ?? initialAdaptiveBaseDate({ today: input.today, periodDays, ownerId: input.ownerId,
        choreId: chore.id, version: state.policy.version, fingerprint: input.fingerprint });
    if (model.method === 'monthlyDate') periodDays = monthlyIntervalAt(baseDate, model.day);
    const newlyInitial = !anchor && !previous && !schedule;
    const purpose = newlyInitial ? 'initial' : trigger === 'replan' || trigger === 'settings' && request.globalModeChange ? 'automatic' : 'nextRound';
    const fixedDaily = !state.learnedBaseDate && personalAdaptiveModelIsDaily(model);
    const protectedRound = previous && purpose === 'automatic' && (fixedDaily || previous.recommendedDate <= addDays(input.today, 1));
    const automaticDate = anchor && !protectedRound && !previous?.manualDate && !schedule?.calendarTiming;
    const retainedRecommendation: AdaptiveHistoryState['cadenceRecommendation'] = trigger === 'replan' && previous?.cadenceReference
      ? { date: previous.originalBaseDate, reference: previous.cadenceReference } : undefined;
    const explicitWidth = chore.userWindowRadiusDays;
    const keepOrdinary = explicitWidth === undefined && state.cadenceRecommendation?.confirmedMonthSlot
      && (personalChoreUsesWeather(chore) || chore.applianceId || chore.applianceCareSource);
    const candidate = keepOrdinary ? state.placementFallback?.originalRecommendation : state.cadenceRecommendation ?? retainedRecommendation;
    // A zero-width window can keep its width while the next automatic completion moves past an observed weekly break.
    const confirmedWeeklyBreak = trigger === 'complete' && !previous && fixedDaily && explicitWidth === 0
      && state.policy.fixedDays === null && !schedule && state.cadenceRecommendation?.confirmedWeeklyBreak === true
      && state.cadenceRecommendation.reference.radius === 0;
    const matchingWindow = explicitWidth !== undefined && !fixedDaily && state.policy.initialDays[state.policy.mode] !== 1
      && state.policy.fixedDays === null && !schedule && candidate?.reference.radius === explicitWidth;
    const maximumAdjustment = candidate?.restoredBeforeWeeklyAnchor ? 14 : candidate?.confirmedMonthSlot || candidate?.confirmedCycle ? 7
      : candidate?.restoredAlternatingSlot ? 4 : candidate?.restoredWeeklySlot ? 3 : 2;
    const repeatedSingleDay = candidate?.confirmedCycle && explicitWidth === 0 && candidate.reference.radius === 0
      && state.policy.fixedDays === null && !schedule;
    const freshRecommendation = (matchingWindow || repeatedSingleDay) && trigger === 'complete' && !previous && state.cadenceRecommendation
      && (!candidate?.confirmedMonthSlot || chore.customPersonal && !personalChoreUsesWeather(chore))
      && Math.abs(daysBetween(baseDate, state.cadenceRecommendation.date)) <= maximumAdjustment
      && addDays(baseDate, -explicitWidth) > input.today && addDays(state.cadenceRecommendation.date, -explicitWidth) > input.today;
    const retainedMatchingWindow = matchingWindow && trigger === 'replan' && previous?.cadenceReference?.radius === explicitWidth
      && candidate?.date === previous.originalBaseDate;
    const allowsRecommendation = explicitWidth === undefined || candidate?.reference.recoveredAfterExpiry === true || confirmedWeeklyBreak
      || freshRecommendation || retainedMatchingWindow;
    const recommendation = automaticDate && !previous?.manualTime && allowsRecommendation ? candidate : undefined;
    const regularDate = automaticDate && explicitWidth === undefined ? state.regularBaseDate : undefined;
    const allocationDate = recommendation?.lateReceiptOriginalDate ?? recommendation?.date;
    const preferredDate = state.learnedBaseDate ?? allocationDate ?? regularDate;
    if (recommendation) {
      recommendations.set(roundId, recommendation);
      if (trigger === 'complete' && !previous && recommendation.lateReceiptOriginalDate === input.today) lateReceiptWindows.add(roundId);
    }
    if (!state.learnedBaseDate && preferredDate && preferredDate !== baseDate) ruleBases.set(roundId, baseDate);
    const preferHolidayWithinWindow = chore.holidayPriority === true && chore.load !== 'heavy' && input.geometry.holidaysConfigured
      && ((trigger === 'complete' && !previous) || trigger === 'replan')
      && state.policy.fixedDays === null && !schedule && state.lastPlanCompletion?.origin === 'personal'
      && !recommendation?.reference.recoveredAfterExpiry;
    return { id: roundId, choreId: chore.id, baseDate: preferredDate ?? baseDate, periodDays, minutes: chore.estimatedMinutes ?? null, load: chore.load,
      purpose, retainFeasibleSlot: request.retainFeasibleSlot, ...(previous ? { previous } : {}), ...(anchor ? { lastCompletedDate: anchor } : {}), fixedDaily,
      searchNearbyIfBlocked: Boolean(anchor) && personalAdaptiveSearchesNearby(chore, state.policy),
      searchWeeklyIfBooked: Boolean((trigger === 'complete' && !previous || trigger === 'replan')
        && !previous?.manualTime && !recommendation?.reference.recoveredAfterExpiry
        && personalAdaptiveSearchesNextWeeklySlot(chore, state)),
      windowRadiusDays: chore.userWindowRadiusDays ?? (state.learnedBaseDate ? 0 : undefined),
      holidayPriority: chore.holidayPriority, preferHolidayWithinWindow, weatherSensitive: personalChoreUsesWeather(chore), outdoorDrying: personalLaundryDryingWindow(chore) };
  });
  const explicit = new Map<string, AdaptiveRoundPlacement>();
  for (const [i, request] of input.requests.entries()) {
    // A date or time chosen for this occurrence remains a fixed load on automatic replanning.
    if (request.previous?.manualDate && request.previous.manualDate === request.previous.recommendedDate
      && (!request.previous.slot || request.previous.manualTime) && request.previous.id === request.roundId
      && request.state.policy.kind === 'personal' && !request.state.policy.schedule
      && (request.trigger === 'replan' || request.trigger === 'settings' && request.globalModeChange)) {
      explicit.set(request.roundId, request.previous);
      continue;
    }
    const timing = request.state.policy.schedule?.calendarTiming; if (!timing) continue;
    const previous = request.previous;
    explicit.set(request.roundId, previous && (request.trigger === 'replan' || request.trigger === 'undo') ? previous : calendarChorePlacement(request.roundId, tasks[i].baseDate, timing, true));
  }
  const fixedLoads = [...input.fixedLoads, ...tasks.flatMap(task => {
    const plan = explicit.get(task.id);
    return plan ? [{ roundId: task.id, date: plan.recommendedDate, minutes: task.minutes, load: task.load, slot: plan.slot }] : [];
  })];
  const plans = placeAdaptiveRounds({ ...input.geometry, tasks: tasks.filter(task => !explicit.has(task.id)), today: input.today, now: input.now, fixedLoads,
    spreadInitialLightChores: input.spreadInitialLightChores });
  return new Map([...explicit, ...plans.map(plan => {
    const ruleBaseDate = ruleBases.get(plan.id);
    const recommendation = recommendations.get(plan.id);
    const allocationDate = recommendation?.lateReceiptOriginalDate ?? recommendation?.date;
    const window = plan.displayedWindow;
    // The ordinary allocator already picked a date and reserved its time. Extend only a newly
    // shown window with an elapsed day, keeping every reachable date and the selected slot.
    const adjusted = lateReceiptWindows.has(plan.id) && window
      && window.from < input.today && plan.recommendedDate >= input.today && daysBetween(window.from, window.through) === 2;
    return [plan.id, { ...plan,
      ...(adjusted ? { placedBaseDate: addDays(input.today, 1),
        displayedWindow: { from: input.today, through: addDays(input.today, 2) } } : {}),
      ...(ruleBaseDate ? { ruleBaseDate } : {}),
      ...(recommendation && allocationDate === plan.originalBaseDate ? { cadenceReference: recommendation.reference } : {}) }] as const;
  })]);
}

/** Project one durable pending round. Passage of time changes its status, never its identity or model. */
export function adaptiveRoundEntry(input: { chore: ChoreDefinition; plan: AdaptiveRoundPlacement | null;
  state: AdaptiveHistoryState; today: LocalDate; assignedMemberIds: readonly string[] }): ChoreScheduleEntry | null {
  const { chore, plan, state, today } = input;
  if (!plan || !chore.enabled || chore.archived) return null;
  const windowStart = plan.displayedWindow?.from ?? plan.recommendedDate;
  const windowEnd = plan.displayedWindow?.through ?? plan.recommendedDate;
  return { id: plan.id, householdId: chore.householdId, choreId: chore.id, cycleBaseDate: plan.originalBaseDate,
    windowStart, windowEnd, suggestedDate: plan.recommendedDate, ...(plan.manualTime && plan.slot ? { calendarTime: { ...plan.slot } } : {}), ...(plan.calendarTimeIssue ? { calendarTimeIssue: true } : {}),
    status: today > windowEnd ? 'overdue' : today >= windowStart ? 'inWindow' : !state.lastPlanCompletion && !state.policy.planningAnchorDate ? 'initialPending' : 'scheduled',
    assignedMemberIds: [...input.assignedMemberIds], ...(today > windowEnd ? { overdueDays: daysBetween(windowEnd, today) } : {}) };
}

/** Existing pending plans on/before tomorrow cannot be recruited by automatic reallocation. */
export function adaptiveRoundIsProtected(plan: AdaptiveRoundPlacement, today: LocalDate, fixedDaily: boolean) {
  return Boolean(plan.manualDate) || fixedDaily || plan.recommendedDate <= addDays(today, 1);
}
