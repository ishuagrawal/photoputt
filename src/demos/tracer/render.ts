/**
 * Offline path tracer for the built-in demo courses.
 *
 * Scenes are mixtures of exact boxes and signed-distance solids, lit by a
 * window, softboxes and a sky dome. The same primary rays that make the photo
 * also yield exact depth, normal and material maps, so the demos exercise the
 * identical decode path a Nano Banana 3 scan goes through.
 */
import { clamp, sat } from './math.ts';

/** Surface record handed to material functions. */
export interface Surf {
  x: number; y: number; z: number;
  wx: number; wy: number; wz: number;
  nx: number; ny: number; nz: number;
  r: number; g: number; b: number;
  rough: number;
  f0: number;
  metal: boolean;
  glow: number;
  thin: boolean;
}

export interface GameProps {
  /** 0..255 rolling friction */
  friction: number;
  /** 0..255 restitution */
  bounce: number;
  /** 20 flat, 85 ramp, 155 bumper, 210 soft hazard, 250 void */
  role: number;
}

export interface SceneObject {
  name: string;
  pos: readonly [number, number, number];
  rot?: number[];
  /** local-space half extents of the bounding box around `center` */
  half: readonly [number, number, number];
  center?: readonly [number, number, number];
  /** omitted for exact boxes */
  sdf?: (x: number, y: number, z: number) => number;
  shade: (s: Surf) => void;
  game: GameProps | ((s: Surf) => GameProps);
  stepScale?: number;
  /** hidden from shadow rays (glass) */
  noShadow?: boolean;
}

export interface SoftBox {
  corner: readonly [number, number, number];
  u: readonly [number, number, number];
  v: readonly [number, number, number];
  color: readonly [number, number, number];
}

export interface SceneDef {
  id: string;
  name: string;
  objects: SceneObject[];
  camera: { eye: readonly [number, number, number]; target: readonly [number, number, number]; up: readonly [number, number, number]; fovX: number };
  sun?: { dir: readonly [number, number, number]; color: readonly [number, number, number]; spread: number; gobo?: (x: number, y: number) => number; goboZ?: number };
  softboxes: SoftBox[];
  sky: (dx: number, dy: number, dz: number, out: number[]) => void;
  exposure: number;
}

interface Compiled {
  o: SceneObject;
  px: number; py: number; pz: number;
  R: number[] | null;
  lx0: number; ly0: number; lz0: number;
  lx1: number; ly1: number; lz1: number;
  wx0: number; wy0: number; wz0: number;
  wx1: number; wy1: number; wz1: number;
  k: number;
}

function compile(o: SceneObject): Compiled {
  const c = o.center ?? [0, 0, 0];
  const R = o.rot ?? null;
  const l = [c[0] - o.half[0], c[1] - o.half[1], c[2] - o.half[2], c[0] + o.half[0], c[1] + o.half[1], c[2] + o.half[2]];
  const w = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const x = l[i & 1 ? 3 : 0];
    const y = l[i & 2 ? 4 : 1];
    const z = l[i & 4 ? 5 : 2];
    const p = R
      ? [R[0] * x + R[1] * y + R[2] * z, R[3] * x + R[4] * y + R[5] * z, R[6] * x + R[7] * y + R[8] * z]
      : [x, y, z];
    for (let a = 0; a < 3; a++) {
      w[a] = Math.min(w[a], p[a] + o.pos[a]);
      w[a + 3] = Math.max(w[a + 3], p[a] + o.pos[a]);
    }
  }
  return {
    o, px: o.pos[0], py: o.pos[1], pz: o.pos[2], R,
    lx0: l[0], ly0: l[1], lz0: l[2], lx1: l[3], ly1: l[4], lz1: l[5],
    wx0: w[0], wy0: w[1], wz0: w[2], wx1: w[3], wy1: w[4], wz1: w[5],
    k: o.stepScale ?? 0.92,
  };
}

/** Entry/exit distances of the last slab test. */
let slab0 = 0;
let slab1 = 0;
function hitSlab(
  ox: number, oy: number, oz: number, ix: number, iy: number, iz: number,
  x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, tMax: number,
): boolean {
  let a = (x0 - ox) * ix;
  let b = (x1 - ox) * ix;
  let lo = a < b ? a : b;
  let hi = a < b ? b : a;
  a = (y0 - oy) * iy;
  b = (y1 - oy) * iy;
  let l2 = a < b ? a : b;
  let h2 = a < b ? b : a;
  if (l2 > lo) lo = l2;
  if (h2 < hi) hi = h2;
  a = (z0 - oz) * iz;
  b = (z1 - oz) * iz;
  l2 = a < b ? a : b;
  h2 = a < b ? b : a;
  if (l2 > lo) lo = l2;
  if (h2 < hi) hi = h2;
  slab0 = lo;
  slab1 = hi;
  return hi >= lo && hi > 1e-5 && lo < tMax;
}

const inv = (v: number) => (Math.abs(v) < 1e-12 ? (v < 0 ? -1e12 : 1e12) : 1 / v);

export class Tracer {
  readonly scene: SceneDef;
  private objs: Compiled[];
  private hitObj: Compiled | null = null;
  private hitT = 0;
  private hitLocal = [0, 0, 0];
  readonly surf: Surf = {
    x: 0, y: 0, z: 0, wx: 0, wy: 0, wz: 0, nx: 0, ny: 0, nz: 1,
    r: 0.5, g: 0.5, b: 0.5, rough: 1, f0: 0.04, metal: false, glow: 0, thin: false,
  };
  /** geometric world normal of the last resolved hit */
  readonly geo = [0, 0, 1];
  private state: number;
  readonly right: number[];
  readonly up: number[];
  readonly fwd: number[];

  constructor(scene: SceneDef, seed = 1) {
    this.scene = scene;
    this.objs = scene.objects.map(compile);
    this.state = (seed * 2654435761) >>> 0 || 1;
    const { eye, target, up } = scene.camera;
    const f = norm([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
    const r = norm(cross(f, up as unknown as number[]));
    this.fwd = f;
    this.right = r;
    this.up = cross(r, f);
  }

  seed(v: number) {
    this.state = (v ^ 0x9e3779b9) >>> 0 || 1;
    this.rnd();
    this.rnd();
  }

  private rnd(): number {
    let s = this.state;
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    this.state = s;
    return s / 4294967296;
  }

  /** March one object's SDF between t0 and t1. Returns hit distance or -1. */
  private march(c: Compiled, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, t0: number, t1: number): number {
    const sdf = c.o.sdf!;
    let t = t0 > 0 ? t0 : 0;
    for (let i = 0; i < 110; i++) {
      const d = sdf(ox + dx * t, oy + dy * t, oz + dz * t);
      if (d < 0.00012) return t;
      t += d * c.k;
      if (t > t1) return -1;
    }
    return -1;
  }

  /** Nearest hit. Fills hitObj/hitT/hitLocal. */
  intersect(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax = 50): boolean {
    this.hitObj = null;
    let best = tMax;
    const ix = inv(dx), iy = inv(dy), iz = inv(dz);
    for (const c of this.objs) {
      if (!hitSlab(ox, oy, oz, ix, iy, iz, c.wx0, c.wy0, c.wz0, c.wx1, c.wy1, c.wz1, best)) continue;
      const rx = ox - c.px, ry = oy - c.py, rz = oz - c.pz;
      let lox = rx, loy = ry, loz = rz, ldx = dx, ldy = dy, ldz = dz;
      let t0 = slab0, t1 = slab1;
      const R = c.R;
      if (R) {
        lox = R[0] * rx + R[3] * ry + R[6] * rz;
        loy = R[1] * rx + R[4] * ry + R[7] * rz;
        loz = R[2] * rx + R[5] * ry + R[8] * rz;
        ldx = R[0] * dx + R[3] * dy + R[6] * dz;
        ldy = R[1] * dx + R[4] * dy + R[7] * dz;
        ldz = R[2] * dx + R[5] * dy + R[8] * dz;
        if (!hitSlab(lox, loy, loz, inv(ldx), inv(ldy), inv(ldz), c.lx0, c.ly0, c.lz0, c.lx1, c.ly1, c.lz1, best)) continue;
        t0 = slab0;
        t1 = slab1;
      }
      let t: number;
      if (c.o.sdf) {
        t = this.march(c, lox, loy, loz, ldx, ldy, ldz, t0, t1 < best ? t1 : best);
        if (t < 0) continue;
      } else {
        t = t0 > 1e-5 ? t0 : -1;
        if (t < 0) continue;
      }
      if (t < best) {
        best = t;
        this.hitObj = c;
        this.hitLocal[0] = lox + ldx * t;
        this.hitLocal[1] = loy + ldy * t;
        this.hitLocal[2] = loz + ldz * t;
      }
    }
    this.hitT = best;
    return this.hitObj !== null;
  }

  private occluded(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax: number): boolean {
    const ix = inv(dx), iy = inv(dy), iz = inv(dz);
    for (const c of this.objs) {
      if (c.o.noShadow) continue;
      if (!hitSlab(ox, oy, oz, ix, iy, iz, c.wx0, c.wy0, c.wz0, c.wx1, c.wy1, c.wz1, tMax)) continue;
      const rx = ox - c.px, ry = oy - c.py, rz = oz - c.pz;
      let lox = rx, loy = ry, loz = rz, ldx = dx, ldy = dy, ldz = dz;
      let t0 = slab0, t1 = slab1;
      const R = c.R;
      if (R) {
        lox = R[0] * rx + R[3] * ry + R[6] * rz;
        loy = R[1] * rx + R[4] * ry + R[7] * rz;
        loz = R[2] * rx + R[5] * ry + R[8] * rz;
        ldx = R[0] * dx + R[3] * dy + R[6] * dz;
        ldy = R[1] * dx + R[4] * dy + R[7] * dz;
        ldz = R[2] * dx + R[5] * dy + R[8] * dz;
        if (!hitSlab(lox, loy, loz, inv(ldx), inv(ldy), inv(ldz), c.lx0, c.ly0, c.lz0, c.lx1, c.ly1, c.lz1, tMax)) continue;
        t0 = slab0;
        t1 = slab1;
      }
      if (c.o.sdf) {
        if (this.march(c, lox, loy, loz, ldx, ldy, ldz, t0, t1 < tMax ? t1 : tMax) >= 0) return true;
      } else if (t0 > 1e-5) {
        return true;
      }
    }
    return false;
  }

  /** Fill `surf` for the last hit: geometric normal, then the material. */
  private resolve(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): Compiled {
    const c = this.hitObj!;
    const s = this.surf;
    const [x, y, z] = this.hitLocal;
    s.x = x;
    s.y = y;
    s.z = z;
    s.wx = ox + dx * this.hitT;
    s.wy = oy + dy * this.hitT;
    s.wz = oz + dz * this.hitT;
    const sdf = c.o.sdf;
    if (sdf) {
      const e = 0.00025;
      const a = sdf(x + e, y - e, z - e);
      const b = sdf(x - e, y - e, z + e);
      const cc = sdf(x - e, y + e, z - e);
      const d = sdf(x + e, y + e, z + e);
      let nx = a - b - cc + d;
      let ny = -a - b + cc + d;
      let nz = -a + b - cc + d;
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= l; ny /= l; nz /= l;
      s.nx = nx; s.ny = ny; s.nz = nz;
    } else {
      const e = 1e-4;
      s.nx = x < c.lx0 + e ? -1 : x > c.lx1 - e ? 1 : 0;
      s.ny = s.nx !== 0 ? 0 : y < c.ly0 + e ? -1 : y > c.ly1 - e ? 1 : 0;
      s.nz = s.nx !== 0 || s.ny !== 0 ? 0 : z < c.lz0 + e ? -1 : 1;
    }
    this.toWorld(c, this.geo);
    s.rough = 1;
    s.f0 = 0.04;
    s.metal = false;
    s.glow = 0;
    s.thin = false;
    c.o.shade(s);
    return c;
  }

  /** Rotate the surf normal into world space. */
  private toWorld(c: Compiled, out: number[]) {
    const s = this.surf;
    const R = c.R;
    if (R) {
      out[0] = R[0] * s.nx + R[1] * s.ny + R[2] * s.nz;
      out[1] = R[3] * s.nx + R[4] * s.ny + R[5] * s.nz;
      out[2] = R[6] * s.nx + R[7] * s.ny + R[8] * s.nz;
    } else {
      out[0] = s.nx;
      out[1] = s.ny;
      out[2] = s.nz;
    }
    const l = Math.hypot(out[0], out[1], out[2]) || 1;
    out[0] /= l;
    out[1] /= l;
    out[2] /= l;
  }

  ray(u: number, v: number, w: number, h: number, out: number[]) {
    const f = 1 / (2 * Math.tan((this.scene.camera.fovX * Math.PI) / 360));
    const a = (u / w - 0.5) / f;
    const b = ((0.5 - v / h) * h) / w / f;
    for (let i = 0; i < 3; i++) out[i] = this.fwd[i] + this.right[i] * a + this.up[i] * b;
  }

  /** Exact per-pixel ground truth at a pixel centre. */
  probe(u: number, v: number, w: number, h: number): { z: number; n: [number, number, number]; game: GameProps; name: string } | null {
    const d = [0, 0, 0];
    this.ray(u, v, w, h, d);
    const len = Math.hypot(d[0], d[1], d[2]);
    const e = this.scene.camera.eye;
    const dx = d[0] / len, dy = d[1] / len, dz = d[2] / len;
    if (!this.intersect(e[0], e[1], e[2], dx, dy, dz)) return null;
    const c = this.resolve(e[0], e[1], e[2], dx, dy, dz);
    const g = this.geo;
    const n: [number, number, number] = [
      g[0] * this.right[0] + g[1] * this.right[1] + g[2] * this.right[2],
      g[0] * this.up[0] + g[1] * this.up[1] + g[2] * this.up[2],
      -(g[0] * this.fwd[0] + g[1] * this.fwd[1] + g[2] * this.fwd[2]),
    ];
    const game = typeof c.o.game === 'function' ? c.o.game(this.surf) : c.o.game;
    return { z: this.hitT / len, n, game, name: c.o.name };
  }

  private N = [0, 0, 1];
  private env = [0, 0, 0];

  /**
   * One path. Adds radiance to `rgb`; writes first-hit guides for the denoiser
   * into `guide` as [albedo r,g,b, nx,ny,nz, t].
   */
  path(u: number, v: number, w: number, h: number, rgb: number[], guide: number[]) {
    const d = [0, 0, 0];
    this.ray(u, v, w, h, d);
    let l = Math.hypot(d[0], d[1], d[2]);
    let dx = d[0] / l, dy = d[1] / l, dz = d[2] / l;
    const e = this.scene.camera.eye;
    let ox = e[0], oy = e[1], oz = e[2];
    let tr = 1, tg = 1, tb = 1;
    let Lr = 0, Lg = 0, Lb = 0;
    let seeLights = true;
    let depth = 0;
    guide[0] = guide[1] = guide[2] = 1;
    guide[3] = guide[4] = 0;
    guide[5] = 1;
    guide[6] = 50;

    for (let bounce = 0; bounce < 9 && depth < 5; bounce++) {
      const hit = this.intersect(ox, oy, oz, dx, dy, dz);
      const tHit = hit ? this.hitT : 50;
      if (seeLights) {
        // softboxes are visible to mirror-like rays
        for (const q of this.scene.softboxes) {
          const t = hitRect(q, ox, oy, oz, dx, dy, dz);
          if (t > 0 && t < tHit && bounce > 0) {
            Lr += tr * Math.min(q.color[0], 6);
            Lg += tg * Math.min(q.color[1], 6);
            Lb += tb * Math.min(q.color[2], 6);
          }
        }
      }
      if (!hit) {
        this.scene.sky(dx, dy, dz, this.env);
        Lr += tr * this.env[0];
        Lg += tg * this.env[1];
        Lb += tb * this.env[2];
        break;
      }
      const c = this.resolve(ox, oy, oz, dx, dy, dz);
      const s = this.surf;
      let gx = this.geo[0], gy = this.geo[1], gz = this.geo[2];
      const N = this.N;
      this.toWorld(c, N);
      let nx = N[0], ny = N[1], nz = N[2];
      const { wx: px, wy: py, wz: pz } = s;

      if (s.thin) {
        // thin clear glass: fresnel reflection or straight-through tinted transmission
        let cos = -(nx * dx + ny * dy + nz * dz);
        if (cos < 0) {
          cos = -cos;
          nx = -nx; ny = -ny; nz = -nz;
        }
        const F = 0.045 + 0.955 * Math.pow(1 - cos, 5);
        if (bounce === 0) {
          guide[3] = nx; guide[4] = ny; guide[5] = nz; guide[6] = this.hitT;
        }
        if (this.rnd() < F) {
          const k = 2 * cos;
          dx += nx * k; dy += ny * k; dz += nz * k;
          ox = px + nx * 0.0006; oy = py + ny * 0.0006; oz = pz + nz * 0.0006;
          seeLights = true;
          depth++;
        } else {
          const path = Math.min(6, 1 / Math.max(cos, 0.12));
          tr *= Math.pow(s.r, path);
          tg *= Math.pow(s.g, path);
          tb *= Math.pow(s.b, path);
          ox = px + dx * 0.0035; oy = py + dy * 0.0035; oz = pz + dz * 0.0035;
        }
        continue;
      }

      if (nx * dx + ny * dy + nz * dz > 0) {
        // bumped normal tipped past the horizon
        nx = gx; ny = gy; nz = gz;
      }
      if (bounce === 0) {
        guide[0] = s.metal ? 1 : s.r;
        guide[1] = s.metal ? 1 : s.g;
        guide[2] = s.metal ? 1 : s.b;
        guide[3] = nx; guide[4] = ny; guide[5] = nz;
        guide[6] = this.hitT;
      }
      if (s.glow > 0) {
        Lr += tr * s.r * s.glow;
        Lg += tg * s.g * s.glow;
        Lb += tb * s.b * s.glow;
      }
      const albR = s.r, albG = s.g, albB = s.b, rough = s.rough, f0 = s.f0, metal = s.metal;
      ox = px + gx * 0.0007;
      oy = py + gy * 0.0007;
      oz = pz + gz * 0.0007;
      depth++;

      const cosV = Math.max(0.02, -(nx * dx + ny * dy + nz * dz));
      const fres = metal ? 1 : f0 + (1 - f0) * Math.pow(1 - cosV, 5) * (1 - rough * 0.7);
      const pSpec = metal ? 1 : rough > 0.85 ? 0 : clamp(fres, 0.06, 0.95);

      if (this.rnd() < pSpec) {
        const k = 2 * (nx * dx + ny * dy + nz * dz);
        let rx = dx - nx * k, ry = dy - ny * k, rz = dz - nz * k;
        const a = rough * rough * 0.9;
        // jitter by a point in the unit ball
        let jx: number, jy: number, jz: number;
        do {
          jx = this.rnd() * 2 - 1; jy = this.rnd() * 2 - 1; jz = this.rnd() * 2 - 1;
        } while (jx * jx + jy * jy + jz * jz > 1);
        rx += jx * a; ry += jy * a; rz += jz * a;
        if (rx * gx + ry * gy + rz * gz <= 0) break;
        l = Math.sqrt(rx * rx + ry * ry + rz * rz);
        dx = rx / l; dy = ry / l; dz = rz / l;
        const wt = fres / pSpec;
        tr *= metal ? albR : wt;
        tg *= metal ? albG : wt;
        tb *= metal ? albB : wt;
        seeLights = true;
        if (metal && rough > 0.35) {
          // rough metal also takes direct light so it does not go dark
          this.direct(ox, oy, oz, nx, ny, nz);
          Lr += tr * this.Ld[0] * 0.35;
          Lg += tg * this.Ld[1] * 0.35;
          Lb += tb * this.Ld[2] * 0.35;
        }
      } else {
        const wt = (1 - fres) / (1 - pSpec);
        tr *= albR * wt;
        tg *= albG * wt;
        tb *= albB * wt;
        this.direct(ox, oy, oz, nx, ny, nz);
        Lr += tr * this.Ld[0];
        Lg += tg * this.Ld[1];
        Lb += tb * this.Ld[2];
        // cosine-weighted bounce
        const z = this.rnd() * 2 - 1;
        const phi = this.rnd() * 6.283185307;
        const q = Math.sqrt(Math.max(0, 1 - z * z));
        dx = nx + q * Math.cos(phi);
        dy = ny + q * Math.sin(phi);
        dz = nz + z;
        l = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (l < 1e-4) break;
        dx /= l; dy /= l; dz /= l;
        seeLights = false;
      }
      if (depth > 2) {
        const p = Math.max(tr, tg, tb);
        if (p < 0.5) {
          const keep = Math.max(0.1, p * 2);
          if (this.rnd() > keep) break;
          tr /= keep; tg /= keep; tb /= keep;
        }
      }
    }
    const cap = 9;
    rgb[0] += Math.min(Lr, cap);
    rgb[1] += Math.min(Lg, cap);
    rgb[2] += Math.min(Lb, cap);
  }

  private Ld = [0, 0, 0];
  /** Direct light at a point: sun through the window, plus softboxes. */
  private direct(ox: number, oy: number, oz: number, nx: number, ny: number, nz: number) {
    const L = this.Ld;
    L[0] = L[1] = L[2] = 0;
    const sun = this.scene.sun;
    if (sun) {
      let sx = sun.dir[0] + (this.rnd() - 0.5) * sun.spread;
      let sy = sun.dir[1] + (this.rnd() - 0.5) * sun.spread;
      let sz = sun.dir[2] + (this.rnd() - 0.5) * sun.spread;
      const l = Math.sqrt(sx * sx + sy * sy + sz * sz);
      sx /= l; sy /= l; sz /= l;
      const cos = nx * sx + ny * sy + nz * sz;
      if (cos > 0) {
        let g = 1;
        if (sun.gobo) {
          const k = ((sun.goboZ ?? 1) - oz) / sz;
          g = sun.gobo(ox + sx * k, oy + sy * k);
        }
        if (g > 0.003 && !this.occluded(ox, oy, oz, sx, sy, sz, 20)) {
          L[0] += sun.color[0] * cos * g;
          L[1] += sun.color[1] * cos * g;
          L[2] += sun.color[2] * cos * g;
        }
      }
    }
    for (const q of this.scene.softboxes) {
      const a = this.rnd(), b = this.rnd();
      let lx = q.corner[0] + q.u[0] * a + q.v[0] * b - ox;
      let ly = q.corner[1] + q.u[1] * a + q.v[1] * b - oy;
      let lz = q.corner[2] + q.u[2] * a + q.v[2] * b - oz;
      const d2 = lx * lx + ly * ly + lz * lz;
      const dist = Math.sqrt(d2);
      lx /= dist; ly /= dist; lz /= dist;
      const cos = nx * lx + ny * ly + nz * lz;
      if (cos <= 0) continue;
      const m = cross(q.u as unknown as number[], q.v as unknown as number[]);
      const area = Math.hypot(m[0], m[1], m[2]);
      const cosL = Math.abs((m[0] * lx + m[1] * ly + m[2] * lz) / area);
      if (this.occluded(ox, oy, oz, lx, ly, lz, dist - 0.01)) continue;
      const k = (cos * cosL * area) / (Math.PI * d2);
      L[0] += q.color[0] * k;
      L[1] += q.color[1] * k;
      L[2] += q.color[2] * k;
    }
  }
}

function hitRect(q: SoftBox, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number {
  const m = cross(q.u as unknown as number[], q.v as unknown as number[]);
  const den = m[0] * dx + m[1] * dy + m[2] * dz;
  if (Math.abs(den) < 1e-9) return -1;
  const t = (m[0] * (q.corner[0] - ox) + m[1] * (q.corner[1] - oy) + m[2] * (q.corner[2] - oz)) / den;
  if (t < 1e-4) return -1;
  const rx = ox + dx * t - q.corner[0], ry = oy + dy * t - q.corner[1], rz = oz + dz * t - q.corner[2];
  const uu = q.u[0] ** 2 + q.u[1] ** 2 + q.u[2] ** 2;
  const vv = q.v[0] ** 2 + q.v[1] ** 2 + q.v[2] ** 2;
  const a = (rx * q.u[0] + ry * q.u[1] + rz * q.u[2]) / uu;
  const b = (rx * q.v[0] + ry * q.v[1] + rz * q.v[2]) / vv;
  return a >= 0 && a <= 1 && b >= 0 && b <= 1 ? t : -1;
}

function cross(a: readonly number[], b: readonly number[]): number[] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function norm(a: number[]): number[] {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** Variance-guided edge-avoiding a-trous filter on demodulated lighting. */
export function denoise(
  color: Float32Array, variance: Float32Array, guide: Float32Array, w: number, h: number, passes = 4,
): Float32Array {
  const n = w * h;
  let src = new Float32Array(n * 3);
  // averaged normals shrink at silhouettes; restore unit length so edges still match themselves
  for (let i = 0; i < n; i++) {
    const g = i * 7 + 3;
    const l = Math.hypot(guide[g], guide[g + 1], guide[g + 2]) || 1;
    guide[g] /= l;
    guide[g + 1] /= l;
    guide[g + 2] /= l;
  }
  const alb = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      alb[i * 3 + k] = Math.max(0.03, guide[i * 7 + k]);
      src[i * 3 + k] = color[i * 3 + k] / alb[i * 3 + k];
    }
  }
  let vari = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = (alb[i * 3] + alb[i * 3 + 1] + alb[i * 3 + 2]) / 3;
    vari[i] = variance[i] / (a * a);
  }
  const kern = [1, 2 / 3, 1 / 6];
  for (let p = 0; p < passes; p++) {
    const step = 1 << p;
    const dst = new Float32Array(n * 3);
    const nextVar = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const lum = src[i * 3] * 0.3 + src[i * 3 + 1] * 0.6 + src[i * 3 + 2] * 0.1;
        const sig = 1 / (2.2 * Math.sqrt(vari[i]) + 0.004);
        const g = i * 7;
        const nx = guide[g + 3], ny = guide[g + 4], nz = guide[g + 5], t = guide[g + 6];
        let sr = 0, sg = 0, sb = 0, sw = 0, sv = 0;
        for (let dy = -2; dy <= 2; dy++) {
          const yy = y + dy * step;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const xx = x + dx * step;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            const gj = j * 7;
            const dn = nx * guide[gj + 3] + ny * guide[gj + 4] + nz * guide[gj + 5];
            if (j !== i && dn < 0.5) continue;
            const lj = src[j * 3] * 0.3 + src[j * 3 + 1] * 0.6 + src[j * 3 + 2] * 0.1;
            const wt =
              kern[Math.abs(dx)] * kern[Math.abs(dy)] *
              (j === i ? 1 : Math.pow(sat(dn), 48)) *
              Math.exp(-Math.abs(t - guide[gj + 6]) / (0.006 * step + 0.004) - Math.abs(lum - lj) * sig);
            sr += src[j * 3] * wt;
            sg += src[j * 3 + 1] * wt;
            sb += src[j * 3 + 2] * wt;
            sv += vari[j] * wt * wt;
            sw += wt;
          }
        }
        dst[i * 3] = sr / sw;
        dst[i * 3 + 1] = sg / sw;
        dst[i * 3 + 2] = sb / sw;
        nextVar[i] = sv / (sw * sw);
      }
    }
    src = dst;
    vari = nextVar;
  }
  for (let i = 0; i < n * 3; i++) src[i] *= alb[i];
  return src;
}
