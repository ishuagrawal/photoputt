/**
 * Builds a playable course from decoded perception.
 *
 * The photo's depth map is re-projected straight down onto the dominant plane,
 * giving a top-down metric grid. Physics runs on that grid, so foreshortening
 * never bends a shot and the ball can genuinely roll behind a tall object.
 */
import type { Camera, FloorPlane } from '../perception/geometry.ts';
import { fitFloorPlane, Frame, makeCamera } from '../perception/geometry.ts';
import { Role } from '../perception/materials.ts';
import type { Perception } from '../perception/types.ts';
import { distanceTo } from './edt.ts';
import { BALL_RADIUS, CONTACT_REACH, COURSE_SPAN, MAX_BALL_SIZE } from './tuning.ts';

/** Cell flags. */
export const Cell = {
  /** immovable bumper object */
  Wall: 1,
  /** outside the photograph */
  Frame: 2,
  /** off the table */
  Void: 4,
  /** behind something, inferred rather than seen */
  Hidden: 8,
} as const;

/** Collision height for cells nothing can ever climb. */
const SKY = 9;
/** Blurred weight of steep normal-map pixels at which a wall face is half trusted. */
const WALL_SUPPORT = 0.05;

export interface Course {
  frame: Frame;
  plane: FloorPlane;
  cols: number;
  rows: number;
  cell: number;
  x0: number;
  y0: number;
  flags: Uint8Array;
  role: Uint8Array;
  /** smooth rolling surface */
  ground: Float32Array;
  /** raw top-of-object height used for wall tests */
  top: Float32Array;
  slopeX: Float32Array;
  slopeY: Float32Array;
  /**
   * Horizontal object normals from the normal map. Length 0..1 is confidence:
   * how steep the face is, how much of it was seen, and whether nearby faces agree.
   */
  wallX: Float32Array;
  wallY: Float32Array;
  friction: Float32Array;
  bounce: Float32Array;
  /** distance in course units from a cell to the nearest wall, ledge, void or photo edge, at default tuning */
  clearance: Float32Array;
  /** distance in course units from a cell to the nearest bumper or photo edge */
  wallDistance: Float32Array;
  /** tallest floor within contact reach of a cell, less the lowest floor under it. Unscaled by bump strength. */
  rise: Float32Array;
  perception: Perception;
}

/** Walk the photo grid and size the course from how much floor is visible. */
function floorArea(p: Perception, cam: Camera, plane: FloorPlane): number {
  const step = 4;
  const zs: number[] = [];
  for (let y = 0; y < p.height; y += step) {
    for (let x = 0; x < p.width; x += step) {
      const i = y * p.width + x;
      if (p.role[i] === Role.Flat || p.role[i] === Role.Soft) zs.push(p.depth[i]);
    }
  }
  if (!zs.length) return 1;
  zs.sort((a, b) => a - b);
  const mid = zs[zs.length >> 1];
  let area = 0;
  for (let y = 0; y < p.height; y += step) {
    for (let x = 0; x < p.width; x += step) {
      const i = y * p.width + x;
      const r = p.role[i];
      if (r === Role.Void || p.depth[i] > mid * 2) continue;
      const z = Math.min(p.depth[i], mid * 2);
      area += (z * z * z * step * step) / (cam.f * cam.f * Math.abs(plane.d));
    }
  }
  return area;
}

export function buildCourse(p: Perception, fovDeg?: number): Course {
  const cam = makeCamera(p.width, p.height, fovDeg);
  const plane = fitFloorPlane(p, cam);
  const span = Math.sqrt(floorArea(p, cam, plane));
  const frame = new Frame(cam, plane, COURSE_SPAN / Math.max(0.02, span));
  const W = p.width;
  const H = p.height;

  // ---- bounds: where the photo border lands on the plane, kept short of the horizon
  const centre = frame.unproject(W / 2, H / 2) ?? { z: -frame.d };
  const far = centre.z * 2.1;
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  const grow = (u: number, v: number) => {
    const hit = frame.unproject(u, v);
    let x: number, y: number;
    if (hit && hit.z < far) ({ x, y } = hit);
    else [x, y] = frame.toCourse([((u - cam.cx) / cam.f) * far, (-(v - cam.cy) / cam.f) * far, -far]);
    bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x);
    by0 = Math.min(by0, y); by1 = Math.max(by1, y);
  };
  for (let k = 0; k <= 40; k++) {
    grow((W * k) / 40, 0);
    grow((W * k) / 40, H);
    grow(0, (H * k) / 40);
    grow(W, (H * k) / 40);
  }
  const pad = BALL_RADIUS * 3;
  bx0 -= pad; by0 -= pad; bx1 += pad; by1 += pad;
  let cell = BALL_RADIUS / 4.2;
  const cells = ((bx1 - bx0) / cell) * ((by1 - by0) / cell);
  if (cells > 320000) cell *= Math.sqrt(cells / 320000);
  const cols = Math.ceil((bx1 - bx0) / cell);
  const rows = Math.ceil((by1 - by0) / cell);
  const n = cols * rows;

  // ---- drop the depth mesh onto the grid, keeping the highest surface
  const top = new Float32Array(n).fill(-Infinity);
  const src = new Int32Array(n).fill(-1);
  const total = W * H;
  const vx = new Float32Array(total);
  const vy = new Float32Array(total);
  const vh = new Float32Array(total);
  const cnx = new Float32Array(n);
  const cny = new Float32Array(n);
  const cnw = new Float32Array(n);
  const cnLen = new Float32Array(n);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const c = frame.toCourse(frame.point(x + 0.5, y + 0.5, p.depth[i]));
      vx[i] = (c[0] - bx0) / cell;
      vy[i] = (c[1] - by0) / cell;
      vh[i] = c[2];
    }
  }
  const put = (cx: number, cy: number, h: number, i: number) => {
    if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return;
    const c = cy * cols + cx;
    if (h > top[c]) {
      top[c] = h;
      src[c] = i;
    }
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const cx = Math.floor(vx[i]);
      const cy = Math.floor(vy[i]);
      put(cx, cy, vh[i], i);
      // gather horizontal surface normals on anything steep or solid
      if (cx >= 0 && cy >= 0 && cx < cols && cy < rows && p.role[i] !== Role.Void) {
        const N = frame.normalToCourse(p.normals[i * 3], p.normals[i * 3 + 1], p.normals[i * 3 + 2]);
        const mag = Math.hypot(N[0], N[1]);
        if (mag > 0.35) {
          const c = cy * cols + cx;
          // sums of mag-weighted normals over sums of mag: the ratio keeps the steepness
          cnx[c] += N[0] * mag;
          cny[c] += N[1] * mag;
          cnw[c] += mag;
          cnLen[c] += mag * mag;
        }
      }
      if (x === W - 1 || y === H - 1) continue;
      const q = [i, i + 1, i + W + 1, i + W];
      let zMin = Infinity, zMax = -Infinity;
      for (const j of q) {
        zMin = Math.min(zMin, p.depth[j]);
        zMax = Math.max(zMax, p.depth[j]);
      }
      if (zMax - zMin > zMin * 0.035) continue; // a silhouette edge, not a surface
      fillTri(q[0], q[1], q[2]);
      fillTri(q[0], q[2], q[3]);
    }
  }
  function fillTri(a: number, b: number, c: number) {
    const x0 = Math.max(0, Math.floor(Math.min(vx[a], vx[b], vx[c])));
    const x1 = Math.min(cols - 1, Math.floor(Math.max(vx[a], vx[b], vx[c])));
    const y0 = Math.max(0, Math.floor(Math.min(vy[a], vy[b], vy[c])));
    const y1 = Math.min(rows - 1, Math.floor(Math.max(vy[a], vy[b], vy[c])));
    if (x1 - x0 > 40 || y1 - y0 > 40) return;
    const den = (vy[b] - vy[c]) * (vx[a] - vx[c]) + (vx[c] - vx[b]) * (vy[a] - vy[c]);
    if (Math.abs(den) < 1e-9) return;
    for (let yy = y0; yy <= y1; yy++) {
      for (let xx = x0; xx <= x1; xx++) {
        const px = xx + 0.5 - vx[c];
        const py = yy + 0.5 - vy[c];
        const wa = ((vy[b] - vy[c]) * px + (vx[c] - vx[b]) * py) / den;
        const wb = ((vy[c] - vy[a]) * px + (vx[a] - vx[c]) * py) / den;
        const wc = 1 - wa - wb;
        if (wa < -0.01 || wb < -0.01 || wc < -0.01) continue;
        const pick = wa > wb ? (wa > wc ? a : c) : wb > wc ? b : c;
        put(xx, yy, wa * vh[a] + wb * vh[b] + wc * vh[c], pick);
      }
    }
  }

  // ---- classify cells
  const flags = new Uint8Array(n);
  const role = new Uint8Array(n);
  const friction = new Float32Array(n);
  const bounce = new Float32Array(n);
  const raw = new Float32Array(n);
  const rim = Math.max(W, H) * 0.008;
  const noise = Math.min(BALL_RADIUS * 0.5, plane.noise * frame.unitsPerMetre * 1.6);
  const dropOff = -Math.max(BALL_RADIUS * 4, 0.05);
  closePinholes();
  const unknown: number[] = [];
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const c = cy * cols + cx;
      const q = frame.project(bx0 + (cx + 0.5) * cell, by0 + (cy + 0.5) * cell, 0);
      if (!(q.u > rim && q.v > rim && q.u < W - rim && q.v < H - rim && q.z < far)) {
        flags[c] = Cell.Frame;
        friction[c] = 0.05;
        bounce[c] = 0.62;
        continue;
      }
      // what does the photo show along the sight line to this bit of table?
      const look = Math.floor(q.v) * W + Math.floor(q.u);
      const lookH = vh[look];
      const lookRole = p.role[look];
      const bare =
        Math.abs(lookH) < BALL_RADIUS * 0.6 && (lookRole === Role.Flat || lookRole === Role.Soft) &&
        Math.hypot(vx[look] - cx - 0.5, vy[look] - cy - 0.5) < 6;
      if (bare && (src[c] < 0 || top[c] > BALL_RADIUS * 2.6)) {
        // table is plainly visible, so anything above it is an overhang the ball passes under
        src[c] = look;
        top[c] = lookH;
      }
      const i = src[c];
      if (i < 0) {
        if (lookRole === Role.Void || (lookH < dropOff && lookRole !== Role.Flat)) {
          // we can see past where the table would be: it ends before here
          flags[c] = Cell.Void;
          role[c] = Role.Void;
        } else unknown.push(c);
        continue;
      }
      const r = p.role[i];
      const h = top[c];
      role[c] = r;
      friction[c] = p.friction[i];
      bounce[c] = p.bounce[i];
      if (r === Role.Void || (h < dropOff && r !== Role.Flat)) {
        flags[c] = Cell.Void;
        role[c] = Role.Void;
      } else if (r === Role.Bumper) {
        flags[c] = Cell.Wall;
        raw[c] = h;
      } else {
        // soft-threshold so depth noise on bare table stays exactly flat
        raw[c] = r === Role.Flat || r === Role.Soft ? Math.sign(h) * Math.max(0, Math.abs(h) - noise) : h;
      }
    }
  }

  /** Fill tiny unseen gaps (between keycaps, say) from their surroundings. */
  function closePinholes() {
    for (let pass = 0; pass < 4; pass++) {
      const fill: [number, number, number][] = [];
      for (let cy = 1; cy < rows - 1; cy++) {
        for (let cx = 1; cx < cols - 1; cx++) {
          const c = cy * cols + cx;
          if (src[c] >= 0) continue;
          let seen = 0, best = -1, sum = 0;
          for (const d of [1, -1, cols, -cols, cols + 1, cols - 1, -cols + 1, -cols - 1]) {
            if (src[c + d] < 0) continue;
            seen++;
            sum += top[c + d];
            if (best < 0 || top[c + d] < top[best]) best = c + d;
          }
          if (seen >= 5) fill.push([c, src[best], sum / seen]);
        }
      }
      if (!fill.length) break;
      for (const [c, i, h] of fill) {
        src[c] = i;
        top[c] = h;
      }
    }
  }

  fillHidden();

  function fillHidden() {
    if (!unknown.length) return;
    // how deep is each solid object along the line of sight, versus how wide?
    const foot = frame.toCourse([0, 0, 0]);
    const label = new Int32Array(n).fill(-1);
    const thickness: number[] = [];
    const stack: number[] = [];
    for (let s = 0; s < n; s++) {
      if (!(flags[s] & Cell.Wall) || label[s] >= 0) continue;
      const id = thickness.length;
      label[s] = id;
      stack.push(s);
      let sx = 0, sy = 0;
      const members: number[] = [];
      while (stack.length) {
        const c = stack.pop()!;
        members.push(c);
        sx += c % cols;
        sy += Math.floor(c / cols);
        for (const d of [1, -1, cols, -cols, cols + 1, cols - 1, -cols + 1, -cols - 1]) {
          const m = c + d;
          if (m >= 0 && m < n && label[m] < 0 && flags[m] & Cell.Wall) {
            label[m] = id;
            stack.push(m);
          }
        }
      }
      const mx = sx / members.length;
      const my = sy / members.length;
      let dx = bx0 + mx * cell - foot[0];
      let dy = by0 + my * cell - foot[1];
      const dl = Math.hypot(dx, dy) || 1;
      dx /= dl; dy /= dl;
      let a0 = Infinity, a1 = -Infinity, w0 = Infinity, w1 = -Infinity;
      for (const c of members) {
        const ox = (c % cols) - mx;
        const oy = Math.floor(c / cols) - my;
        const along = ox * dx + oy * dy;
        const across = -ox * dy + oy * dx;
        a0 = Math.min(a0, along); a1 = Math.max(a1, along);
        w0 = Math.min(w0, across); w1 = Math.max(w1, across);
      }
      thickness.push(Math.max(0, Math.min(0.12 / cell, (w1 - w0) * 0.92 - (a1 - a0))));
    }
    // walk from each unseen cell back toward the camera until something seen
    for (const c of unknown) {
      const cx = c % cols;
      const cy = Math.floor(c / cols);
      let dx = foot[0] - (bx0 + (cx + 0.5) * cell);
      let dy = foot[1] - (by0 + (cy + 0.5) * cell);
      const dl = Math.hypot(dx, dy) || 1;
      dx /= dl; dy /= dl;
      for (let t = 1; t < 400; t++) {
        const xx = Math.floor(cx + 0.5 + dx * t);
        const yy = Math.floor(cy + 0.5 + dy * t);
        if (xx < 0 || yy < 0 || xx >= cols || yy >= rows) break;
        const m = yy * cols + xx;
        if (src[m] < 0) continue;
        if (flags[m] & Cell.Wall && label[m] >= 0 && t <= thickness[label[m]] + 1) {
          flags[c] = Cell.Wall | Cell.Hidden;
          role[c] = Role.Bumper;
          raw[c] = raw[m];
          friction[c] = friction[m];
          bounce[c] = bounce[m];
        }
        break;
      }
    }
    // everything else unseen is floor, borrowed from the nearest seen floor
    let front: number[] = [];
    const open = new Uint8Array(n);
    for (const c of unknown) if (!(flags[c] & Cell.Wall)) open[c] = 1;
    for (let c = 0; c < n; c++) {
      if (open[c] || flags[c] & (Cell.Wall | Cell.Frame)) continue;
      if (Math.abs(raw[c]) < BALL_RADIUS || flags[c] & Cell.Void) front.push(c);
    }
    while (front.length) {
      const next: number[] = [];
      for (const c of front) {
        for (const d of [1, -1, cols, -cols]) {
          const m = c + d;
          if (m < 0 || m >= n || !open[m]) continue;
          open[m] = 0;
          flags[m] = Cell.Hidden | (flags[c] & Cell.Void);
          role[m] = role[c] === Role.Ramp ? Role.Flat : role[c];
          friction[m] = friction[c];
          bounce[m] = bounce[c];
          raw[m] = 0;
          next.push(m);
        }
      }
      front = next;
    }
    for (let c = 0; c < n; c++) if (open[c]) flags[c] = Cell.Wall | Cell.Hidden;
  }

  // ---- heights: what the ball rolls on, and what stops it
  const solid = Cell.Wall | Cell.Frame | Cell.Void;
  const ground = fillUnder(raw, flags, solid, cols, rows);
  bilateral(ground, flags, cols, rows, BALL_RADIUS * 0.45);
  const topOut = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    if (flags[c] & Cell.Frame) topOut[c] = SKY;
    else if (flags[c] & Cell.Void) topOut[c] = -SKY;
    else if (flags[c] & Cell.Wall) topOut[c] = Math.max(raw[c], BALL_RADIUS * 2.2);
    else topOut[c] = ground[c];
  }

  // ---- slopes: normal map where it speaks, height gradient at edges
  const slopeX = new Float32Array(n);
  const slopeY = new Float32Array(n);
  for (let cy = 1; cy < rows - 1; cy++) {
    for (let cx = 1; cx < cols - 1; cx++) {
      const c = cy * cols + cx;
      if (flags[c] & (Cell.Frame | Cell.Void)) continue;
      let gx = (ground[c + 1] - ground[c - 1]) / (2 * cell);
      let gy = (ground[c + cols] - ground[c - cols]) / (2 * cell);
      const g = Math.hypot(gx, gy);
      if (g > 1) {
        gx /= g;
        gy /= g;
      }
      const i = src[c];
      let nx = gx, ny = gy;
      let trusted = false;
      if (i >= 0 && !(flags[c] & Cell.Wall)) {
        const N = frame.normalToCourse(p.normals[i * 3], p.normals[i * 3 + 1], p.normals[i * 3 + 2]);
        if (N[2] > 0.72) {
          nx = -N[0] / N[2];
          ny = -N[1] / N[2];
          trusted = true;
        }
      }
      const dead = role[c] === Role.Ramp ? 0.03 : 0.09;
      if (trusted && Math.hypot(nx, ny) < dead) nx = ny = 0;
      if (g < dead * 0.8 && role[c] !== Role.Ramp) gx = gy = 0;
      const k = g > 0.3 ? 0.85 : trusted ? 0.45 : 1;
      slopeX[c] = nx + (gx - nx) * k;
      slopeY[c] = ny + (gy - ny) * k;
    }
  }
  blur(slopeX, cols, rows, 2);
  blur(slopeY, cols, rows, 2);
  for (let c = 0; c < n; c++) {
    if (Math.abs(slopeX[c]) < 0.004) slopeX[c] = 0;
    if (Math.abs(slopeY[c]) < 0.004) slopeY[c] = 0;
  }

  // ---- bounce normals, spread a couple of cells so every contact finds one
  for (let k = 0; k < 2; k++) {
    blur(cnLen, cols, rows, 2);
    blur(cnx, cols, rows, 2);
    blur(cny, cols, rows, 2);
    blur(cnw, cols, rows, 2);
  }
  for (let c = 0; c < n; c++) {
    const sum = Math.hypot(cnx[c], cny[c]);
    if (!(sum > 1e-6)) {
      cnx[c] = cny[c] = 0;
      continue;
    }
    // faces that meet at a corner average to a diagonal neither of them has, so
    // cells where the sources disagree bow out and leave the bounce to geometry
    const steep = Math.min(1, sum / cnw[c]);
    const agree = Math.min(1, sum / cnLen[c]);
    const seen = cnw[c] / (cnw[c] + WALL_SUPPORT);
    const k = (steep * seen * smoothstep(0.82, 0.98, agree)) / sum;
    cnx[c] *= k;
    cny[c] *= k;
  }

  // ---- how close anything is to trouble
  const trouble = new Uint8Array(n);
  const ledge = BALL_RADIUS * 0.8;
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const c = cy * cols + cx;
      if (flags[c] & solid) {
        trouble[c] = 1;
        continue;
      }
      if (cx + 1 < cols && !(flags[c + 1] & solid) && Math.abs(topOut[c] - topOut[c + 1]) > ledge) trouble[c] = 1;
      if (cy + 1 < rows && !(flags[c + cols] & solid) && Math.abs(topOut[c] - topOut[c + cols]) > ledge) trouble[c] = 1;
    }
  }
  const clearance = distanceTo(trouble, cols, rows);
  for (let c = 0; c < n; c++) clearance[c] *= cell;

  // ---- where a ball can skip collision checks, whatever the Calibrate sliders say
  const standing = new Uint8Array(n);
  const peak = new Float32Array(n);
  const base = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const wall = flags[c] & (Cell.Wall | Cell.Frame);
    standing[c] = wall ? 1 : 0;
    peak[c] = wall || flags[c] & Cell.Void ? -SKY : topOut[c];
    base[c] = -ground[c];
  }
  const wallDistance = distanceTo(standing, cols, rows);
  for (let c = 0; c < n; c++) wallDistance[c] *= cell;
  // a ball's floor height is interpolated from the cells touching its own
  spreadMax(peak, cols, rows, Math.ceil((CONTACT_REACH * BALL_RADIUS * MAX_BALL_SIZE) / cell) + 1);
  spreadMax(base, cols, rows, 1);
  const rise = peak.map((v, c) => v + base[c]);

  return {
    frame, plane, cols, rows, cell, x0: bx0, y0: by0, flags, role, ground, top: topOut, slopeX, slopeY,
    wallX: cnx, wallY: cny, friction, bounce, clearance, wallDistance, rise, perception: p,
  };
}

/** Copy of `src` where masked cells take the value of their nearest unmasked neighbour. */
function fillUnder(src: Float32Array, flags: Uint8Array, mask: number, w: number, h: number): Float32Array {
  const out = src.slice();
  const done = new Uint8Array(src.length);
  let front: number[] = [];
  for (let c = 0; c < src.length; c++) {
    if (!(flags[c] & mask)) {
      done[c] = 1;
      front.push(c);
    } else out[c] = 0;
  }
  while (front.length) {
    const next: number[] = [];
    for (const c of front) {
      const x = c % w;
      for (const d of [x > 0 ? -1 : 0, x < w - 1 ? 1 : 0, -w, w]) {
        const m = c + d;
        if (!d || m < 0 || m >= w * h || done[m]) continue;
        done[m] = 1;
        out[m] = out[c];
        next.push(m);
      }
    }
    front = next;
  }
  return out;
}

/** In-place smoothing that keeps ledges sharp. */
function bilateral(f: Float32Array, flags: Uint8Array, w: number, h: number, range: number) {
  const src = f.slice();
  const inv = 1 / (2 * range * range);
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const c = y * w + x;
      if (flags[c] & Cell.Frame) continue;
      const v = src[c];
      let sum = 0, wt = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const q = src[c + dy * w + dx];
          const d = q - v;
          const k = Math.exp(-d * d * inv - (dx * dx + dy * dy) * 0.2);
          sum += q * k;
          wt += k;
        }
      }
      f[c] = sum / wt;
    }
  }
}

const smoothstep = (a: number, b: number, v: number) => {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** In-place separable square maximum. */
function spreadMax(f: Float32Array, w: number, h: number, r: number) {
  const tmp = new Float32Array(f.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = -Infinity;
      for (let k = Math.max(0, x - r), e = Math.min(w - 1, x + r); k <= e; k++) m = Math.max(m, f[y * w + k]);
      tmp[y * w + x] = m;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let m = -Infinity;
      for (let k = Math.max(0, y - r), e = Math.min(h - 1, y + r); k <= e; k++) m = Math.max(m, tmp[k * w + x]);
      f[y * w + x] = m;
    }
  }
}

/** In-place separable box blur. */
function blur(f: Float32Array, w: number, h: number, r: number) {
  const tmp = new Float32Array(f.length);
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let x = -r; x <= r; x++) s += f[y * w + Math.max(0, Math.min(w - 1, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = s * k;
      s += f[y * w + Math.min(w - 1, x + r + 1)] - f[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[Math.max(0, Math.min(h - 1, y)) * w + x];
    for (let y = 0; y < h; y++) {
      f[y * w + x] = s * k;
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
}

// ---- sampling ------------------------------------------------------------

export function cellAt(c: Course, x: number, y: number): number {
  const cx = Math.floor((x - c.x0) / c.cell);
  const cy = Math.floor((y - c.y0) / c.cell);
  if (cx < 0 || cy < 0 || cx >= c.cols || cy >= c.rows) return -1;
  return cy * c.cols + cx;
}

export function sample(c: Course, field: Float32Array, x: number, y: number): number {
  let fx = (x - c.x0) / c.cell - 0.5;
  let fy = (y - c.y0) / c.cell - 0.5;
  fx = fx < 0 ? 0 : fx > c.cols - 1.001 ? c.cols - 1.001 : fx;
  fy = fy < 0 ? 0 : fy > c.rows - 1.001 ? c.rows - 1.001 : fy;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const i = iy * c.cols + ix;
  const a = field[i], b = field[i + 1], d = field[i + c.cols], e = field[i + c.cols + 1];
  return a + (b - a) * tx + (d - a) * ty + (a - b - d + e) * tx * ty;
}

/** Centre of a cell in course coordinates. */
export function cellCentre(c: Course, i: number): [number, number] {
  return [c.x0 + ((i % c.cols) + 0.5) * c.cell, c.y0 + (Math.floor(i / c.cols) + 0.5) * c.cell];
}
