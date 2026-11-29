import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicAnalysisDependencies } from '../server/appliance-care-api/src/public-analysis.mjs';
import { OpenAIResponsesClient } from '../server/appliance-care-api/src/openai-responses-client.mjs';
import { MANUAL_SOURCE_REVIEW_NAME } from '../server/appliance-care-api/src/manual-source-review.mjs';
import { MANUAL_REGION_REVIEW_NAME, MANUAL_REGION_SELECTION_NAME } from '../server/appliance-care-api/src/manual-region-review.mjs';
import { MANUAL_ROW_READ_NAME, MANUAL_ROW_REVIEW_NAME } from '../server/appliance-care-api/src/manual-row-review.mjs';
import { MANUAL_REREAD_NAME } from '../server/appliance-care-api/src/manual-reread.mjs';

test('public analysis bounds AI call count and stops all later work after the shared job signal is aborted', async () => {
  const controller = new AbortController(); let calls = 0; let received;
  const deps = createPublicAnalysisDependencies(controller.signal, { createAi: options => {
    received = options;
    return { async createStructured() { calls++; return { value: { status: 'not_found' }, sourceUrls: ['https://www.dyson.co.jp/synthetic'] }; } };
  } });
  const request = { name: 'synthetic', schema: {}, input: [] };
  await deps.analyzeUploaded(request);
  await assert.rejects(deps.analyzeUploaded(request)); assert.equal(calls, 1);
  assert.equal(received.maxOutputTokens, undefined); assert.equal(received.maxToolCalls, 1);
  controller.abort(); await assert.rejects(deps.analyzeUploaded(request)); assert.equal(calls, 1);
});

test('automatic PDF review requires the original inline file and one successful draft within the same job deadline', async t => {
  const controller = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout');
  let clock = 100_000;
  const requests = [];
  const signals = [];
  const efforts = [];
  const createAi = options => ({ model: 'gpt-6-luna', reasoningEffort: options.reasoningEffort ?? 'max',
    async createStructured(request) {
      signals.push(options.signal); requests.push(request); efforts.push(this.reasoningEffort); return { value: {} };
    },
  });
  const deadlineAt = clock + 1_200_000;
  const make = () => createPublicAnalysisDependencies(controller.signal, { reviewOriginal: true, now: () => clock, deadlineAt, createAi });
  const file = { type: 'input_file', file_data: 'data:application/pdf;base64,c3ludGhldGlj' };
  const draft = { name: 'uploaded_appliance_product_and_care', schema: {}, input: [{ content: [file] }] };
  const review = { ...draft, name: MANUAL_SOURCE_REVIEW_NAME };
  const deps = make();
  assert.throws(() => deps.reviewUploaded(review));
  assert.equal(requests.length, 0);
  await deps.analyzeUploaded(draft);
  for (const part of [{ ...file, file_id: 'outside' }, { ...file, file_url: 'https://example.invalid' },
    { type: 'input_image', image_url: 'https://example.invalid' }, { ...file, file_data: 'data:application/pdf;base64,ZGlmZmVyZW50' }]) {
    assert.throws(() => deps.reviewUploaded({ ...review, input: [{ content: [part] }] }));
  }
  clock = deadlineAt - 60_000;
  await deps.reviewUploaded(review);
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[50_000]]);
  assert.throws(() => deps.reviewUploaded(review));
  await assert.rejects(deps.analyzeUploaded(draft));
  assert.deepEqual(requests, [draft, review]);
  const tooLate = make();
  await tooLate.analyzeUploaded(draft);
  clock = deadlineAt - 6_000;
  assert.equal(tooLate.reviewUploaded(review), undefined);
  controller.abort();
  assert.ok(signals.every(signal => signal.aborted));
  assert.throws(() => tooLate.reviewUploaded(review));
  assert.deepEqual(requests, [draft, review, draft]);
  assert.deepEqual(efforts, ['max', 'high', 'max']);
});

test('two-call PDF reread reserves result write time and forbids a third request', async t => {
  const controller = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const deadlineAt = 1_200_000;
  let now = 0;
  const names = [];
  const signals = [];
  const create = () => createPublicAnalysisDependencies(controller.signal, { rereadOriginal: true, deadlineAt, now: () => now,
    createAi: ({ signal }) => ({ async createStructured(request) { names.push(request.name); signals.push(signal); return { value: {} }; } }) });
  const file = { type: 'input_file', file_data: 'data:application/pdf;base64,c3ludGhldGlj' };
  const draft = { name: 'draft', schema: {}, input: [{ content: [file] }] };
  const reread = { name: MANUAL_REREAD_NAME, schema: {}, input: [{ content: [{ type: 'input_text', text: 'source' }] }] };
  const deps = create();
  assert.throws(() => deps.rereadUploaded(reread));
  await assert.rejects(deps.analyzeUploaded({ ...draft, input: [] }));
  await deps.analyzeUploaded(draft);
  assert.throws(() => deps.rereadUploaded({ ...reread, input: draft.input }));
  await deps.rereadUploaded(reread);
  await assert.rejects(deps.analyzeUploaded(draft));
  assert.throws(() => deps.rereadUploaded(reread));
  const late = create();
  await late.analyzeUploaded(draft);
  now = deadlineAt - 9_000;
  assert.equal(late.rereadUploaded(reread), undefined);
  controller.abort();
  assert.ok(signals.every(signal => signal.aborted));
  assert.throws(() => late.rereadUploaded(reread));
  assert.deepEqual(names, [draft.name, reread.name, draft.name]);
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[1_190_000], [1_190_000]]);
});

test('public OpenAI requests retain the model and schema and use the provider output limit without retries', async t => {
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const controller = new AbortController(); let calls = 0; let sent; let requestSignal;
  const client = new OpenAIResponsesClient({ apiKey: 'synthetic-test-only', model: 'gpt-5.5', signal: controller.signal,
    maxToolCalls: 5, fetchImpl: async (_url, options) => {
      assert.equal(options.redirect, 'error');
      assert.equal(typeof options.dispatcher?.dispatch, 'function');
      calls++; sent = JSON.parse(options.body); requestSignal = options.signal; return Response.json({ output_text: '{"ok":true}' });
    } });
  const request = { name: 'synthetic', schema: { type: 'object' }, input: [], tools: [{ type: 'web_search' }], requireTool: true };
  await client.createStructured(request);
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[1_200_000]]);
  assert.equal(sent.model, 'gpt-5.5'); assert.equal(sent.max_output_tokens, undefined); assert.equal(sent.max_tool_calls, 5);
  assert.equal(sent.store, false); assert.equal(sent.text.format.strict, true);
  controller.abort(); assert.equal(requestSignal.aborted, true);
  await assert.rejects(client.createStructured(request)); assert.equal(calls, 1);
});

test('region selection and review share one paid job deadline and reject whole or remote files', async () => {
  const controller = new AbortController();
  const calls = [];
  let now = 0;
  const deps = createPublicAnalysisDependencies(controller.signal, { reviewRegions: true, deadlineAt: 1_200_000, now: () => now,
    createAi: options => ({ model: 'gpt-6-luna', async createStructured(request) {
      calls.push({ name: request.name, signal: options.signal, effort: options.reasoningEffort });
      return { value: {} };
    } }) });
  const file = { type: 'input_file', file_data: 'data:application/pdf;base64,c3ludGhldGlj' };
  const image = { type: 'input_image', image_url: 'data:image/jpeg;base64,c3ludGhldGlj' };
  const request = (name, part) => ({ name, schema: {}, input: [{ content: [part] }] });
  const selection = request(MANUAL_REGION_SELECTION_NAME, image);
  const review = request(MANUAL_REGION_REVIEW_NAME, image);
  await assert.rejects(deps.selectReviewRegions(selection));
  assert.throws(() => deps.reviewUploadedRegions(review));
  await deps.analyzeUploaded(request('uploaded_appliance_product_and_care', file));
  await assert.rejects(deps.selectReviewRegions(request(MANUAL_REGION_SELECTION_NAME, file)));
  await deps.selectReviewRegions(selection);
  await assert.rejects(deps.selectReviewRegions(selection));
  assert.throws(() => deps.reviewUploadedRegions(request(MANUAL_REGION_REVIEW_NAME, file)));
  assert.throws(() => deps.reviewUploadedRegions(request(MANUAL_REGION_REVIEW_NAME, { ...image, image_url: 'https://example.invalid/source.jpg' })));
  now = 990_000;
  await deps.reviewUploadedRegions(review);
  assert.throws(() => deps.reviewUploadedRegions(review));
  assert.deepEqual(calls.map(({ name, effort }) => [name, effort]), [
    ['uploaded_appliance_product_and_care', undefined], [MANUAL_REGION_SELECTION_NAME, 'medium'], [MANUAL_REGION_REVIEW_NAME, 'high'],
  ]);
  controller.abort();
  assert.ok(calls.every(({ signal }) => signal.aborted));
});

test('row review allows one read and one text reconciliation within the original paid job', async () => {
  const controller = new AbortController();
  const calls = [];
  const deps = createPublicAnalysisDependencies(controller.signal, { reviewRows: true, deadlineAt: 1_200_000, now: () => 0,
    rowReviewModel: 'test-review-model', createAi: options => ({ model: 'gpt-6-luna', async createStructured(request) {
      calls.push({ name: request.name, ...options });
      return { value: {} };
    } }) });
  const file = { type: 'input_file', file_data: 'data:application/pdf;base64,c3ludGhldGlj' };
  const image = { type: 'input_image', image_url: 'data:image/jpeg;base64,c3ludGhldGlj' };
  const request = (name, part = { type: 'input_text', text: 'test' }) => ({ name, schema: {}, input: [{ content: [part] }] });
  await assert.rejects(deps.readManualRows(request(MANUAL_ROW_READ_NAME, image)));
  assert.throws(() => deps.reviewManualRows(request(MANUAL_ROW_REVIEW_NAME)));
  await deps.analyzeUploaded(request('uploaded_appliance_product_and_care', file));
  await deps.selectReviewRegions(request(MANUAL_REGION_SELECTION_NAME, image));
  await assert.rejects(deps.readManualRows(request(MANUAL_ROW_READ_NAME, file)));
  await assert.rejects(deps.readManualRows(request(MANUAL_ROW_READ_NAME, { ...image, image_url: 'https://example.invalid/picture.jpg' })));
  await deps.readManualRows(request(MANUAL_ROW_READ_NAME, image));
  await assert.rejects(deps.readManualRows(request(MANUAL_ROW_READ_NAME, image)));
  assert.throws(() => deps.reviewManualRows(request(MANUAL_ROW_REVIEW_NAME, image)));
  await deps.reviewManualRows(request(MANUAL_ROW_REVIEW_NAME));
  assert.throws(() => deps.reviewManualRows(request(MANUAL_ROW_REVIEW_NAME)));
  assert.deepEqual(calls.map(({ name, reasoningEffort, model }) => [name, reasoningEffort, model]), [
    ['uploaded_appliance_product_and_care', undefined, undefined],
    [MANUAL_REGION_SELECTION_NAME, 'medium', undefined],
    [MANUAL_ROW_READ_NAME, 'high', 'test-review-model'],
    [MANUAL_ROW_REVIEW_NAME, 'medium', 'test-review-model'],
  ]);
  controller.abort();
  assert.ok(calls.every(call => call.signal.aborted));
});

test('parallel original reading cannot finalize before the draft and can be cancelled independently', async () => {
  const controller = new AbortController();
  const draft = Promise.withResolvers();
  const requests = [];
  const deps = createPublicAnalysisDependencies(controller.signal, { reviewRows: true, parallelRows: true,
    deadlineAt: Date.now() + 1_200_000, createAi: options => ({
      async createStructured(request) {
        requests.push({ name: request.name, signal: options.signal });
        return request.name === 'uploaded_appliance_care' ? draft.promise : { value: {} };
      },
    }) });
  const file = { type: 'input_file', file_data: 'data:application/pdf;base64,c3ludGhldGlj' };
  const request = (name, content = []) => ({ name, schema: {}, input: [{ content }] });
  const first = deps.analyzeUploaded(request('uploaded_appliance_care', [file]));
  await deps.selectReviewRegions(request(MANUAL_REGION_SELECTION_NAME));
  await deps.readManualRows(request(MANUAL_ROW_READ_NAME));
  assert.throws(() => deps.reviewManualRows(request(MANUAL_ROW_REVIEW_NAME)), /Invalid automatic row review request/u);
  deps.cancelParallelRows();
  assert.deepEqual(requests.map(item => item.signal.aborted), [false, true, true]);
  await assert.rejects(deps.readManualRows(request(MANUAL_ROW_READ_NAME)));
  draft.resolve({ value: {} });
  await first;
  assert.throws(() => deps.reviewManualRows(request(MANUAL_ROW_REVIEW_NAME)));
});

test('stopping the worker while an OpenAI response body is in progress is not an upstream refund', async () => {
  const controller = new AbortController();
  const client = new OpenAIResponsesClient({ apiKey: 'synthetic-test-only', signal: controller.signal,
    fetchImpl: async () => ({ ok: true, async json() {
      controller.abort();
      throw new Error('Stopped before the response body finished');
    } }) });
  await assert.rejects(client.createStructured({ name: 'synthetic', schema: {}, input: [] }),
    error => error.providerNoResult === false);
});

test('only server-observed OpenAI unavailability or no response is refundable while refused or malformed returned analysis stays charged', async () => {
  for (const status of [400, 401, 403, 408, 429, 500, 502, 503]) {
    const client = new OpenAIResponsesClient({ apiKey: 'synthetic', fetchImpl: async () => new Response('', { status }) });
    await assert.rejects(client.createStructured({ input: [], name: 'synthetic', schema: {} }), e => e.providerNoResult === true);
  }
  for (const payload of [{}, { output: [] }, { output: {} }, { output_text: ' \n\t ' },
    { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output_text: '{"tasks":[]}' },
    { output: [{ type: 'message', content: [{ type: 'output_text', text: ' \t ' }] }] },
    { output: [{ type: 'message', content: {} }] }]) {
    const client = new OpenAIResponsesClient({ apiKey: 'synthetic', fetchImpl: async () => Response.json(payload) });
    await assert.rejects(client.createStructured({ input: [], name: 'synthetic', schema: {} }), e => e.providerNoResult === true);
  }
  for (const payload of [{ output_text: 'not-json' },
    { status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output_text: '{"tasks":[]}' },
    { output: [{ type: 'message', content: [{ type: 'refusal', refusal: '合成した拒否' }] }] }]) {
    const client = new OpenAIResponsesClient({ apiKey: 'synthetic', fetchImpl: async () => Response.json(payload) });
    await assert.rejects(client.createStructured({ input: [], name: 'synthetic', schema: {} }), e => e.providerNoResult !== true);
  }
  const controller = new AbortController(); controller.abort();
  const cancelled = new OpenAIResponsesClient({ apiKey: 'synthetic', signal: controller.signal, fetchImpl: async () => { throw new Error('must not start'); } });
  await assert.rejects(cancelled.createStructured({ input: [], name: 'synthetic', schema: {} }), e => e.providerNoResult !== true);
});
