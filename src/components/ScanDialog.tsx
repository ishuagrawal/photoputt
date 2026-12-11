import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { foley } from '../audio/foley.ts';
import { canvasRaster, loadMap, loadPhoto, makeScan, paint } from '../game/scan.ts';
import type { Scan } from '../game/scan.ts';
import { saveScan } from '../game/library.ts';
import type { Settings } from '../game/settings.ts';
import { cropFov, photoFov } from '../perception/exif.ts';
import { heuristicMaps, materialsFromPhoto } from '../perception/heuristic.ts';
import type { PhotoAngle } from '../perception/heuristic.ts';
import { nearestAspect, parseItems, PerceptionError, runScan } from '../perception/nanoBanana.ts';
import { PASSES } from '../perception/prompts.ts';
import type { PassId } from '../perception/prompts.ts';
import type { MapSet, Raster, ScanSource, SceneItem } from '../perception/types.ts';
import { Dialog } from './Dialog.tsx';
import { CameraIcon, CheckIcon, UploadIcon } from './icons.tsx';
import { KeyField } from './SettingsDialog.tsx';

interface Props {
  initial: File | null;
  settings: Settings;
  proxy: { available: boolean; hasKey: boolean };
  onSettings: (s: Settings) => void;
  onDone: (scan: Scan) => void;
  onClose: () => void;
}

type Step = 'pick' | 'camera' | 'ready' | 'scanning';

const toBlob = (c: HTMLCanvasElement, type = 'image/jpeg', q = 0.92) =>
  new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read that photo.'))), type, q));

function rasterCanvas(r: Raster): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = r.width;
  c.height = r.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(r.data), r.width, r.height), 0, 0);
  return c;
}

/** Centre-crop to a ratio the model can return, so its maps line up pixel for pixel. */
function cropToAspect(src: HTMLCanvasElement): { photo: HTMLCanvasElement; aspect: string } {
  const [aspect, ratio] = nearestAspect(src.width, src.height);
  let w = src.width;
  let h = src.height;
  if (w / h > ratio) w = Math.round(h * ratio);
  else h = Math.round(w / ratio);
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  out.getContext('2d', { willReadFrequently: true })!.drawImage(src, (src.width - w) / 2, (src.height - h) / 2, w, h, 0, 0, w, h);
  return { photo: out, aspect };
}

const fileTitle = (f: File | null) => {
  const t = f?.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() ?? '';
  return !t || /^(img|dsc|image|photo|pxl|screenshot)?[\s\d]*$/i.test(t) ? 'My photo' : t.slice(0, 28);
};

export function ScanDialog({ initial, settings, proxy, onSettings, onDone, onClose }: Props) {
  const [tab, setTab] = useState<'photo' | 'maps'>('photo');
  const [step, setStep] = useState<Step>('pick');
  const [photo, setPhoto] = useState<HTMLCanvasElement | null>(null);
  const [photoUrl, setPhotoUrl] = useState('');
  const [fov, setFov] = useState<number>();
  const [title, setTitle] = useState('My photo');
  const [angle, setAngle] = useState<PhotoAngle>('top');
  const [error, setError] = useState<{ text: string; hint: string } | null>(null);
  const [done, setDone] = useState<Partial<Record<PassId, string>>>({});
  const [building, setBuilding] = useState(false);
  const [over, setOver] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const fail = useCallback((e: unknown) => {
    if ((e as Error).name === 'AbortError') return;
    setError(e instanceof PerceptionError ? { text: e.message, hint: e.hint } : { text: (e as Error).message || 'Something went wrong.', hint: '' });
  }, []);

  const takePhoto = useCallback(
    async (file: File | Blob, name: string) => {
      try {
        setError(null);
        const [c, lens] = await Promise.all([loadPhoto(file), photoFov(file)]);
        setPhoto(c);
        setFov(lens);
        setPhotoUrl(URL.createObjectURL(await toBlob(c)));
        setTitle(name);
        setTab('photo');
        setStep('ready');
      } catch (e) {
        fail(e);
      }
    },
    [fail],
  );

  useEffect(() => {
    if (initial) void takePhoto(initial, fileTitle(initial));
  }, [initial, takePhoto]);

  useEffect(() => () => abort.current?.abort(), []);

  const finish = async (pic: HTMLCanvasElement, maps: MapSet, source: ScanSource, name: string, items: SceneItem[], lens?: number) => {
    setBuilding(true);
    const id = crypto.randomUUID();
    const blob = await toBlob(pic);
    const scan = await makeScan({ id, name, source, photo: pic, photoUrl: URL.createObjectURL(blob), maps, items, fov: lens });
    const [depth, normals, materials] = await Promise.all([maps.depth, maps.normals, maps.materials].map((m) => toBlob(rasterCanvas(m), 'image/png')));
    await saveScan({ id, name, source, created: Date.now(), photo: blob, depth, normals, materials, items, fov: lens });
    onDone(scan);
  };

  const scanWithAI = async () => {
    if (!photo) return;
    setError(null);
    setDone({});
    setStep('scanning');
    abort.current = new AbortController();
    try {
      const { photo: pic, aspect } = cropToAspect(photo);
      const k = Math.min(1, 1536 / Math.max(pic.width, pic.height));
      const sent = paint(pic, Math.round(pic.width * k), Math.round(pic.height * k));
      setPhotoUrl(sent.toDataURL('image/jpeg', 0.9));
      const results = await runScan(
        sent.toDataURL('image/jpeg', 0.93),
        { apiKey: settings.apiKey, model: settings.model, imageSize: settings.imageSize, aspect, signal: abort.current.signal, useProxy: proxy.available },
        (r) => {
          foley.chime(PASSES.findIndex((p) => p.id === r.pass));
          setDone((d) => ({ ...d, [r.pass]: r.image }));
        },
      );
      const [depth, normals, materials] = await Promise.all([loadMap(results.depth.image), loadMap(results.normals.image), loadMap(results.materials.image, 'discrete')]);
      const { scene, items } = parseItems(results.materials.text);
      // let the last map finish its reveal
      await new Promise((r) => setTimeout(r, 1100));
      const lens = fov && cropFov(fov, Math.max(photo.width, photo.height), Math.max(pic.width, pic.height));
      await finish(pic, { depth, normals, materials }, 'nano-banana', scene || title, items, lens);
    } catch (e) {
      setBuilding(false);
      setStep('ready');
      fail(e);
    }
  };

  const quickPreview = async () => {
    if (!photo) return;
    setError(null);
    setBuilding(true);
    try {
      await new Promise((r) => setTimeout(r, 30));
      const small = canvasRaster(paint(photo, Math.min(640, photo.width), Math.round((Math.min(640, photo.width) * photo.height) / photo.width)));
      await finish(photo, heuristicMaps(small, angle, fov), 'heuristic', title, [], fov);
    } catch (e) {
      setBuilding(false);
      fail(e);
    }
  };

  const ready = settings.apiKey !== '' || proxy.hasKey;
  const scanning = step === 'scanning';

  return (
    <Dialog title={scanning ? 'Scanning your photo' : 'New course'} wide onClose={onClose} locked={scanning}>
      {error && (
        <div className="notice" role="alert">
          <strong>{error.text}</strong> {error.hint}
        </div>
      )}

      {!scanning && step !== 'ready' && (
        <div className="two-up tabs" role="group" aria-label="Source">
          <button type="button" aria-pressed={tab === 'photo'} onClick={() => setTab('photo')}>Photo</button>
          <button type="button" aria-pressed={tab === 'maps'} onClick={() => { setTab('maps'); setStep('pick'); }}>Import maps</button>
        </div>
      )}

      {tab === 'photo' && step === 'pick' && (
        <div
          className="drop"
          data-over={over}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setOver(false);
            const f = e.dataTransfer.files[0];
            if (f) void takePhoto(f, fileTitle(f));
          }}
        >
          <p className="drop-lead">Drop a photo of a desk, table or floor</p>
          <p className="drop-sub">Shots from above play best. Angled ones work too.</p>
          <div className="drop-actions">
            <button type="button" className="btn primary" onClick={() => picker.current?.click()}>
              <UploadIcon />
              Choose photo
            </button>
            <button type="button" className="btn" onClick={() => setStep('camera')}>
              <CameraIcon />
              Use camera
            </button>
          </div>
          <input
            ref={picker}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void takePhoto(f, fileTitle(f));
              e.target.value = '';
            }}
          />
        </div>
      )}

      {tab === 'photo' && step === 'camera' && (
        <Camera
          onShot={(b) => void takePhoto(b, 'My photo')}
          onBack={() => setStep('pick')}
          onError={(t) => { setError({ text: t, hint: '' }); setStep('pick'); }}
        />
      )}

      {tab === 'photo' && step === 'ready' && (
        <div className="ready">
          <div className="ready-photo">
            <img src={photoUrl} alt="Your photo" />
            <button type="button" className="btn small" onClick={() => { setStep('pick'); setError(null); }}>Change photo</button>
          </div>
          <div className="ready-side">
            <section className="choice">
              <h3>Nano Banana 3 scan</h3>
              <p>Reads true depth, surface angles and materials, so mugs bank and books become ramps. Takes about a minute.</p>
              {!ready && <KeyField value={settings.apiKey} serverKey={proxy.hasKey} onChange={(apiKey) => onSettings({ ...settings, apiKey })} />}
              <button type="button" className="btn primary block" disabled={!ready || building} onClick={() => void scanWithAI()}>
                Scan with Nano Banana 3
              </button>
            </section>
            <section className="choice quiet">
              <h3>Quick local preview (heuristic)</h3>
              <p>A rough guess from colour alone. No key needed, but no real 3D.</p>
              <div className="quick-row">
                <select aria-label="Camera angle" value={angle} onChange={(e) => setAngle(e.target.value as PhotoAngle)}>
                  <option value="top">Shot from above</option>
                  <option value="angled">Shot at an angle</option>
                </select>
                <button type="button" className="btn" disabled={building} onClick={() => void quickPreview()}>
                  {building ? 'Building' : 'Try it'}
                </button>
              </div>
            </section>
          </div>
        </div>
      )}

      {tab === 'maps' && !scanning && <ImportMaps onFinish={finish} onError={fail} busy={building} />}

      {scanning && (
        <Scanning
          photo={photoUrl}
          done={done}
          building={building}
          onCancel={() => { abort.current?.abort(); setStep('ready'); }}
        />
      )}
    </Dialog>
  );
}

function Scanning({ photo, done, building, onCancel }: { photo: string; done: Partial<Record<PassId, string>>; building: boolean; onCancel: () => void }) {
  const next = PASSES.find((p) => !done[p.id]);
  return (
    <div className="scanning">
      <div className="scan-photo" data-done={!next}>
        <img src={photo} alt="" />
        {PASSES.map((p) => done[p.id] && <img key={p.id} className="reveal" src={done[p.id]} alt="" />)}
        <i className="grid" />
        <i className="beam" />
      </div>
      <ul className="passes">
        {PASSES.map((p) => (
          <li key={p.id} data-done={!!done[p.id]}>
            <span className="pass-thumb">{done[p.id] ? <img src={done[p.id]} alt="" /> : <i />}</span>
            <span className="pass-text">
              <strong>{p.title}</strong>
              <small>{done[p.id] ? 'Done' : p.verb}</small>
            </span>
            {done[p.id] && <CheckIcon />}
          </li>
        ))}
      </ul>
      <div className="actions">
        <p className="scan-status" role="status">{building ? 'Building your course' : next ? `${next.verb}…` : 'Lining up the tee'}</p>
        <button type="button" className="btn" disabled={building} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function Camera({ onShot, onBack, onError }: { onShot: (b: Blob) => void; onBack: () => void; onError: (t: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  useEffect(() => {
    let stream: MediaStream | null = null;
    let gone = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1280 } } });
        if (gone) return stream.getTracks().forEach((t) => t.stop());
        if (video.current) {
          video.current.srcObject = stream;
          await video.current.play();
          setLive(true);
        }
      } catch {
        if (!gone) errorRef.current('The camera is not available. Allow access in your browser, or choose a photo instead.');
      }
    })();
    return () => {
      gone = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  return (
    <div className="camera">
      <video ref={video} playsInline muted />
      <div className="actions">
        <button type="button" className="btn" onClick={onBack}>Back</button>
        <button
          type="button"
          className="btn primary"
          disabled={!live}
          onClick={() => {
            const v = video.current!;
            void toBlob(paint(v, v.videoWidth, v.videoHeight)).then(onShot);
          }}
        >
          Take photo
        </button>
      </div>
    </div>
  );
}

const SLOTS = [
  { id: 'photo', label: 'Photo', note: 'The original' },
  { id: 'depth', label: 'Depth', note: 'Rainbow, black is near' },
  { id: 'normals', label: 'Normals', note: 'Camera space' },
  { id: 'materials', label: 'Physics', note: 'Optional' },
] as const;
type Slot = (typeof SLOTS)[number]['id'];

function ImportMaps({ onFinish, onError, busy }: { onFinish: (p: HTMLCanvasElement, m: MapSet, s: ScanSource, n: string, i: SceneItem[], lens?: number) => Promise<void>; onError: (e: unknown) => void; busy: boolean }) {
  const [files, setFiles] = useState<Partial<Record<Slot, File>>>({});
  const urls = useMemo(() => Object.fromEntries(Object.entries(files).map(([k, f]) => [k, URL.createObjectURL(f as File)])) as Partial<Record<Slot, string>>, [files]);
  useEffect(() => () => Object.values(urls).forEach((u) => u && URL.revokeObjectURL(u)), [urls]);
  const ok = files.photo && files.depth && files.normals;
  const go = async () => {
    try {
      const [photo, lens] = await Promise.all([loadPhoto(files.photo!), photoFov(files.photo!)]);
      const [depth, normals] = await Promise.all([loadMap(files.depth!), loadMap(files.normals!)]);
      const off = Math.abs(Math.log(depth.width / depth.height / (photo.width / photo.height)));
      if (off > 0.06) throw new Error('The depth map has a different shape from the photo. Both need the same framing.');
      const materials = files.materials ? await loadMap(files.materials, 'discrete') : materialsFromPhoto(canvasRaster(paint(photo, 640, Math.round((640 * photo.height) / photo.width))));
      await onFinish(photo, { depth, normals, materials }, 'import', fileTitle(files.photo!), [], lens);
    } catch (e) {
      onError(e);
    }
  };
  return (
    <div className="stack">
      <p className="lede">Already made maps in AI Studio? Drop them in with the photo they came from.</p>
      <div className="slots">
        {SLOTS.map((s) => (
          <label key={s.id} className="slot" data-full={!!files[s.id]}>
            {urls[s.id] ? <img src={urls[s.id]} alt="" /> : <UploadIcon />}
            <strong>{s.label}</strong>
            <small>{s.note}</small>
            <input
              type="file"
              accept="image/*"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) setFiles((v) => ({ ...v, [s.id]: f }));
              }}
            />
          </label>
        ))}
      </div>
      <div className="actions">
        <button type="button" className="btn primary" disabled={!ok || busy} onClick={() => void go()}>
          {busy ? 'Building' : 'Build course'}
        </button>
      </div>
    </div>
  );
}
