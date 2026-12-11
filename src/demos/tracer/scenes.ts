/** The built-in course. World units are metres; the playing surface is z = 0. */
import { fbm2, hash2, mix, noise2, rotation, sat, sdRect2, smooth } from './math.ts';
import { bridge, BUMPER, cushion, FLAT, game, mug, notebook, slab, SOFT, vase, weave, wood, yogaBlock } from './props.ts';
import type { SceneDef, Surf } from './render.ts';

const deg = Math.PI / 180;

function planks(s: Surf) {
  const W = 0.118;
  const row = Math.floor(s.wy / W);
  const off = hash2(row, 4) * 1.3;
  const L = 1.15;
  const col = Math.floor((s.wx + off) / L);
  const id = hash2(row * 13 + col, row + 7);
  const fy = s.wy - row * W;
  const fx = s.wx + off - col * L;
  wood(s, s.wx + id * 9, s.wy + id * 5, [0.2, 0.108, 0.054], [0.39, 0.24, 0.135], 0.8);
  const tone = 0.8 + 0.36 * id;
  s.r *= tone * (1 + 0.06 * (id - 0.5));
  s.g *= tone;
  s.b *= tone;
  const seam = Math.min(fy, W - fy, fx, L - fx);
  const k = smooth(0.0004, 0.0022, seam);
  s.r *= mix(0.22, 1, k);
  s.g *= mix(0.2, 1, k);
  s.b *= mix(0.2, 1, k);
  s.rough = 0.36;
}

const RUG_HX = 0.62;
const RUG_HY = 0.4;
function kilim(s: Surf) {
  const { x, y } = s;
  const cream = [0.6, 0.5, 0.36], rust = [0.42, 0.1, 0.045], ink = [0.035, 0.055, 0.1], ochre = [0.55, 0.3, 0.07];
  let c = rust;
  const bx = RUG_HX - Math.abs(x);
  const by = RUG_HY - Math.abs(y);
  // step the geometry so diamonds read as woven
  const q = 0.012;
  const sx = Math.round(x / q) * q;
  const sy = Math.round(y / q) * q;
  if (bx < 0.035) c = Math.floor(sy / 0.024) & 1 ? cream : ink;
  else if (bx < 0.1) {
    const t = Math.abs(((sy + 4) % 0.11) - 0.055);
    c = t * 1.0 < (bx - 0.035) * 0.75 ? ochre : ink;
  } else if (bx < 0.112) c = cream;
  else {
    const u = Math.abs(((sx + 4.0) % 0.28) - 0.14);
    const v = Math.abs(((sy + 4.0) % 0.28) - 0.14);
    const d = u + v;
    if (d < 0.03) c = cream;
    else if (d < 0.062) c = ink;
    else if (d < 0.086) c = ochre;
    else if (d < 0.1) c = cream;
    else if (d > 0.2) c = ink;
    else if (d > 0.186) c = cream;
  }
  if (by < 0.012) c = ink;
  const wear = 0.82 + 0.3 * fbm2(x * 14, y * 14, 3);
  s.r = c[0] * wear;
  s.g = c[1] * wear;
  s.b = c[2] * wear;
  // rib weave
  const rib = Math.sin(y * 900);
  s.ny += rib * 0.28;
  const k = 0.84 + 0.16 * noise2(x * 420, y * 200) + 0.05 * rib;
  s.r *= k;
  s.g *= k;
  s.b *= k;
  s.rough = 1;
}

export const livingRoom: SceneDef = {
  id: 'living-room',
  name: 'Cozy Living Room',
  camera: { eye: [0, -1.42, 1.5], target: [0, 0.06, 0], up: [0, 0, 1], fovX: 50 },
  exposure: 1.06,
  sun: {
    dir: [0.66, 0.1, 0.56],
    color: [2.5, 1.85, 1.2],
    spread: 0.016,
    goboZ: 1.6,
    gobo: (x, y) => {
      const bar = (t: number, period: number, width: number) => {
        const f = Math.abs(t / period - Math.round(t / period)) * period;
        return smooth(width * 0.5, width * 0.5 + 0.03, f);
      };
      const u = x - 1.2;
      const inX = smooth(0.0, 0.05, u) * smooth(1.5, 1.45, u);
      return inX * bar(u + 0.0, 0.75, 0.07) * bar(y - 0.12, 0.62, 0.06) * smooth(1.02, 0.98, y) * smooth(-1.4, -1.3, y);
    },
  },
  softboxes: [
    { corner: [1.9, -0.9, 0.5], u: [0, 1.9, 0], v: [0, 0, 1.4], color: [1.9, 1.95, 2.1] },
    { corner: [-1.3, 0.9, 1.7], u: [0.4, 0, 0], v: [0, 0.4, 0], color: [5, 3.1, 1.5] },
  ],
  sky: (dx, _dy, dz, out) => {
    const k = 0.2 + 0.12 * sat(dz) + 0.1 * sat(dx);
    out[0] = k * 1.02;
    out[1] = k;
    out[2] = k * 0.97;
  },
  objects: [
    slab('Hardwood floor', -2.6, -1.6, 2.6, 1.6, -0.05, 0, planks, game(78, 100, FLAT)),
    slab('Wall', -3, 1.12, 3, 1.3, 0, 2.6, (s) => {
      const n = fbm2(s.wx * 14, s.wz * 14, 4);
      s.r = 0.6 + 0.04 * n; s.g = 0.55 + 0.04 * n; s.b = 0.48 + 0.04 * n;
      s.rough = 1;
    }, game(90, 120, BUMPER)),
    {
      name: 'Skirting board',
      pos: [0, 1.108, 0.055],
      half: [3, 0.012, 0.055],
      sdf: (_x, y, z) => Math.hypot(Math.max(0, Math.abs(y) - 0.009), Math.max(0, Math.abs(z) - 0.051)) - 0.003,
      shade: (s) => { s.r = 0.74; s.g = 0.71; s.b = 0.66; s.rough = 0.4; },
      game: game(60, 130, BUMPER),
    },
    // kilim rug
    {
      name: 'Woven rug',
      pos: [0.46, 0.16, 0.0035],
      rot: rotation(0, 0, 9 * deg),
      half: [RUG_HX + 0.052, RUG_HY, 0.004],
      stepScale: 0.9,
      sdf: (x, y, z) => {
        const body = Math.max(sdRect2(x, y, RUG_HX, RUG_HY, 0.004), Math.abs(z) - 0.0035);
        // tasselled fringe on the short ends
        const ty = Math.abs(y / 0.0125 - Math.round(y / 0.0125)) * 0.0125;
        const wob = 0.0016 * Math.sin(x * 160 + Math.round(y / 0.0125) * 2.1);
        const tassel = Math.max(Math.hypot(Math.abs(ty + wob * 0.4) - 0.001, z + 0.001) - 0.0022, Math.abs(x) - RUG_HX - 0.045, Math.abs(y) - RUG_HY + 0.006);
        return Math.min(body, tassel);
      },
      shade: (s) => {
        if (Math.abs(s.x) > RUG_HX - 0.0005) { s.r = 0.6; s.g = 0.52; s.b = 0.4; s.rough = 1; }
        else kilim(s);
      },
      game: game(228, 30, SOFT),
    },
    yogaBlock([0.5, 0.36, 0.007], -24, [0.3, 0.14, 0.42]),
    ...vase([-0.16, 0.4, 0], 1.0, [0.8, 0.93, 0.9]),
    bridge([-0.52, -0.08, 0], 38),
    cushion([-0.98, 0.52, 0], 14, 0.24, [0.13, 0.21, 0.17]),
    notebook('Coffee-table book', [0.72, -0.5, 0.014], 24, 0.15, 0.11, 0.014, [0.62, 0.55, 0.44], { title: 'LINKS', bounce: 118 }),
    ...mug([0.69, -0.49, 0.028], 120, [0.56, 0.25, 0.14]),
    // sofa, back left
    {
      name: 'Sofa',
      pos: [-1.35, 0.98, 0],
      center: [0, 0, 0.3],
      half: [0.62, 0.3, 0.31],
      sdf: (x, y, z) => {
        const base = boxAt(x, y, z - 0.22, 0.6, 0.28, 0.13, 0.04);
        const legs = Math.max(Math.hypot(Math.abs(x) - 0.52, Math.abs(y) - 0.2) - 0.022, Math.abs(z - 0.05) - 0.05);
        return Math.min(base, legs);
      },
      shade: (s) => {
        if (s.z < 0.09) { s.r = 0.25; s.g = 0.13; s.b = 0.06; s.rough = 0.5; return; }
        s.r = 0.33; s.g = 0.29; s.b = 0.23;
        weave(s, s.x + s.y, s.z + s.y, 0.004, 0.4);
      },
      game: game(220, 40, BUMPER),
    },
  ],
};

function boxAt(x: number, y: number, z: number, hx: number, hy: number, hz: number, r: number) {
  const qx = Math.abs(x) - hx + r, qy = Math.abs(y) - hy + r, qz = Math.abs(z) - hz + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
}

export const SCENES: SceneDef[] = [livingRoom];
