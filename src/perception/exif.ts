/**
 * Just enough EXIF to learn a photo's field of view. Phones record the lens as
 * a 35 mm equivalent focal length, whose frame is 36 mm along its longer side.
 */

const EXIF_IFD = 0x8769;
const FOCAL_35MM = 0xa405;
const SHORT = 3;
const LONG = 4;

/** Metadata sits at the front of a JPEG, so there is no need to read the rest. */
const HEAD_BYTES = 256 * 1024;

export const FOV_MIN = 25;
export const FOV_MAX = 110;

/** FocalLengthIn35mmFilm from the bytes of a JPEG, or null when it is missing, zero or unreadable. */
export function focalLength35(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    if (view.getUint16(0) !== 0xffd8) return null;
    for (let at = 2; ; ) {
      if (view.getUint8(at) !== 0xff) return null;
      const marker = view.getUint8(at + 1);
      if (marker === 0xff) {
        at++; // fill byte
        continue;
      }
      if (marker === 0xda || marker === 0xd9) return null; // pixels start, no more metadata
      const size = view.getUint16(at + 2);
      if (size < 2) return null;
      const isExif = marker === 0xe1 && size >= 16 && view.getUint32(at + 4) === 0x45786966 && view.getUint16(at + 8) === 0;
      if (isExif) {
        const start = at + 10;
        return readTiff(new DataView(view.buffer, view.byteOffset + start, Math.min(size - 8, view.byteLength - start)));
      }
      at += 2 + size;
    }
  } catch (e) {
    if (e instanceof RangeError) return null; // truncated or lying about its own sizes
    throw e;
  }
}

function readTiff(t: DataView): number | null {
  const order = t.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) return null;
  const little = order === 0x4949;
  if (t.getUint16(2, little) !== 42) return null;
  /** A whole-number tag from the directory at `ifd`. */
  const read = (ifd: number, tag: number): number | null => {
    const count = t.getUint16(ifd, little);
    for (let k = 0; k < count; k++) {
      const entry = ifd + 2 + k * 12;
      if (t.getUint16(entry, little) !== tag) continue;
      const type = t.getUint16(entry + 2, little);
      if (type === SHORT) return t.getUint16(entry + 8, little);
      if (type === LONG) return t.getUint32(entry + 8, little);
      return null;
    }
    return null;
  };
  const exif = read(t.getUint32(4, little), EXIF_IFD);
  return exif === null ? null : read(exif, FOCAL_35MM) || null;
}

/** Field of view across the longer side of the frame, in degrees. */
export function focalToFov(focal35mm: number): number {
  const fov = (2 * Math.atan(18 / focal35mm) * 180) / Math.PI;
  return Math.max(FOV_MIN, Math.min(FOV_MAX, fov));
}

/** Field of view of a photo file, or undefined when it does not say. */
export async function photoFov(file: Blob): Promise<number | undefined> {
  try {
    const focal = focalLength35(new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer()));
    return focal === null ? undefined : focalToFov(focal);
  } catch {
    return undefined; // a guess at the lens is not worth losing the photo over
  }
}

/** Field of view left after cropping the longer side from `before` to `after` pixels. */
export function cropFov(fov: number, before: number, after: number): number {
  return (2 * Math.atan((Math.tan((fov * Math.PI) / 360) * after) / before) * 180) / Math.PI;
}
