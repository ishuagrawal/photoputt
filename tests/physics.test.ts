import { describe, expect, it } from 'vitest';
import { decodeFriction, decodeRestitution, Role } from '../src/perception/materials.ts';
import { unit } from '../src/perception/geometry.ts';
import { cellAt, sample } from '../src/physics/course.ts';
import type { Course } from '../src/physics/course.ts';
import { advance, cupRadius, newBall, predict } from '../src/physics/engine.ts';
import type { Ball, SimEvent, World } from '../src/physics/engine.ts';
import { BALL_RADIUS, DEFAULT_TUNING } from '../src/physics/tuning.ts';
import { flatCourse } from './helpers.ts';
import type { SynthPixel } from './helpers.ts';

const world = (course: Course, cup: World['cup'] = null): World => ({ course, tuning: DEFAULT_TUNING, cup });

function shoot(w: World, x: number, y: number, vx: number, vy: number, seconds = 12): { ball: Ball; events: SimEvent[]; path: [number, number, number, number][] } {
  const ball: Ball = { ...newBall(w.course, x, y), vx, vy, phase: 'rolling' };
  const events: SimEvent[] = [];
  const path: [number, number, number, number][] = [];
  for (let t = 0; t < seconds; t += 1 / 120) {
    advance(w, ball, 1 / 120, (e) => events.push(e));
    path.push([ball.x, ball.y, ball.vx, ball.vy]);
    if (ball.phase !== 'rolling' && ball.phase !== 'holed' && ball.phase !== 'falling') break;
  }
  return { ball, events, path };
}

const bumper = (base: SynthPixel, n: [number, number, number], height: number, bounce = decodeRestitution(185)): SynthPixel => ({
  ...base, z: base.z - height, n, role: Role.Bumper, bounce, friction: decodeFriction(40),
});

describe('bounces', () => {
  it('leaves a straight wall at the angle it arrived', () => {
    const c = flatCourse((x, _y, b) => (x > 0.2 ? bumper(b, [-0.95, 0, 0.3], 0.06) : null));
    const wall = shoot(world(c), 0, 0, 1.2, 0).events.find((e) => e.type === 'bounce')!;
    expect(wall.type === 'bounce' && wall.nx).toBeCloseTo(-1, 1);
    for (const deg of [20, 40, 60]) {
      const a = (deg * Math.PI) / 180;
      const start = -0.05 - Math.tan(a) * 0.1;
      const { path } = shoot(world(c), 0.05, start, Math.cos(a) * 1.3, Math.sin(a) * 1.3, 0.6);
      const before = path.filter((p) => p[2] > 0).at(-1)!;
      const after = path.find((p) => p[2] < 0)!;
      const inAngle = Math.atan2(before[3], before[2]);
      const outAngle = Math.atan2(after[3], -after[2]);
      // restitution and grip bend the exit slightly; it must stay close to a mirror
      expect(Math.abs(outAngle - inAngle) * (180 / Math.PI)).toBeLessThan(9);
    }
  });

  it('reflects a 45 degree bumper sideways', () => {
    const c = flatCourse((x, y, b) => (x + y > 0.16 ? bumper(b, unit([-1, -1, 0.2]), 0.06, decodeRestitution(240)) : null));
    const { path } = shoot(world(c), 0.0, 0, 1.2, 0, 0.5);
    const out = path.find((q) => q[3] < -0.1)!;
    expect(out[3]).toBeLessThan(-0.5);
    expect(Math.abs(out[2])).toBeLessThan(0.25 * Math.abs(out[3]));
  });

  it('bounces off a round mug along its radius', () => {
    const R = 0.07;
    const c = flatCourse((x, y, b) => {
      const r = Math.hypot(x, y);
      return r < R ? bumper(b, unit([x / (r || 1), y / (r || 1), 0.25]), 0.07) : null;
    });
    for (const off of [0, 0.025, -0.04]) {
      const { events } = shoot(world(c), -0.25, off, 1.2, 0, 0.6);
      const hit = events.find((e) => e.type === 'bounce');
      expect(hit?.type).toBe('bounce');
      if (hit?.type !== 'bounce') continue;
      const reach = R * c.frame.unitsPerMetre + BALL_RADIUS;
      const ideal = Math.atan2(off, -Math.sqrt(reach * reach - off * off));
      const got = Math.atan2(hit.ny, hit.nx);
      const diff = Math.abs(Math.atan2(Math.sin(got - ideal), Math.cos(got - ideal)));
      expect(diff * (180 / Math.PI)).toBeLessThan(6);
    }
  });

  it('returns more speed from rubber than ceramic than cloth', () => {
    const speeds = [240, 185, 30].map((g) => {
      const c = flatCourse((x, _y, b) => (x > 0.2 ? bumper(b, [-0.95, 0, 0.3], 0.06, decodeRestitution(g)) : null));
      const { path } = shoot(world(c), 0.05, 0, 1.2, 0, 0.6);
      return -path.find((p) => p[2] < 0)![2];
    });
    expect(speeds[0]).toBeGreaterThan(speeds[1]);
    expect(speeds[1]).toBeGreaterThan(speeds[2] * 2);
  });

  it('cannot tunnel through a pencil at full power', () => {
    const c = flatCourse((x, _y, b) => (Math.abs(x - 0.1) < 0.0035 ? bumper(b, [0, 0, 1], 0.007) : null));
    for (let vy = -0.6; vy <= 0.6; vy += 0.2) {
      const { path } = shoot(world(c), -0.1, 0, 2.1, vy, 0.5);
      expect(Math.max(...path.map((p) => p[0]))).toBeLessThan(0.1 * c.frame.unitsPerMetre);
    }
  });

  it('never gains energy from a bounce', () => {
    const c = flatCourse((x, y, b) => {
      const r = Math.hypot(x - 0.1, y);
      return r < 0.05 ? bumper(b, unit([(x - 0.1) / (r || 1), y / (r || 1), 0.2]), 0.07, decodeRestitution(240)) : null;
    });
    const { path } = shoot(world(c), -0.2, 0.02, 1.6, 0);
    for (let i = 1; i < path.length; i++) {
      expect(Math.hypot(path[i][2], path[i][3])).toBeLessThanOrEqual(Math.hypot(path[i - 1][2], path[i - 1][3]) + 1e-6);
    }
  });
});

describe('friction', () => {
  it('rolls furthest on glass, then wood, then mousepad, then rug', () => {
    const roll = [20, 90, 165, 220].map((red) => {
      const c = flatCourse(undefined, decodeFriction(red));
      return shoot(world(c), -0.3, 0, 0.45, 0).ball.x + 0.3;
    });
    expect(roll[0]).toBeGreaterThan(roll[1] * 1.3);
    expect(roll[1]).toBeGreaterThan(roll[2] * 1.2);
    expect(roll[2]).toBeGreaterThan(roll[3] * 1.2);
  });

  it('rolls dead straight on a bare desk and stays put when stopped', () => {
    const c = flatCourse();
    const { ball, events } = shoot(world(c), -0.3, 0.05, 0.7, 0);
    expect(ball.phase).toBe('rest');
    expect(ball.y).toBeCloseTo(0.05, 3);
    expect(events.at(-1)?.type).toBe('rest');
  });

  it('rolls in the same time from the same shot every time', () => {
    const c = flatCourse();
    expect(shoot(world(c), -0.3, 0, 0.8, 0.2).ball).toEqual(shoot(world(c), -0.3, 0, 0.8, 0.2).ball);
  });
});

describe('ramps', () => {
  // a 10 degree wedge rising in +x from x = 0.05 to a plateau
  const rise = Math.tan((10 * Math.PI) / 180);
  const ramp = () =>
    flatCourse((x, _y, b) => {
      if (x < 0.05) return null;
      const h = Math.min(0.03, (x - 0.05) * rise);
      const top = h >= 0.03;
      return { ...b, z: b.z - h, role: Role.Ramp, n: top ? [0, 0, 1] : unit([-rise, 0, 1]) };
    });

  it('reads the slope from the normal map', () => {
    const c = ramp();
    expect(sample(c, c.slopeX, 0.15 * c.frame.unitsPerMetre, 0)).toBeCloseTo(rise, 1);
  });

  it('rolls back down when the putt is too soft', () => {
    const { ball, path } = shoot(world(ramp()), -0.1, 0, 0.62, 0);
    expect(Math.max(...path.map((p) => p[0]))).toBeGreaterThan(0.06);
    expect(Math.min(...path.map((p) => p[2]))).toBeLessThan(-0.02);
    expect(ball.x).toBeLessThan(0.09);
  });

  it('reaches the plateau when the putt is firm', () => {
    const w = world(ramp());
    const { path } = shoot(w, -0.1, 0, 1.15, 0, 0.6);
    const last = path.at(-1)!;
    expect(last[0]).toBeGreaterThan(0.24 * w.course.frame.unitsPerMetre);
    expect(sample(w.course, w.course.ground, last[0], last[1])).toBeGreaterThan(0.025);
  });

  it('is a wall from behind', () => {
    const c = flatCourse((x, _y, b) => (x < -0.1 ? { ...b, z: b.z - 0.03, role: Role.Ramp, n: [0, 0, 1] } : null));
    const { events, path } = shoot(world(c), 0.1, 0, -1.2, 0, 0.6);
    expect(events.some((e) => e.type === 'bounce')).toBe(true);
    expect(Math.min(...path.map((p) => p[0]))).toBeGreaterThan(-0.1 * c.frame.unitsPerMetre);
  });

  it('drops off a ledge onto the desk below', () => {
    const c = flatCourse((x, _y, b) => (x < -0.1 ? { ...b, z: b.z - 0.03, role: Role.Ramp, n: [0, 0, 1] } : null));
    const { events, ball } = shoot(world(c), -0.2, 0, 1.1, 0);
    expect(events.some((e) => e.type === 'land')).toBe(true);
    expect(ball.x).toBeGreaterThan(-0.1);
  });
});

describe('the cup', () => {
  const c = flatCourse();
  const cup = { x: 0.2, y: 0 };
  it('takes a dead-centre putt at pace', () => {
    for (const v of [0.75, 0.9, 1.1]) expect(shoot(world(c, cup), -0.1, 0, v, 0).ball.phase).toBe('sunk');
  });
  it('lets a hammered putt fly past', () => {
    const { path, events } = shoot(world(c, cup), 0.0, 0, 2.1, 0, 0.15);
    expect(path.at(-1)![0]).toBeGreaterThan(cup.x + 0.03);
    expect(events.some((e) => e.type === 'holed')).toBe(false);
  });
  it('lips out a firm putt that catches the edge', () => {
    const off = cupRadius(DEFAULT_TUNING) * 0.86;
    const { events, path } = shoot(world(c, cup), 0.05, off, 0.95, 0);
    const lip = events.find((e) => e.type === 'lip');
    expect(lip).toBeTruthy();
    const last = path.find((p) => p[0] > cup.x + 0.05);
    if (last) expect(Math.abs(Math.atan2(last[3], last[2]))).toBeGreaterThan(0.02);
  });
  it('misses a ball that rolls by outside the rim', () => {
    const { events } = shoot(world(c, cup), -0.1, cupRadius(DEFAULT_TUNING) * 1.2, 0.9, 0);
    expect(events.some((e) => e.type === 'holed' || e.type === 'lip')).toBe(false);
  });
});

describe('off the table', () => {
  it('falls, and reports out of bounds', () => {
    const c = flatCourse((x, _y, b) => (x > 0.2 ? { ...b, z: 2, role: Role.Void } : null));
    const { events, ball } = shoot(world(c), 0, 0, 1.4, 0);
    expect(events.map((e) => e.type)).toEqual(['fall', 'out']);
    expect(ball.phase).toBe('out');
  });
});

describe('aim preview', () => {
  it('is the actual shot', () => {
    const c = flatCourse((x, _y, b) => (x > 0.2 ? bumper(b, [-0.95, 0, 0.3], 0.06) : null));
    const w = world(c);
    const p = predict(w, newBall(c, 0, 0), 1.1, 0.4);
    expect(p.bounce).not.toBeNull();
    const real = shoot(w, 0, 0, 1.1, 0.4, (p.points.length / 3 - 1) / 120 - 1e-6);
    const [x, y] = [p.points.at(-3)!, p.points.at(-2)!];
    expect(Math.hypot(real.ball.x - x, real.ball.y - y)).toBeLessThan(0.02);
  });
});

it('keeps every cell lookup inside the grid', () => {
  const c = flatCourse();
  expect(cellAt(c, 99, 99)).toBe(-1);
  expect(cellAt(c, 0, 0)).toBeGreaterThanOrEqual(0);
});
