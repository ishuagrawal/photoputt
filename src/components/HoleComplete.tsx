import type { Hud } from '../game/session.ts';
import { Pips } from './Hud.tsx';

export function HoleComplete({ hud, onNext, onReplay, onScan }: { hud: Hud; onNext: () => void; onReplay: () => void; onScan: () => void }) {
  const r = hud.result;
  if (!r) return null;
  const holes = [...hud.scores, { strokes: r.strokes, par: r.par }];
  const total = holes.reduce((s, h) => s + h.strokes - h.par, 0);
  return (
    <section className="complete glass" aria-label="Hole complete" data-good={r.strokes <= r.par}>
      <h2>{r.title}</h2>
      <p className="complete-line">
        {r.strokes} {r.strokes === 1 ? 'stroke' : 'strokes'} on a par {r.par}
        {hud.penalty > 0 && `, ${hud.penalty} in penalties`}
      </p>
      <Pips strokes={r.strokes} par={r.par} />
      {holes.length > 1 && (
        <ol className="card-holes" aria-label={`Round total ${total === 0 ? 'even par' : total > 0 ? `${total} over` : `${-total} under`}`}>
          {holes.slice(-9).map((h, i) => {
            const d = h.strokes - h.par;
            return (
              <li key={i} data-rel={d < 0 ? 'under' : d > 0 ? 'over' : 'par'}>
                {h.strokes}
              </li>
            );
          })}
          <li className="total">{total === 0 ? 'E' : total > 0 ? `+${total}` : `−${-total}`}</li>
        </ol>
      )}
      <div className="complete-actions">
        <button type="button" className="btn primary" autoFocus onClick={onNext}>
          Next hole
        </button>
        <button type="button" className="btn" onClick={onReplay}>
          Replay
        </button>
        <button type="button" className="btn" onClick={onScan}>
          New photo
        </button>
      </div>
    </section>
  );
}
