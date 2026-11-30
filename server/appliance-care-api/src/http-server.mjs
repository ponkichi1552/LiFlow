import { createServer } from 'node:http';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { analyzeApplianceCare, validateApplianceCareRequest } from './service.mjs';
import { analysisRequestKey, createAnalysisRunner } from './analysis-runner.mjs';
import { analyzeUploadedManual, decodeUploadedManual, inspectUploadedManual, MAX_MANUAL_BYTES } from './uploaded-manual.mjs';
import { PublicApiError, publicJobId } from './public-access.mjs';
import { SubscriptionError } from './subscription-service.mjs';
import { createFixedWindowRateLimit } from './rate-limit.mjs';
import { MANUAL_UPLOAD_CONTENT_TYPE, MAX_MANUAL_UPLOAD_BYTES } from './manual-upload-contract.mjs';
import { readManualUploadEnvelope, unavailableManualUpload } from './manual-upload-server.mjs';
import { validAnalysisDelivery } from './analysis-delivery-contract.mjs';

const MAX_BODY_BYTES = 8 * 1024;
const JOB_RETENTION_MS = 10 * 60_000;
const MAX_JOBS = 100;
const STATUS_BY_ERROR = {
  INVALID_REQUEST: 400,
  SEARCH_FAILED: 502,
  MANUAL_NOT_FOUND: 422,
  MANUAL_FETCH_FAILED: 502,
  AI_ANALYSIS_FAILED: 502,
  INVALID_AI_OUTPUT: 502,
  PRODUCT_NOT_FOUND: 404,
  ANALYSIS_FAILED: 502,
  TEMPORARY_NETWORK_ERROR: 503,
  RATE_LIMITED: 429,
};

export function createApplianceCareHttpServer({ dependencies, aiConfigured = true, allowedOrigins = [], analysisLimits = {},
  publicAccess, subscriptionAccess = publicAccess?.subscriptions, billingOnly = false, manualUploadsOnly = Boolean(publicAccess),
  trustLocalProxy = false }) {
  const production = process.env.NODE_ENV?.trim().toLowerCase() === 'production';
  const encryptedOnly = Boolean(publicAccess && (production || publicAccess.uploadKeyIds !== undefined));
  const uploadKeyIds = new Set(publicAccess?.uploadKeyIds);
  if (billingOnly && !subscriptionAccess?.service) throw new Error('Billing-only mode requires verified subscription services');
  if (publicAccess && !manualUploadsOnly) throw new Error('Public AI requires uploaded manuals');
  if (publicAccess && !billingOnly && !['heartbeatAnalysisWorker', 'claimAnalysis', 'startAnalysis', 'readAnalysisInput', 'stageAnalysisResult'].every(key => typeof publicAccess.store?.[key] === 'function')) {
    throw new Error('Public AI requires durable worker storage');
  }
  if (production && publicAccess?.mode !== 'firebase-firestore') {
    const error = new Error('Public user authentication and distributed usage limits are required before production deployment.');
    error.code = 'DEVELOPMENT_API_ONLY';
    throw error;
  }
  if (production && !publicAccess?.securityReady && !billingOnly) {
    const error = new Error('Verified native app, device continuity and reinstall protection are required for paid AI.');
    error.code = 'DEVICE_SECURITY_NOT_CONFIGURED'; throw error;
  }
  if (production && !subscriptionAccess?.service) {
    const error = new Error('Verified subscriptions are required before public deployment');
    error.code = 'SUBSCRIPTIONS_NOT_CONFIGURED'; throw error;
  }
  const allowAddress = createFixedWindowRateLimit({ limit: 20 });
  const allowPublicAddress = createFixedWindowRateLimit({ limit: 300 });
  const allowPublicUser = createFixedWindowRateLimit({ limit: 90 });
  const jobsById = new Map();
  const jobsByRequest = new Map();
  const analyze = manualUploadsOnly ? analyzeUploadedManual : analyzeApplianceCare;
  const runner = createAnalysisRunner({ dependencies, analyze, ...analysisLimits });
  return createServer({ requestTimeout: 30_000, headersTimeout: 15_000 }, (request, response) => {
    return handle(request, response).catch(error => {
      if (response.destroyed || response.writableEnded) return;
      if (response.headersSent) { response.destroy(); return; }
      const expected = error instanceof PublicApiError || error instanceof SubscriptionError;
      if (expected && error.status === 401) response.setHeader('www-authenticate', 'Bearer');
      if (expected && error.code === 'DEVICE_VERIFICATION_TEMPORARY') {
        response.setHeader('retry-after', String(Math.max(1, Math.ceil((Date.parse(error.details.retryAt) - Date.now()) / 1000))));
      }
      rejectRequest(request, response, expected ? error.status : 503, { status: 'error',
        code: expected ? error.code : 'TEMPORARY_NETWORK_ERROR',
        message: expected ? error.message : '家電AIの受付を確認できませんでした。時間をおいてお試しください。',
        ...(expected ? error.details : {}) });
    });
  });
  async function handle(request, response) {
    setSecurityHeaders(response);
    const origin = request.headers.origin;
    const allowedOrigin = allowedOrigins.find(value => value === origin);
    if (origin && !allowedOrigin) {
      rejectRequest(request, response, 403, { error: { code: 'ORIGIN_NOT_ALLOWED', message: 'この接続元は許可されていません。' } });
      return;
    }
    if (allowedOrigin) response.setHeader('access-control-allow-origin', allowedOrigin);

    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': publicAccess ? 'content-type, authorization, x-idempotency-key, x-liflow-device-grant' : 'content-type',
        'access-control-max-age': '600',
      });
      response.end();
      return;
    }

    let url;
    try {
      url = new URL(request.url ?? '/', 'http://localhost');
    } catch {
      sendJson(response, 400, { status: 'error', code: 'INVALID_REQUEST', message: 'リクエストURLを確認してください。' });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/health') {
      sendJson(response, 200, publicAccess ? { status: 'ok' } : { status: 'ok', aiConfigured });
      return;
    }
    if (url.pathname.startsWith('/v1/weather/')) {
      sendJson(response, 404, { code: 'not_found' });
      return;
    }
    const remoteAddress = request.socket.remoteAddress ?? 'unknown';
    const forwardedAddress = request.headers['x-forwarded-for'];
    // This mode is only for a local reverse proxy that replaces the address sent by the client.
    const requesterAddress = trustLocalProxy && ['127.0.0.1', '::1'].includes(remoteAddress)
      && typeof forwardedAddress === 'string' && isIP(forwardedAddress) ? forwardedAddress : remoteAddress;
    if (publicAccess && !allowPublicAddress(requesterAddress)) {
      throw new PublicApiError(429, 'RATE_LIMITED', 'リクエストが多すぎます。少し待って再試行してください。');
    }
    if (subscriptionAccess && await subscriptionAccess.handle(request, response, url)) return;
    if (publicAccess && request.method === 'POST' && ['/api/appliance-care/device/challenge', '/api/appliance-care/device/grant'].includes(url.pathname)) {
      if (billingOnly || !publicAccess.nativeDevice) throw new PublicApiError(503, 'DEVICE_VERIFICATION_UNAVAILABLE', '家電AIは準備中です。');
      const identity = await publicAccess.authenticateIdentity(request);
      if (!allowPublicUser(identity.uid)) throw new PublicApiError(429, 'RATE_LIMITED', '少し待って再試行してください。');
      if (subscriptionAccess) await subscriptionAccess.service.assertActive(identity.uid);
      let body;
      try { body = await readJsonBody(request, url.pathname.endsWith('/grant') ? 48 * 1024 : 1024); }
      catch { throw new PublicApiError(400, 'INVALID_REQUEST', '端末の確認情報を確認できません。'); }
      const result = url.pathname.endsWith('/grant') ? await publicAccess.nativeDevice.grant(identity, body) : await publicAccess.nativeDevice.challenge(identity, body);
      sendJson(response, 200, result); return;
    }
    const isAnalyzeRequest = request.method === 'POST' && url.pathname === '/api/appliance-care/analyze';
    const isJobRequest = request.method === 'POST' && url.pathname === '/api/appliance-care/jobs';
    const jobStatusMatch = request.method === 'GET'
      ? url.pathname.match(/^\/api\/appliance-care\/jobs\/([0-9a-f-]{36}|[0-9a-f]{64})$/iu) : null;
    const isUsage = publicAccess && request.method === 'GET' && url.pathname === '/api/appliance-care/usage';
    const isAdmission = publicAccess && request.method === 'GET' && url.pathname === '/api/appliance-care/jobs/admission';
    const receiptMatch = request.method === 'POST' && url.pathname.match(/^\/api\/appliance-care\/jobs\/([a-f0-9]{64})\/receipt$/u);
    if (publicAccess && receiptMatch) {
      // A deletion receipt is not a new paid analysis. An expired subscription must not retain its old result.
      const identity = await publicAccess.authenticateIdentity(request);
      if (!allowPublicUser(identity.uid)) throw new PublicApiError(429, 'RATE_LIMITED', '少し待って再試行してください。');
      let body;
      try { body = await readJsonBody(request, 1024); }
      catch { throw new PublicApiError(400, 'INVALID_REQUEST', '解析結果の受領情報を確認してください。'); }
      if (!validAnalysisDelivery(body)) throw new PublicApiError(400, 'INVALID_REQUEST', '解析結果の受領情報を確認してください。');
      const removed = await publicAccess.store.acknowledgeResult(identity, receiptMatch[1], body);
      sendJson(response, removed ? 200 : 404, { acknowledged: removed }); return;
    }
    if (!isAnalyzeRequest && !isJobRequest && !jobStatusMatch && !isUsage && !isAdmission) {
      rejectRequest(request, response, 404, { error: { code: 'NOT_FOUND', message: 'API endpointが見つかりません。' } });
      return;
    }
    if (billingOnly) {
      sendJson(response, 503, { status: 'error', code: 'DEVICE_VERIFICATION_UNAVAILABLE', message: '家電AIは安全な端末確認の準備中です。購入・復元は利用できます。' });
      return;
    }
    const principal = publicAccess ? await publicAccess.authenticate(request) : null;
    if (principal && !allowPublicUser(principal.uid)) {
      throw new PublicApiError(429, 'RATE_LIMITED', 'リクエストが多すぎます。少し待って再試行してください。');
    }
    if (principal && subscriptionAccess && publicAccess.subscriptions !== subscriptionAccess) await subscriptionAccess.service.assertActive(principal.uid);
    if (isUsage) {
      sendJson(response, 200, { usage: await publicAccess.store.usage(principal) }); return;
    }
    if (isAdmission) {
      const admission = await publicAccess.store.lookupAdmission(principal, request.headers['x-idempotency-key']);
      sendJson(response, admission ? 200 : 404, admission ?? {
        status: 'error', code: 'ADMISSION_NOT_FOUND', message: 'この受付IDで受け付けた解析はありません。',
      });
      return;
    }
    if (jobStatusMatch) {
      if (publicAccess) {
        const job = await publicAccess.store.read(principal, jobStatusMatch[1]);
        sendJson(response, job ? 200 : 404, job ?? { status: 'error', code: 'JOB_NOT_FOUND', message: 'この解析結果を確認できません。もう一度検索してください。' });
        return;
      }
      pruneJobs(jobsById);
      const job = jobsById.get(jobStatusMatch[1]);
      if (!job) {
        sendJson(response, 404, { status: 'error', code: 'TEMPORARY_NETWORK_ERROR', message: '解析状況を確認できません。もう一度検索してください。' });
        return;
      }
      sendJson(response, 200, {
        stage: job.stage,
        done: job.done,
        ...(!job.done ? { pollAfterMs: 2000 } : {}),
        ...(job.done && job.result ? { result: job.result } : {}),
      });
      return;
    }
    if (publicAccess && isAnalyzeRequest) {
      sendJson(response, 405, { status: 'error', code: 'INVALID_REQUEST', message: '家電AIは解析ジョブとして開始してください。' });
      return;
    }
    // Cheap identity validation precedes either upload format.
    if (publicAccess) publicJobId(principal, request.headers['x-idempotency-key']);
    if (!allowAddress(requesterAddress)) {
      rejectRequest(request, response, 429, { status: 'error', code: 'RATE_LIMITED', message: '短時間のリクエスト上限に達しました。少し待って再試行してください。' });
      return;
    }
    const contentType = request.headers['content-type'] ?? '';
    if (encryptedOnly) {
      if (!aiConfigured || !uploadKeyIds.size) throw unavailableManualUpload();
      if (contentType.trim().toLowerCase() !== MANUAL_UPLOAD_CONTENT_TYPE) {
        rejectRequest(request, response, 415, { status: 'error', code: 'ANALYSIS_INPUT_SECURITY_UNAVAILABLE',
          message: '安全に説明書を送信するにはLiFlowを更新してください。' });
        return;
      }
      let encryptedInput;
      try {
        if (Number(request.headers['content-length']) > MAX_MANUAL_UPLOAD_BYTES) {
          throw Object.assign(new Error('Request body too large'), { code: 'BODY_TOO_LARGE' });
        }
        encryptedInput = await readBody(request, MAX_MANUAL_UPLOAD_BYTES);
      } catch (error) {
        const tooLarge = error?.code === 'BODY_TOO_LARGE';
        rejectRequest(request, response, tooLarge ? 413 : 400, { status: 'error', code: 'INVALID_MANUAL',
          message: tooLarge ? 'PDFは6MiB以内で選んでください。' : '説明書PDFの送信を確認できませんでした。' });
        return;
      }
      const { keyId, requestKey, forceReanalysis } = readManualUploadEnvelope(encryptedInput);
      if (!uploadKeyIds.has(keyId)) throw unavailableManualUpload();
      const admission = await publicAccess.store.admit({ principal, requestKey, forceReanalysis,
        idempotencyKey: request.headers['x-idempotency-key'], encryptedInput });
      sendJson(response, 202, { jobId: admission.jobId, usage: admission.usage });
      return;
    }
    if (!/^application\/json(?:\s*;|$)/iu.test(contentType.trim())) {
      rejectRequest(request, response, 415, { status: 'error', code: 'INVALID_REQUEST', message: 'Content-Typeはapplication/jsonにしてください。' });
      return;
    }

    let body;
    try {
      body = await readJsonBody(request, manualUploadsOnly ? Math.ceil(MAX_MANUAL_BYTES / 3) * 4 + 4096 : MAX_BODY_BYTES);
    } catch (error) {
      const tooLarge = error?.code === 'BODY_TOO_LARGE';
      rejectRequest(request, response, tooLarge ? 413 : 400, {
        status: 'error',
        code: 'INVALID_REQUEST',
        message: tooLarge ? 'リクエストが大きすぎます。' : 'JSON形式のリクエストを送ってください。',
      });
      return;
    }
    if (!validateApplianceCareRequest(body) || (body.identifyFromManual === true && !manualUploadsOnly)) {
      sendJson(response, 400, { status: 'error', code: 'INVALID_REQUEST', message: body?.identifyFromManual ? '取扱説明書PDFを確認してください。' : 'メーカー名・製品名・型番を確認してください。' });
      return;
    }
    if (!aiConfigured) {
      sendJson(response, 503, { status: 'error', code: 'ANALYSIS_FAILED', message: 'AI解析サーバーが設定されていません。管理者に確認してください。' });
      return;
    }

    let manual;
    if (manualUploadsOnly) {
      manual = decodeUploadedManual(body.manual);
      manual.pages = await inspectUploadedManual(manual.bytes);
    }
    const analysisRequest = {
      ...(body.identifyFromManual === true ? { identifyFromManual: true } : {}),
      ...Object.fromEntries(['manufacturer', 'productName', 'modelNumber'].filter(field => typeof body[field] === 'string').map(field => [field, body[field].trim()])),
      ...(typeof body.category === 'string' ? { category: body.category.trim() } : {}),
      ...(manual ? { manual } : {}),
    };
    if (publicAccess) {
      const admission = await publicAccess.store.admit({ principal, requestKey: analysisRequestKey(analysisRequest),
        forceReanalysis: body.forceReanalysis === true, idempotencyKey: request.headers['x-idempotency-key'], analysisRequest });
      sendJson(response, 202, { jobId: admission.jobId, usage: admission.usage }); return;
    }
    if (isJobRequest) {
      pruneJobs(jobsById);
      const key = analysisRequestKey(analysisRequest);
      const existingId = jobsByRequest.get(key);
      const existingJob = existingId ? jobsById.get(existingId) : undefined;
      if (existingJob && (!existingJob.done || (body.forceReanalysis !== true && existingJob.result?.status === 'verified'))) {
        sendJson(response, 202, { jobId: existingId });
        return;
      }
      if (jobsById.size >= MAX_JOBS) {
        sendJson(response, 429, { status: 'error', code: 'RATE_LIMITED', message: '解析状況の保存上限に達しました。しばらく待って再試行してください。' });
        return;
      }
      const jobId = randomUUID();
      const job = { stage: 'product_verification', done: false, result: undefined, expiresAt: Date.now() + JOB_RETENTION_MS };
      jobsById.set(jobId, job);
      jobsByRequest.set(key, jobId);
      for (const [requestKey, id] of jobsByRequest) { if (!jobsById.has(id)) jobsByRequest.delete(requestKey); }
      void runner.run(analysisRequest, (stage) => { job.stage = stage; }, { bypassCache: body.forceReanalysis === true })
        .then((result) => {
          job.result = result;
          job.done = true;
          job.expiresAt = Date.now() + JOB_RETENTION_MS;
        })
        .catch(() => {
          job.result = { status: 'error', code: 'ANALYSIS_FAILED', message: '解析を完了できませんでした。時間をおいて再試行してください。' };
          job.done = true;
          job.expiresAt = Date.now() + JOB_RETENTION_MS;
        });
      sendJson(response, 202, { jobId });
      return;
    }

    try {
      const result = await runner.run(analysisRequest, undefined, { bypassCache: body.forceReanalysis === true });
      const status = result.status === 'error' ? (STATUS_BY_ERROR[result.code] ?? 502) : 200;
      sendJson(response, status, result);
    } catch {
      sendJson(response, 502, { status: 'error', code: 'ANALYSIS_FAILED', message: '解析を完了できませんでした。時間をおいて再試行してください。' });
    }
  }
}

function pruneJobs(jobsById, now = Date.now()) {
  for (const [id, job] of jobsById) {
    if (job.done && job.expiresAt <= now) jobsById.delete(id);
  }
}

export function startApplianceCareHttpServer({
  dependencies,
  aiConfigured = true,
  host = process.env.HOST ?? '127.0.0.1',
  port = Number(process.env.PORT ?? 8787),
  allowedOrigins = (process.env.APPLIANCE_CARE_ALLOWED_ORIGINS ?? 'http://localhost:8081,http://127.0.0.1:8081,http://localhost:19006')
    .split(',').map((origin) => origin.trim()).filter(Boolean),
  analysisLimits = {
    maxConcurrent: serverLimit(process.env.APPLIANCE_CARE_MAX_CONCURRENT, 3, 10),
    maxPerHour: serverLimit(process.env.APPLIANCE_CARE_MAX_PER_HOUR, 20, 1000),
  },
  publicAccess,
  billingOnly = false,
  manualUploadsOnly,
  trustLocalProxy = process.env.APPLIANCE_CARE_TRUST_LOCAL_PROXY === 'true',
} = {}) {
  if (trustLocalProxy && (!publicAccess || !['127.0.0.1', '::1'].includes(host))) {
    throw new Error('A trusted local proxy requires a public-mode API bound to a loopback address.');
  }
  if (!publicAccess && !['127.0.0.1', '::1', 'localhost'].includes(host)) {
    const error = new Error('Unauthenticated development APIs must bind to loopback only.');
    error.code = 'DEVELOPMENT_API_LOCALHOST_ONLY'; throw error;
  }
  const server = createApplianceCareHttpServer({ dependencies, aiConfigured, allowedOrigins, analysisLimits,
    publicAccess, billingOnly, manualUploadsOnly, trustLocalProxy });
  server.listen(port, host);
  return server;
}

async function readJsonBody(request, maxBytes = MAX_BODY_BYTES) {
  return JSON.parse((await readBody(request, maxBytes)).toString('utf8'));
}

function readBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    let tooLarge = false;
    request.on('data', (chunk) => {
      length += chunk.length;
      if (length > maxBytes) {
        if (tooLarge) return;
        tooLarge = true;
        chunks.length = 0;
        request.pause();
        const error = new Error('Request body too large');
        error.code = 'BODY_TOO_LARGE';
        reject(error);
      } else if (!tooLarge) {
        chunks.push(chunk);
      }
    });
    request.on('end', () => {
      if (tooLarge) {
        return;
      }
      resolve(Buffer.concat(chunks, length));
    });
    request.on('error', () => reject(new Error('Request read failed')));
    request.once('aborted', () => reject(new Error('Request aborted')));
  });
}

function serverLimit(value, fallback, maximum) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= maximum ? parsed : fallback;
}

function setSecurityHeaders(response) {
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('cache-control', 'no-store');
  response.setHeader('referrer-policy', 'no-referrer');
}

function sendJson(response, status, value) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

/** Stop an unconsumed upload after its error has been flushed to the client. */
function rejectRequest(request, response, status, value) {
  if (response.destroyed || response.writableEnded) return;
  response.setHeader('connection', 'close');
  response.once('finish', () => request.destroy());
  sendJson(response, status, value);
}
