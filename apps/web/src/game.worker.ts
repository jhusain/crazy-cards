import { DebugRandom, type Checkpoint } from "./debug-snapshot.ts";
import { GameServer, randomIndex } from "@crazy-eights/game-server";
import type { Command, Response } from "@crazy-eights/protocol";
import { DEFAULT_SETTINGS, readSettings } from "./settings.ts";
import { tableAnimationTime, tiedDealPointRoll, type TableTiming } from "./table-timing.ts";

let game: GameServer | undefined;
let random: DebugRandom | undefined;
const nextIndex = (limit: number) => random ? random.index(limit) : randomIndex(limit);
let frozen = false;
let autoplay = false;
let debug = false;
let pending: ReturnType<typeof setTimeout> | undefined;
let suspended = false;
let paused = false;
let timing: TableTiming = { ...DEFAULT_SETTINGS, animate: true };
let previousView: Response["view"] | undefined;
let manualDrawRevision: number | undefined;
let changedAt = 0;
let animationEndsAt = 0;

function publish(response: string, manualDraw = false): void {
  const message = JSON.parse(response) as Response;
  const { view } = message;
  if (previousView?.revision !== view.revision) {
    manualDrawRevision = manualDraw && message.type === "state" && view.event?.kind === "draw" ? view.revision : undefined;
    const roll = tiedDealPointRoll(view, previousView);
    previousView = view;
    changedAt = performance.now();
    animationEndsAt = changedAt + tableAnimationTime(view, timing.animationSpeed, timing.animate, roll?.delay);
  }
  if (debug && game && random) {
    const checkpoint: Checkpoint = { ...game.saveLocalDebug(), seed: random.state, manualDraw: manualDrawRevision === view.revision };
    self.postMessage(JSON.stringify({ ...message, checkpoint }));
  } else self.postMessage(response);
}

function scheduleTurn(): void {
  clearTimeout(pending);
  const server = game;
  if (frozen || suspended || paused || !previousView || !server) return;
  const move = server.automaticMove;
  // A voluntary draw leaves the decision to the client, including after its countdown is cancelled.
  if (!move || move === "draw" && (timing.doubleClickToPickup || !timing.autoPickupNoEligible) ||
      move === "pass" && previousView.revision === manualDrawRevision) return;
  const nextAt = move === "computer" ? animationEndsAt + timing.aiPauseMs :
    move === "queued" ? animationEndsAt + 80 :
      Math.max(animationEndsAt, changedAt + (move === "draw" ? 850 : 900));
  pending = setTimeout(() => {
    if (server.stepAutomatic()) publish(server.stateJSON(0));
    scheduleTurn();
  }, Math.max(0, nextAt - performance.now()));
}

self.onmessage = ({ data }: MessageEvent<string>) => {
  let message: { restore?: Checkpoint; resume?: boolean; exportGameState?: boolean; debug?: boolean; autoplay?: boolean; paused?: boolean; replay?: boolean; timing?: Partial<TableTiming>; holdMs?: number; command?: Command } | null = null;
  try {
    message = JSON.parse(data);
  } catch {
    // The game server reports malformed requests over the same JSON interface.
  }
  if (message?.exportGameState === true) {
    if (debug && game) self.postMessage(JSON.stringify({ type: "debug-export", state: game.exportDebugState() }));
    return;
  }
  if (message?.restore && debug) {
    clearTimeout(pending);
    frozen = true;
    random = new DebugRandom(message.restore.seed);
    autoplay = !!message.autoplay;
    game = GameServer.restoreLocalDebug(message.restore, nextIndex, autoplay);
    previousView = game.view(0);
    manualDrawRevision = message.restore.manualDraw ? previousView.revision : undefined;
    return;
  }
  if (message?.resume && frozen) {
    frozen = false;
    changedAt = animationEndsAt = performance.now();
  } else if (typeof message?.debug === "boolean") {
    debug = message.debug;
    random = debug ? random ?? new DebugRandom() : undefined;
    game?.setDebug(debug);
    if (debug && game) publish(game.stateJSON(0));
  } else if (typeof message?.autoplay === "boolean") {
    autoplay = message.autoplay;
    if (typeof message.paused === "boolean") paused = message.paused;
    game?.setAutoplay(autoplay);
    if (typeof message.holdMs === "number") animationEndsAt = Math.max(animationEndsAt, performance.now() + Math.max(0, message.holdMs));
  } else if (typeof message?.paused === "boolean") {
    paused = message.paused;
  } else if (typeof message?.replay === "boolean") {
    suspended = message.replay;
  } else if (message?.timing) {
    timing = { ...readSettings(message.timing), animate: message.timing.animate !== false };
  } else if (typeof message?.holdMs === "number") {
    animationEndsAt = Math.max(animationEndsAt, performance.now() + Math.max(0, message.holdMs));
  } else {
    if (frozen) return;
    game ??= new GameServer(1, nextIndex, autoplay);
    game.setDebug(debug);
    publish(game.handleJSON(0, data), message?.command?.type === "draw");
  }
  scheduleTurn();
};
