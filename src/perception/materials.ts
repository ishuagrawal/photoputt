/**
 * Physics material map: R = rolling friction, G = restitution, B = structural role.
 */

export const Role = {
  Flat: 0,
  Ramp: 1,
  Bumper: 2,
  Soft: 3,
  Void: 4,
} as const;
export type Role = (typeof Role)[keyof typeof Role];

export const ROLE_BLUE = [20, 85, 155, 210, 250] as const;
export const ROLE_NAMES = ['Playable', 'Ramp', 'Bumper', 'Soft hazard', 'Out of bounds'] as const;

export function encodeRole(role: Role): number {
  return ROLE_BLUE[role];
}

export function decodeRole(blue: number): Role {
  let best = 0;
  for (let i = 1; i < ROLE_BLUE.length; i++) {
    if (Math.abs(ROLE_BLUE[i] - blue) < Math.abs(ROLE_BLUE[best] - blue)) best = i;
  }
  return best as Role;
}

function piecewise(stops: readonly (readonly [number, number])[], v: number): number {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [x1, y1] = stops[i];
    if (v <= x1) {
      const [x0, y0] = stops[i - 1];
      return y0 + ((y1 - y0) * (v - x0)) / (x1 - x0);
    }
  }
  return stops[stops.length - 1][1];
}

/** Red channel -> rolling resistance coefficient. */
const FRICTION_CURVE = [
  [0, 0.012],
  [20, 0.017],
  [90, 0.055],
  [165, 0.105],
  [220, 0.185],
  [255, 0.24],
] as const;

/** Green channel -> coefficient of restitution. */
const BOUNCE_CURVE = [
  [0, 0.15],
  [30, 0.22],
  [110, 0.56],
  [185, 0.82],
  [240, 0.94],
  [255, 0.95],
] as const;

export function decodeFriction(red: number): number {
  return piecewise(FRICTION_CURVE, red);
}

export function decodeRestitution(green: number): number {
  return piecewise(BOUNCE_CURVE, green);
}

export const FRICTION_LUT = Float32Array.from({ length: 256 }, (_, i) => decodeFriction(i));
export const RESTITUTION_LUT = Float32Array.from({ length: 256 }, (_, i) => decodeRestitution(i));
export const ROLE_LUT = Uint8Array.from({ length: 256 }, (_, i) => decodeRole(i));

export type MaterialKind = 'glass' | 'wood' | 'paper' | 'cloth' | 'ceramic' | 'rubber';

/** What a surface feels like to roll on. */
export function surfaceKind(mu: number): { label: string; feel: string; kind: MaterialKind } {
  if (mu < 0.033) return { label: 'Glass', feel: 'Slick', kind: 'glass' };
  if (mu < 0.082) return { label: 'Wood', feel: 'True roll', kind: 'wood' };
  if (mu < 0.14) return { label: 'Matte', feel: 'Slow', kind: 'paper' };
  return { label: 'Cloth', feel: 'Heavy drag', kind: 'cloth' };
}

/** What a surface sounds like to hit. */
export function impactKind(restitution: number, mu: number): MaterialKind {
  if (restitution > 0.88) return 'rubber';
  if (restitution > 0.7) return mu < 0.033 ? 'glass' : 'ceramic';
  if (restitution > 0.36) return 'wood';
  return 'cloth';
}
