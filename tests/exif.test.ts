import { describe, expect, it } from 'vitest';
import { cropFov, focalLength35, focalToFov, FOV_MAX, FOV_MIN, photoFov } from '../src/perception/exif.ts';
import { dot, fitFloorPlane, makeCamera } from '../src/perception/geometry.ts';
import { Role } from '../src/perception/materials.ts';
import { heuristicMaps } from '../src/perception/heuristic.ts';
import { decodeMaps } from '../src/perception/decode.ts';
import { buildCourse } from '../src/physics/course.ts';
import { synthDesk } from './helpers.ts';

const DEG = 180 / Math.PI;

/** A JPEG that is all header: optional JFIF and XMP, then an EXIF block holding one focal length. */
function jpeg({ little = true, focal = 26 as number | null, long = false, preamble = true, fill = false } = {}): Uint8Array<ArrayBuffer> {
  const out: number[] = [0xff, 0xd8];
  const segment = (marker: number, body: number[]) => out.push(0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body);
  const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
  if (preamble) {
    segment(0xe0, [...ascii('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
    segment(0xe1, ascii('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>'));
  }
  const num = (v: number, bytes: number) => {
    const b = Array.from({ length: bytes }, (_, k) => (v >>> (8 * k)) & 255);
    return little ? b : b.reverse();
  };
  const value = (v: number, type: number) => (type === 3 ? [...num(v, 2), 0, 0] : num(v, 4));
  const entry = (tag: number, type: number, v: number) => [...num(tag, 2), ...num(type, 2), ...num(1, 4), ...value(v, type)];
  const ifd = (...entries: number[][]) => [...num(entries.length, 2), ...entries.flat(), ...num(0, 4)];
  const head = [...ascii(little ? 'II' : 'MM'), ...num(42, 2), ...num(8, 4)];
  const exifAt = 8 + 2 + 2 * 12 + 4;
  const ifd0 = ifd(entry(0x0112, 3, 6), entry(0x8769, 4, exifAt));
  const exif = focal === null ? ifd(entry(0xa002, 4, 4032)) : ifd(entry(0xa002, 4, 4032), entry(0xa405, long ? 4 : 3, focal));
  if (fill) out.push(0xff);
  segment(0xe1, [...ascii('Exif\0\0'), ...head, ...ifd0, ...exif]);
  segment(0xda, [0]);
  out.push(1, 2, 3, 0xff, 0xd9);
  return Uint8Array.from(out);
}

describe('EXIF focal length', () => {
  it('reads either byte order, either integer size, and past other segments', () => {
    for (const little of [true, false]) for (const long of [true, false]) for (const preamble of [true, false]) {
      expect(focalLength35(jpeg({ little, long, preamble, focal: 24 }))).toBe(24);
    }
    expect(focalLength35(jpeg({ fill: true }))).toBe(26);
    // a view into a larger buffer
    const inner = jpeg();
    const outer = new Uint8Array(inner.length + 7);
    outer.set(inner, 7);
    expect(focalLength35(outer.subarray(7))).toBe(26);
  });

  it('says nothing when the tag is missing, zero, or the file is something else', () => {
    expect(focalLength35(jpeg({ focal: null }))).toBeNull();
    expect(focalLength35(jpeg({ focal: 0 }))).toBeNull();
    expect(focalLength35(new Uint8Array())).toBeNull();
    expect(focalLength35(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]))).toBeNull();
    expect(focalLength35(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBeNull();
  });

  it('survives truncation and corruption at every byte', () => {
    const good = jpeg();
    for (let n = 0; n < good.length; n++) {
      expect(() => focalLength35(good.slice(0, n))).not.toThrow();
      const bad = good.slice();
      bad[n] ^= 0xff;
      expect(() => focalLength35(bad)).not.toThrow();
    }
  });

  it('turns into a field of view across the longer side', async () => {
    expect(focalToFov(26)).toBeCloseTo(69.4, 1);
    expect(focalToFov(50)).toBeCloseTo(39.6, 1);
    expect(focalToFov(4)).toBe(FOV_MAX);
    expect(focalToFov(400)).toBe(FOV_MIN);
    expect(await photoFov(new Blob([jpeg()]))).toBeCloseTo(69.4, 1);
    expect(await photoFov(new Blob([jpeg({ focal: null })]))).toBeUndefined();
    expect(await photoFov(new Blob(['not a photo']))).toBeUndefined();
  });

  it('narrows with a crop', () => {
    expect(cropFov(70, 4000, 4000)).toBeCloseTo(70, 9);
    expect(cropFov(90, 4000, 2000)).toBeCloseTo(2 * Math.atan(0.5) * DEG, 9);
  });
});

describe('a 70 degree photo', () => {
  const desk = () => synthDesk({
    pitch: 40, fov: 70, noise: 0.001,
    // a block 5 cm tall, so wrong scales have something to show up on
    dress: (x, y, b) => (Math.abs(x) < 0.06 && Math.abs(y - 0.85) < 0.06 ? { ...b, z: b.z * (1 - 0.05 / 0.7), role: Role.Bumper } : null),
  });

  it('levels out when its real field of view is used, and not at the default', () => {
    const { p, n } = desk();
    const off = (fov?: number) => Math.acos(Math.min(1, dot(buildCourse(p, fov).plane.n, n))) * DEG;
    expect(off(70)).toBeLessThan(0.5);
    expect(off()).toBeGreaterThan(4);
  });

  it('gives objects their true height', () => {
    const { p } = desk();
    const tall = (fov?: number) => {
      const { frame } = buildCourse(p, fov);
      const i = p.role.indexOf(Role.Bumper) + 2 + 2 * p.width;
      const [, , h] = frame.toCourse(frame.point((i % p.width) + 0.5, Math.floor(i / p.width) + 0.5, p.depth[i]));
      return h / frame.unitsPerMetre;
    };
    expect(Math.abs(tall(70) - 0.05)).toBeLessThan(0.002);
    expect(Math.abs(tall() - 0.05)).toBeGreaterThan(0.004);
  });

  it('keeps the colour-only preview flat at any field of view', () => {
    const w = 480, h = 320;
    const data = new Uint8ClampedArray(w * h * 4).fill(180);
    const c = buildCourse(decodeMaps(heuristicMaps({ width: w, height: h, data }, 'angled', 70), w, h), 70);
    const pitch = 40 / DEG;
    expect(dot(c.plane.n, [0, Math.cos(pitch), Math.sin(pitch)])).toBeGreaterThan(Math.cos(1 / DEG));
    expect(fitFloorPlane(c.perception, makeCamera(c.perception.width, c.perception.height, 70)).noise).toBeLessThan(0.004);
  });
});
