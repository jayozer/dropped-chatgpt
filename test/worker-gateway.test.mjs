import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable, PassThrough } from 'node:stream';
import { createGateway } from '../worker/gateway.mjs';

test('gateway forwards supported inference with server-held auth and isolates other paths and models', async () => {
  const calls = [];
  const app = createGateway({
    key: 'fixture',
    model: 'allowed',
    fetchImpl: async (url, opts) => {
      calls.push({ url, ...opts });
      return new Response('stream', { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  async function request(method, url, body) {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { method, url });
    const res = new PassThrough();
    res.writeHead = (status, headers) => {
      res.statusCode = status;
      res.headerValues = headers;
      return res;
    };
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    await app.listeners('request')[0](req, res);
    return { status: res.statusCode, data: Buffer.concat(chunks).toString() };
  }
  assert.equal((await request('GET', '/v1/files', {})).status, 404);
  assert.equal((await request('POST', '/v1/responses', { model: 'other' })).status, 400);
  assert.equal(
    (await request('POST', '/v1/responses', { model: 'allowed', previous_response_id: 'historical' }))
      .status,
    400,
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(await request('POST', '/v1/responses', { model: 'allowed', store: true }), {
    status: 200,
    data: 'stream',
  });
  assert.equal(calls[0].url, 'https://api.openai.com/v1/responses');
  assert.equal(calls[0].headers.authorization, 'Bearer fixture');
  assert.equal(JSON.parse(calls[0].body).store, false);
});
