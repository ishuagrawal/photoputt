/**
 * Quick local preview: rough depth, normals and materials from colour alone.
 *
 * This exists so a photo can be tried without an API key. It finds the
 * dominant surface by colour clustering and treats what stands out as
 * obstacles. It cannot see true 3D; the Nano Banana 3 scan can.
 */
import { encodeDepth } from './depth.ts';
import { encodeNormal } from './normals.ts';
import { resizeArea, fitSize } from './raster.ts';
import type { MapSet, Raster } from './types.ts';
import { makeCamera, mulberry32 } from './geometry.ts';

export type PhotoAngle = 'top' | 'angled';

function toLab(r: number, g: number, b: number): [number, number, number] {
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const R = f(r), G = f(g), B = f(b);
  const h = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = h((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.9505);
  const y = h(0.2126 * R + 0.7152 * G + 0.0722 * B);
  const z = h((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.089);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

function morph(mask: Uint8Array, w: number, h: number, radius: number, grow: boolean): Uint8Array {
  let src = mask;
  for (let k = 0; k < radius; k++) {
    const out = src.slice();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const near =
          (x > 0 && src[i - 1] === (grow ? 1 : 0)) || (x < w - 1 && src[i + 1] === (grow ? 1 : 0)) ||
          (y > 0 && src[i - w] === (grow ? 1 : 0)) || (y < h - 1 && src[i + w] === (grow ? 1 : 0));
        if (near) out[i] = grow ? 1 : 0;
      }
    }
    src = out;
  }
  return src;
}

interface Blob {
  area: number;
  x0: number; y0: number; x1: number; y1: number;
  l: number; a: number; b: number;
  rough: number;
  bright: number;
}

export function heuristicMaps(photo: Raster, angle: PhotoAngle, fovDeg?: number): MapSet {
  const [w, h] = fitSize(photo.width, photo.height, 320);
  const px = resizeArea(photo, w, h).data;
  const n = w * h;
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const [l, a, b] = toLab(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
    L[i] = l; A[i] = a; B[i] = b;
  }

  // ---- k-means on chromaticity, which a shadow barely changes, plus a little lightness
  const U = new Float32Array(n), V = new Float32Array(n), W = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = px[i * 4] + 10, g = px[i * 4 + 1] + 10, b = px[i * 4 + 2] + 10;
    U[i] = Math.log(r / g) * 2;
    V[i] = Math.log(b / g) * 2;
    W[i] = L[i] * 0.011;
  }
  const K = 9;
  const rnd = mulberry32(5);
  const centres: number[][] = [];
  // k-means++ style seeding: spread the starting colours out
  for (let k = 0; k < K; k++) {
    let best = [0, 0, 0], far = -1;
    for (let t = 0; t < 60; t++) {
      const i = Math.floor(rnd() * n);
      const c = [U[i], V[i], W[i]];
      const d = k === 0 ? 1 : Math.min(...centres.map((q) => (q[0] - c[0]) ** 2 + (q[1] - c[1]) ** 2 + (q[2] - c[2]) ** 2));
      if (d > far) { far = d; best = c; }
    }
    centres.push(best);
  }
  const lab = new Uint8Array(n);
  for (let it = 0; it < 14; it++) {
    const sum = centres.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      let best = 0, bd = Infinity;
      for (let k = 0; k < K; k++) {
        const c = centres[k];
        const d = (U[i] - c[0]) ** 2 + (V[i] - c[1]) ** 2 + (W[i] - c[2]) ** 2;
        if (d < bd) { bd = d; best = k; }
      }
      lab[i] = best;
      const q = sum[best];
      q[0] += U[i]; q[1] += V[i]; q[2] += W[i]; q[3]++;
    }
    sum.forEach((q, k) => { if (q[3]) centres[k] = [q[0] / q[3], q[1] / q[3], q[2] / q[3]]; });
  }
  // the surface is the family of colours that dominates, favouring where desks and floors sit
  const votes = new Float64Array(K);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const cx = 1 - Math.abs(x / w - 0.5);
      votes[lab[y * w + x]] += (angle === 'angled' ? 0.25 + (y / h) * 1.2 : 1) * cx;
    }
  }
  const family = (m: number) => {
    const c = centres[m];
    const sat = Math.hypot(c[0], c[1]);
    return centres.map((q) => {
      const chroma = Math.hypot(q[0] - c[0], q[1] - c[1]);
      const dark = Math.abs(q[2] - c[2]) / 0.011;
      // a coloured surface can be told from black and white things even across a shadow edge
      return sat > 0.45 ? chroma < 0.2 + sat * 0.18 && dark < 42 : chroma < 0.2 && dark < 15;
    });
  };
  let main = 0, top = -1;
  for (let k = 0; k < K; k++) {
    const total = family(k).reduce((t, yes, j) => t + (yes ? votes[j] : 0), 0) + votes[k] * 0.5;
    if (total > top) { top = total; main = k; }
  }
  const surface = new Set(family(main).flatMap((yes, j) => (yes ? [j] : [])));
  let objects = new Uint8Array(n);
  for (let i = 0; i < n; i++) objects[i] = surface.has(lab[i]) ? 0 : 1;
  objects = morph(objects, w, h, 1, false) as Uint8Array<ArrayBuffer>;
  objects = morph(objects, w, h, 3, true) as Uint8Array<ArrayBuffer>;
  objects = morph(objects, w, h, 2, false) as Uint8Array<ArrayBuffer>;

  // pockets of "surface" trapped inside an object are part of the object
  const seen = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    if (objects[s] || seen[s]) continue;
    const list = [s];
    seen[s] = 1;
    for (let q = 0; q < list.length; q++) {
      const i = list[q];
      const x = i % w;
      for (const d of [x > 0 ? -1 : 0, x < w - 1 ? 1 : 0, -w, w]) {
        const j = i + d;
        if (!d || j < 0 || j >= n || objects[j] || seen[j]) continue;
        seen[j] = 1;
        list.push(j);
      }
    }
    if (list.length < n * 0.012) for (const i of list) objects[i] = 1;
  }

  // ---- connected things
  const id = new Int32Array(n).fill(-1);
  const blobs: Blob[] = [];
  const members: number[][] = [];
  for (let s = 0; s < n; s++) {
    if (!objects[s] || id[s] >= 0) continue;
    const list = [s];
    id[s] = blobs.length;
    for (let q = 0; q < list.length; q++) {
      const i = list[q];
      const x = i % w;
      for (const d of [x > 0 ? -1 : 0, x < w - 1 ? 1 : 0, -w, w]) {
        const j = i + d;
        if (!d || j < 0 || j >= n || !objects[j] || id[j] >= 0) continue;
        id[j] = blobs.length;
        list.push(j);
      }
    }
    const b: Blob = { area: list.length, x0: w, y0: h, x1: 0, y1: 0, l: 0, a: 0, b: 0, rough: 0, bright: 0 };
    for (const i of list) {
      const x = i % w, y = Math.floor(i / w);
      b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x);
      b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y);
      b.l += L[i]; b.a += A[i]; b.b += B[i];
      if (x < w - 1 && y < h - 1) b.rough += Math.abs(L[i] - L[i + 1]) + Math.abs(L[i] - L[i + w]);
      if (L[i] > 88) b.bright++;
    }
    b.l /= b.area; b.a /= b.area; b.b /= b.area; b.rough /= b.area; b.bright /= b.area;
    blobs.push(b);
    members.push(list);
  }

  // how textured is the surface itself?
  let tex = 0, texN = 0;
  for (let i = 0; i < n - w - 1; i++) {
    if (objects[i]) continue;
    tex += Math.abs(L[i] - L[i + 1]) + Math.abs(L[i] - L[i + w]);
    texN++;
  }
  tex /= Math.max(1, texN);
  const baseFriction = tex < 0.9 ? 60 : tex < 3 ? 90 : tex < 6 ? 130 : 190;

  // ---- paint the three maps
  const cam = makeCamera(w, h, fovDeg);
  const pitch = angle === 'top' ? Math.PI / 2 : (40 * Math.PI) / 180;
  const up: [number, number, number] = [0, Math.cos(pitch), Math.sin(pitch)];
  const D = 0.9;
  const depth = new Float32Array(n);
  const normal = new Float32Array(n * 3);
  const mat = new Uint8ClampedArray(n * 3);
  for (let i = 0; i < n; i++) {
    const x = i % w, y = Math.floor(i / w);
    const ray = [(x + 0.5 - cam.cx) / cam.f, -(y + 0.5 - cam.cy) / cam.f, -1];
    const den = up[1] * ray[1] + up[2] * ray[2];
    depth[i] = den < -0.05 ? Math.min(4.8, -D / den) : 4.8;
    normal.set(up, i * 3);
    mat.set([baseFriction, 110, depth[i] > 4 ? 250 : 20], i * 3);
  }
  blobs.forEach((b, k) => {
    if (b.area < n * 0.0012) return;
    const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1;
    const fill = b.area / (bw * bh);
    const touches = (b.x0 === 0 ? 1 : 0) + (b.x1 === w - 1 ? 1 : 0) + (b.y0 === 0 ? 1 : 0);
    // big, calm and boxy usually means a mat, pad or sheet of paper lying flat
    const mat2 = b.area > n * 0.035 && fill > 0.7 && b.rough < 4 && touches < 2;
    const list = members[k];
    const edge = new Int32Array(n).fill(0);
    if (!mat2) {
      // distance from the blob's edge, for rounded-over normals
      let ring = list.filter((i) => {
        const x = i % w;
        return x === 0 || x === w - 1 || i < w || i >= n - w || id[i - 1] !== k || id[i + 1] !== k || id[i - w] !== k || id[i + w] !== k;
      });
      ring.forEach((i) => { edge[i] = 1; });
      for (let d = 2; ring.length && d < 40; d++) {
        const next: number[] = [];
        for (const i of ring) for (const j of [i - 1, i + 1, i - w, i + w]) {
          if (j >= 0 && j < n && id[j] === k && !edge[j]) { edge[j] = d; next.push(j); }
        }
        ring = next;
      }
    }
    const chroma = Math.hypot(b.a, b.b);
    const friction = mat2 ? (b.l < 45 ? 210 : 160) : 70;
    const bounce = mat2 ? 35 : b.bright > 0.03 ? 190 : chroma > 45 ? 225 : b.l < 30 ? 160 : 125;
    for (const i of list) {
      mat.set([friction, bounce, mat2 ? 20 : 155], i * 3);
      if (mat2) continue;
      depth[i] *= 1 - 0.05 * Math.min(1, edge[i] / 4);
      const x = i % w, y = Math.floor(i / w);
      const at = (xx: number, yy: number) => (xx >= 0 && yy >= 0 && xx < w && yy < h && id[yy * w + xx] === k ? edge[yy * w + xx] : 0);
      const gx = at(x - 2, y) - at(x + 2, y);
      const gy = at(x, y + 2) - at(x, y - 2);
      const g = Math.hypot(gx, gy);
      if (edge[i] <= 5 && g > 0) {
        const t = 0.85 * (1 - edge[i] / 7);
        const nx = (gx / g) * t, ny = (gy / g) * t;
        const v: [number, number, number] = [up[0] * (1 - t) + nx, up[1] * (1 - t) + ny, up[2] * (1 - t * 0.6)];
        const l = Math.hypot(...v);
        normal.set([v[0] / l, v[1] / l, v[2] / l], i * 3);
      }
    }
  });

  const raster = (paint: (i: number) => readonly number[]): Raster => {
    const data = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      const c = paint(i);
      data[i * 4] = c[0];
      data[i * 4 + 1] = c[1];
      data[i * 4 + 2] = c[2];
      data[i * 4 + 3] = 255;
    }
    return { width: w, height: h, data };
  };
  return {
    depth: raster((i) => encodeDepth(depth[i])),
    normals: raster((i) => encodeNormal(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2])),
    materials: raster((i) => [mat[i * 3], mat[i * 3 + 1], mat[i * 3 + 2]]),
  };
}

/** Plausible materials when only depth and normals were supplied. */
export function materialsFromPhoto(photo: Raster): Raster {
  return heuristicMaps(photo, 'top').materials;
}
