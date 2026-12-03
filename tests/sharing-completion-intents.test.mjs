import './helpers/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, seeds, now } from './helpers/sharing-v2-repository-fixture.mjs';
import { createV2PlannerActions } from '../src/features/sharing/v2/actions.ts';
import { createV2GroupController } from '../src/features/sharing/v2/controller.ts';
import { sharedChoreRecordTargets } from '../src/features/planner/shared-chore-record-targets.ts';
import { captureCompletionTarget, completionIntentDigest } from '../src/features/planner/completion-command.ts';
import { sharedDocumentDigest } from '../src/features/sharing/crypto.ts';
import { createDatabase } from './helpers/sqlite.mjs';
import { initializeV2EventStore } from '../src/platform/storage/sharing-v2-events.ts';
import { loadSharedFacts, applyReceivedSharedFacts } from '../src/platform/storage/sharing-ledger.ts';
import { groupId, receiptsFor } from './helpers/sharing-v2-repository-fixture.mjs';
import { deduplicateHistoryOnlyCompletions } from '../src/features/sharing/v2/completion-history.ts';
import { v2CanShowCompletion } from '../src/features/sharing/v2-ui/round-visibility.ts';

const id = 'completion-intent.55a4e011-1dac-4c8d-b817-a67189ae39b1';
const intent = { id, digest: sharedDocumentDigest({ chore: 'floor', completed: true }) };
const ref = { choreId: 'floor', anchorDate: '2026-10-27', ruleVersion: 1, subjectUserId: null };

test('a shared member can record and undo a chore with no schedule using the signed history and normal sync path', async t => {
  const f = await fixture(); const owner = await f.device(); const member = await f.device('member', f.member);
  t.after(() => { owner.connection.close(); member.connection.close(); });
  await owner.repository.commit(seeds());
  let ordinal = 0;
  const options = { makeId: () => `ad-hoc-${++ordinal}`, now, sync: async () => {} };
  const ownerController = createV2GroupController(owner.repository, options);
  const [{ entityId: choreId }] = await ownerController.actions.addChore('アイロンがけ');
  const transfer = async (from, to, offset = 0) => {
    const facts = (await loadSharedFacts(from.database, groupId)).sort((a, b) => a.operation.logicalClock - b.operation.logicalClock).slice(offset);
    await applyReceivedSharedFacts(to.database, groupId, facts, String(offset + facts.length), to.repository.project,
      offset ? String(offset) : null, now().getTime(), to.repository.evidenceForServerReceipts(receiptsFor(facts)));
  };
  const seedCount = (await loadSharedFacts(owner.database, groupId)).length;
  await transfer(owner, owner);
  await transfer(owner, member);
  const controller = createV2GroupController(member.repository, options);
  const range = { from: '2026-10-12', through: '2026-11-10', asOfDate: '2026-10-27' };
  const day = '2026-10-26';
  const read = () => controller.readModel(range, { historyOnlyDate: day });
  const before = await read();
  const row = sharedChoreRecordTargets(before, day).get(choreId);
  assert.equal(row.target.ref.historyOnly, true);
  assert.equal('ruleVersion' in row.target.ref, false);
  assert.equal(row.checked, false);
  assert.equal(sharedChoreRecordTargets(before, day).get('floor').target.ref.historyOnly, undefined);
  const createdAt = now().toISOString(), performedAt = '2026-10-26T12:20:00.000Z';
  const nextIntent = n => ({ id: `completion-intent.55a4e011-1dac-4c8d-b817-a67189ae39b${n}`, digest: intent.digest });
  const [work] = await controller.actions.setHistoryOnlyCompletedIntent(nextIntent(1), row.target.ref, true, { createdAt, performedAt });
  assert.equal(work.payload.completedAt, performedAt);
  assert.equal(work.payload.timeZone, 'Asia/Tokyo');
  assert.equal('scheduledDate' in work.payload, false);
  assert.equal('ruleVersion' in work.payload, false);
  assert.deepEqual(await controller.actions.setHistoryOnlyCompletedIntent(nextIntent(2), row.target.ref, true, { createdAt, performedAt }), []);
  const after = await read();
  assert.deepEqual(after.plan.occurrences, before.plan.occurrences);
  assert.equal(after.plan.history[0].historyOnly, true);
  await transfer(member, owner, seedCount);
  const delivered = await ownerController.readModel(range);
  assert.equal(delivered.quarantinedChanges, 0);
  assert.equal(delivered.plan.history[0].recorderUserId, 'member');
  assert.equal(delivered.plan.history[0].performedTimeConfirmed, true);
  assert.equal(v2CanShowCompletion({ ...after, plan: { ...after.plan, policy: { showCompletionStatus: false } }, viewerUserId: 'someone-else' }, after.plan.history[0]), false);
  assert.equal(deduplicateHistoryOnlyCompletions([after.plan.history[0], { ...after.plan.history[0], operationId: 'concurrent' }]).length, 1);
  const recorded = sharedChoreRecordTargets(after, day).get(choreId);
  assert.equal(recorded.checked, true);
  assert.deepEqual(recorded.target.observedCompletionIds, [work.operationId]);
  assert.equal(sharedChoreRecordTargets(after, range.asOfDate).get(choreId)?.checked, false);
  await controller.actions.setHistoryOnlyCompletedIntent(nextIntent(3), recorded.target.ref, false, { ...recorded.target, createdAt });
  await transfer(member, owner, seedCount + 1);
  assert.equal((await ownerController.readModel(range)).plan.history[0].active, false);
  assert.equal(sharedChoreRecordTargets(await read(), day).get(choreId).checked, false);
  assert.deepEqual((await read()).plan.occurrences, before.plan.occurrences);
  await assert.rejects(controller.actions.setHistoryOnlyCompletedIntent(nextIntent(4), { ...row.target.ref, subjectUserId: 'owner' }, true, { createdAt, performedAt }));
  await assert.rejects(controller.actions.setHistoryOnlyCompletedIntent(nextIntent(5), row.target.ref, true, { createdAt, performedAt: createdAt }));
  await assert.rejects(controller.actions.setHistoryOnlyCompletedIntent(nextIntent(6), { ...row.target.ref, choreId: 'floor', anchorDate: range.asOfDate }, true, { createdAt }));
});

test('old shared epochs still read and retain their original completion contract', async t => {
  const f = await fixture({ schedulerVersion: 'liflow-shared-2-draft-58' }); const h = await f.device(); t.after(() => h.connection.close());
  await h.repository.commit(seeds());
  let ordinal = 0;
  const controller = createV2GroupController(h.repository, { makeId: () => `old-group-${++ordinal}`, now, sync: async () => {} });
  const [{ entityId }] = await controller.actions.addChore('アイロンがけ');
  const model = await controller.readModel({ from: ref.anchorDate, through: ref.anchorDate, asOfDate: ref.anchorDate }, { historyOnlyDate: true });
  assert.equal(sharedChoreRecordTargets(model, ref.anchorDate).has(entityId), false);
  await assert.rejects(controller.actions.setHistoryOnlyCompletedIntent(intent, { historyOnly: true, choreId: entityId, anchorDate: ref.anchorDate,
    subjectUserId: 'owner', expectedTimeZone: 'Asia/Tokyo' }, true, { createdAt: now().toISOString() }));
  assert.equal((await controller.actions.complete(ref)).length, 1);
});

test('the shared recording list can save a past day within a chore window and undo only the chosen report', async () => {
  const f = await fixture(); const h = await f.device(); let ordinal = 0;
  try {
    await h.repository.commit(seeds());
    const controller = createV2GroupController(h.repository, { makeId: () => `record-${++ordinal}`, now, sync: async () => {} });
    const range = { from: '2026-10-10', through: '2026-11-10', asOfDate: '2026-10-27' };
    const day = '2026-10-26';
    const read = () => controller.readModel(range);
    const available = sharedChoreRecordTargets(await read(), day).get('floor');
    assert.equal(available.checked, false);
    assert.equal(available.target.ref.anchorDate, '2026-10-27');
    const performedAt = '2026-10-26T12:20:00.000Z';
    const target = captureCompletionTarget({ ...available.target, performedAt });
    assert.equal(target.performedAt, performedAt);
    const local = { ...intent, key: available.key, target, completed: true, createdAt: now().toISOString() };
    const saved = await controller.actions.setCompletedIntent({ id, digest: completionIntentDigest('record', local) },
      target.ref, true, { ...target, createdAt: local.createdAt });
    assert.equal(saved[0].payload.completedAt, performedAt);
    assert.equal(saved[0].payload.completionNote, 'alreadyDone');
    const recorded = sharedChoreRecordTargets(await read(), day).get('floor');
    assert.equal(recorded.checked, true);
    assert.deepEqual(recorded.target.observedCompletionIds, [saved[0].operationId]);
    assert.equal(sharedChoreRecordTargets(await read(), range.asOfDate).get('floor')?.checked ?? false, false);
    await controller.actions.setCompletedIntent({ id: 'completion-intent.55a4e011-1dac-4c8d-b817-a67189ae39b2', digest: intent.digest },
      recorded.target.ref, false, { ...recorded.target, createdAt: local.createdAt });
    assert.equal(sharedChoreRecordTargets(await read(), day).get('floor')?.checked, false);
    await assert.rejects(async () => controller.actions.setCompletedIntent({ id: 'completion-intent.55a4e011-1dac-4c8d-b817-a67189ae39b3', digest: intent.digest },
      target.ref, true, { ...target, performedAt: '2026-10-27T02:00:00.000Z', createdAt: local.createdAt }), /完了操作/);
  } finally { h.connection.close(); }
});

test('local shared mutation receipts preserve legacy completion identities during the transactional table upgrade', async () => {
  const h = createDatabase();
  try {
    h.connection.exec('CREATE TABLE sharing_v2_completion_intents(intent_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,device_id TEXT NOT NULL,target_digest TEXT NOT NULL)');
    h.connection.prepare('INSERT INTO sharing_v2_completion_intents VALUES(?,?,?,?)').run(id, 'owner', 'device', intent.digest);
    await initializeV2EventStore(h.database, { userId: 'owner', groupId: 'group', householdId: 'shared' });
    assert.deepEqual({ ...h.connection.prepare('SELECT * FROM sharing_v2_mutation_intents').get() },
      { intent_id: id, user_id: 'owner', device_id: 'device', target_digest: intent.digest });
    assert.equal(h.connection.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sharing_v2_completion_intents'").get(), undefined);
    await initializeV2EventStore(h.database, { userId: 'owner', groupId: 'group', householdId: 'shared' });
    assert.equal(h.connection.prepare('SELECT count(*) AS n FROM sharing_v2_mutation_intents').get().n, 1);
  } finally { h.connection.close(); }
});

test('a shared completion intent commits its receipt, signature and Outbox atomically and never repeats after restart or a later undo', async () => {
  const f = await fixture(); const h = await f.device(); let ordinal = 0;
  try {
    await h.repository.commit(seeds());
    const queued = createV2PlannerActions({ ...h.repository, commitCurrent: build => h.repository.commitCompletionIntent(intent, build) },
      { makeId: () => `queued-${++ordinal}`, now });
    const completed = await queued.complete(ref); assert.equal(completed.length, 1);
    assert.equal(h.connection.prepare('SELECT count(*) AS n FROM sharing_v2_mutation_intents').get().n, 1);
    const before = h.connection.prepare('SELECT count(*) AS n FROM sharing_outbox').get().n;
    assert.deepEqual(await queued.complete(ref), []); assert.equal(h.connection.prepare('SELECT count(*) AS n FROM sharing_outbox').get().n, before);
    const ordinary = createV2PlannerActions(h.repository, { makeId: () => `ordinary-${++ordinal}`, now });
    await ordinary.undo(completed[0].operationId);
    assert.deepEqual(await queued.complete(ref), [], 'a delayed acknowledgement cannot re-complete a later undone chore');
    assert.equal((await h.repository.readState()).replica.operations.filter(op => op.operationType === 'complete').length, 1);
    h.stopWrites();
    await assert.rejects(queued.complete(ref), /account changed/, 'a stored intent receipt never authorizes a removed or different account');
  } finally { h.connection.close(); }
});

test('a shared completion intent rejects a changed target or device instead of accepting an unrelated receipt', async () => {
  const f = await fixture(); const h = await f.device();
  try {
    await h.repository.commit(seeds()); await h.repository.commitCompletionIntent(intent, async () => []);
    await assert.rejects(h.repository.commitCompletionIntent({ ...intent, digest: 'f'.repeat(64) }, async () => []), /一致しません/);
    h.connection.prepare('UPDATE sharing_v2_mutation_intents SET device_id=?').run('other-device');
    await assert.rejects(h.repository.commitCompletionIntent(intent, async () => []), /一致しません/);
  } finally { h.connection.close(); }
});

test('a shared completion intent rolls back its marker and Outbox when authority or business validation rejects the change', async () => {
  const f = await fixture(); const h = await f.device();
  try {
    await h.repository.commit(seeds());
    const before = h.state();
    const outbox = h.connection.prepare('SELECT count(*) AS n FROM sharing_outbox').get().n;
    await assert.rejects(h.repository.commitCompletionIntent(intent, async () => [{ operationId: 'bad-completion', entityType: 'completion', entityId: 'unknown', operationType: 'complete',
      payload: { choreId: 'missing', anchorDate: '2026-10-27', subjectUserId: null, ruleVersion: 1, completedAt: now().toISOString(), completedByMemberId: 'other', originalAssigneeIds: [], outcome: 'completed' } }]));
    assert.equal(h.connection.prepare('SELECT count(*) AS n FROM sharing_v2_mutation_intents').get().n, 0);
    assert.equal(h.connection.prepare('SELECT count(*) AS n FROM sharing_outbox').get().n, outbox); assert.deepEqual(h.state(), before);
    await assert.rejects(h.repository.commitCompletionIntent(intent, async () => [{ operationId: 'wrong-command', entityType: 'chore', entityId: 'floor', operationType: 'patch', payload: { name: 'changed' } }]), /別の設定/);
    assert.equal(h.connection.prepare('SELECT count(*) AS n FROM sharing_v2_mutation_intents').get().n, 0);
  } finally { h.connection.close(); }
});
