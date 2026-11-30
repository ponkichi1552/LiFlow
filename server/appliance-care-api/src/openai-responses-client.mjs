import { Pool } from 'undici';
import { ANALYSIS_TIMEOUT_MS } from './analysis-delivery-contract.mjs';

const RESPONSES_URL = 'https://api.openai.com/v1/responses';
const DEFAULT_MODEL = 'gpt-6-luna';
// Use the request and job abort signals as the response deadline. Undici otherwise
// stops waiting for headers or the next body chunk at five minutes.
const openAiDispatcher = new Pool(new URL(RESPONSES_URL).origin, { headersTimeout: 0, bodyTimeout: 0 });

export class OpenAIResponsesClient {
  constructor({ apiKey = process.env.OPENAI_API_KEY, model = process.env.OPENAI_MODEL ?? DEFAULT_MODEL, fetchImpl = fetch,
    reasoningEffort = process.env.OPENAI_REASONING_EFFORT ?? (model === DEFAULT_MODEL ? 'max' : undefined),
    signal, maxToolCalls } = {}) {
    this.apiKey = apiKey;
    this.model = model;
    this.reasoningEffort = reasoningEffort?.trim();
    this.fetchImpl = fetchImpl;
    this.signal = signal;
    this.maxToolCalls = maxToolCalls;
  }

  get isConfigured() {
    return typeof this.apiKey === 'string' && this.apiKey.trim().length > 0;
  }

  async createStructured({ name, schema, input, tools, requireTool = false, onInputAccepted }) {
    if (!this.isConfigured) throw new Error('OpenAI API is not configured');
    this.signal?.throwIfAborted();

    const body = {
      model: this.model,
      input,
      store: false,
      ...(onInputAccepted ? { stream: true } : {}),
      ...(this.reasoningEffort ? { reasoning: { effort: this.reasoningEffort } } : {}),
      text: { format: { type: 'json_schema', name, strict: true, schema } },
    };
    if (tools?.length) {
      body.tools = tools;
      body.include = ['web_search_call.action.sources'];
      if (requireTool) body.tool_choice = 'required';
      if (this.maxToolCalls) body.max_tool_calls = this.maxToolCalls;
    }

    let pendingResponse;
    try {
      const deadline = AbortSignal.timeout(ANALYSIS_TIMEOUT_MS);
      pendingResponse = this.fetchImpl(RESPONSES_URL, {
        method: 'POST',
        redirect: 'error',
        dispatcher: openAiDispatcher,
        headers: {
          authorization: 'Bearer ' + this.apiKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: this.signal ? AbortSignal.any([this.signal, deadline]) : deadline,
      });
    } catch {
      throw temporaryNetworkError(!this.signal?.aborted);
    }
    // Only the transport needs the serialized request while it is uploading.
    return this.#readStructuredResponse(pendingResponse, onInputAccepted);
  }

  async #readStructuredResponse(pendingResponse, onInputAccepted) {
    let response;
    try {
      response = await pendingResponse;
    } catch {
      throw temporaryNetworkError(!this.signal?.aborted);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 408 || response.status === 429 || response.status >= 500) throw temporaryNetworkError(true);
      const error = new Error('OpenAI request failed'); error.providerNoResult = true; throw error;
    }
    let payload;
    try {
      payload = onInputAccepted ? await readStructuredEvents(response, onInputAccepted) : await response.json();
    } catch {
      const error = temporaryNetworkError(!this.signal?.aborted);
      error.message = 'OpenAI response was not valid JSON';
      throw error;
    }

    if (payload?.status === 'incomplete') {
      if (payload.incomplete_details?.reason === 'content_filter') throw new Error('OpenAI returned no structured output (refused)');
      throw temporaryNetworkError(true);
    }

    const outputText = getOutputText(payload);
    if (!outputText) {
      const refused = Array.isArray(payload?.output) && payload.output.some(item => Array.isArray(item?.content) && item.content.some(part => part?.type === 'refusal'));
      if (refused) throw new Error('OpenAI returned no structured output (refused)');
      throw temporaryNetworkError(true);
    }

    let value;
    try {
      value = JSON.parse(outputText);
    } catch {
      throw new Error('OpenAI structured output was not valid JSON');
    }

    return { value, sourceUrls: getWebSearchSources(payload) };
  }
}

async function readStructuredEvents(response, onInputAccepted) {
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) throw new Error('Expected response stream');
  let buffer = '';
  let accepted = false;
  let payload;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let boundary;
    while ((boundary = /\r?\n\r?\n/u.exec(buffer))) {
      const frame = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary[0].length);
      const data = frame.split(/\r?\n/u).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (!data || data === '[DONE]') continue;
      const event = JSON.parse(data);
      if (!accepted && event.type === 'response.created' && typeof event.response?.id === 'string') {
        accepted = true;
        onInputAccepted();
      }
      if (event.type === 'response.completed' || event.type === 'response.incomplete') payload = event.response;
      if (event.type === 'response.failed' || event.type === 'error') throw new Error('AI response stream failed');
    }
    if (buffer.length > 8 * 1024 * 1024) throw new Error('AI response event too large');
  }
  if (!payload) throw new Error('AI response stream ended early');
  return payload;
}

function temporaryNetworkError(providerNoResult = false) {
  const error = new Error('Temporary AI service failure');
  error.code = 'TEMPORARY_NETWORK_ERROR';
  error.providerNoResult = providerNoResult;
  return error;
}

function getOutputText(payload) {
  if (typeof payload?.output_text === 'string' && payload.output_text.trim().length > 0) return payload.output_text;
  for (const item of Array.isArray(payload?.output) ? payload.output : []) {
    if (item?.type !== 'message') continue;
    for (const content of Array.isArray(item.content) ? item.content : []) {
      if (content?.type === 'output_text' && typeof content.text === 'string' && content.text.trim().length > 0) return content.text;
    }
  }
  return undefined;
}

function getWebSearchSources(payload) {
  const sources = [];
  for (const item of Array.isArray(payload?.output) ? payload.output : []) {
    if (item?.type !== 'web_search_call') continue;
    for (const source of Array.isArray(item.action?.sources) ? item.action.sources : []) {
      if (typeof source?.url === 'string') sources.push(source.url);
    }
  }
  return [...new Set(sources)];
}
