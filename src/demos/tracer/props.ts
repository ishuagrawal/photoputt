/** The prop cupboard: every object the demo scenes are dressed with. */
import {
  clamp, extrude, fbm2, hash2, inked, mix, noise2, rotation, sat, sdBox, sdCapsule, sdCyl, sdEllipsoid,
  sdPoly, sdRect2, sdTorus, smin, smooth, textWidth, worley2,
} from './math.ts';
import type { GameProps, SceneObject, Surf } from './render.ts';

type V3 = readonly [number, number, number];
export type RGB = readonly [number, number, number];
const deg = Math.PI / 180;

const FLAT = 20;
const RAMP = 85;
const BUMPER = 155;
const SOFT = 210;

export const game = (friction: number, bounce: number, role: number): GameProps => ({ friction, bounce, role });

function paint(s: Surf, c: RGB, k = 1) {
  s.r = c[0] * k;
  s.g = c[1] * k;
  s.b = c[2] * k;
}

function blend(s: Surf, c: RGB, t: number) {
  s.r = mix(s.r, c[0], t);
  s.g = mix(s.g, c[1], t);
  s.b = mix(s.b, c[2], t);
}

// ---- surface recipes -----------------------------------------------------

/** Timber with grain running along x. */
export function wood(s: Surf, x: number, y: number, dark: RGB, light: RGB, scale = 1) {
  x *= scale;
  y *= scale;
  const warp = fbm2(x * 1.6, y * 5.5, 3) - 0.45;
  const phase = y * 24 + warp * 6.5 + noise2(x * 0.8, y * 2.2) * 2.4;
  let ring = 0.5 + 0.5 * Math.sin(phase * 3.6);
  ring *= ring;
  const fibre = noise2(x * 13, y * 480);
  const fine = noise2(x * 38, y * 1300);
  const pore = smooth(0.66, 0.88, noise2(x * 26 + 7, y * 820)) * (0.35 + 0.65 * ring);
  const broad = fbm2(x * 0.9 + 3, y * 2.6 + 5, 3);
  const t = sat(0.18 + 0.34 * ring + 0.24 * fibre + 0.12 * fine + 0.5 * (broad - 0.35));
  const k = 1 - 0.34 * pore;
  s.r = mix(dark[0], light[0], t) * k;
  s.g = mix(dark[1], light[1], t) * k;
  s.b = mix(dark[2], light[2], t) * k;
  s.rough = 0.42 + 0.16 * fibre;
  s.f0 = 0.04;
  s.ny += (fibre - 0.5) * 0.05 + pore * 0.06;
}

/** Woven cloth: over-under threads as bump plus tone. */
export function weave(s: Surf, x: number, y: number, pitch: number, depth = 0.5) {
  const u = x / pitch;
  const v = y / pitch;
  const iu = Math.floor(u);
  const iv = Math.floor(v);
  const fu = u - iu - 0.5;
  const fv = v - iv - 0.5;
  const over = ((iu + iv) & 1) === 0;
  const tone = 0.84 + 0.3 * hash2(iu, iv) * (over ? 1 : 0.7);
  const crown = over ? 1 - 4 * fu * fu * 0.55 : 0.86 - 4 * fv * fv * 0.5;
  s.r *= tone * crown;
  s.g *= tone * crown;
  s.b *= tone * crown;
  if (s.nz > 0.7) {
    s.nx += (over ? fu : fu * 0.3) * depth;
    s.ny += (over ? fv * 0.3 : fv) * depth;
  }
  s.rough = 1;
}

/** Glazed stoneware with iron speckle. */
function glaze(s: Surf, c: RGB, u: number, v: number, speckle = 0.6) {
  paint(s, c, 0.93 + 0.1 * fbm2(u * 40, v * 40, 3));
  const w = worley2(u * 260, v * 260);
  if (w.id > 0.72) blend(s, [0.12, 0.07, 0.04], speckle * smooth(0.34, 0.16, w.d));
  s.rough = 0.14;
  s.f0 = 0.05;
}

// ---- generic solids ------------------------------------------------------

/** Exact axis-aligned slab whose top face sits at `top`. */
export function slab(
  name: string, x0: number, y0: number, x1: number, y1: number, bottom: number, top: number,
  shade: (s: Surf) => void, g: SceneObject['game'],
): SceneObject {
  return {
    name,
    pos: [(x0 + x1) / 2, (y0 + y1) / 2, (bottom + top) / 2],
    half: [(x1 - x0) / 2, (y1 - y0) / 2, (top - bottom) / 2],
    shade,
    game: g,
  };
}

/** Solid of revolution from a closed (r, z) profile. */
function lathe(profile: number[], round: number) {
  const poly = Float64Array.from(profile);
  return (x: number, y: number, z: number) => sdPoly(poly, Math.sqrt(x * x + y * y), z) - round;
}

// ---- desk props ----------------------------------------------------------

export function mug(pos: V3, handleDeg: number, color: RGB): SceneObject[] {
  const body = lathe(
    [0, 0.002, 0.033, 0.002, 0.0385, 0.009, 0.0412, 0.03, 0.0412, 0.0925, 0.0386, 0.0925, 0.0384, 0.03, 0.035, 0.012, 0, 0.0105],
    0.0013,
  );
  const sdf = (x: number, y: number, z: number) => {
    const b = body(x, y, z);
    const r = Math.sqrt(x * x + y * y);
    // handle: flattened ring standing in the x-z plane
    const hx = x - 0.045;
    const hz = z - 0.051;
    const q = Math.sqrt(hx * hx * 0.9 + hz * hz) - 0.025;
    const ring = Math.sqrt(q * q * 1.25 + Math.max(0, Math.abs(y) - 0.0035) ** 2) - 0.0042;
    return smin(b, Math.max(ring, 0.0402 - r), 0.005);
  };
  return [
    {
      name: 'Ceramic mug',
      pos,
      rot: rotation(0, 0, handleDeg * deg),
      center: [0.016, 0, 0.047],
      half: [0.061, 0.0445, 0.048],
      sdf,
      stepScale: 0.8,
      shade: (s) => {
        const r = Math.hypot(s.x, s.y);
        const a = Math.atan2(s.y, s.x);
        glaze(s, color, a * 0.04, s.z);
        // bare clay foot
        const line = 0.013 + 0.0025 * noise2(a * 3, 1);
        if (s.z < line && r > 0.03) {
          paint(s, [0.42, 0.27, 0.17], 0.9 + 0.2 * noise2(a * 60, s.z * 900));
          s.rough = 1;
        }
        if (s.z > 0.092) blend(s, [0.36, 0.2, 0.1], 0.35);
      },
      game: game(40, 190, BUMPER),
    },
    {
      name: 'Coffee',
      pos,
      center: [0, 0, 0.0795],
      half: [0.0386, 0.0386, 0.0006],
      sdf: (x, y, z) => sdCyl(x, y, z - 0.0795, 0.0384, 0.0005, 0.0001),
      shade: (s) => {
        const r = Math.hypot(s.x, s.y) / 0.0384;
        const a = Math.atan2(s.y, s.x) + r * 2.2;
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r;
        const swirl = fbm2(x * 4 + 2, y * 4, 5);
        const t = smooth(0.36, 0.62, swirl) * 0.8 + smooth(0.78, 1, r) * 0.6;
        paint(s, [mix(0.075, 0.5, t), mix(0.028, 0.25, t), mix(0.008, 0.085, t)]);
        const b = worley2(s.x * 900, s.y * 900);
        if (r > 0.72 && b.id > 0.45) blend(s, [0.62, 0.36, 0.15], smooth(0.4, 0.1, b.d) * smooth(0.72, 0.95, r));
        s.rough = 0.1;
        s.f0 = 0.03;
      },
      game: game(40, 190, BUMPER),
    },
  ];
}

const KEY_ROWS: [number, string][][] = [
  [[1.25, ''], [1.25, ''], [1.25, ''], [6.25, ''], [1.25, ''], [1.25, ''], [1.25, ''], [1.25, '']],
  [[2.25, ''], ...'ZXCVBNM'.split('').map((c): [number, string] => [1, c]), [1, '-'], [1, '.'], [1, '/'], [2.75, '']],
  [[1.75, ''], ...'ASDFGHJKL'.split('').map((c): [number, string] => [1, c]), [1, ':'], [1, '='], [2.25, '']],
  [[1.5, ''], ...'QWERTYUIOP'.split('').map((c): [number, string] => [1, c]), [1, '-'], [1, '='], [1.5, '']],
  [[1, 'ESC'], ...'1234567890'.split('').map((c): [number, string] => [1, c]), [1, '-'], [1, '='], [2, '']],
];

/** Low-profile mechanical keyboard with a sloped front chin: a rollable ramp. */
export function keyboard(pos: V3, rotDeg: number): SceneObject {
  const U = 0.0187;
  const P = 0.0184;
  const keys = KEY_ROWS.map((row) => {
    let x = -7.5 * U;
    return row.map(([w, label]) => {
      const k = { cx: x + (w * U) / 2, hw: (w * U) / 2 - 0.0011, label, w };
      x += w * U;
      return k;
    });
  });
  const lut = keys.map((row) => {
    const t = new Uint8Array(61);
    row.forEach((k, i) => {
      for (let q = 0; q < 61; q++) {
        const x = (-7.5 + q / 4 + 0.125) * U;
        if (x > k.cx - k.hw - 0.0012 && x < k.cx + k.hw + 0.0012) t[q] = i;
      }
    });
    return t;
  });
  const casePoly = Float64Array.from([0.001, 0.0012, 0.001, 0.002, 0.016, 0.0082, 0.1135, 0.0204, 0.117, 0.0185, 0.117, 0.0012]);
  const tilt = Math.atan((0.0204 - 0.0082) / (0.1135 - 0.016));
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const ky = (y: number, z: number) => (y - 0.016) * ct + (z - 0.0082) * st - 0.0022;
  const kz = (y: number, z: number) => -(y - 0.016) * st + (z - 0.0082) * ct;

  const keySd = (row: number, idx: number, x: number, yy: number, zz: number) => {
    const k = keys[row][idx];
    const taper = clamp(zz * 0.2, -0.001, 0.0014);
    return sdBox(x - k.cx, yy - (row + 0.5) * P, zz - 0.0012, k.hw - taper, P / 2 - 0.0011 - taper, 0.0034, 0.0015);
  };
  const pick = (x: number, yy: number) => {
    const row = clamp(Math.floor(yy / P), 0, 4);
    const q = clamp(Math.floor((x / U + 7.5) * 4), 0, 60);
    return { row, idx: lut[row][q] };
  };

  return {
    name: 'Mechanical keyboard',
    pos,
    rot: rotation(0, 0, rotDeg * deg),
    center: [0, 0.059, 0.0145],
    half: [0.147, 0.0595, 0.0147],
    stepScale: 0.85,
    sdf: (x, y, z) => {
      const c = extrude(sdPoly(casePoly, y, z), x, 0.146, 0.003) - 0.001;
      const yy = ky(y, z);
      const zz = kz(y, z);
      if (zz > 0.0085) return Math.min(c, zz - 0.0047);
      const row = clamp(Math.floor(yy / P), 0, 4);
      const fy = yy / P - row;
      const row2 = clamp(fy > 0.5 ? row + 1 : row - 1, 0, 4);
      const q = clamp(Math.floor((x / U + 7.5) * 4), 0, 60);
      let d = c;
      for (let pass = 0; pass < 2; pass++) {
        const r = pass ? row2 : row;
        if (pass && r === row) break;
        const i = lut[r][q];
        const k = keys[r][i];
        d = Math.min(d, keySd(r, i, x, yy, zz));
        const j = clamp(x > k.cx ? i + 1 : i - 1, 0, keys[r].length - 1);
        if (j !== i) d = Math.min(d, keySd(r, j, x, yy, zz));
      }
      return d;
    },
    shade: (s) => {
      const yy = ky(s.y, s.z);
      const zz = kz(s.y, s.z);
      if (zz > 0.0004 && yy > 0 && yy < 5 * P && Math.abs(s.x) < 7.5 * U) {
        const { row, idx } = pick(s.x, yy);
        const k = keys[row][idx];
        const mod = k.w > 1 && k.w < 6;
        const accent = k.label === 'ESC' || (row === 2 && idx === keys[2].length - 1);
        paint(s, accent ? [0.78, 0.19, 0.045] : mod ? [0.2, 0.24, 0.27] : [0.74, 0.7, 0.62]);
        const n = 0.96 + 0.06 * hash2(row * 31 + idx, 5);
        s.r *= n; s.g *= n; s.b *= n;
        s.rough = 0.5;
        if (k.label && s.nz > 0.6) {
          const size = k.label.length > 1 ? 0.0026 : 0.0052;
          const u = s.x - k.cx + textWidth(k.label, size) / 2 + (k.label.length > 1 ? 0 : 0);
          const v = size / 2 - (yy - (row + 0.5) * P);
          if (inked(k.label, u, v, size)) blend(s, accent ? [0.95, 0.85, 0.7] : [0.07, 0.08, 0.1], 0.88);
        }
      } else {
        paint(s, [0.1, 0.125, 0.145]);
        s.rough = 0.38;
        s.f0 = 0.08;
        if (zz < 0.0004 && yy > -0.001 && yy < 5 * P + 0.001) paint(s, [0.025, 0.028, 0.032]);
      }
    },
    game: game(94, 110, RAMP),
  };
}

export function phone(pos: V3, rotDeg: number): SceneObject {
  const hx = 0.0365;
  const hy = 0.0765;
  return {
    name: 'Phone glass',
    pos: [pos[0], pos[1], pos[2] + 0.0034],
    rot: rotation(0, 0, rotDeg * deg),
    half: [hx, hy, 0.0035],
    sdf: (x, y, z) => extrude(sdRect2(x, y, hx, hy, 0.0115), z, 0.0034, 0.0024),
    shade: (s) => {
      const edge = sdRect2(s.x, s.y, hx, hy, 0.0115);
      if (s.nz > 0.85 && edge < -0.0022) {
        s.rough = 0.03;
        s.f0 = 0.045;
        if (edge > -0.0042) {
          paint(s, [0.006, 0.006, 0.007]);
          return;
        }
        // wallpaper: dunes at dusk
        const v = (s.y + hy) / (2 * hy);
        const u = (s.x + hx) / (2 * hx);
        paint(s, [mix(0.75, 0.05, smooth(0.28, 0.95, v)), mix(0.3, 0.1, smooth(0.3, 0.9, v)), mix(0.2, 0.28, smooth(0.2, 0.8, v))]);
        const sunD = Math.hypot((u - 0.66) * 0.48, v - 0.5);
        blend(s, [1, 0.62, 0.25], smooth(0.1, 0.095, sunD));
        const d1 = 0.4 + 0.07 * Math.sin(u * 5 + 0.6);
        const d2 = 0.27 + 0.06 * Math.sin(u * 4 + 2.6);
        const d3 = 0.14 + 0.05 * Math.sin(u * 6 + 4.4);
        if (v < d1) paint(s, [0.36, 0.12, 0.16]);
        if (v < d2) paint(s, [0.17, 0.06, 0.13]);
        if (v < d3) paint(s, [0.06, 0.03, 0.08]);
        const size = 0.0125;
        const tu = s.x + textWidth('9:41', size) / 2;
        if (inked('9:41', tu, hy - 0.021 - s.y, size)) blend(s, [1, 0.97, 0.92], 0.92);
        if (inked('TUESDAY', s.x + textWidth('TUESDAY', 0.0034) / 2, hy - 0.0145 - s.y, 0.0034)) blend(s, [1, 0.97, 0.92], 0.8);
        s.glow = 0.75;
        return;
      }
      paint(s, [0.2, 0.21, 0.23]);
      s.metal = s.nz < 0.5;
      s.rough = 0.35;
    },
    game: game(20, 180, FLAT),
  };
}

export function mousepad(pos: V3, rotDeg: number, hx: number, hy: number, color: RGB): SceneObject {
  return {
    name: 'Cloth mousepad',
    pos: [pos[0], pos[1], pos[2] + 0.0016],
    rot: rotation(0, 0, rotDeg * deg),
    half: [hx, hy, 0.0017],
    sdf: (x, y, z) => extrude(sdRect2(x, y, hx, hy, 0.012), z, 0.0016, 0.0012),
    shade: (s) => {
      const e = sdRect2(s.x, s.y, hx, hy, 0.012);
      paint(s, color, 0.85 + 0.3 * fbm2(s.x * 30, s.y * 30, 3));
      if (e > -0.0032) {
        const a = (s.x + s.y) / 0.0016;
        paint(s, [0.5, 0.36, 0.2], 0.65 + 0.35 * Math.abs(Math.sin(a * 3)));
      } else {
        // quiet contour-line print
        const c = fbm2(s.x * 9 + 4, s.y * 9, 3) * 11;
        const f = Math.abs(c - Math.floor(c) - 0.5);
        blend(s, [color[0] * 2.6, color[1] * 2.3, color[2] * 2], smooth(0.43, 0.48, f) * 0.75);
        weave(s, s.x, s.y, 0.0011, 0.5);
      }
      s.rough = 1;
    },
    game: game(218, 35, FLAT),
  };
}

export function mouse(pos: V3, rotDeg: number): SceneObject {
  return {
    name: 'Computer mouse',
    pos,
    rot: rotation(0, 0, rotDeg * deg),
    center: [0, 0, 0.0165],
    half: [0.0325, 0.0545, 0.0185],
    stepScale: 0.7,
    sdf: (x, y, z) => {
      const taper = 1 + y * 1.6;
      const e = sdEllipsoid(x * taper, y, z - 0.002, 0.0305, 0.053, 0.031);
      const cut = Math.max(e, -z + 0.001);
      const wheel = Math.max(Math.hypot(y - 0.029, z - 0.024) - 0.0095, Math.abs(x) - 0.0032);
      return Math.min(Math.max(cut, -(Math.max(Math.abs(x) - 0.0005, Math.abs(y - 0.034) - 0.03, 0.012 - z))), wheel);
    },
    shade: (s) => {
      paint(s, [0.78, 0.77, 0.74]);
      s.rough = 0.4;
      if (Math.abs(s.x) < 0.0034 && Math.hypot(s.y - 0.029, s.z - 0.024) < 0.0098) {
        paint(s, [0.06, 0.06, 0.065], 0.6 + 0.4 * Math.sin(Math.atan2(s.z - 0.024, s.y - 0.029) * 40));
        s.rough = 0.8;
      } else if (Math.abs(s.x) < 0.0007) paint(s, [0.05, 0.05, 0.05]);
    },
    game: game(60, 150, BUMPER),
  };
}

export function coaster(pos: V3, r: number, color: RGB): SceneObject {
  return {
    name: 'Rubber coaster',
    pos: [pos[0], pos[1], pos[2] + 0.0058],
    half: [r, r, 0.006],
    stepScale: 0.8,
    sdf: (x, y, z) => {
      const rr = Math.hypot(x, y);
      const groove = rr < r - 0.012 ? 0.0006 * (0.5 + 0.5 * Math.cos(rr * 1050)) : 0;
      return sdCyl(x, y, z, r, 0.0058, 0.0022) + groove;
    },
    shade: (s) => {
      paint(s, color, 0.94 + 0.08 * noise2(s.x * 900, s.y * 900));
      s.rough = 0.72;
    },
    game: game(150, 246, BUMPER),
  };
}

export function pencil(pos: V3, rotDeg: number, color: RGB): SceneObject {
  const a = 0.0037;
  return {
    name: 'Wooden pencil',
    pos: [pos[0], pos[1], pos[2] + a],
    rot: rotation(0, 0, rotDeg * deg),
    half: [0.088, 0.0046, 0.0046],
    stepScale: 0.8,
    sdf: (x, y, z) => {
      const ay = Math.abs(y);
      const az = Math.abs(z);
      const hex = Math.max(az, ay * 0.866 + az * 0.5);
      const rnd = Math.hypot(y, z);
      const taper = x > 0.068 ? Math.max(0.0004, a * (1 - (x - 0.068) / 0.0195)) : a;
      const body = x > 0.064 ? Math.max(hex, rnd * 0.97) : x < -0.062 ? rnd * 0.96 : hex;
      return Math.max(body - taper, Math.abs(x) - 0.0868) - 0.0002;
    },
    shade: (s) => {
      s.rough = 0.32;
      s.f0 = 0.05;
      const rnd = Math.hypot(s.y, s.z);
      const scallop = 0.068 + 0.0016 * Math.cos(Math.atan2(s.z, s.y) * 6);
      if (s.x > 0.0825) paint(s, [0.04, 0.04, 0.045]);
      else if (s.x > scallop) {
        paint(s, [0.62, 0.4, 0.22], 0.85 + 0.3 * noise2(s.x * 200, Math.atan2(s.z, s.y) * 8));
        s.rough = 0.9;
      } else if (s.x < -0.0765) {
        paint(s, [0.72, 0.26, 0.24]);
        s.rough = 1;
      } else if (s.x < -0.063) {
        paint(s, [0.75, 0.72, 0.62], 0.75 + 0.25 * Math.sin(s.x * 5200));
        s.metal = true;
        s.rough = 0.3;
      } else {
        paint(s, color);
        if (s.z > 0.002 && s.x > -0.05 && inked('NO.2 LINKS', s.x + 0.05, 0.0016 - s.y, 0.0032)) paint(s, [0.75, 0.6, 0.25]);
        if (rnd < 0) s.rough = 0.3;
      }
    },
    game: game(70, 125, BUMPER),
  };
}

export function notebook(
  name: string, pos: V3, rotDeg: number, hx: number, hy: number, hz: number, cover: RGB,
  opts: { strap?: RGB; title?: string; role?: number; rx?: number; ry?: number; bounce?: number; friction?: number } = {},
): SceneObject {
  return {
    name,
    pos: [pos[0], pos[1], pos[2]],
    rot: rotation((opts.rx ?? 0) * deg, (opts.ry ?? 0) * deg, rotDeg * deg),
    half: [hx, hy, hz],
    stepScale: 0.9,
    sdf: (x, y, z) => {
      const body = sdBox(x, y, z, hx, hy, hz, 0.0016);
      // recess the page block between the covers on three sides
      const inset = Math.max(Math.abs(z) - (hz - 0.0022), -(Math.min(hx - x, hy - Math.abs(y)) - 0.0022));
      return hz > 0.005 ? Math.max(body, -Math.max(inset, -(x + hx - 0.006))) : body;
    },
    shade: (s) => {
      const side = Math.abs(s.z) < hz - 0.0021 && s.x > -hx + 0.004 && hz > 0.005;
      if (side) {
        paint(s, [0.78, 0.72, 0.6], 0.72 + 0.28 * noise2(s.z * 2600, (s.x + s.y) * 12));
        s.rough = 1;
        return;
      }
      const tx = noise2(s.x * 1400, s.y * 1400) * 0.5 + fbm2(s.x * 90, s.y * 90, 3) * 0.5;
      paint(s, cover, 0.82 + 0.34 * tx);
      s.rough = 0.75;
      if (s.x < -hx + 0.012 && s.x > -hx + 0.0105) { s.r *= 0.6; s.g *= 0.6; s.b *= 0.6; }
      if (opts.strap && Math.abs(s.x - hx * 0.68) < 0.0032 && s.nz > 0.5) paint(s, opts.strap);
      if (opts.title && s.nz > 0.5) {
        const size = Math.min(0.011, (hx * 1.35) / (opts.title.length * 0.86));
        const w = textWidth(opts.title, size);
        if (inked(opts.title, s.x + w / 2 - 0.004, hy * 0.5 - s.y, size)) blend(s, [0.85, 0.66, 0.3], 0.9);
        const frame = sdRect2(s.x - 0.004, s.y, hx * 0.8, hy * 0.82, 0.004);
        if (Math.abs(frame) < 0.0006) blend(s, [0.85, 0.66, 0.3], 0.8);
      }
    },
    game: game(opts.friction ?? 110, opts.bounce ?? 112, opts.role ?? BUMPER),
  };
}

export function stickyNote(pos: V3, rotDeg: number, color: RGB, lines: string[]): SceneObject {
  const h = 0.036;
  return {
    name: 'Sticky note',
    pos: [pos[0], pos[1], pos[2] + 0.0004],
    rot: rotation(0, 0, rotDeg * deg),
    half: [h, h, 0.0004],
    shade: (s) => {
      paint(s, color, 0.94 + 0.08 * noise2(s.x * 500, s.y * 500));
      s.rough = 1;
      lines.forEach((line, i) => {
        const size = 0.0072;
        const jx = 0.004 + noise2(i * 5, s.x * 60) * 0.0012;
        if (inked(line, s.x + h - 0.008, h - 0.012 - i * 0.0125 - s.y + jx - 0.004, size)) blend(s, [0.08, 0.09, 0.2], 0.85);
      });
    },
    game: game(160, 40, FLAT),
  };
}

/** Round cable along a polyline lying on the surface. */
export function cable(points: [number, number][], radius: number, color: RGB): SceneObject {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs) - radius, x1 = Math.max(...xs) + radius;
  const y0 = Math.min(...ys) - radius, y1 = Math.max(...ys) + radius;
  return {
    name: 'Cable',
    pos: [0, 0, 0],
    center: [(x0 + x1) / 2, (y0 + y1) / 2, radius],
    half: [(x1 - x0) / 2, (y1 - y0) / 2, radius],
    sdf: (x, y, z) => {
      let d = 1;
      for (let i = 1; i < points.length; i++) {
        const p = points[i - 1];
        const q = points[i];
        const e = sdCapsule(x, y, z, p[0], p[1], radius, q[0], q[1], radius, radius);
        if (e < d) d = e;
      }
      return d;
    },
    shade: (s) => {
      paint(s, color, 0.8 + 0.4 * Math.abs(Math.sin((s.x + s.y) * 2600)));
      s.rough = 0.8;
    },
    game: game(200, 35, SOFT),
  };
}

export function earbudCase(pos: V3, rotDeg: number): SceneObject {
  return {
    name: 'Earbud case',
    pos: [pos[0], pos[1], pos[2] + 0.0125],
    rot: rotation(0, 0, rotDeg * deg),
    half: [0.0305, 0.0235, 0.0125],
    sdf: (x, y, z) => sdBox(x, y, z, 0.03, 0.023, 0.012, 0.0115) + (Math.abs(y - 0.006) < 0.0004 ? 0.0003 : 0),
    shade: (s) => {
      paint(s, [0.82, 0.81, 0.79]);
      s.rough = 0.16;
      s.f0 = 0.045;
      if (Math.abs(s.y - 0.006) < 0.0005) paint(s, [0.25, 0.25, 0.25]);
    },
    game: game(40, 180, BUMPER),
  };
}

export function bottle(pos: V3, scale: number, color: RGB): SceneObject[] {
  const k = scale;
  const body = lathe([0, 0.001, 0.034 * k, 0.001, 0.036 * k, 0.004, 0.036 * k, 0.168 * k, 0.031 * k, 0.19 * k, 0.0245 * k, 0.2 * k, 0, 0.2 * k], 0.0012);
  const cap = lathe([0, 0.205 * k, 0.0258 * k, 0.205 * k, 0.0258 * k, 0.236 * k, 0.0235 * k, 0.24 * k, 0, 0.24 * k], 0.001);
  return [
    {
      name: 'Insulated bottle',
      pos,
      center: [0, 0, 0.1 * k],
      half: [0.038 * k, 0.038 * k, 0.102 * k],
      sdf: body,
      shade: (s) => {
        const a = Math.atan2(s.y, s.x);
        const bump = noise2(a * 90, s.z * 1500) - 0.5;
        paint(s, color, 0.92 + 0.16 * noise2(a * 60, s.z * 900));
        s.nx += bump * 0.14; s.ny += bump * 0.14; s.nz += bump * 0.14;
        s.rough = 0.55;
        if (s.z < 0.0075 || s.z > 0.197 * k) {
          paint(s, [0.72, 0.71, 0.69]);
          s.metal = true;
          s.rough = 0.28;
        }
      },
      game: game(50, 192, BUMPER),
    },
    {
      name: 'Insulated bottle',
      pos,
      center: [0, 0, 0.236 * k],
      half: [0.028 * k, 0.028 * k, 0.034 * k],
      stepScale: 0.8,
      sdf: (x, y, z) => {
        const loop = Math.max(sdTorus(x, z - 0.243 * k, y, 0.0185 * k, 0.0042 * k), 0.236 * k - z);
        return Math.min(cap(x, y, z), loop);
      },
      shade: (s) => {
        paint(s, [0.035, 0.036, 0.038]);
        s.rough = 0.6;
        const a = Math.atan2(s.y, s.x);
        if (s.z < 0.228 * k) s.nx += 0.25 * Math.sin(a * 40);
      },
      game: game(50, 185, BUMPER),
    },
  ];
}

/** Glazed pot with a rosette succulent. */
export function planter(pos: V3, scale: number, color: RGB): SceneObject[] {
  const k = scale;
  const pot = lathe([0, 0.001, 0.04 * k, 0.001, 0.056 * k, 0.085 * k, 0.051 * k, 0.085 * k, 0.047 * k, 0.07 * k, 0, 0.07 * k], 0.0015);
  interface Leaf { c: number[]; R: number[]; l: number; w: number; t: number; tip: number }
  const leaves: Leaf[] = [];
  let n = 0;
  for (const [count, tilt, len, z, rad] of [
    [9, 12, 0.04, 0.083, 0.026], [8, 30, 0.036, 0.09, 0.02], [7, 48, 0.03, 0.097, 0.014], [5, 66, 0.024, 0.102, 0.008], [3, 80, 0.017, 0.105, 0.003],
  ]) {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + n * 0.72 + (hash2(n, i) - 0.5) * 0.2;
      const t = (tilt + (hash2(i, n) - 0.5) * 9) * deg;
      const R = rotation(0, -t, a);
      const c = [Math.cos(a) * rad * k, Math.sin(a) * rad * k, z * k];
      leaves.push({ c, R, l: len * k, w: len * 0.36 * k, t: len * 0.14 * k, tip: hash2(i + 3, n) });
    }
    n++;
  }
  const leafSd = (f: Leaf, x: number, y: number, z: number) => {
    const px = x - f.c[0], py = y - f.c[1], pz = z - f.c[2];
    const R = f.R;
    const lx = R[0] * px + R[3] * py + R[6] * pz - f.l * 0.5;
    const ly = R[1] * px + R[4] * py + R[7] * pz;
    const lz = R[2] * px + R[5] * py + R[8] * pz;
    const bound = Math.hypot(lx, ly, lz) - f.l * 0.62;
    if (bound > f.l * 0.4) return bound;
    return sdEllipsoid(lx, ly * (1 + lx * 9 / k), lz - (ly * ly) / f.w * 0.6, f.l * 0.58, f.w, f.t);
  };
  return [
    {
      name: 'Ceramic planter',
      pos,
      center: [0, 0, 0.043 * k],
      half: [0.059 * k, 0.059 * k, 0.0445 * k],
      sdf: pot,
      shade: (s) => {
        const r = Math.hypot(s.x, s.y);
        if (s.z < 0.0735 * k && s.z > 0.06 * k && r < 0.049 * k && s.nz > 0.7) {
          paint(s, [0.045, 0.03, 0.02], 0.5 + noise2(s.x * 700, s.y * 700));
          s.rough = 1;
          return;
        }
        const a = Math.atan2(s.y, s.x);
        glaze(s, color, a * 0.05, s.z, 0.75);
        s.rough = 0.3;
        if (s.z < 0.018 * k + 0.003 * Math.sin(a * 3)) {
          paint(s, [0.46, 0.27, 0.16], 0.9 + 0.2 * noise2(a * 50, s.z * 700));
          s.rough = 1;
        }
      },
      game: game(60, 188, BUMPER),
    },
    {
      name: 'Succulent',
      pos,
      center: [0, 0, 0.098 * k],
      half: [0.07 * k, 0.07 * k, 0.034 * k],
      stepScale: 0.6,
      sdf: (x, y, z) => {
        let d = 1;
        for (const f of leaves) {
          const e = leafSd(f, x, y, z);
          if (e < d) d = e;
        }
        return d;
      },
      shade: (s) => {
        const r = Math.hypot(s.x, s.y) / (0.06 * k);
        paint(s, [mix(0.2, 0.13, r), mix(0.36, 0.3, r), mix(0.2, 0.17, r)]);
        blend(s, [0.5, 0.14, 0.16], smooth(0.75, 1.15, r) * 0.7);
        s.rough = 0.55;
      },
      game: game(150, 60, BUMPER),
    },
  ];
}

export function tapeRoll(pos: V3, color: RGB): SceneObject {
  return {
    name: 'Tape roll',
    pos: [pos[0], pos[1], pos[2] + 0.0125],
    half: [0.043, 0.043, 0.0127],
    sdf: (x, y, z) => {
      const r = Math.hypot(x, y);
      return extrude(Math.abs(r - 0.0345) - 0.0085, z, 0.0125, 0.0008);
    },
    shade: (s) => {
      const r = Math.hypot(s.x, s.y);
      if (r < 0.029) {
        paint(s, [0.5, 0.36, 0.22], 0.8 + 0.3 * noise2(s.x * 300, s.z * 300));
        s.rough = 1;
      } else {
        paint(s, color, s.nz > 0.5 ? 0.86 + 0.14 * Math.sin(r * 9000) : 1);
        s.rough = 0.4;
      }
    },
    game: game(120, 225, BUMPER),
  };
}

export function pen(pos: V3, rotDeg: number, color: RGB): SceneObject {
  return {
    name: 'Pen',
    pos: [pos[0], pos[1], pos[2] + 0.0052],
    rot: rotation(0, 0, rotDeg * deg),
    half: [0.073, 0.0052, 0.0075],
    stepScale: 0.85,
    sdf: (x, y, z) => {
      const t = x > 0.05 ? (x - 0.05) / 0.021 : 0;
      const body = Math.max(Math.hypot(y, z) - mix(0.0048, 0.001, t), Math.abs(x) - 0.071);
      const clip = sdBox(x + 0.045, y, z - 0.0056, 0.024, 0.0016, 0.0007, 0.0005);
      return Math.min(body, clip) - 0.0002;
    },
    shade: (s) => {
      if (s.x > 0.05 || (s.x < -0.0175 && s.x > -0.0195) || s.z > 0.0049 || s.x < -0.068) {
        paint(s, [0.82, 0.66, 0.36]);
        s.metal = true;
        s.rough = 0.22;
      } else {
        paint(s, color);
        s.rough = 0.12;
        s.f0 = 0.05;
      }
    },
    game: game(40, 170, BUMPER),
  };
}

// ---- room props ----------------------------------------------------------

/** Squashed-edge cushion. */
export function cushion(pos: V3, rotDeg: number, h: number, color: RGB): SceneObject {
  return {
    name: 'Floor cushion',
    pos,
    rot: rotation(0, 0, rotDeg * deg),
    center: [0, 0, 0.066],
    half: [h, h, 0.067],
    stepScale: 0.62,
    sdf: (x, y, z) => {
      const e = Math.max(Math.abs(x), Math.abs(y)) / h;
      const crown = 0.045 + 0.075 * sat(1 - e * e * e * e);
      const tuft = 0.032 * Math.exp(-(x * x + y * y) / 0.0014);
      return Math.max(extrude(sdRect2(x, y, h, h, 0.06), z - 0.066, 0.066, 0.022), (z - crown + tuft) * 0.7);
    },
    shade: (s) => {
      paint(s, color, 0.9 + 0.2 * fbm2(s.x * 12, s.y * 12, 3));
      const e = sdRect2(s.x, s.y, h, h, 0.06);
      if (e > -0.008) blend(s, [0.75, 0.68, 0.55], 0.8);
      if (Math.hypot(s.x, s.y) < 0.016) blend(s, [0.75, 0.68, 0.55], 0.9);
      weave(s, s.x, s.y, 0.0034, 0.5);
    },
    game: game(230, 30, BUMPER),
  };
}

export function yogaBlock(pos: V3, rotDeg: number, color: RGB): SceneObject {
  return {
    name: 'Silicone yoga block',
    pos: [pos[0], pos[1], pos[2] + 0.05],
    rot: rotation(0, 0, rotDeg * deg),
    half: [0.115, 0.0755, 0.05],
    sdf: (x, y, z) => sdBox(x, y, z, 0.115, 0.075, 0.05, 0.011),
    shade: (s) => {
      paint(s, color, 0.95 + 0.07 * noise2(s.x * 380 + s.z * 200, s.y * 380 + s.z * 130));
      s.rough = 0.8;
      if (s.nz > 0.8 && inked('FLOW', s.x + textWidth('FLOW', 0.026) / 2, 0.013 - s.y, 0.026)) {
        s.r *= 0.72; s.g *= 0.72; s.b *= 0.76;
      }
    },
    game: game(120, 250, BUMPER),
  };
}

/** Bent aluminium sheet: ramp up, deck, ramp down. */
export function bridge(pos: V3, rotDeg: number): SceneObject {
  const pts: [number, number][] = [[-0.33, 0.0015], [-0.12, 0.074], [0.12, 0.074], [0.33, 0.0015]];
  const hw = 0.115;
  const t = 0.0022;
  const line = (x: number, z: number) => {
    let d = 1;
    for (let i = 1; i < pts.length; i++) {
      const [ax, az] = pts[i - 1];
      const [bx, bz] = pts[i];
      const k = sat(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2));
      const e = Math.hypot(x - ax - (bx - ax) * k, z - az - (bz - az) * k);
      d = i === 1 ? e : smin(d, e, 0.012);
    }
    return d - t;
  };
  return {
    name: 'Laptop stand',
    pos,
    rot: rotation(0, 0, rotDeg * deg),
    center: [0, 0, 0.038],
    half: [0.336, hw + 0.001, 0.041],
    stepScale: 0.85,
    sdf: (x, y, z) => {
      const sheet = extrude(line(x, z), y, hw, 0.001);
      // side skirts close the underside so it reads as a solid stand
      const skirt = Math.max(Math.abs(Math.abs(y) - (hw - 0.004)) - 0.002, -z + 0.001, line(x, z) + z * 0 - 0.5, z - deckHeight(x) + 0.002);
      return Math.min(sheet, skirt);
    },
    shade: (s) => {
      paint(s, [0.8, 0.8, 0.79], 0.96 + 0.06 * noise2(s.x * 8, s.y * 2600));
      s.metal = true;
      s.rough = 0.46;
      const slot = sdRect2(Math.abs(s.x) - 0.06, s.y, 0.012, 0.055, 0.012);
      if (s.nz > 0.9 && slot < 0) {
        paint(s, [0.05, 0.05, 0.052]);
        s.metal = false;
        s.rough = 0.8;
      }
    },
    game: game(58, 150, RAMP),
  };
  function deckHeight(x: number) {
    const ax = Math.abs(x);
    return ax < 0.12 ? 0.074 : ax < 0.33 ? mix(0.074, 0.0015, (ax - 0.12) / 0.21) : 0;
  }
}

export function vase(pos: V3, scale: number, tint: RGB): SceneObject[] {
  const k = scale;
  const outer: [number, number][] = [
    [0.04, 0.004], [0.062, 0.03], [0.074, 0.07], [0.07, 0.11], [0.05, 0.155], [0.034, 0.195], [0.031, 0.225], [0.039, 0.25],
  ];
  const prof: number[] = [0, 0.001, 0.036, 0.001];
  for (const [r, z] of outer) prof.push(r, z);
  for (const [r, z] of [...outer].reverse()) prof.push(Math.max(0.02, r - 0.0032), z + (z < 0.03 ? 0.012 : 0));
  prof.push(0, 0.016);
  const sd = lathe(prof.map((v) => v * k), 0.0006);
  const stems: SceneObject[] = [];
  const parts: { a: number[]; b: number[]; r: number }[] = [];
  const buds: number[][] = [];
  for (let i = 0; i < 6; i++) {
    const a = i * 1.05 + 0.4;
    const lean = 0.05 + 0.035 * hash2(i, 9);
    let p = [Math.cos(a + 2.6) * 0.025 * k, Math.sin(a + 2.6) * 0.025 * k, 0.02 * k];
    for (let j = 1; j <= 7; j++) {
      const f = j / 7;
      const bend = f * f * lean * 2;
      const q = [Math.cos(a) * bend * k + (1 - f) * p[0], Math.sin(a) * bend * k + (1 - f) * p[1], (0.02 + 0.44 * f * (0.86 + 0.14 * hash2(i, 3))) * k];
      parts.push({ a: p, b: q, r: mix(0.0026, 0.0012, f) * k });
      if (j > 3) {
        for (let m = 0; m < 4; m++) {
          const g = hash2(i * 17 + j, m);
          const an = a + m * 1.7 + g * 2;
          buds.push([q[0] + Math.cos(an) * 0.016 * k, q[1] + Math.sin(an) * 0.016 * k, q[2] + (g - 0.6) * 0.03 * k, (0.006 + 0.004 * g) * k]);
        }
      }
      p = q;
    }
  }
  stems.push({
    name: 'Dried stems',
    pos,
    center: [0, 0, 0.26 * k],
    half: [0.19 * k, 0.19 * k, 0.25 * k],
    stepScale: 0.9,
    sdf: (x, y, z) => {
      let d = 1;
      for (const c of parts) {
        const e = sdCapsule(x, y, z, c.a[0], c.a[1], c.a[2], c.b[0], c.b[1], c.b[2], c.r);
        if (e < d) d = e;
      }
      for (const b of buds) {
        const dx = x - b[0], dy = y - b[1], dz = (z - b[2]) * 0.7;
        const e = Math.sqrt(dx * dx + dy * dy + dz * dz) - b[3];
        if (e < d) d = e;
      }
      return d;
    },
    shade: (s) => {
      const h = s.z / (0.46 * k);
      paint(s, [mix(0.2, 0.72, h), mix(0.14, 0.42, h), mix(0.07, 0.26, h)], 0.8 + 0.4 * noise2(s.x * 160, s.z * 160));
      s.rough = 1;
    },
    game: game(120, 190, BUMPER),
  });
  return [
    {
      name: 'Glass vase',
      pos,
      center: [0, 0, 0.126 * k],
      half: [0.077 * k, 0.077 * k, 0.127 * k],
      sdf: sd,
      stepScale: 0.9,
      noShadow: true,
      shade: (s) => {
        s.thin = true;
        paint(s, tint);
      },
      game: game(22, 200, BUMPER),
    },
    ...stems,
  ];
}

export { FLAT, RAMP, BUMPER, SOFT };
