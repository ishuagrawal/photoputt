import { describe, expect, it } from 'vitest';
import { curveToDepth, decodeDepth, DEPTH_FAR, depthAnchors, encodeDepth, RAINBOW, smoothDepth } from '../src/perception/depth.ts';
import { dot, fitFloorPlane, Frame, rotationBetween, unit } from '../src/perception/geometry.ts';
import type { Vec3 } from '../src/perception/geometry.ts';
import { estimateLight } from '../src/perception/light.ts';
import { decodeFriction, decodeRestitution, decodeRole, encodeRole, Role } from '../src/perception/materials.ts';
import { decodeNormal, encodeNormal } from '../src/perception/normals.ts';
import { buildCourse, sample } from '../src/physics/course.ts';
import { synthDesk } from './helpers.ts';

const angle = (a: Vec3, b: Vec3) => (Math.acos(Math.min(1, dot(a, b))) * 180) / Math.PI;

describe('rainbow depth', () => {
  it('round-trips metric depth to within a few millimetres across tabletop range', () => {
    for (let z = 0.2; z <= 4.8; z += 0.0137) {
      const back = decodeDepth(...encodeDepth(z));
      expect(Math.abs(back - z)).toBeLessThan(Math.max(0.0015, z * 0.003));
    }
  });

  it('pins the ends of the spectrum', () => {
    expect(decodeDepth(0, 0, 0)).toBe(0);
    expect(decodeDepth(255, 255, 255)).toBeCloseTo(DEPTH_FAR, 5);
  });

  it('is monotonic along the spectrum', () => {
    let last = -1;
    for (let t = 0; t <= 1; t += 0.002) {
      const z = decodeDepth(...encodeDepth(curveToDepth(t)));
      expect(z).toBeGreaterThanOrEqual(last - 1e-9);
      last = z;
    }
  });

  it('survives colour drift by projecting back onto the curve', () => {
    const truth = 0.9;
    const [r, g, b] = encodeDepth(truth);
    for (const [dr, dg, db] of [[6, 0, 0], [0, -5, 0], [0, 0, 7], [4, 4, 4]]) {
      expect(Math.abs(decodeDepth(r + dr, g + dg, b + db) - truth)).toBeLessThan(0.05);
    }
  });

  it('gives the prompt an anchor for every colour', () => {
    const text = depthAnchors();
    for (const stop of RAINBOW) expect(text).toContain(`(${stop.rgb.join(',')})`);
  });

  it('smooths speckle without rounding off a ledge', () => {
    const w = 40, h = 20;
    const f = Float32Array.from({ length: w * h }, (_, i) => (i % w < 20 ? 0.8 : 0.9) + Math.sin(i * 12.9) * 0.001);
    f[5 * w + 5] = 3;
    const s = smoothDepth(f, w, h);
    expect(s[5 * w + 5]).toBeCloseTo(0.8, 2);
    expect(s[10 * w + 18]).toBeCloseTo(0.8, 2);
    expect(s[10 * w + 21]).toBeCloseTo(0.9, 2);
  });
});

describe('surface normals', () => {
  it('matches the documented colour key', () => {
    expect(encodeNormal(0, 0, 1)).toEqual([128, 128, 255]);
    expect(encodeNormal(-1, 0, 0)).toEqual([255, 128, 128]);
    expect(encodeNormal(1, 0, 0)).toEqual([0, 128, 128]);
    expect(encodeNormal(0, 1, 0)).toEqual([128, 255, 128]);
    expect(encodeNormal(0, -1, 0)).toEqual([128, 0, 128]);
  });

  it('round-trips unit vectors to under a degree', () => {
    for (let i = 0; i < 400; i++) {
      const z = 1 - (i / 400) * 1.2;
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      const a = i * 2.39996;
      const n = unit([r * Math.cos(a), r * Math.sin(a), z]);
      const back = decodeNormal(...encodeNormal(...n));
      expect(Math.hypot(...back)).toBeCloseTo(1, 6);
      expect(angle(n, back)).toBeLessThan(0.9);
    }
  });
});

describe('material map', () => {
  it('decodes roles by nearest blue value', () => {
    for (const r of Object.values(Role)) {
      expect(decodeRole(encodeRole(r))).toBe(r);
      expect(decodeRole(encodeRole(r) - 9)).toBe(r);
    }
  });

  it('orders friction and bounce the way the contract says', () => {
    expect(decodeFriction(20)).toBeLessThan(decodeFriction(90));
    expect(decodeFriction(90)).toBeLessThan(decodeFriction(165));
    expect(decodeFriction(165)).toBeLessThan(decodeFriction(220));
    expect(decodeRestitution(30)).toBeCloseTo(0.22, 2);
    expect(decodeRestitution(185)).toBeCloseTo(0.82, 2);
    expect(decodeRestitution(240)).toBeCloseTo(0.94, 2);
  });
});

describe('dominant plane', () => {
  for (const pitch of [90, 60, 35, 25]) {
    it(`recovers a desk seen at ${pitch} degrees`, () => {
      const { p, n, d, cam } = synthDesk({ pitch, noise: 0.003 });
      const plane = fitFloorPlane(p, cam);
      expect(angle(plane.n, n)).toBeLessThan(0.6);
      expect(Math.abs(plane.d - d)).toBeLessThan(0.008);
      expect(plane.inliers).toBeGreaterThan(0.95);
    });
  }

  it('is not dragged off by clutter covering a third of the desk', () => {
    const { p, n, cam } = synthDesk({
      pitch: 40,
      noise: 0.002,
      dress: (x, _y, base) => (x > 0.12 ? { ...base, z: base.z * 0.82, role: Role.Bumper, n: [0, 0, 1] } : null),
    });
    expect(angle(fitFloorPlane(p, cam).n, n)).toBeLessThan(0.8);
  });

  it('leaves no phantom slope or height on a bare angled desk', () => {
    const { p } = synthDesk({ pitch: 35, noise: 0.002 });
    const c = buildCourse(p);
    let checked = 0;
    for (let i = 0; i < c.cols * c.rows; i++) {
      if (c.flags[i]) continue;
      checked++;
      expect(Math.hypot(c.slopeX[i], c.slopeY[i])).toBeLessThan(0.002);
      expect(Math.abs(c.ground[i])).toBeLessThan(0.006);
    }
    expect(checked).toBeGreaterThan(5000);
  });

  it('cancels a constant bias in the normal map', () => {
    const { p, n } = synthDesk({ pitch: 35 });
    const R = rotationBetween(n, unit([n[0] + 0.06, n[1], n[2] + 0.04]));
    for (let i = 0; i < p.normals.length; i += 3) {
      const [x, y, z] = [p.normals[i], p.normals[i + 1], p.normals[i + 2]];
      p.normals.set([R[0] * x + R[1] * y + R[2] * z, R[3] * x + R[4] * y + R[5] * z, R[6] * x + R[7] * y + R[8] * z], i);
    }
    const c = buildCourse(p);
    expect(Math.abs(sample(c, c.slopeX, 0, 0))).toBeLessThan(0.002);
    expect(Math.abs(sample(c, c.slopeY, 0, 0))).toBeLessThan(0.002);
  });
});

describe('photo to course mapping', () => {
  it('projects and unprojects to the same spot', () => {
    const { p, cam } = synthDesk({ pitch: 35 });
    const f = new Frame(cam, fitFloorPlane(p, cam), 1);
    for (const [x, y, h] of [[0, 0, 0], [0.2, -0.1, 0.02], [-0.15, 0.2, 0.05]]) {
      const s = f.project(x, y, h);
      const b = f.unproject(s.u, s.v, h)!;
      expect(b.x).toBeCloseTo(x, 6);
      expect(b.y).toBeCloseTo(y, 6);
    }
  });

  it('shrinks with distance on an angled photo', () => {
    const { p, cam } = synthDesk({ pitch: 35 });
    const f = new Frame(cam, fitFloorPlane(p, cam), 1);
    expect(f.project(0, 0.3, 0).scale).toBeLessThan(f.project(0, -0.2, 0).scale);
  });
});

describe('light estimation', () => {
  it('finds which side the light comes from', () => {
    const { p, cam } = synthDesk({
      pitch: 60, width: 400, heightPx: 260,
      dress: (x, away, base) => {
        const y = away - 0.4; // straight ahead of the camera
        const r = Math.hypot(x, y);
        if (r > 0.12) return null;
        const k = r / 0.12;
        return { ...base, role: Role.Bumper, n: unit([(x / (r || 1)) * k * 0.9, (y / (r || 1)) * k * 0.5, Math.sqrt(Math.max(0.05, 1 - k * k * 0.9))]) };
      },
    });
    const light = unit([-0.7, 0.4, 0.6]);
    const data = new Uint8ClampedArray(p.width * p.height * 4);
    for (let i = 0; i < p.width * p.height; i++) {
      const l = 60 + 120 * Math.max(0, p.normals[i * 3] * light[0] + p.normals[i * 3 + 1] * light[1] + p.normals[i * 3 + 2] * light[2]);
      data.set([l, l, l, 255], i * 4);
    }
    const got = estimateLight({ width: p.width, height: p.height, data }, p, fitFloorPlane(p, cam));
    expect(got.confidence).toBeGreaterThan(0.2);
    expect(got.dir[0]).toBeLessThan(-0.15);
  });
});
