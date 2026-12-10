import http from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

export function createGateway({ key, model, fetchImpl = fetch, maxRequests = 120, clock = Date.now }) {
  if (!key || !model) throw new Error('Set OPENAI_API_KEY and DROPPED_MODEL in the gateway.');
  let windowStart = clock(),
    calls = 0,
    active = 0;
  return http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') {
      res.writeHead(404).end();
      return;
    }
    if (clock() - windowStart >= 3_600_000) {
      windowStart = clock();
      calls = 0;
    }
    if (calls >= maxRequests || active >= 4) {
      res.writeHead(429, { 'retry-after': '60' }).end();
      return;
    }
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 300_000);
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });
    active++;
    try {
      const chunks = [];
      let n = 0;
      for await (const chunk of req) {
        n += chunk.length;
        if (n > 6 * 1024 * 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400).end();
        return;
      }
      if (
        !body ||
        typeof body !== 'object' ||
        body.model !== model ||
        body.background ||
        body.previous_response_id ||
        body.conversation
      ) {
        res.writeHead(400).end('Unsupported inference request.');
        return;
      }
      body.store = false;
      calls++;
      const upstream = await fetchImpl('https://api.openai.com/v1/responses', {
        method: 'POST',
        redirect: 'error',
        signal: abort.signal,
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body: JSON.stringify(body),
      });
      res.writeHead(upstream.status, {
        'content-type': upstream.headers.get('content-type') || 'application/json',
        'cache-control': 'no-store',
      });
      if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
      else res.end();
    } catch {
      if (!res.headersSent) res.writeHead(502).end('Inference gateway unavailable.');
      else res.destroy();
    } finally {
      active--;
      clearTimeout(timer);
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const server = createGateway({ key: process.env.OPENAI_API_KEY, model: process.env.DROPPED_MODEL });
  server.listen(8780, '0.0.0.0');
}
