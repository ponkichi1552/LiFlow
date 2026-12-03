import assert from 'node:assert/strict';
import test from 'node:test';
import { OpenAIResponsesClient } from '../server/appliance-care-api/src/openai-responses-client.mjs';

const encoder = new TextEncoder();
const expected = { appliance: '洗濯機', note: '風を通して乾かす🧺' };
const created = { type: 'response.created', response: { id: 'test-response' } };
const done = { type: 'response.completed', response: { output_text: JSON.stringify(expected) } };

function wire(events, newline) {
  return encoder.encode(events.map(event => 'data: ' + JSON.stringify(event) + newline + newline).join(''));
}

async function read(bytes, cuts) {
  // A real fetch response body, with synthetic data and a deterministic transport boundary.
  let previous = 0;
  let acknowledgements = 0;
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const through of [...cuts, bytes.length]) {
        controller.enqueue(bytes.subarray(previous, through));
        previous = through;
      }
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
  const client = new OpenAIResponsesClient({ apiKey: 'test', fetchImpl: async () => response });
  const result = await client.createStructured({ name: 'care', schema: {}, input: [],
    onInputAccepted() { acknowledgements++; } });
  return { value: result.value, acknowledgements };
}

test('every byte split preserves a completed UTF-8 analysis and acknowledges the input once', async () => {
  for (const newline of ['\n', '\r\n']) {
    const bytes = wire([created, created, done], newline);
    for (let cut = 1; cut < bytes.length; cut++) {
      assert.deepEqual(await read(bytes, [cut]), { value: expected, acknowledgements: 1 }, 'byte ' + cut);
    }
    const everyByte = Array.from({ length: bytes.length - 1 }, (_, i) => i + 1);
    assert.deepEqual(await read(bytes, everyByte), { value: expected, acknowledgements: 1 });
  }
});

test('no incomplete final frame is reported as a successful analysis', async () => {
  const newline = '\r\n', start = wire([created], newline), all = wire([created, done], newline);
  for (let end = start.length; end < all.length; end++) {
    await assert.rejects(read(all.subarray(0, end), [start.length]), { code: 'TEMPORARY_NETWORK_ERROR' }, 'prefix ' + end);
  }
});
