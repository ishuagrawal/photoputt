/** Exact Euclidean distance transform (Felzenszwalb & Huttenlocher). Distance in cells to the nearest set cell. */
export function distanceTo(mask: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e12;
  const f = new Float64Array(w * h);
  for (let i = 0; i < f.length; i++) f[i] = mask[i] ? 0 : INF;
  const n = Math.max(w, h);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const line = new Float64Array(n);
  const pass = (count: number, get: (q: number) => number, set: (q: number, val: number) => void) => {
    for (let q = 0; q < count; q++) line[q] = get(q);
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < count; q++) {
      let s = (line[q] + q * q - (line[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (k > 0 && s <= z[k]) {
        k--;
        s = (line[q] + q * q - (line[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < count; q++) {
      while (z[k + 1] < q) k++;
      set(q, (q - v[k]) * (q - v[k]) + line[v[k]]);
    }
  };
  for (let x = 0; x < w; x++) pass(h, (q) => f[q * w + x], (q, val) => { f[q * w + x] = val; });
  for (let y = 0; y < h; y++) pass(w, (q) => f[y * w + q], (q, val) => { f[y * w + q] = val; });
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = Math.sqrt(Math.min(f[i], 1e8));
  return out;
}
