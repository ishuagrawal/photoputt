/** Scalar math, noise and signed-distance helpers for the offline demo-scene renderer. */

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (a: number, b: number, v: number) => {
  const t = sat((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

export function hash2(ix: number, iy: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function hash3(ix: number, iy: number, iz: number): number {
  return hash2(Math.imul(ix | 0, 73856093) ^ (iz | 0), Math.imul(iy | 0, 19349663) ^ Math.imul(iz | 0, 83492791));
}

export function noise2(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let fx = x - ix;
  let fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

export function fbm2(x: number, y: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2(x, y);
    const nx = x * 1.62 - y * 1.18 + 17.3;
    y = x * 1.18 + y * 1.62 + 9.1;
    x = nx;
    amp *= 0.5;
  }
  return sum;
}

/** Distance to the nearest jittered cell point, plus that cell's id. */
export function worley2(x: number, y: number): { d: number; id: number } {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let d = 9;
  let id = 0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const px = ix + i + hash2(ix + i, iy + j);
      const py = iy + j + hash2(ix + i + 57, iy + j + 113);
      const e = (px - x) * (px - x) + (py - y) * (py - y);
      if (e < d) {
        d = e;
        id = hash2(ix + i + 11, iy + j + 29);
      }
    }
  }
  return { d: Math.sqrt(d), id };
}

// ---- signed distances ----------------------------------------------------

export function sdBox(x: number, y: number, z: number, hx: number, hy: number, hz: number, r = 0): number {
  const qx = Math.abs(x) - hx + r;
  const qy = Math.abs(y) - hy + r;
  const qz = Math.abs(z) - hz + r;
  const ox = qx > 0 ? qx : 0;
  const oy = qy > 0 ? qy : 0;
  const oz = qz > 0 ? qz : 0;
  const inside = Math.max(qx, qy, qz);
  return Math.sqrt(ox * ox + oy * oy + oz * oz) + (inside < 0 ? inside : 0) - r;
}

export function sdRect2(x: number, y: number, hx: number, hy: number, r: number): number {
  const qx = Math.abs(x) - hx + r;
  const qy = Math.abs(y) - hy + r;
  const ox = qx > 0 ? qx : 0;
  const oy = qy > 0 ? qy : 0;
  const inside = qx > qy ? qx : qy;
  return Math.sqrt(ox * ox + oy * oy) + (inside < 0 ? inside : 0) - r;
}

/** Extrude a 2D distance along an axis with a rounded edge. */
export function extrude(d2: number, z: number, hz: number, r: number): number {
  const a = d2 + r;
  const b = Math.abs(z) - hz + r;
  const oa = a > 0 ? a : 0;
  const ob = b > 0 ? b : 0;
  const inside = a > b ? a : b;
  return Math.sqrt(oa * oa + ob * ob) + (inside < 0 ? inside : 0) - r;
}

/** Cylinder along z, centred, with rounded edges. */
export function sdCyl(x: number, y: number, z: number, rad: number, hz: number, r: number): number {
  return extrude(Math.sqrt(x * x + y * y) - rad, z, hz, r);
}

export function sdCapsule(
  x: number, y: number, z: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  r: number,
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const vz = bz - az;
  const px = x - ax;
  const py = y - ay;
  const pz = z - az;
  const t = sat((px * vx + py * vy + pz * vz) / (vx * vx + vy * vy + vz * vz));
  const dx = px - vx * t;
  const dy = py - vy * t;
  const dz = pz - vz * t;
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - r;
}

/** Signed distance to a closed polygon given as flat [x0,y0,x1,y1,...]. */
export function sdPoly(poly: Float64Array, x: number, y: number): number {
  const n = poly.length / 2;
  let d = Infinity;
  let sign = 1;
  for (let i = 0, j = n - 1; i < n; j = i, i++) {
    const xi = poly[i * 2];
    const yi = poly[i * 2 + 1];
    const xj = poly[j * 2];
    const yj = poly[j * 2 + 1];
    const ex = xj - xi;
    const ey = yj - yi;
    const wx = x - xi;
    const wy = y - yi;
    const t = sat((wx * ex + wy * ey) / (ex * ex + ey * ey));
    const bx = wx - ex * t;
    const by = wy - ey * t;
    const e = bx * bx + by * by;
    if (e < d) d = e;
    const c1 = y >= yi;
    const c2 = y < yj;
    const c3 = ex * wy > ey * wx;
    if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) sign = -sign;
  }
  return sign * Math.sqrt(d);
}

export function sdTorus(x: number, y: number, z: number, R: number, r: number): number {
  const q = Math.sqrt(x * x + y * y) - R;
  return Math.sqrt(q * q + z * z) - r;
}

/** Approximate ellipsoid distance (good enough to sphere-trace with a step factor). */
export function sdEllipsoid(x: number, y: number, z: number, rx: number, ry: number, rz: number): number {
  const k0 = Math.sqrt((x / rx) ** 2 + (y / ry) ** 2 + (z / rz) ** 2);
  const k1 = Math.sqrt((x / (rx * rx)) ** 2 + (y / (ry * ry)) ** 2 + (z / (rz * rz)) ** 2);
  return k1 < 1e-9 ? -Math.min(rx, ry, rz) : (k0 * (k0 - 1)) / k1;
}

export function smin(a: number, b: number, k: number): number {
  const h = sat(0.5 + (0.5 * (b - a)) / k);
  return mix(b, a, h) - k * h * (1 - h);
}

/** Row-major rotation from Z-Y-X Euler angles (radians): R = Rz * Ry * Rx. */
export function rotation(rx: number, ry: number, rz: number): number[] {
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  return [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
}

// ---- 5x7 pixel lettering for keycaps, spines and screens -----------------

const FONT: Record<string, number[]> = {
  '0': [0x3e, 0x51, 0x49, 0x45, 0x3e], '1': [0x00, 0x42, 0x7f, 0x40, 0x00], '2': [0x42, 0x61, 0x51, 0x49, 0x46],
  '3': [0x21, 0x41, 0x45, 0x4b, 0x31], '4': [0x18, 0x14, 0x12, 0x7f, 0x10], '5': [0x27, 0x45, 0x45, 0x45, 0x39],
  '6': [0x3c, 0x4a, 0x49, 0x49, 0x30], '7': [0x01, 0x71, 0x09, 0x05, 0x03], '8': [0x36, 0x49, 0x49, 0x49, 0x36],
  '9': [0x06, 0x49, 0x49, 0x29, 0x1e], ':': [0x00, 0x36, 0x36, 0x00, 0x00], '-': [0x08, 0x08, 0x08, 0x08, 0x08],
  '=': [0x14, 0x14, 0x14, 0x14, 0x14], '.': [0x00, 0x60, 0x60, 0x00, 0x00], '/': [0x20, 0x10, 0x08, 0x04, 0x02],
  A: [0x7e, 0x11, 0x11, 0x11, 0x7e], B: [0x7f, 0x49, 0x49, 0x49, 0x36], C: [0x3e, 0x41, 0x41, 0x41, 0x22],
  D: [0x7f, 0x41, 0x41, 0x22, 0x1c], E: [0x7f, 0x49, 0x49, 0x49, 0x41], F: [0x7f, 0x09, 0x09, 0x09, 0x01],
  G: [0x3e, 0x41, 0x49, 0x49, 0x7a], H: [0x7f, 0x08, 0x08, 0x08, 0x7f], I: [0x00, 0x41, 0x7f, 0x41, 0x00],
  J: [0x20, 0x40, 0x41, 0x3f, 0x01], K: [0x7f, 0x08, 0x14, 0x22, 0x41], L: [0x7f, 0x40, 0x40, 0x40, 0x40],
  M: [0x7f, 0x02, 0x0c, 0x02, 0x7f], N: [0x7f, 0x04, 0x08, 0x10, 0x7f], O: [0x3e, 0x41, 0x41, 0x41, 0x3e],
  P: [0x7f, 0x09, 0x09, 0x09, 0x06], Q: [0x3e, 0x41, 0x51, 0x21, 0x5e], R: [0x7f, 0x09, 0x19, 0x29, 0x46],
  S: [0x46, 0x49, 0x49, 0x49, 0x31], T: [0x01, 0x01, 0x7f, 0x01, 0x01], U: [0x3f, 0x40, 0x40, 0x40, 0x3f],
  V: [0x1f, 0x20, 0x40, 0x20, 0x1f], W: [0x3f, 0x40, 0x38, 0x40, 0x3f], X: [0x63, 0x14, 0x08, 0x14, 0x63],
  Y: [0x07, 0x08, 0x70, 0x08, 0x07], Z: [0x61, 0x51, 0x49, 0x45, 0x43],
};

/** 1 where the lettering is inked. Origin is the top-left of the text; v grows downward. */
export function inked(text: string, u: number, v: number, size: number): boolean {
  const px = size / 7;
  const row = Math.floor(v / px);
  if (row < 0 || row > 6 || u < 0) return false;
  const col = Math.floor(u / px);
  const ci = Math.floor(col / 6);
  if (ci >= text.length) return false;
  const g = FONT[text[ci]];
  const c = col - ci * 6;
  return !!g && c < 5 && ((g[c] >> row) & 1) === 1;
}

/** Width of a run of lettering. */
export const textWidth = (text: string, size: number) => ((text.length * 6 - 1) * size) / 7;
