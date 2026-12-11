/** Length of a "standard" course: every scan is rescaled so its playing area is about this size squared. */
export const COURSE_SPAN = 0.75;
/** Ball radius in course units at scale 1. */
export const BALL_RADIUS = 0.0105;
/** Largest ball the Calibrate slider allows, as a multiple of BALL_RADIUS. */
export const MAX_BALL_SIZE = 1.5;
/** How far around itself a ball looks for walls, in ball radii. */
export const CONTACT_REACH = 1.45;
/** Gravity in course units. */
export const GRAVITY = 9.81;
/** A rolling solid sphere only feels 5/7 of gravity along a slope. */
export const ROLL_GRAVITY = (GRAVITY * 5) / 7;
/** Hardest putt. */
export const MAX_SPEED = 2.15;

export type Preset = 'realistic' | 'arcade';

export interface Tuning {
  preset: Preset;
  /** extra table lean in degrees, x = right, y = away */
  tiltX: number;
  tiltY: number;
  /** multiplies slopes and heights */
  bump: number;
  /** how tall a step must be before it is a wall (1 = about 3/4 of a ball radius) */
  wall: number;
  ballSize: number;
}

export const DEFAULT_TUNING: Tuning = { preset: 'realistic', tiltX: 0, tiltY: 0, bump: 1, wall: 1, ballSize: 1 };

export interface PresetFeel {
  friction: number;
  bounce: number;
  /** cup radius in ball radii */
  cup: number;
  /** fraction of the ball that must drop before it is holed */
  drop: number;
}

export const PRESETS: Record<Preset, PresetFeel> = {
  realistic: { friction: 1, bounce: 1, cup: 1.95, drop: 0.58 },
  arcade: { friction: 0.8, bounce: 1.06, cup: 2.5, drop: 0.4 },
};
