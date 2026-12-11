import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createPerceiveHandler } from '../server/perceive.ts';
import { alignNormals, decodeMaps } from '../src/perception/decode.ts';
import { heuristicMaps } from '../src/perception/heuristic.ts';
import { fullConfig, nearestAspect, parseItems, PerceptionError, readResponse, relaxConfig, runPass, runScan } from '../src/perception/nanoBanana.ts';
import type { ScanOptions } from '../src/perception/nanoBanana.ts';
import { buildPrompt } from '../src/perception/prompts.ts';
import { buildCourse } from '../src/physics/course.ts';
import { placeHole } from '../src/physics/placement.ts';
import { DEMOS, demoPerception } from './helpers.ts';

const PHOTO = 'data:image/jpeg;base64,QUJD';
const image = (data = 'UE5H') => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data } }] } }] });
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const badField = (name: string) => reply({ error: { message: `Invalid JSON payload received. Unknown name "${name}" at 'generation_config'` } }, 400);
const opts = (fetchFn: unknown, extra: Partial<ScanOptions> = {}): ScanOptions => ({
  apiKey: 'k', model: 'gemini-nano-banana-3', imageSize: '1K', aspect: '3:2', fetchFn: fetchFn as typeof fetch, ...extra,
});
const sentConfig = (fn: ReturnType<typeof vi.fn>, i: number) => JSON.parse((fn.mock.calls[i][1] as RequestInit).body as string).generationConfig as Record<string, unknown>;

describe('prompt contracts', () => {
  it('spell out each encoding the decoder relies on', () => {
    expect(buildPrompt('depth')).toMatch(/pure black \(0,0,0\) at 0\.00m.*red \(255,0,0\).*white \(255,255,255\)/s);
    expect(buildPrompt('normals')).toContain('R = (1 - nx)/2 * 255');
    for (const n of ['20 for slick glass', '240 for rubber', '155 for solid obstacles', '250 for anything off']) expect(buildPrompt('materials')).toContain(n);
    for (const p of ['depth', 'normals', 'materials'] as const) expect(buildPrompt(p)).toContain('aligned 1:1');
  });
});

describe('Nano Banana 3 client', () => {
  it('asks for a lossless PNG with high thinking at the photo aspect', async () => {
    const fn = vi.fn(async () => reply(image()));
    const r = await runPass(PHOTO, 'depth', opts(fn));
    expect(r.image).toBe('data:image/png;base64,UE5H');
    expect((fn.mock.calls as unknown[][])[0][0]).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent');
    expect(sentConfig(fn, 0)).toEqual({
      responseModalities: ['IMAGE', 'TEXT'],
      responseFormat: { image: { mimeType: 'IMAGE_PNG' } },
      imageConfig: { aspectRatio: '3:2', imageSize: '1K' },
      thinkingConfig: { thinkingLevel: 'HIGH' },
    });
  });

  it('drops exactly the field a 400 complains about', async () => {
    const fn = vi.fn().mockResolvedValueOnce(badField('thinkingConfig')).mockResolvedValueOnce(reply(image()));
    await runPass(PHOTO, 'normals', opts(fn));
    expect(sentConfig(fn, 1)).not.toHaveProperty('thinkingConfig');
    expect(sentConfig(fn, 1)).toHaveProperty('imageConfig');
  });

  it('keeps stripping until a bare request gets through', async () => {
    const fn = vi.fn(async (_u: string, init: RequestInit) =>
      Object.keys(JSON.parse(init.body as string).generationConfig).length ? reply({ error: { message: 'Request contains an invalid argument.' } }, 400) : reply(image()));
    await runPass(PHOTO, 'depth', opts(fn));
    expect(fn).toHaveBeenCalledTimes(5);
  });

  it('gives up with the real message when nothing is left to drop', async () => {
    const fn = vi.fn(async () => reply({ error: { message: 'Image too large.' } }, 400));
    await expect(runPass(PHOTO, 'depth', opts(fn))).rejects.toThrow('Image too large.');
    expect(relaxConfig({}, 'anything')).toBeNull();
    expect(relaxConfig(fullConfig('1:1', '2K'), 'unsupported image_size')).toMatchObject({ imageConfig: { aspectRatio: '1:1' } });
  });

  it('explains a bad key without retrying', async () => {
    const fn = vi.fn(async () => reply({ error: { message: 'API key not valid. Please pass a valid API key.' } }, 400));
    const e = await runPass(PHOTO, 'depth', opts(fn)).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PerceptionError);
    expect((e as PerceptionError).hint).toContain('Settings');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('ignores thought drafts and takes the final image', () => {
    const r = readResponse({ candidates: [{ content: { parts: [
      { thought: true, inlineData: { mimeType: 'image/png', data: 'DRAFT' } },
      { text: 'ok ' }, { inline_data: { mime_type: 'image/jpeg', data: 'FINAL' } },
    ] } }] });
    expect(r.image).toBe('data:image/jpeg;base64,FINAL');
    expect(r.text).toBe('ok ');
  });

  it('retries once when the model answers in words', async () => {
    const fn = vi.fn().mockResolvedValueOnce(reply({ candidates: [{ content: { parts: [{ text: 'hm' }] } }] })).mockResolvedValueOnce(reply(image()));
    await expect(runPass(PHOTO, 'depth', opts(fn))).resolves.toBeTruthy();
  });

  it('runs the three passes in parallel and cancels the rest if one fails', async () => {
    const seen: string[] = [];
    const ok = vi.fn(async () => reply(image()));
    const all = await runScan(PHOTO, opts(ok), (r) => seen.push(r.pass));
    expect(seen.sort()).toEqual(['depth', 'materials', 'normals']);
    expect(Object.keys(all)).toHaveLength(3);
    let aborted = 0;
    let first = true;
    const bad = vi.fn((_u: string, init: RequestInit) => {
      if (first) {
        first = false;
        return Promise.resolve(reply({ error: { message: 'nope' } }, 403));
      }
      return new Promise<Response>((_, rej) => init.signal!.addEventListener('abort', () => { aborted++; rej(new DOMException('x', 'AbortError')); }));
    });
    await expect(runScan(PHOTO, opts(bad), () => {})).rejects.toThrow('access');
    expect(aborted).toBe(2);
  });

  it('routes through the dev server when asked, never putting the key in the URL', async () => {
    const fn = vi.fn(async () => reply(image()));
    await runPass(PHOTO, 'depth', opts(fn, { useProxy: true, apiKey: 'secret' }));
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/perceive');
    expect((init.headers as Record<string, string>)['x-gemini-key']).toBe('secret');
  });

  it('picks the nearest supported aspect ratio', () => {
    expect(nearestAspect(4032, 3024)[0]).toBe('4:3');
    expect(nearestAspect(1170, 2532)[0]).toBe('9:16');
    expect(nearestAspect(1920, 1280)[0]).toBe('3:2');
  });

  it('reads the object list and shrugs off nonsense', () => {
    const r = parseItems('```json\n{"scene":"Desk","objects":[{"label":"mug","material":"ceramic","box_2d":[100,200,300,400]},{"label":"bad","box_2d":[1]}]}\n```');
    expect(r.items).toEqual([{ label: 'Mug', material: 'ceramic', box: [0.2, 0.1, 0.4, 0.3] }]);
    expect(parseItems('sorry').items).toEqual([]);
    expect(parseItems('{oops}').items).toEqual([]);
  });
});

describe('/api/perceive', () => {
  const call = async (handler: ReturnType<typeof createPerceiveHandler>, method: string, headers: Record<string, string>, body = '') => {
    const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), { method, headers }) as unknown as IncomingMessage;
    let out = '';
    const res = Object.assign(new EventEmitter(), {
      statusCode: 0, writableEnded: false, destroyed: false, setHeader: () => {},
      end: (t: string) => { out = t; },
    }) as unknown as ServerResponse;
    await handler(req, res);
    return { status: res.statusCode, body: JSON.parse(out) as Record<string, unknown> };
  };
  const json = { 'content-type': 'application/json' };
  const good = JSON.stringify({ model: 'gemini-nano-banana-3', request: { contents: [] } });

  it('reports whether a key is configured without revealing it', async () => {
    const r = await call(createPerceiveHandler('super-secret'), 'GET', {});
    expect(r.body).toEqual({ hasKey: true });
  });

  it('forwards with the caller key in preference to the server key', async () => {
    const up = vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: json }));
    const h = createPerceiveHandler('server', up as unknown as typeof fetch);
    await call(h, 'POST', { ...json, 'x-gemini-key': 'mine' }, good);
    await call(h, 'POST', json, good);
    const keys = (up.mock.calls as unknown as [string, RequestInit][]).map(([, i]) => (i.headers as Record<string, string>)['x-goog-api-key']);
    expect(keys).toEqual(['mine', 'server']);
  });

  it('refuses cross-site callers, missing keys and path tricks', async () => {
    const up = vi.fn();
    const h = createPerceiveHandler('server', up as unknown as typeof fetch);
    expect((await call(h, 'POST', { ...json, 'sec-fetch-site': 'cross-site' }, good)).status).toBe(403);
    expect((await call(createPerceiveHandler('', up as unknown as typeof fetch), 'POST', json, good)).status).toBe(401);
    expect((await call(h, 'POST', json, JSON.stringify({ model: '../../evil?x=', request: {} }))).status).toBe(400);
    expect((await call(h, 'POST', { 'content-type': 'text/plain' }, good)).status).toBe(415);
    expect(up).not.toHaveBeenCalled();
  });
});

describe('normal map handedness', () => {
  it('leaves correct demo normals alone and repairs mirrored ones', () => {
    for (const id of DEMOS) {
      const p = demoPerception(id);
      expect(alignNormals(p.normals.slice(), p.depth, p.width, p.height)).toEqual({ x: false, y: false });
    }
    const p = demoPerception('living-room');
    const flipped = p.normals.slice();
    for (let i = 1; i < flipped.length; i += 3) flipped[i] *= -1;
    expect(alignNormals(flipped, p.depth, p.width, p.height).y).toBe(true);
    expect(flipped[1]).toBeCloseTo(p.normals[1], 6);
  });
});

describe('quick local preview', () => {
  it('builds a playable course from colour alone', () => {
    const w = 480, h = 320;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const mug = Math.hypot(x - 170, y - 150) < 40;
        const grain = Math.sin(y * 1.7) * 6;
        const c = mug ? [40, 70, 160] : [190 + grain, 140 + grain, 90 + grain];
        data.set([...c, 255], (y * w + x) * 4);
      }
    }
    for (const angle of ['top', 'angled'] as const) {
      const c = buildCourse(decodeMaps(heuristicMaps({ width: w, height: h, data }, angle), w, h));
      expect(placeHole(c, 1)).not.toBeNull();
      expect(c.flags.some((f) => (f & 1) !== 0)).toBe(true);
    }
  });
});
