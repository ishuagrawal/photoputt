import { useEffect, useRef, useState } from 'react';
import type { Hud as HudState, Lens, Mode } from '../game/session.ts';
import {
  CameraIcon, GearIcon, MoveIcon, MuteIcon, RestartIcon, ShuffleIcon, SoundIcon, SplitIcon, TrashIcon, TuneIcon, UndoIcon,
} from './icons.tsx';

/** One pip per stroke of par; extras run over in coral. */
export function Pips({ strokes, par }: { strokes: number; par: number }) {
  const n = Math.max(par, Math.min(strokes, par + 4));
  return (
    <span className="pips" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <i key={i} className={i < strokes ? (i < par ? 'on' : 'on over') : ''} />
      ))}
    </span>
  );
}

const relative = (n: number) => (n === 0 ? 'Even' : n > 0 ? `+${n}` : `−${-n}`);

/** Left end of the top bar: where you are, and what the ball is lying on. */
export function CourseInfo({ hud }: { hud: HudState }) {
  const { kind, label, feel } = hud.surface;
  return (
    <div className="course">
      <span className="course-name">{hud.scanName}</span>
      {label && (
        <span className="surface" data-kind={kind}>
          <i className="swatch" />
          <span className="surface-name">{label}</span>
          <span className="surface-feel">{feel}</span>
        </span>
      )}
    </div>
  );
}

/** Middle of the top bar, centred over the rail's message. */
export function Score({ hud }: { hud: HudState }) {
  const round = hud.scores.reduce((s, h) => s + h.strokes - h.par, 0);
  return (
    <section className="score" aria-label="Score">
      <span className="tally strokes">
        <span>Strokes</span> <b aria-live="polite">{hud.strokes}</b>
      </span>
      <span className="tally">
        <span>Hole</span> <b>{hud.hole}</b>
      </span>
      <span className="tally">
        <span>Par</span> <b>{hud.par}</b>
      </span>
      {hud.scores.length > 0 && (
        <span className="tally">
          <span>Round</span> <b>{relative(round)}</b>
        </span>
      )}
    </section>
  );
}

interface ToolbarProps {
  mode: Mode;
  muted: boolean;
  tuneOpen: boolean;
  onMode: (m: Mode) => void;
  onShuffle: () => void;
  onTune: () => void;
  onMute: () => void;
  onSettings: () => void;
  onScan: () => void;
}

/** Right end of the top bar: tools for this hole, then the table itself. */
export function Toolbar(p: ToolbarProps) {
  return (
    <div className="toolbar">
      <div className="tools">
        <button type="button" className="icon-btn" aria-pressed={p.mode === 'edit'} data-tip="Move tee and hole" aria-label="Move tee and hole" onClick={() => p.onMode(p.mode === 'edit' ? 'play' : 'edit')}>
          <MoveIcon />
        </button>
        <button type="button" className="icon-btn" data-tip="Shuffle hole" aria-label="Shuffle hole" onClick={p.onShuffle}>
          <ShuffleIcon />
        </button>
        <span className="rule" />
        <button type="button" className="icon-btn" aria-pressed={p.tuneOpen} data-tip="Calibrate" aria-label="Calibrate" onClick={p.onTune}>
          <TuneIcon />
        </button>
        <button type="button" className="icon-btn" data-tip={p.muted ? 'Turn sound on' : 'Mute'} aria-label={p.muted ? 'Turn sound on' : 'Mute'} onClick={p.onMute}>
          {p.muted ? <MuteIcon /> : <SoundIcon />}
        </button>
        <button type="button" className="icon-btn" data-tip="Settings" aria-label="Settings" onClick={p.onSettings}>
          <GearIcon />
        </button>
      </div>
      <button type="button" className="btn small new-photo" data-tip="New photo" aria-label="New photo" onClick={p.onScan}>
        <CameraIcon />
        <span>New photo</span>
      </button>
    </div>
  );
}

export interface CourseChip {
  id: string;
  name: string;
  thumb: string;
  removable: boolean;
}

/** Left end of the bottom rail: undo, restart, and the course picker. */
export function Dock({ courses, active, busy, canUndo, onPick, onRemove, onUndo, onRestart }: {
  courses: CourseChip[]; active: string; busy: string | null; canUndo: boolean;
  onPick: (id: string) => void; onRemove: (id: string) => void; onUndo: () => void; onRestart: () => void;
}) {
  const dock = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  // the strip scrolls, which would clip a tooltip inside it, so the dock holds the one for the chips
  const [tip, setTip] = useState<{ text: string; x: number } | null>(null);
  const showTip = (text: string, chip: HTMLElement) => {
    const c = chip.getBoundingClientRect();
    setTip({ text, x: c.left + c.width / 2 - dock.current!.getBoundingClientRect().left });
  };
  useEffect(() => {
    strip.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, courses.length]);

  return (
    <div className="dock" ref={dock}>
      <button type="button" className="icon-btn" data-tip="Undo putt" aria-label="Undo putt" disabled={!canUndo} onClick={onUndo}>
        <UndoIcon />
      </button>
      <button type="button" className="icon-btn" data-tip="Restart hole" aria-label="Restart hole" onClick={onRestart}>
        <RestartIcon />
      </button>
      <span className="rule" />
      <div className="chips" ref={strip} role="group" aria-label="Courses" onScroll={() => setTip(null)}>
        {courses.map((c) => (
          <span key={c.id} className="chip-wrap">
            <button
              type="button"
              className="chip"
              aria-pressed={c.id === active}
              aria-label={`Play ${c.name}`}
              data-busy={busy === c.id || undefined}
              onPointerEnter={(e) => showTip(c.name, e.currentTarget)}
              onPointerLeave={() => setTip(null)}
              onClick={() => onPick(c.id)}
            >
              <img src={c.thumb} alt="" draggable={false} />
            </button>
            {c.removable && c.id === active && (
              <button type="button" className="chip-x" aria-label={`Delete ${c.name}`} onClick={() => { setTip(null); onRemove(c.id); }}>
                <TrashIcon />
              </button>
            )}
          </span>
        ))}
      </div>
      {tip && <span className="tip" aria-hidden="true" style={{ left: tip.x }}>{tip.text}</span>}
    </div>
  );
}

/** Middle of the bottom rail: whatever the player needs to be told right now. */
export function Status({ hud, note, onPlay }: { hud: HudState; note: string; onPlay: () => void }) {
  const { toast } = hud;
  if (hud.mode === 'edit') {
    return (
      <div className="status" data-kind="edit">
        {toast ? <p key={toast.id} role="status">{toast.text}</p> : <p className="hint">Drag the tee or the hole</p>}
        <strong data-ok={hud.edit.ok}>{hud.edit.text}</strong>
        <button type="button" className="btn primary small" onClick={onPlay}>Play</button>
      </div>
    );
  }
  if (toast) return <div className="status" data-kind="toast"><p key={toast.id} role="status">{toast.text}</p></div>;
  if (!hud.everPutted && !hud.result) {
    const text = hud.aiming ? (hud.byKeys ? 'Space to putt. Esc to cancel.' : 'Let go to putt. Esc to cancel.') : 'Drag back from the ball, then let go';
    return <div className="status" data-kind="coach"><p>{text}</p></div>;
  }
  return <div className="status" data-kind="note">{note && <p>{note}</p>}</div>;
}

const LENSES: { id: Lens; label: string }[] = [
  { id: 'photo', label: 'Photo' },
  { id: 'depth', label: 'Depth' },
  { id: 'normals', label: 'Normals' },
  { id: 'physics', label: 'Physics' },
  { id: 'elevation', label: 'Elevation' },
];

/** Right end of the bottom rail: the perception lens, with its settings beside it while one is on. */
export function LensSwitch({ lens, opacity, split, onLens, onOpacity, onSplit }: {
  lens: Lens; opacity: number; split: boolean; onLens: (l: Lens) => void; onOpacity: (v: number) => void; onSplit: (v: boolean) => void;
}) {
  const at = LENSES.findIndex((l) => l.id === lens);
  return (
    <div className="lens">
      {lens !== 'photo' && (
        <div className="lens-extra">
          <label className="opacity">
            <span>Opacity</span>
            <input type="range" aria-label="Opacity" min={0.15} max={1} step={0.01} value={opacity} style={{ '--fill': (opacity - 0.15) / 0.85 } as React.CSSProperties} onChange={(e) => onOpacity(Number(e.target.value))} />
          </label>
          <button type="button" className="icon-btn" aria-pressed={split} data-tip="Split view" aria-label="Split view" onClick={() => onSplit(!split)}>
            <SplitIcon />
          </button>
        </div>
      )}
      <div className="segmented" role="group" aria-label="Perception lens" style={{ '--n': LENSES.length, '--at': at } as React.CSSProperties}>
        <i className="thumb" />
        {LENSES.map((l) => (
          <button key={l.id} type="button" aria-pressed={l.id === lens} onClick={() => onLens(l.id)}>
            {l.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function InspectTip({ hud, width }: { hud: HudState; width: number }) {
  const t = hud.inspect;
  if (!t || hud.lens === 'photo' || hud.aiming) return null;
  const flip = t.x > width - 250;
  return (
    <div className="inspect glass" style={{ transform: `translate(${t.x}px, ${t.y}px) translate(${flip ? 'calc(-100% - 18px)' : '18px'}, -50%)` }}>
      <strong>{t.label}</strong>
      <dl>
        <dt>Distance</dt>
        <dd>{t.depth.toFixed(2)} m</dd>
        <dt>Height</dt>
        <dd>{Math.abs(t.height) < 0.003 ? '0.0' : (t.height * 100).toFixed(1)} cm</dd>
        <dt>Angle</dt>
        <dd>{t.angle < 1.5 ? 0 : Math.round(t.angle)}&deg;</dd>
        {t.role !== 'Bumper' && t.role !== 'Out of bounds' && (
          <>
            <dt>Roll</dt>
            <dd>{t.surface}</dd>
          </>
        )}
        <dt>Bounce</dt>
        <dd>{Math.round(t.bounce * 100)}%</dd>
        <dt>Plays as</dt>
        <dd>{t.role}</dd>
      </dl>
    </div>
  );
}
