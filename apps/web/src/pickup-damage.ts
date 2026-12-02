import type { CardPosition } from "./table-layout.ts";

const unit = (value: number) => Math.max(0, Math.min(1, value));

export const PICKUP_DAMAGE_FADE_PER_MS = .0008;
const MAX_RECOIL_MS = 280;

const damageFraction = (pointsPerCard: number) => unit(pointsPerCard / 16);

const MIN_DAMAGE_OPACITY = .09375;
const MAX_DAMAGE_OPACITY = .5;

export function pickupDamageOpacity(pointsPerCard: number): number {
  if (pointsPerCard <= 0) return 0;
  return MIN_DAMAGE_OPACITY + (MAX_DAMAGE_OPACITY - MIN_DAMAGE_OPACITY) * unit((pointsPerCard - 1) / 15);
}

export function pickupFlightDuration(duration: number, pointsPerCard: number): number {
  return duration / (1 + unit((pointsPerCard - 1) / 15));
}

export function pickupEffectDuration(pointsPerCard: number): number {
  return Math.max(MAX_RECOIL_MS, pickupDamageOpacity(pointsPerCard) / PICKUP_DAMAGE_FADE_PER_MS);
}

export function pickupImpact(from: CardPosition, to: CardPosition, flightDuration: number, time: number, pointsPerCard: number) {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y - from.y;
  // Measure speed in card widths per second so the effect scales with the layout.
  const distance = Math.hypot(dx, dy);
  const speed = distance * 1000 / (flightDuration * to.width);
  const strength = unit(speed / 20);
  const shift = .18 * to.width * strength / (distance || 1);
  return { time, pointsPerCard, duration: 100 + (MAX_RECOIL_MS - 100) * strength,
    x: dx * shift, y: dy * shift, feedbackStrength: .65 * strength + .35 * damageFraction(pointsPerCard) };
}

export function pickupDamageTint(
  elapsed: number,
  impacts: readonly { time: number; pointsPerCard: number }[],
): number {
  return impacts.reduce((strongest, impact) => elapsed < impact.time ? strongest : Math.max(strongest,
    pickupDamageOpacity(impact.pointsPerCard) - (elapsed - impact.time) * PICKUP_DAMAGE_FADE_PER_MS), 0);
}

function recoilAmount(elapsed: number, duration: number): number {
  const progress = elapsed / duration;
  if (progress < 0 || progress >= 1) return 0;
  const frames = [[0, 0], [.16, 1], [.47, -.22], [.73, .08], [1, 0]] as const;
  const next = frames.findIndex(([time]) => progress < time);
  const [start, from] = frames[next - 1]!;
  const [end, to] = frames[next]!;
  const eased = (1 - Math.cos(Math.PI * (progress - start) / (end - start))) / 2;
  return from + (to - from) * eased;
}

export function pickupRecoil(
  elapsed: number,
  impacts: readonly ReturnType<typeof pickupImpact>[],
): { x: number; y: number } {
  return impacts.reduce((shift, impact) => {
    const amount = recoilAmount(elapsed - impact.time, impact.duration);
    return { x: shift.x + impact.x * amount, y: shift.y + impact.y * amount };
  }, { x: 0, y: 0 });
}
