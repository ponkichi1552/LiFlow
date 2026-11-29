import { createFirebasePublicRuntime } from './firebase-public-runtime.mjs';
import { createPublicAnalysisDependencies } from './public-analysis.mjs';
import { runAnalysisQueueBatch } from './analysis-queue-worker.mjs';
import { OpenAIResponsesClient } from './openai-responses-client.mjs';

// A scheduler must invoke this separate job within the admission deadline. The
// API intentionally does not start it or rely on post-response CPU allocation.
const controller = new AbortController();
process.env.NODE_ENV = 'production';
process.once('SIGTERM', () => controller.abort()); process.once('SIGINT', () => controller.abort());
try {
  const runtime = createFirebasePublicRuntime(process.env, { worker: true });
  if (!runtime.analysisQueueReady || !runtime.entitlements || !new OpenAIResponsesClient().isConfigured) {
    throw new Error('Public AI security is not ready');
  }
  await runtime.store.ready();
  await runtime.entitlements.ready();
  const reviewMode = process.env.APPLIANCE_CARE_REVIEW_ORIGINAL;
  const reviewRegions = reviewMode === 'regions';
  const parallelRows = reviewMode === 'parallel-rows';
  const reviewRows = reviewMode === 'rows' || parallelRows;
  const rereadOriginal = reviewMode === 'two-call';
  const result = await runAnalysisQueueBatch({ store: runtime.store, authorize: runtime.authorizeQueuedAnalysis,
    createDependencies: (signal, deadline) => createPublicAnalysisDependencies(signal, {
      ...deadline, reviewOriginal: reviewMode === 'true', reviewRegions, reviewRows, parallelRows, rereadOriginal,
      rowReviewModel: process.env.APPLIANCE_CARE_ROW_REVIEW_MODEL?.trim(),
    }), signal: controller.signal, collectReviewLayout: reviewRegions || reviewRows || rereadOriginal });
  await runtime.store.pruneIfDue();
  process.stdout.write(JSON.stringify({ event: 'analysis_worker_batch', ...result }) + '\n');
  if (result.failed) process.exitCode = 1;
} catch {
  process.stderr.write(JSON.stringify({ event: 'analysis_worker_startup_refused' }) + '\n');
  process.exitCode = 1;
}
