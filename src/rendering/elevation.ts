import { Role } from '../perception/materials.ts';
import type { Raster } from '../perception/types.ts';
import type { Course } from '../physics/course.ts';
import { BALL_RADIUS } from '../physics/tuning.ts';

/** Hypsometric ramp: table green through sand to chalk. */
const RAMP: [number, number, number, number][] = [
  [-0.4, 22, 40, 58],
  [0, 46, 96, 84],
  [0.6, 96, 138, 92],
  [1.6, 196, 176, 112],
  [4, 214, 128, 78],
  [9, 246, 236, 220],
];

function ramp(v: number): [number, number, number] {
  if (v <= RAMP[0][0]) return [RAMP[0][1], RAMP[0][2], RAMP[0][3]];
  for (let i = 1; i < RAMP.length; i++) {
    const [x1, r1, g1, b1] = RAMP[i];
    if (v <= x1) {
      const [x0, r0, g0, b0] = RAMP[i - 1];
      const t = (v - x0) / (x1 - x0);
      return [r0 + (r1 - r0) * t, g0 + (g1 - g0) * t, b0 + (b1 - b0) * t];
    }
  }
  const last = RAMP[RAMP.length - 1];
  return [last[1], last[2], last[3]];
}

/** Photo-space elevation picture: height above the table in ball radii, with contour lines. */
export function elevationMap(course: Course): Raster {
  const p = course.perception;
  const { width: w, height: h } = p;
  const height = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      height[i] = course.frame.toCourse(course.frame.point(x + 0.5, y + 0.5, p.depth[i]))[2] / BALL_RADIUS;
    }
  }
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let [r, g, b] = p.role[i] === Role.Void ? [16, 18, 24] : ramp(height[i]);
      const step = height[i] > 2 ? 1 : 0.5;
      const band = Math.floor(height[i] / step);
      const right = x + 1 < w ? Math.floor(height[i + 1] / step) : band;
      const down = y + 1 < h ? Math.floor(height[i + w] / step) : band;
      if (Math.abs(height[i]) > 0.3 && p.role[i] !== Role.Void && (band !== right || band !== down)) {
        r *= 0.55;
        g *= 0.55;
        b *= 0.55;
      }
      data.set([r, g, b, 255], i * 4);
    }
  }
  return { width: w, height: h, data };
}
