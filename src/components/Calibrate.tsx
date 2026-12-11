import { DEFAULT_TUNING, MAX_BALL_SIZE } from '../physics/tuning.ts';
import type { Preset, Tuning } from '../physics/tuning.ts';
import { CloseIcon } from './icons.tsx';

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  show: (v: number) => string;
  onChange: (v: number) => void;
}

function Slider({ label, value, min, max, step, show, onChange }: SliderProps) {
  return (
    <label className="slider">
      <span className="slider-head">
        <span>{label}</span>
        <output>{show(value)}</output>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} style={{ '--fill': (value - min) / (max - min) } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

const deg = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}°`;
const times = (v: number) => `${v.toFixed(2)}×`;

export function Calibrate({ tuning, onChange, onClose }: { tuning: Tuning; onChange: (t: Tuning) => void; onClose: () => void }) {
  const put = (patch: Partial<Tuning>) => onChange({ ...tuning, ...patch });
  return (
    <aside className="drawer glass" data-panel aria-label="Calibrate">
      <header className="dialog-head">
        <h2>Calibrate</h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </header>
      <div className="two-up" role="group" aria-label="Physics feel">
        {(['realistic', 'arcade'] as Preset[]).map((p) => (
          <button key={p} type="button" aria-pressed={tuning.preset === p} onClick={() => put({ preset: p })}>
            {p === 'realistic' ? 'Realistic' : 'Arcade'}
          </button>
        ))}
      </div>
      <Slider label="Tilt left and right" value={tuning.tiltX} min={-5} max={5} step={0.1} show={deg} onChange={(tiltX) => put({ tiltX })} />
      <Slider label="Tilt near and far" value={tuning.tiltY} min={-5} max={5} step={0.1} show={deg} onChange={(tiltY) => put({ tiltY })} />
      <Slider label="Bump strength" value={tuning.bump} min={0} max={2} step={0.05} show={times} onChange={(bump) => put({ bump })} />
      <Slider label="Wall height" value={tuning.wall} min={0.4} max={2.5} step={0.05} show={times} onChange={(wall) => put({ wall })} />
      <Slider label="Ball size" value={tuning.ballSize} min={0.6} max={MAX_BALL_SIZE} step={0.05} show={times} onChange={(ballSize) => put({ ballSize })} />
      <button type="button" className="btn" disabled={JSON.stringify(tuning) === JSON.stringify(DEFAULT_TUNING)} onClick={() => onChange(DEFAULT_TUNING)}>
        Reset
      </button>
    </aside>
  );
}
