/** 2D layer above the photo: flag, aim, trail, impact effects and edit handles. */
import type { Frame } from '../perception/geometry.ts';
import type { MaterialKind } from '../perception/materials.ts';
import type { Preview } from '../physics/engine.ts';

export interface View {
  ctx: CanvasRenderingContext2D;
  frame: Frame;
  /** stage size in CSS pixels */
  width: number;
  height: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
  /** CSS pixels per course unit */
  k: number;
}

export function toScreen(v: View, x: number, y: number, z: number): ScreenPoint {
  const p = v.frame.project(x, y, z);
  const s = v.width / v.frame.cam.width;
  return { x: p.u * s, y: p.v * s, k: p.scale * s };
}

export const INK = {
  chalk: '244, 241, 234',
  flag: '255, 91, 58',
  amber: '246, 190, 84',
  good: '152, 219, 150',
  bad: '255, 96, 82',
} as const;

const rgba = (c: string, a: number) => `rgba(${c}, ${Math.max(0, Math.min(1, a))})`;

/** Trace a circle lying on the surface, so it foreshortens with the photo. */
export function surfaceRing(v: View, x: number, y: number, z: number, radius: number, from = 0, to = Math.PI * 2) {
  const { ctx } = v;
  const n = Math.max(8, Math.ceil(((to - from) / (Math.PI * 2)) * 48));
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const a = from + ((to - from) * i) / n;
    const p = toScreen(v, x + Math.cos(a) * radius, y + Math.sin(a) * radius, z);
    if (i) ctx.lineTo(p.x, p.y);
    else ctx.moveTo(p.x, p.y);
  }
}

// ---- flag ----------------------------------------------------------------

export function drawFlag(
  v: View, x: number, y: number, z: number, r: number, time: number, near: number,
  light: { x: number; y: number; z: number }, number: number, cupR: number,
) {
  const { ctx } = v;
  const alpha = 1 - near;
  if (alpha <= 0.01) return;
  const lift = near * r * 5;
  const tall = r * 9.5;
  // seen from straight above a real pole is a dot, so it leans into the picture just enough to read
  const lean = tall * 0.62 * v.frame.n[2] ** 2;
  // the pole disappears behind the near lip of the cup
  const face = Math.min(0.97, Math.max(0.1, v.frame.n[2]));
  const sunk = Math.min(3.2, (cupR / r) * (face / Math.sqrt(1 - face * face))) * r;
  const rim = toScreen(v, x, y, z - sunk * 0.74 + lift);
  const tip = toScreen(v, x, y + lean, z + tall + lift);
  ctx.save();
  ctx.lineCap = 'round';

  // pole shadow along the table, softening as it goes
  const reach = tall * Math.min(1.5, 1 / Math.max(0.4, light.z));
  const flat = Math.hypot(light.x, light.y) || 1;
  const from = cupR * 1.08;
  const ground = toScreen(v, x - (light.x / flat) * from, y - (light.y / flat) * from, z);
  const sh = toScreen(v, x - (light.x / flat) * (from + flat * reach), y - (light.y / flat) * (from + flat * reach), z);
  const shade = ctx.createLinearGradient(ground.x, ground.y, sh.x, sh.y);
  shade.addColorStop(0, `rgba(0, 0, 0, ${0.34 * alpha})`);
  shade.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.strokeStyle = shade;
  ctx.lineWidth = Math.max(1.2, r * 0.26 * rim.k);
  ctx.beginPath();
  ctx.moveTo(ground.x, ground.y);
  ctx.lineTo(sh.x, sh.y);
  ctx.stroke();

  ctx.globalAlpha = alpha;
  const w = Math.max(1.6, r * 0.19 * tip.k);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)';
  ctx.lineWidth = w + 1.4;
  ctx.beginPath();
  ctx.moveTo(rim.x, rim.y);
  ctx.lineTo(tip.x, tip.y);
  ctx.stroke();
  ctx.strokeStyle = '#f8f4ec';
  ctx.lineWidth = w;
  ctx.stroke();

  // cloth, hung from the pole in screen space so it always faces the player
  const px = tip.x - rim.x;
  const py = tip.y - rim.y;
  const pl = Math.hypot(px, py) || 1;
  const down = { x: -px / pl, y: -py / pl };
  const out = { x: -down.y, y: down.x };
  if (out.x < 0) {
    out.x = -out.x;
    out.y = -out.y;
  }
  const len = r * 4.8 * tip.k;
  const drop = Math.min(r * 3 * tip.k, pl * 0.7);
  const seg = 12;
  const at = (t: number, e: number) => {
    const wave = Math.sin(time * 3.2 - t * 4.4) * r * 0.42 * tip.k * t;
    const h = drop * (e < 0 ? t * 0.36 : 1 - t * 0.36);
    return { x: tip.x + out.x * len * t + down.x * (h + wave), y: tip.y + out.y * len * t + down.y * (h + wave) };
  };
  ctx.beginPath();
  for (let i = 0; i <= seg; i++) {
    const p = at(i / seg, -1);
    if (i) ctx.lineTo(p.x, p.y);
    else ctx.moveTo(p.x, p.y);
  }
  for (let i = seg; i >= 0; i--) {
    const p = at(i / seg, 1);
    ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
  const cloth = ctx.createLinearGradient(tip.x, tip.y, tip.x + out.x * len, tip.y + out.y * len);
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    const s = Math.cos(time * 3.2 - t * 4.4) * 16 * t;
    cloth.addColorStop(t, `rgb(${Math.round(246 + s * 0.5)}, ${Math.round(86 + s)}, ${Math.round(54 + s)})`);
  }
  ctx.fillStyle = cloth;
  ctx.shadowColor = 'rgba(0, 0, 0, 0.3)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  const size = drop * 0.62;
  if (size > 7) {
    const p = at(0.34, -1);
    const q = at(0.34, 1);
    ctx.translate((p.x + q.x) / 2, (p.y + q.y) / 2);
    ctx.rotate(Math.atan2(out.y, out.x));
    ctx.fillStyle = 'rgba(255, 252, 246, 0.96)';
    ctx.font = `700 ${size}px "Instrument Sans Variable", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(number), 0, size * 0.04);
  }
  ctx.restore();
}

// ---- aiming --------------------------------------------------------------

export function powerColor(p: number): string {
  if (p < 0.55) return INK.chalk;
  if (p < 0.82) return INK.amber;
  return INK.flag;
}

export function drawAim(
  v: View,
  ball: { x: number; y: number; z: number; r: number },
  pull: { x: number; y: number },
  power: number,
  preview: Preview,
  aimAngle?: number,
) {
  const { ctx } = v;
  const c = toScreen(v, ball.x, ball.y, ball.z + ball.r);
  const color = powerColor(power);
  ctx.save();
  ctx.lineCap = 'round';

  // the band: from the ball back to the finger
  const dx = pull.x - c.x;
  const dy = pull.y - c.y;
  const d = Math.hypot(dx, dy) || 1;
  const px = ball.r * c.k;
  const nx = -dy / d;
  const ny = dx / d;
  const wide = px * 0.72;
  const thin = Math.max(1.2, px * 0.14);
  const band = ctx.createLinearGradient(c.x, c.y, pull.x, pull.y);
  band.addColorStop(0, rgba(color, 0));
  band.addColorStop(Math.min(0.9, px / d), rgba(color, 0.5));
  band.addColorStop(1, rgba(color, 0.85));
  ctx.fillStyle = band;
  ctx.beginPath();
  ctx.moveTo(c.x + nx * wide, c.y + ny * wide);
  ctx.lineTo(pull.x + nx * thin, pull.y + ny * thin);
  ctx.lineTo(pull.x - nx * thin, pull.y - ny * thin);
  ctx.lineTo(c.x - nx * wide, c.y - ny * wide);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(pull.x, pull.y, 6, 0, Math.PI * 2);
  ctx.fillStyle = rgba(color, 0.95);
  ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
  ctx.shadowBlur = 8;
  ctx.fill();
  ctx.shadowColor = 'transparent';

  // power ring, drawn on the table around the ball
  const ring = ball.r * 2.5;
  ctx.lineWidth = Math.max(2, px * 0.2);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)';
  surfaceRing(v, ball.x, ball.y, ball.z, ring);
  ctx.stroke();
  const pts = preview.points;
  const aim = aimAngle ?? Math.atan2(pts[4] - pts[1] || 0, pts[3] - pts[0] || 1e-6);
  ctx.strokeStyle = rgba(color, 0.95);
  surfaceRing(v, ball.x, ball.y, ball.z, ring, aim - Math.PI * power, aim + Math.PI * power);
  ctx.stroke();

  // the real shot: crisp guide segments plus spaced dots
  const gap = ball.r * 1.45;
  const n = pts.length / 3;
  let length = 0;
  for (let i = 1; i < n; i++) length += Math.hypot(pts[i * 3] - pts[i * 3 - 3], pts[i * 3 + 1] - pts[i * 3 - 2]);

  // when the ball hits a nearby obstacle before the first dot, draw the short incoming leg explicitly
  if (preview.bounce) {
    const b = preview.bounce;
    const bcx = b.x + b.nx * ball.r;
    const bcy = b.y + b.ny * ball.r;
    if (Math.hypot(bcx - ball.x, bcy - ball.y) < ring + gap) {
      const bcz = b.z - ball.r + ball.r * 0.15;
      const p0 = toScreen(v, ball.x, ball.y, ball.z + ball.r * 0.15);
      const p1 = toScreen(v, bcx, bcy, bcz);
      if (Math.hypot(p1.x - p0.x, p1.y - p0.y) > 2) {
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.lineWidth = Math.max(2.5, ball.r * 0.28 * p0.k);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)';
        ctx.stroke();
        ctx.lineWidth = Math.max(1.5, ball.r * 0.16 * p0.k);
        ctx.strokeStyle = rgba(INK.chalk, 0.9);
        ctx.stroke();
      }
    }
  }

  let acc = 0;
  let total = 0;
  for (let i = 1; i < n; i++) {
    const seg = Math.hypot(pts[i * 3] - pts[i * 3 - 3], pts[i * 3 + 1] - pts[i * 3 - 2]);
    const after = preview.bounceAt >= 0 && i >= preview.bounceAt;
    if (preview.bounceAt >= 0 && i === preview.bounceAt) acc = gap * 0.55;
    acc += seg;
    total += seg;
    if (acc < gap) continue;
    // keep pre-bounce dots clear of the power ring, but show post-bounce dots as soon as they clear the ball
    if (!after && total < ring) continue;
    if (after && Math.hypot(pts[i * 3] - ball.x, pts[i * 3 + 1] - ball.y) < ball.r * 1.35) continue;
    acc = 0;
    const p = toScreen(v, pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2] + ball.r * 0.15);
    const fade = 1 - 0.65 * (total / Math.max(length, 1e-6));
    const size = Math.max(1.8, ball.r * 0.25 * p.k * (after ? 0.95 : 1));
    ctx.beginPath();
    ctx.arc(p.x, p.y, size + 1.1, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(0, 0, 0, ${(after ? 0.38 : 0.26) * fade})`;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
    ctx.fillStyle = rgba(after ? INK.amber : INK.chalk, 0.96 * fade);
    ctx.fill();
  }
  if (preview.bounce) {
    const b = preview.bounce;
    const tx = -b.ny;
    const ty = b.nx;
    const p = toScreen(v, b.x, b.y, b.z);
    const t0 = toScreen(v, b.x - tx * ball.r * 1.5, b.y - ty * ball.r * 1.5, b.z);
    const t1 = toScreen(v, b.x + tx * ball.r * 1.5, b.y + ty * ball.r * 1.5, b.z);
    // surface tangent bar showing the wall angle being struck, plus a crisp impact ring
    ctx.beginPath();
    ctx.moveTo(t0.x, t0.y);
    ctx.lineTo(t1.x, t1.y);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = rgba(INK.amber, 0.95);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(3.5, ball.r * 0.42 * p.k), 0, Math.PI * 2);
    ctx.fillStyle = rgba(INK.amber, 0.95);
    ctx.fill();
  }

  // power readout by the finger
  const label = `${Math.round(power * 100)}`;
  ctx.font = '600 13px "Instrument Sans Variable", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lx = Math.max(16, Math.min(v.width - 16, pull.x + (dx / d) * 24));
  const ly = Math.max(14, Math.min(v.height - 14, pull.y + (dy / d) * 24));
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(10, 12, 13, 0.6)';
  ctx.lineJoin = 'round';
  ctx.strokeText(label, lx, ly);
  ctx.fillStyle = rgba(color, 1);
  ctx.fillText(label, lx, ly);
  ctx.restore();
}

/** Breathing ring that says "this is yours to hit". */
export function drawReady(v: View, ball: { x: number; y: number; z: number; r: number }, time: number, strength: number) {
  const { ctx } = v;
  const t = (time * 0.55) % 1;
  ctx.save();
  const s = toScreen(v, ball.x, ball.y, ball.z);
  ctx.lineWidth = Math.max(1.5, ball.r * 0.13 * s.k);
  ctx.strokeStyle = rgba(INK.chalk, (1 - t) ** 2 * 0.85 * strength);
  surfaceRing(v, ball.x, ball.y, ball.z, ball.r * (1.4 + t * 1.9));
  ctx.stroke();
  ctx.restore();
}

// ---- trail and ghost -----------------------------------------------------

export interface TrailPoint {
  x: number;
  y: number;
  z: number;
  t: number;
  hidden: boolean;
}

export function drawTrail(v: View, trail: TrailPoint[], now: number, r: number, ball: ScreenPoint) {
  if (trail.length < 2) return;
  const { ctx } = v;
  ctx.save();
  // keep the streak off the ball itself
  ctx.beginPath();
  ctx.rect(0, 0, v.width, v.height);
  ctx.arc(ball.x, ball.y, r * ball.k * 0.98, 0, Math.PI * 2, true);
  ctx.clip('evenodd');
  // one tapered ribbon per unbroken run; a bounce or an occlusion starts a new one
  let run: (ScreenPoint & { a: number })[] = [];
  const flush = () => {
    const n = run.length;
    if (n > 1) {
      const head = run[n - 1];
      const tail = run[0];
      const g = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
      g.addColorStop(0, rgba(INK.chalk, tail.a * 0.36));
      g.addColorStop(1, rgba(INK.chalk, head.a * 0.36));
      const left: [number, number][] = [];
      const right: [number, number][] = [];
      for (let i = 0; i < n; i++) {
        const p = run[i];
        const q = run[Math.min(n - 1, i + 1)];
        const o = run[Math.max(0, i - 1)];
        const dx = q.x - o.x;
        const dy = q.y - o.y;
        const d = Math.hypot(dx, dy) || 1;
        const half = Math.max(0.3, r * p.k * 0.8 * Math.sqrt(p.a));
        left.push([p.x - (dy / d) * half, p.y + (dx / d) * half]);
        right.push([p.x + (dy / d) * half, p.y - (dx / d) * half]);
      }
      ctx.beginPath();
      left.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      right.reverse().forEach(([x, y]) => ctx.lineTo(x, y));
      ctx.closePath();
      ctx.fillStyle = g;
      ctx.fill();
    }
    run = [];
  };
  for (const t of trail) {
    const age = (now - t.t) / 0.5;
    if (age >= 1) continue;
    const p = { ...toScreen(v, t.x, t.y, t.z + r * 0.8), a: (1 - age) ** 2 };
    const n = run.length;
    if (n > 1) {
      const a = run[n - 1];
      const b = run[n - 2];
      if ((p.x - a.x) * (a.x - b.x) + (p.y - a.y) * (a.y - b.y) < 0) {
        flush();
        run.push(a);
      }
    }
    if (t.hidden) flush();
    else run.push(p);
  }
  flush();
  ctx.restore();
}

export function drawGhost(v: View, x: number, y: number, z: number, r: number, strength: number) {
  if (strength < 0.02) return;
  const { ctx } = v;
  const p = toScreen(v, x, y, z + r);
  ctx.save();
  ctx.globalAlpha = strength;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r * p.k, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.fill();
  ctx.setLineDash([4, 3]);
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = rgba(INK.chalk, 0.9);
  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
  ctx.shadowBlur = 3;
  ctx.stroke();
  ctx.restore();
}

// ---- impact effects ------------------------------------------------------

interface Spark {
  x: number; y: number; vx: number; vy: number; life: number; age: number; size: number; color: string; shape: 'streak' | 'puff' | 'chip';
}
interface Ripple {
  x: number; y: number; z: number; r0: number; r1: number; life: number; age: number; color: string; width: number; world: boolean;
}

const PALETTE: Record<MaterialKind, { color: string; shape: Spark['shape']; count: number; ring: string | null }> = {
  ceramic: { color: '255, 250, 238', shape: 'streak', count: 11, ring: '255, 250, 238' },
  glass: { color: '210, 240, 255', shape: 'streak', count: 13, ring: '205, 238, 255' },
  rubber: { color: '255, 140, 110', shape: 'puff', count: 4, ring: '255, 128, 92' },
  wood: { color: '222, 178, 120', shape: 'chip', count: 8, ring: null },
  paper: { color: '235, 226, 208', shape: 'chip', count: 6, ring: null },
  cloth: { color: '226, 222, 214', shape: 'puff', count: 8, ring: null },
};

export class Effects {
  private sparks: Spark[] = [];
  private ripples: Ripple[] = [];

  get busy() {
    return this.sparks.length + this.ripples.length > 0;
  }

  clear() {
    this.sparks = [];
    this.ripples = [];
  }

  impact(v: View, x: number, y: number, z: number, nx: number, ny: number, kind: MaterialKind, speed: number) {
    const look = PALETTE[kind];
    const p = toScreen(v, x, y, z);
    const q = toScreen(v, x + nx * 0.02, y + ny * 0.02, z);
    const base = Math.atan2(q.y - p.y, q.x - p.x);
    const force = Math.min(1, speed / 1.4);
    const n = Math.round(look.count * (0.35 + force));
    for (let i = 0; i < n; i++) {
      const a = base + (Math.random() - 0.5) * 2.5;
      const s = (look.shape === 'puff' ? 22 : 90) * (0.4 + Math.random()) * (0.3 + force) * (p.k / 1500);
      this.sparks.push({
        x: p.x, y: p.y, vx: Math.cos(a) * s * 3, vy: Math.sin(a) * s * 3, age: 0,
        life: (look.shape === 'puff' ? 0.5 : 0.26) * (0.6 + Math.random() * 0.6),
        size: (look.shape === 'puff' ? 0.0055 : 0.0016) * p.k * (0.6 + Math.random() * 0.7), color: look.color, shape: look.shape,
      });
    }
    if (look.ring) {
      this.ripples.push({ x: p.x, y: p.y, z: 0, r0: 3, r1: (0.012 + 0.024 * force) * p.k, life: 0.3 + 0.12 * force, age: 0, color: look.ring, width: 1 + 2.5 * force, world: false });
    }
  }

  /** A ring spreading across the table. */
  ripple(x: number, y: number, z: number, radius: number, color: string, life = 0.6, width = 3) {
    this.ripples.push({ x, y, z, r0: radius * 0.4, r1: radius, life, age: 0, color, width, world: true });
  }

  confetti(v: View, x: number, y: number, z: number, big: boolean) {
    const p = toScreen(v, x, y, z);
    const colors = [INK.flag, INK.amber, INK.chalk, INK.good];
    for (let i = 0; i < (big ? 70 : 30); i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
      const s = (160 + Math.random() * 360) * (big ? 1.15 : 0.8);
      this.sparks.push({
        x: p.x, y: p.y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, age: 0, life: 0.8 + Math.random() * 0.8,
        size: 2 + Math.random() * 2.6, color: colors[i % colors.length], shape: 'chip',
      });
    }
  }

  draw(v: View, dt: number) {
    const { ctx } = v;
    ctx.save();
    for (const s of this.sparks) {
      s.age += dt;
      const t = s.age / s.life;
      if (t >= 1) continue;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      const drag = Math.exp(-(s.shape === 'chip' ? 2.4 : 5) * dt);
      s.vx *= drag;
      s.vy = s.vy * drag + (s.shape === 'chip' ? 520 * dt : 0);
      const a = 1 - t;
      if (s.shape === 'streak') {
        ctx.strokeStyle = rgba(s.color, a);
        ctx.lineWidth = Math.max(1, s.size * a);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(s.x - s.vx * 0.03, s.y - s.vy * 0.03);
        ctx.stroke();
      } else if (s.shape === 'puff') {
        ctx.fillStyle = rgba(s.color, a * 0.22);
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size * (0.8 + t * 1.8), 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = rgba(s.color, Math.min(1, a * 1.6));
        ctx.save();
        ctx.translate(s.x, s.y);
        ctx.rotate(s.age * 9 + s.size * 5);
        ctx.fillRect(-s.size / 2, -s.size / 4, s.size, s.size / 2);
        ctx.restore();
      }
    }
    for (const r of this.ripples) {
      r.age += dt;
      const t = r.age / r.life;
      if (t >= 1) continue;
      const e = 1 - (1 - t) ** 3;
      const radius = r.r0 + (r.r1 - r.r0) * e;
      ctx.strokeStyle = rgba(r.color, (1 - t) * 0.8);
      ctx.lineWidth = r.width * (1 - t * 0.7);
      if (r.world) surfaceRing(v, r.x, r.y, r.z, radius);
      else {
        ctx.beginPath();
        ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
      }
      ctx.stroke();
    }
    ctx.restore();
    this.sparks = this.sparks.filter((s) => s.age < s.life);
    this.ripples = this.ripples.filter((r) => r.age < r.life);
  }
}

// ---- tee and hole editing ------------------------------------------------

export function drawTee(v: View, x: number, y: number, z: number, r: number, alpha: number) {
  const { ctx } = v;
  const p = toScreen(v, x, y, z);
  ctx.save();
  ctx.lineWidth = Math.max(1, r * 0.11 * p.k);
  ctx.strokeStyle = rgba(INK.chalk, 0.5 * alpha);
  surfaceRing(v, x, y, z, r * 1.75);
  ctx.stroke();
  ctx.restore();
}

export function drawHandle(v: View, x: number, y: number, z: number, r: number, label: string, ok: boolean, active: boolean) {
  const { ctx } = v;
  const p = toScreen(v, x, y, z);
  const color = ok ? INK.good : INK.bad;
  ctx.save();
  ctx.lineWidth = active ? 3 : 2;
  ctx.strokeStyle = rgba(color, 0.95);
  ctx.fillStyle = rgba(color, active ? 0.22 : 0.12);
  surfaceRing(v, x, y, z, r * 3.4);
  ctx.fill();
  ctx.stroke();
  ctx.font = '600 12px "Instrument Sans Variable", sans-serif';
  const w = ctx.measureText(label).width + 16;
  const ly = p.y + r * 3.4 * p.k + 16;
  ctx.fillStyle = 'rgba(14, 17, 18, 0.82)';
  ctx.beginPath();
  ctx.roundRect(p.x - w / 2, ly - 11, w, 22, 7);
  ctx.fill();
  ctx.fillStyle = ok ? 'rgb(244, 241, 234)' : rgba(INK.bad, 1);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, p.x, ly + 0.5);
  ctx.restore();
}

export function drawRoute(v: View, route: number[], ground: (x: number, y: number) => number) {
  if (route.length < 4) return;
  const { ctx } = v;
  ctx.save();
  ctx.setLineDash([2, 8]);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [w, c] of [[5, 'rgba(0, 0, 0, 0.3)'], [2.5, rgba(INK.good, 0.9)]] as const) {
    ctx.lineWidth = w;
    ctx.strokeStyle = c;
    ctx.beginPath();
    for (let i = 0; i < route.length; i += 2) {
      const p = toScreen(v, route[i], route[i + 1], ground(route[i], route[i + 1]));
      if (i) ctx.lineTo(p.x, p.y);
      else ctx.moveTo(p.x, p.y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

export function drawSplit(v: View, x: number, active: boolean) {
  const { ctx } = v;
  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = 8;
  ctx.fillRect(x - 1, 0, 2, v.height);
  const cy = v.height / 2;
  ctx.beginPath();
  ctx.arc(x, cy, active ? 17 : 15, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = 'rgba(20, 24, 25, 0.9)';
  ctx.lineWidth = 1.8;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const s of [-1, 1]) {
    ctx.moveTo(x + s * 4, cy - 4);
    ctx.lineTo(x + s * 8, cy);
    ctx.lineTo(x + s * 4, cy + 4);
  }
  ctx.stroke();
  ctx.restore();
}
