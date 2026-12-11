/**
 * Output contracts for Nano Banana 3's promptable visual perception.
 * Each pass asks one image model for a different pixel-aligned RGB map.
 */
import { depthAnchors } from './depth.ts';

export type PassId = 'depth' | 'normals' | 'materials';

export const PASSES: { id: PassId; title: string; verb: string }[] = [
  { id: 'depth', title: 'Metric depth', verb: 'Measuring distance' },
  { id: 'normals', title: 'Surface normals', verb: 'Reading surface angles' },
  { id: 'materials', title: 'Physics materials', verb: 'Feeling out materials' },
];

const ALIGN =
  'The output must be a lossless PNG aligned 1:1 with every pixel of the input photo: identical framing, aspect ratio and object outlines, with no crop, shift, zoom, border, legend, text or watermark.';

export function buildPrompt(pass: PassId): string {
  switch (pass) {
    case 'depth':
      return [
        `Produce a metric depth map of this image using a continuous rainbow gradient: ${depthAnchors()}.`,
        'Encode, in meters, the perpendicular distance from the camera plane to the nearest solid surface at each pixel, measured along the optical axis (planar z-depth), not the radial straight-line distance from the lens: a flat desk photographed from directly above must be one uniform colour from the centre to every corner.',
        'Interpolate colour smoothly along the straight RGB line between neighbouring anchors.',
        'This is a close-range tabletop or room scene, so estimate true distances carefully: a flat desk or floor must read as one smooth planar gradient, and every object resting on it must be slightly nearer than the surface behind it, with crisp silhouettes.',
        'Blend depth smoothly without any original colours, textures, reflections or shadows.',
        'For transparent surfaces like glass, treat the glass as opaque and predict the depth of the glass surface itself, ignoring what is behind it.',
        ALIGN,
      ].join(' ');
    case 'normals':
      return [
        'Generate a camera-space 3D surface normal map aligned 1:1 with every pixel of this image (+x right, +y up, +z toward viewer; R = (1 - nx)/2 * 255, G = (1 + ny)/2 * 255, B = (1 + nz)/2 * 255):',
        'camera-facing (+Z) is light blue (128,128,255), left-facing (-X) is pinkish red (255,128,128), right-facing (+X) is cyan (0,128,128), upward-facing (+Y) is green (128,255,128), downward-facing (-Y) is purple (128,0,128), tilted up+camera is pale cyan (128,218,218), tilted left+camera is orchid pink (218,128,218), and tilted right+camera is medium blue (37,128,218),',
        'blending smoothly across curves while stripping away all lighting, shadows, printed graphics and textures.',
        'The main tabletop or floor must be one single uniform colour. Resolve the curved sides of cups, bottles and round objects, the tilted tops of keyboards and books, and the vertical edges of every object precisely.',
        'Treat glass and screens as opaque solid surfaces.',
        ALIGN,
      ].join(' ');
    case 'materials':
      return [
        'Generate a physics material map of this image for a mini-golf simulation, where a small ball will roll across the main tabletop or floor. Paint every object and surface as a flat, solid RGB colour with crisp edges and no shading, gradients, lighting or texture. The three channels are independent measurements:',
        'RED = surface rolling friction: 20 for slick glass, polished metal or glossy tile; 90 for matte wood or laminate; 165 for paper, matte rubber or plastic mat; 220 for cloth, fabric, carpet or felt.',
        'GREEN = bounciness when hit: 30 for soft fabric, pillows, paper or cables; 110 for wood, books, cardboard or matte plastic; 185 for ceramic, glass, metal or hard plastic; 240 for rubber, silicone or springy elastic.',
        'BLUE = structural role: 20 for the primary flat playable surface and anything thin lying flat on it (mats, phones, paper, rugs); 85 for low inclines a ball could roll up (keyboards, sloped books, wedges, ramps); 155 for solid obstacles and vertical walls (mugs, bottles, monitors, boxes, plants); 210 for soft traps (cables, crumpled cloth); 250 for anything off the playing surface (the floor beyond a desk edge, background walls, empty space).',
        'For example a bare wooden desk is (90,110,20), a ceramic mug on it is (60,185,155), a cloth mousepad is (220,30,20), and a phone screen is (20,185,20).',
        ALIGN,
        'After the image, also reply with one line of minified JSON and nothing else: {"scene":"<3-5 word name>","objects":[{"label":"<short name>","material":"<material>","box_2d":[ymin,xmin,ymax,xmax]}]} with box coordinates normalised to 0-1000, listing up to 12 main objects and surfaces.',
      ].join(' ');
  }
}
