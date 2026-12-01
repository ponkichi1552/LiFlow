const retryInterval = 15_000;
const reviewInterval = 60_000;
const receiptCleanupInterval = 6 * 60 * 60_000;

/** Keep the retirement queue dormant until Firestore reports a candidate or a deadline. */
export function startAccountRetirementWorker(firestore, deletion, { automaticEnabled, report }) {
  let stopped = false;
  let nextAttemptAt;
  let retryAt = 0;
  let queueTimer;
  let unsubscribe;
  let reconnectTimer;
  let listenerFailures = 0;
  let activeWork;
  let activeReview;

  function scheduleQueue() {
    clearTimeout(queueTimer);
    if (stopped || activeWork || !Number.isSafeInteger(nextAttemptAt)) return;
    const delay = Math.max(0, Math.max(nextAttemptAt, retryAt) - Date.now());
    queueTimer = setTimeout(() => {
      if (Date.now() >= Math.max(nextAttemptAt, retryAt)) runWork();
      else scheduleQueue();
    }, Math.min(delay, 2_147_483_647));
  }

  function runWork() {
    if (stopped || activeWork) return;
    activeWork = Promise.resolve().then(() => deletion.workOnce()).catch(() => {
      report('account_retirement_retry_needed');
    }).finally(() => {
      retryAt = Date.now() + retryInterval;
      activeWork = undefined;
      scheduleQueue();
    });
  }

  const firstRetirement = firestore.collection('accountRetirements').where('nextAttemptAt', '>=', 0)
    .orderBy('nextAttemptAt').limit(1);
  function connect() {
    unsubscribe = firstRetirement.onSnapshot(snapshot => {
      if (stopped) return;
      listenerFailures = 0;
      nextAttemptAt = snapshot.docs[0]?.get('nextAttemptAt');
      scheduleQueue();
    }, () => {
      if (stopped) return;
      unsubscribe?.();
      report('account_retirement_listener_retry_needed');
      const delay = Math.min(300_000, 30_000 * 2 ** Math.min(listenerFailures++, 4));
      reconnectTimer = setTimeout(connect, delay);
      // Keep processing due work during a stream outage. The transaction still checks its lease.
      nextAttemptAt = Date.now() + delay;
      scheduleQueue();
    });
  }

  connect();
  const cleanupTimer = setInterval(runWork, receiptCleanupInterval);
  const reviewTimer = automaticEnabled ? setInterval(() => {
    if (activeReview) return;
    activeReview = Promise.resolve().then(() => deletion.nominateAutomatic()).catch(() => {
      report('account_retirement_review_retry_needed');
    }).finally(() => { activeReview = undefined; });
  }, reviewInterval) : undefined;

  return async () => {
    stopped = true;
    unsubscribe?.();
    clearTimeout(queueTimer);
    clearTimeout(reconnectTimer);
    clearInterval(cleanupTimer);
    clearInterval(reviewTimer);
    await Promise.all([activeWork, activeReview]);
  };
}
