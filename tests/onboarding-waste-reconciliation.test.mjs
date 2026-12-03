import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
const store = await import('../src/platform/storage/repository.ts');

const collection = (id, label, weekday) => ({ id, label, collectionWeekdays: [weekday], recurrence: 'weekly' });
const bottles = collection('qa-bottles', 'びん', 2);
const cans = collection('qa-cans', '缶', 4);
const paper = collection('qa-paper', '古紙', 1);

async function fixture(t, rows) {
  const db = createDatabase();
  t.after(() => db.connection.close());
  await store.initializeLocalDatabase(db.database);
  for (const row of rows) await store.saveWeeklyWasteSchedule(db.database, row);
  const snapshot = await store.loadPlannerSnapshot(db.database, '2026-12-03');
  const ui = screenHarness('src/features/onboarding/first-run-setup.tsx', {
    exportName: 'FirstRunSetup', database: db.database, props: { snapshot, onComplete: async () => {} },
  });
  t.after(() => ui.unmount());
  await ui.press('次へ');
  return { ui, db: db.database, snapshot: () => store.loadPlannerSnapshot(db.database, '2026-12-03') };
}

test('first run removes an existing collection through the waste page and keeps its undo receipt', async t => {
  const { ui, db, snapshot } = await fixture(t, [bottles, cans]);
  await store.setWasteOccurrenceHidden(db, bottles.id, '2026-12-08', true);
  await ui.press('ゴミ収集日');
  await ui.press('「びん」の収集日（毎週 火曜）を削除');
  await ui.press('設定を続ける');
  await ui.press('設定して始める');
  const saved = await snapshot();
  assert.equal(saved.settings.setupCompleted, true);
  assert.deepEqual(saved.wasteSchedules.map(row => row.id), [cans.id]);
  const [receipt] = await store.listDeletedWasteSchedules(db);
  assert.equal(receipt.label, bottles.label);
  await store.restoreDeletedWasteSchedule(db, receipt.token);
  assert.deepEqual((await snapshot()).hiddenWasteDates.map(row => row.scheduleId), [bottles.id]);
});

test('finishing setup preserves separately edited, added and removed collection rules', async t => {
  const { ui, db, snapshot } = await fixture(t, [bottles, cans]);
  await store.deleteWeeklyWasteSchedule(db, cans.id);
  await store.saveWeeklyWasteSchedule(db, { ...bottles, collectionWeekdays: [6] });
  await store.saveWeeklyWasteSchedule(db, paper);
  await ui.press('設定して始める');
  const saved = await snapshot();
  assert.equal(saved.settings.setupCompleted, true);
  assert.deepEqual(saved.wasteSchedules.map(row => [row.id, row.collectionWeekdays]).sort(), [[bottles.id, [6]], [paper.id, [1]]].sort());
});

test('first run reconciles different edits to an existing collection without losing either change', async t => {
  const { ui, db, snapshot } = await fixture(t, [bottles]);
  await ui.press('ゴミ収集日');
  await ui.press('「びん」の収集日（毎週 火曜）を編集');
  await ui.press('木曜');
  await ui.press('変更を保存');
  await ui.press('設定を続ける');
  await store.saveWeeklyWasteSchedule(db, { ...bottles, label: '回収びん' });
  await ui.press('設定して始める');
  const saved = await snapshot();
  assert.equal(saved.settings.setupCompleted, true);
  assert.deepEqual(saved.wasteSchedules.map(row => [row.label, row.collectionWeekdays]), [['回収びん', [2, 4]]]);
});

test('first run shows the latest changed rule on a deletion conflict and preserves the other pending deletion', async t => {
  const { ui, db, snapshot } = await fixture(t, [bottles, cans]);
  await ui.press('ゴミ収集日');
  await ui.press('「びん」の収集日（毎週 火曜）を削除');
  await ui.press('「缶」の収集日（毎週 木曜）を削除');
  await ui.press('設定を続ける');
  await store.saveWeeklyWasteSchedule(db, { ...cans, collectionWeekdays: [6] });
  await ui.press('設定して始める');
  assert.equal((await snapshot()).settings.setupCompleted, false);
  assert.equal((await snapshot()).wasteSchedules.length, 2);
  assert.deepEqual(await store.listDeletedWasteSchedules(db), []);
  assert.match(ui.text(), /「缶」の収集日が変更されました/u);
  assert.ok(ui.button('「缶」の収集日（毎週 土曜）を編集'));
  await ui.press('設定を続ける');
  await ui.press('設定して始める');
  const saved = await snapshot();
  assert.equal(saved.settings.setupCompleted, true);
  assert.deepEqual(saved.wasteSchedules.map(row => [row.id, row.collectionWeekdays]), [[cans.id, [6]]]);
});
