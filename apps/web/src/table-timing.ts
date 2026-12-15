import { pickupEffectDuration, pickupFlightDuration } from "./pickup-damage.ts";
import { otherSeat, type Seat, type TableView } from "@crazy-eights/protocol";
import type { GameSettings } from "./settings.ts";
import { chargeDuration, slamDescent } from "./power-charge.ts";

export const PLAY_FLIGHT = 235;
export const PLAY_HOLD = 105;
export const PLAY_SHAKE = 210;
export const shakeDuration = (score: number) => Number.isFinite(score) && score > 0
  ? PLAY_SHAKE + Math.max(0, score - 1) * 75 : 0;
export const PLAY_SLIDE = 188;
export const PLAY_TIME = PLAY_FLIGHT + PLAY_HOLD + PLAY_SLIDE;
export const SHUFFLE_FILL = PLAY_TIME / 3;
export const SHUFFLE_HALF = PLAY_TIME / 2;
export const SHUFFLE_ROLL = PLAY_TIME;
export const SHUFFLE_PAUSE = PLAY_TIME;
export const SHUFFLE_DURATION = SHUFFLE_FILL + 6 * SHUFFLE_HALF + SHUFFLE_ROLL + SHUFFLE_PAUSE;
export const STAGE_FLIGHT = 235;
export const HAND_DRAW = 365;
export const HAND_READY = 235;
const HAND_DRAW_REVEAL = 300;
export const OPPONENT_DRAW = 330;
export const HAND_DEAL = 245;
export const OPPONENT_DEAL = 260;
export const FRAME_BUFFER = 48;

export function turnSweepDuration(skipped: boolean, speed: number): number {
  return (skipped ? 1104 : 480) / speed;
}

const SKIPPED_HAND_KEYFRAMES = [[0, 0], [1 / 6, -.77], [.5, .77], [5 / 6, -.77], [1, 0]] as const;

export function skippedHandOffset(elapsed: number, sweepDuration: number): number | undefined {
  // The symmetric spotlight easing reaches the skipped side halfway through the sweep.
  const midpoint = sweepDuration / 2;
  const progress = (elapsed - midpoint) / (midpoint / 2);
  if (progress < 0 || progress >= 1) return undefined;
  const next = SKIPPED_HAND_KEYFRAMES.findIndex(([time]) => progress < time);
  const [start, from] = SKIPPED_HAND_KEYFRAMES[next - 1]!;
  const [end, to] = SKIPPED_HAND_KEYFRAMES[next]!;
  const eased = (1 - Math.cos(Math.PI * (progress - start) / (end - start))) / 2;
  return from + (to - from) * eased;
}

export function opponentWildPlay(view: TableView): boolean {
  return view.event?.kind === "play" && view.event.seat !== view.seat &&
    view.event.cards?.at(-1)?.special === "wild";
}

export function playDuration(view: TableView): number {
  const wild = opponentWildPlay(view);
  const burn = view.event?.burnsPreviousPlay === true;
  return playPhases(false, false, wild, burn, view.event?.aggressiveness).total;
}

export function playPhases(queued: boolean, restoring: boolean, wild = false, burn = false, aggressiveness = 0) {
  // Add time only before the original slide; preserve its duration and easing, including staged prefixes.
  const charge = chargeDuration(aggressiveness);
  const impactLead = aggressiveness > 0 ? PLAY_FLIGHT + shakeDuration(aggressiveness) + charge : 0;
  const returnStart = restoring ? PLAY_FLIGHT + PLAY_HOLD : PLAY_TIME;
  const normal = {
    flight: (queued ? 0 : PLAY_FLIGHT) + (impactLead ? PLAY_FLIGHT : 0) + charge,
    collapseStart: (queued ? 0 : PLAY_FLIGHT + (restoring ? 0 : PLAY_HOLD)) + impactLead,
    collapseEnd: returnStart + impactLead,
    returnStart: returnStart + impactLead,
    total: PLAY_TIME + impactLead,
    reelEnd: 0,
    wildHold: 0,
    burnStart: null as number | null,
  };
  let phases = normal;
  if (wild) {
    const reelEnd = PLAY_TIME * 5.5 + impactLead;
    // Hold at full lift until the suit settles, then charge (if applicable) and slam.
    const wildHold = aggressiveness > 0
      ? Math.max(0, reelEnd - (normal.flight - charge - slamDescent(aggressiveness))) : 0;
    const collapseStart = Math.max(reelEnd + PLAY_TIME / 5, normal.collapseStart + wildHold);
    const extra = collapseStart - normal.collapseStart;
    phases = { ...normal, flight: normal.flight + wildHold, wildHold, collapseStart, collapseEnd: normal.collapseEnd + extra,
      returnStart: normal.returnStart + extra, total: normal.total + extra, reelEnd };
  }
  if (burn) {
    return { ...phases, burnStart: phases.collapseStart,
      collapseStart: phases.collapseStart + PLAY_TIME, collapseEnd: phases.collapseEnd + PLAY_TIME,
      returnStart: phases.returnStart + PLAY_TIME, total: phases.total + PLAY_TIME };
  }
  return phases;
}

export function playReflow(view: TableView) {
  if (view.event?.kind === "draw" && view.event.drawCount) {
    return { landing: 0, start: 0, end: STAGE_FLIGHT };
  }
  if (view.event?.kind !== "play") return undefined;
  const landing = playDuration(view);
  const pending = view.queuedCards.length > 0;
  // Only the local player's play can leave the piles displaced by staging.
  const returnDuration = !pending && view.event.seat === view.seat ? PLAY_SLIDE : 0;
  const start = landing + returnDuration;
  return { landing, start, end: pending ? start : start + STAGE_FLIGHT };
}

export interface TableTiming extends GameSettings {
  animate: boolean;
}

export function drawsFor(view: TableView, seat: Seat): number {
  const event = view.event;
  if (event?.kind === "draw" && event.seat === seat) return event.drawCount ?? 0;
  return event?.penalty?.seat === seat ? event.penalty.count : 0;
}

export function drawTimeline(view: TableView, seat: Seat) {
  const event = view.event;
  const count = drawsFor(view, seat);
  const player = seat === view.seat;
  const forced = count > 0 && event?.penalty?.seat === seat;
  const duration = player ? HAND_DRAW : OPPONENT_DRAW;
  const reveal = player ? HAND_DRAW_REVEAL : 0;
  const start = count ? playReflow(view)?.end ?? 0 : 0;
  const step = reveal + duration;
  const shuffles = count || event?.kind === "shuffle" && player ? (event?.reshuffles ?? []).map((shuffle, index) => ({ ...shuffle,
    start: start + shuffle.drawIndex * step + index * SHUFFLE_DURATION, duration: SHUFFLE_DURATION })) : [];
  const cardStarts = Array.from({ length: count }, (_, index) => start + index * step +
    shuffles.filter(shuffle => shuffle.drawIndex <= index).length * SHUFFLE_DURATION);
  const startingPoints = shuffles[0]?.pointsBefore ?? view.pointsPerCard;
  const pointValues = Array.from({ length: count }, (_, index) =>
    shuffles.filter(shuffle => shuffle.drawIndex <= index).at(-1)?.pointsAfter ?? startingPoints);
  const flightDurations = pointValues.map(points => forced ? pickupFlightDuration(duration, points) : duration);
  const landings = cardStarts.map((start, index) => start + reveal + flightDurations[index]!);
  const total = start + count * step + shuffles.length * SHUFFLE_DURATION;
  const effectsEnd = forced
    ? Math.max(...landings.map((landing, index) => landing + pickupEffectDuration(pointValues[index]!)))
    : 0;
  return { count, duration, reveal, forced, start, cardStarts, pointValues, flightDurations, landings, shuffles, total, effectsEnd };
}

export function tiedDealPointRoll(view: TableView, previous: TableView | undefined) {
  if (previous?.result?.winner !== "tie" || previous.matchResult || previous.seat !== view.seat ||
      view.round !== previous.round + 1 || view.result || view.event ||
      previous.pointsPerCard === view.pointsPerCard) return undefined;
  return { from: previous.pointsPerCard, delay: SHUFFLE_ROLL + SHUFFLE_PAUSE };
}

export function handReadinessTimeline(view: TableView, dealDelay = 0) {
  const event = view.event;
  const humanDraw = drawTimeline(view, view.seat).total;
  const enemyDraw = drawTimeline(view, otherSeat(view.seat)).total;
  const play = playReflow(view)?.end ?? 0;
  const emptyDraw = event?.kind === "draw" && !humanDraw && !enemyDraw ? HAND_DRAW : 0;
  const start = !event ? dealDelay + Math.max(HAND_DEAL, OPPONENT_DEAL) : Math.max(play, humanDraw, enemyDraw, emptyDraw);
  const duration = view.turn === view.seat && !view.result && !view.queuedCards.length
    ? HAND_READY : 0;
  return { start, duration };
}

export function tableAnimationTime(view: TableView, speed: number, animate: boolean, dealDelay = 0): number {
  if (!animate) return 0;
  const ready = handReadinessTimeline(view, dealDelay);
  const event = view.event;
  const sweep = !view.result && view.turn !== null && (event?.kind === "play" || event?.kind === "pass")
    ? turnSweepDuration(event.skips === true, 1) : 0;
  const effectsEnd = Math.max(drawTimeline(view, view.seat).effectsEnd, drawTimeline(view, otherSeat(view.seat)).effectsEnd);
  const duration = Math.max(ready.start + ready.duration, sweep, effectsEnd);
  return duration > 0 ? duration / speed + FRAME_BUFFER : 0;
}

export function replaySpeed(settings: GameSettings): number {
  return settings.animationSpeed * .5;
}

export function replayDelay(view: TableView, timing: TableTiming, hasNext: boolean): number {
  return tableAnimationTime(view, replaySpeed(timing), timing.animate) +
    (hasNext ? timing.aiPauseMs : 0);
}

// One Phaser tween drives a move. A late frame must finish earlier phases
// before a later one writes to the same cards, even across several boundaries.
export class TableTransition {
  private phases: { start: number; duration: number; frame: (t: number) => void; done?: () => void; finished: boolean }[] = [];
  duration = 0;

  add(start: number, duration: number, frame: (t: number) => void, done?: () => void) {
    this.phases.push({ start, duration, frame, done, finished: false });
    this.duration = Math.max(this.duration, start + duration);
  }

  begin() {
    this.phases.sort((a, b) => a.start - b.start);
    return (progress: number) => {
      const elapsed = progress * this.duration;
      for (const phase of this.phases) {
        if (phase.start > elapsed) break;
        if (phase.finished) continue;
        phase.finished = elapsed >= phase.start + phase.duration;
        phase.frame(phase.finished ? 1 : (elapsed - phase.start) / phase.duration);
        if (phase.finished) phase.done?.();
      }
    };
  }
}
