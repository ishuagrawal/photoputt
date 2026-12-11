/**
 * Metric depth <-> Nano Banana 3 rainbow spectrum.
 *
 * The model paints depth along one continuous polyline through RGB space
 * (black -> red -> orange -> yellow -> green -> cyan -> blue -> violet -> white).
 * Decoding projects every pixel onto that polyline, so small colour drift or
 * JPEG noise moves a pixel slightly along the curve instead of breaking it.
 */

export interface RainbowStop {
  name: string;
  rgb: readonly [number, number, number];
}

export const RAINBOW: readonly RainbowStop[] = [
  { name: 'pure black', rgb: [0, 0, 0] },
  { name: 'red', rgb: [255, 0, 0] },
  { name: 'orange', rgb: [255, 128, 0] },
  { name: 'yellow', rgb: [255, 255, 0] },
  { name: 'green', rgb: [0, 255, 0] },
  { name: 'cyan', rgb: [0, 255, 255] },
  { name: 'blue', rgb: [0, 0, 255] },
  { name: 'violet', rgb: [148, 0, 211] },
  { name: 'white', rgb: [255, 255, 255] },
];

/** Far end of the spectrum in metres, and how strongly near range is favoured. */
export const DEPTH_FAR = 5;
const DEPTH_CURVE = 3;

interface Segment {
  a: readonly [number, number, number];
  d: [number, number, number];
  lenSq: number;
  t0: number;
  dt: number;
}

const SEGMENTS: Segment[] = (() => {
  const raw = RAINBOW.slice(1).map((stop, i) => {
    const a = RAINBOW[i].rgb;
    const d: [number, number, number] = [
      stop.rgb[0] - a[0],
      stop.rgb[1] - a[1],
      stop.rgb[2] - a[2],
    ];
    return { a, d, lenSq: d[0] * d[0] + d[1] * d[1] + d[2] * d[2] };
  });
  const total = raw.reduce((sum, s) => sum + Math.sqrt(s.lenSq), 0);
  let t0 = 0;
  return raw.map((s) => {
    const dt = Math.sqrt(s.lenSq) / total;
    const seg = { ...s, t0, dt };
    t0 += dt;
    return seg;
  });
})();

/** Curve position [0,1] -> metres. Exponential, so tabletop range gets most of the colours. */
export function curveToDepth(t: number): number {
  return (DEPTH_FAR * Math.expm1(DEPTH_CURVE * t)) / Math.expm1(DEPTH_CURVE);
}

/** Metres -> curve position [0,1]. */
export function depthToCurve(metres: number): number {
  const z = Math.max(0, Math.min(DEPTH_FAR, metres));
  return Math.log1p((z / DEPTH_FAR) * Math.expm1(DEPTH_CURVE)) / DEPTH_CURVE;
}

export function encodeDepth(metres: number): [number, number, number] {
  const t = depthToCurve(metres);
  let seg = SEGMENTS[SEGMENTS.length - 1];
  for (const s of SEGMENTS) {
    if (t <= s.t0 + s.dt) {
      seg = s;
      break;
    }
  }
  const k = (t - seg.t0) / seg.dt;
  return [
    Math.round(seg.a[0] + seg.d[0] * k),
    Math.round(seg.a[1] + seg.d[1] * k),
    Math.round(seg.a[2] + seg.d[2] * k),
  ];
}

/** Nearest point on the rainbow polyline, returned as curve position [0,1]. */
export function rgbToCurve(r: number, g: number, b: number): number {
  let bestT = 0;
  let bestD = Infinity;
  for (let i = 0; i < SEGMENTS.length; i++) {
    const s = SEGMENTS[i];
    const px = r - s.a[0];
    const py = g - s.a[1];
    const pz = b - s.a[2];
    let k = (px * s.d[0] + py * s.d[1] + pz * s.d[2]) / s.lenSq;
    k = k < 0 ? 0 : k > 1 ? 1 : k;
    const ex = px - s.d[0] * k;
    const ey = py - s.d[1] * k;
    const ez = pz - s.d[2] * k;
    const d = ex * ex + ey * ey + ez * ez;
    if (d < bestD) {
      bestD = d;
      bestT = s.t0 + s.dt * k;
    }
  }
  return bestT;
}

export function decodeDepth(r: number, g: number, b: number): number {
  return curveToDepth(rgbToCurve(r, g, b));
}

/**
 * Colour anchors with distances, for the prompt. Generated so prompt and decoder
 * never disagree. Distance is exponential along the curve, so the midpoint of
 * each colour step is spelled out too: assuming even spacing between the named
 * colours alone would bow a flat floor by about 3% of its distance.
 */
export function depthAnchors(): string {
  return RAINBOW.map((stop, i) => {
    const rgb = `(${stop.rgb.join(',')})`;
    if (i === RAINBOW.length - 1) return `${stop.name} ${rgb} at ${DEPTH_FAR}m and beyond`;
    const next = RAINBOW[i + 1].rgb;
    const mid = [0, 1, 2].map((k) => Math.round((stop.rgb[k] + next[k]) / 2)) as [number, number, number];
    return `${stop.name} ${rgb} at ${decodeDepth(...stop.rgb).toFixed(2)}m, (${mid.join(',')}) at ${decodeDepth(...mid).toFixed(2)}m`;
  }).join(', ');
}

/** Decode an RGBA buffer into metric depth. */
export function decodeDepthMap(rgba: Uint8ClampedArray | Uint8Array): Float32Array {
  const n = rgba.length / 4;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = decodeDepth(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  }
  return out;
}

/**
 * Edge-preserving smoothing: a 3x3 median to drop speckle, then a bilateral
 * filter whose range term scales with depth so far noise is treated like near noise.
 */
export function smoothDepth(
  depth: Float32Array,
  w: number,
  h: number,
  radius = 2,
  rangeFraction = 0.012,
): Float32Array {
  const med = new Float32Array(depth.length);
  const win = new Float32Array(9);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let k = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy < 0 ? 0 : y + dy >= h ? h - 1 : y + dy;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx < 0 ? 0 : x + dx >= w ? w - 1 : x + dx;
          win[k++] = depth[yy * w + xx];
        }
      }
      // insertion sort of nine values
      for (let a = 1; a < 9; a++) {
        const v = win[a];
        let b = a - 1;
        while (b >= 0 && win[b] > v) {
          win[b + 1] = win[b];
          b--;
        }
        win[b + 1] = v;
      }
      med[y * w + x] = win[4];
    }
  }
  const out = new Float32Array(depth.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = med[y * w + x];
      const inv = 1 / (c * rangeFraction + 1e-5);
      let sum = 0;
      let wsum = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -radius; dx <= radius; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const v = med[yy * w + xx];
          const dr = (v - c) * inv;
          const wt = Math.exp(-0.5 * dr * dr) / (1 + dx * dx + dy * dy);
          sum += v * wt;
          wsum += wt;
        }
      }
      out[y * w + x] = sum / wsum;
    }
  }
  return out;
}
