/**
 * Renders the built-in demo course into public/demos/<id>/.
 *
 *   node scripts/bake-demos.ts [scene-id ...] [--spp 96] [--scale 1] [--maps]
 *
 * --maps refreshes the perception maps and leaves the photos alone.
 *
 * Output per scene: photo.jpg plus depth.png, normals.png and materials.png,
 * encoded exactly like a Nano Banana 3 scan would be.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { hash2 } from '../src/demos/tracer/math.ts';
import { denoise, Tracer } from '../src/demos/tracer/render.ts';
import { SCENES } from '../src/demos/tracer/scenes.ts';
import { encodeDepth } from '../src/perception/depth.ts';
import { encodeNormal } from '../src/perception/normals.ts';

const PHOTO_W = 1920;
const PHOTO_H = 1280;
const MAP_W = 1080;
const MAP_H = 720;

interface Job {
  id: string;
  w: number;
  h: number;
  spp: number;
  worker: number;
  workers: number;
}

if (!isMainThread) {
  const job = workerData as Job;
  const scene = SCENES.find((s) => s.id === job.id)!;
  const tracer = new Tracer(scene, job.worker + 1);
  const rgb = [0, 0, 0];
  const g = new Array(7).fill(0);
  for (let y = job.worker; y < job.h; y += job.workers) {
    const row = new Float32Array(job.w * 11);
    for (let x = 0; x < job.w; x++) {
      tracer.seed((Math.imul(y, 73856093) ^ Math.imul(x, 19349663)) + 1);
      let r = 0, gg = 0, b = 0, m2 = 0, m1 = 0;
      const acc = [0, 0, 0, 0, 0, 0, 0];
      const n = Math.ceil(Math.sqrt(job.spp));
      let count = 0;
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const ju = (sx + hash2(x * 91 + sx, y * 57 + sy)) / n;
          const jv = (sy + hash2(x * 33 + sx + 7, y * 71 + sy + 3)) / n;
          rgb[0] = rgb[1] = rgb[2] = 0;
          tracer.path(x + ju, y + jv, job.w, job.h, rgb, g);
          r += rgb[0]; gg += rgb[1]; b += rgb[2];
          const l = rgb[0] * 0.3 + rgb[1] * 0.6 + rgb[2] * 0.1;
          m1 += l; m2 += l * l;
          for (let k = 0; k < 7; k++) acc[k] += g[k];
          count++;
        }
      }
      const o = x * 11;
      row[o] = r / count;
      row[o + 1] = gg / count;
      row[o + 2] = b / count;
      for (let k = 0; k < 7; k++) row[o + 3 + k] = acc[k] / count;
      row[o + 10] = Math.max(0, m2 / count - (m1 / count) ** 2) / count;
    }
    parentPort!.postMessage({ y, row }, [row.buffer]);
  }
} else {
  await main();
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name: string, fallback: number) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? Number(args[i + 1]) : fallback;
  };
  const spp = opt('spp', 100);
  const scale = opt('scale', 1);
  const ids = args.filter((a, i) => !a.startsWith('--') && !['--spp', '--scale'].includes(args[i - 1]));
  for (const scene of SCENES) {
    if (ids.length && !ids.includes(scene.id)) continue;
    const started = Date.now();
    const dir = fileURLToPath(new URL(`../public/demos/${scene.id}/`, import.meta.url));
    mkdirSync(dir, { recursive: true });
    bakeMaps(scene.id, dir);
    if (args.includes('--maps')) continue;
    const w = Math.round(PHOTO_W * scale);
    const h = Math.round(PHOTO_H * scale);
    const { color, guide, variance } = await renderPhoto(scene.id, w, h, spp);
    const clean = denoise(color, variance, guide, w, h, 4);
    writeFileSync(`${dir}photo.jpg`, develop(clean, w, h, scene.exposure));
    console.log(`${scene.id}: ${w}x${h} @ ${spp}spp in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }
}

function renderPhoto(id: string, w: number, h: number, spp: number) {
  const workers = Math.max(1, availableParallelism() - 1);
  const color = new Float32Array(w * h * 3);
  const guide = new Float32Array(w * h * 7);
  const variance = new Float32Array(w * h);
  return new Promise<{ color: Float32Array; guide: Float32Array; variance: Float32Array }>((resolve, reject) => {
    let left = h;
    for (let i = 0; i < workers; i++) {
      const job: Job = { id, w, h, spp, worker: i, workers };
      const worker = new Worker(fileURLToPath(import.meta.url), { workerData: job });
      worker.on('error', reject);
      worker.on('message', ({ y, row }: { y: number; row: Float32Array }) => {
        for (let x = 0; x < w; x++) {
          const p = y * w + x;
          for (let k = 0; k < 3; k++) color[p * 3 + k] = row[x * 11 + k];
          for (let k = 0; k < 7; k++) guide[p * 7 + k] = row[x * 11 + 3 + k];
          variance[p] = row[x * 11 + 10];
        }
        if (--left === 0) resolve({ color, guide, variance });
      });
    }
  });
}

/** Filmic tone curve, gentle vignette and grain. */
function develop(hdr: Float32Array, w: number, h: number, exposure: number): Buffer {
  const out = Buffer.alloc(w * h * 4);
  const tone = (v: number) => {
    const x = Math.max(0, v * 0.92);
    return (x * (2.2 * x + 0.06)) / (x * (2.05 * x + 0.66) + 0.16);
  };
  const srgb = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const dx = (x / w - 0.5) * 2;
      const dy = (y / h - 0.5) * 2;
      const vig = 1 - 0.13 * Math.pow(dx * dx + dy * dy, 1.3) * 0.6;
      const grain = (hash2(x, y) + hash2(x + 997, y + 31) - 1) * 0.011;
      // ease saturation the way film does as it gets bright
      const lum = hdr[i] * 0.3 + hdr[i + 1] * 0.6 + hdr[i + 2] * 0.1;
      for (let k = 0; k < 3; k++) {
        const v = srgb(Math.min(1, tone((hdr[i + k] * 0.86 + lum * 0.14) * exposure * vig))) + grain;
        out[(y * w + x) * 4 + k] = Math.max(0, Math.min(255, Math.round(v * 255)));
      }
      out[(y * w + x) * 4 + 3] = 255;
    }
  }
  return jpeg.encode({ data: out, width: w, height: h }, 88).data as Buffer;
}

function bakeMaps(id: string, dir: string) {
  const scene = SCENES.find((s) => s.id === id)!;
  const tracer = new Tracer(scene);
  const depth = new PNG({ width: MAP_W, height: MAP_H });
  const normal = new PNG({ width: MAP_W, height: MAP_H });
  const material = new PNG({ width: MAP_W, height: MAP_H });
  const boxes = new Map<string, { x0: number; y0: number; x1: number; y1: number; game: { friction: number; bounce: number; role: number }; count: number }>();
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      const o = (y * MAP_W + x) * 4;
      const p = tracer.probe(x + 0.5, y + 0.5, MAP_W, MAP_H);
      const put = (png: PNG, c: readonly number[]) => {
        png.data[o] = c[0];
        png.data[o + 1] = c[1];
        png.data[o + 2] = c[2];
        png.data[o + 3] = 255;
      };
      if (!p) {
        put(depth, [255, 255, 255]);
        put(normal, [128, 128, 255]);
        put(material, [90, 60, 250]);
        continue;
      }
      put(depth, encodeDepth(p.z));
      put(normal, encodeNormal(...p.n));
      put(material, [p.game.friction, p.game.bounce, p.game.role]);
      const b = boxes.get(p.name) ?? { x0: 1, y0: 1, x1: 0, y1: 0, game: p.game, count: 0 };
      b.x0 = Math.min(b.x0, x / MAP_W);
      b.x1 = Math.max(b.x1, (x + 1) / MAP_W);
      b.y0 = Math.min(b.y0, y / MAP_H);
      b.y1 = Math.max(b.y1, (y + 1) / MAP_H);
      b.count++;
      boxes.set(p.name, b);
    }
  }
  writeFileSync(`${dir}depth.png`, PNG.sync.write(depth));
  writeFileSync(`${dir}normals.png`, PNG.sync.write(normal));
  writeFileSync(`${dir}materials.png`, PNG.sync.write(material));
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const objects = [...boxes.entries()]
    .filter(([, b]) => b.count > 60)
    .map(([label, b]) => ({ label, box: [r3(b.x0), r3(b.y0), r3(b.x1), r3(b.y1)], friction: b.game.friction, bounce: b.game.bounce, role: b.game.role }));
  writeFileSync(`${dir}objects.json`, JSON.stringify(objects, null, 1));
}
