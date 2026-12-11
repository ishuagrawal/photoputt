import { decodeDepthMap, smoothDepth } from './depth.ts';
import { FRICTION_LUT, RESTITUTION_LUT, Role, ROLE_LUT } from './materials.ts';
import { decodeNormalMap } from './normals.ts';
import { fitSize, resizeArea, resizeField, resizeNearest } from './raster.ts';
import type { MapSet, Perception, SceneItem } from './types.ts';

/** Longest side of the grid that geometry is computed on. */
export const WORK_SIZE = 640;

/** Turn the three RGB maps into metric fields on one shared grid. */
export function decodeMaps(maps: MapSet, photoWidth: number, photoHeight: number, items: SceneItem[] = []): Perception {
  const [width, height] = fitSize(photoWidth, photoHeight, WORK_SIZE);
  const raw = decodeDepthMap(maps.depth.data);
  const depth = smoothDepth(resizeField(raw, maps.depth.width, maps.depth.height, width, height), width, height);
  const normals = decodeNormalMap(resizeArea(maps.normals, width, height).data);
  alignNormals(normals, depth, width, height);
  const mat = resizeNearest(maps.materials, width, height).data;
  const n = width * height;
  const friction = new Float32Array(n);
  const bounce = new Float32Array(n);
  const role = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    friction[i] = FRICTION_LUT[mat[i * 4]];
    bounce[i] = RESTITUTION_LUT[mat[i * 4 + 1]];
    role[i] = ROLE_LUT[mat[i * 4 + 2]];
  }
  // a map smaller than the grid has its edges magnified along with everything else
  const thin = Math.max(2, Math.ceil((2 * width) / maps.materials.width));
  stripEdgeBumpers({ width, height, depth, friction, bounce, role }, thin);
  return { width, height, depth, normals, friction, bounce, role: majority(role, width, height), items };
}

const isFloor = (r: number) => r === Role.Flat || r === Role.Ramp;

/** Could an anti-aliased edge between these two roles pass through the colour of a bumper? */
const blends = (a: number, b: number) =>
  (isFloor(a) && (b === Role.Soft || b === Role.Void)) || (isFloor(b) && (a === Role.Soft || a === Role.Void)) ||
  (a === Role.Soft && b === Role.Void) || (a === Role.Void && b === Role.Soft);

/**
 * Roles sit on one colour ramp, so a blurred edge from floor (20) to void (250)
 * or cloth (210) passes through bumper (155) and fences off the desk with a wall
 * nobody can see. Bumpers up to `thin` pixels across with different roles either
 * side are given back to the side they match best. Thin things with the same
 * role on both sides, like a pencil lying on the desk, are real and stay.
 */
export function stripEdgeBumpers(p: Pick<Perception, 'width' | 'height' | 'depth' | 'friction' | 'bounce' | 'role'>, thin = 2) {
  const { width: w, height: h, depth, role } = p;
  const was = role.slice();
  /** First pixel past the bumper run along a direction, or null if the run is too long or leaves the photo. */
  const past = (x: number, y: number, dx: number, dy: number, limit: number): { i: number; steps: number } | null => {
    for (let steps = 1; steps <= limit; steps++) {
      const xx = x + dx * steps;
      const yy = y + dy * steps;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) return null;
      const i = yy * w + xx;
      if (was[i] !== Role.Bumper) return { i, steps };
    }
    return null;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (was[i] !== Role.Bumper) continue;
      let real = false;
      let from = -1;
      let bestRun = Infinity;
      for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
        const a = past(x, y, -dx, -dy, thin);
        const b = a && past(x, y, dx, dy, thin);
        if (!a || !b) continue;
        const run = a.steps + b.steps - 1;
        if (run > thin) continue;
        const ra = was[a.i];
        const rb = was[b.i];
        if (dx * dy === 0 && ra !== Role.Void && (ra === rb || (isFloor(ra) && isFloor(rb)))) {
          real = true;
          break;
        }
        if (run >= bestRun || !blends(ra, rb)) continue;
        bestRun = run;
        // side with the matching distance, else the nearer one, else whichever the ball can roll on
        const da = Math.abs(depth[a.i] - depth[i]);
        const db = Math.abs(depth[b.i] - depth[i]);
        const even = Math.abs(da - db) < depth[i] * 0.005;
        const pickA = !even ? da < db : a.steps !== b.steps ? a.steps < b.steps : isFloor(ra) || rb === Role.Void;
        from = pickA ? a.i : b.i;
      }
      if (real || from < 0) continue;
      role[i] = was[from];
      p.friction[i] = p.friction[from];
      p.bounce[i] = p.bounce[from];
    }
  }
}

/** 3x3 vote that removes lone misread role pixels along colour edges. */
function majority(role: Uint8Array, w: number, h: number): Uint8Array {
  const out = role.slice();
  const votes = new Uint8Array(Object.keys(Role).length);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const c = role[y * w + x];
      votes.fill(0);
      let same = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const r = role[(y + dy) * w + x + dx];
          votes[r]++;
          if (r === c) same++;
        }
      }
      if (same >= 3) continue;
      let best = c;
      for (let r = 0; r < votes.length; r++) if (votes[r] > votes[best]) best = r;
      out[y * w + x] = best;
    }
  }
  return out;
}

/**
 * Image models sometimes mirror an axis of the normal map. Depth tells us which
 * way surfaces really lean, so if an axis disagrees wholesale, flip it back.
 * Returns the axes that were flipped.
 */
export function alignNormals(normals: Float32Array, depth: Float32Array, w: number, h: number): { x: boolean; y: boolean } {
  let sx = 0, ax = 0, sy = 0, ay = 0;
  for (let y = 2; y < h - 2; y += 2) {
    for (let x = 2; x < w - 2; x += 2) {
      const i = y * w + x;
      const z = depth[i];
      const dx = (depth[i + 2] - depth[i - 2]) / z;
      const dy = (depth[i + 2 * w] - depth[i - 2 * w]) / z;
      // steeper than this is a silhouette, not a surface
      if (Math.abs(dx) < 0.05) {
        const v = normals[i * 3] * dx;
        sx += v;
        ax += Math.abs(v);
      }
      if (Math.abs(dy) < 0.05) {
        const v = -normals[i * 3 + 1] * dy;
        sy += v;
        ay += Math.abs(v);
      }
    }
  }
  const floor = w * h * 2e-5;
  const x = ax > floor && sx < -0.4 * ax;
  const y = ay > floor && sy < -0.4 * ay;
  if (x || y) {
    for (let i = 0; i < w * h; i++) {
      if (x) normals[i * 3] *= -1;
      if (y) normals[i * 3 + 1] *= -1;
    }
  }
  return { x, y };
}
