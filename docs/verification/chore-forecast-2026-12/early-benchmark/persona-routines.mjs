import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const DAY_MS = 86_400_000;

function serialDate(year, month, day) {
  return Date.UTC(year, month, day) / DAY_MS;
}

function civilDate(serial) {
  return new Date(serial * DAY_MS).toISOString().slice(0, 10);
}

function weekday(serial) {
  return new Date(serial * DAY_MS).getUTCDay();
}

function firstWeekdayOnOrAfter(serial, wantedDay) {
  return serial + (wantedDay - weekday(serial) + 7) % 7;
}

function lastWeekdayOnOrBefore(serial) {
  const day = weekday(serial);
  if (day === 0) return serial - 2;
  if (day === 6) return serial - 1;
  return serial;
}

function randomFor(seed) {
  let state = seed >>> 0;
  return (min, max) => {
    state = (state + 0x6D2B79F5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    const fraction = ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
    return min + Math.floor(fraction * (max - min + 1));
  };
}

function occasionalOffset(random, chanceOutOf20, min, max) {
  return random(1, 20) <= chanceOutOf20 ? random(min, max) : 0;
}

function startDate(random) {
  return serialDate(2023, 0, 1) + random(0, 365);
}

function monthSeries(random, count, datesForMonth) {
  const startMonth = random(0, 23);
  return Array.from({ length: count }, (_, i) => datesForMonth(2022, startMonth + i, i)).flat();
}

function repeatDates(count, dateForIndex) {
  return Array.from({ length: count }, (_, i) => dateForIndex(i));
}

function fromGaps(first, count, gapForIndex) {
  const dates = [first];
  for (let i = 1; i < count; i++) {
    dates.push(dates[i - 1] + gapForIndex(i, dates[i - 1]));
  }
  return dates;
}

function routine(id, description, initialDays, datesForHousehold) {
  return {
    id,
    description,
    initialDays,
    generate(seed) {
      return { days: datesForHousehold(randomFor(seed)).map(civilDate) };
    },
  };
}

function lateWeeklyCompletion(seed, resetOnCompletion) {
  const random = randomFor(seed);
  const first = firstWeekdayOnOrAfter(startDate(random), random(0, 6));
  const delayedIndex = random(13, 19);
  const delay = random(2, 4);
  const count = random(35, 47);
  const intended = [];
  const actual = [];
  for (let i = 0; i < count; i++) {
    const reset = resetOnCompletion && i > delayedIndex;
    const target = reset ? actual[i - 1] + 7 : first + i * 7;
    const offset = i === delayedIndex ? delay : occasionalOffset(random, 4, -1, 1);
    intended.push(target);
    actual.push(target + offset);
  }
  return {
    days: actual.map(civilDate),
    context: {
      intendedDays: intended.map(civilDate),
      branchAfterObservation: delayedIndex + 1,
    },
  };
}

function laundryDuringVisits(seed) {
  const random = randomFor(seed);
  const first = startDate(random);
  const visits = [first + random(43, 51), first + random(108, 119)].map(from => ({
    from,
    through: from + random(8, 12),
    additionalPeople: random(2, 4),
  }));
  const visibleEvents = visits.flatMap((visit, index) => {
    if (index === 1 && random(0, 1)) return [];
    return [{
      type: 'household-occupancy',
      availableOn: civilDate(visit.from - random(0, 12)),
      from: civilDate(visit.from),
      through: civilDate(visit.through),
      additionalPeople: visit.additionalPeople,
    }];
  });
  const dates = [first];
  const count = random(38, 48);
  let accumulatedLaundry = 0;
  for (let day = first + 1; dates.length < count; day++) {
    const visit = visits.find(({ from, through }) => day >= from && day <= through);
    const householdLaundry = 1 + occasionalOffset(random, 4, -1, 1);
    accumulatedLaundry += householdLaundry + (visit ? visit.additionalPeople : 0);
    if (accumulatedLaundry >= 5) {
      dates.push(day);
      accumulatedLaundry = 0;
    }
  }
  return { days: dates.map(civilDate), context: { visibleEvents } };
}

function schoolLaundry(seed) {
  const random = randomFor(seed);
  const year = random(2023, 2025);
  const first = serialDate(year, 4, random(1, 19));
  const holidayStart = serialDate(year, 6, random(18, 23));
  const nextTerm = serialDate(year, 8, random(1, 5));
  const firstTermDays = random(0, 1) ? [2, 5] : [3, 0];
  const nextTermDays = firstTermDays[0] === 2 ? [3, 0] : [2, 5];
  const intended = [];
  const count = random(46, 56);
  for (let day = first; intended.length < count; day++) {
    const scheduledWeekdays = day < holidayStart ? firstTermDays : day < nextTerm ? [0] : nextTermDays;
    if (scheduledWeekdays.includes(weekday(day))) intended.push(day);
  }
  const days = intended.map((day, index) => {
    const actual = day + occasionalOffset(random, 3, 0, 1);
    return civilDate(Math.min(actual, (intended[index + 1] ?? actual + 1) - 1));
  });
  return {
    days,
    context: {
      intendedDays: intended.map(civilDate),
      visibleEvents: [
        {
          type: 'school-holiday',
          availableOn: civilDate(holidayStart - random(21, 55)),
          from: civilDate(holidayStart),
          through: civilDate(nextTerm - 1),
        },
        {
          type: 'school-term',
          availableOn: civilDate(nextTerm - random(3, 16)),
          from: civilDate(nextTerm),
          activityWeekdays: nextTermDays,
        },
      ],
    },
  };
}

function coffeeGroundsByUse(seed) {
  const random = randomFor(seed);
  const first = startDate(random);
  const capacity = random(8, 11);
  const usualBrews = random(1, 3);
  const logsBrews = random(0, 1) === 1;
  const count = random(32, 43);
  const dates = [first];
  const dailyUsage = [];
  const visibleEvents = [];
  let grounds = 0;
  for (let day = first + 1; dates.length < count; day++) {
    const dayOfWeek = weekday(day);
    const weekendBrews = dayOfWeek === 0 || dayOfWeek === 6 ? 1 : 0;
    const brews = Math.min(4, usualBrews + weekendBrews + occasionalOffset(random, 12, -1, 1));
    const date = civilDate(day);
    dailyUsage.push({ date, brews });
    if (logsBrews) {
      // Importing a complete day's usage occurs the next morning.
      visibleEvents.push({ type: 'coffee-brews', from: date, availableOn: civilDate(day + 1), brews });
    }
    grounds += brews;
    if (grounds >= capacity) {
      dates.push(day);
      grounds = 0;
    }
  }
  return { days: dates.map(civilDate), context: { dailyUsage, visibleEvents } };
}

// `days` are actual completions. `intendedDays` and `branchAfterObservation` are
// evaluation labels, as is raw daily usage. A context-aware forecast can only use events that were already
// available on its issue date. No predictor supplies any of these values.
export const scenarios = [
  routine(
    'weekend-weekly',
    'Full-time worker cleans the bathroom each Saturday or Sunday, sometimes finishing on Monday.',
    7,
    random => {
      const first = firstWeekdayOnOrAfter(startDate(random), random(0, 1) ? 6 : 0);
      return repeatDates(random(38, 51), i => first + i * 7 + occasionalOffset(random, 5, -1, 2));
    },
  ),
  routine(
    'alternating-weeks',
    'Two-person household washes bedding every other weekend, occasionally one or two days off schedule.',
    14,
    random => {
      const first = firstWeekdayOnOrAfter(startDate(random), random(0, 1) ? 6 : 0);
      return repeatDates(random(34, 48), i => first + i * 14 + occasionalOffset(random, 4, -2, 2));
    },
  ),
  routine(
    'twice-weekly',
    'A household with pets vacuums on two regular weekdays that are three and four days apart.',
    4,
    random => {
      const first = firstWeekdayOnOrAfter(startDate(random), random(0, 6));
      const firstGap = random(3, 4);
      return repeatDates(random(41, 57), i => {
        const scheduled = first + Math.floor(i / 2) * 7 + i % 2 * firstGap;
        return scheduled + occasionalOffset(random, 3, -1, 1);
      });
    },
  ),
  routine(
    'workday-evenings',
    'A commuter packs and clears lunch containers on workdays, with a few weekdays requiring no cleanup.',
    1,
    random => {
      const first = firstWeekdayOnOrAfter(startDate(random), 1);
      const dates = [first];
      const count = random(49, 60);
      for (let day = first + 1; dates.length < count; day++) {
        const dayOfWeek = weekday(day);
        if (dayOfWeek !== 0 && dayOfWeek !== 6 && random(1, 20) !== 1) dates.push(day);
      }
      return dates;
    },
  ),
  routine(
    'rolling-four-to-six-days',
    'A plant owner waters roughly every four to six days according to soil dryness, independent of weekday.',
    5,
    random => {
      const usualGap = random(4, 6);
      return fromGaps(startDate(random), random(40, 55), () => {
        return usualGap + occasionalOffset(random, 11, -1, 2);
      });
    },
  ),
  routine(
    'four-on-four-off',
    'A shift worker runs laundry on the first and fourth days of a four-day break in an eight-day rotation.',
    4,
    random => {
      const first = startDate(random);
      return repeatDates(random(40, 56), i => {
        const scheduled = first + Math.floor(i / 2) * 8 + i % 2 * 3;
        return scheduled + occasionalOffset(random, 5, -1, 1);
      });
    },
  ),
  routine(
    'late-month-date-clamped',
    'A renter checks the pantry on the 29th, 30th, or 31st according to their own schedule, using the last available date in short months.',
    30,
    random => {
      const usualDay = random(29, 31);
      return monthSeries(random, random(27, 33), (year, month) => {
        const last = serialDate(year, month + 1, 0);
        const scheduled = Math.min(serialDate(year, month, usualDay), last);
        return scheduled + occasionalOffset(random, 4, -2, 0);
      });
    },
  ),
  routine(
    'last-weekday-of-month',
    'A small-business owner sorts household receipts on or just before the last weekday of each month.',
    30,
    random => monthSeries(random, random(27, 33), (year, month) => {
      const lastWorkday = lastWeekdayOnOrBefore(serialDate(year, month + 1, 0));
      return lastWeekdayOnOrBefore(lastWorkday + occasionalOffset(random, 4, -1, 0));
    }),
  ),
  routine(
    'ordinal-weekend-of-month',
    'Housemates tackle the shower drain on a regular first, second, or third weekend day each month.',
    30,
    random => {
      const ordinal = random(1, 3);
      const preferredDay = random(0, 1) ? 6 : 0;
      return monthSeries(random, random(27, 33), (year, month) => {
        const first = serialDate(year, month, 1);
        const scheduled = firstWeekdayOnOrAfter(first, preferredDay) + 7 * (ordinal - 1);
        return Math.max(first, scheduled + occasionalOffset(random, 5, -1, 2));
      });
    },
  ),
  routine(
    'twice-monthly',
    'A household cleans out the fridge around the middle and end of the calendar month before restocking.',
    15,
    random => {
      const middleDay = random(13, 17);
      return monthSeries(random, random(18, 24), (year, month) => [
        serialDate(year, month, middleDay) + occasionalOffset(random, 7, -2, 2),
        serialDate(year, month + 1, 0) + occasionalOffset(random, 5, -3, 0),
      ]);
    },
  ),
  routine(
    'weekly-frequency-change',
    'A household with a lasting change in laundry volume shifts between weekly and fortnightly bedding changes.',
    14,
    random => {
      const initialGap = random(0, 1) ? 7 : 14;
      const newGap = 21 - initialGap;
      const changeIndex = random(16, 24);
      const dates = fromGaps(startDate(random), random(42, 54), i => i < changeIndex ? initialGap : newGap);
      return dates.map(day => day + occasionalOffset(random, 4, -2, 2));
    },
  ),
  routine(
    'weekday-phase-change',
    'A change in a resident’s workweek moves weekly kitchen cleaning from a weekday to a Saturday.',
    7,
    random => {
      const previousWeekday = random(1, 3);
      const first = firstWeekdayOnOrAfter(startDate(random), previousWeekday);
      const changeIndex = random(16, 24);
      return repeatDates(random(42, 56), i => {
        const shifted = i >= changeIndex ? 6 - previousWeekday : 0;
        return first + i * 7 + shifted + occasionalOffset(random, 4, -1, 1);
      });
    },
  ),
  routine(
    'monthly-date-change',
    'A resident reschedules monthly freezer inventory from near the beginning of the month to the third week.',
    30,
    random => {
      const oldDay = random(5, 9);
      const newDay = random(18, 22);
      const changeIndex = random(12, 16);
      return monthSeries(random, random(31, 36), (year, month, index) => {
        const dayOfMonth = index < changeIndex ? oldDay : newDay;
        return serialDate(year, month, dayOfMonth) + occasionalOffset(random, 5, -2, 2);
      });
    },
  ),
  routine(
    'seasonal-use',
    'A cyclist cleans their bicycle more often during warm months and less frequently in winter.',
    10,
    random => fromGaps(startDate(random), random(47, 59), (_, previous) => {
      const month = new Date(previous * DAY_MS).getUTCMonth();
      const warmWeather = month >= 3 && month <= 8;
      return (warmWeather ? 6 : 13) + occasionalOffset(random, 14, -2, 3);
    }),
  ),
  routine(
    'usage-dependent-with-weekend-preference',
    'A renter cleans the oven when usage warrants it, sometimes bringing it forward or pushing it back to a nearby weekend.',
    14,
    random => fromGaps(startDate(random), random(32, 44), (_, previous) => {
      const thresholdGap = random(1, 20) <= 5 ? random(4, 9) : random(10, 23);
      const threshold = previous + thresholdGap;
      if (random(1, 20) > 12) return thresholdGap;
      const upcomingSaturday = firstWeekdayOnOrAfter(threshold, 6);
      const nearestSaturday = upcomingSaturday - threshold <= 3 ? upcomingSaturday : upcomingSaturday - 7;
      return nearestSaturday - previous;
    }),
  ),
  {
    id: 'late-weekly-keep-phase',
    description: 'A delayed bathroom cleanup is followed by the original weekly weekday.',
    initialDays: 7,
    generate: seed => lateWeeklyCompletion(seed, false),
  },
  {
    id: 'late-weekly-reset-phase',
    description: 'The same delayed bathroom cleanup is followed by a weekly schedule counted from the completed day.',
    initialDays: 7,
    generate: seed => lateWeeklyCompletion(seed, true),
  },
  {
    id: 'guest-laundry-volume',
    description: 'Accumulated laundry leads a household to wash every few days and much more often while hosting guests.',
    initialDays: 5,
    generate: laundryDuringVisits,
  },
  {
    id: 'school-term-weekdays',
    description: 'A family launders school uniforms and sports kits on two weekdays during term and weekly during the break. The next term uses different weekdays.',
    initialDays: 4,
    generate: schoolLaundry,
  },
  {
    id: 'coffee-grounds-by-use',
    description: 'A resident empties the coffee machine’s used-grounds container when it fills, based on varying daily use at home.',
    initialDays: 4,
    generate: coffeeGroundsByUse,
  },
];

function validateScenarios() {
  const seeds = [0, 1, 2, 3, 17, 31, 1024, 40001, 4294967295];
  assert.equal(new Set(scenarios.map(({ id }) => id)).size, scenarios.length);

  let observationCount = 0;
  for (const scenario of scenarios) {
    assert.ok(Number.isInteger(scenario.initialDays) && scenario.initialDays > 0, scenario.id);
    const histories = new Set();
    for (const seed of seeds) {
      const generated = scenario.generate(seed);
      assert.deepEqual(generated, scenario.generate(seed), scenario.id);
      const { days, context } = generated;
      assert.ok(days.length >= 25 && days.length <= 60, scenario.id);
      for (const [i, day] of days.entries()) {
        assert.match(day, /^\d{4}-\d{2}-\d{2}$/, scenario.id);
        assert.equal(new Date(day).toISOString().slice(0, 10), day, scenario.id);
        assert.ok(i === 0 || day > days[i - 1], scenario.id);
      }
      if (context?.intendedDays) {
        assert.equal(context.intendedDays.length, days.length, scenario.id);
        for (const [i, day] of context.intendedDays.entries()) {
          assert.equal(new Date(day).toISOString().slice(0, 10), day, scenario.id);
          assert.ok(i === 0 || day > context.intendedDays[i - 1], scenario.id);
        }
      }
      for (const event of context?.visibleEvents ?? []) {
        assert.equal(new Date(event.availableOn).toISOString().slice(0, 10), event.availableOn, scenario.id);
        if (event.through) assert.ok(event.from <= event.through, scenario.id);
      }
      histories.add(JSON.stringify(days));
      observationCount += days.length;
    }
    assert.equal(histories.size, seeds.length, scenario.id);
  }

  const generate = (id, seed) => scenarios.find(scenario => scenario.id === id).generate(seed);
  const sampleFor = (id, seed) => generate(id, seed).days;
  const gap = (next, previous) => (Date.parse(next) - Date.parse(previous)) / DAY_MS;
  const averageGap = dates => gap(dates.at(-1), dates[0]) / (dates.length - 1);
  const logsBrewsBySeed = new Set();
  for (const seed of seeds) {
    const workdays = sampleFor('workday-evenings', seed);
    assert.ok(workdays.every(day => [1, 2, 3, 4, 5].includes(new Date(day).getUTCDay())));

    const lastWeekdays = sampleFor('last-weekday-of-month', seed);
    for (const day of lastWeekdays) {
      const date = new Date(day);
      const lastOfMonth = serialDate(date.getUTCFullYear(), date.getUTCMonth() + 1, 0);
      const lastWorkday = lastWeekdayOnOrBefore(lastOfMonth);
      const previousWorkday = lastWeekdayOnOrBefore(lastWorkday - 1);
      assert.ok([civilDate(lastWorkday), civilDate(previousWorkday)].includes(day));
    }

    const frequency = sampleFor('weekly-frequency-change', seed);
    assert.ok(Math.abs(averageGap(frequency.slice(0, 12)) - averageGap(frequency.slice(-12))) > 6);

    const phase = sampleFor('weekday-phase-change', seed);
    const isSaturday = day => new Date(day).getUTCDay() === 6;
    assert.equal(phase.slice(0, 12).filter(isSaturday).length, 0);
    assert.ok(phase.slice(-12).filter(isSaturday).length >= 8);

    const changedMonth = sampleFor('monthly-date-change', seed);
    assert.ok(changedMonth.slice(0, 12).every(day => Number(day.slice(-2)) <= 11));
    assert.ok(changedMonth.slice(-12).every(day => Number(day.slice(-2)) >= 16));

    const seasonal = sampleFor('seasonal-use', seed);
    const classifiedGaps = { warm: [], cold: [] };
    for (let i = 1; i < seasonal.length; i++) {
      const month = Number(seasonal[i - 1].slice(5, 7));
      classifiedGaps[month >= 4 && month <= 9 ? 'warm' : 'cold'].push(gap(seasonal[i], seasonal[i - 1]));
    }
    assert.ok(classifiedGaps.warm.length && classifiedGaps.cold.length);
    assert.ok(Math.max(...classifiedGaps.warm) < Math.min(...classifiedGaps.cold));

    const fixed = generate('late-weekly-keep-phase', seed);
    const reset = generate('late-weekly-reset-phase', seed);
    const branch = fixed.context.branchAfterObservation;
    assert.equal(reset.context.branchAfterObservation, branch);
    assert.deepEqual(fixed.days.slice(0, branch), reset.days.slice(0, branch));
    const delay = gap(fixed.days[branch - 1], fixed.context.intendedDays[branch - 1]);
    assert.ok(delay >= 2 && delay <= 4);
    assert.equal(gap(reset.days[branch], fixed.days[branch]), delay);

    const guestLaundry = generate('guest-laundry-volume', seed);
    const [visit] = guestLaundry.context.visibleEvents;
    const beforeVisit = guestLaundry.days.filter(day => day < visit.from);
    const duringVisit = guestLaundry.days.filter(day => day >= visit.from && day <= visit.through);
    assert.ok(duringVisit.length >= 4 && averageGap(duringVisit) <= 2);
    assert.ok(averageGap(beforeVisit) >= 4);

    const schoolTerm = generate('school-term-weekdays', seed);
    const [holiday, start] = schoolTerm.context.visibleEvents;
    const beforeBreak = schoolTerm.context.intendedDays.filter(day => day < holiday.from);
    const duringBreak = schoolTerm.context.intendedDays.filter(day => day >= holiday.from && day <= holiday.through);
    const afterBreak = schoolTerm.context.intendedDays.filter(day => day >= start.from);
    assert.ok(duringBreak.length >= 4 && averageGap(duringBreak) === 7);
    assert.ok(averageGap(beforeBreak) < 4 && averageGap(afterBreak) < 4);
    assert.ok(beforeBreak.every(day => !start.activityWeekdays.includes(new Date(day).getUTCDay())));
    assert.ok(afterBreak.every(day => start.activityWeekdays.includes(new Date(day).getUTCDay())));

    const coffee = generate('coffee-grounds-by-use', seed);
    const { dailyUsage, visibleEvents } = coffee.context;
    assert.ok(dailyUsage.length > coffee.days.length);
    assert.ok(dailyUsage.every(({ date, brews }, i) => {
      return gap(date, dailyUsage[i - 1]?.date ?? coffee.days[0]) === 1 && brews >= 0 && brews <= 4;
    }));
    const logsBrews = visibleEvents.length > 0;
    logsBrewsBySeed.add(logsBrews);
    if (logsBrews) {
      assert.equal(visibleEvents.length, dailyUsage.length);
      assert.ok(visibleEvents.every((event, i) => {
        return event.from === dailyUsage[i].date && event.brews === dailyUsage[i].brews
          && gap(event.availableOn, event.from) === 1;
      }));
    }
    const completionGaps = coffee.days.slice(1).map((day, i) => gap(day, coffee.days[i]));
    assert.ok(Math.min(...completionGaps) >= 2);
    assert.ok(new Set(completionGaps).size >= 2);
  }
  assert.equal(logsBrewsBySeed.size, 2);

  console.log(JSON.stringify({ scenarios: scenarios.length, seedCount: seeds.length, observationCount }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  validateScenarios();
}
