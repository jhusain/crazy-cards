import type { CardPosition } from "./table-layout.ts";

export interface MotionSample { x: number; y: number; time: number }
export interface ReleaseVelocity { x: number; y: number }

// A short trailing window follows the final finger motion, not the whole drag.
export function releaseVelocity(samples: readonly MotionSample[]): ReleaseVelocity {
  const end = samples.at(-1);
  if (!end) return { x: 0, y: 0 };
  const start = samples.find(sample => sample.time >= end.time - 80 && sample.time < end.time);
  if (!start || end.time - start.time < 8) return { x: 0, y: 0 };
  const dt = end.time - start.time;
  const x = (end.x - start.x) / dt, y = (end.y - start.y) / dt;
  const scale = Math.min(1, 3 / Math.max(.001, Math.hypot(x, y)));
  return { x: x * scale, y: y * scale };
}

// Cubic Bezier with both final control points on the pile: zero landing velocity.
// Bound forward momentum to keep the entire curve on the release side of the pile.
export function flickPosition(from: CardPosition, to: CardPosition, velocity: ReleaseVelocity,
  duration: number, progress: number): CardPosition {
  const t = Math.max(0, Math.min(1, progress));
  if (t === 0) return { ...from };
  if (t === 1) return { ...to };
  const dx = to.x - from.x, dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance < .01) return { ...to };
  const ux = dx / distance, uy = dy / distance;
  const forward = Math.min(distance * .8, (velocity.x * ux + velocity.y * uy) * duration / 3);
  const sideways = Math.max(-distance * .65, Math.min(distance * .65,
    (-velocity.x * uy + velocity.y * ux) * duration / 3));
  const backward = Math.max(-Math.min(distance * .25, from.width * .5), forward);
  const cx = from.x + ux * backward - uy * sideways;
  const cy = from.y + uy * backward + ux * sideways;
  const a = (1 - t) ** 3, b = 3 * (1 - t) ** 2 * t, c = 1 - a - b;
  const size = 1 - (1 - t) ** 3;
  return { x: a * from.x + b * cx + c * to.x, y: a * from.y + b * cy + c * to.y,
    width: from.width + (to.width - from.width) * size };
}
