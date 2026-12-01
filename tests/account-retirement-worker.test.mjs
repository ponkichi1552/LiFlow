import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { startAccountRetirementWorker } from '../server/account-device-api/src/account-retirement-worker.mjs';

test('an empty retirement queue stays idle until a scheduled request becomes due', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100_000 });
  let updateQueue;
  let unsubscribeCount = 0;
  let workCount = 0;
  const query = {
    where(field, operator, value) {
      assert.deepEqual([field, operator, value], ['nextAttemptAt', '>=', 0]);
      return this;
    },
    orderBy(field) { assert.equal(field, 'nextAttemptAt'); return this; },
    limit(count) { assert.equal(count, 1); return this; },
    onSnapshot(update) {
      updateQueue = update;
      return () => { unsubscribeCount++; };
    },
  };
  const firestore = {
    collection(name) { assert.equal(name, 'accountRetirements'); return query; },
  };
  const deletion = {
    async workOnce() {
      workCount++;
      updateQueue({ docs: [] });
    },
  };

  const stop = startAccountRetirementWorker(firestore, deletion, {
    automaticEnabled: false,
    report: assert.fail,
  });
  try {
    updateQueue({ docs: [] });
    t.mock.timers.tick(3_600_000);
    await setImmediate();
    assert.equal(workCount, 0);
    updateQueue({ docs: [{ get: () => 3_701_000 }] });
    t.mock.timers.tick(999);
    await setImmediate();
    assert.equal(workCount, 0);
    t.mock.timers.tick(1);
    await setImmediate();
    assert.equal(workCount, 1);
    t.mock.timers.tick(30_000);
    await setImmediate();
    assert.equal(workCount, 1);
  } finally {
    await stop();
  }
  assert.equal(unsubscribeCount, 1);
});

test('a disconnected retirement listener retries while still processing due work', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100_000 });
  let disconnect;
  let reconnects = 0;
  let workCount = 0;
  const events = [];
  const query = {
    where() { return this; },
    orderBy() { return this; },
    limit() { return this; },
    onSnapshot(_update, onError) {
      disconnect = onError;
      reconnects++;
      return () => {};
    },
  };
  const stop = startAccountRetirementWorker({ collection: () => query }, {
    async workOnce() { workCount++; },
  }, { automaticEnabled: false, report: event => events.push(event) });
  try {
    disconnect();
    t.mock.timers.tick(30_000);
    await setImmediate();
    assert.equal(reconnects, 2);
    assert.equal(workCount, 1);
    assert.deepEqual(events, ['account_retirement_listener_retry_needed']);
  } finally {
    await stop();
  }
  t.mock.timers.tick(900_000);
  assert.equal(workCount, 1);
});
