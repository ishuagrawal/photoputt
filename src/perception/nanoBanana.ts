/** Nano Banana 3 client: one image model, three perception passes, graceful fallbacks. */
import { buildPrompt, PASSES } from './prompts.ts';
import type { PassId } from './prompts.ts';
import type { SceneItem } from './types.ts';

export const DEFAULT_MODEL = 'gemini-nano-banana-3';
export const API_ROOT = 'https://generativelanguage.googleapis.com/v1beta/models';
export const PROXY_PATH = '/api/perceive';

/** Aspect ratios the model can return, as [label, width / height]. */
export const ASPECTS: readonly (readonly [string, number])[] = [
  ['1:1', 1], ['3:2', 3 / 2], ['2:3', 2 / 3], ['4:3', 4 / 3], ['3:4', 3 / 4], ['5:4', 5 / 4], ['4:5', 4 / 5],
  ['16:9', 16 / 9], ['9:16', 9 / 16], ['21:9', 21 / 9],
];

/** Closest supported ratio, so maps come back pixel-aligned with the photo. */
export function nearestAspect(width: number, height: number): readonly [string, number] {
  const r = Math.log(width / height);
  return ASPECTS.reduce((best, a) => (Math.abs(Math.log(a[1]) - r) < Math.abs(Math.log(best[1]) - r) ? a : best));
}

export interface ScanOptions {
  apiKey: string;
  model: string;
  imageSize: '1K' | '2K';
  aspect: string;
  signal?: AbortSignal;
  /** injectable for tests */
  fetchFn?: typeof fetch;
  /** true when the dev server has its own key, or should relay ours */
  useProxy?: boolean;
}

export interface PassResult {
  pass: PassId;
  /** data URL of the returned map */
  image: string;
  text: string;
}

export class PerceptionError extends Error {
  status: number;
  hint: string;
  constructor(message: string, status = 0, hint = '') {
    super(message);
    this.name = 'PerceptionError';
    this.status = status;
    this.hint = hint;
  }
}

type Config = Record<string, unknown>;

/**
 * Richest request first. PNG must be asked for explicitly: opaque images come
 * back as JPEG otherwise, and compression smears the encoded values.
 */
export function fullConfig(aspect: string, imageSize: string): Config {
  return {
    responseModalities: ['IMAGE', 'TEXT'],
    responseFormat: { image: { mimeType: 'IMAGE_PNG' } },
    imageConfig: { aspectRatio: aspect, imageSize },
    thinkingConfig: { thinkingLevel: 'HIGH' },
  };
}

/** Which optional field to give up after a 400. Null when there is nothing left to drop. */
export function relaxConfig(config: Config, message: string): Config | null {
  const drop = (key: string): Config => {
    const next = { ...config };
    delete next[key];
    return next;
  };
  const m = message.toLowerCase();
  const image = config.imageConfig as Record<string, unknown> | undefined;
  const blame: [RegExp, string][] = [
    [/response_?format|mime_?type/, 'responseFormat'],
    [/thinking/, 'thinkingConfig'],
    [/image_?size/, 'imageSize'],
    [/image_?config|aspect_?ratio/, 'imageConfig'],
    [/modalit/, 'responseModalities'],
  ];
  for (const [re, key] of blame) {
    if (!re.test(m)) continue;
    if (key === 'imageSize' && image?.imageSize) {
      return { ...config, imageConfig: { aspectRatio: image.aspectRatio } };
    }
    if (key in config) return drop(key);
  }
  for (const key of ['responseFormat', 'thinkingConfig', 'imageConfig', 'responseModalities']) {
    if (key in config) return drop(key);
  }
  return null;
}

function explain(status: number, message: string, model: string): PerceptionError {
  const m = message.toLowerCase();
  if (m.includes('api key') || status === 401) {
    return new PerceptionError('That API key was not accepted.', status, 'Check the key in Settings. You can create one at aistudio.google.com/apikey.');
  }
  if (status === 403) return new PerceptionError('This key does not have access to the model.', status, `Make sure billing and the Gemini API are enabled for "${model}".`);
  if (status === 404) return new PerceptionError(`Model "${model}" was not found.`, status, 'Pick gemini-nano-banana-3 in Settings, or check the custom model ID.');
  if (status === 429) return new PerceptionError('Rate limit reached.', status, 'Wait a minute and scan again, or check your plan in AI Studio.');
  if (status >= 500) return new PerceptionError('Gemini is having trouble right now.', status, 'This is usually brief. Try the scan again.');
  return new PerceptionError(message || `Request failed (${status}).`, status, '');
}

interface Part {
  text?: string;
  thought?: boolean;
  inlineData?: { mimeType?: string; data?: string };
  inline_data?: { mime_type?: string; data?: string };
}

/** Pull the final image and text out of a generateContent response, ignoring thought drafts. */
export function readResponse(json: unknown): { image: string | null; text: string; reason: string } {
  const body = json as {
    candidates?: { content?: { parts?: Part[] }; finishReason?: string; finishMessage?: string }[];
    promptFeedback?: { blockReason?: string };
  };
  const cand = body.candidates?.[0];
  let image: string | null = null;
  let text = '';
  for (const part of cand?.content?.parts ?? []) {
    if (part.thought) continue;
    const data = part.inlineData?.data ?? part.inline_data?.data;
    const mime = part.inlineData?.mimeType ?? part.inline_data?.mime_type ?? 'image/png';
    if (data && mime.startsWith('image/')) image = `data:${mime};base64,${data}`;
    if (part.text) text += part.text;
  }
  const reason = body.promptFeedback?.blockReason ?? cand?.finishMessage ?? cand?.finishReason ?? '';
  return { image, text, reason };
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });

/** Run one perception pass over a JPEG or PNG data URL. */
export async function runPass(photo: string, pass: PassId, opts: ScanOptions): Promise<PassResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const comma = photo.indexOf(',');
  const mimeType = /^data:([^;]+)/.exec(photo)?.[1] ?? 'image/jpeg';
  const contents = [{ role: 'user', parts: [{ inlineData: { mimeType, data: photo.slice(comma + 1) } }, { text: buildPrompt(pass) }] }];
  let config: Config | null = fullConfig(opts.aspect, opts.imageSize);
  let transient = 0;
  let empty = 0;
  for (let attempt = 0; attempt < 10 && config; attempt++) {
    const request = { contents, generationConfig: config };
    let res: Response;
    try {
      res = opts.useProxy
        ? await fetchFn(PROXY_PATH, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(opts.apiKey ? { 'x-gemini-key': opts.apiKey } : {}) },
            body: JSON.stringify({ model: opts.model, request }),
            signal: opts.signal,
          })
        : await fetchFn(`${API_ROOT}/${encodeURIComponent(opts.model)}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': opts.apiKey },
            body: JSON.stringify(request),
            signal: opts.signal,
          });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      throw new PerceptionError('Could not reach Gemini.', 0, 'Check your connection and try again.');
    }
    const json: unknown = await res.json().catch(() => ({}));
    if (res.ok) {
      const { image, text, reason } = readResponse(json);
      if (image) return { pass, image, text };
      // the model occasionally answers in words; ask once more before giving up
      if (empty++ < 1) continue;
      throw new PerceptionError('The model did not return an image.', res.status, reason ? `Reason given: ${reason}.` : 'Try a clearer photo, or scan again.');
    }
    const message = (json as { error?: { message?: string } }).error?.message ?? '';
    if (res.status === 400 && !/api key/i.test(message)) {
      const next: Config | null = relaxConfig(config, message);
      if (!next) throw explain(res.status, message, opts.model);
      config = next;
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && transient < 2) {
      transient++;
      await wait(1500 * 2 ** transient, opts.signal);
      continue;
    }
    throw explain(res.status, message, opts.model);
  }
  throw new PerceptionError('The model rejected every request format.', 400, 'Try gemini-nano-banana-3 in Settings.');
}

/** All three passes at once. */
export async function runScan(photo: string, opts: ScanOptions, onPass: (r: PassResult) => void): Promise<Record<PassId, PassResult>> {
  const inner = new AbortController();
  const relay = () => inner.abort();
  opts.signal?.addEventListener('abort', relay);
  try {
    const done = await Promise.all(
      PASSES.map(async ({ id }) => {
        const r = await runPass(photo, id, { ...opts, signal: inner.signal });
        onPass(r);
        return r;
      }),
    );
    return Object.fromEntries(done.map((r) => [r.pass, r])) as Record<PassId, PassResult>;
  } catch (e) {
    inner.abort(); // one failed pass makes the other two pointless
    throw e;
  } finally {
    opts.signal?.removeEventListener('abort', relay);
  }
}

/** Best-effort read of the object list that accompanies the material map. */
export function parseItems(text: string): { scene: string; items: SceneItem[] } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return { scene: '', items: [] };
  try {
    const json = JSON.parse(text.slice(start, end + 1)) as {
      scene?: unknown;
      objects?: { label?: unknown; material?: unknown; box_2d?: unknown }[];
    };
    const items: SceneItem[] = [];
    for (const o of Array.isArray(json.objects) ? json.objects : []) {
      const b = o.box_2d;
      if (typeof o.label !== 'string' || !Array.isArray(b) || b.length !== 4 || !b.every((v) => Number.isFinite(v))) continue;
      const [y0, x0, y1, x1] = b as number[];
      const label = o.label.slice(0, 32);
      items.push({
        label: label.charAt(0).toUpperCase() + label.slice(1),
        material: typeof o.material === 'string' ? o.material.slice(0, 32) : undefined,
        box: [x0 / 1000, y0 / 1000, x1 / 1000, y1 / 1000],
      });
    }
    return { scene: typeof json.scene === 'string' ? json.scene.slice(0, 40) : '', items: items.slice(0, 16) };
  } catch {
    return { scene: '', items: [] };
  }
}

/** Does the dev server hold a key, or at least relay one? */
export async function proxyStatus(): Promise<{ available: boolean; hasKey: boolean }> {
  try {
    const res = await fetch(PROXY_PATH);
    if (!res.ok || !res.headers.get('content-type')?.includes('json')) return { available: false, hasKey: false };
    const j = (await res.json()) as { hasKey?: boolean };
    return { available: true, hasKey: !!j.hasKey };
  } catch {
    return { available: false, hasKey: false };
  }
}
