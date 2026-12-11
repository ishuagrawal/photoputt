/** Map edges: phantom bumpers, map resizing, and the depth contract with the baked demos. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SCENES } from '../src/demos/tracer/scenes.ts';
import { Tracer } from '../src/demos/tracer/render.ts';
import { loadMap } from '../src/game/scan.ts';
import { decodeMaps } from '../src/perception/decode.ts';
import { decodeDepth, depthAnchors, encodeDepth } from '../src/perception/depth.ts';
import { decodeFriction, Role } from '../src/perception/materials.ts';
import { encodeNormal } from '../src/perception/normals.ts';
import { buildPrompt } from '../src/perception/prompts.ts';
import type { Raster } from '../src/perception/types.ts';
import { DEMOS, readPng } from './helpers.ts';

const W = 120, H = 80;
const FLAT = [90, 110, 20], RAMP = [90, 110, 85], WALL = [60, 185, 155], SOFT = [220, 30, 210], VOID = [90, 60, 250];
type RGB = readonly number[];

function raster(w: number, h: number, at: (x: number, y: number) => RGB): Raster {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([...at(x, y), 255], (y * w + x) * 4);
  return { width: w, height: h, data };
}

/** Decode a material picture over a desk seen from straight above, with void pixels far below it. */
function decode(at: (x: number, y: number) => RGB, scale = 1, deep = (x: number, y: number) => at(x, y)[2] > 230) {
  const far = encodeDepth(2), near = encodeDepth(1), up = encodeNormal(0, 0, 1);
  return decodeMaps({
    depth: raster(W, H, (x, y) => (deep(x, y) ? far : near)),
    normals: raster(W, H, () => up),
    materials: raster(W / scale, H / scale, at),
  }, W, H);
}
const count = (role: Uint8Array, r: number) => role.reduce((n, v) => n + (v === r ? 1 : 0), 0);

describe('phantom bumpers', () => {
  const edges: [string, RGB, RGB][] = [['flat to void', FLAT, VOID], ['flat to soft', FLAT, SOFT], ['soft to void', SOFT, VOID], ['ramp to void', RAMP, VOID]];
  const lines: [string, (x: number, y: number) => number][] = [
    ['upright', (x) => x - 60], ['level', (_x, y) => y - 40], ['diagonal', (x, y) => x - y - 10], ['shallow', (x, y) => Math.round(y - 20 - x * 0.3)],
    ['stepped', (x, y) => y - 30 - Math.floor(x / 20)],
  ];
  for (const [name, a, b] of edges) {
    it(`are stripped from a ${name} edge at any angle`, () => {
      for (const [, side] of lines) for (const thick of [1, 2]) for (const [p, q] of [[a, b], [b, a]]) {
        const { role } = decode((x, y) => (side(x, y) < 0 ? p : side(x, y) < thick ? WALL : q));
        expect(count(role, Role.Bumper)).toBe(0);
      }
    });
  }

  it('are stripped from a really blurred edge, in-between roles and all', () => {
    const mix = (k: number) => FLAT.map((v, i) => v + (VOID[i] - v) * k);
    const { role } = decode((x) => mix(Math.max(0, Math.min(1, (x - 58) / 4))));
    expect(count(role, Role.Bumper)).toBe(0);
  });

  it('are stripped from around a cable', () => {
    const { role } = decode((x, y) => (y === 40 || y === 41 ? SOFT : y === 39 || y === 42 ? WALL : (void x, FLAT)));
    expect(count(role, Role.Bumper)).toBe(0);
    expect(role[40 * W + 60]).toBe(Role.Soft);
  });

  it('are stripped when a small map is magnified', () => {
    const { role } = decode((x) => (x < 30 ? FLAT : x < 31 ? WALL : VOID), 2, (x) => x >= 62);
    expect(count(role, Role.Bumper)).toBe(0);
  });

  it('become the side they are level with, feel included', () => {
    const p = decode((x) => (x < 60 ? FLAT : x < 62 ? WALL : VOID), 1, (x) => x >= 61);
    expect(p.role[40 * W + 60]).toBe(Role.Flat);
    expect(p.friction[40 * W + 60]).toBeCloseTo(decodeFriction(FLAT[0]), 6);
    expect(p.role[40 * W + 61]).toBe(Role.Void);
  });
});

describe('real thin obstacles', () => {
  const shapes: [string, (x: number, y: number) => boolean][] = [
    ['upright', (x) => x === 60 || x === 61], ['level', (_x, y) => y === 40 || y === 41], ['one pixel wide', (x) => x === 60],
    ['diagonal', (x, y) => x - y >= 10 && x - y < 13],
  ];
  for (const [name, on] of shapes) {
    it(`stay put on a flat desk (${name})`, () => {
      const { role } = decode((x, y) => (on(x, y) ? WALL : FLAT));
      for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) expect(role[y * W + x] === Role.Bumper).toBe(on(x, y));
    });
  }

  it('stay put leaning from desk to keyboard, or lying on a cloth', () => {
    for (const [a, b] of [[FLAT, RAMP], [SOFT, SOFT]]) {
      const { role } = decode((x) => (x < 60 ? a : x < 62 ? WALL : b));
      expect(count(role, Role.Bumper)).toBe(2 * H);
    }
  });

  it('survive poking out over the edge of the desk', () => {
    const { role } = decode((x, y) => (x === 60 || x === 61 ? WALL : y < 30 ? VOID : FLAT));
    for (let y = 30; y < H; y++) expect(role[y * W + 60]).toBe(Role.Bumper);
  });

  it('are not shaved when they stand wide at the edge', () => {
    const { role } = decode((x, y) => (x > 40 && x < 80 && y >= 26 && y < 34 ? WALL : y < 30 ? VOID : FLAT));
    expect(count(role, Role.Bumper)).toBeGreaterThan(39 * 8 - 12);
  });
});

describe('map loading', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('never blends material codes, and still blends the rest', async () => {
    const seen: { imageSmoothingEnabled: boolean; imageSmoothingQuality: string; size: number[] }[] = [];
    vi.stubGlobal('createImageBitmap', async () => ({ width: 2048, height: 1365, close: () => {} }));
    vi.stubGlobal('document', {
      createElement: () => {
        const ctx = { imageSmoothingEnabled: true, imageSmoothingQuality: 'low', size: [] as number[], drawImage: (_s: unknown, _x: number, _y: number, w: number, h: number) => { ctx.size = [w, h]; }, getImageData: () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }) };
        seen.push(ctx);
        return { width: 0, height: 0, getContext: () => ctx };
      },
    });
    const png = new Blob([], { type: 'image/png' });
    await loadMap(png, 'discrete');
    await loadMap(png);
    expect(seen.map((s) => s.imageSmoothingEnabled)).toEqual([false, true]);
    expect(seen[1].imageSmoothingQuality).toBe('high');
    expect(seen[0].size).toEqual([1280, 853]);
  });
});

describe('the depth contract', () => {
  it('asks for distance along the optical axis', () => {
    const text = buildPrompt('depth');
    expect(text).toContain('perpendicular distance from the camera plane');
    expect(text).toContain('along the optical axis');
    expect(text).not.toContain('linearly between');
  });

  it('only quotes anchors the decoder agrees with, in order', () => {
    const anchors = [...depthAnchors().matchAll(/\((\d+),(\d+),(\d+)\) at ([\d.]+)m/g)].map((m) => m.slice(1).map(Number));
    expect(anchors.length).toBe(17);
    let last = -1;
    for (const [r, g, b, z] of anchors) {
      expect(Math.abs(decodeDepth(r, g, b) - z)).toBeLessThan(0.006);
      expect(z).toBeGreaterThan(last);
      last = z;
    }
  });

  for (const id of DEMOS) {
    it(`still reads the baked ${id} depth as metres`, () => {
      const map = readPng(new URL(`../public/demos/${id}/depth.png`, import.meta.url).pathname);
      const tracer = new Tracer(SCENES.find((s) => s.id === id)!);
      for (let y = 20; y < map.height; y += 61) {
        for (let x = 20; x < map.width; x += 61) {
          const truth = tracer.probe(x + 0.5, y + 0.5, map.width, map.height);
          if (!truth || truth.z > 4.8) continue;
          const i = (y * map.width + x) * 4;
          expect(Math.abs(decodeDepth(map.data[i], map.data[i + 1], map.data[i + 2]) - truth.z)).toBeLessThan(Math.max(0.0015, truth.z * 0.003));
        }
      }
    });
  }
});
