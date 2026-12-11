import type { Role } from './materials.ts';

/** Plain RGBA pixels, so the decode pipeline runs in the browser and in tests alike. */
export interface Raster {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export type ScanSource = 'demo' | 'nano-banana' | 'import' | 'heuristic';

/** A named thing in the photo, in normalised image coordinates. */
export interface SceneItem {
  label: string;
  /** x0, y0, x1, y1 in 0..1 */
  box: readonly [number, number, number, number];
  material?: string;
  /** map channel values, 0..255 */
  friction?: number;
  bounce?: number;
  role?: number;
  /** decoded rolling resistance */
  mu?: number;
}

/** Decoded per-pixel perception at working resolution. */
export interface Perception {
  width: number;
  height: number;
  /** metres along the camera axis */
  depth: Float32Array;
  /** packed camera-space unit normals */
  normals: Float32Array;
  /** rolling friction coefficient */
  friction: Float32Array;
  /** coefficient of restitution */
  bounce: Float32Array;
  role: Uint8Array;
  items: SceneItem[];
}

/** The three RGB maps as delivered by the model (or a demo, import or heuristic). */
export interface MapSet {
  depth: Raster;
  normals: Raster;
  materials: Raster;
}

export type { Role };
