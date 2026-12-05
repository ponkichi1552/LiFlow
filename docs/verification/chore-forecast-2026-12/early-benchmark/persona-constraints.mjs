import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const DAY_MS = 86_400_000;

function civilDay(date, offset) {
  return new Date(Date.parse(date) + offset * DAY_MS).toISOString().slice(0, 10);
}

function daysBetween(start, end) {
  return (Date.parse(end) - Date.parse(start)) / DAY_MS;
}

function datesFrom(start, length) {
  return Array.from({ length }, (_, offset) => civilDay(start, offset));
}

function evening(date) {
  return `${date}T19:15:00+09:00`;
}

function seededRandom(seed) {
  let state = 2166136261;
  for (const character of String(seed)) {
    state = Math.imul(state ^ character.codePointAt(0), 16777619);
  }
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function intervalSeries(seed, start, count, gaps) {
  const random = seededRandom(seed);
  const dates = [start];
  while (dates.length < count) {
    const gap = gaps[Math.floor(random() * gaps.length)];
    dates.push(civilDay(dates.at(-1), gap));
  }
  return dates;
}

// Placement is evaluated from an externally supplied nominal due date, separately from its prediction.
function placement(anchorDate, horizonDays, isAvailable, reason, details = {}) {
  const candidateDates = datesFrom(anchorDate, horizonDays);
  const allowedDates = candidateDates.filter(isAvailable);
  return {
    anchorDate,
    candidateDates,
    allowedDates,
    expectedDate: allowedDates[0] ?? null,
    reason,
    ...details,
  };
}

function completionEvent(date, id, properties) {
  const event = {
    id,
    date,
    actualDate: date,
    desiredDate: null,
    loggedDate: date,
    recordedAt: evening(date),
    actor: 'self',
    recorded: true,
    scopeId: 'tracked-chore',
    completeness: 'full',
    ...properties,
  };
  if (!event.recorded) {
    event.loggedDate = null;
    event.recordedAt = null;
  }
  return event;
}

function loggedDates(observations, cutoff) {
  return [...new Set(observations
    .filter(({ recorded, recordedAt }) => recorded && (cutoff === undefined || recordedAt <= cutoff))
    .map(({ loggedDate }) => loggedDate))].sort();
}

function observedSeries(groundTruthDays, context, describeEvent = () => ({})) {
  const observations = groundTruthDays.map((date, index) => completionEvent(date, `completion-${index + 1}`, describeEvent(date, index)));
  return {
    days: loggedDates(observations),
    context: {
      timeZone: 'Asia/Tokyo',
      groundTruthDays,
      observations,
      constraints: [],
      placementCases: [],
      forecastCases: [],
      relatedEvents: [],
      weatherForecasts: [],
      weatherObservations: [],
      ...context,
    },
  };
}

function changingRainForecast(placementCase) {
  const { anchorDate, candidateDates, allowedDates } = placementCase;
  const issuedAt = evening(civilDay(anchorDate, -1));
  const revisedAt = evening(civilDay(anchorDate, 1));
  const initialDates = candidateDates.slice(0, 5);
  const initialDryDate = civilDay(anchorDate, 2);
  const initialForecast = initialDates.map((validForDate) => ({
    issuedAt,
    validForDate,
    outdoorDryingExpected: validForDate >= initialDryDate,
  }));
  const revisedForecast = candidateDates.slice(2, 7).map((validForDate) => ({
    issuedAt: revisedAt,
    validForDate,
    outdoorDryingExpected: allowedDates.includes(validForDate),
  }));
  placementCase.asOfAt = issuedAt;
  placementCase.forecastAllowedDates = initialForecast
    .filter(({ outdoorDryingExpected }) => outdoorDryingExpected)
    .map(({ validForDate }) => validForDate);
  return [...initialForecast, ...revisedForecast];
}

function interruptedSeries(seed, { start, count, gaps, chore, interruptions, context = {} }) {
  const groundTruthDays = [];
  const constraints = [];
  const placementCases = [];
  const weatherForecasts = [];
  const weatherObservations = [];
  const desiredDateByCompletion = new Map();
  let nextStart = start;
  for (const [index, interruption] of interruptions.entries()) {
    const { precedingCompletions, nominalGap, delayDays, horizonDays, kind, reason, attributes, forecastRain } = interruption;
    groundTruthDays.push(...intervalSeries(`${seed}:${index}`, nextStart, precedingCompletions, gaps));
    const anchorDate = civilDay(groundTruthDays.at(-1), nominalGap);
    nextStart = civilDay(anchorDate, delayDays);
    desiredDateByCompletion.set(nextStart, anchorDate);
    constraints.push(...datesFrom(anchorDate, delayDays).map((date) => ({
      date,
      kind,
      blocking: true,
      ...attributes,
    })));
    const placementCase = placement(anchorDate, horizonDays, (date) => date >= nextStart, reason);
    if (forecastRain) {
      weatherForecasts.push(...changingRainForecast(placementCase));
      weatherObservations.push(...placementCase.candidateDates.map((date) => ({
        date,
        outdoorDryingPossible: date >= nextStart,
        precipitation: date < nextStart ? 'rain' : 'none',
      })));
    }
    placementCases.push(placementCase);
  }
  groundTruthDays.push(...intervalSeries(`${seed}:resume`, nextStart, count - groundTruthDays.length, gaps));
  return observedSeries(groundTruthDays, {
    chore,
    constraints,
    placementCases,
    weatherForecasts,
    weatherObservations,
    ...context,
  }, (date) => ({ desiredDate: desiredDateByCompletion.get(date) ?? null }));
}

function laundryWhenHomeInDaylight(seed) {
  const start = '2025-04-05';
  const targetDates = intervalSeries(seed, start, 42, [2, 3, 3, 4]);
  const groundTruthDays = [];
  const desiredDays = [];
  const constraints = [];
  const placementCases = [];
  const canHangOutdoors = (date) => {
    const week = Math.floor(daysBetween(start, date) / 7);
    const weekday = new Date(date).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    const alternatingWednesday = week % 2 === 0 ? weekday !== 3 : weekday === 3;
    return weekend || alternatingWednesday;
  };
  for (const [index, target] of targetDates.entries()) {
    const due = index === 0
      ? target
      : civilDay(groundTruthDays[index - 1], daysBetween(targetDates[index - 1], target));
    const date = datesFrom(due, 7).find(canHangOutdoors);
    groundTruthDays.push(date);
    desiredDays.push(due);
    for (let blocked = due; blocked < date; blocked = civilDay(blocked, 1)) {
      constraints.push({ date: blocked, kind: 'daylight-unavailable', blocking: true, cause: 'work-shift' });
    }
    if (due !== date && placementCases.length < 4) {
      placementCases.push(placement(due, 5, canHangOutdoors, 'outside drying requires a person at home during daylight'));
    }
  }
  return observedSeries(groundTruthDays, {
    chore: 'outdoor laundry',
    canDryIndoors: false,
    constraints,
    placementCases,
  }, (_date, index) => ({ desiredDate: desiredDays[index] }));
}

function prolongedRain(seed) {
  return interruptedSeries(seed, {
    start: '2025-05-04',
    count: 41,
    gaps: [2, 2, 3, 4],
    chore: 'outdoor laundry',
    interruptions: [
      {
        precedingCompletions: 10,
        nominalGap: 2,
        delayDays: 7,
        horizonDays: 9,
        kind: 'outdoor-drying-weather',
        reason: 'move the load to the first dry day after a week of rain',
        attributes: { precipitation: 'rain', outdoorDrying: false },
        forecastRain: true,
      },
      {
        precedingCompletions: 12,
        nominalGap: 3,
        delayDays: 10,
        horizonDays: 12,
        kind: 'outdoor-drying-weather',
        reason: 'move the load to the first dry day after a second prolonged rainy spell',
        attributes: { precipitation: 'rain', outdoorDrying: false },
        forecastRain: true,
      },
    ],
    context: { canDryIndoors: false, hasDryer: false },
  });
}

function laundryWithNoAvailableAlternative(seed) {
  return interruptedSeries(seed, {
    start: '2025-06-09',
    count: 39,
    gaps: [2, 3, 3, 4],
    chore: 'outdoor laundry',
    interruptions: [{
      precedingCompletions: 13,
      nominalGap: 3,
      delayDays: 8,
      horizonDays: 5,
      kind: 'no-drying-option',
      reason: 'every date in the placement window is rainy and outdoor drying is the only available method',
      attributes: { precipitation: 'rain', outdoorDrying: false, indoorDrying: false, dryer: false },
      forecastRain: true,
    }],
    context: { canDryIndoors: false, hasDryer: false, allowForcedPlacement: false },
  });
}

function sharedHandover(seed) {
  const groundTruthDays = intervalSeries(seed, '2025-03-02', 45, [2, 3, 3, 4]);
  const handover = groundTruthDays[8];
  const lastShiftDay = groundTruthDays[12];
  return observedSeries(groundTruthDays, {
    chore: 'kitchen floor cleaning',
    members: ['self', 'partner'],
    recordingScope: 'whole-household',
    constraints: datesFrom(handover, daysBetween(handover, lastShiftDay) + 1)
      .map((date) => ({ date, kind: 'actor-unavailable', actor: 'self', blocking: false, alternateActor: 'partner' })),
    placementCases: [placement(handover, 3, () => true, 'the partner can complete the chore during the primary member’s shift', {
      eligibleActors: ['partner'],
    })],
  }, (date, index) => ({
    actor: (date >= handover && date <= lastShiftDay) || index % 2 === 1 ? 'partner' : 'self',
    reason: date >= handover && date <= lastShiftDay ? 'handover' : 'rotation',
  }));
}

function sharedPersonalLog(seed) {
  const groundTruthDays = intervalSeries(seed, '2025-02-15', 56, [2, 3, 3, 5]);
  return observedSeries(groundTruthDays, {
    chore: 'sorting recycling',
    members: ['self', 'partner'],
    recordingScope: 'self-only',
    forecastCases: [{
      asOfDate: groundTruthDays[25],
      expectedStatus: 'other-members-completions-unobserved',
      reason: 'dates in this log represent one household member rather than household completion frequency',
    }],
  }, (_date, index) => index % 2 === 0
    ? { actor: 'self', recorded: true }
    : { actor: 'partner', recorded: false, reason: 'partner does not use completion check-ins' });
}

function sharedPartialWork(seed) {
  const groundTruthDays = intervalSeries(seed, '2025-01-26', 37, [4, 5, 6, 7]);
  const groupId = 'bathroom-sink-cleaning';
  const scopeId = 'main-bathroom-sink';
  const relatedEvents = [];
  for (const [index, date] of groundTruthDays.entries()) {
    if (index % 3 === 0) {
      relatedEvents.push(completionEvent(civilDay(date, -1), `main-spot-${index + 1}`, {
        groupId,
        scopeId,
        actor: 'partner',
        completeness: 'partial',
        reason: 'spot-wiped the rim, leaving the basin and fittings',
      }));
    }
    if (index % 4 === 0) {
      relatedEvents.push(completionEvent(civilDay(date, 1), `guest-full-${index + 1}`, {
        groupId,
        scopeId: 'guest-bathroom-sink',
        actor: 'partner',
        reason: 'completed the guest bathroom chore',
      }));
    }
    if (index % 9 === 0) {
      relatedEvents.push(completionEvent(date, `main-repeat-${index + 1}`, {
        groupId,
        scopeId,
        actor: 'partner',
        reason: 'a second full cleaning took place after another use on the same day',
        recordedAt: `${date}T21:40:00+09:00`,
      }));
    }
  }
  relatedEvents.sort((first, second) => first.date.localeCompare(second.date) || first.id.localeCompare(second.id));
  return observedSeries(groundTruthDays, {
    chore: 'main bathroom sink cleaning',
    members: ['self', 'partner'],
    recurrenceSubject: { groupId, scopeId },
    relatedEvents,
  }, () => ({ groupId, scopeId }));
}

function illnessAndRecovery(seed) {
  return interruptedSeries(seed, {
    start: '2025-01-29',
    count: 40,
    gaps: [4, 5, 6, 7],
    chore: 'vacuuming',
    interruptions: [{
      precedingCompletions: 11,
      nominalGap: 5,
      delayDays: 11,
      horizonDays: 13,
      kind: 'household-illness',
      reason: 'the single resident resumes vacuuming when physically available',
      attributes: { availableActors: [] },
    }],
    context: { members: ['self'], interruptionChangesUsualInterval: false },
  });
}

function travelAndReturn(seed) {
  return interruptedSeries(seed, {
    start: '2025-02-03',
    count: 39,
    gaps: [6, 7, 7, 8],
    chore: 'bathroom cleaning',
    interruptions: [{
      precedingCompletions: 13,
      nominalGap: 7,
      delayDays: 17,
      horizonDays: 7,
      kind: 'all-residents-traveling',
      reason: 'no resident can do the chore that week, and multiple catch-up sessions are unnecessary',
      attributes: { homeOccupied: false, availableActors: [] },
    }],
    context: { members: ['self', 'partner'], resumePolicy: 'one completion then usual cadence' },
  });
}

function irregularSpills(seed) {
  const groundTruthDays = intervalSeries(seed, '2025-01-12', 37, [3, 4, 6, 11, 19, 27, 35]);
  const spill = groundTruthDays[16];
  return observedSeries(groundTruthDays, {
    chore: 'cleaning refrigerator shelves',
    triggerPolicy: 'spill-or-visible-soiling',
    constraints: [{ date: spill, kind: 'spill', blocking: false, startsNeedForChore: true }],
    placementCases: [placement(civilDay(spill, -2), 5, (date) => date >= spill, 'the chore becomes due when the spill occurs', {
      triggerDate: spill,
    })],
  }, () => ({ reason: 'spill or visible soiling' }));
}

function twoCoolingSeasons(seed) {
  const groundTruthDays = [
    ...intervalSeries(`${seed}:2025`, '2025-05-01', 18, [6, 7, 7, 8]),
    ...intervalSeries(`${seed}:2026`, '2026-05-01', 18, [6, 7, 7, 8]),
  ];
  const activeMonths = [5, 6, 7, 8, 9];
  const inSeason = (date) => activeMonths.includes(Number(date.slice(5, 7)));
  const placementCases = [
    placement('2026-01-14', 7, inSeason, 'the air conditioner is out of use in winter'),
    placement('2026-04-28', 7, inSeason, 'the household begins using the air conditioner in May'),
  ];
  return observedSeries(groundTruthDays, {
    chore: 'air conditioner filter cleaning',
    activeMonths,
    constraints: placementCases.flatMap(({ candidateDates }) => candidateDates
      .filter((date) => !inSeason(date))
      .map((date) => ({ date, kind: 'out-of-season', blocking: true }))),
    placementCases,
  });
}

function sparseFirstMonths(seed) {
  const groundTruthDays = intervalSeries(seed, '2025-02-01', 45, [4, 5, 5, 6]);
  const earlyCheckIns = new Set([2, 6, 10, 14, 18, 22, 25]);
  return observedSeries(groundTruthDays, {
    chore: 'changing bed linens',
    forecastCases: [
      {
        asOfDate: groundTruthDays[1],
        historyDays: [],
        expectedStatus: 'insufficient-history',
        reason: 'no completion was recorded yet',
      },
      {
        asOfDate: groundTruthDays[5],
        historyDays: [groundTruthDays[2]],
        expectedStatus: 'insufficient-history',
        reason: 'one check-in does not distinguish routine intervals from sparse logging',
      },
    ],
  }, (_date, index) => index >= 26 || earlyCheckIns.has(index)
    ? {}
    : { recorded: false, reason: 'rare early check-ins' });
}

function missedCheckIns(seed) {
  const groundTruthDays = intervalSeries(seed, '2025-04-11', 46, [2, 3, 3, 4]);
  const missing = new Set([5, 12, 13, 14, 15, 16, 17, 27, 28, 29, 39]);
  return observedSeries(groundTruthDays, {
    chore: 'watering houseplants',
    forecastCases: [{
      asOfDate: groundTruthDays[17],
      expectedStatus: 'date-only-cannot-observe-completions',
      reason: 'the owner watered the plants while skipping check-ins',
    }],
  }, (_date, index) => missing.has(index) ? { recorded: false, reason: 'forgot to check in' } : {});
}

function batchedCheckIns(seed) {
  const groundTruthDays = intervalSeries(seed, '2025-03-10', 43, [2, 3, 3, 4]);
  const firstBatch = evening(civilDay(groundTruthDays[10], 1));
  const secondBatch = evening(civilDay(groundTruthDays[24], 2));
  const batches = new Map([
    [8, firstBatch], [9, firstBatch], [10, firstBatch],
    [22, secondBatch], [23, secondBatch], [24, secondBatch],
  ]);
  const result = observedSeries(groundTruthDays, {
    chore: 'washing reusable lunch containers',
    dateEntryMode: 'retrospective date entry from memory',
  }, (date, index) => {
    const desiredDate = index > 0 ? civilDay(groundTruthDays[index - 1], 3) : null;
    if (!batches.has(index)) return { desiredDate };
    const incorrectDate = index === 23;
    return {
      desiredDate,
      loggedDate: incorrectDate ? civilDay(date, -1) : date,
      recordedAt: batches.get(index),
      reason: incorrectDate ? 'remembered the wrong calendar date' : 'retrospective check-in',
    };
  });
  const asOfAt = evening(groundTruthDays[10]);
  result.context.forecastCases.push({
    asOfDate: groundTruthDays[10],
    asOfAt,
    historyDays: loggedDates(result.context.observations, asOfAt),
    expectedStatus: 'completed-but-pending-batched-check-in',
    reason: 'three real completions are visible only after the next day’s batch',
  });
  return result;
}

function replacedByDishwasher(seed) {
  const groundTruthDays = intervalSeries(seed, '2025-01-04', 49, [1, 1, 2, 2, 3]);
  const lastCompletionDate = groundTruthDays.at(-1);
  const replacementDate = civilDay(lastCompletionDate, 3);
  const finalSubmissionDate = civilDay(lastCompletionDate, 5);
  const observationEndsOn = civilDay(lastCompletionDate, 56);
  const lifecycle = {
    lastActualCompletionDate: lastCompletionDate,
    endsOn: replacementDate,
    lastRecordedAt: evening(finalSubmissionDate),
    observationEndsOn,
    replacement: { type: 'machine', chore: 'running the dishwasher', startsOn: replacementDate },
  };
  return observedSeries(groundTruthDays, {
    chore: 'hand washing dinner dishes',
    lifecycle,
    forecastCases: [{
      asOfDate: observationEndsOn,
      expectedDate: null,
      expectedStatus: 'permanently-retired',
      reason: 'a dishwasher replaced the recurring hand-washing chore; a late entry did not reopen it',
    }],
  }, (_date, index) => index === groundTruthDays.length - 1
    ? { recordedAt: lifecycle.lastRecordedAt, reason: 'entered after replacement using the actual older date' }
    : {});
}

function handedOffToExternalService(seed) {
  const groundTruthDays = intervalSeries(seed, '2025-02-05', 34, [5, 6, 7, 9]);
  const lastCompletionDate = groundTruthDays.at(-1);
  const externalStartDate = civilDay(lastCompletionDate, 8);
  const observationEndsOn = civilDay(externalStartDate, 50);
  const externalServiceVisits = Array.from({ length: 8 }, (_, index) => {
    const date = civilDay(externalStartDate, 7 * index);
    return completionEvent(date, `service-${index + 1}`, {
      actor: 'external-service',
      scopeId: 'provider-cleaning-visit',
      recorded: false,
      reason: 'provider attendance is outside the household completion log',
    });
  });
  return observedSeries(groundTruthDays, {
    chore: 'household bathroom cleaning',
    lifecycle: {
      lastActualCompletionDate: lastCompletionDate,
      endsOn: externalStartDate,
      lastRecordedAt: evening(lastCompletionDate),
      observationEndsOn,
      replacement: { type: 'external-service', chore: 'provider bathroom cleaning', startsOn: externalStartDate },
    },
    relatedEvents: externalServiceVisits,
    forecastCases: [{
      asOfDate: observationEndsOn,
      expectedDate: null,
      expectedStatus: 'permanently-retired',
      reason: 'the household stopped performing this chore; the external service remains a different recurrence',
    }],
  });
}

function fixedManualInterval(seed) {
  const manualIntervalDays = 7;
  const groundTruthDays = intervalSeries(seed, '2025-01-05', 40, [5, 6, 7, 7, 8, 9, 10]);
  const lastCompletion = groundTruthDays.at(-1);
  const due = civilDay(lastCompletion, manualIntervalDays);
  return observedSeries(groundTruthDays, {
    chore: 'washing kitchen cloths',
    manualIntervalDays,
    forecastCases: [{
      asOfDate: lastCompletion,
      expectedDate: due,
      expectedStatus: 'manual-interval',
      source: 'manualIntervalDays',
    }],
  });
}

function fixedCollectionDay(seed) {
  const start = '2025-01-08';
  const random = seededRandom(seed);
  const skippedWeeks = new Set([
    3 + Math.floor(random() * 5),
    15 + Math.floor(random() * 8),
    31 + Math.floor(random() * 7),
  ]);
  const temporaryMoves = new Set([9, 27]);
  const groundTruthDays = [];
  const constraints = [];
  const placementCases = [];
  for (let week = 0; week < 42; week += 1) {
    const date = civilDay(start, week * 7);
    if (skippedWeeks.has(week)) continue;
    if (temporaryMoves.has(week)) {
      const alternate = civilDay(date, 1);
      constraints.push(
        { date, kind: 'collection-canceled', blocking: true },
        { date: alternate, kind: 'replacement-collection', blocking: false },
      );
      placementCases.push(placement(date, 5, (candidate) => candidate === alternate, 'the synthetic collection operator moved the route by one day'));
      groundTruthDays.push(alternate);
    } else {
      groundTruthDays.push(date);
    }
  }
  return observedSeries(groundTruthDays, {
    chore: 'putting out municipal recycling',
    ordinaryCollectionWeekday: 'Wednesday',
    constraints,
    placementCases,
  });
}

function sameLogsDifferentReasons(seed) {
  const days = intervalSeries(seed, '2025-01-17', 35, [2, 3, 3, 4]);
  const lastCheckIn = days.at(-1);
  const asOfDate = civilDay(lastCheckIn, 14);
  const asOfAt = evening(asOfDate);
  const continuingDates = [3, 6, 9, 12, 15, 18].map((gap) => civilDay(lastCheckIn, gap));
  const returningDates = [20, 23].map((gap) => civilDay(lastCheckIn, gap));
  return observedSeries(days, {
    chore: 'watering houseplants',
    forecastCases: [{
      asOfAt,
      asOfDate,
      historyDays: days,
      expectedStatus: 'underdetermined-from-completion-dates',
      reason: 'the same fourteen days without check-ins are compatible with continued, paused, or retired care',
    }],
    counterfactualGroups: [{
      id: 'fourteen-days-without-check-ins',
      predictionInput: { asOfAt, historyDays: days },
      branches: [
        {
          id: 'continued-unrecorded',
          groundTruthDays: [...days, ...continuingDates],
          expectedNextActualDate: continuingDates[4],
        },
        {
          id: 'temporary-pause',
          groundTruthDays: [...days, ...returningDates],
          expectedNextActualDate: returningDates[0],
        },
        {
          id: 'permanently-retired',
          groundTruthDays: days,
          expectedNextActualDate: null,
          retiredOn: civilDay(lastCheckIn, 1),
        },
      ],
    }],
  });
}

function lateScheduleAndCancellation(seed) {
  const random = seededRandom(seed);
  const missedWeeks = new Set([3 + Math.floor(random() * 8), 16 + Math.floor(random() * 8)]);
  const days = Array.from({ length: 38 }, (_, week) => week)
    .filter((week) => !missedWeeks.has(week))
    .map((week) => civilDay('2025-01-04', week * 7));
  const saturday = civilDay(days.at(-1), 7);
  const sunday = civilDay(saturday, 1);
  const thursday = civilDay(saturday, -2);
  const friday = civilDay(saturday, -1);
  const announcedAt = `${friday}T10:20:00+09:00`;
  const canceledAt = `${friday}T15:35:00+09:00`;
  const commitment = {
    id: 'unexpected-saturday-commitment',
    blocksDate: saturday,
    startsAt: `${saturday}T09:00:00+09:00`,
    endsAt: `${saturday}T17:00:00+09:00`,
    changedAt: announcedAt,
    status: 'confirmed',
  };
  const cancellation = { ...commitment, changedAt: canceledAt, status: 'canceled' };
  const snapshot = (asOfAt, knownScheduleChanges, allowedDates) => ({
    asOfAt,
    knownScheduleChanges,
    candidateDates: [saturday, sunday],
    allowedDates,
    expectedDate: allowedDates[0],
  });
  const initial = snapshot(evening(thursday), [], [saturday, sunday]);
  const afterAnnouncement = snapshot(`${friday}T11:00:00+09:00`, [commitment], [sunday]);
  return observedSeries(days, {
    chore: 'weekend vacuuming',
    counterfactualGroups: [{
      id: 'late-saturday-schedule-change',
      predictionInput: { asOfAt: initial.asOfAt, historyDays: days },
      branches: [
        {
          id: 'commitment-retained',
          scheduleChanges: [commitment],
          snapshots: [initial, afterAnnouncement, snapshot(evening(friday), [commitment], [sunday])],
          groundTruthDays: [...days, sunday],
          expectedNextActualDate: sunday,
        },
        {
          id: 'commitment-canceled',
          scheduleChanges: [commitment, cancellation],
          snapshots: [initial, afterAnnouncement, snapshot(evening(friday), [commitment, cancellation], [saturday, sunday])],
          groundTruthDays: [...days, saturday],
          expectedNextActualDate: saturday,
        },
      ],
    }],
  });
}

export const scenarios = [
  { id: 'constraint-daylight-shift-laundry', description: 'Outdoor loads move around alternating daytime work shifts.', initialDays: 8, generate: laundryWhenHomeInDaylight },
  { id: 'constraint-prolonged-rain', description: 'Two rainy spells delay outdoor laundry for seven and ten days.', initialDays: 8, generate: prolongedRain },
  { id: 'constraint-no-drying-alternative', description: 'Rain blocks every date in the planning window with outdoor drying as the only method.', initialDays: 8, generate: laundryWithNoAvailableAlternative },
  { id: 'constraint-shared-handover', description: 'Two people rotate on a shared chore and one covers during the other’s shift.', initialDays: 6, generate: sharedHandover },
  { id: 'constraint-shared-personal-log', description: 'A single member checks in, while both members still do the chore.', initialDays: 6, generate: sharedPersonalLog },
  { id: 'constraint-shared-partial-work', description: 'Spot-cleaning, a different room, and same-day repeat jobs carry distinct scopes or event IDs.', initialDays: 6, generate: sharedPartialWork },
  { id: 'constraint-illness-and-recovery', description: 'An illness interrupts vacuuming before the resident returns to the usual cadence.', initialDays: 8, generate: illnessAndRecovery },
  { id: 'constraint-travel-and-return', description: 'The household is empty during travel and resumes cleaning once after returning.', initialDays: 8, generate: travelAndReturn },
  { id: 'constraint-spill-driven', description: 'A refrigerator shelf is cleaned when an irregular spill or visible soiling occurs.', initialDays: 6, generate: irregularSpills },
  { id: 'constraint-cooling-season', description: 'Air-conditioner filter cleaning repeats within two cooling seasons.', initialDays: 8, generate: twoCoolingSeasons },
  { id: 'constraint-sparse-first-months', description: 'Infrequent early check-ins become regular, with explicit zero- and one-completion examples.', initialDays: 1, generate: sparseFirstMonths },
  { id: 'constraint-missed-check-ins', description: 'Normal plant care continues through several clusters of missing check-ins.', initialDays: 6, generate: missedCheckIns },
  { id: 'constraint-batched-check-ins', description: 'Delayed batches include one remembered completion with the incorrect logged date.', initialDays: 6, generate: batchedCheckIns },
  { id: 'constraint-replaced-by-machine', description: 'A machine replaces the chore before the final historical check-in arrives.', initialDays: 8, generate: replacedByDishwasher },
  { id: 'constraint-external-service-handoff', description: 'The household stops performing a chore once a provider starts doing it separately.', initialDays: 8, generate: handedOffToExternalService },
  { id: 'constraint-fixed-manual-interval', description: 'A seven-day setting applies even though actual laundry dates vary.', initialDays: 6, generate: fixedManualInterval },
  { id: 'constraint-fixed-collection-day', description: 'Wednesday collection occasionally moves to a replacement Thursday.', initialDays: 6, generate: fixedCollectionDay },
  { id: 'constraint-identical-14-day-silence', description: 'Identical logs conceal continued, paused, and retired chores.', initialDays: 8, generate: sameLogsDifferentReasons },
  { id: 'constraint-late-schedule-cancellation', description: 'A late commitment moves Saturday chores to Sunday and a later cancellation restores Saturday.', initialDays: 8, generate: lateScheduleAndCancellation },
];

function assertOrderedCivilDates(dates, label) {
  assert.ok(dates.every((date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && civilDay(date, 0) === date), label);
  assert.deepEqual(dates, [...new Set(dates)].sort(), label);
}

function validateScenarios() {
  const seeds = [0, 1, 17, 42, 20261204, 'synthetic'];
  const ids = new Set(scenarios.map(({ id }) => id));
  assert.equal(ids.size, scenarios.length);
  let observedDateCount = 0;
  let placementCount = 0;
  let forecastCaseCount = 0;
  let counterfactualCount = 0;
  for (const { id, initialDays, generate } of scenarios) {
    for (const seed of seeds) {
      const { days, context } = generate(seed);
      const label = `${id} seed ${seed}`;
      assert.deepEqual(generate(seed), { days, context }, label);
      assert.ok(days.length >= 25 && days.length <= 60, label);
      assert.ok(Number.isInteger(initialDays) && initialDays > 0 && initialDays < days.length, label);
      assertOrderedCivilDates(days, label);
      assertOrderedCivilDates(context.groundTruthDays, label);
      assert.deepEqual(context.observations.map(({ date }) => date), context.groundTruthDays, label);
      assert.deepEqual(loggedDates(context.observations), days, label);
      const allEvents = [...context.observations, ...context.relatedEvents];
      assert.equal(new Set(allEvents.map((event) => event.id)).size, allEvents.length, label);
      for (const event of allEvents) {
        assert.equal(event.date, event.actualDate, label);
        assertOrderedCivilDates([event.actualDate], label);
        if (event.desiredDate !== null) assertOrderedCivilDates([event.desiredDate], label);
        if (event.recorded) {
          assertOrderedCivilDates([event.loggedDate], label);
          assert.ok(Number.isFinite(Date.parse(event.recordedAt)), label);
          const submittedOn = event.recordedAt.slice(0, 10);
          assert.ok(event.actualDate <= submittedOn && event.loggedDate <= submittedOn, label);
        } else {
          assert.equal(event.loggedDate, null, label);
          assert.equal(event.recordedAt, null, label);
        }
      }
      for (const { historyDays, asOfDate, asOfAt } of context.forecastCases) {
        if (historyDays !== undefined) {
          assert.deepEqual(historyDays, loggedDates(context.observations, asOfAt ?? `${asOfDate}T23:59:59+09:00`), label);
        }
        forecastCaseCount += 1;
      }
      for (const { anchorDate, candidateDates, allowedDates, expectedDate, asOfAt, forecastAllowedDates } of context.placementCases) {
        assertOrderedCivilDates(candidateDates, label);
        assertOrderedCivilDates(allowedDates, label);
        assert.equal(candidateDates[0], anchorDate, label);
        assert.ok(allowedDates.every((date) => candidateDates.includes(date)), label);
        assert.equal(expectedDate, allowedDates[0] ?? null, label);
        if (expectedDate !== null) assert.ok(context.groundTruthDays.includes(expectedDate), label);
        if (forecastAllowedDates !== undefined) {
          const forecastAtDecision = context.weatherForecasts
            .filter(({ issuedAt, validForDate, outdoorDryingExpected }) => issuedAt === asOfAt
              && candidateDates.includes(validForDate) && outdoorDryingExpected)
            .map(({ validForDate }) => validForDate);
          assert.deepEqual(forecastAtDecision, forecastAllowedDates, label);
          const realizedDryDates = context.weatherObservations
            .filter(({ date, outdoorDryingPossible }) => candidateDates.includes(date) && outdoorDryingPossible)
            .map(({ date }) => date);
          assert.deepEqual(realizedDryDates, allowedDates, label);
        }
        placementCount += 1;
      }
      if (context.lifecycle) {
        const { lastActualCompletionDate, endsOn, lastRecordedAt, observationEndsOn, replacement } = context.lifecycle;
        assert.equal(lastActualCompletionDate, context.groundTruthDays.at(-1), label);
        assert.equal(replacement.startsOn, endsOn, label);
        assert.ok(lastActualCompletionDate < endsOn && endsOn < observationEndsOn, label);
        assert.equal(lastRecordedAt, context.observations.filter(({ recorded }) => recorded).map(({ recordedAt }) => recordedAt).sort().at(-1), label);
      }
      for (const { predictionInput, branches } of context.counterfactualGroups ?? []) {
        assert.deepEqual(predictionInput.historyDays, loggedDates(context.observations, predictionInput.asOfAt), label);
        const nextActualDates = new Set();
        for (const branch of branches) {
          assertOrderedCivilDates(branch.groundTruthDays, label);
          assert.deepEqual(branch.groundTruthDays.slice(0, days.length), days, label);
          const nextActualDate = branch.groundTruthDays.find((date) => date > predictionInput.asOfAt.slice(0, 10)) ?? null;
          assert.equal(branch.expectedNextActualDate, nextActualDate, label);
          nextActualDates.add(nextActualDate);
          for (const change of branch.scheduleChanges ?? []) {
            assert.ok(change.changedAt < change.startsAt && change.startsAt < change.endsAt, label);
            assert.equal(change.startsAt.slice(0, 10), change.blocksDate, label);
          }
          for (const snapshot of branch.snapshots ?? []) {
            const known = branch.scheduleChanges.filter(({ changedAt }) => changedAt <= snapshot.asOfAt);
            assert.deepEqual(snapshot.knownScheduleChanges, known, label);
            const latest = known.at(-1);
            const blockedDate = latest?.status === 'confirmed' ? latest.blocksDate : null;
            const expectedDate = snapshot.candidateDates.find((date) => date !== blockedDate);
            assert.equal(snapshot.expectedDate, expectedDate, label);
            assert.deepEqual(snapshot.allowedDates, snapshot.candidateDates.filter((date) => date !== blockedDate), label);
          }
        }
        assert.equal(nextActualDates.size, branches.length, label);
        if (branches[0].snapshots) {
          assert.deepEqual(branches[0].snapshots.slice(0, 2), branches[1].snapshots.slice(0, 2), label);
          assert.notEqual(branches[0].snapshots.at(-1).expectedDate, branches[1].snapshots.at(-1).expectedDate, label);
        }
        counterfactualCount += branches.length;
      }
      observedDateCount += days.length;
    }
  }
  process.stdout.write(JSON.stringify({
    families: scenarios.length,
    sequences: scenarios.length * seeds.length,
    observedDates: observedDateCount,
    placementCases: placementCount,
    forecastCases: forecastCaseCount,
    counterfactualBranches: counterfactualCount,
  }) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  validateScenarios();
}
