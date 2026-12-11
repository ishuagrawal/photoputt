/**
 * Dev and preview server route: /api/perceive
 *
 *   GET   -> { hasKey }            is GEMINI_API_KEY configured here?
 *   POST  -> { model, request }    relayed to generateContent
 *
 * The caller's own key (x-gemini-key header) wins over the server's. Keys are
 * never logged, echoed or stored.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

const API = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_BODY = 32 * 1024 * 1024;
const TIMEOUT_MS = 300_000;

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

const fail = (res: ServerResponse, status: number, message: string) => send(res, status, { error: { message } });

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RangeError('Photo is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createPerceiveHandler(envKey: string, fetchFn: typeof fetch = fetch) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    // other sites must not be able to spend the key configured on this machine
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return fail(res, 403, 'Cross-site requests are not allowed.');
    if (req.method === 'GET') return send(res, 200, { hasKey: !!envKey });
    if (req.method !== 'POST') return fail(res, 405, 'Use POST.');
    if (!req.headers['content-type']?.includes('application/json')) return fail(res, 415, 'Send JSON.');

    const header = req.headers['x-gemini-key'];
    const key = (Array.isArray(header) ? header[0] : header)?.trim() || envKey;
    if (!key) return fail(res, 401, 'No API key. Add one in Settings or set GEMINI_API_KEY in .env.');

    let payload: { model?: unknown; request?: unknown };
    try {
      payload = JSON.parse(await readBody(req)) as typeof payload;
    } catch (e) {
      return fail(res, e instanceof RangeError ? 413 : 400, e instanceof RangeError ? e.message : 'Malformed request.');
    }
    const model = typeof payload.model === 'string' ? payload.model : '';
    if (!/^[\w.-]{1,100}$/.test(model)) return fail(res, 400, 'Invalid model ID.');
    if (!payload.request || typeof payload.request !== 'object') return fail(res, 400, 'Missing request.');

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    res.on('close', () => abort.abort());
    try {
      const upstream = await fetchFn(`${API}/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(payload.request),
        signal: abort.signal,
      });
      const text = await upstream.text();
      if (res.writableEnded || res.destroyed) return;
      res.statusCode = upstream.status;
      res.setHeader('Content-Type', upstream.headers.get('content-type') ?? 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(text);
    } catch {
      if (!res.writableEnded && !res.destroyed) fail(res, 502, 'Could not reach Gemini from the server.');
    } finally {
      clearTimeout(timer);
    }
  };
}

export function perceivePlugin(envKey: string): Plugin {
  const handler = createPerceiveHandler(envKey);
  return {
    name: 'photoputt-perceive',
    configureServer(server) {
      server.middlewares.use('/api/perceive', (req, res) => void handler(req, res));
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/perceive', (req, res) => void handler(req, res));
    },
  };
}
