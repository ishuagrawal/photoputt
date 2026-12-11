/** Every sound in the game, synthesised on the fly with Web Audio. No samples. */
import type { MaterialKind } from '../perception/materials.ts';

type Ctx = AudioContext;

const MUTE_KEY = 'photoputt.muted';

export class Foley {
  private ctx: Ctx | null = null;
  private out!: GainNode;
  private noise!: AudioBuffer;
  private roll: { gain: GainNode; filter: BiquadFilterNode; tick: GainNode; lfo: OscillatorNode } | null = null;
  private lastBounce = 0;
  muted: boolean;

  constructor() {
    try {
      this.muted = localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      this.muted = false;
    }
  }

  /** Call from a user gesture; browsers keep audio locked until then. */
  wake() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    try {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
    } catch {
      return;
    }
    const ctx = this.ctx;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;
    this.out = ctx.createGain();
    this.out.gain.value = this.muted ? 0 : 0.9;
    this.out.connect(limiter).connect(ctx.destination);
    const n = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  }

  setMuted(m: boolean) {
    this.muted = m;
    try {
      localStorage.setItem(MUTE_KEY, m ? '1' : '0');
    } catch {
      /* private mode: the toggle still works for this session */
    }
    if (this.ctx) this.out.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.02);
  }

  // ---- building blocks

  private env(peak: number, decay: number, at: number, attack = 0.001): GainNode {
    const g = this.ctx!.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
    g.connect(this.out);
    return g;
  }

  private tone(freq: number, peak: number, decay: number, at: number, type: OscillatorType = 'sine', glide?: number) {
    const o = this.ctx!.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, at);
    if (glide) o.frequency.exponentialRampToValueAtTime(Math.max(20, glide), at + decay * 0.9);
    o.connect(this.env(peak, decay, at));
    o.start(at);
    o.stop(at + decay + 0.05);
  }

  private hiss(peak: number, decay: number, at: number, type: BiquadFilterType, freq: number, q = 1) {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noise;
    const f = this.ctx!.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    s.connect(f).connect(this.env(peak, decay, at));
    s.start(at, Math.random() * 1.5, decay + 0.05);
  }

  /** Struck-object sound: a handful of inharmonic partials. */
  private modal(base: number, ratios: number[], peak: number, decay: number, at: number) {
    const detune = 1 + (Math.random() - 0.5) * 0.04;
    ratios.forEach((r, i) => this.tone(base * r * detune, peak / (1 + i * 0.8), decay / (1 + i * 0.55), at));
  }

  // ---- the sounds

  putt(power: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const p = 0.25 + power * 0.75;
    this.hiss(0.22 * p, 0.02, t, 'highpass', 2600);
    this.modal(620 + power * 160, [1, 2.32, 4.1], 0.32 * p, 0.09 + power * 0.05, t);
    this.tone(170, 0.3 * p, 0.07, t, 'sine', 90);
  }

  bounce(kind: MaterialKind, speed: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (t - this.lastBounce < 0.025) return;
    this.lastBounce = t;
    const v = Math.min(1, 0.12 + speed * 0.62);
    switch (kind) {
      case 'ceramic':
        this.modal(1980, [1, 1.71, 2.83, 4.4], 0.22 * v, 0.2, t);
        this.hiss(0.12 * v, 0.012, t, 'highpass', 4200);
        this.tone(320, 0.16 * v, 0.06, t);
        break;
      case 'glass':
        this.modal(3150, [1, 1.52, 2.41, 3.36], 0.18 * v, 0.46, t);
        this.hiss(0.08 * v, 0.01, t, 'highpass', 6000);
        break;
      case 'rubber':
        this.tone(130, 0.46 * v, 0.24, t, 'sine', 300);
        this.tone(262, 0.18 * v, 0.2, t, 'triangle', 520);
        this.hiss(0.1 * v, 0.03, t, 'lowpass', 700);
        break;
      case 'wood':
        this.modal(410, [1, 1.83, 3.1], 0.34 * v, 0.075, t);
        this.hiss(0.22 * v, 0.02, t, 'bandpass', 1500, 1.4);
        break;
      case 'paper':
        this.tone(210, 0.26 * v, 0.06, t);
        this.hiss(0.22 * v, 0.045, t, 'bandpass', 1100, 0.8);
        break;
      case 'cloth':
        this.tone(105, 0.36 * v, 0.1, t, 'sine', 62);
        this.hiss(0.24 * v, 0.08, t, 'lowpass', 420);
        break;
    }
  }

  land(speed: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const v = Math.min(1, speed * 0.7);
    this.tone(190, 0.32 * v, 0.07, t, 'sine', 110);
    this.hiss(0.16 * v, 0.025, t, 'bandpass', 1300, 1);
  }

  lip() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (let i = 0; i < 4; i++) this.modal(900 + i * 60, [1, 2.2], 0.14 * (1 - i * 0.2), 0.045, t + i * (0.032 + i * 0.006));
  }

  cup() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    // rattles around a hollow plastic liner
    [0, 0.085, 0.15, 0.2, 0.24].forEach((d, i) => {
      const k = 1 / (1 + i * 0.7);
      this.tone(230 - i * 8, 0.42 * k, 0.11, t + d, 'sine', 150);
      this.modal(720 + i * 40, [1, 1.9], 0.14 * k, 0.05, t + d);
      this.hiss(0.1 * k, 0.015, t + d, 'bandpass', 2000, 1);
    });
  }

  fall() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.tone(620, 0.16, 0.55, t, 'triangle', 120);
    this.hiss(0.16, 0.1, t + 0.58, 'lowpass', 300);
    this.tone(80, 0.34, 0.14, t + 0.58, 'sine', 45);
  }

  /** Score in relation to par: negative is good. */
  fanfare(score: number, ace: boolean) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.28;
    const notes = ace
      ? [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568]
      : score < 0 ? [523.25, 659.25, 783.99, 1046.5] : score === 0 ? [523.25, 783.99] : [392, 349.23];
    notes.forEach((f, i) => {
      const at = t + i * (ace ? 0.085 : 0.1);
      this.tone(f, 0.2, 0.7, at, 'triangle');
      this.tone(f * 2, 0.07, 0.5, at);
      this.tone(f * 3.01, 0.025, 0.25, at);
    });
    if (score < 0 || ace) {
      const at = t + notes.length * 0.095;
      for (const f of [523.25, 659.25, 783.99]) this.tone(f, 0.1, 1.4, at, 'triangle');
      for (let i = 0; i < (ace ? 10 : 4); i++) this.tone(2093 + Math.random() * 2000, 0.035, 0.22, at + i * 0.06);
    }
  }

  /** Continuous rolling bed. Call every frame with the current speed (0 when stopped). */
  rolling(speed: number, friction: number, textured: boolean) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    if (!this.roll) {
      if (speed < 0.02) return;
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = 0.9;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const tick = ctx.createGain();
      tick.gain.value = 0;
      const lfo = ctx.createOscillator();
      lfo.type = 'sawtooth';
      lfo.frequency.value = 20;
      lfo.connect(tick).connect(gain.gain);
      src.connect(filter).connect(gain).connect(this.out);
      src.start();
      lfo.start();
      this.roll = { gain, filter, tick, lfo };
    }
    const t = ctx.currentTime;
    const v = Math.min(1, speed / 1.6);
    // hard slick surfaces hiss bright; cloth is dark and quiet
    const bright = friction < 0.033 ? 2600 : friction < 0.082 ? 900 : friction < 0.14 ? 520 : 260;
    const loud = friction < 0.033 ? 0.05 : friction < 0.082 ? 0.1 : friction < 0.14 ? 0.1 : 0.16;
    this.roll.filter.frequency.setTargetAtTime(bright * (0.6 + v * 0.8), t, 0.04);
    this.roll.gain.gain.setTargetAtTime(speed < 0.02 ? 0 : loud * Math.pow(v, 0.7), t, 0.04);
    this.roll.tick.gain.setTargetAtTime(textured && speed > 0.05 ? loud * 0.55 * v : 0, t, 0.03);
    this.roll.lfo.frequency.setTargetAtTime(6 + speed * 46, t, 0.05);
  }

  tap() {
    if (!this.ctx) return;
    this.tone(1400, 0.05, 0.03, this.ctx.currentTime, 'sine', 900);
  }

  /** Scan pass finished. */
  chime(step: number) {
    if (!this.ctx) return;
    this.tone([659.25, 783.99, 987.77][step % 3], 0.12, 0.5, this.ctx.currentTime, 'triangle');
  }
}

export const foley = new Foley();
