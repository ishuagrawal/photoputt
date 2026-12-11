/**
 * Sub-stepped 2.5D golf physics on a Course grid.
 *
 * The simulation is fully deterministic (surface texture is hashed, not
 * random), so the aim preview is the real shot, not an approximation of it.
 */
import { Role, impactKind } from '../perception/materials.ts';
import type { MaterialKind } from '../perception/materials.ts';
import { Cell, cellAt, sample } from './course.ts';
import type { Course } from './course.ts';
import { BALL_RADIUS, CONTACT_REACH, GRAVITY, PRESETS, ROLL_GRAVITY } from './tuning.ts';
import type { PresetFeel, Tuning } from './tuning.ts';

export type Phase = 'rest' | 'rolling' | 'holed' | 'sunk' | 'falling' | 'out';

export interface Ball {
  x: number;
  y: number;
  /** height of the ball's underside above the plane */
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** side spin, rad/s */
  spin: number;
  airborne: boolean;
  /** how far it has dropped into the cup so far */
  drop: number;
  dropV: number;
  phase: Phase;
  /** seconds in the current phase */
  clock: number;
  still: number;
}

export interface Cup {
  x: number;
  y: number;
}

export type SimEvent =
  | { type: 'bounce'; x: number; y: number; z: number; nx: number; ny: number; speed: number; kind: MaterialKind; bounce: number }
  | { type: 'land'; x: number; y: number; speed: number }
  | { type: 'lip'; x: number; y: number; speed: number }
  | { type: 'holed'; speed: number }
  | { type: 'sunk' }
  | { type: 'fall' }
  | { type: 'out' }
  | { type: 'rest' };

export interface Contact {
  nx: number;
  ny: number;
  depth: number;
  bounce: number;
  friction: number;
}

export interface World {
  course: Course;
  tuning: Tuning;
  cup: Cup | null;
}

const STEP = 1 / 480;

export function newBall(course: Course, x: number, y: number): Ball {
  return {
    x, y, z: sample(course, course.ground, x, y), vx: 0, vy: 0, vz: 0, spin: 0,
    airborne: false, drop: 0, dropV: 0, phase: 'rest', clock: 0, still: 0,
  };
}

export const ballRadius = (t: Tuning) => BALL_RADIUS * t.ballSize;
export const cupRadius = (t: Tuning) => ballRadius(t) * PRESETS[t.preset].cup;
/** Tallest step the ball rolls over rather than bouncing off. */
export const stepHeight = (t: Tuning) => ballRadius(t) * 0.78 * t.wall;

/** Is this cell a wall to a ball whose underside is at height z? */
export function blocks(course: Course, cell: number, z: number, step: number, bump: number): boolean {
  const f = course.flags[cell];
  if (f & Cell.Frame) return true;
  if (f & Cell.Void) return false;
  const top = f & Cell.Wall ? course.top[cell] : course.top[cell] * bump;
  return top - z > step;
}

const FADE_FROM = Math.cos((45 * Math.PI) / 180);
const FADE_TO = Math.cos((15 * Math.PI) / 180);

/** Trust in a map normal, from the cosine between it and the geometric one: full within 15 degrees, none past 45. */
function agreement(cos: number): number {
  const t = Math.max(0, Math.min(1, (cos - FADE_FROM) / (FADE_TO - FADE_FROM)));
  return t * t * (3 - 2 * t);
}

const contact: Contact = { nx: 0, ny: 0, depth: 0, bounce: 0, friction: 0 };

/**
 * Circle-versus-grid contact. The bounce direction blends the geometric edge
 * normal (integrated over a disc, so grid stair-steps cancel out) with the
 * object's own decoded surface normal, trusting the latter less the more the
 * two disagree.
 */
export function findContact(course: Course, x: number, y: number, z: number, r: number, step: number, bump: number): Contact | null {
  const { cell, cols, rows } = course;
  const reach = r * CONTACT_REACH;
  const here = cellAt(course, x, y);
  // nothing solid nearby, and no floor in reach that this ball would count as a step
  if (here >= 0 && course.wallDistance[here] > reach + cell * 1.5 && course.rise[here] * bump <= step) return null;
  const cx0 = Math.max(0, Math.floor((x - reach - course.x0) / cell));
  const cx1 = Math.min(cols - 1, Math.floor((x + reach - course.x0) / cell));
  const cy0 = Math.max(0, Math.floor((y - reach - course.y0) / cell));
  const cy1 = Math.min(rows - 1, Math.floor((y + reach - course.y0) / cell));
  let gx = 0, gy = 0;
  let nearest = Infinity;
  let e = 0, mu = 0, ew = 0;
  for (let cy = cy0; cy <= cy1; cy++) {
    const ly = course.y0 + cy * cell;
    const qy = y < ly ? ly : y > ly + cell ? ly + cell : y;
    for (let cx = cx0; cx <= cx1; cx++) {
      const c = cy * cols + cx;
      if (!blocks(course, c, z, step, bump)) continue;
      const lx = course.x0 + cx * cell;
      const qx = x < lx ? lx : x > lx + cell ? lx + cell : x;
      let dx = x - qx;
      let dy = y - qy;
      let d = Math.sqrt(dx * dx + dy * dy);
      if (d >= reach) continue;
      if (d < nearest) nearest = d;
      const w = (reach - d) * (reach - d);
      if (d < 1e-6) {
        dx = x - (lx + cell / 2);
        dy = y - (ly + cell / 2);
        d = Math.sqrt(dx * dx + dy * dy) || 1;
      }
      gx += (dx / d) * w;
      gy += (dy / d) * w;
      if (d < r * 1.15) {
        e += course.bounce[c] * w;
        mu += course.friction[c] * w;
        ew += w;
      }
    }
  }
  if (nearest >= r) return null;
  let len = Math.hypot(gx, gy);
  if (len < 1e-12) {
    gx = 1;
    gy = 0;
    len = 1;
  }
  let nx = gx / len;
  let ny = gy / len;
  // a second look at the same cells, now that we know which way the surface faces
  let mx = 0, my = 0, mw = 0;
  for (let cy = cy0; cy <= cy1; cy++) {
    const ly = course.y0 + cy * cell;
    const qy = y < ly ? ly : y > ly + cell ? ly + cell : y;
    for (let cx = cx0; cx <= cx1; cx++) {
      const c = cy * cols + cx;
      const wx = course.wallX[c];
      const wy = course.wallY[c];
      if ((wx === 0 && wy === 0) || !blocks(course, c, z, step, bump)) continue;
      const lx = course.x0 + cx * cell;
      const qx = x < lx ? lx : x > lx + cell ? lx + cell : x;
      const d = Math.hypot(x - qx, y - qy);
      if (d >= r * 1.15) continue;
      const w = (reach - d) * (reach - d) * agreement((wx * nx + wy * ny) / Math.hypot(wx, wy));
      mx += wx * w;
      my += wy * w;
      mw += w;
    }
  }
  if (mw > 0) {
    mx /= mw;
    my /= mw;
    const conf = Math.hypot(mx, my);
    if (conf > 1e-6) {
      const ux = mx / conf;
      const uy = my / conf;
      const k = 0.6 * Math.min(1, conf) * agreement(ux * nx + uy * ny);
      nx = nx * (1 - k) + ux * k;
      ny = ny * (1 - k) + uy * k;
      const l = Math.hypot(nx, ny);
      nx /= l;
      ny /= l;
    }
  }
  contact.nx = nx;
  contact.ny = ny;
  contact.depth = r - nearest;
  contact.bounce = ew > 0 ? e / ew : 0.6;
  contact.friction = ew > 0 ? mu / ew : 0.05;
  return contact;
}

/** Advance by dt seconds. */
export function advance(w: World, b: Ball, dt: number, emit: (e: SimEvent) => void) {
  const steps = Math.max(1, Math.round(dt / STEP));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    substep(w, b, h, emit);
    if (b.phase === 'rest' || b.phase === 'sunk' || b.phase === 'out') break;
  }
}

function cellHash(i: number): number {
  let v = Math.imul(i ^ 0x5bd1e995, 2654435761);
  v ^= v >>> 15;
  return ((v >>> 0) / 4294967296) * 2 - 1;
}

function substep(w: World, b: Ball, h: number, emit: (e: SimEvent) => void) {
  const { course, tuning, cup } = w;
  const feel: PresetFeel = PRESETS[tuning.preset];
  const r = ballRadius(tuning);
  b.clock += h;

  if (b.phase === 'holed') {
    sinkIntoCup(w, b, h, emit);
    return;
  }
  if (b.phase === 'falling') {
    b.vz -= GRAVITY * h;
    b.z += b.vz * h;
    b.x += b.vx * h;
    b.y += b.vy * h;
    if (b.clock > 0.75) {
      b.phase = 'out';
      emit({ type: 'out' });
    }
    return;
  }
  if (b.phase !== 'rolling') return;

  // ---- forces along the surface
  const cell = cellAt(course, b.x, b.y);
  const mu = (cell >= 0 ? course.friction[cell] : 0.05) * feel.friction;
  let slopePull = 0;
  if (!b.airborne) {
    const tilt = Math.PI / 180;
    const sx = sample(course, course.slopeX, b.x, b.y) * tuning.bump + Math.tan(tuning.tiltX * tilt);
    const sy = sample(course, course.slopeY, b.x, b.y) * tuning.bump + Math.tan(tuning.tiltY * tilt);
    b.vx -= ROLL_GRAVITY * sx * h;
    b.vy -= ROLL_GRAVITY * sy * h;
    slopePull = ROLL_GRAVITY * Math.hypot(sx, sy);
    const speed = Math.hypot(b.vx, b.vy);
    // Coulomb rolling resistance plus a viscous term that cloth has more of
    const dec = (mu * GRAVITY + (0.12 + mu * 2.6) * speed) * h;
    if (speed <= dec) {
      b.vx = b.vy = 0;
    } else {
      const k = 1 - dec / speed;
      b.vx *= k;
      b.vy *= k;
      // fibres and keycaps nudge the line very slightly
      const rough = cell >= 0 ? (mu > 0.13 ? 0.5 : course.role[cell] === Role.Ramp ? 0.3 : 0) : 0;
      if (rough > 0) {
        const a = cellHash(cell) * rough * h * (0.6 + 0.6 / (0.3 + speed));
        const vx = b.vx;
        b.vx -= b.vy * a;
        b.vy += vx * a;
      }
    }
    b.spin *= 1 - Math.min(1, 5 * h);
  } else {
    b.vz -= GRAVITY * h;
  }

  // ---- move
  const oldZ = b.z;
  b.x += b.vx * h;
  b.y += b.vy * h;
  const floor = sample(course, course.ground, b.x, b.y) * tuning.bump;
  if (!b.airborne) {
    const free = b.z + b.vz * h - 0.5 * GRAVITY * h * h;
    if (floor < free - r * 0.03) {
      b.airborne = true;
      b.z = free;
      b.vz -= GRAVITY * h;
    } else {
      b.z = floor;
      const climb = (floor - oldZ) / h;
      const blend = Math.min(1, h / 0.015);
      b.vz += (Math.max(-1.5, Math.min(1.5, climb)) - b.vz) * blend;
    }
  } else {
    b.z += b.vz * h;
    if (b.z <= floor) {
      // which way the ground faces; next to a ledge the height field is too blurred to say
      const at = cellAt(course, b.x, b.y);
      const smooth = at >= 0 && course.clearance[at] > course.cell * 3;
      const sx = smooth ? sample(course, course.slopeX, b.x, b.y) * tuning.bump : 0;
      const sy = smooth ? sample(course, course.slopeY, b.x, b.y) * tuning.bump : 0;
      const up = 1 / Math.sqrt(1 + sx * sx + sy * sy);
      const hit = (b.vx * sx + b.vy * sy - b.vz) * up;
      b.z = floor;
      if (hit > 0.12) emit({ type: 'land', x: b.x, y: b.y, speed: hit });
      if (hit > 0.28) {
        const back = hit * 0.36 * (cell >= 0 ? 0.5 + course.bounce[cell] * 0.6 : 0.7);
        b.vx = (b.vx - sx * up * hit) * 0.94 - sx * up * back;
        b.vy = (b.vy - sy * up * hit) * 0.94 - sy * up * back;
        b.vz = (b.vz + up * hit) * 0.94 + up * back;
      } else {
        if (hit > 0) {
          b.vx -= sx * up * hit;
          b.vy -= sy * up * hit;
        }
        b.airborne = false;
        b.vz = 0;
      }
    }
  }

  // ---- walls
  const step = stepHeight(tuning);
  for (let k = 0; k < 3; k++) {
    const hit = findContact(course, b.x, b.y, b.z, r, step, tuning.bump);
    if (!hit) break;
    b.x += hit.nx * hit.depth;
    b.y += hit.ny * hit.depth;
    const vn = b.vx * hit.nx + b.vy * hit.ny;
    if (vn < 0) {
      const impact = -vn;
      const e = Math.min(0.97, hit.bounce * feel.bounce) * (impact < 0.06 ? 0.6 : 1);
      const tx = -hit.ny;
      const ty = hit.nx;
      const jn = (1 + e) * impact;
      // glancing hits trade a little speed for side spin
      const slip = b.vx * tx + b.vy * ty + b.spin * r;
      const grip = 0.06 + hit.friction * 0.9;
      const jt = Math.max(-grip * jn, Math.min(grip * jn, (-slip * 2) / 7));
      b.vx += hit.nx * jn + tx * jt;
      b.vy += hit.ny * jn + ty * jt;
      b.spin += (jt * 2.5) / r;
      b.still = 0;
      if (impact > 0.025) {
        emit({
          type: 'bounce', x: b.x - hit.nx * r, y: b.y - hit.ny * r, z: b.z + r, nx: hit.nx, ny: hit.ny,
          speed: impact, kind: impactKind(hit.bounce, hit.friction), bounce: e,
        });
      }
    }
  }

  // ---- off the table
  const under = cellAt(course, b.x, b.y);
  if (under < 0 || (course.flags[under] & Cell.Void && b.z < r)) {
    b.phase = 'falling';
    b.clock = 0;
    b.vz = 0;
    emit({ type: 'fall' });
    return;
  }

  // ---- the cup
  if (cup) {
    const dx = b.x - cup.x;
    const dy = b.y - cup.y;
    const d = Math.hypot(dx, dy);
    const R = cupRadius(tuning);
    const rim = sample(course, course.ground, cup.x, cup.y) * tuning.bump;
    if (d < R && b.z < rim + r * 0.7) {
      // unsupported: the ball starts to fall and the rim funnels it inward
      b.dropV += GRAVITY * h;
      b.drop += b.dropV * h;
      const pull = GRAVITY * 0.55 * (d / R) * h;
      if (d > 1e-6) {
        b.vx -= (dx / d) * pull;
        b.vy -= (dy / d) * pull;
      }
      b.still = 0;
      if (b.drop > feel.drop * r) {
        b.phase = 'holed';
        b.clock = 0;
        b.vz = -b.dropV;
        b.z = rim - b.drop;
        b.airborne = false;
        emit({ type: 'holed', speed: Math.hypot(b.vx, b.vy) });
        return;
      }
    } else if (b.drop > 0) {
      // reached the far lip
      const k = Math.min(1, b.drop / (feel.drop * r));
      if (d > 1e-6 && d < R * 1.4) {
        const rx = dx / d;
        const ry = dy / d;
        const out = b.vx * rx + b.vy * ry;
        if (k > 0.12 && out > 0) {
          const keep = k > 0.72 ? -0.2 : 1 - k * 1.1;
          b.vx += rx * out * (keep - 1);
          b.vy += ry * out * (keep - 1);
          const drag = 1 - 0.28 * k;
          b.vx *= drag;
          b.vy *= drag;
          emit({ type: 'lip', x: cup.x + rx * R, y: cup.y + ry * R, speed: out });
          if (keep < 0) {
            b.x = cup.x + rx * R * 0.97;
            b.y = cup.y + ry * R * 0.97;
            return; // still in the cup, keep falling
          }
        }
      }
      b.drop = 0;
      b.dropV = 0;
    }
  }

  // ---- come to rest
  const speed = Math.hypot(b.vx, b.vy);
  if (!b.airborne && speed < 0.012 && slopePull <= mu * GRAVITY * 1.02) b.still += h;
  else b.still = 0;
  if (b.still > 0.08 || b.clock > 16) {
    b.vx = b.vy = b.vz = b.spin = 0;
    b.phase = 'rest';
    emit({ type: 'rest' });
  }
}

/** Rattle down inside the liner. */
function sinkIntoCup(w: World, b: Ball, h: number, emit: (e: SimEvent) => void) {
  const { course, tuning, cup } = w;
  if (!cup) return;
  const r = ballRadius(tuning);
  const R = cupRadius(tuning);
  const rim = sample(course, course.ground, cup.x, cup.y) * tuning.bump;
  b.vz -= GRAVITY * h;
  b.z += b.vz * h;
  b.x += b.vx * h;
  b.y += b.vy * h;
  const bottom = rim - CUP_DEPTH * r;
  if (b.z < bottom) {
    b.z = bottom;
    b.vz = Math.abs(b.vz) * 0.3;
    b.vx *= 0.5;
    b.vy *= 0.5;
  }
  const dx = b.x - cup.x;
  const dy = b.y - cup.y;
  const d = Math.hypot(dx, dy);
  const room = R - r;
  if (d > room && d > 1e-9) {
    b.x = cup.x + (dx / d) * room;
    b.y = cup.y + (dy / d) * room;
    const out = (b.vx * dx + b.vy * dy) / d;
    if (out > 0) {
      b.vx -= (dx / d) * out * 1.4;
      b.vy -= (dy / d) * out * 1.4;
    }
  }
  const drag = 1 - Math.min(1, 3 * h);
  b.vx *= drag;
  b.vy *= drag;
  if (b.clock > 0.5) {
    b.phase = 'sunk';
    emit({ type: 'sunk' });
  }
}

/** Cup depth in ball radii. */
export const CUP_DEPTH = 3.4;

export interface Preview {
  /** flat [x, y, z, ...] */
  points: number[];
  /** index of the point where the first bounce happens, or -1 */
  bounceAt: number;
  bounce: Extract<SimEvent, { type: 'bounce' }> | null;
  holed: boolean;
}

/** Run the real engine ahead to draw the aim line. */
export function predict(w: World, from: Ball, vx: number, vy: number, horizon = 0.85): Preview {
  const b: Ball = { ...from, vx, vy, vz: 0, spin: 0, phase: 'rolling', clock: 0, still: 0, drop: 0, dropV: 0, airborne: false };
  const out: Preview = { points: [b.x, b.y, b.z], bounceAt: -1, bounce: null, holed: false };
  let limit = horizon;
  const dt = 1 / 120;
  for (let t = 0; t < limit; t += dt) {
    advance(w, b, dt, (e) => {
      if (e.type === 'bounce' && !out.bounce) {
        out.bounce = e;
        out.bounceAt = out.points.length / 3;
        limit = Math.min(limit, t + 0.26);
      }
      if (e.type === 'holed') out.holed = true;
    });
    out.points.push(b.x, b.y, b.z);
    if (b.phase !== 'rolling') break;
  }
  return out;
}
