import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { foley } from './audio/foley.ts';
import { Calibrate } from './components/Calibrate.tsx';
import { HoleComplete } from './components/HoleComplete.tsx';
import { CourseInfo, Dock, InspectTip, LensSwitch, Score, Status, Toolbar } from './components/Hud.tsx';
import type { CourseChip } from './components/Hud.tsx';
import { ScanDialog } from './components/ScanDialog.tsx';
import { SettingsDialog } from './components/SettingsDialog.tsx';
import { demoPhoto, DEMOS, loadDemo } from './demos/index.ts';
import { deleteScan, listScans } from './game/library.ts';
import type { SavedScan } from './game/library.ts';
import { loadMap, loadPhoto, makeScan } from './game/scan.ts';
import type { Scan } from './game/scan.ts';
import { GameSession } from './game/session.ts';
import { loadSettings, saveSettings } from './game/settings.ts';
import { proxyStatus } from './perception/nanoBanana.ts';

const demoChips: CourseChip[] = DEMOS.map((d) => ({ id: d.id, name: d.name, thumb: demoPhoto(d.id), removable: false }));
const noop = () => () => {};

export function App() {
  const arena = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const inkRef = useRef<HTMLCanvasElement>(null);
  const cache = useRef(new Map<string, Scan>());
  const [session, setSession] = useState<GameSession | null>(null);
  const [scan, setScan] = useState<Scan | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [saved, setSaved] = useState<SavedScan[]>([]);
  const [thumbs, setThumbs] = useState<CourseChip[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [fatal, setFatal] = useState('');
  const [panel, setPanel] = useState<'scan' | 'settings' | null>(null);
  const [tune, setTune] = useState(false);
  const [dropped, setDropped] = useState<File | null>(null);
  const [muted, setMuted] = useState(foley.muted);
  const [settings, setSettings] = useState(loadSettings);
  const [proxy, setProxy] = useState({ available: false, hasKey: false });

  // ---- engine
  useEffect(() => {
    let s: GameSession;
    try {
      s = new GameSession(glRef.current!, inkRef.current!);
    } catch (e) {
      setFatal((e as Error).message);
      return;
    }
    if (import.meta.env.DEV) Object.assign(window, { photoputt: s });
    setSession(s);
    return () => {
      s.destroy();
      setSession(null);
    };
  }, []);

  const hud = useSyncExternalStore(session?.subscribe ?? noop, session?.getHud ?? (() => null));

  const open = useCallback(
    async (id: string, load: () => Promise<Scan>) => {
      setBusy(id);
      try {
        const s = cache.current.get(id) ?? (await load());
        cache.current.set(id, s);
        setScan(s);
      } catch (e) {
        setFatal(`That course could not be loaded. ${(e as Error).message}`);
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  useEffect(() => {
    void open(DEMOS[0].id, () => loadDemo(DEMOS[0].id));
    void listScans().then(setSaved);
    void proxyStatus().then(setProxy);
  }, [open]);

  useEffect(() => {
    if (session && scan) session.load(scan);
  }, [session, scan]);

  // ---- saved courses, as dock chips
  useEffect(() => {
    const chips = saved.map((s) => ({ id: s.id, name: s.name, thumb: URL.createObjectURL(s.photo), removable: true }));
    setThumbs(chips);
    return () => chips.forEach((c) => URL.revokeObjectURL(c.thumb));
  }, [saved]);

  const pick = (id: string) => {
    if (id === scan?.id) return;
    const own = saved.find((s) => s.id === id);
    void open(id, own ? () => restore(own) : () => loadDemo(id));
  };

  const remove = async (id: string) => {
    await deleteScan(id);
    cache.current.delete(id);
    setSaved(await listScans());
    pick(DEMOS[0].id);
  };

  // ---- fit the photo to the window
  const ratio = scan ? scan.photo.width / scan.photo.height : 1.5;
  useEffect(() => {
    const el = arena.current!;
    const fit = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      const k = Math.min(w / ratio, h);
      setSize({ w: Math.round(k * ratio), h: Math.round(k) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ratio]);

  useEffect(() => {
    if (session && size.w > 0) session.resize(size.w, size.h);
  }, [session, size]);

  // ---- drop or paste a photo anywhere
  useEffect(() => {
    const take = (f: File | undefined) => {
      if (!f?.type.startsWith('image/')) return;
      setDropped(f);
      setPanel('scan');
    };
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      take(e.dataTransfer?.files[0]);
    };
    const paste = (e: ClipboardEvent) => take(e.clipboardData?.files[0]);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
      window.removeEventListener('paste', paste);
    };
  }, []);

  useEffect(() => saveSettings(settings), [settings]);

  const toggleMute = useCallback(() => {
    foley.wake();
    foley.setMuted(!foley.muted);
    setMuted(foley.muted);
  }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select') || e.metaKey || e.ctrlKey) return;
      if (e.key === 'm' || e.key === 'M') toggleMute();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [toggleMute]);

  const startScan = () => {
    setDropped(null);
    setPanel('scan');
  };

  const playing = hud && session && scan;

  return (
    <main className="app" data-lens={hud?.lens} data-aiming={hud?.aiming || hud?.moving || undefined}>
      {scan && <img className="backdrop" src={scan.photoUrl} alt="" />}

      {/* both bars are always laid out, so the photo does not jump when the controls arrive */}
      <header className="bar topbar">
        {playing && (
          <>
            <CourseInfo hud={hud} />
            <Score hud={hud} />
            <Toolbar
              mode={hud.mode}
              muted={muted}
              tuneOpen={tune}
              onMode={(m) => session.setMode(m)}
              onShuffle={() => session.shuffle()}
              onTune={() => setTune((v) => !v)}
              onMute={toggleMute}
              onSettings={() => setPanel('settings')}
              onScan={startScan}
            />
          </>
        )}
      </header>

      <div className="table">
        <div className="arena" ref={arena}>
          <div className="stage" style={{ width: size.w, height: size.h }} data-ready={!!scan}>
            <canvas ref={glRef} className="gl" />
            <canvas ref={inkRef} className="ink" aria-label="Mini-golf course. Drag back from the ball to aim, or use the arrow keys and Space." tabIndex={0} />
            {hud && <InspectTip hud={hud} width={size.w} />}
          </div>
        </div>
        {playing && (
          <div className="hud">
            <div className="centre">
              <HoleComplete hud={hud} onNext={() => session.nextHole()} onReplay={() => session.restart()} onScan={startScan} />
            </div>
            {tune && <Calibrate tuning={hud.tuning} onChange={(t) => session.setTuning(t)} onClose={() => setTune(false)} />}
          </div>
        )}
      </div>

      <footer className="bar rail" data-mode={hud?.mode}>
        {playing && (
          <>
            <Dock
              courses={[...demoChips, ...thumbs]}
              active={scan.id}
              busy={busy}
              canUndo={hud.strokes > 0 && !hud.moving}
              onPick={pick}
              onRemove={(id) => void remove(id)}
              onUndo={() => session.undo()}
              onRestart={() => session.restart()}
            />
            <Status hud={hud} note={scan.source === 'heuristic' ? 'Local preview. Scan with Nano Banana 3 for real 3D.' : ''} onPlay={() => session.setMode('play')} />
            <LensSwitch lens={hud.lens} opacity={hud.lensOpacity} split={hud.split} onLens={(l) => session.setLens(l)} onOpacity={(v) => session.setLensOpacity(v)} onSplit={(v) => session.setSplit(v)} />
          </>
        )}
      </footer>

      {!scan && !fatal && <p className="loading" role="status">Setting the table</p>}
      {fatal && <p className="loading" role="alert">{fatal}</p>}

      {panel === 'settings' && <SettingsDialog settings={settings} serverKey={proxy.hasKey} onSave={setSettings} onClose={() => setPanel(null)} />}
      {panel === 'scan' && (
        <ScanDialog
          key={dropped ? dropped.name + dropped.lastModified : 'blank'}
          initial={dropped}
          settings={settings}
          proxy={proxy}
          onSettings={setSettings}
          onClose={() => setPanel(null)}
          onDone={(s) => {
            cache.current.set(s.id, s);
            setPanel(null);
            setScan(s);
            void listScans().then(setSaved);
          }}
        />
      )}
    </main>
  );
}

async function restore(s: SavedScan): Promise<Scan> {
  const [photo, depth, normals, materials] = await Promise.all([loadPhoto(s.photo), loadMap(s.depth), loadMap(s.normals), loadMap(s.materials, 'discrete')]);
  return makeScan({ id: s.id, name: s.name, source: s.source, photo, photoUrl: URL.createObjectURL(s.photo), maps: { depth, normals, materials }, items: s.items, fov: s.fov });
}
