import { createFirebasePublicRuntime } from './firebase-public-runtime.mjs';

// Run as a scheduled, request-independent job with the same server-only credentials as the API.
// No public retry endpoint, purchase proof or authentication token is emitted.
const dormancy = process.argv[2] === '--check-dormancy';
try {
  if (dormancy && process.env.LIFLOW_BILLING_DORMANCY_CHECKS_ENABLED !== 'true') throw new Error('Dormancy checks are disabled');
  const runtime = createFirebasePublicRuntime();
  if (!runtime.subscriptions) throw new Error('Subscriptions are not configured');
  await runtime.subscriptions.service.ready();
  const result = dormancy ? await runtime.subscriptions.service.refreshDormancyChecks()
    : await runtime.subscriptions.service.retryAcknowledgements();
  const event = dormancy ? 'subscription_dormancy_batch' : 'subscription_acknowledgement_batch';
  process.stdout.write(JSON.stringify({ event, ...result }) + '\n');
  if (result.failed || result.overdue) process.exitCode = 1;
} catch {
  const event = dormancy ? 'subscription_dormancy_worker_failed' : 'subscription_acknowledgement_worker_failed';
  process.stderr.write(JSON.stringify({ event }) + '\n');
  process.exitCode = 1;
}
