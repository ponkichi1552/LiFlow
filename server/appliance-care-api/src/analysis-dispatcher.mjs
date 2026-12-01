import { createFirebasePublicRuntime } from './firebase-public-runtime.mjs';
import { runAnalysisQueueBatch } from './analysis-queue-worker.mjs';
import { createHostedAnalysisProviders, runHostedAnalysisDispatcher } from './analysis-worker-routing.mjs';

const controller = new AbortController();
process.env.NODE_ENV = 'production';
process.once('SIGTERM', () => controller.abort());
process.once('SIGINT', () => controller.abort());

try {
  const providers = createHostedAnalysisProviders(process.env);
  const { store, analysisQueueReady } = createFirebasePublicRuntime(process.env, { dispatcher: true });
  if (!analysisQueueReady) throw new Error('Hosted analysis dispatcher is not configured');
  await store.ready();
  try {
    await runHostedAnalysisDispatcher({ store, ...providers, signal: controller.signal });
  } finally {
    const { failed } = await runAnalysisQueueBatch({ store, settlementOnly: true, limit: 10, signal: controller.signal });
    if (failed) process.exitCode = 1;
    if (!controller.signal.aborted) await store.pruneIfDue();
  }
} catch {
  process.stderr.write(JSON.stringify({ event: 'analysis_dispatcher_failed' }) + '\n');
  process.exitCode = 1;
}
