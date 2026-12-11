/** The built-in course. Its photo and maps are pre-baked by `npm run bake`. */
import { loadMap, loadPhoto, makeScan } from '../game/scan.ts';
import type { Scan } from '../game/scan.ts';
import type { SceneItem } from '../perception/types.ts';

export interface DemoInfo {
  id: string;
  name: string;
  note: string;
  /** opening hole, hand-picked */
  seed: number;
}

export const DEMOS: DemoInfo[] = [
  { id: 'living-room', name: 'Cozy Living Room', note: 'Hardwood and kilim', seed: 1 },
];

export const demoPhoto = (id: string) => `${import.meta.env.BASE_URL}demos/${id}/photo.jpg`;

export async function loadDemo(id: string): Promise<Scan> {
  const demo = DEMOS.find((d) => d.id === id) ?? DEMOS[0];
  const at = (f: string) => `${import.meta.env.BASE_URL}demos/${demo.id}/${f}`;
  const [photo, depth, normals, materials, items] = await Promise.all([
    loadPhoto(at('photo.jpg')),
    loadMap(at('depth.png')),
    loadMap(at('normals.png')),
    loadMap(at('materials.png'), 'discrete'),
    fetch(at('objects.json')).then((r) => r.json() as Promise<SceneItem[]>),
  ]);
  return makeScan({ id: demo.id, name: demo.name, source: 'demo', photo, photoUrl: demoPhoto(demo.id), maps: { depth, normals, materials }, items, seed: demo.seed });
}
