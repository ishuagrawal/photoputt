import type { Raster } from './types.ts';

/** Box-filtered resize. Good for photos and normal maps, wrong for categorical colour. */
export function resizeArea(src: Raster, w: number, h: number): Raster {
  if (src.width === w && src.height === h) return src;
  const out = new Uint8ClampedArray(w * h * 4);
  const sx = src.width / w;
  const sy = src.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.min(src.height, Math.ceil((y + 1) * sy)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.min(src.width, Math.ceil((x + 1) * sx)));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * src.width + xx) * 4;
          r += src.data[i];
          g += src.data[i + 1];
          b += src.data[i + 2];
          n++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

/** Centre-sampled resize that never invents in-between colours. */
export function resizeNearest(src: Raster, w: number, h: number): Raster {
  if (src.width === w && src.height === h) return src;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const yy = Math.min(src.height - 1, Math.floor(((y + 0.5) * src.height) / h));
    for (let x = 0; x < w; x++) {
      const xx = Math.min(src.width - 1, Math.floor(((x + 0.5) * src.width) / w));
      const i = (yy * src.width + xx) * 4;
      const o = (y * w + x) * 4;
      out[o] = src.data[i];
      out[o + 1] = src.data[i + 1];
      out[o + 2] = src.data[i + 2];
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

/** Downsample a scalar field without averaging across depth edges. */
export function resizeField(src: Float32Array, sw: number, sh: number, w: number, h: number, tolerance = 0.015): Float32Array {
  if (sw === w && sh === h) return src;
  const out = new Float32Array(w * h);
  const sx = sw / w;
  const sy = sh / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.min(sh, Math.floor((y + 1) * sy)));
    const cy = Math.min(sh - 1, Math.floor((y + 0.5) * sy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.min(sw, Math.floor((x + 1) * sx)));
      const ref = src[cy * sw + Math.min(sw - 1, Math.floor((x + 0.5) * sx))];
      let sum = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const v = src[yy * sw + xx];
          if (Math.abs(v - ref) <= ref * tolerance + 1e-4) {
            sum += v;
            n++;
          }
        }
      }
      out[y * w + x] = n ? sum / n : ref;
    }
  }
  return out;
}

/** Working size: longest side capped, aspect kept. */
export function fitSize(w: number, h: number, longest: number): [number, number] {
  const k = Math.min(1, longest / Math.max(w, h));
  return [Math.max(2, Math.round(w * k)), Math.max(2, Math.round(h * k))];
}
