/** Wall contact: corners, ledges under every slider setting, and landings. */
import { describe, expect, it } from 'vitest';
import { unit } from '../src/perception/geometry.ts';
import { decodeFriction, decodeRestitution, Role } from '../src/perception/materials.ts';
import { buildCourse, cellCentre, sample } from '../src/physics/course.ts';
import type { Course } from '../src/physics/course.ts';
import { advance, ballRadius, findContact, newBall, stepHeight } from '../src/physics/engine.ts';
import type { Ball, SimEvent } from '../src/physics/engine.ts';
import { BALL_RADIUS, DEFAULT_TUNING } from '../src/physics/tuning.ts';
import type { Tuning } from '../src/physics/tuning.ts';
import { DEMOS, demoPerception, flatCourse } from './helpers.ts';

const R = BALL_RADIUS;
const DEG = 180 / Math.PI;
const turn = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

function shoot(course: Course, x: number, y: number, vx: number, vy: number, seconds: number, tuning: Tuning = DEFAULT_TUNING) {
  const ball: Ball = { ...newBall(course, x, y), vx, vy, phase: 'rolling' };
  ball.z *= tuning.bump;
  const events: SimEvent[] = [];
  let farthest = -Infinity;
  let turned: Ball | null = null;
  for (let t = 0; t < seconds && ball.phase === 'rolling'; t += 1 / 480) {
    advance({ course, tuning, cup: null }, ball, 1 / 480, (e) => events.push(e));
    farthest = Math.max(farthest, ball.x);
    if (!turned && events.some((e) => e.type === 'bounce')) turned = { ...ball };
  }
  return { ball, events, farthest, turned };
}

/** A box with one corner at the middle of the photo, filling +x +y, optionally turned. */
function box(spin: number, green: number, faces: 'bevel' | 'everywhere') {
  const C = Math.cos(spin), S = Math.sin(spin);
  return flatCourse((x, y, b) => {
    const u = C * x + S * y;
    const v = C * y - S * x;
    if (u < 0 || v < 0 || u > 0.22 || v > 0.16) return null;
    const seen = faces === 'everywhere' || Math.min(u, v) < 0.004;
    const [nu, nv] = u < v ? [-0.95, 0] : [0, -0.95];
    return {
      z: b.z - 0.06, n: seen ? unit([C * nu - S * nv, S * nu + C * nv, 0.3]) : [0, 0, 1],
      role: Role.Bumper, bounce: decodeRestitution(green), friction: decodeFriction(40),
    };
  });
}

describe('near a 90 degree corner', () => {
  // radii from the corner, and the most the bounce normal may stray. The disc
  // runs out of wall at half a radius, so some rounding is expected there.
  const LIMITS = [[3, 3], [1.5, 3], [1, 3], [0.5, 8]] as const;

  for (const faces of ['bevel', 'everywhere'] as const) {
    it(`bounces off the face it hits, both ways round (${faces})`, () => {
      const c = box(0, 185, faces);
      for (const [off, limit] of LIMITS) {
        const a = shoot(c, -0.06, off * R, 1.2, 0, 0.3).events.find((e) => e.type === 'bounce');
        const b = shoot(c, off * R, -0.06, 0, 1.2, 0.3).events.find((e) => e.type === 'bounce');
        if (a?.type !== 'bounce' || b?.type !== 'bounce') throw new Error(`no bounce at ${off}r`);
        expect(Math.abs(turn(Math.atan2(a.ny, a.nx) - Math.PI)) * DEG).toBeLessThan(limit);
        expect(Math.abs(turn(Math.atan2(b.ny, b.nx) + Math.PI / 2)) * DEG).toBeLessThan(limit);
      }
    });
  }

  it('holds when the box sits askew to the grid', () => {
    for (const spin of [0.15, 0.3, 0.6]) {
      const c = box(spin, 185, 'bevel');
      const [C, S] = [Math.cos(spin), Math.sin(spin)];
      for (const off of [1.5, 1, 0.5]) {
        const [u, v] = [-0.06, off * R];
        const e = shoot(c, C * u - S * v, S * u + C * v, 1.2 * C, 1.2 * S, 0.3).events.find((q) => q.type === 'bounce');
        if (e?.type !== 'bounce') throw new Error(`no bounce at ${off}r`);
        expect(Math.abs(turn(Math.atan2(e.ny, e.nx) - Math.PI - spin)) * DEG).toBeLessThan(9);
      }
    }
  });

  it('sends every material back the way it came', () => {
    for (const green of [30, 110, 185, 240]) {
      const c = box(0, green, 'bevel');
      for (const [off, limit] of [[1.5, 5], [1, 5], [0.5, 14]]) {
        const { turned } = shoot(c, -0.06, off * R, 1.2, 0, 0.3);
        expect(turned!.vx).toBeLessThan(0);
        // a soft wall takes the speed out of the normal only, so compare against the speed going in
        expect(Math.abs(turned!.vy) / 1.2).toBeLessThan(Math.tan((2 * limit) / DEG));
      }
    }
  });

  it('never invents a diagonal wall', () => {
    const c = box(0, 185, 'everywhere');
    for (let i = 0; i < c.wallX.length; i++) {
      const len = Math.hypot(c.wallX[i], c.wallY[i]);
      expect(len).toBeLessThanOrEqual(1);
      if (len < 0.3) continue;
      const a = Math.abs(Math.atan2(Math.abs(c.wallY[i]), Math.abs(c.wallX[i])) * DEG);
      expect(Math.min(a, 90 - a)).toBeLessThan(20);
    }
  });

  it('is confident about a clean face and not about one stray pixel', () => {
    const clean = flatCourse((x, _y, b) => (x > 0.1 ? { ...b, z: b.z - 0.06, n: unit([-0.95, 0, 0.3]), role: Role.Bumper } : null));
    const stray = flatCourse((x, y, b) => (Math.abs(x - 0.1) < 0.0011 && Math.abs(y) < 0.0011 ? { ...b, n: unit([-0.95, 0, 0.3]) } : null));
    const most = (c: Course) => c.wallX.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(most(clean)).toBeGreaterThan(0.75);
    expect(most(stray)).toBeGreaterThan(0);
    expect(most(stray)).toBeLessThan(0.6);
  });

  it('lets a wrong normal map fade out instead of snapping', () => {
    // a wall whose painted normal leans further and further from the real face
    const got = Array.from({ length: 31 }, (_, k) => {
      const lean = (k * 3) / DEG;
      const c = flatCourse((x, _y, b) => (x > 0.1 ? { ...b, z: b.z - 0.06, n: unit([-Math.cos(lean), Math.sin(lean), 0.2]), role: Role.Bumper } : null));
      const x = 0.1 * c.frame.unitsPerMetre - R * 0.97;
      const h = findContact(c, x, 0, 0, R, stepHeight(DEFAULT_TUNING), 1)!;
      return Math.abs(turn(Math.atan2(h.ny, h.nx) - Math.PI)) * DEG;
    });
    for (let k = 1; k < got.length; k++) expect(Math.abs(got[k] - got[k - 1])).toBeLessThan(8);
    expect(Math.max(...got.slice(16))).toBeLessThan(1); // 48 degrees and beyond
    expect(got[4]).toBeGreaterThan(4); // a believable 12 degrees still counts
  });
});

describe('ledges and the Calibrate sliders', () => {
  /** A raised strip with a clean edge `height` ball radii tall. */
  const ledge = (height: number) => {
    const k = flatCourse().frame.unitsPerMetre;
    return flatCourse((x, _y, b) => (x > 0.1 && x < 0.16 ? { ...b, z: b.z - (height * R) / k, role: Role.Ramp } : null));
  };
  const cases: [string, number, Partial<Tuning>][] = [
    ['default', 0.84, {}],
    ['default, just over the step', 0.81, {}],
    ['low walls', 0.45, { wall: 0.4 }],
    ['strong bumps', 0.55, { bump: 2 }],
    ['small ball', 0.6, { ballSize: 0.6 }],
    ['all three', 0.25, { wall: 0.4, bump: 2, ballSize: 0.6 }],
    ['big ball, low walls', 0.6, { wall: 0.4, ballSize: 1.5 }],
  ];
  for (const [name, height, patch] of cases) {
    it(`stops the ball at a ${height}r ledge: ${name}`, () => {
      const c = ledge(height);
      const tuning = { ...DEFAULT_TUNING, ...patch };
      const { events, farthest } = shoot(c, 0, 0, 1, 0, 0.5, tuning);
      expect(events.some((e) => e.type === 'bounce')).toBe(true);
      expect(farthest).toBeLessThan(0.1 * c.frame.unitsPerMetre);
    });
  }

  it('still rolls over a step lower than the slider asks for', () => {
    const c = ledge(0.5);
    const { events, farthest } = shoot(c, 0, 0, 1, 0, 0.5);
    expect(events.some((e) => e.type === 'bounce')).toBe(false);
    expect(farthest).toBeGreaterThan(0.12);
  });

  it('never lets the shortcut overrule the full check', () => {
    for (const p of DEMOS.map(demoPerception)) {
      const c = buildCourse(p);
      const unskipped: Course = { ...c, wallDistance: new Float32Array(c.wallDistance.length) };
      for (const wall of [0.4, 1, 2.5]) for (const bump of [0, 1, 2]) for (const ballSize of [0.6, 1, 1.5]) {
        const t = { ...DEFAULT_TUNING, wall, bump, ballSize };
        const [r, step] = [ballRadius(t), stepHeight(t)];
        let missed = 0;
        for (let i = 0; i < c.flags.length; i += 41) {
          if (c.flags[i]) continue;
          const [cx, cy] = cellCentre(c, i);
          const [x, y] = [cx + c.cell * 0.45, cy - c.cell * 0.45];
          const z = sample(c, c.ground, x, y) * bump;
          if (findContact(unskipped, x, y, z, r, step, bump) && !findContact(c, x, y, z, r, step, bump)) missed++;
        }
        expect(missed).toBe(0);
      }
    }
  });
});

describe('landing', () => {
  const drop = (course: Course, x: number, y: number, vx = 0) => {
    const b: Ball = { ...newBall(course, x, y), vx, vz: 0, phase: 'rolling', airborne: true };
    b.z += 0.04;
    const events: SimEvent[] = [];
    for (let i = 0; i < 240 && !events.some((e) => e.type === 'land'); i++) advance({ course, tuning: DEFAULT_TUNING, cup: null }, b, 1 / 480, (e) => events.push(e));
    expect(events.some((e) => e.type === 'land')).toBe(true);
    return b;
  };
  const wedge = (dx: number, dy: number) => {
    const rise = Math.tan(10 / DEG);
    return flatCourse((x, y, b) => {
      const s = x * dx + y * dy + 0.1;
      return s < 0 ? null : { ...b, z: b.z - Math.min(0.045, s * rise), role: Role.Ramp, n: s * rise < 0.045 ? unit([-rise * dx, -rise * dy, 1]) : [0, 0, 1] };
    });
  };

  it('kicks a ball dropped on a ramp downhill, whichever way the ramp faces', () => {
    const east = drop(wedge(1, 0), 0, 0);
    expect(east.vx).toBeLessThan(-0.1);
    expect(Math.abs(east.vy)).toBeLessThan(0.02);
    expect(drop(wedge(-1, 0), 0, 0).vx).toBeGreaterThan(0.1);
    expect(drop(wedge(0, 1), 0, 0).vy).toBeLessThan(-0.1);
  });

  it('bounces straight back up off a flat desk, and never gains energy', () => {
    const flat = drop(flatCourse(), 0, 0, 0.5);
    expect(flat.vx).toBeGreaterThan(0.4);
    expect(flat.vx).toBeLessThan(0.5);
    expect(flat.vy).toBe(0);
    expect(flat.vz).toBeGreaterThan(0.05);
    const start = 0.5 * 0.5 + 2 * 9.81 * 0.04;
    for (const vx of [-0.5, 0.5]) {
      const b = drop(wedge(1, 0), 0, 0, vx);
      expect(b.vx ** 2 + b.vy ** 2 + b.vz ** 2).toBeLessThan(start * 1.02);
    }
  });
});
