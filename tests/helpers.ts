import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import type { Camera, Vec3 } from '../src/perception/geometry.ts';
import { dot, makeCamera, scale, unit } from '../src/perception/geometry.ts';
import { decodeFriction, decodeRestitution, Role } from '../src/perception/materials.ts';
import { decodeMaps } from '../src/perception/decode.ts';
import type { Perception, Raster } from '../src/perception/types.ts';
import { buildCourse } from '../src/physics/course.ts';
import type { Course } from '../src/physics/course.ts';

export interface SynthPixel {
  z: number;
  n: Vec3;
  friction?: number;
  bounce?: number;
  role?: number;
}

/** A desk seen from `height` metres at `pitch` degrees below the horizon, optionally dressed. */
export function synthDesk(
  opts: {
    pitch: number;
    height?: number;
    width?: number;
    heightPx?: number;
    friction?: number;
    noise?: number;
    /** degrees across the longer side */
    fov?: number;
    /** override a pixel given the desk-plane hit (x right, y away) in metres */
    dress?: (x: number, y: number, base: SynthPixel, ray: Vec3, cam: Camera) => SynthPixel | null;
  },
): { p: Perception; n: Vec3; d: number; cam: Camera } {
  const W = opts.width ?? 320;
  const H = opts.heightPx ?? 214;
  const cam = makeCamera(W, H, opts.fov ?? 50);
  const pitch = (opts.pitch * Math.PI) / 180;
  // world up expressed in camera space for a camera pitched down by `pitch`
  const n: Vec3 = unit([0, Math.cos(pitch), Math.sin(pitch)]);
  const d = -(opts.height ?? 0.7);
  const p: Perception = {
    width: W, height: H, depth: new Float32Array(W * H), normals: new Float32Array(W * H * 3),
    friction: new Float32Array(W * H), bounce: new Float32Array(W * H), role: new Uint8Array(W * H), items: [],
  };
  const forward: Vec3 = unit([0, Math.sin(pitch), -Math.cos(pitch)]);
  let s = 12345;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const ray: Vec3 = [(x + 0.5 - cam.cx) / cam.f, -(y + 0.5 - cam.cy) / cam.f, -1];
      const den = dot(n, ray);
      let z = den < -0.02 ? d / den : 5;
      z = Math.min(z, 5);
      const hit = scale(ray, z);
      let px: SynthPixel = { z, n };
      if (opts.dress) px = opts.dress(hit[0], dot(hit, forward), px, ray, cam) ?? px;
      const i = y * W + x;
      p.depth[i] = px.z * (1 + (opts.noise ?? 0) * rnd());
      p.normals.set(px.n, i * 3);
      p.friction[i] = px.friction ?? opts.friction ?? decodeFriction(90);
      p.bounce[i] = px.bounce ?? decodeRestitution(110);
      p.role[i] = px.role ?? (z >= 5 ? Role.Void : Role.Flat);
    }
  }
  return { p, n, d, cam };
}

/** Top-down flat course with everything optionally overridden per pixel. */
export function flatCourse(dress?: (x: number, y: number, base: SynthPixel) => SynthPixel | null, friction?: number): Course {
  // straight down: camera axis is -n, so "pitch" is 90 degrees
  const { p } = synthDesk({
    pitch: 90, height: 1, friction, width: 480, heightPx: 320,
    dress: dress && ((x, _y, base, ray) => dress(x, ray[1] * 1, base)),
  });
  return buildCourse(p);
}

export function readPng(path: string): Raster {
  const png = PNG.sync.read(readFileSync(path));
  return { width: png.width, height: png.height, data: png.data };
}

export const DEMOS = ['living-room'] as const;

export function demoPerception(id: string): Perception {
  const at = (f: string) => readPng(new URL(`../public/demos/${id}/${f}.png`, import.meta.url).pathname);
  return decodeMaps({ depth: at('depth'), normals: at('normals'), materials: at('materials') }, 1920, 1280);
}
