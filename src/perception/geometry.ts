/**
 * Camera model and dominant-plane estimation.
 *
 * Camera space: +X right, +Y up, +Z toward the viewer, camera at the origin,
 * so a pixel at depth Z sits at (a*Z, b*Z, -Z).
 */
import { Role } from './materials.ts';
import type { Perception } from './types.ts';

export type Vec3 = [number, number, number];

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export function unit(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** Small deterministic generator, so scans and shuffles are reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Camera {
  width: number;
  height: number;
  /** focal length in pixels */
  f: number;
  cx: number;
  cy: number;
}

export const DEFAULT_FOV = 50;

/** Pinhole camera whose field of view spans the longer image side. */
export function makeCamera(width: number, height: number, fovDeg = DEFAULT_FOV): Camera {
  const f = Math.max(width, height) / 2 / Math.tan((fovDeg * Math.PI) / 360);
  return { width, height, f, cx: width / 2, cy: height / 2 };
}

export function backProject(cam: Camera, u: number, v: number, z: number): Vec3 {
  return [((u - cam.cx) / cam.f) * z, (-(v - cam.cy) / cam.f) * z, -z];
}

export interface FloorPlane {
  /** unit normal, facing the camera; n . P = d on the plane */
  n: Vec3;
  d: number;
  /** what the normal map itself calls "flat" here, used as its zero reference */
  mapNormal: Vec3;
  /** share of playable pixels that agree with the plane */
  inliers: number;
  /** robust spread of playable pixels around the plane, metres */
  noise: number;
}

/** Smallest-eigenvalue eigenvector of a symmetric 3x3 matrix (Jacobi sweeps). */
export function smallestEigenvector(m: number[]): Vec3 {
  const a = [
    [m[0], m[1], m[2]],
    [m[1], m[3], m[4]],
    [m[2], m[4], m[5]],
  ];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 24; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-14) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-18) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p];
        const akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k];
        const aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p];
        const vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq;
        v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  let best = 0;
  if (a[1][1] < a[best][best]) best = 1;
  if (a[2][2] < a[best][best]) best = 2;
  return unit([v[0][best], v[1][best], v[2][best]]);
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = values.slice().sort((x, y) => x - y);
  return s[s.length >> 1];
}

/**
 * RANSAC over back-projected points, scored by both point-to-plane distance and
 * agreement with the decoded normals, then refined by weighted least squares.
 */
export function fitFloorPlane(p: Perception, cam: Camera, seed = 7): FloorPlane {
  const rnd = mulberry32(seed);
  const total = p.width * p.height;
  const stride = Math.max(1, Math.round(Math.sqrt(total / 9000)));
  const pts: Vec3[] = [];
  const nrm: Vec3[] = [];
  const wts: number[] = [];
  const collect = (accept: (role: number) => number) => {
    for (let y = stride >> 1; y < p.height; y += stride) {
      for (let x = stride >> 1; x < p.width; x += stride) {
        const i = y * p.width + x;
        const w = accept(p.role[i]);
        if (w <= 0) continue;
        pts.push(backProject(cam, x + 0.5, y + 0.5, p.depth[i]));
        nrm.push([p.normals[i * 3], p.normals[i * 3 + 1], p.normals[i * 3 + 2]]);
        wts.push(w);
      }
    }
  };
  collect((r) => (r === Role.Flat ? 1 : r === Role.Soft ? 0.5 : r === Role.Ramp ? 0.15 : 0));
  if (pts.length < 60) {
    pts.length = nrm.length = wts.length = 0;
    collect(() => 1);
  }
  const zMed = median(pts.map((q) => -q[2]));
  const tol = Math.max(0.004, zMed * 0.012);

  let best: { n: Vec3; d: number; score: number } = { n: [0, 0, 1], d: -zMed, score: -1 };
  for (let it = 0; it < 420; it++) {
    const a = pts[Math.floor(rnd() * pts.length)];
    const b = pts[Math.floor(rnd() * pts.length)];
    const c = pts[Math.floor(rnd() * pts.length)];
    const raw = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
    const len = Math.hypot(raw[0], raw[1], raw[2]);
    if (len < 1e-7) continue;
    let n = scale(raw, 1 / len);
    if (dot(n, a) > 0) n = scale(n, -1); // face the camera
    if (n[2] < 0.05) continue;
    const d = dot(n, a);
    let score = 0;
    for (let i = 0; i < pts.length; i += 2) {
      const e = Math.abs(dot(n, pts[i]) - d) / tol;
      if (e >= 1) continue;
      const agree = Math.max(0, dot(n, nrm[i]));
      score += wts[i] * (1 - e * e) * (0.4 + 0.6 * agree ** 8);
    }
    if (score > best.score) best = { n, d, score };
  }

  // weighted least squares on the consensus set
  let { n, d } = best;
  for (let pass = 0; pass < 4; pass++) {
    const band = tol * (pass === 0 ? 1.5 : 1);
    let w = 0, mx = 0, my = 0, mz = 0;
    const weight = pts.map((q, i) => {
      const e = Math.abs(dot(n, q) - d) / band;
      if (e >= 1) return 0;
      const agree = Math.max(0, dot(n, nrm[i]));
      const k = wts[i] * (1 - e * e) ** 2 * (0.3 + 0.7 * agree ** 6);
      w += k;
      mx += q[0] * k;
      my += q[1] * k;
      mz += q[2] * k;
      return k;
    });
    if (w < 1e-6) break;
    mx /= w;
    my /= w;
    mz /= w;
    const m = [0, 0, 0, 0, 0, 0];
    pts.forEach((q, i) => {
      const k = weight[i];
      if (!k) return;
      const x = q[0] - mx, y = q[1] - my, z = q[2] - mz;
      m[0] += k * x * x;
      m[1] += k * x * y;
      m[2] += k * x * z;
      m[3] += k * y * y;
      m[4] += k * y * z;
      m[5] += k * z * z;
    });
    let next = smallestEigenvector(m.map((v) => v / w));
    if (dot(next, [mx, my, mz]) > 0) next = scale(next, -1);
    n = next;
    d = dot(n, [mx, my, mz]);
  }

  // consensus of the normal map over the same inliers
  let sum: Vec3 = [0, 0, 0];
  let inW = 0, allW = 0;
  const dist: number[] = [];
  pts.forEach((q, i) => {
    const e = dot(n, q) - d;
    allW += wts[i];
    if (Math.abs(e) < tol * 1.5) {
      inW += wts[i];
      dist.push(Math.abs(e));
      if (dot(n, nrm[i]) > 0.7) sum = add(sum, scale(nrm[i], wts[i]));
    }
  });
  // second pass: keep only normals close to that mean, so object sides do not tilt it
  let mapNormal: Vec3 = dot(sum, sum) > 1e-6 ? unit(sum) : n;
  for (let pass = 0; pass < 2; pass++) {
    let s2: Vec3 = [0, 0, 0];
    pts.forEach((q, i) => {
      if (Math.abs(dot(n, q) - d) < tol * 1.5 && dot(mapNormal, nrm[i]) > 0.985) s2 = add(s2, scale(nrm[i], wts[i]));
    });
    if (dot(s2, s2) > 1e-6) mapNormal = unit(s2);
  }
  return { n, d, mapNormal, inliers: allW ? inW / allW : 0, noise: median(dist) * 1.48 };
}

/** Rotation matrix (row-major) taking unit vector a onto unit vector b. */
export function rotationBetween(a: Vec3, b: Vec3): number[] {
  const v = cross(a, b);
  const c = dot(a, b);
  if (c > 0.999999) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const k = 1 / (1 + c);
  return [
    v[0] * v[0] * k + c, v[0] * v[1] * k - v[2], v[0] * v[2] * k + v[1],
    v[1] * v[0] * k + v[2], v[1] * v[1] * k + c, v[1] * v[2] * k - v[0],
    v[2] * v[0] * k - v[1], v[2] * v[1] * k + v[0], v[2] * v[2] * k + c,
  ];
}

/** Maps between the photo and the playing surface. All lengths in course units. */
export class Frame {
  readonly cam: Camera;
  readonly n: Vec3;
  readonly d: number;
  readonly origin: Vec3;
  readonly ex: Vec3;
  readonly ey: Vec3;
  /** course units per metre */
  readonly unitsPerMetre: number;
  /** rotates the normal map's idea of flat onto the fitted plane */
  readonly align: number[];

  constructor(cam: Camera, plane: FloorPlane, unitsPerMetre: number) {
    this.cam = cam;
    this.n = plane.n;
    this.unitsPerMetre = unitsPerMetre;
    this.d = plane.d * unitsPerMetre;
    const n = plane.n;
    const t = -this.d / Math.max(0.05, n[2]);
    this.origin = [0, 0, -t];
    this.ex = unit([1 - n[0] * n[0], -n[0] * n[1], -n[0] * n[2]]);
    this.ey = cross(n, this.ex);
    this.align = rotationBetween(plane.mapNormal, n);
  }

  /** Camera-space point of a pixel at metric depth, in course units. */
  point(u: number, v: number, metres: number): Vec3 {
    return backProject(this.cam, u, v, metres * this.unitsPerMetre);
  }

  /** Camera space -> (x, y, height) on the course. */
  toCourse(p: Vec3): Vec3 {
    const r: Vec3 = [p[0] - this.origin[0], p[1] - this.origin[1], p[2] - this.origin[2]];
    return [dot(r, this.ex), dot(r, this.ey), dot(this.n, p) - this.d];
  }

  /** Course (x, y, height) -> camera space. */
  toCamera(x: number, y: number, h: number): Vec3 {
    const { origin: o, ex, ey, n } = this;
    return [
      o[0] + ex[0] * x + ey[0] * y + n[0] * h,
      o[1] + ex[1] * x + ey[1] * y + n[1] * h,
      o[2] + ex[2] * x + ey[2] * y + n[2] * h,
    ];
  }

  /** Course point -> pixel (map resolution), with pixels-per-unit at that depth. */
  project(x: number, y: number, h: number): { u: number; v: number; z: number; scale: number } {
    const p = this.toCamera(x, y, h);
    const z = Math.max(1e-4, -p[2]);
    return { u: this.cam.cx + (p[0] / z) * this.cam.f, v: this.cam.cy - (p[1] / z) * this.cam.f, z, scale: this.cam.f / z };
  }

  /** Pixel -> course point on the plane raised by h, or null above the horizon. */
  unproject(u: number, v: number, h = 0): { x: number; y: number; z: number } | null {
    const ray: Vec3 = [(u - this.cam.cx) / this.cam.f, -(v - this.cam.cy) / this.cam.f, -1];
    const den = dot(this.n, ray);
    if (den > -1e-5) return null;
    const z = (this.d + h) / den;
    if (z <= 0) return null;
    const c = this.toCourse(scale(ray, z));
    return { x: c[0], y: c[1], z };
  }

  /** Screen-space Jacobian at a course point: pixels moved per unit of x and y. */
  jacobian(x: number, y: number, h: number): { ux: number; uy: number; vx: number; vy: number } {
    const e = 1e-3;
    const a = this.project(x - e, y, h), b = this.project(x + e, y, h);
    const c = this.project(x, y - e, h), d = this.project(x, y + e, h);
    return { ux: (b.u - a.u) / (2 * e), uy: (d.u - c.u) / (2 * e), vx: (b.v - a.v) / (2 * e), vy: (d.v - c.v) / (2 * e) };
  }

  /** Decoded camera-space normal -> course frame, where +Z is straight up off the table. */
  normalToCourse(nx: number, ny: number, nz: number): Vec3 {
    const R = this.align;
    const a: Vec3 = [
      R[0] * nx + R[1] * ny + R[2] * nz,
      R[3] * nx + R[4] * ny + R[5] * nz,
      R[6] * nx + R[7] * ny + R[8] * nz,
    ];
    return [dot(a, this.ex), dot(a, this.ey), dot(a, this.n)];
  }
}
