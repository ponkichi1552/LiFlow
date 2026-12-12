import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
const repository = await import('../src/platform/storage/repository.ts');
const { createPersonalChoreDefinitions } = await import('../src/domain/chores/personal-catalog.ts');
const { readAdaptivePersonalInside } = await import('../src/platform/storage/adaptive-personal-chores.ts');
const { addDays, daysBetween, localDateFromDate } = await import('../src/domain/scheduling/local-date.ts');
const { readPersonalAdaptiveContextInside } = await import('../src/platform/storage/repository-adaptive.ts');
const { createCalendarQueryRange, aggregateBusyMinutes, getDeviceTimeZone } = await import('../src/features/google-sync/calendar-availability.ts');
const { selectDateTasks } = await import('../src/domain/scheduling/date-tasks.ts');
const { projectV2PrivateTasks } = await import('../src/features/sharing/v2-ui/private-overlay.ts');
const { connectPersonalGoogleCalendar, updatePersonalGoogleCalendarStatus } = await import('../src/platform/storage/personal-google-calendar.ts');
const { deleteCalendarEvent, saveCalendarEvent } = await import('../src/platform/storage/calendar-events.ts');
const { newEventDraft } = await import('../src/domain/calendar/events.ts');
const { sharedDocumentDigest } = await import('../src/features/sharing/crypto.ts');
const house = repository.LOCAL_HOUSEHOLD_ID;

async function fixture(t, select = values => values.slice(0, 8), initialDay = '2026-11-01', restDays = [1, 2, 3, 4, 5, 6, 7]) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(`${initialDay}T01:00:00Z`) });
  const h = createDatabase(); t.after(() => h.connection.close()); await repository.initializeLocalDatabase(h.database);
  const definitions = select(createPersonalChoreDefinitions(house)).map(chore => ({ ...chore, enabled: true }));
  await repository.completeFirstSetup(h.database, { frequencyMode: 'balanced', restDays,
    enabledChoreIds: definitions.map(chore => chore.id), previousDates: {}, weatherLocation: null });
  const snapshot = () => repository.loadPlannerSnapshot(h.database);
  const clock = day => t.mock.timers.setTime(Date.parse(`${day}T01:00:00Z`));
  return { ...h, definitions, snapshot, clock };
}

test('recording a personal chore before its recommendation anchors the next round on the actual day and Undo restores it', async t => {
  const h = await fixture(t);
  const before = await h.snapshot();
  const today = localDateFromDate(new Date());
  const entry = before.scheduleEntries.find(row => row.suggestedDate > today);
  assert.ok(entry);
  const receipt = await repository.recordPersonalChore(h.database, entry.choreId, today);
  assert.ok(receipt?.adaptiveOperationId);
  assert.equal(receipt.completedLocalDate, today);
  assert.equal(receipt.scheduledDate, undefined);
  const after = await h.snapshot();
  assert.equal((await readAdaptivePersonalInside(h.database, entry.choreId)).state.lastPlanCompletion.date, today);
  assert.ok(selectDateTasks(after.scheduleEntries, after.completions, today, 3, after.chores)
    .some(task => task.choreId === entry.choreId && task.completed));
  assert.equal(await repository.recordPersonalChore(h.database, entry.choreId, today), undefined);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  assert.deepEqual((await h.snapshot()).scheduleEntries.find(row => row.choreId === entry.choreId), entry);
});

test('the personal recording entry point adopts a confirmed changed cycle and Undo restores the exact prior round', async t => {
  const h = await fixture(t, values => [values.find(chore => chore.frequencyDaysByMode.balanced === 14 && chore.personalRecipeId === 'liflow-catalog-6.006')
    ?? values.find(chore => chore.frequencyDaysByMode.balanced === 14)]);
  const [chore] = h.definitions;
  const id = chore.id;
  let date = localDateFromDate(new Date());
  let receipt; let preChange;
  for (const gap of [0, 14, 14, 14, 14, 14, 14, 7, 7, 7]) {
    date = addDays(date, gap);
    h.clock(date);
    preChange = await readAdaptivePersonalInside(h.database, id);
    receipt = await repository.recordPersonalChore(h.database, id, date);
    assert.ok(receipt?.adaptiveOperationId);
  }
  const published = await readAdaptivePersonalInside(h.database, id);
  assert.equal(preChange.state.model.method, 'median');
  assert.deepEqual(published.state.model, { method: 'recentCadence', days: 7 });
  assert.equal(published.plan.originalBaseDate, addDays(date, 7));
  assert.ok((await h.snapshot()).scheduleEntries.some(entry => entry.choreId === id && entry.cycleBaseDate === addDays(date, 7)));
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const undone = await readAdaptivePersonalInside(h.database, id);
  assert.deepEqual(undone.state.model, preChange.state.model);
  assert.deepEqual(undone.plan, preChange.plan);
});

test('a late completion retains the chosen slot and all future days of the next three-day window', async t => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'Asia/Tokyo';
  t.after(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });
  const h = await fixture(t, chores => [chores.find(chore => chore.frequencyDaysByMode.balanced === 7 && !chore.weatherSensitive)], '2024-01-01');
  const [{ id }] = h.definitions;
  for (const [actualDate, recordOn] of [['2024-01-01', '2024-01-01'], ['2024-01-09', '2024-01-15'], ['2024-01-15', '2024-01-15']]) {
    t.mock.timers.setTime(Date.parse(recordOn + 'T10:00:00Z'));
    assert.ok(await repository.recordPersonalChore(h.database, id, actualDate));
  }
  const prior = await readAdaptivePersonalInside(h.database, id);
  t.mock.timers.setTime(Date.parse('2024-01-29T10:00:00Z'));
  const receipt = await repository.recordPersonalChore(h.database, id, '2024-01-23');
  const { plan } = await readAdaptivePersonalInside(h.database, id);
  assert.equal(plan.originalBaseDate, '2024-01-29');
  assert.equal(plan.recommendedDate, '2024-01-30');
  assert.ok(plan.slot);
  assert.deepEqual(plan.displayedWindow, { from: '2024-01-29', through: '2024-01-31' });
  const shown = (await h.snapshot()).scheduleEntries.find(entry => entry.id === plan.id);
  assert.deepEqual([shown.windowStart, shown.windowEnd], ['2024-01-29', '2024-01-31']);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await readAdaptivePersonalInside(h.database, id);
  assert.equal(restored.planRevision, prior.planRevision);
  assert.deepEqual(restored.plan, prior.plan);
});

for (const blocked of [false, true]) {
  test(`a renewed two-day weekly habit ${blocked ? 'keeps the ordinary slot when fully booked' : 'picks the newly repeated weekday'}`, async t => {
    const previousZone = process.env.TZ;
    process.env.TZ = 'Asia/Tokyo';
    t.after(() => {
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    });
    const h = await fixture(t, () => [], '2024-07-03');
    const chore = await repository.addPersonalChore(h.database, { name: '検証用の家事', intervalDays: 4 });
    for (const date of ['2024-07-03', '2024-07-07', '2024-07-10', '2024-07-14', '2024-07-17',
      '2024-07-21', '2024-07-28', '2024-08-04', '2024-08-11', '2024-08-18', '2024-08-25',
      '2024-09-03', '2024-09-06', '2024-09-10', '2024-09-13']) {
      t.mock.timers.setTime(Date.parse(date + 'T10:00:00Z'));
      assert.ok(await repository.recordPersonalChore(h.database, chore.id, date));
    }
    t.mock.timers.setTime(Date.parse('2024-09-17T10:00:00Z'));
    if (blocked) for (const date of ['2024-09-19', '2024-09-20', '2024-09-21']) {
      await saveCalendarEvent(h.database, { expectedRevision: 0, value: {
        ...newEventDraft(date, 'Asia/Tokyo'), title: '検証用の予定', startMinute: 0, endMinute: 1439,
      } });
    }
    const prior = await readAdaptivePersonalInside(h.database, chore.id);
    const receipt = await repository.recordPersonalChore(h.database, chore.id, '2024-09-17');
    const view = await readAdaptivePersonalInside(h.database, chore.id);
    const shown = (await h.snapshot()).scheduleEntries.find(entry => entry.id === view.plan.id);
    assert.ok(view.plan.slot);
    assert.equal(shown.suggestedDate, blocked ? '2024-09-22' : '2024-09-20');
    assert.equal(view.plan.displayedWindow, null);
    assert.equal(view.state.placementFallback, undefined);
    assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
    const restored = await readAdaptivePersonalInside(h.database, chore.id);
    assert.deepEqual(restored.plan, prior.plan);
    assert.equal(restored.planRevision, prior.planRevision);
  });
}

test('recording an every-other-week chore keeps its next period when an alternating fit lacks prior support', async t => {
  const dates = ['2023-06-04', '2023-06-17', '2023-07-02', '2023-07-16', '2023-08-01', '2023-08-13'];
  const h = await fixture(t, chores => [chores.find(chore => chore.frequencyDaysByMode.balanced === 14 && !chore.weatherSensitive)], dates[0]);
  const [{ id }] = h.definitions;
  let receipt;
  let previous;
  for (const date of dates) {
    h.clock(date);
    previous = await readAdaptivePersonalInside(h.database, id);
    receipt = await repository.recordPersonalChore(h.database, id, date);
    assert.ok(receipt?.adaptiveOperationId);
  }
  const [round] = (await h.snapshot()).scheduleEntries;
  assert.equal(round.cycleBaseDate, '2023-08-27');
  assert.equal(round.windowStart, '2023-08-25');
  assert.equal(round.windowEnd, '2023-08-29');
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  assert.deepEqual((await readAdaptivePersonalInside(h.database, id)).plan, previous.plan);
});

for (const blocked of [false, true]) {
  test(`a single-day calendar habit ${blocked ? 'keeps its ordinary day when booked' : 'follows the second Sunday'} and undoes exactly`, async t => {
    const dates = ['2003-01-12', '2003-02-09', '2003-03-09', '2003-04-13', '2003-05-11', '2003-06-08'];
    const h = await fixture(t, () => [], dates[0]);
    const { id } = await repository.addPersonalChore(h.database, { name: '月ごとの手入れ', intervalDays: 30 });
    const read = () => readAdaptivePersonalInside(h.database, id);
    for (const date of dates.slice(0, -1)) {
      h.clock(date);
      assert.ok((await repository.recordPersonalChore(h.database, id, date))?.adaptiveOperationId);
    }
    h.clock(dates.at(-1));
    const book = () => saveCalendarEvent(h.database, { expectedRevision: 0, value: {
      ...newEventDraft('2003-07-13', getDeviceTimeZone()), title: '終日外出', startMinute: 0, endMinute: 1439,
    } });
    if (blocked) await book();
    const prior = await read();
    const receipt = await repository.recordPersonalChore(h.database, id, dates.at(-1));
    assert.ok(receipt?.adaptiveOperationId);
    const check = async expected => {
      const entry = (await h.snapshot()).scheduleEntries.find(row => row.choreId === id);
      assert.deepEqual([entry.suggestedDate, entry.windowStart, entry.windowEnd], [expected, expected, expected]);
      const view = await read();
      assert.ok(view.plan.slot);
      assert.equal(view.plan.displayedWindow, null);
      assert.equal(view.state.placementFallback, undefined);
    };
    await check(blocked ? '2003-07-06' : '2003-07-13');
    if (!blocked) {
      await book();
      await check('2003-07-06');
    }
    assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
    const restored = await read();
    assert.deepEqual(restored.plan, prior.plan);
    assert.equal(restored.planRevision, prior.planRevision);
  });
}

test('a single-day calendar habit cannot override equal or alternating gaps or a missing month', async () => {
  const { exactMonthlySlot } = await import('../src/domain/scheduling/adaptive/recommendation/monthly-slot-distribution.mjs');
  assert.equal(exactMonthlySlot(['2025-01-11', '2025-02-08', '2025-03-08', '2025-04-05', '2025-05-03'], 28, '2025-05-31'), undefined);
  assert.equal(exactMonthlySlot(['2025-03-01', '2025-04-05', '2025-05-03', '2025-06-07', '2025-07-05'], 30, '2025-08-09'), undefined);
  assert.equal(exactMonthlySlot(['2025-01-11', '2025-02-08', '2025-03-08', '2025-05-10', '2025-06-14'], 30, '2025-07-19'), undefined);
});

for (const kind of ['catalog', 'booked', 'weather', 'appliance', 'explicit']) {
  test(`an automatic window can follow the last Thursday while respecting placement and settings — ${kind}`, async t => {
    const dates = ['1979-09-27', '1979-10-25', '1979-11-29', '1979-12-27', '1980-01-31',
      '1980-02-28', '1980-03-27', '1980-04-24', '1980-05-29', '1980-06-26'];
    const recipe = kind === 'weather' ? 'liflow-catalog-6.075' : 'liflow-catalog-6.014';
    const h = await fixture(t, chores => kind === 'appliance' ? [] : [chores.find(c => c.personalRecipeId === recipe)], dates[0], [6, 7]);
    let id = h.definitions[0]?.id;
    if (kind === 'weather') await repository.updatePlannerSettings(h.database, {
      frequencyMode: 'relaxed', restDays: [6, 7], heavyDailyLimit: 2, normalDailyLimit: 3,
    });
    if (kind === 'explicit') await repository.updateChoreDefinition(h.database, { ...h.definitions[0], userWindowRadiusDays: 2 });
    if (kind === 'appliance') {
      const product = { manufacturer: 'QA', productName: '清掃機', modelNumber: 'MODEL-A', manualUrl: 'uploaded-manual:fixture' };
      const task = { name: 'フィルター清掃', recommendedIntervalDays: 30, steps: ['清掃する'], tools: ['布'],
        safetyCautions: [], evidence: [], estimatedMinutes: 15 };
      const analysis = { manufacturer: 'QA', model: 'MODEL-A', tasks: [task], analyzedAt: new Date().toISOString(), requiresUserReview: true };
      const result = await repository.saveReviewedApplianceCare(h.database, product, analysis, [{ task }]);
      id = (await h.snapshot()).chores.find(chore => chore.applianceId === result.applianceId).id;
    }
    const read = () => readAdaptivePersonalInside(h.database, id);
    const shown = async () => (await h.snapshot()).scheduleEntries.find(entry => entry.choreId === id);
    let prior, receipt;
    for (const date of dates) {
      h.clock(date);
      if (kind === 'booked' && date === dates.at(-1)) {
        for (let day = 0; day < 5; day++) await saveCalendarEvent(h.database, { expectedRevision: 0, value: {
          ...newEventDraft(addDays('1980-07-29', day), getDeviceTimeZone()), title: '終日外出', startMinute: 0, endMinute: 1439,
        } });
      }
      prior = await read();
      receipt = kind === 'appliance' ? await repository.completeChoreWithReceipt(h.database, await shown())
        : await repository.recordPersonalChore(h.database, id, date);
      assert.ok(receipt);
    }
    const entry = await shown();
    const view = await read();
    assert.equal(view.state.policy.initialDays[view.state.policy.mode], 30);
    assert.ok(view.plan.slot);
    assert.deepEqual([entry.suggestedDate, entry.windowStart, entry.windowEnd], kind === 'catalog'
      ? ['1980-08-02', '1980-07-29', '1980-08-02'] : kind === 'explicit'
        ? ['1980-07-26', '1980-07-22', '1980-07-26'] : ['1980-07-26', '1980-07-24', '1980-07-28']);
    assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
    const restored = await read();
    assert.deepEqual(restored.plan, prior.plan);
    assert.equal(restored.planRevision, prior.planRevision);
  });
}

for (const blocked of ['never', 'before', 'after']) {
  test(`a repeating cycle keeps the two observed weekdays and falls back on a booking — ${blocked}`, async t => {
    const dates = ['2026-03-07', '2026-03-10', '2026-03-14', '2026-03-17'];
    const h = await fixture(t, () => [], dates[0], [6, 7]);
    const { id } = await repository.addPersonalChore(h.database, { name: '週2回の手入れ', intervalDays: 4 });
    const book = () => saveCalendarEvent(h.database, { expectedRevision: 0, value: {
      ...newEventDraft('2026-03-21', getDeviceTimeZone()), title: '終日外出', startMinute: 0, endMinute: 1439,
    } });
    const read = () => readAdaptivePersonalInside(h.database, id);
    const check = async expected => {
      const entry = (await h.snapshot()).scheduleEntries.find(row => row.choreId === id);
      assert.deepEqual([entry.suggestedDate, entry.windowStart, entry.windowEnd], [expected, expected, expected]);
      const view = await read();
      assert.ok(view.plan.slot);
      assert.equal(view.plan.displayedWindow, null);
      assert.equal(view.state.placementFallback, undefined);
    };
    for (const date of dates.slice(0, -1)) {
      h.clock(date);
      assert.ok((await repository.recordPersonalChore(h.database, id, date))?.adaptiveOperationId);
    }
    h.clock(dates.at(-1));
    if (blocked === 'before') await book();
    const prior = await read();
    const receipt = await repository.recordPersonalChore(h.database, id, dates.at(-1));
    await check(blocked === 'before' ? '2026-03-20' : '2026-03-21');
    if (blocked === 'after') {
      await book();
      await check('2026-03-20');
    }
    assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
    const restored = await read();
    assert.deepEqual(restored.plan, prior.plan);
    assert.equal(restored.planRevision, prior.planRevision);
  });
}

for (const kind of ['catalog', 'weather', 'appliance', 'fixed', 'explicit']) {
  test(`a repeating cycle follows weekends while respecting the chore and its settings — ${kind}`, async t => {
    const dates = ['2026-03-07', '2026-03-08', '2026-03-14', '2026-03-15', '2026-03-21', '2026-03-22', '2026-03-28'];
    const recipe = kind === 'weather' ? 'liflow-catalog-6.016' : 'liflow-catalog-6.001';
    const h = await fixture(t, chores => kind === 'catalog' || kind === 'weather'
      ? [chores.find(c => c.personalRecipeId === recipe)] : [], dates[0], [6, 7]);
    let id = h.definitions[0]?.id;
    if (kind === 'appliance') {
      const product = { manufacturer: 'QA', productName: '清掃機', modelNumber: 'MODEL-A', manualUrl: 'uploaded-manual:fixture' };
      const task = { name: 'フィルター清掃', recommendedIntervalDays: 7, steps: ['清掃する'], tools: ['布'],
        safetyCautions: [], evidence: [], estimatedMinutes: 15 };
      const analysis = { manufacturer: 'QA', model: 'MODEL-A', tasks: [task], analyzedAt: new Date().toISOString(), requiresUserReview: true };
      const result = await repository.saveReviewedApplianceCare(h.database, product, analysis, [{ task }]);
      id = (await h.snapshot()).chores.find(chore => chore.applianceId === result.applianceId).id;
    } else if (!id) {
      const chore = await repository.addPersonalChore(h.database, { name: '週末の手入れ', intervalDays: 4 });
      id = chore.id;
      if (kind === 'fixed') await repository.updateChoreSettings(h.database, id, { cycleDays: 4 });
      else await repository.updateChoreDefinition(h.database, { ...chore, userWindowRadiusDays: 1 });
    }
    const shown = async () => (await h.snapshot()).scheduleEntries.find(entry => entry.choreId === id);
    const read = () => readAdaptivePersonalInside(h.database, id);
    let prior, receipt;
    for (const date of dates) {
      h.clock(date);
      prior = await read();
      receipt = kind === 'appliance' ? await repository.completeChoreWithReceipt(h.database, await shown())
        : await repository.recordPersonalChore(h.database, id, date);
      assert.ok(receipt);
    }
    const entry = await shown();
    const view = await read();
    assert.ok(view.plan.slot);
    assert.equal(view.state.validUnitCount, kind === 'fixed' ? 0 : dates.length);
    const day = kind === 'catalog' ? '2026-03-29' : kind === 'fixed' ? '2026-04-01' : '2026-04-04';
    assert.deepEqual([entry.suggestedDate, entry.windowStart, entry.windowEnd], kind === 'explicit'
      ? [day, '2026-04-03', '2026-04-05'] : [day, day, day]);
    if (kind === 'catalog') assert.equal(view.plan.monthlyFallback.date, '2026-04-04');
    assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
    assert.deepEqual((await read()).plan, prior.plan);
  });
}

test('a repeating cycle needs independent support after a skipped slot or a temporary change', async () => {
  const { repeatedCycleGap } = await import('../src/domain/scheduling/adaptive/recommendation/repeated-cycle.ts');
  assert.equal(repeatedCycleGap([3, 4, 3, 4, 3, 4, 7], 4), 3);
  assert.equal(repeatedCycleGap([4, 8, 7, 3, 4, 8, 7, 3], 6), 4);
  assert.equal(repeatedCycleGap([7, 7, 7, 7, 12, 12], 7), undefined);
  assert.equal(repeatedCycleGap([7, 7, 7, 7, 12, 12, 12], 7), 12);
  assert.equal(repeatedCycleGap([7, 7, 7, 7, 12, 12, 12, 7, 7], 7), 7);
  assert.equal(repeatedCycleGap([1, 1, 1, 1], 1), undefined);
  assert.equal(repeatedCycleGap([1, 6, 0, 1, 6], 4), undefined);
});

test('a monthly calendar slot adapts to the number of days in the month without widening the issued window', async t => {
  const originalZone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  t.after(() => {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  });
  const h = await fixture(t, chores => [chores.find(chore => chore.frequencyDaysByMode.balanced === 30 && !chore.weatherSensitive)], '2022-11-01');
  const [{ id }] = h.definitions;
  const read = () => readAdaptivePersonalInside(h.database, id);
  for (const [actualDate, receivedAt] of [
    ['2022-10-31', '2022-10-31T23:00:00.000Z'],
    ['2022-11-30', '2022-12-06T00:00:00.000Z'],
    ['2022-12-29', '2023-01-03T00:00:00.000Z'],
    ['2023-01-31', '2023-02-07T00:00:00.000Z'],
  ]) {
    t.mock.timers.setTime(Date.parse(receivedAt));
    assert.ok(await repository.recordPersonalChore(h.database, id, actualDate));
  }
  t.mock.timers.setTime(Date.parse('2023-04-03T23:00:00.000Z'));
  const prior = await read();
  const receipt = await repository.recordPersonalChore(h.database, id, '2023-03-31');
  assert.ok(receipt?.adaptiveOperationId);
  const { plan } = await read();
  const shown = (await h.snapshot()).scheduleEntries.find(entry => entry.id === plan.id);
  assert.deepEqual([shown.suggestedDate, shown.windowStart, shown.windowEnd],
    ['2023-04-29', '2023-04-26', '2023-05-02']);
  assert.ok(plan.slot);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await read();
  assert.equal(restored.planRevision, prior.planRevision);
  assert.deepEqual(restored.plan, prior.plan);
});

test('a booked monthly recommendation falls back to the ordinary range without widening or losing its slot', async t => {
  const originalZone = process.env.TZ;
  process.env.TZ = 'Asia/Tokyo';
  t.after(() => {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  });
  const h = await fixture(t, chores => [chores.find(chore => chore.frequencyDaysByMode.balanced === 30 && !chore.weatherSensitive)], '2022-10-17');
  const [{ id }] = h.definitions;
  const read = () => readAdaptivePersonalInside(h.database, id);
  for (const [day, delay] of [
    ['2022-10-15', 2], ['2022-11-19', 2], ['2022-12-19', 0], ['2023-01-21', 2], ['2023-02-18', 0],
    ['2023-04-16', 1], ['2023-05-20', 2], ['2023-06-17', 2], ['2023-07-14', 3], ['2023-08-19', 2],
    ['2023-10-21', 2], ['2023-11-18', 2], ['2023-12-16', 2], ['2024-01-22', 0], ['2024-02-17', 2],
    ['2024-03-16', 0], ['2024-07-22', 0], ['2024-08-17', 2], ['2024-09-21', 2], ['2024-11-16', 0],
  ]) {
    t.mock.timers.setTime(Date.parse(addDays(day, delay) + 'T10:00:00Z'));
    assert.ok(await repository.recordPersonalChore(h.database, id, day));
  }
  t.mock.timers.setTime(Date.parse('2025-01-20T10:00:00Z'));
  const prior = await read();
  const receipt = await repository.recordPersonalChore(h.database, id, '2025-01-18');
  assert.ok(receipt?.adaptiveOperationId);
  const recommendation = (await read()).plan;
  assert.equal(recommendation.recommendedDate, '2025-02-17');
  assert.deepEqual(recommendation.displayedWindow, { from: '2025-02-14', through: '2025-02-20' });
  assert.ok(recommendation.slot);

  const eventIds = [];
  for (let offset = -7; offset <= 7; offset++) {
    const day = addDays('2025-02-17', offset);
    eventIds.push(await saveCalendarEvent(h.database, { expectedRevision: 0, value: {
      ...newEventDraft(day, 'Asia/Tokyo'), title: '検証用の予定', startMinute: 0, endMinute: 1439,
    } }));
  }
  const shown = (await h.snapshot()).scheduleEntries.find(entry => entry.id === recommendation.id);
  assert.deepEqual([shown.suggestedDate, shown.windowStart, shown.windowEnd],
    ['2025-03-15', '2025-03-12', '2025-03-18']);
  assert.ok((await read()).plan.slot);

  for (const eventId of eventIds) await deleteCalendarEvent(h.database, { id: eventId, expectedRevision: 1 });
  assert.equal((await h.snapshot()).scheduleEntries.find(entry => entry.id === recommendation.id).suggestedDate, '2025-03-15');
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await read();
  assert.equal(restored.planRevision, prior.planRevision);
  assert.deepEqual(restored.plan, prior.plan);
});

for (const scenario of [
  {
    name: 'a fortnightly plan survives a doubled interval after prior 14-day completions',
    zone: 'Europe/Zurich', period: 14,
    dates: [
      ['2023-05-19', '2023-05-22T17:00:00.000Z'],
      ['2023-06-18', '2023-06-19T17:00:00.000Z'],
      ['2023-07-02', '2023-07-02T17:00:00.000Z'],
      ['2023-07-16', '2023-07-17T17:00:00.000Z'],
      ['2023-07-29', '2023-07-31T17:00:00.000Z'],
      ['2023-08-13', '2023-08-14T17:00:00.000Z'],
      ['2023-08-25', '2023-08-28T17:00:00.000Z'],
      ['2023-09-10', '2023-09-11T17:00:00.000Z'],
      ['2023-10-09', '2023-10-09T17:00:00.000Z'],
      ['2023-10-22', '2023-10-23T17:00:00.000Z'],
      ['2023-12-03', '2023-12-04T18:00:00.000Z'],
    ],
    expected: ['2023-12-17', '2023-12-14', '2023-12-20'],
  },
  {
    name: 'early records of two monthly slots recover an upcoming month-end',
    zone: 'America/New_York', period: 14,
    dates: [
      ['2022-12-31', '2023-01-03T00:00:00.000Z'],
      ['2023-01-31', '2023-02-07T00:00:00.000Z'],
      ['2023-02-14', '2023-02-15T00:00:00.000Z'],
      ['2023-02-28', '2023-03-01T00:00:00.000Z'],
      ['2023-03-12', '2023-03-13T23:00:00.000Z'],
    ],
    expected: ['2023-03-31', '2023-03-29', '2023-04-02'],
  },
  {
    name: 'repeated completions on a new monthly date update the recommendation',
    zone: 'Pacific/Honolulu', period: 30,
    dates: [
      ['2022-04-08', '2022-04-09T05:00:00.000Z'],
      ['2022-05-06', '2022-05-07T05:00:00.000Z'],
      ['2022-06-06', '2022-06-07T05:00:00.000Z'],
      ['2022-07-06', '2022-07-07T05:00:00.000Z'],
      ['2022-08-05', '2022-08-06T05:00:00.000Z'],
      ['2022-09-06', '2022-09-07T05:00:00.000Z'],
      ['2022-10-04', '2022-10-05T05:00:00.000Z'],
      ['2022-11-06', '2022-11-07T05:00:00.000Z'],
      ['2023-01-07', '2023-01-12T05:00:00.000Z'],
      ['2023-02-06', '2023-02-07T05:00:00.000Z'],
      ['2023-03-06', '2023-03-08T05:00:00.000Z'],
      ['2023-04-18', '2023-04-19T05:00:00.000Z'],
      ['2023-05-18', '2023-05-19T05:00:00.000Z'],
      ['2023-06-20', '2023-06-21T05:00:00.000Z'],
    ],
    expected: ['2023-07-18', '2023-07-15', '2023-07-21'],
  },
]) {
  test(scenario.name, async t => {
    const originalZone = process.env.TZ;
    process.env.TZ = scenario.zone;
    t.after(() => {
      if (originalZone === undefined) delete process.env.TZ;
      else process.env.TZ = originalZone;
    });
    const h = await fixture(t,
      chores => [chores.find(chore => chore.frequencyDaysByMode.balanced === scenario.period && !chore.weatherSensitive)],
      scenario.dates[0][1].slice(0, 10));
    const [{ id }] = h.definitions;
    const read = () => readAdaptivePersonalInside(h.database, id);
    for (const [actualDate, recordedAt] of scenario.dates.slice(0, -1)) {
      t.mock.timers.setTime(Date.parse(recordedAt));
      assert.ok(await repository.recordPersonalChore(h.database, id, actualDate));
    }
    const [actualDate, recordedAt] = scenario.dates.at(-1);
    t.mock.timers.setTime(Date.parse(recordedAt));
    const before = await read();
    const receipt = await repository.recordPersonalChore(h.database, id, actualDate);
    assert.ok(receipt?.adaptiveOperationId);
    const { plan } = await read();
    const shown = (await h.snapshot()).scheduleEntries.find(entry => entry.id === plan.id);
    assert.deepEqual([shown.suggestedDate, shown.windowStart, shown.windowEnd], scenario.expected);
    assert.ok(plan.slot);
    assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
    const restored = await read();
    assert.equal(restored.planRevision, before.planRevision);
    assert.deepEqual(restored.plan, before.plan);
  });
}

test('a missing monthly completion does not move an established weekday out of the next personal window', async t => {
  const h = await fixture(t, chores => [chores.find(chore =>
    chore.frequencyDaysByMode.balanced === 30 && !chore.weatherSensitive)], '2022-10-01');
  const [{ id }] = h.definitions;
  const records = [
    ['2022-10-01', 0], ['2022-11-06', 0], ['2022-12-04', 3], ['2023-01-01', 4],
    ['2023-02-05', 0], ['2023-03-05', 2], ['2023-04-02', 0], ['2023-05-07', 0],
    ['2023-06-04', 0], ['2023-07-02', 0], ['2023-08-05', 0], ['2023-09-03', 0],
    ['2023-11-05', 0], ['2023-12-03', 2], ['2024-01-08', 1], ['2024-02-04', 0],
  ];
  let previous;
  let receipt;
  for (const [performed, delay] of records) {
    const received = addDays(performed, delay);
    t.mock.timers.setTime(new Date(received + 'T18:00:00').getTime());
    previous = await readAdaptivePersonalInside(h.database, id);
    receipt = await repository.recordPersonalChore(h.database, id, performed);
    assert.ok(receipt?.adaptiveOperationId);
  }
  const published = await readAdaptivePersonalInside(h.database, id);
  const entry = (await h.snapshot()).scheduleEntries.find(row => row.id === published.plan.id);
  assert.equal(entry.cycleBaseDate, '2024-03-06');
  assert.deepEqual(published.plan.displayedWindow, { from: '2024-03-03', through: '2024-03-09' });
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await readAdaptivePersonalInside(h.database, id);
  assert.deepEqual(restored.plan, previous.plan);
  assert.equal(restored.planRevision, previous.planRevision);
});

test('a missing early-month completion does not skip the next early-month round', async t => {
  const h = await fixture(t, chores => [chores.find(chore =>
    chore.frequencyDaysByMode.balanced === 14 && !chore.weatherSensitive)], '2022-01-12');
  const [{ id }] = h.definitions;
  const records = [
    ['2022-01-12', 0], ['2022-01-31', 0], ['2022-02-14', 0], ['2022-02-28', 0],
    ['2022-03-14', 0], ['2022-03-28', 3], ['2022-04-12', 0], ['2022-04-30', 1],
    ['2022-05-13', 0], ['2022-05-30', 0], ['2022-06-14', 0], ['2022-06-30', 0],
    ['2022-07-31', 0], ['2022-08-16', 1], ['2022-08-31', 0], ['2022-09-14', 3],
    ['2022-09-30', 0], ['2022-10-14', 3], ['2022-10-31', 0], ['2022-11-14', 3],
    ['2022-12-14', 0], ['2022-12-31', 0], ['2023-01-14', 0], ['2023-01-31', 0],
    ['2023-02-14', 3], ['2023-02-28', 2], ['2023-03-14', 1], ['2023-03-31', 0],
    ['2023-04-30', 2], ['2023-05-14', 4], ['2023-05-31', 0],
  ];
  const read = () => readAdaptivePersonalInside(h.database, id);
  let previous;
  let receipt;
  for (const [performed, delay] of records) {
    t.mock.timers.setTime(new Date(addDays(performed, delay) + 'T18:00:00').getTime());
    previous = await read();
    receipt = await repository.recordPersonalChore(h.database, id, performed);
    assert.ok(receipt?.adaptiveOperationId);
  }
  const published = await read();
  const entry = (await h.snapshot()).scheduleEntries.find(row => row.id === published.plan.id);
  assert.equal(entry.cycleBaseDate, '2023-06-14');
  assert.deepEqual(published.plan.displayedWindow, { from: '2023-06-11', through: '2023-06-17' });

  const older = await repository.recordPersonalChore(h.database, id, '2023-05-06');
  assert.ok(older);
  assert.deepEqual((await read()).plan, published.plan);
  assert.equal(await repository.undoCompletionReceipt(h.database, older), true);
  assert.deepEqual((await read()).plan, published.plan);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await read();
  assert.deepEqual(restored.plan, previous.plan);
  assert.equal(restored.planRevision, previous.planRevision);
});

test('a new month-end model retains its rule date while the published round keeps the earlier slot', async t => {
  const h = await fixture(t, chores => [chores.find(chore =>
    chore.frequencyDaysByMode.balanced === 14 && !chore.weatherSensitive)], '2023-05-01');
  const [{ id }] = h.definitions;
  const records = [
    ['2023-04-30', 1], ['2023-05-13', 2], ['2023-05-31', 5], ['2023-06-15', 4],
    ['2023-07-13', 4], ['2023-08-31', 4], ['2023-09-13', 0], ['2023-09-30', 2],
    ['2023-10-13', 3], ['2023-10-31', 6], ['2023-11-13', 0], ['2023-11-30', 4],
    ['2023-12-15', 3], ['2024-01-13', 2], ['2024-01-31', 5], ['2024-02-13', 6],
    ['2024-02-29', 4], ['2024-03-13', 5], ['2024-05-13', 0], ['2024-05-31', 0],
    ['2024-06-30', 1],
  ];
  const read = () => readAdaptivePersonalInside(h.database, id);
  let previous;
  let receipt;
  for (const [performed, delay] of records) {
    t.mock.timers.setTime(new Date(addDays(performed, delay) + 'T18:00:00').getTime());
    previous = await read();
    receipt = await repository.recordPersonalChore(h.database, id, performed);
    assert.ok(receipt?.adaptiveOperationId);
  }
  const published = await read();
  const entry = (await h.snapshot()).scheduleEntries.find(row => row.id === published.plan.id);
  assert.notEqual(previous.state.model.method, 'monthEnd');
  assert.equal(published.state.model.method, 'monthEnd');
  assert.equal(entry.cycleBaseDate, '2024-07-13');
  assert.equal(published.plan.ruleBaseDate, '2024-07-31');
  assert.deepEqual(published.plan.displayedWindow, { from: '2024-07-10', through: '2024-07-16' });
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await read();
  assert.deepEqual(restored.state.model, previous.state.model);
  assert.deepEqual(restored.plan, previous.plan);
  assert.equal(restored.planRevision, previous.planRevision);
});

test('the first weekly plan follows its new weekday when the recommendation confirms it', async t => {
  const h = await fixture(t, chores => [chores.find(chore =>
    chore.frequencyDaysByMode.balanced === 14 && !chore.weatherSensitive)], '2023-06-01');
  const [{ id }] = h.definitions;
  const records = [
    ['2023-05-30', 2], ['2023-06-15', 0], ['2023-06-27', 0], ['2023-07-13', 3],
    ['2023-07-27', 0], ['2023-08-10', 0], ['2023-08-24', 0], ['2023-09-05', 0],
    ['2023-09-19', 0], ['2023-10-07', 0], ['2023-11-02', 2], ['2023-11-14', 0],
    ['2023-11-30', 0], ['2023-12-14', 1], ['2023-12-28', 0], ['2024-01-11', 0],
    ['2024-01-18', 0], ['2024-01-25', 0], ['2024-01-31', 0], ['2024-02-08', 0],
    ['2024-02-15', 1], ['2024-02-22', 0], ['2024-02-29', 0], ['2024-03-07', 4],
    ['2024-03-14', 1], ['2024-03-21', 0], ['2024-04-11', 0], ['2024-04-16', 0],
    ['2024-04-25', 0], ['2024-05-02', 0], ['2024-05-11', 0], ['2024-05-16', 0],
    ['2024-05-30', 0], ['2024-06-04', 1], ['2024-06-13', 4], ['2024-06-20', 0],
  ];
  const read = () => readAdaptivePersonalInside(h.database, id);
  let previous;
  let receipt;
  for (const [performed, delay] of records) {
    t.mock.timers.setTime(new Date(addDays(performed, delay) + 'T18:00:00').getTime());
    previous = await read();
    receipt = await repository.recordPersonalChore(h.database, id, performed);
    assert.ok(receipt?.adaptiveOperationId);
  }
  const published = await read();
  assert.notEqual(previous.state.model.method, 'weekly');
  assert.deepEqual(published.state.model, { method: 'weekly', weeks: 1, weekday: 4, anchor: '2024-06-20' });
  const row = (await h.snapshot()).scheduleEntries.find(entry => entry.id === published.plan.id);
  assert.equal(row.cycleBaseDate, '2024-06-27');
  assert.equal(published.plan.displayedWindow, null);
  assert.deepEqual(published.plan.cadenceReference, { date: '2024-06-28', radius: 0 });
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await read();
  assert.deepEqual(restored.state.model, previous.state.model);
  assert.deepEqual(restored.plan, previous.plan);
  assert.equal(restored.planRevision, previous.planRevision);
});

test('a calibrated date includes the next completion without widening a personal period', async t => {
  const h = await fixture(t, chores => [chores.find(chore =>
    chore.frequencyDaysByMode.balanced === 14 && !chore.weatherSensitive)], '2023-06-19');
  const [{ id }] = h.definitions;
  const records = [
    ['2023-06-18', 1], ['2023-06-25', 1], ['2023-07-09', 1], ['2023-07-23', 1],
    ['2023-08-01', 6], ['2023-08-08', 6], ['2023-08-20', 1],
  ];
  const read = () => readAdaptivePersonalInside(h.database, id);
  let prior;
  let receipt;
  for (const [performed, delay] of records) {
    t.mock.timers.setTime(new Date(addDays(performed, delay) + 'T18:00:00').getTime());
    prior = await read();
    receipt = await repository.recordPersonalChore(h.database, id, performed);
    assert.ok(receipt?.adaptiveOperationId);
  }
  const published = await read();
  const row = (await h.snapshot()).scheduleEntries.find(entry => entry.id === published.plan.id);
  assert.equal(row.cycleBaseDate, '2023-08-28');
  assert.deepEqual(published.plan.displayedWindow, { from: '2023-08-27', through: '2023-08-29' });
  assert.equal(published.plan.ruleBaseDate, '2023-08-30');
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await read();
  assert.deepEqual(restored.state.model, prior.state.model);
  assert.deepEqual(restored.plan, prior.plan);
  assert.equal(restored.planRevision, prior.planRevision);
});

test('missed fortnightly records cannot push a new personal recommendation past an entire calendar month', async t => {
  const gaps = [0, 28, 14, 14, 14, 28, 14, 14, 14, 14, 14, 14, 14, 28, 14, 14, 14, 14,
    15, 13, 16, 12, 14, 13, 15, 14, 14, 14, 14, 13, 29, 14, 14, 42, 28, 14];
  const receiptDelays = [0, 5, 0, 0, 0, 7, 0, 0, 1, 6, 8, 0, 0, 0, 0, 1, 0, 5,
    0, 2, 7, 0, 0, 0, 5, 4, 0, 0, 0, 5, 0, 0, 0, 0, 5, 0];
  let performed = '2023-12-10';
  const h = await fixture(t, chores => [chores.find(chore =>
    chore.frequencyDaysByMode.balanced === 14 && !chore.weatherSensitive)], performed);
  const [{ id }] = h.definitions;
  let previous;
  let receipt;
  for (const [index, gap] of gaps.entries()) {
    performed = addDays(performed, gap);
    const received = addDays(performed, receiptDelays[index]);
    t.mock.timers.setTime(new Date(received + 'T18:00:00').getTime());
    previous = await readAdaptivePersonalInside(h.database, id);
    receipt = await repository.recordPersonalChore(h.database, id, performed);
    assert.ok(receipt?.adaptiveOperationId);
  }
  const published = await readAdaptivePersonalInside(h.database, id);
  assert.equal(performed, '2025-07-20');
  assert.equal(published.state.model.method, 'monthEnd');
  const entry = (await h.snapshot()).scheduleEntries.find(row => row.id === published.plan.id);
  assert.equal(entry.cycleBaseDate, '2025-08-03');
  assert.deepEqual(published.plan.displayedWindow, { from: '2025-07-31', through: '2025-08-06' });
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await readAdaptivePersonalInside(h.database, id);
  assert.deepEqual(restored.plan, previous.plan);
  assert.equal(restored.planRevision, previous.planRevision);
});

test('a completion between established fortnightly slots can share its next date with a weekly schedule', async t => {
  const h = await fixture(t, chores => [chores.find(chore =>
    chore.frequencyDaysByMode.balanced === 14 && !chore.weatherSensitive)], '2023-01-16');
  const [{ id }] = h.definitions;
  const gaps = [0, 16, 14, 14, 14, 28, 12, 16, 13, 16, 13, 14, 14, 30, 5];
  const receiptDelays = [6, 4, 4, 4, 4, 4, 6, 4, 5, 3, 4, 4, 4, 0, 0];
  let performed = '2023-01-10';
  let previous, receipt;
  for (const [index, gap] of gaps.entries()) {
    performed = addDays(performed, gap);
    const received = addDays(performed, receiptDelays[index]);
    t.mock.timers.setTime(new Date(received + 'T18:00:00').getTime());
    previous = await readAdaptivePersonalInside(h.database, id);
    receipt = await repository.recordPersonalChore(h.database, id, performed);
    assert.ok(receipt?.adaptiveOperationId);
  }
  const published = await readAdaptivePersonalInside(h.database, id);
  const entry = (await h.snapshot()).scheduleEntries.find(row => row.id === published.plan.id);
  assert.equal(performed, '2023-08-17');
  assert.equal(entry.cycleBaseDate, '2023-08-26');
  assert.deepEqual(published.plan.displayedWindow, { from: '2023-08-24', through: '2023-08-28' });
  assert.equal(published.state.model.days, 14);
  assert.equal(published.plan.ruleBaseDate, '2023-08-31');
  assert.deepEqual(published.plan.cadenceReference, { date: '2023-08-31', radius: 2 });
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await readAdaptivePersonalInside(h.database, id);
  assert.deepEqual(restored.plan, previous.plan);
  assert.equal(restored.planRevision, previous.planRevision);
});

test('a learned recommendation keeps the displayed plan and its cadence reference through completion and Undo', async t => {
  const dates = ['2023-09-08', '2023-09-15'];
  const h = await fixture(t, chores => [chores.find(chore => chore.id === 'liflow-catalog-6.013')], dates[0]);
  const [{ id }] = h.definitions;
  for (const date of dates) {
    h.clock(date);
    assert.ok(await repository.recordPersonalChore(h.database, id, date));
  }
  const published = await readAdaptivePersonalInside(h.database, id);
  assert.equal(published.plan.recommendedDate, '2023-09-22');
  assert.deepEqual(published.plan.displayedWindow, { from: '2023-09-20', through: '2023-09-24' });
  assert.deepEqual(published.plan.cadenceReference, { date: '2023-09-29', radius: 2 });
  h.clock('2023-09-22');
  const receipt = await repository.recordPersonalChore(h.database, id, '2023-09-22');
  const event = JSON.parse(h.connection.prepare('SELECT event_json FROM personal_adaptive_actions WHERE operation_id=?')
    .get(receipt.adaptiveOperationId).event_json);
  assert.deepEqual(event.displayedWindow, { ...published.plan.displayedWindow, revision: published.planRevision });
  assert.equal(event.planRevision, published.planRevision);
  assert.deepEqual(event.cadenceReference, published.plan.cadenceReference);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await readAdaptivePersonalInside(h.database, id);
  assert.equal(restored.planRevision, published.planRevision);
  assert.deepEqual(restored.plan, published.plan);

  const round = await repository.readPersonalChoreDate(h.database, id, restored.plan.id);
  await repository.movePersonalChoreDate(h.database, { operationId: 'calendar-intent.move-cadence-example',
    choreId: id, roundId: round.roundId, planRevision: round.planRevision, definition: round.signature,
    date: '2023-09-23', recordedAt: new Date().toISOString() });
  assert.equal((await readAdaptivePersonalInside(h.database, id)).plan.cadenceReference, undefined);
});

test('personal chore completion and Undo keep the active saved version when archived versions have the same dates', async t => {
  const h = await fixture(t, chores => [chores.find(chore => chore.frequencyDaysByMode.balanced === 30 && !chore.weatherSensitive)], '2024-05-01');
  const [{ id }] = h.definitions;
  const read = () => readAdaptivePersonalInside(h.database, id);
  for (const date of ['2024-05-01', '2024-06-01', '2024-07-01']) {
    h.clock(date);
    assert.ok(await repository.recordPersonalChore(h.database, id, date));
  }
  const current = await read();
  const archived = { ...current.plan, monthlyFallback: { date: '2024-08-16' } };
  const archivedRevision = sharedDocumentDigest(['adaptive-plan-v1', id, archived]);
  assert.notEqual(archivedRevision, current.planRevision);
  await h.database.runAsync('INSERT INTO personal_adaptive_plans VALUES(?,?,?,?,?,?)',
    archived.id, archivedRevision, id, JSON.stringify(archived), current.inputRevision, new Date().toISOString());

  h.clock(current.plan.recommendedDate);
  const receipt = await repository.recordPersonalChore(h.database, id, current.plan.recommendedDate);
  assert.ok(receipt?.adaptiveOperationId);
  const action = h.connection.prepare('SELECT event_json FROM personal_adaptive_actions WHERE operation_id=?').get(receipt.adaptiveOperationId);
  assert.equal(JSON.parse(action.event_json).planRevision, current.planRevision);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await read();
  assert.equal(restored.planRevision, current.planRevision);
  assert.deepEqual(restored.plan, current.plan);
});

test('a dated private record works for an unscheduled catalog chore and Undo leaves it unregistered', async t => {
  const h = await fixture(t, values => values.slice(0, 1));
  const before = await h.snapshot();
  const chore = before.chores.find(row => row.name === 'シンクの清掃');
  assert.ok(chore && !chore.enabled);
  const today = localDateFromDate(new Date());
  const date = addDays(today, -1);
  const results = await Promise.all([repository.recordPersonalChore(h.database, chore.id, date), repository.recordPersonalChore(h.database, chore.id, date)]);
  const [receipt] = results.filter(Boolean);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(receipt.completedLocalDate, date);
  assert.equal(receipt.timeUnknown, true);
  assert.equal(receipt.manualRecord, true);
  const after = await h.snapshot();
  assert.equal(after.completions.find(row => row.id === receipt.id).timeUnknown, true);
  assert.equal(after.completions.find(row => row.id === receipt.id).manualRecord, true);
  assert.deepEqual(after.scheduleEntries, before.scheduleEntries);
  assert.equal(after.chores.find(row => row.id === chore.id).enabled, false);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  assert.equal((await h.snapshot()).completions.find(row => row.id === receipt.id).outcome, 'incomplete');
  await assert.rejects(repository.recordPersonalChore(h.database, chore.id, addDays(today, 1)), /1か月以内/u);
});

test('existing private catalogs receive the new history-only chores and a custom chore may omit its cycle', async t => {
  const h = await fixture(t, values => values.slice(0, 1));
  const before = await h.snapshot();
  h.connection.prepare("UPDATE household_settings SET built_in_chore_catalog_version=7 WHERE household_id=?").run(house);
  h.connection.prepare("DELETE FROM chore_definitions WHERE id >= 'liflow-catalog-6.082' AND id LIKE 'liflow-catalog-6.%'").run();
  const { installPersonalCatalogInside } = await import('../src/platform/storage/personal-catalog.ts');
  await h.database.withTransactionAsync(() => installPersonalCatalogInside(h.database, house, 'local-member'));
  const chore = await repository.addPersonalChore(h.database, { name: '書類の提出', instructions: ['提出期限を確認'] });
  assert.equal(chore.enabled, false);
  assert.deepEqual(chore.frequencyDaysByMode, {});
  const after = await h.snapshot();
  const catalog = after.chores.filter(item => Number(item.id.split('.').at(-1)) >= 82 && item.id.startsWith('liflow-catalog-6.'));
  assert.equal(catalog.length, 22);
  assert.ok(catalog.every(item => !item.enabled && !Object.keys(item.frequencyDaysByMode).length));
  for (const id of [chore.id, catalog[0].id]) {
    const receipt = await repository.recordPersonalChore(h.database, id, localDateFromDate(new Date()));
    assert.equal(receipt.manualRecord, true);
    assert.equal(receipt.scheduledDate, undefined);
    assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  }
  assert.deepEqual((await h.snapshot()).scheduleEntries, before.scheduleEntries);
});

test('actual personal repository generates new-catalog rounds through the adaptive adapter without the legacy repeated schedule or fake completion history', async t => {
  const h = await fixture(t); const snapshot = await h.snapshot();
  assert.equal(snapshot.scheduleEntries.length, 8); assert.equal(snapshot.completions.length, 0);
  assert.ok(snapshot.scheduleEntries.every(row => row.id.startsWith('personal-round.')));
  assert.equal(new Set(snapshot.scheduleEntries.map(row => row.choreId)).size, 8);
  h.writes.length = 0; await h.snapshot();
  assert.equal(h.writes.length, 0, 'a display read must not write the same adaptive model/plan again');
  const ids = snapshot.scheduleEntries.map(row => row.id);
  h.clock('2027-11-01'); const overdue = await h.snapshot();
  assert.deepEqual(overdue.scheduleEntries.map(row => row.id), ids); assert.ok(overdue.scheduleEntries.every(row => row.status === 'overdue'));
  assert.equal(h.connection.prepare('SELECT count(*) n FROM personal_adaptive_actions').get().n, 0);
  assert.equal(selectDateTasks(overdue.scheduleEntries, overdue.completions, '2027-11-01', 3, overdue.chores, true).length, 8);
  assert.equal(selectDateTasks(overdue.scheduleEntries, overdue.completions, '2027-11-01', 0, overdue.chores).length, 0, 'calendar recommendations do not multiply expired work over future dates');
});

test('explicit history-based scheduling creates a date after two private records and Undo removes or restores the exact round', async t => {
  const h = await fixture(t, () => []);
  const learned = await repository.addPersonalChore(h.database, { name: '布巾の交換', learnCadenceFromHistory: true });
  const manual = await repository.addPersonalChore(h.database, { name: 'つまみの交換' });
  const getPlan = () => readAdaptivePersonalInside(h.database, learned.id);
  assert.equal((await getPlan()).plan, null);
  assert.deepEqual((await getPlan()).state.policy.initialDays, { frequent: null, balanced: null, relaxed: null });
  const first = await repository.recordPersonalChore(h.database, learned.id, '2026-11-01');
  await repository.recordPersonalChore(h.database, manual.id, '2026-11-01');
  assert.equal((await getPlan()).plan, null);
  assert.equal((await getPlan()).state.issues.length, 0);

  h.clock('2026-11-08');
  const second = await repository.recordPersonalChore(h.database, learned.id, '2026-11-08');
  await repository.recordPersonalChore(h.database, manual.id, '2026-11-08');
  const { plan } = await getPlan();
  assert.equal(plan.originalBaseDate, '2026-11-15');
  assert.equal(plan.displayedWindow, null);
  assert.equal((await h.snapshot()).scheduleEntries.find(entry => entry.choreId === learned.id).suggestedDate, '2026-11-15');
  assert.ok(!(await h.snapshot()).scheduleEntries.some(entry => entry.choreId === manual.id));
  assert.equal(await repository.recordPersonalChore(h.database, learned.id, '2026-11-08'), undefined);

  h.clock('2026-11-09');
  await repository.setChoreEnabled(h.database, learned.id, false);
  await repository.recordPersonalChore(h.database, learned.id, '2026-11-09');
  assert.equal((await getPlan()).plan, null);
  await repository.setChoreEnabled(h.database, learned.id, true);
  assert.deepEqual((await getPlan()).plan, plan);

  h.clock('2026-11-15');
  const scheduled = (await h.snapshot()).scheduleEntries.find(entry => entry.choreId === learned.id);
  const third = await repository.completeChoreWithReceipt(h.database, scheduled);
  assert.equal((await getPlan()).plan.originalBaseDate, '2026-11-22');
  assert.equal(await repository.undoCompletionReceipt(h.database, third), true);
  assert.deepEqual((await getPlan()).plan, plan);
  assert.equal(await repository.undoCompletionReceipt(h.database, second), true);
  assert.equal((await getPlan()).plan, null);
  assert.ok(!(await h.snapshot()).scheduleEntries.some(entry => entry.choreId === learned.id));
  assert.equal(await repository.undoCompletionReceipt(h.database, first), true);
});

test('the personal recording screen publishes the same first learned date and cancels either receipt in either input order', async t => {
  const dates = ['2026-11-02', '2026-11-09'];
  const platform = process.env.HOUSEWORK_TEST_PLATFORM ?? 'ios';
  for (const reversed of [false, true]) for (const undoOlderFirst of [false, true]) {
    await t.test(`save ${reversed ? 'newer' : 'older'} first, undo ${undoOlderFirst ? 'older' : 'newer'} first`, async t => {
      const h = await fixture(t, () => [], '2026-11-10');
      const chore = await repository.addPersonalChore(h.database, { name: '初回予測を確認する家事', learnCadenceFromHistory: true });
      let snapshot = await h.snapshot();
      let androidPicker;
      const screen = screenHarness('src/features/planner/record-chore-screen.tsx', {
        exportName: 'RecordChoreScreen', platform, datePicker: picker => { androidPicker = picker; }, props: { onBack() {} }, mocks: {
          '@/hooks/use-planner-data': { usePlannerData: () => ({ database: h.database, snapshot,
            refresh: async () => { snapshot = await h.snapshot(); } }) },
          '@/features/google-sync/coordinator': { syncGoogleTasksAfterLocalCompletion() {} },
          '@/platform/storage/repository': repository,
        },
      });
      t.after(() => screen.unmount());
      await screen.change('家事名を検索', chore.name);
      const row = () => screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === chore.name);
      const toggle = async (date, done) => {
        await screen.press('実施日を選択');
        const selectedDate = new Date(date + 'T12:00:00Z');
        if (platform === 'android') {
          assert.ok(androidPicker, 'Android opened its native date picker');
          androidPicker.onValueChange({ type: 'set' }, selectedDate);
          androidPicker = undefined;
          await screen.flush();
        } else {
          const picker = screen.nodes().find(node => node.type === 'DateTimePicker');
          assert.ok(picker, 'iOS displayed its date picker');
          picker.props.onValueChange({ type: 'set' }, selectedDate);
          await screen.flush();
          await screen.press('実施日の選択を完了');
        }
        assert.equal(row().props.accessibilityState.checked, !done);
        row().props.onPress();
        await screen.flush();
        assert.equal(row().props.accessibilityState.checked, done);
        assert.equal(snapshot.completions.some(item => item.choreId === chore.id && item.completedLocalDate === date && item.outcome === 'completed'), done);
      };
      const check = async (physical, predicted) => {
        const { state, plan } = await readAdaptivePersonalInside(h.database, chore.id);
        assert.equal(state.lastPlanCompletion?.date ?? null, physical);
        assert.equal(state.lastCompletedDate, physical);
        assert.equal(h.connection.prepare('SELECT last_completed_date AS date FROM chore_state WHERE chore_id=?').get(chore.id).date, physical);
        assert.equal(plan?.recommendedDate ?? null, predicted);
        assert.equal(plan?.displayedWindow ?? null, null);
        const entries = snapshot.scheduleEntries.filter(entry => entry.choreId === chore.id);
        assert.deepEqual(entries.map(entry => [entry.suggestedDate, entry.windowStart, entry.windowEnd]), predicted ? [[predicted, predicted, predicted]] : []);
        assert.equal(selectDateTasks(snapshot.scheduleEntries, snapshot.completions, '2026-11-16', 0, snapshot.chores)
          .some(task => task.choreId === chore.id && !task.completed), Boolean(predicted));
      };
      const [first, second] = reversed ? dates.toReversed() : dates;
      await toggle(first, true);
      await check(first, null);
      await toggle(second, true);
      await check(dates[1], '2026-11-16');
      const [remove, remaining] = undoOlderFirst ? dates : dates.toReversed();
      await toggle(remove, false);
      await check(remaining, null);
      await toggle(remaining, false);
      await check(null, null);
    });
  }
});

test('after the first reversed pair a dated history entry cannot resize or replace a published round', async t => {
  const h = await fixture(t, () => [], '2026-11-10');
  const { id } = await repository.addPersonalChore(h.database, { name: '窓枠を拭く', learnCadenceFromHistory: true, windowRadiusDays: 2 });
  const view = () => readAdaptivePersonalInside(h.database, id);
  const save = date => repository.recordPersonalChore(h.database, id, date);
  const newer = await save('2026-11-09');
  const older = await save('2026-11-02');
  const initial = await view();
  const initialEntry = (await h.snapshot()).scheduleEntries.find(entry => entry.choreId === id);
  assert.deepEqual(initial.plan.displayedWindow, { from: '2026-11-14', through: '2026-11-18' });
  assert.equal(initial.state.lastPlanCompletion.operationId, newer.adaptiveOperationId);
  assert.equal(await save('2026-11-02'), undefined);
  const past = await save('2026-11-01');
  assert.ok(past && !past.adaptiveOperationId);
  assert.deepEqual(await view(), initial);
  assert.equal(await repository.undoCompletionReceipt(h.database, past), true);
  assert.deepEqual(await view(), initial);
  h.clock('2026-11-16');
  const following = await save('2026-11-16');
  assert.equal(await repository.undoCompletionReceipt(h.database, following), true);
  assert.deepEqual((await view()).plan, initial.plan);
  assert.equal(await repository.undoCompletionReceipt(h.database, older), true);
  assert.equal((await view()).plan, null);
  const different = await save('2026-11-05');
  assert.ok(different?.adaptiveOperationId);
  const control = await repository.addPersonalChore(h.database, { name: '同じ履歴の家事', learnCadenceFromHistory: true, windowRadiusDays: 2 });
  for (const date of ['2026-11-05', '2026-11-09']) await repository.recordPersonalChore(h.database, control.id, date);
  const ordered = await readAdaptivePersonalInside(h.database, control.id);
  assert.equal((await view()).plan.originalBaseDate, ordered.plan.originalBaseDate);
  assert.notEqual((await view()).plan.id, initial.plan.id);
  assert.equal(await repository.completeChoreWithReceipt(h.database, initialEntry), undefined);
  assert.equal((await view()).state.lastPlanCompletion.operationId, newer.adaptiveOperationId);
});

test('fixed dates, unscheduled chores and shared facts cannot start a private history forecast from a reversed pair', async t => {
  const h = await fixture(t, () => [], '2026-11-10');
  const fixed = await repository.registerPersonalCalendarChore(h.database, {
    operationId: 'calendar-intent.initial-order', name: '集荷', date: '2026-11-09', repeat: false,
  });
  const manual = await repository.addPersonalChore(h.database, { name: '必要な時に掃除する' });
  const sharedTarget = await repository.addPersonalChore(h.database, { name: '家族で座布団を干す', learnCadenceFromHistory: true });
  const shared = { ...sharedTarget, id: 'group-cushions' };
  const original = await readAdaptivePersonalInside(h.database, fixed.id);
  const receipts = [];
  for (const date of ['2026-11-09', '2026-11-02']) {
    receipts.push(await repository.recordPersonalChore(h.database, fixed.id, date));
    assert.ok(await repository.recordPersonalChore(h.database, manual.id, date));
    const count = await repository.mirrorSharedChoreCompletions(h.database, { groupId: 'test-group', chores: [shared], completions: [{
      id: 'remote-' + date, householdId: house, choreId: shared.id, completedAt: date + 'T01:00:00Z',
      outcome: 'completed', source: 'inApp', scheduleEntryId: 'round-' + date,
    }] }, () => {});
    assert.equal(count, 1);
  }
  assert.equal((await h.snapshot()).scheduleEntries.length, 0);
  assert.equal((await readAdaptivePersonalInside(h.database, sharedTarget.id)).state.lastPlanCompletion, null);
  assert.equal((await readAdaptivePersonalInside(h.database, fixed.id)).state.lastPlanCompletion.date, '2026-11-09');
  assert.equal(receipts[1].adaptiveOperationId, undefined);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipts[1]), true);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipts[0]), true);
  assert.deepEqual((await readAdaptivePersonalInside(h.database, fixed.id)).plan, original.plan);
});

test('a new history-based date is published by normal completion and Undo restores its frozen plan and width', async t => {
  const dates = ['2026-01-10', '2026-01-13', '2026-01-16', '2026-01-18', '2026-01-21'];
  for (const radius of [undefined, 2]) {
    await t.test(radius === undefined ? 'automatic width' : 'explicit width', async t => {
      const h = await fixture(t, () => [], dates[0]);
      const { id } = await repository.addPersonalChore(h.database, {
        name: 'ふきんを交換する', learnCadenceFromHistory: true, ...(radius === undefined ? {} : { windowRadiusDays: radius }),
      });
      const read = () => readAdaptivePersonalInside(h.database, id);
      for (const date of dates.slice(0, -1)) {
        h.clock(date);
        assert.ok((await repository.recordPersonalChore(h.database, id, date))?.adaptiveOperationId);
      }
      const previous = await read();
      h.clock(dates.at(-1));
      const receipt = await repository.recordPersonalChore(h.database, id, dates.at(-1));
      assert.ok(receipt?.adaptiveOperationId);
      const published = await read();
      const expected = radius === undefined ? '2026-01-24' : '2026-01-23';
      assert.equal(published.state.lastPlanCompletion.date, dates.at(-1));
      assert.equal(published.plan.originalBaseDate, expected);
      assert.deepEqual(published.plan.displayedWindow, radius === undefined ? null : { from: '2026-01-21', through: '2026-01-25' });
      assert.equal((await h.snapshot()).scheduleEntries.find(row => row.choreId === id).cycleBaseDate, expected);
      assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
      const restored = await read();
      assert.equal(restored.planRevision, previous.planRevision);
      assert.deepEqual(restored.plan, previous.plan);
      assert.equal(restored.state.learnedBaseDate, previous.state.learnedBaseDate);
    });
  }
});

test('a missed weekly record does not move the next personal chore to a fortnight and Undo restores its published round', async t => {
  const dates = ['2023-07-02', '2023-07-09', '2023-07-16', '2023-07-23', '2023-07-30', '2023-08-08',
    '2023-08-13', '2023-08-20', '2023-08-27', '2023-09-03', '2023-09-10', '2023-09-24'];
  const delays = [3, 0, 3, 3, 0, 0, 0, 0, 0, 1, 0, 0];
  const h = await fixture(t, chores => [chores.find(chore => chore.frequencyDaysByMode.balanced === 7 && !chore.weatherSensitive)], dates[0]);
  const [{ id }] = h.definitions;
  const read = () => readAdaptivePersonalInside(h.database, id);

  let previous;
  let receipt;
  for (const [i, date] of dates.entries()) {
    t.mock.timers.setTime(new Date(addDays(date, delays[i]) + 'T19:00:00').getTime());
    previous = await read();
    receipt = await repository.recordPersonalChore(h.database, id, date);
    assert.ok(receipt?.adaptiveOperationId);
  }
  const view = await read();
  assert.equal(view.state.lastPlanCompletion.date, '2023-09-24');
  assert.equal(view.plan.originalBaseDate, '2023-10-01');
  assert.equal(view.plan.displayedWindow, null);
  assert.equal((await h.snapshot()).scheduleEntries.find(row => row.choreId === id).cycleBaseDate, '2023-10-01');
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await read();
  assert.equal(restored.planRevision, previous.planRevision);
  assert.deepEqual(restored.plan, previous.plan);
});

test('work rotation keeps the normal period width and Undo restores the adopted day', async t => {
  const cases = [
    { interval: 3, radius: 0, dates: '2024-01-15 2024-01-17 2024-01-22 2024-01-28 2024-01-30 2024-02-04 2024-02-10 2024-02-12 2024-02-17 2024-02-23 2024-02-25 2024-03-01 2024-03-07 2024-03-09 2024-03-14 2024-03-20 2024-03-22 2024-03-27 2024-04-02'.split(' ') },
    { interval: 7, radius: 1, dates: '2023-05-07 2023-05-12 2023-05-19 2023-05-23 2023-05-28 2023-06-04 2023-06-08 2023-06-24 2023-06-29 2023-07-06 2023-07-15 2023-07-21 2023-07-26 2023-07-31 2023-08-23 2023-08-27 2023-09-01 2023-09-12 2023-09-17 2023-09-24 2023-09-28'.split(' ') },
  ];
  for (const { interval, radius, dates } of cases) await t.test(`half-width ${radius}`, async test => {
    const h = await fixture(test, chores => [chores.find(chore => chore.frequencyDaysByMode.balanced === interval)], dates[0]);
    const id = h.definitions[0].id;
    for (const day of dates.slice(0, -1)) {
      h.clock(day);
      assert.ok((await repository.recordPersonalChore(h.database, id, day)).adaptiveOperationId);
    }
    const before = await readAdaptivePersonalInside(h.database, id);
    const target = dates.at(-1);
    assert.equal(before.plan.originalBaseDate, target);
    const window = before.plan.displayedWindow;
    assert.equal(window ? daysBetween(window.from, window.through) : 0, radius * 2);
    if (radius) {
      assert.equal(before.plan.cadenceReference?.radius, radius);
      const stored = h.connection.prepare('SELECT forecast_json FROM personal_adaptive_forecasts WHERE chore_id=? ORDER BY source_sequence DESC LIMIT 1').get(id);
      const alternatives = JSON.parse(stored.forecast_json).cadenceRecommendation.alternatives;
      assert.equal(alternatives.dutyPositionCalendar, target);
      assert.notEqual(alternatives.dutyPreviousRecommendation, target);
    }

    h.clock(target);
    const entry = (await h.snapshot()).scheduleEntries.find(row => row.id === before.plan.id);
    const receipt = await repository.completeChoreWithReceipt(h.database, entry);
    assert.ok(receipt?.adaptiveOperationId);
    assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
    const restored = await readAdaptivePersonalInside(h.database, id);
    assert.equal(restored.planRevision, before.planRevision);
    assert.deepEqual(restored.plan, before.plan);
  });
});

test('learning from late records uses the receipt day without changing the actual completion day', async t => {
  const h = await fixture(t, () => []);
  const chore = await repository.addPersonalChore(h.database, { name: '玄関マットの交換', learnCadenceFromHistory: true });
  await repository.recordPersonalChore(h.database, chore.id, '2026-11-01');
  h.clock('2026-11-05');
  await repository.recordPersonalChore(h.database, chore.id, '2026-11-04');
  const before = await readAdaptivePersonalInside(h.database, chore.id);
  assert.ok(before.plan);

  h.clock('2026-11-12');
  const receipt = await repository.recordPersonalChore(h.database, chore.id, '2026-11-10');
  const stored = h.connection.prepare('SELECT event_json FROM personal_adaptive_actions WHERE operation_id=?').get(receipt.adaptiveOperationId);
  const record = JSON.parse(stored.event_json);
  assert.equal(record.localDate, '2026-11-10');
  assert.equal(record.recordedAt, '2026-11-12T01:00:00.000Z');
  const after = await readAdaptivePersonalInside(h.database, chore.id);
  assert.equal(after.plan.originalBaseDate, '2026-11-13');
  assert.equal(after.plan.displayedWindow, null);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  assert.deepEqual((await readAdaptivePersonalInside(h.database, chore.id)).plan, before.plan);
});

test('a routine recorded later keeps its receipt time without scoring forecasts issued after the actual work', async t => {
  const h = await fixture(t, chores => [chores.find(chore => chore.frequencyDaysByMode.balanced === 14)]);
  const [{ id }] = h.definitions;
  h.clock('2026-11-12');
  const first = await repository.recordPersonalChore(h.database, id, '2026-11-02');
  assert.ok(first?.adaptiveOperationId);
  const firstPlan = await readAdaptivePersonalInside(h.database, id);
  assert.ok(firstPlan.plan);
  const issue = h.connection.prepare('SELECT forecast_json FROM personal_adaptive_forecasts WHERE chore_id=? ORDER BY source_sequence DESC LIMIT 1').get(id);
  assert.equal(JSON.parse(issue.forecast_json).createdAt, '2026-11-12T01:00:00.000Z');

  h.clock('2026-11-13');
  const second = await repository.recordPersonalChore(h.database, id, '2026-11-08');
  assert.ok(second?.adaptiveOperationId);
  const stored = h.connection.prepare('SELECT event_json FROM personal_adaptive_actions WHERE operation_id=?').get(second.adaptiveOperationId);
  const event = JSON.parse(stored.event_json);
  assert.equal(event.localDate, '2026-11-08');
  assert.equal(event.completedAt, second.completedAt);
  assert.equal(event.recordedAt, '2026-11-13T01:00:00.000Z');
  const later = await readAdaptivePersonalInside(h.database, id);
  assert.equal(later.state.lastPlanCompletion.date, '2026-11-08');
  assert.ok(!later.state.scores.some(score => score.completionId === second.id));
  assert.equal(await repository.undoCompletionReceipt(h.database, second), true);
  assert.deepEqual((await readAdaptivePersonalInside(h.database, id)).plan, firstPlan.plan);
});

test('a late record with an expired next window reopens the weekly routine and Undo restores its prior plan', async t => {
  for (const learnCadenceFromHistory of [false, true]) await t.test(learnCadenceFromHistory ? 'initial interval unset' : 'configured interval', async t => {
    const h = await fixture(t, chores => learnCadenceFromHistory ? []
      : [chores.find(chore => chore.frequencyDaysByMode.balanced === 7)], '2026-09-28');
    const { id } = learnCadenceFromHistory
      ? await repository.addPersonalChore(h.database, { name: '寝具を整える', learnCadenceFromHistory }) : h.definitions[0];
    const view = () => readAdaptivePersonalInside(h.database, id);
    for (const day of ['2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26']) {
      h.clock(day);
      assert.ok((await repository.recordPersonalChore(h.database, id, day))?.adaptiveOperationId);
    }
    const before = await view();
    assert.equal(before.plan.originalBaseDate, '2026-11-02');

    h.clock('2026-11-09');
    const today = await repository.recordPersonalChore(h.database, id, '2026-11-02');
    assert.ok(today?.adaptiveOperationId);
    assert.equal((await view()).plan.originalBaseDate, '2026-11-09');
    assert.equal(await repository.undoCompletionReceipt(h.database, today), true);
    assert.deepEqual((await view()).plan, before.plan);

    h.clock('2026-11-10');
    const late = await repository.recordPersonalChore(h.database, id, '2026-11-02');
    assert.ok(late?.adaptiveOperationId);
    assert.equal(late.completedLocalDate, '2026-11-02');
    const next = await view();
    assert.equal(next.plan.originalBaseDate, '2026-11-16');
    assert.equal(next.plan.displayedWindow, null);
    assert.equal(next.state.lastPlanCompletion.date, '2026-11-02');

    h.clock('2026-11-11');
    const following = await repository.recordPersonalChore(h.database, id, '2026-11-11');
    assert.ok(following?.adaptiveOperationId);
    assert.equal(await repository.undoCompletionReceipt(h.database, following), true);
    const reopened = await view();
    assert.deepEqual(reopened.plan, next.plan);
    if (learnCadenceFromHistory) assert.equal(reopened.state.learnedBaseDate, next.plan.originalBaseDate);

    await repository.updatePlannerSettings(h.database, {
      frequencyMode: 'balanced', restDays: [1, 3, 5], heavyDailyLimit: 2, normalDailyLimit: 3,
    });
    assert.equal((await h.snapshot()).scheduleEntries.find(entry => entry.choreId === id).cycleBaseDate, '2026-11-16');

    assert.equal(await repository.undoCompletionReceipt(h.database, late), true);
    const restored = await view();
    assert.equal(restored.planRevision, before.planRevision);
    assert.deepEqual(restored.plan, before.plan);
  });
});

test('custom automatic chores recover expired recommendations at their own execution width', async t => {
  for (const { radius, learnCadence } of [{ radius: 0 }, { radius: 2 }, { radius: 2, learnCadence: true }]) {
    await t.test(`half-width ${radius}, ${learnCadence ? 'inferred' : 'configured'}`, async t => {
      const h = await fixture(t, () => [], '2026-09-28');
      const { id } = await repository.addPersonalChore(h.database, {
        name: '寝具を整える', windowRadiusDays: radius,
        ...(learnCadence ? { learnCadenceFromHistory: true } : { intervalDays: 7 }),
      });
      const view = () => readAdaptivePersonalInside(h.database, id);
      for (const date of ['2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26']) {
        h.clock(date);
        assert.ok((await repository.recordPersonalChore(h.database, id, date))?.adaptiveOperationId);
      }
      const previous = await view();
      h.clock(addDays('2026-11-09', radius));
      const inWindow = await repository.recordPersonalChore(h.database, id, '2026-11-02');
      assert.ok(inWindow?.adaptiveOperationId);
      assert.equal((await view()).plan.originalBaseDate, '2026-11-09');
      assert.equal(await repository.undoCompletionReceipt(h.database, inWindow), true);
      assert.deepEqual((await view()).plan, previous.plan);

      h.clock(addDays('2026-11-09', radius + 1));
      const expired = await repository.recordPersonalChore(h.database, id, '2026-11-02');
      assert.ok(expired?.adaptiveOperationId);
      const recovered = await view();
      assert.equal(recovered.plan.originalBaseDate, '2026-11-16');
      assert.deepEqual(recovered.plan.displayedWindow, radius ? { from: '2026-11-14', through: '2026-11-18' } : null);
      assert.equal(recovered.state.lastPlanCompletion.date, '2026-11-02');

      h.clock('2026-11-13');
      const following = await repository.recordPersonalChore(h.database, id, '2026-11-13');
      assert.ok(following?.adaptiveOperationId);
      assert.equal(await repository.undoCompletionReceipt(h.database, following), true);
      assert.deepEqual((await view()).plan, recovered.plan);
      await repository.updatePlannerSettings(h.database, {
        frequencyMode: 'balanced', restDays: [1, 3, 5], heavyDailyLimit: 2, normalDailyLimit: 3,
      });
      const stored = (await h.snapshot()).scheduleEntries.find(entry => entry.choreId === id);
      assert.equal(stored.cycleBaseDate, '2026-11-16');
      assert.equal(daysBetween(stored.windowStart, stored.windowEnd), radius * 2);

      assert.equal(await repository.undoCompletionReceipt(h.database, expired), true);
      assert.deepEqual((await view()).plan, previous.plan);
    });
  }
});

test('older personal records inform a new prediction without moving the existing round or counting canceled work', async t => {
  for (const learnCadenceFromHistory of [false, true]) await t.test(learnCadenceFromHistory ? 'initial interval unset' : 'configured interval', async test => {
    const h = await fixture(test, chores => learnCadenceFromHistory ? []
      : [chores.find(chore => chore.frequencyDaysByMode.balanced === 14)]);
    const { id } = learnCadenceFromHistory
      ? await repository.addPersonalChore(h.database, { name: '寝具を整える', learnCadenceFromHistory }) : h.definitions[0];
    h.clock('2026-11-02');
    await repository.recordPersonalChore(h.database, id, '2026-11-02');
    h.clock('2026-11-08');
    await repository.recordPersonalChore(h.database, id, '2026-11-08');
    const getState = () => readAdaptivePersonalInside(h.database, id);
    const before = await getState();
    assert.ok(before.plan);

    h.clock('2026-11-09');
    const known = await repository.recordPersonalChore(h.database, id, '2026-11-04');
    const canceled = await repository.recordPersonalChore(h.database, id, '2026-11-06');
    assert.ok(known && canceled && !known.adaptiveOperationId && !canceled.adaptiveOperationId);
    assert.deepEqual((await getState()).plan, before.plan);
    assert.equal(await repository.undoCompletionReceipt(h.database, canceled), true);

    const record = receipt => JSON.parse(h.connection.prepare('SELECT event_json FROM personal_adaptive_actions WHERE operation_id=?')
      .get(receipt.adaptiveOperationId).event_json);
    const complete = async day => {
      h.clock(day);
      const entry = (await h.snapshot()).scheduleEntries.find(row => row.choreId === id);
      return repository.completeChoreWithReceipt(h.database, entry);
    };
    const next = await complete('2026-11-15');
    assert.deepEqual(record(next).historyEvidenceDates, ['2026-11-04']);
    const published = await getState();
    assert.equal(published.state.lastPlanCompletion.date, '2026-11-15');
    assert.equal(await repository.undoCompletionReceipt(h.database, known), true);
    assert.deepEqual((await getState()).plan, published.plan);
    assert.equal(await repository.undoCompletionReceipt(h.database, next), true);
    assert.deepEqual((await getState()).plan, before.plan);
    assert.equal(record(await complete('2026-11-16')).historyEvidenceDates, undefined);
  });
});

test('actual two-week personal backlog retains its first missed round and frozen window after a month without treating missed slots as completed', async t => {
  const h = await fixture(t, values => [values.find(chore => chore.frequencyDaysByMode.balanced === 14)]);
  const first = (await h.snapshot()).scheduleEntries[0]; assert.ok(first);
  h.clock(first.suggestedDate); await repository.completeChoreWithReceipt(h.database, first);
  const oldest = (await h.snapshot()).scheduleEntries[0]; const performed = addDays(first.suggestedDate, 30);
  h.clock(performed); const late = (await h.snapshot()).scheduleEntries;
  assert.equal(late.length, 1); assert.equal(late[0].id, oldest.id); assert.equal(late[0].windowEnd, oldest.windowEnd);
  const receipt = await repository.completeChoreWithReceipt(h.database, late[0]);
  const record = h.connection.prepare('SELECT scheduled_window_end,completed_local_date FROM chore_completions WHERE schedule_entry_id=?').get(oldest.id);
  assert.equal(record.scheduled_window_end, oldest.windowEnd); assert.equal(record.completed_local_date, performed);
  const state = (await readAdaptivePersonalInside(h.database, oldest.choreId)).state;
  assert.equal(state.validIntervalCount, 1); assert.equal(state.model.days, 14);
  assert.equal(h.connection.prepare("SELECT count(*) n FROM chore_completions WHERE outcome='completed'").get().n, 2);
  await repository.undoCompletionReceipt(h.database, receipt);
  assert.equal((await h.snapshot()).scheduleEntries[0].id, oldest.id);
  assert.equal((await readAdaptivePersonalInside(h.database, oldest.choreId)).state.validIntervalCount, 0);
});

test('actual repository completion immediately publishes one next adaptive round and an exact Undo restores the old round while keeping a later fixed interval', async t => {
  const h = await fixture(t, values => [values[0]]); const before = await h.snapshot(); const entry = before.scheduleEntries[0];
  h.clock(entry.suggestedDate);
  const receipt = await repository.completeChoreWithReceipt(h.database, entry); assert.ok(receipt.adaptiveOperationId);
  const saved = h.connection.prepare('SELECT * FROM chore_schedule_entries').all();
  assert.equal(saved.length, 1);
  assert.notEqual(saved[0].id, entry.id);
  assert.equal(h.connection.prepare('SELECT count(*) n FROM chore_completion_actions').get().n, 0, 'the new model has one authoritative event ledger');
  await repository.updateChoreSettings(h.database, entry.choreId, { cycleDays: 4000 });
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const view = await readAdaptivePersonalInside(h.database, entry.choreId);
  assert.equal(view.state.policy.fixedDays, 4000); assert.equal(view.state.model.days, 4000); assert.equal(view.state.lastPlanCompletion, null);
  assert.equal(h.connection.prepare('SELECT id FROM chore_schedule_entries').get().id, entry.id);
  const redoEntry = (await h.snapshot()).scheduleEntries[0];
  const redo = await repository.completeChoreWithReceipt(h.database, redoEntry); assert.ok(redo);
  assert.notEqual(redo.adaptiveOperationId, receipt.adaptiveOperationId);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), false, 'same-clock stale Undo cannot cancel a later redo');
});

test('initial completion and Undo restore the exact published date and window without moving any other chore', async t => {
  const h = await fixture(t, values => values.slice(0, 8), '2026-11-07', [6, 7]); const initial = await h.snapshot();
  assert.ok(initial.scheduleEntries.some(entry => entry.suggestedDate !== entry.cycleBaseDate), 'exercise a distributed initial recommendation');
  for (const original of initial.scheduleEntries) {
    h.clock(original.suggestedDate);
    for (let repeat = 0; repeat < 3; repeat++) {
      const before = await h.snapshot(); const entry = before.scheduleEntries.find(row => row.choreId === original.choreId);
      const receipt = await repository.completeChoreWithReceipt(h.database, entry); assert.ok(receipt);
      const completed = await h.snapshot();
      assert.deepEqual(completed.scheduleEntries.filter(row => row.choreId !== entry.choreId), before.scheduleEntries.filter(row => row.choreId !== entry.choreId));
      assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
      const restored = await h.snapshot();
      assert.deepEqual(restored.scheduleEntries, before.scheduleEntries, `${entry.choreId} Undo ${repeat + 1} restores the displayed round exactly`);
      const visible = selectDateTasks(restored.scheduleEntries, restored.completions, original.suggestedDate, 3, restored.chores, true);
      assert.equal(visible.filter(row => row.choreId === original.choreId).length, 1);
      assert.equal(visible.find(row => row.choreId === original.choreId).completed, false);
    }
  }
});

test('the schema upgrade restores a provable legacy Undo placement while preserving history and later deliberate replanning',async t=>{
  const h=await fixture(t,values=>values.slice(0,8),'2026-11-07',[6,7]);
  const snapshot=await h.snapshot();
  const entry=snapshot.scheduleEntries.find(row=>row.suggestedDate!==row.cycleBaseDate);
  assert.ok(entry);
  const original=await readAdaptivePersonalInside(h.database,entry.choreId);h.clock(entry.suggestedDate);
  const receipt=await repository.completeChoreWithReceipt(h.database,entry);await repository.undoCompletionReceipt(h.database,receipt);
  const complete=h.connection.prepare('SELECT * FROM personal_adaptive_actions WHERE operation_id=?').get(receipt.adaptiveOperationId);
  const value=JSON.parse(complete.event_json);
  delete value.planRevision;
  h.connection.prepare('UPDATE personal_adaptive_actions SET event_json=? WHERE operation_id=?').run(JSON.stringify(value),complete.operation_id);
  const undo=h.connection.prepare("SELECT * FROM personal_adaptive_actions WHERE chore_id=? AND action_type='undo' ORDER BY sequence DESC LIMIT 1").get(entry.choreId);
  const badRevision='a'.repeat(64);
  const planRow=h.connection.prepare('SELECT * FROM personal_adaptive_plans WHERE round_id=? AND revision=?').get(entry.id,original.planRevision);
  h.connection.prepare('INSERT INTO personal_adaptive_plans VALUES(?,?,?,?,?,?)').run(entry.id,badRevision,entry.choreId,JSON.stringify({...original.plan,recommendedDate:entry.cycleBaseDate}),planRow.input_revision,JSON.parse(undo.event_json).recordedAt);
  h.connection.prepare('UPDATE personal_adaptive_state SET plan_revision=? WHERE chore_id=?').run(badRevision,entry.choreId);
  const actions=h.connection.prepare('SELECT * FROM personal_adaptive_actions ORDER BY sequence').all();
  const completions=h.connection.prepare('SELECT * FROM chore_completions').all();
  h.connection.exec('PRAGMA user_version=27');
  const {migrateLocalDatabase}=await import('../src/platform/storage/migrations.ts');
  await migrateLocalDatabase(h.database);
  assert.deepEqual((await readAdaptivePersonalInside(h.database,entry.choreId)).plan,original.plan);
  assert.deepEqual(h.connection.prepare('SELECT * FROM personal_adaptive_actions ORDER BY sequence').all(),actions);
  assert.deepEqual(h.connection.prepare('SELECT * FROM chore_completions').all(),completions);
  h.connection.prepare('UPDATE personal_adaptive_plans SET published_at=? WHERE revision=?').run('2027-11-08T00:00:00.000Z',badRevision);
  h.connection.prepare('UPDATE personal_adaptive_state SET plan_revision=? WHERE chore_id=?').run(badRevision,entry.choreId);
  h.connection.exec('PRAGMA user_version=27');
  await migrateLocalDatabase(h.database);
  assert.equal((await readAdaptivePersonalInside(h.database,entry.choreId)).planRevision,badRevision,'a later replan is outside the legacy repair proof');
});

test('actual repository learns a long outside-window pace without treating late screen reads as training observations', async t => {
  const h = await fixture(t, values => [values[1]]);
  let entry = (await h.snapshot()).scheduleEntries[0]; let date = entry.suggestedDate;
  for (let i = 0; i < 5; i++) {
    h.clock(date); const current = (await h.snapshot()).scheduleEntries[0];
    assert.ok(await repository.completeChoreWithReceipt(h.database, current));
    date = addDays(date, 60);
  }
  const view = await readAdaptivePersonalInside(h.database, entry.choreId);
  assert.equal(view.state.model.days, 60); assert.equal(view.state.validIntervalCount, 4);
  assert.equal(view.plan.originalBaseDate, addDays(view.state.lastPlanCompletion.date, 60));
  const definition = h.connection.prepare('SELECT definition_json FROM chore_definitions WHERE id=?').get(entry.choreId);
  assert.equal(JSON.parse(definition.definition_json).recommendedCycleDays, undefined, 'learning is not a user fixed override');
  const model = view.state.model; h.clock(addDays(date, 365)); await h.snapshot();
  assert.deepEqual((await readAdaptivePersonalInside(h.database, entry.choreId)).state.model, model);
  const snapshot = await h.snapshot(); assert.equal(snapshot.personalCadences[entry.choreId].days, 60);
  assert.equal(snapshot.personalCadences[entry.choreId].label, '60日ごと');
  const { createChoreSettingsEditor } = await import('../src/features/settings/chore-settings-editor.ts');
  const patches = [];
  const editor = createChoreSettingsEditor(snapshot.chores.find(chore => chore.id === entry.choreId), snapshot.settings.frequencyMode,
    async patch => { patches.push(patch); }, snapshot.personalCadences[entry.choreId]);
  assert.equal(editor.getSnapshot().draft.cycleText, '60'); assert.equal(editor.getSnapshot().draft.radiusText, '5');
  await editor.flush(); assert.equal(patches.length, 0, 'viewing a learned cadence cannot pin it as a user fixed interval');
});

test('actual repository rollbacks completion history model next-round cache and Google pending status together on a write failure', async t => {
  const h = await fixture(t, values => [values[0]]); const entry = (await h.snapshot()).scheduleEntries[0]; h.clock(entry.suggestedDate);
  const before = h.connection.serialize(); const run = h.database.runAsync;
  h.database.runAsync = async (sql, ...parameters) => {
    if (sql.startsWith('INSERT INTO chore_completions')) throw new Error('injected disk error');
    return run(sql, ...parameters);
  };
  await assert.rejects(repository.completeChoreWithReceipt(h.database, entry), /disk error/);
  assert.deepEqual(h.connection.serialize(), before);
  h.database.runAsync = run; assert.ok(await repository.completeChoreWithReceipt(h.database, entry));
  assert.equal(h.connection.prepare("SELECT count(*) n FROM personal_adaptive_actions WHERE action_type='complete'").get().n, 1);
});

test('actual individual activation and mode edits are saved as ordered adaptive events without waiting for another screen', async t => {
  const h = await fixture(t, values => [values[0]]); const chore = h.definitions[0]; await h.snapshot();
  await repository.setChoreEnabled(h.database, chore.id, false);
  assert.equal((await readAdaptivePersonalInside(h.database, chore.id)).state.policy.enabled, false);
  assert.equal(h.connection.prepare('SELECT count(*) n FROM chore_schedule_entries').get().n, 0);
  await repository.setChoreEnabled(h.database, chore.id, true);
  assert.equal((await readAdaptivePersonalInside(h.database, chore.id)).state.policy.enabled, true);
  await repository.updatePlannerSettings(h.database, { frequencyMode: 'relaxed', restDays: [], heavyDailyLimit: 1, normalDailyLimit: 2 });
  assert.equal((await readAdaptivePersonalInside(h.database, chore.id)).state.policy.mode, 'relaxed');
  assert.ok(h.connection.prepare("SELECT count(*) n FROM personal_adaptive_actions WHERE action_type='settings'").get().n >= 3);
});

for (const [mode, name] of [
  ['frequent', 'new-catalog unknown activation and explicit period edits retain one durable round across reload and midnight (frequent)'],
  ['balanced', 'new-catalog unknown activation and explicit period edits retain one durable round across reload and midnight (balanced)'],
  ['relaxed', 'new-catalog unknown activation and explicit period edits retain one durable round across reload and midnight (relaxed)'],
]) test(name, async t => {
  const h = await fixture(t, () => []);
  await repository.updatePlannerSettings(h.database, { frequencyMode: mode, restDays: [1, 2, 3, 4, 5, 6, 7], heavyDailyLimit: 2, normalDailyLimit: 3 });
  const definitions = createPersonalChoreDefinitions(house).filter(chore => Number.isSafeInteger(chore.frequencyDaysByMode[mode]));
  assert.ok(definitions.length > 8, 'exercise the optional catalogue too, not just the initial defaults');
  let previous; let day = '2026-11-01';
  for (const chore of definitions) {
    if (previous) await repository.setChoreEnabled(h.database, previous, false);
    await repository.setChoreEnabled(h.database, chore.id, true);
    let snapshot = await h.snapshot(); let rows = snapshot.scheduleEntries.filter(row => row.choreId === chore.id);
    assert.equal(rows.length, 1, chore.name); assert.ok(rows[0].id.startsWith('personal-round.'));
    assert.equal(snapshot.completions.length, 0, 'unknown activation cannot invent training history');
    await repository.updateChoreSettings(h.database, chore.id, { cycleDays: 17 });
    snapshot = await h.snapshot(); rows = snapshot.scheduleEntries.filter(row => row.choreId === chore.id);
    assert.equal(rows.length, 1, chore.name);
    assert.equal((await readAdaptivePersonalInside(h.database, chore.id)).state.policy.fixedDays, 17);
    const original = structuredClone(rows[0]);
    assert.deepEqual((await h.snapshot()).scheduleEntries.filter(row => row.choreId === chore.id), [original]);
    day = addDays(day, 1); h.clock(day);
    const afterMidnight = (await h.snapshot()).scheduleEntries.filter(row => row.choreId === chore.id);
    assert.equal(afterMidnight.length, 1); assert.equal(afterMidnight[0].id, original.id);
    assert.equal(afterMidnight[0].cycleBaseDate, original.cycleBaseDate);
    previous = chore.id;
  }
});

test('actual first adaptive rounds are Google-sync eligible and completion Undo retains the mapped task and durable pending status', async t => {
  const h = await fixture(t, values => [values[0]]); const snapshot = await h.snapshot(); const entry = snapshot.scheduleEntries[0];
  const before = await repository.listEntriesForGoogleSync(h.database, '2026-11-01'); assert.ok(before.some(row => row.entry.id === entry.id));
  const now = new Date().toISOString();
  await repository.upsertGoogleTaskLink(h.database, { scheduleEntryId: entry.id, householdId: house, choreId: entry.choreId,
    googleTaskListId: 'fixture-list', googleTaskId: 'fixture-task', lastSyncedStatus: 'needsAction', createdAt: now, updatedAt: now });
  h.clock(entry.suggestedDate); const receipt = await repository.completeChoreWithReceipt(h.database, entry); assert.ok(receipt);
  let link = (await repository.listGoogleTaskLinks(h.database)).find(row => row.scheduleEntryId === entry.id);
  assert.equal(link.pendingStatus, 'completed'); assert.equal(link.googleTaskId, 'fixture-task');
  assert.ok((await repository.listEntriesForGoogleSync(h.database, entry.suggestedDate)).find(row => row.entry.id === entry.id)?.completedAt);
  await repository.undoCompletionReceipt(h.database, receipt);
  link = (await repository.listGoogleTaskLinks(h.database)).find(row => row.scheduleEntryId === entry.id);
  assert.equal(link.pendingStatus, 'needsAction'); assert.equal(link.googleTaskId, 'fixture-task');
});

test('an aggregate-only FreeBusy day cannot be turned into an invented continuous free slot by the actual adaptive repository context', async t => {
  const h = await fixture(t, values => [values[0]]);
  const date = '2026-11-05'; const now = new Date(); const timeZone = getDeviceTimeZone();
  const range = createCalendarQueryRange('2026-11-01', addDays('2026-11-01', 180), timeZone);
  const days = aggregateBusyMinutes([], range, now.toISOString()).map(day => ({ ...day, busyMinutes: day.localDate === date ? 60 : 0 }));
  await repository.setCalendarAvailabilityEnabled(h.database, true, now);
  await repository.replaceCalendarAvailabilityDays(h.database, days);
  const context = await readPersonalAdaptiveContextInside(h.database, { householdId: house, memberId: repository.LOCAL_MEMBER_ID, now, timeZone });
  const geometry = context.prepareGeometry(); const day = geometry.days.find(day => day.date === date);
  assert.ok(geometry.busy.some(span => span.start <= day.bounds.start && span.end >= day.bounds.end));
  assert.ok(!geometry.busy.some(span => span.start === day.allowed[0].start && span.end === day.allowed[0].start + 60 * 60000), 'a daily total has no known starting hour');
});

test('unchanged fresh Google coverage refreshes do not invalidate adaptive placement while actual freshness expiry does', async t => {
  const h = await fixture(t, values => [values[0]]); const now = new Date(); const zone = getDeviceTimeZone(); const from = '2026-11-01';
  const range = createCalendarQueryRange(from, addDays(from, 180), zone);
  await repository.setCalendarAvailabilityEnabled(h.database, true, now);
  await repository.replaceCalendarAvailabilityDays(h.database, aggregateBusyMinutes([], range, now.toISOString()));
  const read = instant => readPersonalAdaptiveContextInside(h.database, { householdId: house, memberId: repository.LOCAL_MEMBER_ID, now: instant, timeZone: zone });
  const first = await read(now);
  h.connection.prepare('UPDATE calendar_availability_days SET fetched_at=?').run(new Date(now.getTime() - 60_000).toISOString());
  assert.equal((await read(now)).sourceRevision, first.sourceRevision);
  assert.notEqual((await read(new Date(now.getTime() + 37 * 3600_000))).sourceRevision, first.sourceRevision);
});

test('a complete account-bound Calendar mirror uses real interval union while unfinished pages or requested-only ranges never grant free time', async t => {
  const h = await fixture(t, values => [values[0]]); const now = new Date(); const zone = 'Asia/Tokyo'; const date = '2026-11-05';
  const range = createCalendarQueryRange('2026-11-01', addDays('2026-11-01', 180), zone);
  await repository.setCalendarAvailabilityEnabled(h.database, true, now);
  await repository.saveGoogleSyncState(h.database, { householdId: house, enabled: false, accountSubject: 'same-google-account',
    status: 'idle', retryCount: 0, updatedAt: now.toISOString() });
  await repository.replaceCalendarAvailabilityDays(h.database, aggregateBusyMinutes([], range, now.toISOString())
    .map(day => ({ ...day, busyMinutes: day.localDate === date ? 90 : 0 })));
  for (const [name, startMinute, endMinute] of [['本人', 600, 660], ['Google', 630, 720], ['同期コピー', 630, 720]]) {
    await saveCalendarEvent(h.database, { expectedRevision: 0, value: { ...newEventDraft(date, zone), title: name, startMinute, endMinute } });
  }
  const control = await connectPersonalGoogleCalendar(h.database, 0, 'same-google-account', [{ id: 'primary', summary: '本人', accessRole: 'owner', primary: true }], 'primary');
  await updatePersonalGoogleCalendarStatus(h.database, control, { lastSyncAt: now.toISOString() });
  h.connection.prepare('INSERT INTO calendar_google_cursors(subject,calendar_id,sync_token) VALUES(?,?,?)').run('same-google-account', 'primary', 'finished-token');
  const read = async () => (await readPersonalAdaptiveContextInside(h.database, { householdId: house,
    memberId: repository.LOCAL_MEMBER_ID, now, timeZone: zone })).prepareGeometry();
  const real = await read(); const day = real.days.find(row => row.date === date);
  const otherDay = real.days.find(row => row.date === '2026-11-06');
  const busy = real.busy.filter(span => span.start < day.bounds.end && span.end > day.bounds.start);
  assert.equal(busy.length, 1); assert.equal(busy[0].end - busy[0].start, 120 * 60_000);
  const original = h.connection.prepare('SELECT control_json FROM calendar_google_control').get().control_json;
  const cases = [
    { name: 'paged', sql: "UPDATE calendar_google_cursors SET page_token='next'", cleanup: 'UPDATE calendar_google_cursors SET page_token=NULL' },
    { name: 'unreviewed', sql: `INSERT INTO calendar_google_inbox(subject,calendar_id,google_id,event_json,dirty) VALUES('same-google-account','primary','unreviewed','{}',1)`, cleanup: 'DELETE FROM calendar_google_inbox' },
    { name: 'remaining calendars', sql: `INSERT INTO calendar_google_progress VALUES('same-google-account','["primary"]')`, cleanup: 'DELETE FROM calendar_google_progress' },
    { name: 'unfinished expansion', sql: `INSERT INTO calendar_google_expansion(subject,calendar_id,parent_id,page_token,range_json,active) VALUES('same-google-account','primary','series',NULL,'{"timeMin":"2026-01-01T00:00:00Z","timeMax":"2028-01-01T00:00:00Z"}',1)`, cleanup: 'DELETE FROM calendar_google_expansion' },
    { name: 'short expansion', sql: `INSERT INTO calendar_google_expansion(subject,calendar_id,parent_id,page_token,range_json,active) VALUES('same-google-account','primary','series',NULL,'{"timeMin":"2026-11-01T00:00:00Z","timeMax":"2026-11-03T00:00:00Z"}',0)`, cleanup: 'DELETE FROM calendar_google_expansion' },
    { name: 'new unread calendar', control: { ...JSON.parse(original), calendars: [...JSON.parse(original).calendars, { id: 'unread', summary: '未取得', accessRole: 'reader' }] } },
    { name: 'different account', control: { ...JSON.parse(original), subject: 'another-google-account' } },
    { name: 'stale mirror', control: { ...JSON.parse(original), lastSyncAt: '2026-10-01T00:00:00Z' } },
    { name: 'initial mirror still loading', control: { ...JSON.parse(original), lastSyncAt: null } },
  ];
  for (const value of cases) {
    if (value.sql) h.connection.exec(value.sql);
    if (value.control) h.connection.prepare('UPDATE calendar_google_control SET control_json=?').run(JSON.stringify(value.control));
    const opaque = await read(); assert.ok(opaque.busy.some(span => span.start <= day.bounds.start && span.end >= day.bounds.end), value.name);
    assert.ok(opaque.busy.some(span => span.start <= otherDay.bounds.start && span.end >= otherDay.bounds.end), `${value.name}: primary-only FreeBusy zero cannot grant free time from an unfinished multi-calendar import`);
    if (value.cleanup) h.connection.exec(value.cleanup);
    h.connection.prepare('UPDATE calendar_google_control SET control_json=?').run(original);
  }
  h.connection.exec('DELETE FROM calendar_google_cursors');
  h.connection.prepare('INSERT INTO calendar_google_requested_ranges(subject,range_json) VALUES(?,?)').run('same-google-account', JSON.stringify({ timeMin: range.timeMin, timeMax: range.timeMax }));
  const requested = await read(); assert.ok(requested.busy.some(span => span.start <= day.bounds.start && span.end >= day.bounds.end));
});

test('actual seasonal repository completion and Undo keep spring and autumn independent and never enter normal cycle learning', async t => {
  const h = await fixture(t, values => [values.find(chore => chore.personalSchedulingKind === 'seasonal')], '2026-01-01');
  let snapshot = await h.snapshot(); assert.equal(snapshot.scheduleEntries.length, 2);
  const spring = snapshot.scheduleEntries.find(entry => entry.seasonalWork === 'winterStorage');
  const autumn = snapshot.scheduleEntries.find(entry => entry.seasonalWork === 'summerStorage');
  h.clock('2026-08-01'); const receipt = await repository.completeChoreWithReceipt(h.database, spring);
  assert.equal(receipt.seasonalWork, 'winterStorage'); assert.ok(receipt.adaptiveOperationId);
  snapshot = await h.snapshot();
  assert.equal(snapshot.scheduleEntries.find(entry => entry.seasonalWork === 'winterStorage').suggestedDate, '2027-05-15');
  assert.equal(snapshot.scheduleEntries.find(entry => entry.seasonalWork === 'summerStorage').id, autumn.id);
  assert.equal(await readAdaptivePersonalInside(h.database, spring.choreId), null);
  h.clock('2026-10-15'); const autumnReceipt = await repository.completeChoreWithReceipt(h.database, autumn); assert.ok(autumnReceipt);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  snapshot = await h.snapshot(); assert.equal(snapshot.scheduleEntries.find(entry => entry.seasonalWork === 'winterStorage').id, spring.id);
  assert.equal(snapshot.scheduleEntries.find(entry => entry.seasonalWork === 'summerStorage').suggestedDate, '2027-10-15');
  assert.equal(h.connection.prepare('SELECT count(*) n FROM personal_adaptive_forecasts').get().n, 0);
  assert.equal(h.connection.prepare('SELECT count(*) n FROM chore_completion_actions').get().n, 0);
});

test('a generic shared seasonal title cannot implicitly complete either personal storage meaning', async t => {
  const h = await fixture(t, values => [values.find(chore => chore.personalSchedulingKind === 'seasonal')], '2026-01-01');
  const before = await h.snapshot(); const chore = h.definitions[0];
  const shared = { ...chore, id: 'group-seasonal', personalRecipeId: undefined, personalSchedulingKind: undefined };
  const result = await repository.mirrorSharedChoreCompletions(h.database, { groupId: 'group', chores: [shared], completions: [{
    id: 'shared-seasonal-done', householdId: house, choreId: shared.id, completedAt: '2026-05-15T01:00:00Z', outcome: 'completed',
    source: 'inApp', scheduleEntryId: 'group-seasonal-round', scheduledDate: '2026-05-15',
  }] }, () => {});
  assert.equal(result, 0);
  const after = await h.snapshot(); assert.deepEqual(after.scheduleEntries, before.scheduleEntries);
  assert.equal(after.completions.length, 0);
});

test('shared-mode personal overlay retains both overdue seasonal meanings with separate command keys and can complete the explicitly selected one', async t => {
  const h = await fixture(t, values => [values.find(chore => chore.personalSchedulingKind === 'seasonal')], '2026-01-01');
  h.clock('2026-11-01'); const snapshot = await h.snapshot();
  const overlay = projectV2PrivateTasks({ ownerUserId: 'owner', today: '2026-11-01', timeZone: getDeviceTimeZone(), snapshot }, 'owner',
    { from: '2026-11-01', through: '2026-11-01' });
  assert.equal(overlay.home.length, 2); assert.equal(new Set(overlay.home.map(row => row.key)).size, 2);
  const autumn = overlay.home.find(row => row.seasonalWork === 'summerStorage'); assert.ok(autumn);
  assert.equal(await repository.setPersonalDateTaskCompleted(h.database, { choreId: autumn.chore.id, date: autumn.date,
    graceDays: autumn.graceDays, revision: autumn.revision, completed: true }, () => {}), true);
  const next = await h.snapshot();
  assert.equal(next.scheduleEntries.find(entry => entry.seasonalWork === 'winterStorage').suggestedDate, '2026-05-15');
  assert.equal(next.scheduleEntries.find(entry => entry.seasonalWork === 'summerStorage').suggestedDate, '2027-10-15');
});

test('actual individual split activation replaces its aggregate without losing original settings history or activating unselected sibling work', async t => {
  const h = await fixture(t, values => [values.find(chore => chore.name === '衣類・タオルの洗濯')]);
  const parent = h.definitions[0]; const before = await h.snapshot(); const entry = before.scheduleEntries[0];
  h.clock(entry.suggestedDate); const receipt = await repository.completeChoreWithReceipt(h.database, entry); assert.ok(receipt);
  await repository.updateChoreSettings(h.database, parent.id, { cycleDays: 50 });
  const child = createPersonalChoreDefinitions(house).find(chore => chore.name === 'タオルだけの洗濯');
  await repository.setChoreEnabled(h.database, child.id, true);
  let snapshot = await h.snapshot();
  assert.equal(snapshot.chores.find(chore => chore.id === parent.id).enabled, false);
  assert.equal(snapshot.chores.find(chore => chore.id === parent.id).recommendedCycleDays, 50);
  assert.equal(snapshot.completions.find(row => row.choreId === parent.id).adaptiveOperationId, receipt.adaptiveOperationId);
  assert.ok(snapshot.scheduleEntries.every(row => row.choreId === child.id));
  assert.equal(h.connection.prepare('SELECT count(*) n FROM personal_adaptive_state').get().n, 2);
  const prior = h.connection.serialize();
  await assert.rejects(repository.setChoresEnabled(h.database, [child.id, parent.id], true), /どちらか一方/u);
  assert.deepEqual(h.connection.serialize(), prior, 'an invalid bulk selection has no partial enabled, model or cache writes');
  await repository.updateChoreSettings(h.database, parent.id, { enabled: true });
  snapshot = await h.snapshot();
  assert.equal(snapshot.chores.find(chore => chore.id === child.id).enabled, false);
  assert.equal(snapshot.chores.find(chore => chore.id === parent.id).recommendedCycleDays, 50);
  assert.ok(snapshot.scheduleEntries.every(row => row.choreId === parent.id));
});

for (const minutes of [20, undefined]) test(`actual appliance rounds learn beyond their manufacturer starting period with ${minutes === undefined ? 'unknown' : 'documented'} working time and retain an ordered reanalysis boundary`, async t => {
  const h = await fixture(t, () => [], '2026-01-01');
  const product = { manufacturer: 'QA', productName: '清掃機', modelNumber: 'MODEL-A', manualUrl: 'uploaded-manual:fixture' };
  const task = { name: 'フィルター清掃', recommendedIntervalDays: 14, steps: ['電源を切って清掃する'], tools: ['布'], safetyCautions: ['完全に乾かす'], evidence: [],
    ...(minutes === undefined ? {} : { estimatedMinutes: minutes }) };
  const analysis = tasks => ({ manufacturer: 'QA', model: 'MODEL-A', tasks, analyzedAt: new Date().toISOString(), requiresUserReview: true });
  const result = await repository.saveReviewedApplianceCare(h.database, product, analysis([task]), [{ task }]);
  let snapshot = await h.snapshot(); const chore = snapshot.chores.find(chore => chore.applianceId === result.applianceId); assert.ok(chore);
  let date = snapshot.scheduleEntries.find(entry => entry.choreId === chore.id).suggestedDate; let receipt;
  for (let i = 0; i < 5; i++) {
    h.clock(date); snapshot = await h.snapshot(); const round = snapshot.scheduleEntries.find(entry => entry.choreId === chore.id);
    receipt = await repository.completeChoreWithReceipt(h.database, round); assert.ok(receipt);
    date = addDays(date, 60);
  }
  let view = await readAdaptivePersonalInside(h.database, chore.id);
  assert.equal(view.state.model.days, 60); assert.equal(view.state.validIntervalCount, 4);
  assert.equal((await h.snapshot()).personalCadences[chore.id].days, 60);
  assert.equal(h.connection.prepare('SELECT count(*) n FROM chore_completion_actions').get().n, 0);
  if (minutes === undefined) {
    assert.equal(view.plan.slot, null);
    assert.equal(JSON.parse(h.connection.prepare('SELECT definition_json FROM chore_definitions WHERE id=?').get(chore.id).definition_json).estimatedMinutes, undefined);
  }
  const revised = { ...task, recommendedIntervalDays: 21 };
  await repository.saveReviewedApplianceCare(h.database, { ...product, applianceId: result.applianceId }, analysis([revised]), [{ task: revised }]);
  view = await readAdaptivePersonalInside(h.database, chore.id);
  assert.equal(view.state.policy.initialDays.balanced, 21); assert.equal(view.state.model.days, 21);
  assert.equal(view.state.validIntervalCount, 0, 'a new manufacturer starting value cannot rewrite old normalized learning inputs');
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  view = await readAdaptivePersonalInside(h.database, chore.id);
  assert.equal(view.state.policy.initialDays.balanced, 21); assert.equal(view.state.model.days, 21);
  await repository.updateChoreSettings(h.database, chore.id, { cycleDays: 10_000 });
  assert.equal((await readAdaptivePersonalInside(h.database, chore.id)).state.model.days, 10_000);
  await repository.updateChoreSettings(h.database, chore.id, { cycleDays: 21 });
  assert.equal((await readAdaptivePersonalInside(h.database, chore.id)).state.policy.fixedDays, 21, 'an explicit fixed period remains fixed even if equal to the manufacturer default');
  await repository.updateChoreSettings(h.database, chore.id, { cycleDays: null });
  assert.equal((await readAdaptivePersonalInside(h.database, chore.id)).state.policy.fixedDays, null);
});

test('actual private appliance reset stops nonperiodic forecasts and retains original completions while a new explicit period starts a new learning epoch', async t => {
  const h = await fixture(t, () => [], '2026-01-01');
  const task = { name: '必要なときの清掃', recommendedConditions: ['汚れが気になるとき'], steps: ['清掃する'], tools: ['布'], safetyCautions: [], evidence: [], estimatedMinutes: 10 };
  const result = await repository.saveReviewedApplianceCare(h.database,
    { manufacturer: 'QA', productName: '清掃機', modelNumber: 'CONDITION', manualUrl: 'uploaded-manual:fixture' },
    { manufacturer: 'QA', model: 'CONDITION', tasks: [task], analyzedAt: new Date().toISOString(), requiresUserReview: true }, [{ task, userIntervalDays: 7 }]);
  let snapshot = await h.snapshot(); const chore = snapshot.chores.find(chore => chore.applianceId === result.applianceId);
  let entry = snapshot.scheduleEntries.find(entry => entry.choreId === chore.id); h.clock(entry.suggestedDate);
  const receipt = await repository.completeChoreWithReceipt(h.database, entry); assert.ok(receipt);
  const history = h.connection.prepare('SELECT * FROM chore_completions WHERE chore_id=?').all(chore.id);
  for (const patch of [{ resetSchedule: true }, { cycleDays: null }]) {
    await repository.updateChoreSettings(h.database, chore.id, patch);
    snapshot = await h.snapshot(); const saved = snapshot.chores.find(row => row.id === chore.id);
    assert.equal(saved.enabled, true); assert.equal(saved.requiresCycleSelection, false);
    assert.equal(saved.userIntervalDays, undefined); assert.equal(saved.recommendedCycleDays, undefined);
    assert.equal(snapshot.scheduleEntries.some(entry => entry.choreId === chore.id), false);
    let view = await readAdaptivePersonalInside(h.database, chore.id);
    assert.equal(view.state.model, null); assert.equal(view.plan, null);
    assert.deepEqual(h.connection.prepare('SELECT * FROM chore_completions WHERE chore_id=?').all(chore.id), history);
    await repository.updateChoreSettings(h.database, chore.id, { cycleDays: 13 });
    view = await readAdaptivePersonalInside(h.database, chore.id);
    assert.equal(view.state.model.days, 13); assert.equal(view.state.validIntervalCount, 0);
    assert.ok((await h.snapshot()).scheduleEntries.some(entry => entry.choreId === chore.id));
  }
});

test('cold personal home reuses current household and local calendar rows while keeping completion and Undo actionable', async t => {
  const h = await fixture(t);
  const before = await h.snapshot();
  const queries = [];
  const cold = { ...h.database };
  for (const method of ['getFirstAsync', 'getAllAsync']) {
    cold[method] = async (sql, ...args) => { queries.push(sql); return h.database[method](sql, ...args); };
  }
  await repository.initializeLocalDatabase(cold);
  queries.length = 0;
  const refreshed = await repository.loadPlannerSnapshot(cold);
  assert.deepEqual(refreshed, before);
  for (const pattern of [/FROM chore_definitions WHERE household_id\s*=/u, /FROM calendar_events e WHERE e.deleted=0/u,
    /FROM chore_schedule_entries WHERE household_id\s*=/u]) {
    assert.equal(queries.filter(sql => pattern.test(sql)).length, 1, 'the checked local rows should cross the SQLite bridge once');
  }
  assert.ok(!queries.some(sql => /SELECT source_revision,geometry_json FROM personal_adaptive_inputs/u.test(sql)),
    'an unchanged projection should leave the full placement geometry in the database');
  const entry = refreshed.scheduleEntries[0];
  h.clock(entry.suggestedDate);
  const receipt = await repository.completeChoreWithReceipt(cold, entry);
  assert.ok(receipt.adaptiveOperationId);
  assert.equal(await repository.undoCompletionReceipt(cold, receipt), true);
  assert.ok((await repository.loadPlannerSnapshot(cold)).scheduleEntries.some(row => row.id === entry.id));
});

test('a write on the same cold connection invalidates captured rows before the personal plan is published', async t => {
  const h = await fixture(t);
  const existing = await h.snapshot();
  const removed = existing.scheduleEntries[0].choreId;
  let changed = false;
  const cold = { ...h.database, async withTransactionAsync(work) {
    if (!changed) {
      changed = true;
      h.connection.prepare('UPDATE chore_definitions SET enabled=0 WHERE id=?').run(removed);
    }
    await h.database.withTransactionAsync(work);
  } };
  await repository.initializeLocalDatabase(cold);
  const current = await repository.loadPlannerSnapshot(cold);
  assert.equal(changed, true);
  assert.equal(current.chores.find(chore => chore.id === removed).enabled, false);
  assert.ok(!current.scheduleEntries.some(entry => entry.choreId === removed));
});

test('Undo reopens a future automatic round under the current holiday budget and preserves the issued window', async t => {
  const h = await fixture(t, () => [], '2026-11-01', [7]);
  const chore = await repository.addPersonalChore(h.database, { name: '週次の家事', intervalDays: 7, windowRadiusDays: 1 });
  await repository.recordPersonalChore(h.database, chore.id, '2026-11-01');
  h.clock('2026-11-02');
  const read = () => readAdaptivePersonalInside(h.database, chore.id);
  const setBudget = async (workday, holiday) => {
    const previous = await repository.loadPersonalPlacementPreferences(h.database);
    await repository.savePersonalPlacementPreferences(h.database, { ...previous, dayTypes: {
      workday: { maximumMinutes: workday }, holiday: { maximumMinutes: holiday },
    } }, previous);
  };
  const undoAfterEdit = async (workday, holiday) => {
    const receipt = await repository.recordPersonalChore(h.database, chore.id, '2026-11-02');
    assert.ok(receipt);
    await setBudget(workday, holiday);
    assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
    const current = await read();
    const entry = (await h.snapshot()).scheduleEntries.find(item => item.choreId === chore.id);
    assert.equal(entry.suggestedDate, current.plan.recommendedDate);
    return current;
  };
  const before = await read();
  assert.equal(before.plan.recommendedDate, '2026-11-08');
  assert.ok(before.plan.slot);
  const shifted = await undoAfterEdit(45, 0);
  assert.equal(shifted.plan.recommendedDate, '2026-11-07');
  assert.ok(shifted.plan.slot);
  assert.equal(shifted.plan.id, before.plan.id);
  assert.deepEqual(shifted.plan.displayedWindow, before.plan.displayedWindow);
  const blocked = await undoAfterEdit(0, 0);
  assert.equal(blocked.plan.slot, null);
  assert.deepEqual(blocked.plan.displayedWindow, before.plan.displayedWindow);
  const reopened = await undoAfterEdit(0, 15);
  assert.equal(reopened.plan.recommendedDate, '2026-11-08');
  assert.ok(reopened.plan.slot);
  const unchanged = await undoAfterEdit(0, 15);
  assert.deepEqual(unchanged.plan, reopened.plan);
  assert.equal(unchanged.planRevision, reopened.planRevision);
});

test('a confirmed five-day routine publishes the existing zero-width recommendation after its weekly break', async t => {
  const start = '2026-01-05';
  const h = await fixture(t, () => [], start);
  const { id } = await repository.addPersonalChore(h.database, { name: '弁当箱を片付ける', intervalDays: 1, windowRadiusDays: 0 });
  const read = () => readAdaptivePersonalInside(h.database, id);
  let receipt, prior;
  for (let offset = 0; offset < 40; offset++) {
    if (offset % 7 >= 5) continue;
    const actual = addDays(start, offset);
    t.mock.timers.setTime(new Date(actual + 'T18:00:00').getTime());
    if (offset === 39) prior = await read();
    receipt = await repository.recordPersonalChore(h.database, id, actual);
    assert.ok(receipt?.adaptiveOperationId);
  }
  const next = await read();
  assert.equal(next.state.policy.fixedDays, null);
  assert.equal(next.plan.ruleBaseDate, '2026-02-14');
  assert.equal(next.plan.originalBaseDate, '2026-02-16');
  assert.equal(next.plan.displayedWindow, null);
  const snapshot = await h.snapshot();
  assert.equal(snapshot.scheduleEntries.find(row => row.choreId === id).cycleBaseDate, '2026-02-16');
  assert.equal(selectDateTasks(snapshot.scheduleEntries, snapshot.completions, '2026-02-14', 0, snapshot.chores)
    .some(row => row.choreId === id && !row.completed), false);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await read();
  assert.deepEqual(restored.plan, prior.plan);
  assert.equal(restored.planRevision, prior.planRevision);
});

test('recording a custom automatic chore uses a supported next date while retaining its configured width and Undo', async t => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'Europe/Zurich';
  t.after(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });
  const history = [
    ['07-16', '07-16'], ['07-14', '07-17'], ['07-20', '07-24'], ['07-23', '07-24'],
    ['07-27', '07-31'], ['07-30', '07-31'], ['08-05', '08-07'], ['08-10', '08-14'],
    ['08-13', '08-14'], ['08-21', '08-21'], ['08-24', '08-28'], ['08-27', '08-28'],
    ['08-31', '09-04'], ['09-03', '09-04'], ['09-07', '09-07'], ['09-10', '09-11'],
    ['09-14', '09-14'], ['09-17', '09-18'], ['09-21', '09-25'], ['09-24', '09-25'],
    ['09-28', '10-02'], ['10-05', '10-09'],
  ];
  const h = await fixture(t, () => [], '2023-07-16');
  t.mock.timers.setTime(Date.parse('2023-07-16T17:00:00Z'));
  const { id } = await repository.addPersonalChore(h.database, { name: '資源を仕分ける', intervalDays: 4 });
  const read = () => readAdaptivePersonalInside(h.database, id);
  for (const [performed, received] of history) {
    t.mock.timers.setTime(Date.parse(`2023-${received}T17:00:00Z`));
    assert.ok(await repository.recordPersonalChore(h.database, id, `2023-${performed}`));
  }
  const before = await read();
  const receipt = await repository.recordPersonalChore(h.database, id, '2023-10-08');
  assert.ok(receipt?.adaptiveOperationId);
  const next = await read();
  assert.equal(next.state.policy.fixedDays, null);
  assert.equal(next.plan.ruleBaseDate, '2023-10-11');
  assert.equal(next.plan.originalBaseDate, '2023-10-12');
  assert.equal(next.plan.displayedWindow, null);
  assert.equal((await h.snapshot()).scheduleEntries.find(entry => entry.choreId === id).suggestedDate, '2023-10-12');

  await repository.updatePlannerSettings(h.database, {
    frequencyMode: 'balanced', restDays: [1, 2, 3, 4, 5, 6, 7], heavyDailyLimit: 2, normalDailyLimit: 3,
  });
  assert.equal((await read()).plan.originalBaseDate, '2023-10-12');
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await read();
  assert.deepEqual(restored.plan, before.plan);
  assert.equal(restored.planRevision, before.planRevision);
});

test('a confirmed second weekly slot remains visible after gaps in the completion log', async t => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'Asia/Tokyo';
  t.after(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });
  const h = await fixture(t, () => [], '2023-09-07');
  t.mock.timers.setTime(Date.parse('2023-09-07T10:00:00Z'));
  const { id } = await repository.addPersonalChore(h.database, { name: '間隔を空けて行う家事', intervalDays: 4 });
  const read = () => readAdaptivePersonalInside(h.database, id);
  const history = [
    ['09-07', '09-07'], ['09-13', '09-13'], ['09-10', '09-14'], ['09-17', '09-17'],
    ['09-20', '09-20'], ['09-27', '09-27'], ['10-01', '10-04'],
  ];
  for (const [performed, received] of history) {
    t.mock.timers.setTime(Date.parse(`2023-${received}T10:00:00Z`));
    assert.ok(await repository.recordPersonalChore(h.database, id, `2023-${performed}`));
  }
  const before = await read();
  t.mock.timers.setTime(Date.parse('2023-10-11T10:00:00Z'));
  const receipt = await repository.recordPersonalChore(h.database, id, '2023-10-11');
  assert.ok(receipt?.adaptiveOperationId);
  const entry = (await h.snapshot()).scheduleEntries.find(row => row.choreId === id);
  assert.equal(entry.suggestedDate, '2023-10-15');
  assert.equal(entry.windowStart, entry.windowEnd);
  assert.equal((await read()).plan.ruleBaseDate, '2023-10-18');

  await repository.updatePlannerSettings(h.database, {
    frequencyMode: 'balanced', restDays: [1, 2, 3, 4, 5, 6, 7], heavyDailyLimit: 2, normalDailyLimit: 3,
  });
  assert.equal((await read()).plan.originalBaseDate, '2023-10-15');
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await read();
  assert.deepEqual(restored.plan, before.plan);
  assert.equal(restored.planRevision, before.planRevision);
});

test('personal holiday preference selects an available day without widening the window and Undo restores the prior round', async t => {
  const history = ['2026-09-05', '2026-09-19', '2026-10-03', '2026-10-17', '2026-10-30'];
  const scenarios = [
    { name: 'first completion and a holiday in the existing window', dates: ['2026-11-06'], radius: 2, replan: true,
      enabled: true, date: '2026-11-21', from: '2026-11-18', through: '2026-11-22' },
    { name: 'recorded holidays do not move an existing period boundary', dates: history, radius: 0,
      enabled: true, date: '2026-11-13', from: '2026-11-13', through: '2026-11-13' },
    { name: 'a holiday in the window cannot be used when it is closed', dates: ['2026-11-06'], radius: 2,
      enabled: true, closed: '2026-11-21', date: '2026-11-20', from: '2026-11-18', through: '2026-11-22' },
    { name: 'holiday preference is off', dates: history, radius: 0,
      enabled: false, date: '2026-11-13', from: '2026-11-13', through: '2026-11-13' },
    { name: 'one completion does not support shifting a window', dates: ['2026-11-06'], radius: 0,
      enabled: true, date: '2026-11-20', from: '2026-11-20', through: '2026-11-20' },
  ];
  for (const scenario of scenarios) {
    await t.test(scenario.name, async subtest => {
      const h = await fixture(subtest, () => [], scenario.dates[0], [6]);
      const old = await repository.loadPersonalPlacementPreferences(h.database);
      const day = { allowedBands: [{ startMinute: 540, endMinute: 1020 }] };
      await repository.savePersonalPlacementPreferences(h.database, { ...old,
        dayTypes: { workday: day, holiday: day },
        dayOverrides: scenario.closed ? [{ date: scenario.closed, maximumMinutes: 0 }] : [],
      }, old);
      const chore = await repository.addPersonalChore(h.database, { name: '休日の実施記録', intervalDays: 14 });
      await repository.updateChoreSettings(h.database, chore.id, { load: 'normal',
        holidayPriority: scenario.enabled, windowRadiusDays: scenario.radius });
      for (const date of scenario.dates.slice(0, -1)) {
        h.clock(date);
        assert.ok(await repository.recordPersonalChore(h.database, chore.id, date));
      }
      const read = () => readAdaptivePersonalInside(h.database, chore.id);
      const before = await read();
      const actual = scenario.dates.at(-1);
      h.clock(actual);
      const receipt = await repository.recordPersonalChore(h.database, chore.id, actual);
      assert.ok(receipt?.adaptiveOperationId);
      const after = await read();
      const entry = (await h.snapshot()).scheduleEntries.find(item => item.id === after.plan.id);
      assert.deepEqual([entry.suggestedDate, entry.windowStart, entry.windowEnd], [scenario.date, scenario.from, scenario.through]);
      assert.equal(after.plan.originalBaseDate, scenario.dates.length === 1 ? '2026-11-20' : '2026-11-13');
      assert.equal(after.plan.fallback, false);
      if (scenario.replan) {
        await repository.updatePlannerSettings(h.database, { frequencyMode: 'balanced',
          restDays: [6], heavyDailyLimit: 2, normalDailyLimit: 2 });
        const replanned = await read();
        assert.notEqual(replanned.inputRevision, after.inputRevision);
        assert.equal(replanned.plan.recommendedDate, scenario.date);
        assert.deepEqual(replanned.plan.displayedWindow, after.plan.displayedWindow);
      }
      assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
      const restored = await read();
      assert.deepEqual(restored.plan, before.plan);
      assert.equal(restored.planRevision, before.planRevision);
    });
  }
});

test('a repeated weekly break with a missing weekday moves only the automatic zero-width recommendation', async t => {
  const start = '2026-01-05';
  const cases = [
    { name: 'one observed break', days: 12, fixed: false, recommended: '2026-01-17' },
    { name: 'two observed breaks', days: 19, fixed: false, recommended: '2026-01-26' },
    { name: 'explicitly fixed daily', days: 19, fixed: true, recommended: '2026-01-24' },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, async subtest => {
      const h = await fixture(subtest, () => [], start);
      const { id } = await repository.addPersonalChore(h.database, { name: '平日に繰り返す家事', intervalDays: 1, windowRadiusDays: 0 });
      if (scenario.fixed) await repository.updateChoreSettings(h.database, id, { cycleDays: 1 });
      const read = () => readAdaptivePersonalInside(h.database, id);
      let before, receipt;
      for (let offset = 0; offset < scenario.days; offset++) {
        if (offset % 7 >= 5 || offset % 7 === 2) continue;
        const actual = addDays(start, offset);
        subtest.mock.timers.setTime(new Date(actual + 'T18:00:00').getTime());
        if (offset === scenario.days - 1) before = await read();
        receipt = await repository.recordPersonalChore(h.database, id, actual);
        assert.ok(receipt?.adaptiveOperationId);
      }
      const after = await read();
      const snapshot = await h.snapshot();
      const scheduled = snapshot.scheduleEntries.find(entry => entry.id === after.plan.id);
      assert.deepEqual([scheduled.suggestedDate, scheduled.windowStart, scheduled.windowEnd],
        [scenario.recommended, scenario.recommended, scenario.recommended]);
      if (scenario.name === 'two observed breaks') assert.equal(after.plan.ruleBaseDate, '2026-01-24');
      assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
      const restored = await read();
      assert.equal(restored.planRevision, before.planRevision);
      assert.deepEqual(restored.plan, before.plan);
    });
  }
});

test('changing global frequency keeps a calendar date chosen for this round, including after completion and Undo', async t => {
  const h = await fixture(t, chores => [chores.find(chore => chore.id === 'liflow-catalog-6.013')], '2023-09-08');
  const [{ id }] = h.definitions;
  const read = () => readAdaptivePersonalInside(h.database, id);
  for (const date of ['2023-09-08', '2023-09-15']) {
    h.clock(date);
    assert.ok(await repository.recordPersonalChore(h.database, id, date));
  }
  h.clock('2023-09-16');
  const limits = { restDays: [1, 2, 3, 4, 5, 6, 7], heavyDailyLimit: 2, normalDailyLimit: 3 };
  await repository.updatePlannerSettings(h.database, { ...limits, frequencyMode: 'frequent' });

  const current = await read();
  const target = await repository.readPersonalChoreDate(h.database, id, current.plan.id);
  const chosen = '2023-09-25';
  await repository.movePersonalChoreDate(h.database, { operationId: 'calendar-intent.manual-date-across-frequency',
    choreId: id, roundId: target.roundId, planRevision: target.planRevision, definition: target.signature,
    date: chosen, recordedAt: new Date().toISOString() });
  const edited = await read();
  assert.equal(edited.plan.manualDate, chosen);

  await repository.updatePlannerSettings(h.database, { ...limits, frequencyMode: 'balanced' });
  const kept = await read();
  assert.equal(kept.state.policy.mode, 'balanced');
  assert.equal(kept.planRevision, edited.planRevision);
  assert.deepEqual(kept.plan, edited.plan);
  const shown = (await h.snapshot()).scheduleEntries.find(entry => entry.id === edited.plan.id);
  assert.deepEqual([shown.suggestedDate, shown.windowStart, shown.windowEnd], [chosen, chosen, chosen]);

  h.clock(chosen);
  const receipt = await repository.recordPersonalChore(h.database, id, chosen);
  assert.ok(receipt?.adaptiveOperationId);
  const next = await read();
  assert.notEqual(next.plan.id, edited.plan.id);
  assert.equal(next.plan.manualDate, undefined);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await read();
  assert.equal(restored.planRevision, edited.planRevision);
  assert.deepEqual(restored.plan, edited.plan);
});

test('resuming an alternating personal cycle advances its interval on the first recorded completion', async t => {
  const history = ['2025-01-01', '2025-01-04', '2025-01-09', '2025-01-12', '2025-01-17',
    '2025-01-20', '2025-01-25', '2025-01-28', '2025-02-02'];
  const h = await fixture(t, () => [], history[0]);
  const { id } = await repository.addPersonalChore(h.database, { name: '交互の周期で行う家事', intervalDays: 4 });
  const read = () => readAdaptivePersonalInside(h.database, id);
  for (const date of history) {
    h.clock(date);
    assert.ok(await repository.recordPersonalChore(h.database, id, date));
  }
  assert.equal((await read()).state.model.method, 'alternating');
  h.clock('2025-02-03');
  const limits = { restDays: [1, 2, 3, 4, 5, 6, 7], heavyDailyLimit: 2, normalDailyLimit: 3 };
  await repository.updatePlannerSettings(h.database, { ...limits, frequencyMode: 'frequent' });
  await repository.updatePlannerSettings(h.database, { ...limits, frequencyMode: 'balanced' });
  const before = await read();
  assert.equal(before.state.model.method, 'alternating');

  h.clock('2025-02-05');
  const receipt = await repository.recordPersonalChore(h.database, id, '2025-02-05');
  const after = await read();
  assert.equal(after.state.model.nextOrdinal, before.state.model.nextOrdinal + 1);
  assert.equal(after.plan.recommendedDate, '2025-02-10');
  assert.equal(after.plan.displayedWindow, null);
  assert.ok(after.plan.slot);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  const restored = await read();
  assert.deepEqual(restored.state.model, before.state.model);
  assert.deepEqual(restored.plan, before.plan);
  assert.equal(restored.planRevision, before.planRevision);
});

for (const blocked of [false, true]) {
  test(`an observed return to alternating intervals ${blocked ? 'keeps the ordinary slot if the new dates are booked' : 'keeps the next phase after an omitted slot'}`, async t => {
    const previousZone = process.env.TZ;
    process.env.TZ = 'Asia/Tokyo';
    t.after(() => {
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    });
    const history = ['2025-01-24', '2025-01-31', '2025-02-11', '2025-02-18', '2025-03-01', '2025-03-08',
      '2025-03-19', '2025-03-26', '2025-04-06', '2025-04-13', '2025-04-24', '2025-05-01', '2025-05-12', '2025-05-30'];
    const h = await fixture(t, () => [], history[0]);
    const { id } = await repository.addPersonalChore(h.database, { name: '交互に繰り返す家事', intervalDays: 9 });
    const read = () => readAdaptivePersonalInside(h.database, id);
    for (const date of history) {
      h.clock(date);
      assert.ok(await repository.recordPersonalChore(h.database, id, date));
    }
    h.clock('2025-06-06');
    if (blocked) for (let day = 14; day <= 20; day++) {
      await saveCalendarEvent(h.database, { expectedRevision: 0, value: {
        ...newEventDraft(`2025-06-${day}`, 'Asia/Tokyo'), title: '検証用の終日予定', startMinute: 0, endMinute: 1439,
      } });
    }
    const before = await read();
    const receipt = await repository.recordPersonalChore(h.database, id, '2025-06-06');
    const after = await read();
    const shown = (await h.snapshot()).scheduleEntries.find(item => item.id === after.plan.id);
    assert.equal(shown.suggestedDate, blocked ? '2025-06-13' : '2025-06-17');
    assert.equal(after.plan.displayedWindow, null);
    assert.ok(after.plan.slot);
    assert.equal(after.state.placementFallback, undefined);
    assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
    const restored = await read();
    assert.deepEqual(restored.plan, before.plan);
    assert.equal(restored.planRevision, before.planRevision);
  });
}


for (const blocked of [false, true]) {
  test(`a confirmed return to a weekly chore ${blocked ? 'keeps the previous estimate when the restored day is busy' : 'retains the available date without widening the period'}`, async t => {
    const previousZone = process.env.TZ;
    process.env.TZ = 'Asia/Tokyo';
    t.after(() => {
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    });
    const history = ['2024-03-03', '2024-03-09', '2024-03-16', '2024-03-23', '2024-03-30', '2024-04-06',
      '2024-04-13', '2024-04-20', '2024-04-27', '2024-05-04', '2024-05-11', '2024-07-11', '2024-07-18'];
    const h = await fixture(t, chores => [chores.find(chore => chore.frequencyDaysByMode.balanced === 7 && !chore.weatherSensitive)], history[0]);
    const [{ id }] = h.definitions;
    const read = () => readAdaptivePersonalInside(h.database, id);
    for (const date of history) {
      t.mock.timers.setTime(Date.parse(date + 'T10:00:00Z'));
      assert.ok(await repository.recordPersonalChore(h.database, id, date));
    }
    t.mock.timers.setTime(Date.parse('2024-07-24T10:00:00Z'));
    if (blocked) await saveCalendarEvent(h.database, { expectedRevision: 0, value: {
      ...newEventDraft('2024-07-31', 'Asia/Tokyo'), title: '検証用の終日予定', startMinute: 0, endMinute: 1439,
    } });
    const before = await read();
    const receipt = await repository.recordPersonalChore(h.database, id, '2024-07-24');
    const after = await read();
    const shown = (await h.snapshot()).scheduleEntries.find(entry => entry.id === after.plan.id);
    assert.equal(shown.suggestedDate, blocked ? '2024-08-01' : '2024-07-31');
    assert.equal(after.plan.displayedWindow, null);
    assert.ok(after.plan.slot);
    assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
    const restored = await read();
    assert.deepEqual(restored.plan, before.plan);
    assert.equal(restored.planRevision, before.planRevision);
  });
}

test('an older private record keeps the current round and can restore the second weekday on the next completion', async t => {
  const h = await fixture(t, chores => [chores.find(chore => chore.frequencyDaysByMode.balanced === 3 && !chore.weatherSensitive)], '2023-05-12');
  const [{ id }] = h.definitions;
  const read = () => readAdaptivePersonalInside(h.database, id);
  await repository.recordPersonalChore(h.database, id, '2023-05-12');
  const original = await read();
  h.clock('2023-05-15');
  await repository.recordPersonalChore(h.database, id, '2023-05-09');
  const afterHistory = await read();
  assert.deepEqual(afterHistory.plan, original.plan);
  assert.equal(afterHistory.planRevision, original.planRevision);
  h.clock('2023-05-19');
  const receipt = await repository.recordPersonalChore(h.database, id, '2023-05-19');
  const entry = (await h.snapshot()).scheduleEntries.find(chore => chore.choreId === id);
  assert.deepEqual([entry.suggestedDate, entry.windowStart, entry.windowEnd], ['2023-05-23', '2023-05-23', '2023-05-23']);
  assert.deepEqual((await read()).plan.cadenceReference, { date: '2023-05-22', radius: 0 });
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  assert.equal((await read()).planRevision, original.planRevision);
});

test('redoing a backdated personal completion scores the forecast from before its actual day', async t => {
  const oldZone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  t.after(() => { if (oldZone === undefined) delete process.env.TZ; else process.env.TZ = oldZone; });
  const h = await fixture(t, () => [], '2025-05-05');
  const { id } = await repository.addPersonalChore(h.database, { name: '再入力の確認', intervalDays: 4 });
  const records = [
    ['05-02', '05-05'], ['05-06', '05-06'], ['05-13', '05-19'], ['05-16', '05-19'], ['05-30', '06-02'],
    ['06-03', '06-09'], ['06-06', '06-09'], ['06-13', '06-13'], ['06-10', '06-16'], ['06-18', '06-23'],
    ['06-20', '06-23'], ['06-24', '06-30'], ['07-02', '07-07'], ['07-08', '07-08'], ['07-18', '07-18'],
    ['07-15', '07-21'], ['07-20', '07-21'],
  ];
  for (const [actual, recorded] of records) {
    t.mock.timers.setTime(Date.parse(`2025-${recorded}T23:00:00Z`));
    await repository.recordPersonalChore(h.database, id, `2025-${actual}`);
  }
  const read = () => readAdaptivePersonalInside(h.database, id);
  const before = await read();
  t.mock.timers.setTime(Date.parse('2025-07-28T23:00:00Z'));
  const close = () => repository.recordPersonalChore(h.database, id, '2025-07-27');
  const receipt = await close();
  const first = await read();
  assert.equal(first.plan.recommendedDate, '2025-07-31');
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);
  assert.equal((await read()).planRevision, before.planRevision);
  await close();
  const redone = await read();
  assert.deepEqual(redone.state.model, first.state.model);
  assert.equal(redone.plan.recommendedDate, first.plan.recommendedDate);
});

test('Undo retains a learned weekday round and clears its slot when the new daily budget is zero', async t => {
  const h = await fixture(t, () => [], '2025-01-06', [6, 7]);
  const { id } = await repository.addPersonalChore(h.database, { name: '布巾を交換する', learnCadenceFromHistory: true });
  for (let offset = 0; offset < 5; offset++) {
    const date = addDays('2025-01-06', offset);
    h.clock(date);
    assert.ok(await repository.recordPersonalChore(h.database, id, date));
  }
  const before = await readAdaptivePersonalInside(h.database, id);
  assert.equal(before.state.model.days, 1);
  assert.equal(before.plan.recommendedDate, '2025-01-13');
  assert.ok(before.plan.slot);

  const early = '2025-01-11';
  h.clock(early);
  const receipt = await repository.recordPersonalChore(h.database, id, early);
  assert.ok(receipt);
  const preferences = await repository.loadPersonalPlacementPreferences(h.database);
  await repository.savePersonalPlacementPreferences(h.database,
    { ...preferences, dayTypes: { workday: { maximumMinutes: 0 }, holiday: { maximumMinutes: 0 } } }, preferences);
  assert.equal(await repository.undoCompletionReceipt(h.database, receipt), true);

  const restored = await readAdaptivePersonalInside(h.database, id);
  assert.equal(restored.plan.id, before.plan.id);
  assert.equal(restored.plan.recommendedDate, before.plan.recommendedDate);
  assert.deepEqual(restored.plan.displayedWindow, before.plan.displayedWindow);
  assert.equal(restored.plan.slot, null);
});

test('a monthly weekday advance needs an observed weekend, consistent dates and consecutive months', async () => {
  const { weekdayMonthlySlot } = await import('../src/domain/scheduling/adaptive/recommendation/monthly-slot-distribution.mjs');
  const dates = ['2026-01-15', '2026-02-13', '2026-03-13', '2026-04-15', '2026-05-15'];
  assert.equal(weekdayMonthlySlot(dates, 30), '2026-06-15');
  assert.equal(weekdayMonthlySlot([...dates, '2026-06-15', '2026-07-15'], 30), '2026-08-14');
  assert.equal(weekdayMonthlySlot(dates.slice(-2), 30), undefined);
  assert.equal(weekdayMonthlySlot(dates.with(1, '2026-02-15'), 30), undefined);
  assert.equal(weekdayMonthlySlot(dates.with(4, '2026-06-15'), 30), undefined);
  assert.equal(weekdayMonthlySlot(['2026-01-15', '2026-02-15', '2026-03-15', '2026-04-15', '2026-05-15'], 30), undefined);
});

test('an exception to a monthly rule requires a return to the rule and six matching months', async () => {
  const { exactMonthlySlot } = await import('../src/domain/scheduling/adaptive/recommendation/monthly-slot-distribution.mjs');
  const dates = ['2026-01-07', '2026-02-04', '2026-03-04', '2026-04-01', '2026-05-08', '2026-06-03', '2026-07-01'];
  assert.equal(exactMonthlySlot(dates, 30, '2026-07-31', true), '2026-08-05');
  assert.equal(exactMonthlySlot(dates, 30, '2026-07-31'), undefined);
  assert.equal(exactMonthlySlot(dates.slice(1), 30, '2026-07-31', true), undefined);
  assert.equal(exactMonthlySlot(dates.with(6, '2026-07-02'), 30, '2026-07-31', true), undefined);
  assert.equal(exactMonthlySlot(['2026-01-07', '2026-02-04', '2026-03-04'], 30, '2026-04-03', true), undefined);
});

test('a longer weekly alternation needs the first interval to repeat', async () => {
  const { repeatedCycleGap } = await import('../src/domain/scheduling/adaptive/recommendation/repeated-cycle.ts');
  assert.equal(repeatedCycleGap([14, 21, 14, 21], 14), 14);
  assert.equal(repeatedCycleGap([21, 14, 21, 14], 21), 21);
  assert.equal(repeatedCycleGap([21, 14, 21], 14), 14);
  assert.equal(repeatedCycleGap([21, 14], 14), undefined);
  assert.equal(repeatedCycleGap([14, 7, 14], 14), undefined);
  assert.equal(repeatedCycleGap([4, 3], 4), 4);
  assert.equal(repeatedCycleGap([4, 3], 7), undefined);
  assert.equal(repeatedCycleGap([14, 21, 14, 20], 14), undefined);
  assert.equal(repeatedCycleGap([14, 28, 14, 28], 14), undefined);
  assert.equal(repeatedCycleGap([14, 21, 14, 21], 10), undefined);
});

test('short intervals need support from actual completions and the configured cadence', async () => {
  const { repeatedCycleGap } = await import('../src/domain/scheduling/adaptive/recommendation/repeated-cycle.ts');
  assert.equal(repeatedCycleGap([3, 3], 3), 3);
  assert.equal(repeatedCycleGap([3, 3], 5), undefined);
  assert.equal(repeatedCycleGap([4, 4, 5], 4), 4);
  assert.equal(repeatedCycleGap([4, 4, 6], 4), undefined);
  assert.equal(repeatedCycleGap([4, 2, 3, 4], 3), 2);
  assert.equal(repeatedCycleGap([4, 2, 3, 4], 4), undefined);
});

for (const { name, intervalDays, dates, expected } of [
  { name: 'a recurring Friday advance takes priority over an almost exact date',
    intervalDays: 30, dates: ['2026-01-16', '2026-02-16', '2026-03-16', '2026-04-16',
      '2026-05-15', '2026-06-16', '2026-07-16'], expected: '2026-08-14' },
  { name: 'a rotating two- and three-week interval keeps the same weekday',
    intervalDays: 14, dates: ['2026-01-02', '2026-01-23', '2026-02-06', '2026-02-27', '2026-03-13'], expected: '2026-04-03' },
]) {
  test(`the recording screen applies and undoes a matching cadence — ${name}`, async t => {
    const h = await fixture(t, () => [], dates[0], [6, 7]);
    const chore = await repository.addPersonalChore(h.database, { name: '定期的な手入れ', intervalDays });
    const read = () => readAdaptivePersonalInside(h.database, chore.id);
    for (const date of dates.slice(0, -1)) {
      h.clock(date);
      assert.ok((await repository.recordPersonalChore(h.database, chore.id, date))?.adaptiveOperationId);
    }
    h.clock(dates.at(-1));
    let snapshot = await h.snapshot();
    const prior = await read();
    const screen = screenHarness('src/features/planner/record-chore-screen.tsx', {
      exportName: 'RecordChoreScreen', platform: process.env.HOUSEWORK_TEST_PLATFORM ?? 'ios', props: { onBack() {} }, mocks: {
        '@/hooks/use-planner-data': { usePlannerData: () => ({ database: h.database, snapshot,
          refresh: async () => { snapshot = await h.snapshot(); } }) },
        '@/features/google-sync/coordinator': { syncGoogleTasksAfterLocalCompletion() {} },
        '@/platform/storage/repository': repository,
      },
    });
    t.after(() => screen.unmount());
    await screen.change('家事名を検索', chore.name);
    const row = () => screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === chore.name);
    assert.equal(row().props.accessibilityState.checked, false);
    row().props.onPress();
    await screen.flush();
    assert.equal(row().props.accessibilityState.checked, true);
    const entry = snapshot.scheduleEntries.find(row => row.choreId === chore.id);
    assert.deepEqual([entry.suggestedDate, entry.windowStart, entry.windowEnd], [expected, expected, expected]);
    const view = await read();
    assert.ok(view.plan.slot);
    assert.ok(view.plan.monthlyFallback);
    row().props.onPress();
    await screen.flush();
    assert.equal(row().props.accessibilityState.checked, false);
    const restored = await read();
    assert.deepEqual(restored.plan, prior.plan);
    assert.equal(restored.planRevision, prior.planRevision);
  });
}

test('a recurring weekday needs evidence of returning from an earlier shift', async () => {
  const { repeatedCycleGap, establishedWeeks } = await import('../src/domain/scheduling/adaptive/recommendation/repeated-cycle.ts');
  assert.equal(repeatedCycleGap([7, 8, 6, 8], 7), 6);
  assert.equal(repeatedCycleGap([7, 7, 7, 8], 7), undefined);
  assert.equal(repeatedCycleGap([7, 7, 7, 7, 11, 11, 11, 7], 7), 7);
  assert.equal(repeatedCycleGap([7, 7, 7, 7, 11, 11, 7], 7), undefined);
  assert.equal(repeatedCycleGap([3], 3), 3);
  assert.equal(repeatedCycleGap([3], 4), undefined);
  assert.equal(establishedWeeks([14, 14, 14, 14, 28, 28], 14), 14);
  assert.equal(establishedWeeks([14, 14, 14, 14, 28, 27], 14), undefined);
  assert.equal(establishedWeeks([14, 14, 14, 14, 14, 14, 28, 28, 28], 14), undefined);
});

test('two monthly dates can agree on a calendar day, but not on a competing four-week interval', async () => {
  const { exactMonthlySlot } = await import('../src/domain/scheduling/adaptive/recommendation/monthly-slot-distribution.mjs');
  assert.equal(exactMonthlySlot(['2026-01-16', '2026-02-16'], 30, '2026-03-18', true), '2026-03-16');
  assert.equal(exactMonthlySlot(['2026-02-16', '2026-03-16'], 30, '2026-04-15', true), undefined);
  assert.equal(exactMonthlySlot(['2026-01-16', '2026-02-16'], 30, '2026-03-18'), undefined);
});
