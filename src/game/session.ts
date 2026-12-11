/** The running game: input, simulation, drawing and score, with a small store for the HUD. */
import { foley } from '../audio/foley.ts';
import { impactKind, Role, ROLE_NAMES, surfaceKind } from '../perception/materials.ts';
import type { MaterialKind } from '../perception/materials.ts';
import type { Raster } from '../perception/types.ts';
import { cellAt, sample } from '../physics/course.ts';
import { advance, ballRadius, CUP_DEPTH, cupRadius, newBall, predict } from '../physics/engine.ts';
import type { Ball, Preview, SimEvent, World } from '../physics/engine.ts';
import { checkLayout, placeHole } from '../physics/placement.ts';
import type { Hole, LayoutCheck, Spot } from '../physics/placement.ts';
import { DEFAULT_TUNING, MAX_SPEED } from '../physics/tuning.ts';
import type { Tuning } from '../physics/tuning.ts';
import { elevationMap } from '../rendering/elevation.ts';
import {
  drawAim, drawFlag, drawGhost, drawHandle, drawReady, drawRoute, drawSplit, drawTee, drawTrail, Effects, INK, toScreen,
} from '../rendering/overlay.ts';
import type { TrailPoint, View } from '../rendering/overlay.ts';
import { Stage } from '../rendering/stage.ts';
import type { Scan } from './scan.ts';

export type Lens = 'photo' | 'depth' | 'normals' | 'physics' | 'elevation';
export type Mode = 'play' | 'edit';

export interface Result {
  strokes: number;
  par: number;
  title: string;
}

export interface Inspect {
  x: number;
  y: number;
  label: string;
  depth: number;
  height: number;
  angle: number;
  surface: string;
  friction: number;
  bounce: number;
  role: string;
}

export interface Hud {
  scanId: string;
  scanName: string;
  hole: number;
  par: number;
  strokes: number;
  penalty: number;
  mode: Mode;
  aiming: boolean;
  /** the current aim came from the keyboard */
  byKeys: boolean;
  moving: boolean;
  /** ball surface badge */
  surface: { label: string; feel: string; kind: MaterialKind };
  edit: { ok: boolean; text: string };
  lens: Lens;
  lensOpacity: number;
  split: boolean;
  inspect: Inspect | null;
  result: Result | null;
  scores: { strokes: number; par: number }[];
  toast: { text: string; id: number } | null;
  everPutted: boolean;
  tuning: Tuning;
}

const INITIAL: Hud = {
  scanId: '', scanName: '', hole: 1, par: 2, strokes: 0, penalty: 0, mode: 'play', aiming: false, byKeys: false, moving: false,
  surface: { label: '', feel: '', kind: 'wood' }, edit: { ok: true, text: '' }, lens: 'photo', lensOpacity: 0.88, split: false,
  inspect: null, result: null, scores: [], toast: null, everPutted: false, tuning: DEFAULT_TUNING,
};

const SLICE = 1 / 120;
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function scoreTitle(strokes: number, par: number): string {
  if (strokes === 1) return 'Hole in one';
  const d = strokes - par;
  if (d <= -2) return 'Eagle';
  if (d === -1) return 'Birdie';
  if (d === 0) return 'Par';
  if (d === 1) return 'Bogey';
  if (d === 2) return 'Double bogey';
  return `${d} over par`;
}

type Drag =
  | { kind: 'aim'; id: number; sx: number; sy: number; px: number; py: number }
  | { kind: 'tee' | 'cup'; id: number; dx: number; dy: number; safe: Spot; wasOk: boolean; fresh: boolean }
  | { kind: 'split'; id: number };

export class GameSession {
  private hud: Hud = INITIAL;
  private listeners = new Set<() => void>();
  private stage: Stage;
  private ctx: CanvasRenderingContext2D;
  private overlay: HTMLCanvasElement;
  private scan: Scan | null = null;
  private world: World | null = null;
  private hole: Hole | null = null;
  private dealt: Hole[] = [];
  private seed = 1;
  private ball: Ball | null = null;
  private prev = { x: 0, y: 0, z: 0 };
  private spin = IDENTITY.slice();
  private lies: { x: number; y: number; strokes: number }[] = [];
  private trail: TrailPoint[] = [];
  private fx = new Effects();
  private drag: Drag | null = null;
  private keyAim: { angle: number; power: number } | null = null;
  private preview: Preview | null = null;
  private previewKey = '';
  private splitAt = 0.5;
  private ghost = 0;
  private flagNear = 0;
  private ballAlpha = 0;
  private lensMix = 0;
  private lensMaps = new Map<Lens, Raster>();
  private dirty = true;
  private raf = 0;
  private last = 0;
  private acc = 0;
  private time = 0;
  private size = { w: 1, h: 1, dpr: 1 };
  private toastId = 0;
  private badgeClock = 0;
  private routeCheck: LayoutCheck | null = null;
  private celebrate = 0;
  private abort = new AbortController();

  constructor(canvas: HTMLCanvasElement, overlay: HTMLCanvasElement) {
    this.stage = new Stage(canvas);
    this.overlay = overlay;
    this.ctx = overlay.getContext('2d')!;
    const { signal } = this.abort;
    overlay.addEventListener('pointerdown', this.onDown, { signal });
    overlay.addEventListener('pointermove', this.onMove, { signal });
    overlay.addEventListener('pointerup', this.onUp, { signal });
    overlay.addEventListener('pointercancel', () => this.cancelDrag(), { signal });
    overlay.addEventListener('pointerleave', () => {
      this.set({ inspect: null });
    }, { signal });
    overlay.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.cancelDrag();
    }, { signal });
    window.addEventListener('keydown', this.onKey, { signal });
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.abort.abort();
    foley.rolling(0, 0, false);
  }

  // ---- store

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getHud = () => this.hud;

  private set(patch: Partial<Hud>) {
    let changed = false;
    for (const k of Object.keys(patch) as (keyof Hud)[]) {
      if (!Object.is(this.hud[k], patch[k])) changed = true;
    }
    if (!changed) return;
    this.hud = { ...this.hud, ...patch };
    this.listeners.forEach((f) => f());
  }

  private toast(text: string) {
    const id = ++this.toastId;
    this.set({ toast: { text, id } });
    setTimeout(() => {
      if (this.hud.toast?.id === id) this.set({ toast: null });
    }, 2200);
  }

  // ---- course lifecycle

  resize(w: number, h: number) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.size = { w, h, dpr };
    this.stage.resize(w, h, dpr);
    this.overlay.width = Math.round(w * dpr);
    this.overlay.height = Math.round(h * dpr);
    this.dirty = true;
  }

  load(scan: Scan): boolean {
    this.scan = scan;
    this.stage.setScene({ photo: scan.photo, geo: scan.geo, frame: scan.course.frame, light: scan.light.dir });
    this.lensMaps.clear();
    this.lensMaps.set('depth', scan.maps.depth);
    this.lensMaps.set('normals', scan.maps.normals);
    this.lensMaps.set('physics', scan.maps.materials);
    this.world = { course: scan.course, tuning: this.hud.tuning, cup: null };
    this.dealt = [];
    this.seed = scan.seed;
    this.fx.clear();
    this.set({ scanId: scan.id, scanName: scan.name, hole: 1, scores: [], mode: 'play', inspect: null, lens: 'photo', surface: INITIAL.surface });
    this.lensMix = 0;
    this.dirty = true;
    return this.deal();
  }

  /** Lay out a fresh tee and cup on the current photo. */
  private deal(): boolean {
    if (!this.world) return false;
    let hole: Hole | null = null;
    for (let k = 0; k < 6 && !hole; k++) hole = placeHole(this.world.course, this.seed + k * 31, this.dealt);
    this.seed++;
    if (!hole) {
      // nothing legal found: hand the player a starting guess to drag into place
      const { w, h } = this.size;
      const tee = this.spotAt(w * 0.4, h * 0.65) ?? { x: 0, y: 0 };
      const cup = this.spotAt(w * 0.6, h * 0.4) ?? { x: 0.1, y: 0.1 };
      this.hole = { tee, cup, par: 2, route: [] };
      this.start();
      this.set({ mode: 'edit', edit: { ok: false, text: 'Needs a clear path' } });
      this.routeCheck = checkLayout(this.world.course, tee, cup);
      this.toast('This photo is crowded. Drag the tee and hole into place.');
      return false;
    }
    this.dealt.push(hole);
    this.hole = hole;
    this.start();
    return true;
  }

  private start() {
    if (!this.world || !this.hole) return;
    this.world.cup = this.hole.cup;
    this.ball = newBall(this.world.course, this.hole.tee.x, this.hole.tee.y);
    this.ball.z *= this.world.tuning.bump;
    this.prev = { x: this.ball.x, y: this.ball.y, z: this.ball.z };
    this.spin = IDENTITY.slice();
    this.lies = [];
    this.trail = [];
    this.drag = null;
    this.keyAim = null;
    this.ballAlpha = 0;
    this.celebrate = 0;
    this.dirty = true;
    this.routeCheck = null;
    this.set({ strokes: 0, penalty: 0, par: this.hole.par, result: null, moving: false, aiming: false });
    this.badge();
  }

  shuffle() {
    this.setMode('play');
    this.deal();
    foley.tap();
  }

  nextHole() {
    if (this.hud.result) this.set({ scores: [...this.hud.scores, { strokes: this.hud.result.strokes, par: this.hud.result.par }] });
    this.set({ hole: this.hud.hole + 1 });
    this.deal();
  }

  restart() {
    this.start();
  }

  /** Take back the last putt. */
  undo() {
    const lie = this.lies.pop();
    if (!lie || !this.world || !this.ball) return;
    this.ball = newBall(this.world.course, lie.x, lie.y);
    this.ball.z *= this.world.tuning.bump;
    this.prev = { x: lie.x, y: lie.y, z: this.ball.z };
    this.trail = [];
    this.ballAlpha = 0;
    this.dirty = true;
    this.set({ strokes: lie.strokes, moving: false, result: null });
    this.badge();
  }

  setMode(mode: Mode) {
    if (mode === this.hud.mode) return;
    this.drag = null;
    this.keyAim = null;
    if (mode === 'edit' && this.hole && this.world) {
      this.start();
      this.routeCheck = checkLayout(this.world.course, this.hole.tee, this.hole.cup);
      this.set({ edit: { ok: true, text: `Par ${this.hole.par}` } });
    }
    this.set({ mode, aiming: false });
    this.dirty = true;
  }

  setTuning(t: Tuning) {
    if (this.world) this.world.tuning = t;
    if (this.ball && this.world && this.ball.phase === 'rest') {
      this.ball.z = sample(this.world.course, this.world.course.ground, this.ball.x, this.ball.y) * t.bump;
      this.prev.z = this.ball.z;
    }
    this.previewKey = '';
    this.dirty = true;
    this.set({ tuning: t });
  }

  setLens(lens: Lens) {
    if (lens !== 'photo' && this.scan) {
      if (lens === 'elevation' && !this.lensMaps.has('elevation')) this.lensMaps.set('elevation', elevationMap(this.scan.course));
      this.stage.setLensMap(this.lensMaps.get(lens) ?? null);
    }
    this.dirty = true;
    this.set({ lens, inspect: lens === 'photo' ? null : this.hud.inspect });
  }

  setLensOpacity(v: number) {
    this.dirty = true;
    this.set({ lensOpacity: v });
  }

  setSplit(on: boolean) {
    this.dirty = true;
    this.splitAt = 0.5;
    this.set({ split: on });
  }

  // ---- aiming

  private maxPull() {
    return Math.max(110, Math.min(250, Math.min(this.size.w, this.size.h) * 0.36));
  }

  /** Screen pull (pixels, from ball) -> launch velocity on the table. */
  private launch(px: number, py: number): { vx: number; vy: number; power: number } | null {
    const { ball, world } = this;
    if (!ball || !world) return null;
    const len = Math.hypot(px, py);
    if (len < 12) return null;
    const power = Math.min(1, (len - 8) / (this.maxPull() - 8));
    const j = world.course.frame.jacobian(ball.x, ball.y, ball.z);
    const det = j.ux * j.vy - j.uy * j.vx;
    if (Math.abs(det) < 1e-9) return null;
    let dx = -(j.vy * px - j.uy * py) / det;
    let dy = -(-j.vx * px + j.ux * py) / det;
    const l = Math.hypot(dx, dy) || 1;
    dx /= l;
    dy /= l;
    const speed = MAX_SPEED * (0.05 + 0.95 * Math.pow(power, 1.35));
    return { vx: dx * speed, vy: dy * speed, power };
  }

  private pullVector(): { x: number; y: number } | null {
    if (this.drag?.kind === 'aim') {
      const { px, py, sx, sy } = this.drag;
      return { x: px - sx, y: py - sy };
    }
    if (this.keyAim) {
      const len = 8 + this.keyAim.power * (this.maxPull() - 8);
      return { x: -Math.cos(this.keyAim.angle) * len, y: -Math.sin(this.keyAim.angle) * len };
    }
    return null;
  }

  private putt(px: number, py: number) {
    const shot = this.launch(px, py);
    const { ball } = this;
    if (!shot || !ball || ball.phase !== 'rest') return;
    this.lies.push({ x: ball.x, y: ball.y, strokes: this.hud.strokes });
    Object.assign(ball, { vx: shot.vx, vy: shot.vy, vz: 0, spin: 0, phase: 'rolling', clock: 0, still: 0, drop: 0, dropV: 0, airborne: false });
    this.acc = 0;
    this.trail = [];
    foley.putt(shot.power);
    this.fx.ripple(ball.x, ball.y, ball.z, ballRadius(this.hud.tuning) * 3.2, INK.chalk, 0.4, 2);
    this.set({ strokes: this.hud.strokes + 1, moving: true, everPutted: true });
  }

  private canAim() {
    return this.hud.mode === 'play' && this.ball?.phase === 'rest' && !this.hud.result;
  }

  private cancelDrag() {
    const d = this.drag;
    this.drag = null;
    this.keyAim = null;
    this.previewKey = '';
    if (d && (d.kind === 'tee' || d.kind === 'cup') && this.hole) {
      this.hole[d.kind] = d.safe;
      this.commitLayout(checkLayout(this.world!.course, this.hole.tee, this.hole.cup));
    }
    this.dirty = true;
    this.set({ aiming: false });
  }

  // ---- input

  private local(e: PointerEvent) {
    const r = this.overlay.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private view(): View | null {
    return this.world ? { ctx: this.ctx, frame: this.world.course.frame, width: this.size.w, height: this.size.h } : null;
  }

  private groundAt(x: number, y: number): number {
    const c = this.world!.course;
    return sample(c, c.ground, x, y) * this.hud.tuning.bump;
  }

  /** Photo position -> spot on the table, following raised surfaces. */
  private spotAt(sx: number, sy: number): Spot | null {
    const c = this.world!.course;
    const u = (sx / this.size.w) * c.frame.cam.width;
    const v = (sy / this.size.h) * c.frame.cam.height;
    let h = 0;
    let hit = c.frame.unproject(u, v, h);
    for (let k = 0; k < 4 && hit; k++) {
      h = this.groundAt(hit.x, hit.y);
      hit = c.frame.unproject(u, v, h);
    }
    return hit && { x: hit.x, y: hit.y };
  }

  private near(p: { x: number; y: number }, s: Spot, radius: number): boolean {
    const q = toScreen(this.view()!, s.x, s.y, this.groundAt(s.x, s.y));
    return Math.hypot(p.x - q.x, p.y - q.y) < Math.max(radius, ballRadius(this.hud.tuning) * 3 * q.k);
  }

  private hover(p: { x: number; y: number }): 'split' | 'tee' | 'cup' | null {
    if (!this.hole || !this.world) return null;
    if (this.hud.lens !== 'photo' && this.hud.split && Math.abs(p.x - this.splitAt * this.size.w) < 16) return 'split';
    if (this.hud.mode === 'edit') {
      if (this.near(p, this.hole.cup, 26)) return 'cup';
      if (this.near(p, this.hole.tee, 26)) return 'tee';
      return null;
    }
    if (this.hud.strokes === 0 && this.ball?.phase === 'rest' && !this.hud.result && this.near(p, this.hole.cup, 16)) return 'cup';
    return null;
  }

  private onDown = (e: PointerEvent) => {
    foley.wake();
    if (this.drag) {
      // a second finger or the right button cancels the shot
      this.cancelDrag();
      return;
    }
    if (e.button !== 0 || !this.world || !this.hole) return;
    const p = this.local(e);
    const over = this.hover(p);
    this.overlay.setPointerCapture(e.pointerId);
    if (over === 'split') this.drag = { kind: 'split', id: e.pointerId };
    else if (over) {
      const s = this.hole[over];
      const q = toScreen(this.view()!, s.x, s.y, this.groundAt(s.x, s.y));
      this.drag = { kind: over, id: e.pointerId, dx: q.x - p.x, dy: q.y - p.y, safe: { ...s }, wasOk: true, fresh: false };
      this.routeCheck = checkLayout(this.world.course, this.hole.tee, this.hole.cup);
      this.drag.wasOk = this.routeCheck.reachable;
    } else if (this.canAim()) {
      this.keyAim = null;
      this.drag = { kind: 'aim', id: e.pointerId, sx: p.x, sy: p.y, px: p.x, py: p.y };
      this.set({ aiming: true, byKeys: false });
    }
  };

  private onMove = (e: PointerEvent) => {
    const p = this.local(e);
    const d = this.drag;
    if (!d) {
      const over = this.hover(p);
      this.overlay.style.cursor = over === 'split' ? 'ew-resize' : over ? 'grab' : this.canAim() ? 'crosshair' : 'default';
      this.inspectAt(p);
      return;
    }
    if (e.pointerId !== d.id) return;
    if (d.kind === 'aim') {
      d.px = p.x;
      d.py = p.y;
      this.overlay.style.cursor = 'grabbing';
    } else if (d.kind === 'split') {
      this.splitAt = Math.max(0.02, Math.min(0.98, p.x / this.size.w));
      this.dirty = true;
    } else {
      this.overlay.style.cursor = 'grabbing';
      const s = this.spotAt(p.x + d.dx, p.y + d.dy);
      if (s && this.hole) {
        this.hole[d.kind] = s;
        d.fresh = true;
        if (d.kind === 'cup') this.world!.cup = s;
        this.dirty = true;
      }
    }
  };

  private onUp = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    this.drag = null;
    this.overlay.style.cursor = '';
    if (d.kind === 'aim') {
      this.set({ aiming: false });
      this.putt(d.px - d.sx, d.py - d.sy);
    } else if (d.kind !== 'split' && this.hole && this.world) {
      let check = checkLayout(this.world.course, this.hole.tee, this.hole.cup);
      if (!check.reachable && d.wasOk) {
        const why = check.tee.reason || check.cup.reason;
        this.hole[d.kind] = d.safe;
        check = checkLayout(this.world.course, this.hole.tee, this.hole.cup);
        if (why) this.toast(`${why}. Put back.`);
      }
      this.commitLayout(check);
      foley.tap();
    }
  };

  private commitLayout(check: LayoutCheck) {
    if (!this.hole) return;
    this.hole.par = check.par;
    this.hole.route = check.route;
    const keep = this.hud.mode;
    this.start();
    this.ballAlpha = 1;
    this.routeCheck = keep === 'edit' ? check : null;
    this.set({ edit: check.reachable ? { ok: true, text: `Par ${check.par}` } : { ok: false, text: check.tee.reason || check.cup.reason } });
  }

  private onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t?.closest('input, textarea, select, [role="dialog"], [data-panel]') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape') {
      if (this.drag || this.keyAim) this.cancelDrag();
      else if (this.hud.mode === 'edit') this.setMode('play');
      else if (this.hud.lens !== 'photo') this.setLens('photo');
      return;
    }
    if (e.key === 'r' || e.key === 'R') return this.restart();
    if (e.key === 'z' || e.key === 'Z') return this.undo();
    if (e.key === 'n' || e.key === 'N') return this.hud.result ? this.nextHole() : this.shuffle();
    const lens = ({ '1': 'photo', '2': 'depth', '3': 'normals', '4': 'physics', '5': 'elevation' } as Record<string, Lens>)[e.key];
    if (lens) return this.setLens(lens);
    const arrows = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
    if (arrows.includes(e.key) && this.canAim() && this.hole) {
      e.preventDefault();
      if (!this.keyAim) {
        // take focus off whichever button was last clicked, so Space putts instead of pressing it
        this.overlay.focus({ preventScroll: true });
        const v = this.view()!;
        const a = toScreen(v, this.ball!.x, this.ball!.y, this.ball!.z);
        const b = toScreen(v, this.hole.cup.x, this.hole.cup.y, this.groundAt(this.hole.cup.x, this.hole.cup.y));
        this.keyAim = { angle: Math.atan2(b.y - a.y, b.x - a.x), power: 0.45 };
      } else {
        const fine = e.shiftKey ? 0.25 : 1;
        if (e.key === 'ArrowLeft') this.keyAim.angle -= 0.035 * fine;
        if (e.key === 'ArrowRight') this.keyAim.angle += 0.035 * fine;
        if (e.key === 'ArrowUp') this.keyAim.power = Math.min(1, this.keyAim.power + 0.04 * fine);
        if (e.key === 'ArrowDown') this.keyAim.power = Math.max(0.05, this.keyAim.power - 0.04 * fine);
      }
      this.set({ aiming: true, byKeys: true });
    }
    if ((e.key === ' ' || e.key === 'Enter') && this.keyAim) {
      e.preventDefault();
      foley.wake();
      const pull = this.pullVector()!;
      this.keyAim = null;
      this.set({ aiming: false });
      this.putt(pull.x, pull.y);
    }
  };

  // ---- inspector

  /** Name of the thing at a photo position. `rolling` limits it to things the ball can be on. */
  private labelAt(u: number, v: number, mu: number, rolling: boolean): string {
    let best = '';
    let score = Infinity;
    for (const it of this.scan?.items ?? []) {
      const [x0, y0, x1, y1] = it.box;
      if (u < x0 || u > x1 || v < y0 || v > y1) continue;
      const solid = it.role !== undefined && it.role > 120 && it.role !== 210;
      if (rolling && solid) continue;
      const off = it.mu === undefined ? 0 : Math.abs(mu - it.mu);
      if (off > 0.012) continue;
      const s = (x1 - x0) * (y1 - y0) + off * 100;
      if (s < score) {
        score = s;
        best = it.label;
      }
    }
    return best;
  }

  private inspectAt(p: { x: number; y: number }) {
    if (this.hud.lens === 'photo' || !this.scan) return;
    const per = this.scan.course.perception;
    const { frame } = this.scan.course;
    const x = Math.max(0, Math.min(per.width - 1, Math.floor((p.x / this.size.w) * per.width)));
    const y = Math.max(0, Math.min(per.height - 1, Math.floor((p.y / this.size.h) * per.height)));
    const i = y * per.width + x;
    const n = frame.normalToCourse(per.normals[i * 3], per.normals[i * 3 + 1], per.normals[i * 3 + 2]);
    const h = frame.toCourse(frame.point(x + 0.5, y + 0.5, per.depth[i]))[2] / frame.unitsPerMetre;
    const mu = per.friction[i];
    const kind = per.role[i] === Role.Bumper ? impactKind(per.bounce[i], mu) : null;
    const s = surfaceKind(mu);
    this.set({
      inspect: {
        x: p.x, y: p.y,
        label: this.labelAt(x / per.width, y / per.height, mu, per.role[i] !== Role.Bumper && per.role[i] !== Role.Void) || (kind ? `${kind[0].toUpperCase()}${kind.slice(1)}` : s.label),
        depth: per.depth[i], height: h, angle: (Math.acos(Math.max(-1, Math.min(1, n[2]))) * 180) / Math.PI,
        surface: s.feel, friction: mu, bounce: per.bounce[i], role: ROLE_NAMES[per.role[i]],
      },
    });
  }

  private badge() {
    const { ball, world } = this;
    if (!ball || !world) return;
    const i = cellAt(world.course, ball.x, ball.y);
    if (i < 0) return;
    const mu = world.course.friction[i];
    const s = surfaceKind(mu);
    const p = world.course.frame.project(ball.x, ball.y, ball.z);
    const { cam } = world.course.frame;
    const label = this.labelAt(p.u / cam.width, p.v / cam.height, mu, true) || s.label;
    const cur = this.hud.surface;
    if (cur.label !== label || cur.feel !== s.feel) this.set({ surface: { label, feel: s.feel, kind: s.kind } });
  }

  // ---- simulation

  private onEvent = (e: SimEvent) => {
    const v = this.view();
    if (!v || !this.ball) return;
    const r = ballRadius(this.hud.tuning);
    switch (e.type) {
      case 'bounce':
        this.fx.impact(v, e.x, e.y, e.z, e.nx, e.ny, e.kind, e.speed);
        foley.bounce(e.kind, e.speed);
        break;
      case 'land':
        this.fx.ripple(e.x, e.y, this.ball.z, r * 2.6, INK.chalk, 0.3, 1.5);
        foley.land(e.speed);
        break;
      case 'lip':
        foley.lip();
        this.fx.ripple(this.hole!.cup.x, this.hole!.cup.y, this.groundAt(this.hole!.cup.x, this.hole!.cup.y), r * 3.4, INK.amber, 0.35, 2);
        break;
      case 'holed':
        foley.cup();
        break;
      case 'sunk':
        this.finish();
        break;
      case 'fall':
        foley.fall();
        break;
      case 'out': {
        const lie = this.lies[this.lies.length - 1];
        this.toast('Off the table. One stroke penalty.');
        this.ball = newBall(this.world!.course, lie.x, lie.y);
        this.ball.z *= this.hud.tuning.bump;
        this.prev = { x: lie.x, y: lie.y, z: this.ball.z };
        this.trail = [];
        this.ballAlpha = 0;
        this.set({ strokes: this.hud.strokes + 1, penalty: this.hud.penalty + 1, moving: false });
        break;
      }
      case 'rest':
        this.set({ moving: false });
        this.badge();
        break;
    }
  };

  private finish() {
    const { hole } = this;
    if (!hole) return;
    const strokes = this.hud.strokes;
    const v = this.view()!;
    const z = this.groundAt(hole.cup.x, hole.cup.y);
    const good = strokes <= hole.par;
    foley.fanfare(strokes - hole.par, strokes === 1);
    this.fx.ripple(hole.cup.x, hole.cup.y, z, ballRadius(this.hud.tuning) * 8, good ? INK.good : INK.chalk, 0.9, 3);
    if (good && !matchMedia('(prefers-reduced-motion: reduce)').matches) this.fx.confetti(v, hole.cup.x, hole.cup.y, z, strokes < hole.par);
    this.celebrate = 1;
    this.set({ moving: false, result: { strokes, par: hole.par, title: scoreTitle(strokes, hole.par) } });
  }

  /** Fraction of the ball hidden by foreground geometry, 0..1. */
  private occlusion(x: number, y: number, z: number): number {
    const { scan, world } = this;
    if (!scan || !world) return 0;
    const r = ballRadius(this.hud.tuning);
    const { geo } = scan;
    const p = world.course.frame.project(x, y, z + r);
    const { cam } = world.course.frame;
    let hit = 0;
    const n = 9;
    for (let k = 0; k < n; k++) {
      const a = k * 2.39996;
      const q = Math.sqrt(k / n) * 0.85 * r * p.scale;
      const gx = Math.floor(((p.u + Math.cos(a) * q) / cam.width) * geo.width);
      const gy = Math.floor(((p.v + Math.sin(a) * q) / cam.height) * geo.height);
      if (gx < 0 || gy < 0 || gx >= geo.width || gy >= geo.height) continue;
      const i = (gy * geo.width + gx) * 4;
      if (geo.data[i] < p.z - r * 1.3 && geo.data[i + 1] > z + r * 0.35) hit++;
    }
    return hit / n;
  }

  private rollBall(dx: number, dy: number, r: number) {
    const d = Math.hypot(dx, dy);
    if (d < 1e-7) return;
    const a = d / r;
    const ax = -dy / d, ay = dx / d;
    const c = Math.cos(a), s = Math.sin(a), k = 1 - c;
    const m = [c + ax * ax * k, ax * ay * k, ay * s, ax * ay * k, c + ay * ay * k, -ax * s, -ay * s, ax * s, c];
    const o = this.spin;
    const out = new Array<number>(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) out[i * 3 + j] = m[i * 3] * o[j] + m[i * 3 + 1] * o[3 + j] + m[i * 3 + 2] * o[6 + j];
    this.spin = out;
  }

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.time += dt;
    this.tick(dt);
    this.render(dt);
  };

  private tick(dt: number) {
    const { world, ball } = this;
    if (!world || !ball) return;
    const r = ballRadius(this.hud.tuning);
    const live = ball.phase === 'rolling' || ball.phase === 'holed' || ball.phase === 'falling';
    if (live) {
      this.acc += dt;
      while (this.acc >= SLICE && this.ball) {
        this.acc -= SLICE;
        const b: Ball = this.ball;
        this.prev = { x: b.x, y: b.y, z: b.z };
        advance(world, b, SLICE, this.onEvent);
        if (b !== this.ball) break; // ball was replaced (out of bounds)
        this.rollBall(b.x - this.prev.x, b.y - this.prev.y, r);
        if (b.phase === 'rest' || b.phase === 'sunk') break;
      }
      this.dirty = true;
      const b = this.ball!;
      if (b.phase === 'rolling') {
        this.trail.push({ x: b.x, y: b.y, z: b.z, t: this.time, hidden: this.occlusion(b.x, b.y, b.z) > 0.5 });
        if (this.trail.length > 60) this.trail.shift();
      }
      const speed = b.phase === 'rolling' && !b.airborne ? Math.hypot(b.vx, b.vy) : 0;
      const i = cellAt(world.course, b.x, b.y);
      const mu = i >= 0 ? world.course.friction[i] : 0.05;
      foley.rolling(speed, mu, i >= 0 && (world.course.role[i] === Role.Ramp || mu > 0.14));
      this.badgeClock += dt;
      if (this.badgeClock > 0.12) {
        this.badgeClock = 0;
        this.badge();
      }
    } else {
      this.prev = { x: ball.x, y: ball.y, z: ball.z };
      foley.rolling(0, 0, false);
    }
    const fade = (cur: number, to: number, rate: number) => {
      const next = cur + (to - cur) * Math.min(1, dt * rate);
      const settled = Math.abs(next - to) < 0.004 ? to : next;
      if (settled !== cur) this.dirty = true;
      return settled;
    };
    this.ballAlpha = fade(this.ballAlpha, 1, 14);
    this.lensMix = fade(this.lensMix, this.hud.lens === 'photo' ? 0 : 1, 12);
    const b = this.ball!;
    this.ghost = fade(this.ghost, b.phase === 'rest' || b.phase === 'rolling' ? Math.min(1, Math.max(0, this.occlusion(b.x, b.y, b.z) * 2 - 0.5)) : 0, 12);
    if (world.cup) {
      const d = Math.hypot(b.x - world.cup.x, b.y - world.cup.y);
      const done = b.phase === 'holed' || b.phase === 'sunk';
      this.flagNear = fade(this.flagNear, done ? 1 : Math.max(0, Math.min(1, 1 - (d - r * 4) / (r * 8))), 7);
    }
    this.celebrate = Math.max(0, this.celebrate - dt * 0.7);
  }

  private render(dt: number) {
    const { world, ball, hole, scan } = this;
    const v = this.view();
    if (!world || !scan || !v) return;
    const r = ballRadius(this.hud.tuning);
    const t = this.acc / SLICE;
    const live = ball && ball.phase !== 'rest' && ball.phase !== 'sunk';
    const at = ball && {
      x: live ? this.prev.x + (ball.x - this.prev.x) * t : ball.x,
      y: live ? this.prev.y + (ball.y - this.prev.y) * t : ball.y,
      z: live ? this.prev.z + (ball.z - this.prev.z) * t : ball.z,
    };
    const cupZ = hole ? this.groundAt(hole.cup.x, hole.cup.y) : 0;

    // editing: validate at most once a frame
    if (this.drag && (this.drag.kind === 'tee' || this.drag.kind === 'cup') && this.drag.fresh && hole) {
      this.drag.fresh = false;
      const check = checkLayout(world.course, hole.tee, hole.cup);
      this.routeCheck = check;
      if (this.drag.kind === 'tee' && ball) {
        ball.x = hole.tee.x;
        ball.y = hole.tee.y;
        ball.z = this.groundAt(ball.x, ball.y);
        this.prev = { x: ball.x, y: ball.y, z: ball.z };
      }
      this.set({ edit: check.reachable ? { ok: true, text: `Par ${check.par}` } : { ok: false, text: check.tee.reason || check.cup.reason }, par: check.par });
    }

    // aim preview from the true engine, recomputed only when the pull changes
    const pull = ball && this.canAim() ? this.pullVector() : null;
    const shot = pull && this.launch(pull.x, pull.y);
    if (shot && ball) {
      const key = `${shot.vx.toFixed(4)},${shot.vy.toFixed(4)},${ball.x},${ball.y}`;
      if (key !== this.previewKey) {
        this.previewKey = key;
        this.preview = predict(world, ball, shot.vx, shot.vy);
        this.dirty = true;
      }
    } else if (this.preview) {
      this.preview = null;
      this.previewKey = '';
      this.dirty = true;
    }
    const glow = Math.max(this.celebrate, this.preview?.holed ? 1 : 0);
    if (this.celebrate > 0) this.dirty = true;

    if (this.dirty) {
      this.dirty = false;
      const falling = ball?.phase === 'falling' ? Math.max(0, 1 - ball.clock / 0.6) : 1;
      this.stage.draw(
        ball && at ? { x: at.x, y: at.y, z: at.z, radius: r * (ball.phase === 'falling' ? 0.5 + falling * 0.5 : 1), spin: this.spin, alpha: this.ballAlpha * falling, sunk: ball.phase === 'holed' || ball.phase === 'sunk' } : null,
        hole ? { x: hole.cup.x, y: hole.cup.y, z: cupZ, radius: cupRadius(this.hud.tuning), depth: r * CUP_DEPTH, glow } : null,
        { on: this.lensMix > 0, opacity: this.hud.lensOpacity * this.lensMix, split: this.hud.split ? this.splitAt : -1 },
      );
    }

    // ---- 2D layer
    const { ctx } = v;
    ctx.setTransform(this.size.dpr, 0, 0, this.size.dpr, 0, 0);
    ctx.clearRect(0, 0, this.size.w, this.size.h);
    if (hole) {
      const editing = this.hud.mode === 'edit' || this.drag?.kind === 'cup';
      if (editing && this.routeCheck?.reachable) drawRoute(v, this.routeCheck.route, (x, y) => this.groundAt(x, y));
      if (this.hud.mode === 'edit') {
        const teeZ = this.groundAt(hole.tee.x, hole.tee.y);
        const c = this.routeCheck;
        drawHandle(v, hole.tee.x, hole.tee.y, teeZ, r, c && !c.tee.ok ? c.tee.reason : 'Tee', !c || c.tee.ok, this.drag?.kind === 'tee');
        drawHandle(v, hole.cup.x, hole.cup.y, cupZ, r, c && c.tee.ok && !c.cup.ok ? c.cup.reason : 'Hole', !c || c.cup.ok, this.drag?.kind === 'cup');
      } else if (this.drag?.kind === 'cup') {
        const c = this.routeCheck;
        drawHandle(v, hole.cup.x, hole.cup.y, cupZ, r, c && !c.cup.ok ? c.cup.reason : `Par ${c?.par ?? hole.par}`, !c || c.cup.ok, true);
      } else if (this.hud.strokes > 0) {
        drawTee(v, hole.tee.x, hole.tee.y, this.groundAt(hole.tee.x, hole.tee.y), r, 1);
      }
      const L = scan.light.dir;
      const f = world.course.frame;
      const light = {
        x: L[0] * f.ex[0] + L[1] * f.ex[1] + L[2] * f.ex[2],
        y: L[0] * f.ey[0] + L[1] * f.ey[1] + L[2] * f.ey[2],
        z: L[0] * f.n[0] + L[1] * f.n[1] + L[2] * f.n[2],
      };
      drawFlag(v, hole.cup.x, hole.cup.y, cupZ, r, this.time, this.drag?.kind === 'cup' ? 0 : this.flagNear, light, this.hud.hole, cupRadius(this.hud.tuning));
    }
    if (ball && at) {
      const s = toScreen(v, at.x, at.y, at.z + r);
      drawTrail(v, this.trail, this.time, r, s);
      if (pull && shot && this.preview) {
        const max = this.maxPull();
        const len = Math.hypot(pull.x, pull.y);
        const k = Math.min(1, max / len);
        drawAim(v, { ...at, r }, { x: s.x + pull.x * k, y: s.y + pull.y * k }, shot.power, this.preview, Math.atan2(shot.vy, shot.vx));
      } else if (this.canAim() && !this.drag) drawReady(v, { ...at, r }, this.time, this.ghost > 0.3 ? 0.5 : 1);
      drawGhost(v, at.x, at.y, at.z, r, this.ghost);
    }
    this.fx.draw(v, dt);
    if (this.hud.split && this.hud.lens !== 'photo') drawSplit(v, this.splitAt * this.size.w, this.drag?.kind === 'split');
  }
}
