import { createFirebasePublicRuntime } from './firebase-public-runtime.mjs';
import { createPublicAnalysisDependencies } from './public-analysis.mjs';
import { runAnalysisQueueBatch } from './analysis-queue-worker.mjs';
import { OpenAIResponsesClient } from './openai-responses-client.mjs';
import { hostedAnalysisRouting, validHostedAnalysisTicket } from './analysis-worker-routing.mjs';

const controller = new AbortController();
process.env.NODE_ENV = 'production';
process.once('SIGTERM', () => controller.abort());
process.once('SIGINT', () => controller.abort());

async function main() {
  const provider = process.env.APPLIANCE_CARE_HOSTED_WORKER_PROVIDER;
  const ticket = process.argv[2] ?? process.env['liflow-dispatch-ticket'];
  const hosted = provider !== undefined || ticket !== undefined || process.env.APPLIANCE_CARE_ANALYSIS_ROUTING === hostedAnalysisRouting;
  if (hosted && (process.env.APPLIANCE_CARE_ANALYSIS_ROUTING !== hostedAnalysisRouting
    || !['northflank', 'modal'].includes(provider) || !validHostedAnalysisTicket(ticket))) {
    throw new Error('Hosted worker requires a dispatch ticket and provider');
  }
  const runtime = createFirebasePublicRuntime(process.env, { worker: true });
  if (!runtime.analysisQueueReady || !runtime.entitlements || !new OpenAIResponsesClient().isConfigured) {
    throw new Error('Public AI security is not ready');
  }
  await runtime.store.ready();
  await runtime.entitlements.ready();
  const hostedDispatch = hosted ? await runtime.store.takeHostedAnalysisDispatch(ticket, provider) : undefined;
  if (hosted && !hostedDispatch) return;
  const reviewMode = process.env.APPLIANCE_CARE_REVIEW_ORIGINAL;
  const reviewRegions = reviewMode === 'regions';
  const parallelRows = reviewMode === 'parallel-rows';
  const reviewRows = reviewMode === 'rows' || parallelRows;
  const rereadOriginal = reviewMode === 'two-call';
  try {
    const result = await runAnalysisQueueBatch({ store: runtime.store, authorize: runtime.authorizeQueuedAnalysis,
      createDependencies: (signal, deadline) => createPublicAnalysisDependencies(signal, {
        ...deadline, reviewOriginal: reviewMode === 'true', reviewRegions, reviewRows, parallelRows, rereadOriginal,
        rowReviewModel: process.env.APPLIANCE_CARE_ROW_REVIEW_MODEL?.trim(),
      }), signal: controller.signal, collectReviewLayout: reviewRegions || reviewRows || rereadOriginal, hostedDispatch });
    if (!hosted) await runtime.store.pruneIfDue();
    process.stdout.write(JSON.stringify({ event: 'analysis_worker_batch', ...result }) + '\n');
    if (result.failed) process.exitCode = 1;
  } finally {
    if (hostedDispatch) await runtime.store.finishHostedAnalysisWorker(hostedDispatch);
  }
}

try {
  await main();
} catch {
  process.stderr.write(JSON.stringify({ event: 'analysis_worker_startup_refused' }) + '\n');
  process.exitCode = 1;
}
