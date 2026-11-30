import { OpenAIResponsesClient } from './openai-responses-client.mjs';
import { MANUAL_SOURCE_REVIEW_NAME } from './manual-source-review.mjs';
import { MANUAL_REGION_REVIEW_NAME, MANUAL_REGION_SELECTION_NAME } from './manual-region-review.mjs';
import { MANUAL_ROW_READ_NAME, MANUAL_ROW_REVIEW_NAME } from './manual-row-review.mjs';
import { MANUAL_REREAD_NAME } from './manual-reread.mjs';
import { MAX_REREAD_IMAGE_BYTES, MAX_REVIEW_FRAMES, MAX_REVIEW_IMAGE_BYTES, MAX_REVIEW_PREVIEW_BYTES,
  MAX_ROW_REVIEW_IMAGE_BYTES } from './manual-review-layout.mjs';

const RESULT_WRITE_RESERVE_MS = 10_000;
/** Fixed per-job ceilings supplement admission counts; no automatic retries of paid requests. */
export function createPublicAnalysisDependencies(signal, { createAi = options => new OpenAIResponsesClient(options),
  reviewOriginal = false, reviewRegions = false, reviewRows = false, parallelRows = false, rereadOriginal = false, rowReviewModel,
  deadlineAt, now = Date.now, onInputAccepted } = {}) {
  const lunaMax = { model: 'gpt-6-luna', reasoningEffort: 'max' };
  if (rereadOriginal && !Number.isFinite(deadlineAt)) throw new Error('Automatic PDF reread requires an admission deadline');
  const draftClient = createAi({ signal, maxToolCalls: 1, ...(rereadOriginal ? lunaMax : {}) });
  const canReviewRegions = !rereadOriginal && (reviewRegions || reviewRows) && Number.isFinite(deadlineAt);
  const canReview = !rereadOriginal && !canReviewRegions && reviewOriginal && Number.isFinite(deadlineAt);
  const runRowsInParallel = canReviewRegions && reviewRows && parallelRows;
  const rowController = runRowsInParallel ? new AbortController() : undefined;
  const remaining = () => deadlineAt - now() - RESULT_WRITE_RESERVE_MS;
  let draftStarted = false;
  let fullPdfStarted = false;
  let draftReady = false;
  let selectionStarted = false;
  let regionalReviewStarted = false;
  let rowsReady = false;
  let rowReviewStarted = false;
  let originalFile;
  const dependencies = {
    analyzeUploaded(request) {
      const files = inlineManualFiles(request);
      return sendDraft(request, files);
    },
  };

  async function sendDraft(request, files) {
    signal.throwIfAborted();
    if (draftStarted || (rereadOriginal && files.length !== 1) || [MANUAL_SOURCE_REVIEW_NAME, MANUAL_REGION_SELECTION_NAME,
      MANUAL_REGION_REVIEW_NAME, MANUAL_ROW_READ_NAME, MANUAL_ROW_REVIEW_NAME, MANUAL_REREAD_NAME].includes(request.name)) {
      throw new Error('Public analysis AI call budget exhausted');
    }
    draftStarted = true;
    fullPdfStarted = files.length === 1;
    const response = draftClient.createStructured(files.length === 1 && onInputAccepted ? { ...request, onInputAccepted } : request);
    if ((!canReview && !canReviewRegions && !rereadOriginal) || files.length !== 1) return response;
    return Promise.resolve(response).then(result => {
      draftReady = true;
      if (canReview) originalFile = files[0];
      return result;
    });
  }

  if (rereadOriginal) {
    const rereadSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, remaining()))]);
    dependencies.rereadSignal = rereadSignal;
    dependencies.rereadUploaded = request => {
      rereadSignal.throwIfAborted();
      if (!draftReady || regionalReviewStarted || request.name !== MANUAL_REREAD_NAME) {
        throw new Error('Invalid automatic PDF reread request');
      }
      checkRegionalReviewInput(request, MAX_REREAD_IMAGE_BYTES);
      if (remaining() <= 0) return undefined;
      regionalReviewStarted = true;
      return createAi({ ...lunaMax, signal: rereadSignal }).createStructured(request);
    };
  }

  if (canReview) dependencies.reviewUploaded = request => {
    signal.throwIfAborted();
    const files = inlineManualFiles(request);
    if (request.name !== MANUAL_SOURCE_REVIEW_NAME
      || !originalFile || files.length !== 1 || files[0] !== originalFile) throw new Error('Invalid automatic PDF review request');
    originalFile = undefined;
    const available = remaining();
    if (available <= 0) return undefined;
    const reviewEffort = draftClient.model === 'gpt-6-luna' && draftClient.reasoningEffort === 'max' ? { reasoningEffort: 'high' } : {};
    return createAi({ signal: AbortSignal.any([signal, AbortSignal.timeout(available)]), maxToolCalls: 1, ...reviewEffort }).createStructured(request);
  };

  if (canReviewRegions) {
    const regionReviewSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, remaining())),
      ...(rowController ? [rowController.signal] : [])]);
    dependencies.regionReviewSignal = regionReviewSignal;
    if (rowController) dependencies.cancelParallelRows = () => rowController.abort();
    dependencies.selectReviewRegions = async request => {
      regionReviewSignal.throwIfAborted();
      if (!(draftReady || (runRowsInParallel && fullPdfStarted)) || selectionStarted || request.name !== MANUAL_REGION_SELECTION_NAME) {
        throw new Error('Invalid automatic region selection request');
      }
      checkRegionalReviewInput(request, MAX_REVIEW_PREVIEW_BYTES);
      selectionStarted = true;
      // Keep time for the reread when selection is slow or the draft used most of the deadline.
      const budget = Math.min(150_000, remaining() - 75_000);
      if (budget <= 0) return undefined;
      const options = draftClient.model === 'gpt-6-luna' ? { reasoningEffort: 'medium' } : {};
      return createAi({ signal: AbortSignal.any([regionReviewSignal, AbortSignal.timeout(budget)]), ...options }).createStructured(request);
    };
    if (!reviewRows) dependencies.reviewUploadedRegions = request => {
      regionReviewSignal.throwIfAborted();
      if (!selectionStarted || regionalReviewStarted || request.name !== MANUAL_REGION_REVIEW_NAME) {
        throw new Error('Invalid automatic region review request');
      }
      checkRegionalReviewInput(request, MAX_REVIEW_IMAGE_BYTES);
      regionalReviewStarted = true;
      const available = remaining();
      if (available <= 0) return undefined;
      const effort = available >= 260_000 ? 'xhigh' : 'high';
      const options = draftClient.model === 'gpt-6-luna' ? { reasoningEffort: effort } : {};
      return createAi({ signal: regionReviewSignal, ...options }).createStructured(request);
    };
    if (reviewRows) {
      const options = rowReviewModel ? { model: rowReviewModel } : {};
      dependencies.readManualRows = async request => {
        regionReviewSignal.throwIfAborted();
        if (!selectionStarted || regionalReviewStarted || request.name !== MANUAL_ROW_READ_NAME) {
          throw new Error('Invalid automatic row reading request');
        }
        checkRegionalReviewInput(request, MAX_ROW_REVIEW_IMAGE_BYTES);
        regionalReviewStarted = true;
        const budget = remaining() - 65_000;
        if (budget <= 0) return undefined;
        const result = await createAi({ ...options, reasoningEffort: 'high',
          signal: AbortSignal.any([regionReviewSignal, AbortSignal.timeout(budget)]),
        }).createStructured(request);
        rowsReady = Boolean(result);
        return result;
      };
      dependencies.reviewManualRows = request => {
        regionReviewSignal.throwIfAborted();
        if (!draftReady || !rowsReady || rowReviewStarted || request.name !== MANUAL_ROW_REVIEW_NAME) {
          throw new Error('Invalid automatic row review request');
        }
        checkRegionalReviewInput(request, 0);
        rowReviewStarted = true;
        return createAi({ ...options, reasoningEffort: runRowsInParallel ? 'high' : 'medium',
          signal: regionReviewSignal }).createStructured(request);
      };
    }
  }
  return dependencies;
}

function inlineManualFiles(request) {
  if (request.tools?.length) throw new Error('Only uploaded PDF analysis is allowed');
  const files = [];
  for (const item of request.input) for (const part of item.content ?? []) {
    if (part.file_url !== undefined || part.file_id !== undefined || part.image_url !== undefined
      || part.type !== 'input_text' && (part.type !== 'input_file' || typeof part.file_data !== 'string'
        || !part.file_data.startsWith('data:application/pdf;base64,'))) {
      throw new Error('Only uploaded PDF analysis is allowed');
    }
    if (part.type === 'input_file') files.push(part.file_data);
  }
  return files;
}

function checkRegionalReviewInput(request, maximumImageBytes) {
  if (request.tools?.length) throw new Error('Only original PDF regions are allowed');
  let images = 0;
  let encodedBytes = 0;
  const prefix = 'data:image/jpeg;base64,';
  for (const item of request.input) for (const part of item.content ?? []) {
    if (part.file_url !== undefined || part.file_id !== undefined || part.file_data !== undefined) throw new Error('Only original PDF regions are allowed');
    if (part.type === 'input_text' && part.image_url === undefined) continue;
    if (part.type !== 'input_image' || typeof part.image_url !== 'string' || !part.image_url.startsWith(prefix)) {
      throw new Error('Only original PDF regions are allowed');
    }
    images++;
    encodedBytes += part.image_url.length - prefix.length;
  }
  if ((!maximumImageBytes && images) || images > MAX_REVIEW_FRAMES
    || encodedBytes > Math.ceil(maximumImageBytes / 3) * 4 + MAX_REVIEW_FRAMES * 4) {
    throw new Error('Automatic region evidence exceeds the job limit');
  }
}
