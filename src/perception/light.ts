import { Role } from './materials.ts';
import type { FloorPlane, Vec3 } from './geometry.ts';
import { dot, unit } from './geometry.ts';
import type { Perception, Raster } from './types.ts';

export interface SceneLight {
  /** unit vector from the scene toward the light, camera space */
  dir: Vec3;
  /** 0..1, how confidently the photo told us */
  confidence: number;
}

/**
 * Estimate the dominant light direction by regressing photo luminance against
 * decoded normals. Luminance is first divided by the mean of its own material
 * patch, so a white mug does not read as "brightly lit".
 */
export function estimateLight(photo: Raster, p: Perception, plane: FloorPlane): SceneLight {
  const n = p.width * p.height;
  const step = Math.max(1, Math.round(Math.sqrt(n / 24000)));
  const block = 40;
  const groups = new Map<string, { i: number; lum: number }[]>();
  for (let y = 0; y < p.height; y += step) {
    for (let x = 0; x < p.width; x += step) {
      const i = y * p.width + x;
      const r = p.role[i];
      if (r === Role.Void) continue;
      const px = Math.min(photo.width - 1, Math.floor(((x + 0.5) / p.width) * photo.width));
      const py = Math.min(photo.height - 1, Math.floor(((y + 0.5) / p.height) * photo.height));
      const o = (py * photo.width + px) * 4;
      const lum = 0.3 * photo.data[o] + 0.59 * photo.data[o + 1] + 0.11 * photo.data[o + 2];
      if (lum < 8 || lum > 250) continue;
      const key = `${r}:${Math.round(p.bounce[i] * 12)}:${Math.floor(x / block)}:${Math.floor(y / block)}`;
      const g = groups.get(key);
      if (g) g.push({ i, lum });
      else groups.set(key, [{ i, lum }]);
    }
  }
  // normal equations for lum' = b . N'
  const A = [0, 0, 0, 0, 0, 0];
  const b: Vec3 = [0, 0, 0];
  let energy = 0;
  for (const g of groups.values()) {
    if (g.length < 12) continue;
    let ml = 0, mx = 0, my = 0, mz = 0;
    for (const { i, lum } of g) {
      ml += lum;
      mx += p.normals[i * 3];
      my += p.normals[i * 3 + 1];
      mz += p.normals[i * 3 + 2];
    }
    const k = 1 / g.length;
    ml *= k; mx *= k; my *= k; mz *= k;
    for (const { i, lum } of g) {
      const x = p.normals[i * 3] - mx, y = p.normals[i * 3 + 1] - my, z = p.normals[i * 3 + 2] - mz;
      const l = Math.max(-1, Math.min(1, lum / ml - 1));
      A[0] += x * x; A[1] += x * y; A[2] += x * z; A[3] += y * y; A[4] += y * z; A[5] += z * z;
      b[0] += x * l; b[1] += y * l; b[2] += z * l;
      energy += x * x + y * y + z * z;
    }
  }
  const up = plane.n;
  // sensible default: a window up and to the left
  const fallback = unit([-0.5 + up[0] * 0.8, 0.45 + up[1] * 0.8, 0.35 + up[2] * 0.8]);
  const ridge = energy * 0.02 + 1;
  const sol = solve3([A[0] + ridge, A[1], A[2], A[3] + ridge, A[4], A[5] + ridge], b);
  const mag = Math.hypot(sol[0], sol[1], sol[2]);
  const confidence = Math.min(1, (mag / 0.6) * Math.min(1, energy / 500));
  if (confidence < 0.08) return { dir: fallback, confidence: 0 };
  let dir = unit(sol);
  const w = Math.min(0.85, confidence * 1.4);
  dir = unit([dir[0] * w + fallback[0] * (1 - w), dir[1] * w + fallback[1] * (1 - w), dir[2] * w + fallback[2] * (1 - w)]);
  // keep it above the table so shadows stay believable
  const lift = dot(dir, up);
  const min = 0.5;
  if (lift < min) {
    const add = min - lift + 0.12;
    dir = unit([dir[0] + up[0] * add, dir[1] + up[1] * add, dir[2] + up[2] * add]);
  }
  return { dir, confidence };
}

/** Solve a symmetric 3x3 system [a b c; b d e; c e f] x = y. */
function solve3(m: number[], y: Vec3): Vec3 {
  const [a, b, c, d, e, f] = m;
  const det = a * (d * f - e * e) - b * (b * f - c * e) + c * (b * e - c * d);
  if (Math.abs(det) < 1e-12) return [0, 0, 0];
  const k = 1 / det;
  return [
    k * ((d * f - e * e) * y[0] + (c * e - b * f) * y[1] + (b * e - c * d) * y[2]),
    k * ((c * e - b * f) * y[0] + (a * f - c * c) * y[1] + (b * c - a * e) * y[2]),
    k * ((b * e - c * d) * y[0] + (b * c - a * e) * y[1] + (a * d - b * b) * y[2]),
  ];
}
