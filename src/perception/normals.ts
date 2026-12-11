/**
 * Camera-space unit normals <-> RGB, in the Nano Banana 3 convention:
 * +X right, +Y up, +Z toward the viewer. Note that X is encoded inverted.
 */

export function encodeNormal(nx: number, ny: number, nz: number): [number, number, number] {
  return [
    Math.round(((1 - nx) / 2) * 255),
    Math.round(((1 + ny) / 2) * 255),
    Math.round(((1 + nz) / 2) * 255),
  ];
}

export function decodeNormal(r: number, g: number, b: number): [number, number, number] {
  const x = -((r / 255) * 2 - 1);
  const y = (g / 255) * 2 - 1;
  const z = (b / 255) * 2 - 1;
  const len = Math.hypot(x, y, z);
  if (len < 1e-4) return [0, 0, 1];
  return [x / len, y / len, z / len];
}

/** Decode an RGBA buffer into packed xyz unit normals. */
export function decodeNormalMap(rgba: Uint8ClampedArray | Uint8Array): Float32Array {
  const n = rgba.length / 4;
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const [x, y, z] = decodeNormal(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
    out[i * 3] = x;
    out[i * 3 + 1] = y;
    out[i * 3 + 2] = z;
  }
  return out;
}
