/** A Scan is everything needed to play one photo: picture, perception, course and light. */
import { decodeMaps } from '../perception/decode.ts';
import { decodeDepthMap, smoothDepth } from '../perception/depth.ts';
import { DEFAULT_FOV } from '../perception/geometry.ts';
import { decodeFriction, ROLE_BLUE } from '../perception/materials.ts';
import { estimateLight } from '../perception/light.ts';
import type { SceneLight } from '../perception/light.ts';
import { fitSize } from '../perception/raster.ts';
import type { MapSet, Raster, ScanSource, SceneItem } from '../perception/types.ts';
import { buildCourse } from '../physics/course.ts';
import type { Course } from '../physics/course.ts';
import type { GeoField } from '../rendering/stage.ts';

export interface Scan {
  id: string;
  name: string;
  source: ScanSource;
  photo: HTMLCanvasElement;
  /** URL usable in <img> tags */
  photoUrl: string;
  maps: MapSet;
  course: Course;
  light: SceneLight;
  geo: GeoField;
  items: SceneItem[];
  /** first hole to deal */
  seed: number;
}

const PHOTO_MAX = 2048;
const MAP_MAX = 1280;

async function bitmap(src: string | Blob, raw: boolean): Promise<ImageBitmap> {
  const blob = typeof src === 'string' ? await (await fetch(src)).blob() : src;
  if (!blob.type.startsWith('image/') && blob.type) throw new Error('That file is not an image.');
  try {
    return await createImageBitmap(blob, raw ? { colorSpaceConversion: 'none', premultiplyAlpha: 'none' } : { imageOrientation: 'from-image' });
  } catch {
    throw new Error('That image could not be opened. Try a JPEG or PNG.');
  }
}

/** `crisp` picks nearest pixels, for images whose colours are codes rather than shades. */
export function paint(src: CanvasImageSource, w: number, h: number, crisp = false): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  if (crisp) ctx.imageSmoothingEnabled = false;
  else ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  return c;
}

export function canvasRaster(c: HTMLCanvasElement): Raster {
  const d = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height);
  return { width: d.width, height: d.height, data: d.data };
}

/** Photo, sized for the GPU. */
export async function loadPhoto(src: string | Blob): Promise<HTMLCanvasElement> {
  const b = await bitmap(src, false);
  const [w, h] = fitSize(b.width, b.height, PHOTO_MAX);
  const c = paint(b, w, h);
  b.close();
  return c;
}

/**
 * Perception map pixels, kept free of colour management. Material maps must be
 * `discrete`: halfway between "floor" and "out of bounds" is the colour of a wall.
 */
export async function loadMap(src: string | Blob, kind: 'smooth' | 'discrete' = 'smooth'): Promise<Raster> {
  const b = await bitmap(src, true);
  const [w, h] = fitSize(b.width, b.height, MAP_MAX);
  const r = canvasRaster(paint(b, w, h, kind === 'discrete'));
  b.close();
  return r;
}

export interface ScanInput {
  id: string;
  name: string;
  source: ScanSource;
  photo: HTMLCanvasElement;
  photoUrl: string;
  maps: MapSet;
  items?: SceneItem[];
  /** degrees across the photo's longer side, when known */
  fov?: number;
  seed?: number;
}

const breathe = () => new Promise<void>((r) => setTimeout(r, 0));

export async function makeScan(input: ScanInput): Promise<Scan> {
  const { photo, maps } = input;
  await breathe();
  const perception = decodeMaps(maps, photo.width, photo.height, input.items);
  await breathe();
  const course = buildCourse(perception, input.fov ?? DEFAULT_FOV);
  await breathe();
  const small = canvasRaster(paint(photo, perception.width, perception.height));
  const light = estimateLight(small, perception, course.plane);

  // fine-grained depth for compositing
  const { width, height } = maps.depth;
  const depth = smoothDepth(decodeDepthMap(maps.depth.data), width, height, 1);
  const { frame } = course;
  const data = new Float32Array(width * height * 4);
  const sx = frame.cam.width / width;
  const sy = frame.cam.height / height;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = frame.point((x + 0.5) * sx, (y + 0.5) * sy, depth[i]);
      data[i * 4] = -p[2];
      data[i * 4 + 1] = p[0] * frame.n[0] + p[1] * frame.n[1] + p[2] * frame.n[2] - frame.d;
    }
  }
  await breathe();
  // give model-named items a feel by reading the maps at their centre
  const items = (input.items ?? []).map((it) => {
    if (it.role !== undefined && it.friction !== undefined) return { ...it, mu: decodeFriction(it.friction) };
    const x = Math.min(perception.width - 1, Math.floor(((it.box[0] + it.box[2]) / 2) * perception.width));
    const y = Math.min(perception.height - 1, Math.floor(((it.box[1] + it.box[3]) / 2) * perception.height));
    const i = y * perception.width + x;
    return { ...it, role: ROLE_BLUE[perception.role[i]], mu: perception.friction[i] };
  });
  return {
    id: input.id, name: input.name, source: input.source, photo, photoUrl: input.photoUrl, maps, course, light,
    geo: { width, height, data }, items, seed: input.seed ?? 1,
  };
}
