import { describe, expect, it } from 'vitest';
import { buildCourse, cellAt } from '../src/physics/course.ts';
import { advance, newBall } from '../src/physics/engine.ts';
import type { Ball, World } from '../src/physics/engine.ts';
import { checkLayout, checkSpot, clearShot, placeHole } from '../src/physics/placement.ts';
import type { Hole } from '../src/physics/placement.ts';
import { BALL_RADIUS, COURSE_SPAN, DEFAULT_TUNING, MAX_SPEED } from '../src/physics/tuning.ts';
import { decodeRestitution, Role } from '../src/perception/materials.ts';
import { DEMOS, demoPerception, flatCourse } from './helpers.ts';

const block = (z: number) => ({ z, n: [0, 0, 1] as [number, number, number], role: Role.Bumper, bounce: decodeRestitution(185) });

describe('tee and cup placement', () => {
  it('gives an open straight putt par 2', () => {
    const c = flatCourse();
    const r = checkLayout(c, { x: -0.15, y: 0 }, { x: 0.15, y: 0 });
    expect(r.reachable).toBe(true);
    expect(r.par).toBe(2);
  });

  it('raises par when a wall forces a detour', () => {
    const c = flatCourse((x, y, b) => (Math.abs(x) < 0.02 && y < 0.2 ? block(b.z - 0.06) : null));
    const r = checkLayout(c, { x: -0.2, y: -0.15 }, { x: 0.2, y: -0.15 });
    expect(r.reachable).toBe(true);
    expect(r.par).toBeGreaterThanOrEqual(3);
  });

  it('rejects a cup sealed off by a wall', () => {
    const c = flatCourse((x, _y, b) => (Math.abs(x) < 0.02 ? block(b.z - 0.06) : null));
    expect(checkLayout(c, { x: -0.2, y: 0 }, { x: 0.2, y: 0 }).reachable).toBe(false);
  });

  it('refuses spots inside objects, off the table, or jammed against an edge', () => {
    const c = flatCourse((x, _y, b) => (x > 0.25 ? { ...b, z: 2, role: Role.Void } : x < -0.25 ? block(b.z - 0.06) : null));
    expect(checkSpot(c, { x: 0.35, y: 0 }, 'cup').reason).toBe('Off the table');
    expect(checkSpot(c, { x: -0.32, y: 0 }, 'tee').reason).toBe('Inside an object');
    expect(checkSpot(c, { x: 9, y: 0 }, 'tee').reason).toBe('Outside the photo');
    expect(checkSpot(c, { x: -0.25 * c.frame.unitsPerMetre + 0.012, y: 0 }, 'cup').ok).toBe(false);
  });

  it('finds the same hole for the same seed and different ones on shuffle', () => {
    const c = flatCourse((x, y, b) => (Math.hypot(x, y) < 0.06 ? block(b.z - 0.06) : null));
    const a = placeHole(c, 4)!;
    expect(placeHole(c, 4)).toEqual(a);
    const b = placeHole(c, 5, [a])!;
    expect(Math.hypot(a.cup.x - b.cup.x, a.cup.y - b.cup.y) + Math.hypot(a.tee.x - b.tee.x, a.tee.y - b.tee.y)).toBeGreaterThan(0.1);
  });
});

/** A patient robot: tries many putts, keeps whichever leaves it closest by route. */
function play(w: World, hole: Hole, maxStrokes: number): number | null {
  let lie: Ball = newBall(w.course, hole.tee.x, hole.tee.y);
  for (let s = 1; s <= maxStrokes; s++) {
    let best: { d: number; ball: Ball } | null = null;
    for (let a = 0; a < 72; a++) {
      for (let k = 1; k <= 9; k++) {
        const v = (k / 9) ** 1.2 * MAX_SPEED * 0.8;
        const t = (a / 72) * Math.PI * 2;
        const b: Ball = { ...lie, vx: Math.cos(t) * v, vy: Math.sin(t) * v, phase: 'rolling', clock: 0, still: 0 };
        for (let i = 0; i < 1400 && (b.phase === 'rolling' || b.phase === 'holed'); i++) advance(w, b, 1 / 120, () => {});
        if (b.phase === 'sunk') return s;
        if (b.phase !== 'rest') continue;
        const clear = clearShot(w.course, b, hole.cup);
        const d = Math.hypot(b.x - hole.cup.x, b.y - hole.cup.y) + (clear ? 0 : 0.4);
        if (!best || d < best.d) best = { d, ball: b };
      }
    }
    if (!best) return null;
    lie = { ...best.ball, phase: 'rest', clock: 0, still: 0 };
  }
  return null;
}

describe('built-in courses', () => {
  for (const id of DEMOS) {
    describe(id, () => {
      const p = demoPerception(id);
      const c = buildCourse(p);

      it('levels the table', () => {
        expect(c.plane.inliers).toBeGreaterThan(0.95);
        expect(c.plane.noise).toBeLessThan(0.004);
      });

      it('always offers a reachable, well separated hole', () => {
        const holes: Hole[] = [];
        for (let seed = 1; seed <= 12; seed++) {
          const h = placeHole(c, seed, holes)!;
          expect(h).not.toBeNull();
          holes.push(h);
          const check = checkLayout(c, h.tee, h.cup);
          expect(check.reachable).toBe(true);
          expect(h.par).toBeGreaterThanOrEqual(2);
          expect(h.par).toBeLessThanOrEqual(4);
          expect(Math.hypot(h.tee.x - h.cup.x, h.tee.y - h.cup.y)).toBeGreaterThan(COURSE_SPAN * 0.29);
          for (const s of [h.tee, h.cup]) {
            const i = cellAt(c, s.x, s.y);
            expect(c.flags[i]).toBe(0);
            expect(c.clearance[i]).toBeGreaterThan(BALL_RADIUS * 1.4);
          }
        }
        expect(new Set(holes.map((h) => h.par)).size).toBeGreaterThanOrEqual(1);
      });

      it('can actually be holed', () => {
        const hole = placeHole(c, 1)!;
        const strokes = play({ course: c, tuning: DEFAULT_TUNING, cup: hole.cup }, hole, 5);
        expect(strokes).not.toBeNull();
      }, 60000);
    });
  }
});
