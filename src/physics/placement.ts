/** Automatic tee and cup placement, route-finding and par. */
import { mulberry32 } from '../perception/geometry.ts';
import { Role } from '../perception/materials.ts';
import { Cell, cellAt, cellCentre, sample } from './course.ts';
import type { Course } from './course.ts';
import { BALL_RADIUS, COURSE_SPAN } from './tuning.ts';

export interface Spot {
  x: number;
  y: number;
}

export interface Hole {
  tee: Spot;
  cup: Spot;
  par: number;
  /** walkable route from tee to cup, flat [x, y, ...] */
  route: number[];
}

const NAV = 3;

/** Coarse walkable graph of the course. */
interface Nav {
  w: number;
  h: number;
  open: Uint8Array;
  height: Float32Array;
  cost: Float32Array;
}

const navCache = new WeakMap<Course, Nav>();

function navOf(c: Course): Nav {
  const hit = navCache.get(c);
  if (hit) return hit;
  const w = Math.floor(c.cols / NAV);
  const h = Math.floor(c.rows / NAV);
  const nav: Nav = { w, h, open: new Uint8Array(w * h), height: new Float32Array(w * h), cost: new Float32Array(w * h) };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const k = (y * NAV + 1) * c.cols + x * NAV + 1;
      nav.open[i] = c.clearance[k] > BALL_RADIUS * 1.02 ? 1 : 0;
      nav.height[i] = c.ground[k];
      nav.cost[i] = 1 + Math.max(0, c.friction[k] - 0.05) * 3;
    }
  }
  navCache.set(c, nav);
  return nav;
}

const navIndex = (c: Course, nav: Nav, s: Spot) => {
  const x = Math.floor((s.x - c.x0) / c.cell / NAV);
  const y = Math.floor((s.y - c.y0) / c.cell / NAV);
  return x < 0 || y < 0 || x >= nav.w || y >= nav.h ? -1 : y * nav.w + x;
};

/** Dijkstra from a spot over the whole course. Drops are one-way; climbs must be rollable. */
function flood(c: Course, from: Spot): { dist: Float64Array; prev: Int32Array } | null {
  const nav = navOf(c);
  const start = navIndex(c, nav, from);
  if (start < 0 || !nav.open[start]) return null;
  const n = nav.w * nav.h;
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const heap: number[] = [];
  const key: number[] = [];
  const push = (i: number, k: number) => {
    let p = heap.length;
    heap.push(i);
    key.push(k);
    while (p > 0) {
      const q = (p - 1) >> 1;
      if (key[q] <= key[p]) break;
      [heap[p], heap[q]] = [heap[q], heap[p]];
      [key[p], key[q]] = [key[q], key[p]];
      p = q;
    }
  };
  const pop = (): [number, number] => {
    const i = heap[0];
    const k = key[0];
    const li = heap.pop()!;
    const lk = key.pop()!;
    if (heap.length) {
      heap[0] = li;
      key[0] = lk;
      let p = 0;
      for (;;) {
        let q = p * 2 + 1;
        if (q >= heap.length) break;
        if (q + 1 < heap.length && key[q + 1] < key[q]) q++;
        if (key[p] <= key[q]) break;
        [heap[p], heap[q]] = [heap[q], heap[p]];
        [key[p], key[q]] = [key[q], key[p]];
        p = q;
      }
    }
    return [i, k];
  };
  const unitCell = c.cell * NAV;
  dist[start] = 0;
  push(start, 0);
  while (heap.length) {
    const [i, d] = pop();
    if (d > dist[i]) continue;
    const x = i % nav.w;
    const y = Math.floor(i / nav.w);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= nav.w || yy >= nav.h) continue;
        const j = yy * nav.w + xx;
        if (!nav.open[j]) continue;
        const len = Math.hypot(dx, dy) * unitCell;
        const climb = nav.height[j] - nav.height[i];
        if (climb > BALL_RADIUS * 0.7) continue;
        const nd = d + len * nav.cost[j] + Math.max(0, climb) * 2;
        if (nd < dist[j]) {
          dist[j] = nd;
          prev[j] = i;
          push(j, nd);
        }
      }
    }
  }
  return { dist, prev };
}

function trace(c: Course, f: { dist: Float64Array; prev: Int32Array }, to: Spot): number[] | null {
  const nav = navOf(c);
  let i = navIndex(c, nav, to);
  if (i < 0 || !Number.isFinite(f.dist[i])) return null;
  const out: number[] = [];
  while (i >= 0) {
    const x = i % nav.w;
    const y = Math.floor(i / nav.w);
    out.push(c.y0 + (y * NAV + 1.5) * c.cell, c.x0 + (x * NAV + 1.5) * c.cell);
    i = f.prev[i];
  }
  return out.reverse();
}

/** Can a ball roll straight from a to b without touching anything? */
export function clearShot(c: Course, a: Spot, b: Spot): boolean {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const steps = Math.ceil(len / (c.cell * 1.5));
  let h = sample(c, c.ground, a.x, a.y);
  for (let k = 0; k <= steps; k++) {
    const t = k / Math.max(1, steps);
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    const i = cellAt(c, x, y);
    if (i < 0) return false;
    if (c.clearance[i] < BALL_RADIUS) return false;
    const next = c.ground[i];
    if (next - h > BALL_RADIUS * 0.7) return false;
    h = next;
  }
  return true;
}

/** Pull the route taut and count the straight legs. */
function legs(c: Course, route: number[]): { count: number; taut: number[] } {
  const taut = [route[0], route[1]];
  let i = 0;
  const n = route.length / 2;
  while (i < n - 1) {
    let j = n - 1;
    while (j > i + 1 && !clearShot(c, { x: route[i * 2], y: route[i * 2 + 1] }, { x: route[j * 2], y: route[j * 2 + 1] })) {
      j = Math.max(i + 1, j - Math.max(1, Math.floor((j - i) / 12)));
    }
    taut.push(route[j * 2], route[j * 2 + 1]);
    i = j;
  }
  return { count: taut.length / 2 - 1, taut };
}

function routeLength(route: number[]): number {
  let s = 0;
  for (let i = 2; i < route.length; i += 2) s += Math.hypot(route[i] - route[i - 2], route[i + 1] - route[i - 1]);
  return s;
}

/** Par 2 for an open putt, up to 4 for bends, drag and distance. */
export function parFor(c: Course, route: number[]): number {
  const { count, taut } = legs(c, route);
  const length = routeLength(taut);
  let heavy = 0, total = 0;
  for (let i = 0; i < route.length; i += 2) {
    const k = cellAt(c, route[i], route[i + 1]);
    if (k < 0) continue;
    total++;
    if (c.friction[k] > 0.13) heavy++;
  }
  let par = 2;
  if (count >= 2) par++;
  if (count >= 4 || length > COURSE_SPAN * 1.15) par++;
  if (total && heavy / total > 0.45) par++;
  return Math.min(4, par);
}

export interface SpotCheck {
  ok: boolean;
  reason: string;
}

/** Is this a legal place for a tee or cup? */
export function checkSpot(c: Course, s: Spot, kind: 'tee' | 'cup'): SpotCheck {
  const i = cellAt(c, s.x, s.y);
  if (i < 0 || c.flags[i] & Cell.Frame) return { ok: false, reason: 'Outside the photo' };
  if (c.flags[i] & Cell.Void) return { ok: false, reason: 'Off the table' };
  if (c.flags[i] & Cell.Wall) return { ok: false, reason: 'Inside an object' };
  if (c.clearance[i] < BALL_RADIUS * (kind === 'cup' ? 2.3 : 1.4)) return { ok: false, reason: 'Too close to an edge' };
  if (Math.hypot(c.slopeX[i], c.slopeY[i]) > (kind === 'cup' ? 0.14 : 0.05)) return { ok: false, reason: 'Too steep' };
  return { ok: true, reason: '' };
}

export interface LayoutCheck {
  tee: SpotCheck;
  cup: SpotCheck;
  reachable: boolean;
  par: number;
  route: number[];
}

/** Validate a hand-placed tee and cup. */
export function checkLayout(c: Course, tee: Spot, cup: Spot): LayoutCheck {
  const t = checkSpot(c, tee, 'tee');
  const k = checkSpot(c, cup, 'cup');
  const bad: LayoutCheck = { tee: t, cup: k, reachable: false, par: 2, route: [] };
  if (!t.ok || !k.ok) return bad;
  if (Math.hypot(tee.x - cup.x, tee.y - cup.y) < BALL_RADIUS * 7) {
    return { ...bad, cup: { ok: false, reason: 'Too close to the tee' } };
  }
  const f = flood(c, tee);
  const route = f && trace(c, f, cup);
  if (!route) return { ...bad, cup: { ok: false, reason: 'No way through' } };
  return { tee: t, cup: k, reachable: true, par: parFor(c, route), route };
}

/** Is this part of the picture free of HUD, and how big are things there? */
function screenFit(c: Course, s: Spot, flag: boolean): { ok: boolean; v: number; px: number } {
  const { cam } = c.frame;
  const ground = sample(c, c.ground, s.x, s.y);
  const p = c.frame.project(s.x, s.y, ground);
  const u = p.u / cam.width;
  const v = p.v / cam.height;
  const underHud = (uu: number, vv: number) =>
    (uu < 0.22 && vv < 0.21) || (uu > 0.66 && vv < 0.12) || ((uu < 0.27 || uu > 0.64) && vv > 0.85);
  let ok = u > 0.07 && u < 0.93 && v > 0.11 && v < 0.82 && !underHud(u, v);
  if (ok && flag) {
    // the flag needs headroom too
    const tip = c.frame.project(s.x, s.y + BALL_RADIUS * 6 * c.frame.n[2] ** 2, ground + BALL_RADIUS * 9.5);
    const tv = tip.v / cam.height;
    ok = tv > 0.03 && !underHud(tip.u / cam.width, tv);
  }
  return { ok, v, px: p.scale };
}

/**
 * Choose a fun tee and cup. Deterministic per seed; pass earlier holes so a
 * shuffle always lands somewhere new.
 */
export function placeHole(c: Course, seed: number, previous: Hole[] = []): Hole | null {
  const rnd = mulberry32(seed * 7919 + 13);
  const n = c.cols * c.rows;
  const area = (need: number, slope: number, strict: boolean, flag: boolean): Spot[] => {
    const out: Spot[] = [];
    for (let tries = 0; tries < 9000 && out.length < 260; tries++) {
      const i = Math.floor(rnd() * n);
      if (c.flags[i] || c.clearance[i] < need) continue;
      if (strict && (c.role[i] === Role.Soft || c.friction[i] > 0.15)) continue;
      if (Math.hypot(c.slopeX[i], c.slopeY[i]) > slope) continue;
      const [x, y] = cellCentre(c, i);
      const s = { x, y };
      if (!screenFit(c, s, flag).ok) continue;
      out.push(s);
    }
    return out;
  };
  let tees: Spot[] = [];
  let cups: Spot[] = [];
  for (const k of [1, 0.7, 0.45]) {
    tees = area(BALL_RADIUS * 3.2 * k, 0.02, k === 1, false);
    cups = area(BALL_RADIUS * Math.max(2.4, 4.2 * k), 0.035, k === 1, k > 0.5);
    if (tees.length > 8 && cups.length > 8) break;
  }
  let closest = COURSE_SPAN * 0.3;
  if (tees.length < 2 || cups.length < 2) {
    // a crowded photo: take any legal spot at all
    closest = COURSE_SPAN * 0.16;
    for (let i = 0; i < n; i += 3) {
      if (c.flags[i] || c.clearance[i] < BALL_RADIUS * 1.5) continue;
      const [x, y] = cellCentre(c, i);
      if (checkSpot(c, { x, y }, 'tee').ok) tees.push({ x, y });
      if (checkSpot(c, { x, y }, 'cup').ok) cups.push({ x, y });
    }
  }
  if (!tees.length || !cups.length) return null;

  const centreScale = c.frame.project(0, 0, 0).scale;
  let best: { score: number; tee: Spot; cup: Spot; f: NonNullable<ReturnType<typeof flood>> } | null = null;
  const target = COURSE_SPAN * (0.62 + rnd() * 0.5);
  // a small random hand of options keeps every shuffle fresh
  const rounds = Math.min(8, tees.length);
  for (let r = 0; r < rounds; r++) {
    const tee = tees[Math.floor(rnd() * tees.length)];
    const f = flood(c, tee);
    if (!f) continue;
    const nav = navOf(c);
    const teeFit = screenFit(c, tee, false);
    for (let q = 0; q < 26; q++) {
      const cup = cups[Math.floor(rnd() * cups.length)];
      const gi = navIndex(c, nav, cup);
      const geo = gi >= 0 ? f.dist[gi] : Infinity;
      if (!Number.isFinite(geo)) continue;
      const direct = Math.hypot(tee.x - cup.x, tee.y - cup.y);
      if (direct < closest) continue;
      const cupFit = screenFit(c, cup, false);
      let score = -Math.abs(geo - target) / target;
      score += Math.min(0.5, geo / direct - 1) * 1.3;
      if (!clearShot(c, tee, cup)) score += 0.45;
      score += (teeFit.v - cupFit.v) * 0.5;
      // do not hide the cup in the tiny far corner of an angled photo
      score -= Math.max(0, 0.85 - Math.min(cupFit.px, teeFit.px) / centreScale) * 5;
      score += Math.min(0.25, terrainChanges(c, tee, cup) * 0.06);
      score += rnd() * 0.6;
      for (const old of previous.slice(-6)) {
        const gap = Math.hypot(old.tee.x - tee.x, old.tee.y - tee.y) + Math.hypot(old.cup.x - cup.x, old.cup.y - cup.y);
        score -= Math.max(0, 1 - gap / (COURSE_SPAN * 0.8)) * 1.1;
      }
      if (!best || score > best.score) best = { score, tee, cup, f };
    }
  }
  if (!best) return null;
  const route = trace(c, best.f, best.cup);
  if (!route) return null;
  return { tee: best.tee, cup: best.cup, route, par: parFor(c, route) };
}

/** How many times the surface feel changes along the straight line. */
function terrainChanges(c: Course, a: Spot, b: Spot): number {
  let last = -1;
  let count = 0;
  for (let k = 0; k <= 24; k++) {
    const i = cellAt(c, a.x + ((b.x - a.x) * k) / 24, a.y + ((b.y - a.y) * k) / 24);
    if (i < 0) continue;
    const band = c.flags[i] & Cell.Wall ? 9 : c.friction[i] < 0.033 ? 0 : c.friction[i] < 0.082 ? 1 : c.friction[i] < 0.14 ? 2 : 3;
    if (last >= 0 && band !== last) count++;
    last = band;
  }
  return count;
}
