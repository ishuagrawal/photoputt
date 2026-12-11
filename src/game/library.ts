/** Scanned photos, kept in IndexedDB so a paid scan is never lost to a refresh. */
import type { ScanSource, SceneItem } from '../perception/types.ts';

export interface SavedScan {
  id: string;
  name: string;
  source: ScanSource;
  created: number;
  photo: Blob;
  depth: Blob;
  normals: Blob;
  materials: Blob;
  items: SceneItem[];
  /** degrees across the photo's longer side, when the photo said */
  fov?: number;
}

const DB = 'photoputt';
const STORE = 'scans';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function run<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = op(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function listScans(): Promise<SavedScan[]> {
  try {
    const all = await run<SavedScan[]>('readonly', (s) => s.getAll() as IDBRequest<SavedScan[]>);
    return all.sort((a, b) => b.created - a.created);
  } catch {
    return [];
  }
}

export async function saveScan(scan: SavedScan): Promise<boolean> {
  try {
    await run('readwrite', (s) => s.put(scan));
    return true;
  } catch {
    return false;
  }
}

export async function deleteScan(id: string): Promise<void> {
  try {
    await run('readwrite', (s) => s.delete(id));
  } catch {
    /* already gone */
  }
}
