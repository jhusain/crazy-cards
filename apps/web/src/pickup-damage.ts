import type { CardPosition } from "./table-layout.ts";

const unit = (value: number) => Math.max(0, Math.min(1, value));

export const PICKUP_DAMAGE_MAX_OPACITY = .8;
export const PICKUP_DAMAGE_MIN_OPACITY = .15;
export const PICKUP_DAMAGE_FADE_PER_MS = .0008;
export const PICKUP_RECOIL_DURATION = 190;

export const pickupDamageOpacity = (pointsPerCard: number): number => pointsPerCard > 0
  ? PICKUP_DAMAGE_MIN_OPACITY + (PICKUP_DAMAGE_MAX_OPACITY - PICKUP_DAMAGE_MIN_OPACITY) *
    unit((pointsPerCard - 1) / 15)
  : 0;

export function pickupDamageTint(
  elapsed: number,
  impacts: readonly { time: number; pointsPerCard: number }[],
): number {
  return impacts.reduce((strongest, impact) => elapsed < impact.time ? strongest : Math.max(strongest,
    pickupDamageOpacity(impact.pointsPerCard) - (elapsed - impact.time) * PICKUP_DAMAGE_FADE_PER_MS), 0);
}

function recoilAmount(elapsed: number): number {
  const progress = elapsed / PICKUP_RECOIL_DURATION;
  if (progress < 0 || progress >= 1) return 0;
  const frames = [[0, 1], [.38, -.22], [.7, .08], [1, 0]] as const;
  const next = frames.findIndex(([time]) => progress < time);
  const [start, from] = frames[next - 1]!;
  const [end, to] = frames[next]!;
  const eased = (1 - Math.cos(Math.PI * (progress - start) / (end - start))) / 2;
  return from + (to - from) * eased;
}

export function pickupRecoil(
  elapsed: number,
  impacts: readonly { time: number; from: CardPosition; to: CardPosition }[],
): { x: number; y: number } {
  return impacts.reduce((shift, impact) => {
    const amount = recoilAmount(elapsed - impact.time);
    if (!amount) return shift;
    const dx = impact.to.x + impact.to.width / 2 - (impact.from.x + impact.from.width / 2);
    const dy = impact.to.y - impact.from.y;
    const length = Math.max(1, Math.hypot(dx, dy));
    const distance = Math.max(7, Math.min(14, impact.to.width * .055));
    return { x: shift.x + dx / length * distance * amount, y: shift.y + dy / length * distance * amount };
  }, { x: 0, y: 0 });
}
