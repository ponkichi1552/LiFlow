import { analyzeUploadedManual, inspectUploadedManual } from './uploaded-manual.mjs';
import { persistAnalysisResult, retryAnalysisWrite } from './persist-result.mjs';
import { PublicApiError } from './public-access.mjs';
import { manualPreflightErrorCodes } from './manual-upload-server.mjs';

const failed = { status: 'error', code: 'ANALYSIS_FAILED', message: '解析を完了できませんでした。受付状況から結果を確認してください。' };
const report = value => process.stderr.write(JSON.stringify(value) + '\n');

export class QueuedAnalysisAuthorizationError extends Error {}

async function authorizeClaim(authorize, claim) {
  try {
    await authorize(claim.owner, claim.authTimeMs);
    return null;
  } catch (error) {
    if (!(error instanceof QueuedAnalysisAuthorizationError)) throw error;
    return { status: 'error', code: 'AUTHENTICATION_REQUIRED', message: '認証を更新して、もう一度お試しください。' };
  }
}

/** Run as a scheduled job, never as unawaited work after an HTTP response.
 * Claiming is at-most-once for paid execution. Only durable result settlement
 * can be retried/taken over. No user text or upstream error is ever logged.
 */
export async function runAnalysisQueueBatch({ store, createDependencies, authorize, analyze = analyzeUploadedManual, limit = 3,
  now = Date.now, monitor = report, signal, collectReviewLayout = false, checkpoint = async () => {}, hostedDispatch, settlementOnly = false }) {
  if (!settlementOnly && typeof authorize !== 'function') throw new Error('Worker authorization is required');
  let heartbeat;
  if (!hostedDispatch && !settlementOnly) {
    await store.heartbeatAnalysisWorker();
    heartbeat = setInterval(() => { void store.heartbeatAnalysisWorker().catch(() => {
      monitor({ event: 'analysis_worker_persistence_failed', stage: 'heartbeat' });
    }); }, 30_000);
    heartbeat.unref();
  }
  try {
    const ids = hostedDispatch ? [hostedDispatch.jobId] : await store.listAnalysisWork(limit, { settlementOnly });
    const outcomes = await Promise.all(ids.map(async jobId => {
      let phase = 'claim';
      let timeout;
      let renewal;
      let abort;
      let request;
      let intervalTextByPage;
      let reviewLayout;
      try {
        if (signal?.aborted) return 'deferred';
        const claim = await store.claimAnalysis(jobId, { settlementOnly, hostedDispatch });
        if (!claim) return 'deferred';
        const { admission } = claim;
        let removingInput;
        const discardInput = () => removingInput ??= store.discardAnalysisInput(claim).catch(() => {
          removingInput = undefined;
          monitor({ event: 'analysis_worker_persistence_failed', jobId, stage: 'discardInput' });
        });
        let result = claim.result;
        if (!result) {
          let preparing = true;
          let renewing = false;
          renewal = setInterval(() => {
            if (!preparing || renewing || signal?.aborted) return;
            renewing = true;
            void store.renewAnalysisPreparation(admission).then(current => { preparing = current; }).catch(() => {
              monitor({ event: 'analysis_worker_persistence_failed', jobId, stage: 'prepare' });
            }).finally(() => { renewing = false; });
          }, 10_000);
          renewal.unref();
          const encrypted = claim.inputManifest?.version === 3;
          phase = 'claimed';
          await checkpoint(phase, jobId);
          phase = 'authorization';
          result = await authorizeClaim(authorize, claim);
          const checkedAt = now();
          if (signal?.aborted || !preparing || checkedAt >= admission.deadlineAt) return 'deferred';
          if (!result) try {
            phase = 'input';
            request = await store.readAnalysisInput(claim);
            if (encrypted) {
              // Northflank's free jobs have a fraction of a CPU. Give the already admitted
              // inspection more time without extending the job or the public upload deadline.
              const inspectionTimeoutMs = hostedDispatch?.provider === 'northflank'
                ? Math.max(1, Math.min(30_000, admission.deadlineAt - now())) : undefined;
              const manual = await inspectUploadedManual(request.manual.bytes, { waitForSlot: true,
                verifiedReference: request.manual.reference, collectIntervalText: true, collectReviewLayout, inspectionTimeoutMs });
              request.manual.pages = manual.pages;
              intervalTextByPage = manual.intervalTextByPage;
              if (collectReviewLayout) reviewLayout = manual.layout ?? [];
            }
          } catch (error) {
            if (!encrypted || !(error instanceof PublicApiError) || !manualPreflightErrorCodes.includes(error.code)) throw error;
            result = { status: 'error', code: error.code, message: error.message };
          }
          if (signal?.aborted || !preparing || now() >= admission.deadlineAt) return 'deferred';
          if (!result && now() - checkedAt >= 30_000) {
            phase = 'authorization';
            result = await authorizeClaim(authorize, claim);
          }
          const beforeStart = !!result;
          if (!beforeStart) {
            if (signal?.aborted || !preparing) return 'deferred';
            const controller = new AbortController(); abort = () => controller.abort();
            signal?.addEventListener('abort', abort, { once: true });
            timeout = setTimeout(abort, Math.max(1, admission.deadlineAt - now())); timeout.unref();
            let progress = Promise.resolve();
            phase = 'start';
            if (!await store.startAnalysis(admission)) return 'deferred';
            preparing = false;
            clearInterval(renewal);
            phase = 'analysisStarted';
            await checkpoint(phase, jobId);
            phase = 'analysis';
            try { result = await analyze(request, createDependencies(controller.signal, { deadlineAt: admission.deadlineAt, now,
              ...(claim.inputObject ? { onInputAccepted: () => { void discardInput(); } } : {}) }), stage => {
              progress = progress.then(() => phase === 'analysis' ? store.progress(admission, stage) : undefined).catch(() => {
                monitor({ event: 'analysis_worker_persistence_failed', jobId, stage: 'progress' });
              });
            }, { releaseInput: true, intervalTextByPage, reviewLayout }); } catch { result = failed; }
            phase = 'providerReturned';
            await checkpoint(phase, jobId);
          }
          phase = 'resultStaging';
          if (!await retryAnalysisWrite(() => store.stageAnalysisResult(admission, result, { beforeStart }), admission.deadlineAt, now)) {
            throw new Error('Analysis settlement rejected');
          }
          phase = 'resultStaged';
          await checkpoint(phase, jobId);
        }
        if (claim.inputObject) await discardInput();
        phase = 'settlement';
        await persistAnalysisResult(store, admission, result);
        return 'settled';
      } catch {
        monitor({ event: 'analysis_worker_failed', jobId, stage: phase });
        return 'failed';
      } finally {
        request?.manual.bytes?.fill(0);
        clearInterval(renewal);
        clearTimeout(timeout);
        if (abort) signal?.removeEventListener('abort', abort);
      }
    }));
    return { attempted: outcomes.length, settled: outcomes.filter(value => value === 'settled').length,
      failed: outcomes.filter(value => value === 'failed').length, deferred: outcomes.filter(value => value === 'deferred').length };
  } finally { clearInterval(heartbeat); }
}
