import Phaser from "phaser";
import { DebugRandom, decodeSnapshot, positionRandom, snapshotUrl, type DebugSnapshot, type Checkpoint } from "./debug-snapshot.ts";
import { GameServer } from "@crazy-eights/game-server";
import { CountdownFeedback, countdownBeat } from "./feedback.ts";
import { setupInvitationLinks, setupPwa } from "./pwa.ts";
import {
  MAX_HAND_CARDS, PLAY_SLOTS, canFollowInQueue, otherSeat, wildSuitOptions,
  type Card, type Command, type Request, type Response, type Suit, type TableView,
} from "@crazy-eights/protocol";
import { SUIT_SYMBOL, suitLabel } from "./cards.ts";
import { eligibleDrawDrop, flickPlay, retainedFlickPlay } from "./card-gesture.ts";
import { AutomaticActions, automaticWildSuit, type AutomaticAction } from "./automatic-actions.ts";
import { OpponentReplay } from "./opponent-replay.ts";
import { turnReminderSide } from "./turn-reminder.ts";
import { roundProgress } from "./round-progress.ts";
import { isDebug } from "./play-mode.ts";
import { debugPlayMessage } from "./debug-play.ts";
import { ANIMATION_SPEEDS, DEFAULT_SETTINGS, readSettings, type GameSettings } from "./settings.ts";
import { CardTable } from "./table.ts";
import { FRAME_BUFFER, replayDelay, replaySpeed, skippedHandOffset, STAGE_FLIGHT, tableAnimationTime, tiedDealPointRoll, turnSweepDuration, type TableTiming } from "./table-timing.ts";
import { getHostedMatch, NetworkConnection, type GameConnection, type HostedMatch } from "./network.ts";
import { NetworkPlay } from "./network-play.ts";
import { invitationUrl, type Invitation } from "./network-protocol.ts";
import LocalServer from "./game.worker.ts?worker&inline";
import "@fontsource/barlow-condensed/latin-700.css";
import "@fontsource/barlow-condensed/latin-800.css";
import "./style.css";

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const parent = element("board");
const table = element("table");
const score = element("your-score");
const status = element("table-status");
const notice = element("table-notice");
const noticeText = element("notice-text");
const nextRound = element<HTMLButtonElement>("next-round");
const roundWaiting = element("round-waiting");
const automaticPanel = element("automatic-action");
const stockPile = element<HTMLButtonElement>("stock-pile");
const discardPile = element<HTMLButtonElement>("discard-pile");
const opponentHand = element<HTMLButtonElement>("opponent-hand");
const humanOpponentMarker = element("human-opponent-marker");
const snapshotControls = element("snapshot-controls");
const undoButton = element<HTMLButtonElement>("undo");
const copyButton = element<HTMLButtonElement>("copy-state-link");
const resumeButton = element<HTMLButtonElement>("resume");
const undoStack: DebugSnapshot[] = [];
let paused = false;
let checkpoint: Checkpoint | undefined;
let beforeCommand: DebugSnapshot | undefined;
const autoplayCheck = element<HTMLInputElement>("debug-autoplay");
let handLimitToastTimer: ReturnType<typeof setTimeout> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let humanOpponentMarkerTimer: ReturnType<typeof setTimeout> | undefined;
let humanOpponentMarkerVisible = false;
const suitDialog = element<HTMLDialogElement>("suit-dialog");
suitDialog.addEventListener("close", () => {
  if (busy === undefined) {
    scene?.returnDraggedCards();
    if (pendingDrawDiscard) { pendingDrawDiscard = false; finishReceive(true); }
  }
});
const roundDialog = element<HTMLDialogElement>("round-dialog");
const roundValue = element("round-value");
const rulesDialog = element<HTMLDialogElement>("rules-dialog");
const settingsDialog = element<HTMLDialogElement>("settings-dialog");
const gameStateDialog = element<HTMLDialogElement>("game-state-dialog");
const restartDialog = element<HTMLDialogElement>("restart-dialog");
const replayButton = element<HTMLButtonElement>("replay-button");
const restartButton = element<HTMLButtonElement>("restart-button");
const menu = element("game-menu");
const menuShield = element<HTMLButtonElement>("menu-shield");
const replayShield = element<HTMLButtonElement>("replay-shield");
const history = new OpponentReplay();
const automaticActions = new AutomaticActions();
function showDebugToast(message: string): void {
  const toast = element("debug-toast");
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 2200);
}
const feedback = new CountdownFeedback(message => {
  if (debug) showDebugToast(message);
});
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const settingsKey = "crazy-eights-settings";
let debug = isDebug(window.location.search);
let autoplay = false;
let settings: GameSettings = { ...DEFAULT_SETTINGS };
let replaying = false;
let replayController: AbortController | undefined;
let animationTimer: ReturnType<typeof setTimeout> | undefined;
let dealPointRoll: ReturnType<typeof tiedDealPointRoll>;
const networkPlay = new NetworkPlay();
const networkFrames: Response[] = [];
let stopRoundTally: (() => void) | undefined;
let view: TableView | undefined;
let staged: Card[] = [];
let playCapacity = 0;
let busy: number | undefined;
let pendingCommand: Command | undefined;
let automaticFrame: number | undefined;
let automaticSession: { revision: number; action: AutomaticAction } | undefined;
let canceledAutomaticRevision: number | undefined;
let requestId = 0;
let message: string | undefined;
let worker: GameConnection | undefined;
let network: NetworkConnection | undefined;
let networkReady = false;
let networkGeneration = 0;
let activeInvitation: Invitation | undefined;
const networkDialog = element<HTMLDialogElement>("network-dialog");
let scene: CardTable | undefined;
let announcedResultRevision: number | undefined;
let paintedRevision: number | undefined;
let deckDraw: { requestId?: number; released: boolean; refill?: "animating" | "complete"; response?: Response; destination?: "discard" | "play" } | undefined;
let pendingDrawDiscard = false;
let turnReminderTimer: ReturnType<typeof setTimeout> | undefined;
let turnReminderOpportunity: string | undefined;

function showHumanOpponentMarker(): void {
  clearTimeout(humanOpponentMarkerTimer);
  humanOpponentMarkerTimer = undefined;
  humanOpponentMarkerVisible = true;
  humanOpponentMarker.removeAttribute("data-leaving");
  humanOpponentMarker.hidden = false;
}

function dismissHumanOpponentMarker(): void {
  if (!humanOpponentMarkerVisible) return;
  humanOpponentMarkerVisible = false;
  humanOpponentMarker.setAttribute("data-leaving", "");
  clearTimeout(humanOpponentMarkerTimer);
  humanOpponentMarkerTimer = setTimeout(() => {
    humanOpponentMarkerTimer = undefined;
    humanOpponentMarker.hidden = true;
    humanOpponentMarker.removeAttribute("data-leaving");
  }, 480);
}

function clearHumanOpponentMarker(): void {
  clearTimeout(humanOpponentMarkerTimer);
  humanOpponentMarkerTimer = undefined;
  humanOpponentMarkerVisible = false;
  humanOpponentMarker.hidden = true;
  humanOpponentMarker.removeAttribute("data-leaving");
}

function clearTurnReminder(): void {
  clearTimeout(turnReminderTimer);
  turnReminderTimer = undefined;
  turnReminderOpportunity = undefined;
  table.removeAttribute("data-turn-reminder");
}

function updateTurnReminder(): void {
  const ready = !autoplay && inputReady() && !deckDraw && !menu.matches(":popover-open") &&
    !document.querySelector("dialog[open]");
  const side = turnReminderSide(view, ready);
  if (!side) { clearTurnReminder(); return; }
  const opportunity = `${view!.round}:${view!.revision}:${side}`;
  if (turnReminderOpportunity === opportunity) return;
  clearTurnReminder();
  turnReminderOpportunity = opportunity;
  turnReminderTimer = setTimeout(() => {
    turnReminderTimer = undefined;
    if (turnReminderOpportunity === opportunity) table.setAttribute("data-turn-reminder", side);
  }, settings.turnReminderDelayMs);
}

function beginDeckDraw(): boolean {
  if (!view || staged.length || view.mustPlayReason || !canUseStock() || view.drewThisTurn &&
      (view.hand.length < MAX_HAND_CARDS || view.event?.handLimitReached)) return false;
  deckDraw = { released: false };
  deckDraw.requestId = send({ type: "draw" });
  if (deckDraw.requestId === undefined) { deckDraw = undefined; return false; }
  scene?.setLocked(true);
  return true;
}

function releaseDeckDraw(destination?: "discard" | "play"): void {
  if (!deckDraw) return;
  deckDraw.released = true;
  deckDraw.destination = deckDraw.refill === "animating" ? undefined : destination;
  if (deckDraw.response && deckDraw.refill !== "animating") {
    receive(deckDraw.response);
  }
}

function send(command: Command, automatic = false): number | undefined {
  if (paused || busy !== undefined || !worker || replaying || network && !networkReady) return;
  beforeCommand = currentSnapshot();
  if (automatic && beforeCommand) {
    beforeCommand.canceled = false;
    beforeCommand.planned = command.type === "play-queue";
  }
  cancelAutomaticAction();
  pendingCommand = command;
  const request: Request = { requestId: ++requestId, revision: view?.revision ?? 0, command };
  busy = request.requestId;
  updateTurnReminder();
  message = undefined;
  worker.postMessage(JSON.stringify(request));
  updateControls();
  return request.requestId;
}

const isMyTurn = () => view !== undefined && view.turn === view.seat;
const isQueued = () => !!view?.queuedCards.length;
const deckAnimationLocked = () => !replaying && (deckDraw?.refill === "animating" ||
  animationTimer !== undefined && (!!dealPointRoll || !!view?.event?.reshuffles?.length));
const inputReady = () => !paused && (!network || networkReady) && !replaying && busy === undefined && !networkPlay.pending && animationTimer === undefined;
const canUseStock = () => !autoplay && inputReady() && isMyTurn() && !isQueued();
const canDebugShuffle = () => !network && debug && !!view && !view.result && inputReady() && !isQueued();
const canUseDiscard = () => !autoplay && !stopRoundTally && inputReady() &&
  (view?.result ? !network : isMyTurn() && !isQueued() && (staged.length > 0 || !!view?.drewThisTurn || debug));
const canReplay = () => canUseStock() && !!view?.legalLeads.length && !!history.last;

function validQueue(cards: Card[], snapshot: TableView): Card[] {
  const hand = new Set(snapshot.hand.map(card => card.id));
  const queue: Card[] = [];
  for (const card of cards) {
    const previous = queue.at(-1);
    if (!hand.has(card.id) || (previous ? !canFollowInQueue(card, previous) : !snapshot.legalLeads.includes(card.id))) continue;
    queue.push(card);
  }
  return queue;
}

function tapCard(id: number): void {
  if (!view || !canUseStock()) return;
  if (!settings.autoStaged) cancelAutomaticAction();
  const before = staged.map(card => card.id).join(",");
  const index = staged.findIndex(card => card.id === id);
  message = undefined;
  if (index !== -1) {
    staged.splice(index, 1);
    staged = validQueue(staged, view);
  } else {
    const card = view.hand.find(candidate => candidate.id === id);
    if (!card) return;
    const previous = staged.at(-1);
    if (staged.length === PLAY_SLOTS) {
      message = "All 12 play slots are filled.";
    } else if (previous && !canFollowInQueue(card, previous)) {
      message = "Match the rank, or start a new play after an ace or jack.";
    } else if (!previous && !view.legalLeads.includes(card.id)) {
      message = "Lead with a matching rank or suit, or play an eight.";
    } else {
      staged.push(card);
    }
  }
  playCapacity = staged.length ? Math.max(playCapacity, view.visibleDiscard.length + staged.length) : 0;
  if (before !== staged.map(card => card.id).join(",")) stagingChanged();
  else render(true);
}

function stagingChanged(): void {
  cancelAutomaticAction(!settings.autoStaged);
  if (settings.autoStaged) canceledAutomaticRevision = undefined;
  render(true);
  startAutomaticAction();
}

function flickCard(id: number, order?: readonly number[]): void {
  if (!view || !canUseStock()) return;
  const card = view.hand.find(candidate => candidate.id === id);
  if (!card) return;
  if (card.special === "wild" && settings.groupExceptWild) {
    if (view.legalLeads.includes(card.id)) choosePlay([card], true);
    else scene?.returnDraggedCards();
    return;
  }
  const remaining = view.hand.filter(card => !staged.some(queued => queued.id === card.id));
  const previous = staged.at(-1);
  const legal = previous ? remaining.filter(card => canFollowInQueue(card, previous)).map(card => card.id) : view.legalLeads;
  const play = order ? retainedFlickPlay(order, card, remaining, legal, settings) : flickPlay(card, remaining, legal, settings, positionRandom(checkpoint?.seed, view.revision, id));
  if (!play) {
    if (order) scene?.returnDraggedCards();
    else tapCard(id);
    return;
  }
  const commit = (cards: Card[]) => {
    if (!staged.length) { choosePlay(cards, true); return; }
    const combined = [...staged, ...cards];
    if (combined.length > PLAY_SLOTS) { message = "All 12 play slots are filled."; render(false); return; }
    if (!view || validQueue(combined, view).length !== combined.length) return;
    cancelAutomaticAction();
    staged = combined;
    playCapacity = Math.max(playCapacity, view.visibleDiscard.length + staged.length);
    stagingChanged();
  };
  commit(play);
}

function dropCards(ids: number[], destination: "discard" | "play"): void {
  if (!view || !canUseStock()) { scene?.returnDraggedCards(); return; }
  const cards = ids.flatMap(id => view!.hand.filter(card => card.id === id));
  const fromPlay = ids.every(id => staged.some(card => card.id === id));
  if (destination === "play" && fromPlay) { scene?.returnDraggedCards(); return; }
  const combined = destination === "play" ? [...staged, ...cards] : cards;
  if (!cards.length || combined.length > PLAY_SLOTS || validQueue(combined, view).length !== combined.length) {
    scene?.returnDraggedCards();
    return;
  }
  cancelAutomaticAction();
  if (destination === "discard") choosePlay(combined);
  else {
    staged = combined;
    playCapacity = Math.max(playCapacity, view.visibleDiscard.length + staged.length);
    stagingChanged();
  }
}

function clearPlay(): void {
  if (!canUseStock() || !staged.length) return;
  cancelAutomaticAction();
  staged = [];
  playCapacity = 0;
  message = undefined;
  render(true);
}

// A first click can clear the play or pass without starting a double-click draw.
function drawOrPass(allowDraw = true): boolean {
  if (!view || !canUseStock()) return true;
  if (staged.length) {
    clearPlay();
    return true;
  }
  if (view.mustPlayReason) return true;
  const pass = view.drewThisTurn && (view.hand.length < MAX_HAND_CARDS || view.event?.handLimitReached);
  if (!pass && !allowDraw) return false;
  send({ type: pass ? "pass" : "draw" });
  return true;
}

function choosePlay(cards: Card[], direct = false, automatic = false): void {
  if (!view || !canUseStock() || !cards.length) return;
  cancelAutomaticAction();
  const submit = (suit?: Suit) => {
    if (network && !direct) {
      if (canUseStock()) networkPlay.start(cards, suit, send);
      return;
    }
    const command: Command = { type: direct ? "play" : "play-queue", cards: cards.map(card => card.id), ...(suit ? { suit } : {}) };
    send(command, automatic);
  };
  const wild = cards.findIndex(card => card.special === "wild");
  if (wild === -1) {
    submit();
    return;
  }
  const currentSuit = cards[wild - 1]?.suit ?? view.activeSuit;
  const count = cards.length - wild;
  const suits = wildSuitOptions(currentSuit, count);
  if (!view.opponentCount) {
    submit(suits[0]);
    return;
  }
  chooseSuit(suits, submit, settings.autoWildSuit ? automaticWildSuit(view.hand, cards, suits) : undefined);
}

function chooseSuit(suits: readonly Suit[], submit: (suit: Suit) => void, automaticSuit?: Suit): void {
  cancelAutomaticAction();
  const revision = view?.revision;
  const select = (suit: Suit) => {
    suitDialog.close();
    submit(suit);
  };
  const buttons = suits.map(suit => {
    const button = document.createElement("button");
    button.className = "suit-choice";
    if (suit === "hearts" || suit === "diamonds") button.dataset.red = "";
    const symbol = document.createElement("b");
    symbol.textContent = SUIT_SYMBOL[suit];
    symbol.setAttribute("aria-hidden", "true");
    button.append(symbol);
    button.setAttribute("aria-label", suitLabel(suit));
    button.onclick = () => {
      if (!suitDialog.open || !button.isConnected) return;
      select(suit);
    };
    return button;
  });
  element("suit-buttons").replaceChildren(...buttons);
  suitDialog.showModal();
  const titleElement = element("suit-title");
  titleElement.style.fontSize = "";
  let size = parseFloat(getComputedStyle(titleElement).fontSize);
  while (titleElement.scrollWidth > titleElement.clientWidth && size > 12) titleElement.style.fontSize = --size + "px";

  if (!automaticSuit) return;
  const target = buttons[suits.indexOf(automaticSuit)]!;
  const delay = settings.automaticDelayMs;
  const pulseDuration = delay - 150;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.classList.add("automatic-suit");
  target.setAttribute("aria-label", `${suitLabel(automaticSuit)}, cancel automatic selection scheduled in ${delay / 1000} ${delay === 1000 ? "second" : "seconds"}`);
  const selectManually = target.onclick;
  target.onclick = () => {
    cancelAnimationFrame(frame);
    target.classList.remove("automatic-suit");
    target.style.removeProperty("--highlight");
    target.setAttribute("aria-label", suitLabel(automaticSuit));
    target.onclick = selectManually;
  };
  let start: number | undefined;
  const update = (now: number) => {
    if (!suitDialog.open || !target.isConnected || revision !== view?.revision || !canUseStock()) return;
    start ??= now;
    const elapsed = now - start;
    // Ramp from 1.5 to 6.5 Hz, accelerating hardest near the deadline.
    const t = Math.min(elapsed / pulseDuration, 1);
    // Integrate the pulse rate and end at a brightness peak before the solid hold.
    const cycles = (1.5 * t + t ** 2 + t ** 3 - 3.5) * pulseDuration / 1000;
    const intensity = reducedMotion || t === 1 ? 1 : (1 + Math.cos(2 * Math.PI * cycles)) / 2;
    target.style.setProperty("--highlight", `${intensity * 100}%`);
    if (elapsed < delay) frame = requestAnimationFrame(update);
    else select(automaticSuit);
  };
  let frame = requestAnimationFrame(update);
}

function confirmPlay(): void {
  if (!view || stopRoundTally || !canUseDiscard()) return;
  if (view.result) continueRound();
  else if (!staged.length && debug) send({ type: "auto-play" });
  else if (!staged.length) send({ type: "pass" });
  else choosePlay(staged.slice());
}

function continueRound(): void {
  if (!view?.result || view.waitingForOpponent || stopRoundTally || !inputReady()) return;
  if (!network) roundDialog.close();
  send({ type: view.matchResult ? "restart" : "next-round" });
}

function cancelAutomaticAction(suppress = true): void {
  if (automaticFrame !== undefined) cancelAnimationFrame(automaticFrame);
  automaticFrame = undefined;
  automaticPanel.hidden = true;
  automaticSession = undefined;
  if (suppress) canceledAutomaticRevision = view?.revision;
}

function pauseAutomaticAction(): void {
  if (automaticFrame !== undefined) cancelAnimationFrame(automaticFrame);
  automaticFrame = undefined;
  automaticPanel.hidden = true;
}

function automaticCandidate(): AutomaticAction | undefined {
  const planned = automaticSession?.action.type === "play" ? automaticSession.action.cards : [];
  const hasManualPlay = staged.length > 0 && (automaticSession?.revision !== view?.revision ||
    staged.length !== planned.length || staged.some((card, index) => card.id !== planned[index]?.id));
  if (autoplay || !view || view.result || !canUseStock() || menu.matches(":popover-open") ||
      document.querySelector("dialog[open]") || canceledAutomaticRevision === view.revision) return;
  if (settings.autoStaged && staged.length) return { type: "play", cards: staged.slice() };
  if (hasManualPlay) return;
  return automaticActions.next(view, settings, !!network);
}

function startAutomaticAction(): void {
  if (automaticFrame !== undefined) return;
  const action = automaticCandidate();
  if (!action || !view) return;
  const revision = view.revision;
  automaticSession = { revision, action };
  if (action.type === "play" && !staged.length) {
    staged = action.cards.slice();
    playCapacity = view.visibleDiscard.length + staged.length;
    render(true);
  }
  const verb = action.type === "pass" ? "PASS" : action.type === "draw" ? "DRAW" : "PLAY";
  element("automatic-title").textContent = verb;
  element("automatic-progress").style.strokeDashoffset = "1";
  element("automatic-message").textContent = `${verb === "DRAW" ? "Drawing" : verb === "PASS" ? "Passing" : "Playing"} in ${settings.automaticDelayMs / 1000} seconds`;
  automaticPanel.hidden = false;
  // Start on the first painted frame, after the table and deck have settled.
  let started: number | undefined;
  let lastBeat = -1;
  const update = (now: number) => {
    const candidate = automaticCandidate();
    if (revision !== view?.revision || candidate?.type !== action.type ||
        action.type === "play" && (candidate.type !== "play" ||
          candidate.cards.length !== action.cards.length || candidate.cards.some((card, index) => card.id !== action.cards[index]?.id))) { cancelAutomaticAction(false); return; }
    started ??= now;
    const elapsed = now - started;
    const beat = countdownBeat(elapsed);
    if (elapsed < settings.automaticDelayMs && beat !== lastBeat) { feedback.tick(); lastBeat = beat; }
    const progress = Math.min(1, elapsed / settings.automaticDelayMs);
    element("automatic-progress").style.strokeDashoffset = String(1 - progress);
    const text = `${verb === "DRAW" ? "Drawing" : verb === "PASS" ? "Passing" : "Playing"} in ${Math.ceil((1 - progress) * settings.automaticDelayMs / 1000)} seconds`;
    if (element("automatic-message").textContent !== text) element("automatic-message").textContent = text;
    if (progress < 1) { automaticFrame = requestAnimationFrame(update); return; }
    cancelAutomaticAction();
    if (action.type === "play") choosePlay(action.cards, false, true);
    else send({ type: action.type }, true);
  };
  automaticFrame = requestAnimationFrame(update);
}

function showNotice(text: string): void {
  noticeText.textContent = text;
  notice.hidden = !text;
}

function pointUnit(points: number): string {
  return points === 1 ? "point" : "points";
}

function paintRoundPoints(points: number): void {
  roundValue.textContent = String(points);
  element("round-unit").textContent = pointUnit(points);
}

function paintScore(points: number): void {
  score.textContent = String(points);
  score.toggleAttribute("data-negative", points < 0);
}

function roundCardTiming(count: number): { duration: number; stagger: number } {
  const duration = Math.min(340, Math.max(65, 2300 / count)) / settings.animationSpeed;
  return { duration, stagger: duration / 3 };
}

function showRoundReveal(snapshot: TableView, count: number, done: () => void): void {
  const { duration, stagger } = roundCardTiming(Math.max(1, count));
  const stockTime = snapshot.result?.revealedStockCard ? duration : 0;
  const revealEnd = stockTime + (count ? duration + (count - 1) * stagger : 0);
  const paint = (elapsed: number) => scene?.revealRoundCards(snapshot.revision, elapsed, duration, stagger);
  let frame = 0;
  let pause: ReturnType<typeof setTimeout> | undefined;
  let startedAt: number | undefined;
  const cleanup = () => {
    cancelAnimationFrame(frame);
    clearTimeout(pause);
    document.removeEventListener("visibilitychange", onVisibility);
    reducedMotion.removeEventListener("change", onMotion);
    stopRoundTally = undefined;
  };
  const finish = () => {
    cleanup();
    paint(revealEnd);
    done();
  };
  const onVisibility = () => { if (document.hidden) finish(); };
  const onMotion = () => { if (reducedMotion.matches) finish(); };
  if (reducedMotion.matches || document.hidden) { finish(); return; }

  const flip = (now: number) => {
    startedAt ??= now;
    const elapsed = now - startedAt;
    paint(Math.min(elapsed, revealEnd));
    if (elapsed < revealEnd) frame = requestAnimationFrame(flip);
    else pause = setTimeout(finish, 1000);
  };
  stopRoundTally = cleanup;
  document.addEventListener("visibilitychange", onVisibility);
  reducedMotion.addEventListener("change", onMotion);
  frame = requestAnimationFrame(flip);
}

// Reconstruct the pre-round totals from the authoritative result.
function showRoundTally(snapshot: TableView, done: () => void): void {
  const result = snapshot.result;
  const finalScore = snapshot.points[snapshot.seat];
  if (!result || result.winner === "tie" || !result.points || reducedMotion.matches || document.hidden) {
    paintScore(finalScore);
    done();
    return;
  }
  const loser = otherSeat(result.winner);
  const local = loser === snapshot.seat;
  const cards = scene?.scoreCardOrigins(local) ?? [];
  if (!cards.length || cards.length * snapshot.pointsPerCard !== result.points) {
    paintScore(finalScore);
    done();
    return;
  }

  const flights = new Map<Animation, HTMLElement>();
  let launchFrame: number;
  let transferred = 0;
  const paint = () => {
    const match = snapshot.matchResult;
    const displayed = match ? match.points + (match.winner === loser ? result.points - transferred : transferred - result.points) : transferred;
    paintRoundPoints(displayed);
    const remaining = result.points - transferred;
    paintScore(finalScore + (local ? remaining : -remaining));
  };
  const finish = (complete: boolean) => {
    stopRoundTally = undefined;
    document.removeEventListener("visibilitychange", onVisibility);
    reducedMotion.removeEventListener("change", onMotion);
    cancelAnimationFrame(launchFrame);
    for (const [animation, chip] of flights) {
      animation.cancel();
      chip.remove();
    }
    flights.clear();
    transferred = result.points;
    paint();
    if (complete) { cards.forEach(card => card.hide()); done(); }
    else cards.forEach(card => card.restore());
  };
  const onVisibility = () => { if (document.hidden) finish(true); };
  const onMotion = () => { if (reducedMotion.matches) finish(true); };
  document.addEventListener("visibilitychange", onVisibility);
  reducedMotion.addEventListener("change", onMotion);
  stopRoundTally = () => finish(false);
  paint();

  const { duration, stagger } = roundCardTiming(cards.length);
  const fly = (origin: typeof cards[number], start: number) => {
    const chip = origin.artwork();
    chip.className = "tally-card";
    chip.setAttribute("aria-hidden", "true");
    Object.assign(chip.style, { left: origin.x + "px", top: origin.y + "px",
      width: origin.width + "px", height: origin.height + "px" });
    roundDialog.append(chip);
    origin.hide();
    const to = roundValue.getBoundingClientRect();
    const dx = to.x + to.width / 2 - origin.x - origin.width / 2;
    const dy = to.y + to.height / 2 - origin.y - origin.height / 2;
    const animation = chip.animate([0, .25, .5, .75, 1].map(progress => ({
      offset: progress,
      transform: `translate(${dx * progress}px,${dy * progress}px) rotate(${1080 * progress}deg) scale(${1 - .88 * progress})`,
      opacity: 1 - progress ** 1.5,
    })), { duration, easing: "ease-in-out", fill: "forwards" });
    animation.startTime = start;
    flights.set(animation, chip);
    animation.onfinish = () => {
      if (!flights.delete(animation)) return;
      chip.remove();
      transferred += snapshot.pointsPerCard;
      paint();
      feedback.scorePoint(!local);
      if (transferred === result.points) finish(true);
    };
  };
  let startedAt: number | undefined;
  let next = 0;
  const launch = (now: number) => {
    startedAt ??= now;
    // Share the animation clock so late frames do not shift subsequent flights.
    while (next < cards.length && now >= startedAt + stagger * next) {
      fly(cards[next]!, startedAt + stagger * next);
      next++;
    }
    if (next < cards.length) launchFrame = requestAnimationFrame(launch);
  };
  launchFrame = requestAnimationFrame(launch);
}

function announce(): void {
  if (!view) return;
  const rival = network ? "Opponent" : "AI";
  if (!view.result && roundDialog.open) roundDialog.close();
  if (message) {
    showNotice(message);
    status.textContent = message;
    return;
  }
  if (view.result) {
    const result = view.matchResult ?? view.result;
    const match = !!view.matchResult;
    const title = result.winner === "tie" ? match ? "Match tied" : "Round tied" :
      result.winner === view.seat ? match ? "You won the match by" : "You win by" :
        match ? "You lost the match by" : "You lose by";
    const points = result.winner === "tie" ? 0 : result.points;
    element("round-title").textContent = result.winner === "tie" ? title : `${title}…`;
    roundValue.toggleAttribute("data-negative", result.winner !== view.seat && (match || result.winner !== "tie"));
    if (!stopRoundTally) paintRoundPoints(points);
    const wins = element("match-rounds");
    wins.hidden = !match;
    const roundTied = !match && result.winner === "tie";
    element("round-tie-note").hidden = !roundTied;
    roundDialog.setAttribute("aria-describedby", match ? "round-points match-rounds" :
      roundTied ? "round-points round-tie-note" : "round-points");
    wins.textContent = `Rounds won\nYou ${view.roundsWon[view.seat]} · ${rival} ${view.roundsWon[otherSeat(view.seat)]}`;
    showNotice("");
    status.textContent = result.winner === "tie" ? title : `${title} ${points} ${pointUnit(points)}`;
    if (!paused && !animationTimer && announcedResultRevision !== view.revision) {
      announcedResultRevision = view.revision;
      for (const dialog of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) dialog.close();
      if (menu.matches(":popover-open")) menu.hidePopover();
      const snapshot = view;
      nextRound.hidden = true;
      const showResult = () => {
        stopRoundTally = undefined;
        roundDialog.showModal();
        showRoundTally(snapshot, () => {
          if (view?.revision !== snapshot.revision) return;
          paintRoundPoints(points);
          updateControls();
          if (roundDialog.open && !nextRound.disabled) nextRound.focus();
        });
        updateControls();
      };
      const revealCount = snapshot.revealedOpponentHand?.length ?? 0;
      if (revealCount || snapshot.result?.revealedStockCard) {
        showRoundReveal(snapshot, revealCount, showResult);
      } else {
        showResult();
      }
    }
    return;
  }
  showNotice("");
  const turn = isMyTurn() ? autoplay ? "Player AI’s turn" : "Your turn" : `${rival}’s turn`;
  const penalty = view.event?.penalty;
  if (isQueued()) {
    status.textContent = "Playing your queue";
  } else if (view.mustPlayReason && !autoplay) {
    status.textContent = "You must play: your opponent cannot play or draw.";
  } else if (penalty?.count) {
    status.textContent = `${penalty.seat === view.seat ? autoplay ? "Player AI draws" : "You draw" : `${rival} draws`} ${penalty.count}. ${turn}`;
  } else if (!autoplay && isMyTurn() && !view.legalLeads.length) {
    status.textContent = view.drewThisTurn ? "No playable cards. Tap either pile to pass." : "No playable cards. Drawing.";
  } else {
    status.textContent = turn;
  }
}

function updateControls(): void {
  snapshotControls.hidden = !debug || !!network || !view;
  undoButton.disabled = !undoStack.length;
  copyButton.disabled = !checkpoint || busy !== undefined;
  resumeButton.hidden = !paused;
  const host = roundDialog.open ? roundDialog : opponentHand.parentElement!;
  if (roundDialog.open && debug) {
    const rect = opponentHand.getBoundingClientRect();
    snapshotControls.style.top = rect.height ? (rect.top + rect.height / 2) + "px" : "14%";
  } else snapshotControls.style.removeProperty("top");
  if (snapshotControls.parentElement !== host) host.append(snapshotControls);
  const mustPlayToast = element("must-play-toast");
  const mustPlayMessage = view?.mustPlayReason === "opponent-hand-full"
    ? "You must play. Your opponent has no playable cards and their hand is full, so they cannot draw. Drawing and passing are unavailable until you play."
    : "You must play. Your opponent has no playable cards and there are no cards left to draw or reshuffle. Drawing and passing are unavailable until you play.";
  const showMustPlay = !!view?.mustPlayReason && !autoplay && !replaying;
  if (showMustPlay && mustPlayToast.textContent !== mustPlayMessage) mustPlayToast.textContent = mustPlayMessage;
  mustPlayToast.hidden = !showMustPlay;
  const drew = view?.drewThisTurn && isMyTurn();
  stockPile.disabled = !!view?.mustPlayReason && !staged.length || !deckDraw && !canUseStock() && !canDebugShuffle();
  discardPile.disabled = !canUseDiscard();
  const stockAction = staged.length ? "Clear the queued cards"
    : view && drew && (view.hand.length < MAX_HAND_CARDS || view.event?.handLimitReached) ? "Pass your turn using the deck"
    : settings.doubleClickToPickup ? "Activate twice to draw from the deck" : "Draw from the deck";
  stockPile.setAttribute("aria-label", stockAction);
  stockPile.title = view?.mustPlayReason ? mustPlayMessage
    : settings.doubleClickToPickup || staged.length || drew ? stockAction : "Press to reveal a card; release to draw it";
  discardPile.setAttribute("aria-label", view?.result && !network ? "Deal the next round" :
    staged.length ? `Play ${staged.length} queued ${staged.length === 1 ? "card" : "cards"}`
      : debug && !autoplay ? "Play this turn using the AI" : drew ? "Pass your turn using the discard pile" : "Discard pile");
  element("debug-controls").hidden = !debug || !!network;
  element("debug-settings").hidden = !debug || !!network;
  element<HTMLButtonElement>("debug-reshuffle").disabled = !canDebugShuffle();
  element<HTMLButtonElement>("export-game-state").disabled = !debug || !!network || !view || !worker;
  for (const id of ["test-aggressiveness", "test-aggressiveness-eight", "test-losing-round", "test-winning-round", "test-tied-round", "test-wild-suit",
    "test-player-picks-up-cards", "test-opponent-picks-up-cards", "test-remaining-cards-plaque"]) {
    element<HTMLButtonElement>(id).disabled = !debug || !view || !inputReady();
  }
  autoplayCheck.disabled = paused || !view || !!view.matchResult || deckAnimationLocked();
  autoplayCheck.checked = autoplay;
  const continueType = view?.matchResult ? "restart" : "next-round";
  const showRoundAction = !!view?.result && !stopRoundTally;
  const waitingForOpponent = !!network && (view?.waitingForOpponent || pendingCommand?.type === continueType);
  nextRound.textContent = continueType === "restart" ? "New match" : "Next round";
  nextRound.hidden = !showRoundAction || waitingForOpponent;
  nextRound.disabled = nextRound.hidden || !inputReady();
  roundWaiting.hidden = !showRoundAction || !waitingForOpponent;
  restartButton.disabled = paused || replaying || deckAnimationLocked();
  element<HTMLButtonElement>("open-rules").disabled = deckAnimationLocked();
  opponentHand.disabled = deckAnimationLocked();
  replayButton.disabled = !replaying && !canReplay();
  replayButton.toggleAttribute("data-replaying", replaying);
  const replayLabel = replaying ? "Skip to end of instant replay" : "Instant Replay";
  replayButton.setAttribute("aria-label", replayLabel);
  replayButton.title = replayLabel;
}

function showOpponentStatus(snapshot: TableView): void {
  const count = snapshot.opponentCount;
  const label = element("opponent-card-count");
  label.hidden = !settings.showOpponentCardCount || !count || !!snapshot.result || !!view?.result;
  label.textContent = label.hidden ? "" : `${count} ${count === 1 ? "card" : "cards"}`;
  table.toggleAttribute("data-danger", settings.dangerWarning && !snapshot.result &&
    snapshot.opponentCount <= settings.dangerThreshold);
}

let lastTurnView: TableView | undefined;
let turnSweep: { animation: Animation; handOffset?: () => number | undefined } | undefined;

function clearTurnSweep(): void {
  turnSweep?.animation.cancel();
  turnSweep = undefined;
}

function showTurnSweep(snapshot: TableView, animate: boolean, speed: number): void {
  const previous = lastTurnView;
  lastTurnView = snapshot;
  if (previous?.revision === snapshot.revision && previous.seat === snapshot.seat) return;
  clearTurnSweep();
  if (!animate || reducedMotion.matches || !previous || previous.round !== snapshot.round || previous.seat !== snapshot.seat ||
      previous.turn === null || snapshot.turn === null || snapshot.result) return;
  const skipped = snapshot.event?.kind === "play" && snapshot.event.skips === true &&
    snapshot.event.seat === previous.turn && snapshot.turn === previous.turn;
  if (!skipped && previous.turn === snapshot.turn) return;

  const duration = turnSweepDuration(skipped, speed);
  const delay = Math.max(0, tableAnimationTime(snapshot, speed, true) - duration - FRAME_BUFFER);
  const angle = previous.turn === snapshot.seat ? 450 : 270;
  const animation = element("turn-spotlight").animate([
    { "--turn-angle": `${angle}deg` },
    { "--turn-angle": `${angle + (skipped ? 360 : 180)}deg` },
  ], { duration, delay, easing: "ease-in-out", fill: "backwards" });
  turnSweep = { animation, handOffset: skipped ? () => {
    const time = animation.currentTime;
    return typeof time === "number" ? skippedHandOffset(time - delay, duration) : undefined;
  } : undefined };
}

function showTable(snapshot: TableView, queue: Card[], animate: boolean, speed = settings.animationSpeed): void {
  // Settings stay usable without repainting an in-flight deck animation or changing its speed.
  if (deckAnimationLocked() && paintedRevision === snapshot.revision) return;
  const rounds = roundProgress(snapshot);
  element("round-number").textContent = `${rounds.current} of ${rounds.total}`;
  if (announcedResultRevision !== snapshot.revision || !snapshot.result) {
    const award = snapshot.result;
    const before = !paused && award && award.winner !== "tie" && !reducedMotion.matches;
    paintScore(snapshot.points[snapshot.seat] +
      (before ? (snapshot.seat === award.winner ? -award.points : award.points) : 0));
  }
  element("deck-value").textContent = `${snapshot.pointsPerCard} ${snapshot.pointsPerCard === 1 ? "point" : "points"} per card`;
  showTurnSweep(snapshot, animate, speed);
  table.dataset.turnSide = snapshot.result ? "" : snapshot.turn === snapshot.seat ? "player" : "opponent";
  showOpponentStatus(snapshot);
  const seed = checkpoint?.seed;
  scene?.show({
    randomFor: seed === undefined ? undefined : id => positionRandom(seed, snapshot.revision, id),
    handSortingStrategy: settings.handSortingStrategy,
    view: snapshot, staged: queue, locked: autoplay || !inputReady(),
    keepGroupsTogether: settings.keepGroupsTogether,
    targetCardWidth: settings.targetCardWidth,
    flickSettings: { ...settings },
    doubleClickToPickup: settings.doubleClickToPickup,
    replaying,
    dealPointRoll,
    skippedHandOffset: turnSweep?.handOffset,
    playCapacity: queue.length ? Math.max(playCapacity, snapshot.visibleDiscard.length + queue.length) : 0,
  }, animate && !reducedMotion.matches, speed);
  paintedRevision = snapshot.revision;
  table.dataset.revision = String(snapshot.revision);
  table.dataset.turn = String(snapshot.turn ?? "finished");
}

function render(animate: boolean, display = view): void {
  if (!display || replaying || deckDraw) return;
  // A confirmation updates the dialog at the same revision. Keep already tallied cards off the table.
  if (!stopRoundTally && (animate || !display.result || announcedResultRevision !== display.revision)) {
    showTable(display, staged.slice(), animate);
  }
  announce();
  updateControls();
  updateTurnReminder();
}

function replayWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(); return; }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}
const tableTiming = (): TableTiming => ({ ...settings, animate: !reducedMotion.matches });

function sendTiming(): void {
  if (!network) worker?.postMessage(JSON.stringify({ timing: tableTiming() }));
}

async function replayOpponent(): Promise<void> {
  const replay = history.last;
  const live = view;
  if (!live || !replay || !canReplay() || !worker) return;
  cancelAutomaticAction();
  const connection = worker;
  const queue = staged.slice();
  const timing = tableTiming();
  const speed = replaySpeed(timing);
  const controller = new AbortController();
  const { signal } = controller;
  replayController = controller;
  replaying = true;
  replayShield.hidden = false;
  replayShield.focus({ preventScroll: true });
  updateControls();
  worker.postMessage(JSON.stringify({ replay: true }));
  showNotice("");
  status.textContent = "Replaying the last sequence at half speed";
  try {
    showTable(replay.before, [], false);
    await replayWait(300, signal);
    for (const [index, frame] of replay.frames.entries()) {
      if (signal.aborted) return;
      showTable(frame, [], timing.animate, speed);
      await replayWait(replayDelay(frame, timing, index < replay.frames.length - 1), signal);
    }
    if (signal.aborted) return;
    const lastFrame = replay.frames.at(-1)!;
    if (lastFrame.revision !== live.revision) showTable(live, [], false);
    if (!signal.aborted && queue.length) {
      showTable(live, queue, timing.animate, speed);
      await replayWait(timing.animate ? STAGE_FLIGHT / speed + 48 : 0, signal);
    }
  } finally {
    if (worker !== connection) return;
    replayController = undefined;
    replaying = false;
    replayShield.hidden = true;
    worker.postMessage(JSON.stringify({ replay: false }));
    render(false);
    if (canReplay()) replayButton.focus({ preventScroll: true });
  }
}

function receive(response: Response): void {
  let stockRefilled = false;
  let drawDrop: { card: Card; destination: "discard" | "play" } | undefined;
  pendingDrawDiscard = false;
  if (deckDraw && response.requestId === deckDraw.requestId) {
    if (deckDraw.refill === "animating") return;
    const event = response.type === "state" && response.view.event?.kind === "draw" ? response.view.event : undefined;
    const id = event?.seat === response.view.seat ? event.drawnCards?.[0] : undefined;
    const card = response.view.hand.find(card => card.id === id);
    const refill = event?.reshuffles?.[0];
    if (card && refill && view && scene && !deckDraw.released && !deckDraw.refill) {
      const gesture = deckDraw;
      gesture.refill = "animating";
      gesture.response = response;
      updateControls();
      scene.previewStockRefill({
        ...view, stockCount: refill.stockCount, pointsPerCard: refill.pointsAfter,
        event: { kind: "shuffle", seat: view.seat, reshuffles: [refill] },
      }, !reducedMotion.matches, settings.animationSpeed, () => {
        if (deckDraw !== gesture) return;
        gesture.refill = "complete";
        updateControls();
        if (gesture.released) receive(response);
        else scene?.revealStockDraw(card);
      });
      return;
    }
    if (card && !refill) scene?.revealStockDraw(card);
    if (!deckDraw.released) { deckDraw.response = response; return; }
    stockRefilled = deckDraw.refill === "complete";
    const destination = eligibleDrawDrop(card, response.view, staged,
      !refill || stockRefilled ? deckDraw.destination : undefined);
    if (card && destination) drawDrop = { card, destination };
    deckDraw = undefined;
  }
  const acknowledged = response.requestId !== undefined && response.requestId === busy;
  const command = acknowledged ? pendingCommand : undefined;
  if (acknowledged) {
    busy = undefined;
    pendingCommand = undefined;
  }
  const changed = view?.revision !== response.view.revision;
  const frame = (response as Response & { checkpoint?: Checkpoint }).checkpoint;
  if (debug && !network && frame) {
    const before = beforeCommand ?? currentSnapshot();
    if (changed && before) undoStack.push(before);
    checkpoint = frame;
  }
  if (acknowledged && debug) beforeCommand = undefined;
  const wasQueued = !!view?.queuedCards.length;
  if (network && response.view.round === 1 && response.view.event === null &&
      (command?.type === "restart" || !view || view.event !== null || !!view.result)) {
    showHumanOpponentMarker();
  }
  if (network && response.view.event?.kind === "play" && response.view.event.seat !== response.view.seat) {
    dismissHumanOpponentMarker();
  }
  if (changed) {
    cancelAutomaticAction(false);
    canceledAutomaticRevision = undefined;
  }
  automaticActions.record(view, response.view, command);
  history.record(view, response.view);
  const playMessage = debugPlayMessage(view, response.view, debug);
  if (changed) dealPointRoll = reducedMotion.matches ? undefined : tiedDealPointRoll(response.view, view);
  view = response.view;
  if (view.result) showOpponentStatus(view);
  if (playMessage) showDebugToast(playMessage);
  if (changed && !replaying && view.event?.handLimitReached && view.event.seat === view.seat) {
    const toast = element("hand-limit-toast");
    toast.textContent = `You cannot hold more than ${MAX_HAND_CARDS} cards. You must either play or pass. Draw again to pass.`;
    toast.hidden = false;
    clearTimeout(handLimitToastTimer);
    handLimitToastTimer = setTimeout(() => { toast.hidden = true; }, 6000);
  } else if (changed) {
    element("hand-limit-toast").hidden = true;
  }
  if (view.queuedCards.length) {
    staged = view.queuedCards.flatMap(id => view!.hand.filter(card => card.id === id));
  } else if (wasQueued || changed && view.event?.kind !== "shuffle" && (!view.event || view.event.kind !== "draw" || view.event.seat !== view.seat || view.result)) {
    staged = [];
  }
  if (!staged.length) playCapacity = 0;
  message = response.type === "error" ? response.message : undefined;
  if (drawDrop?.destination === "play") {
    staged.push(drawDrop.card);
    playCapacity = Math.max(playCapacity, view.visibleDiscard.length + staged.length);
  } else if (drawDrop?.destination === "discard") {
    // Keep the held card at release until the play response arrives, including a wild suit call.
    // Painting the draw first would make it detour through the hand.
    pendingDrawDiscard = true;
    choosePlay([drawDrop.card], true);
    if (busy === undefined && !suitDialog.open) { pendingDrawDiscard = false; finishReceive(true); }
    return;
  }
  const display = stockRefilled && view.event ? { ...view, event: { ...view.event, reshuffles: undefined } } : view;
  finishReceive(changed, display);
}

function finishReceive(changed: boolean, display = view): void {
  if (!display) return;
  if (changed) stopRoundTally?.();
  if (changed && !replaying) {
    clearTimeout(animationTimer);
    animationTimer = undefined;
    const duration = tableAnimationTime(display, settings.animationSpeed, !reducedMotion.matches, dealPointRoll?.delay);
    if (duration) animationTimer = setTimeout(() => {
      animationTimer = undefined;
      dealPointRoll = undefined;
      if (networkFrames.length) {
        playNetworkFrames();
        return;
      }
      scene?.setLocked(autoplay || !inputReady());
      render(false);
      startAutomaticAction();
    }, duration);
  }
  render(changed, display);
  if (!animationTimer && !networkFrames.length) startAutomaticAction();
}

function playNetworkFrames(): void {
  while (animationTimer === undefined && networkFrames.length) receive(networkFrames.shift()!);
}

function setupSettings(restored?: GameSettings): void {
  if (restored) settings = restored;
  else try {
    settings = readSettings(JSON.parse(localStorage.getItem(settingsKey) ?? "null"));
  } catch {
    // The defaults also work when an offline browser disables storage.
  }
  const handSorting = element<HTMLSelectElement>("hand-sorting-strategy");
  handSorting.value = settings.handSortingStrategy;
  handSorting.onchange = () => {
    settings = readSettings({ ...settings, handSortingStrategy: handSorting.value });
    try {
      localStorage.setItem(settingsKey, JSON.stringify(settings));
    } catch {
      // Changes remain available for the current game.
    }
    if (view && !replaying && animationTimer === undefined) render(true);
  };
  const animation = element<HTMLInputElement>("animation-speed");
  const pause = element<HTMLInputElement>("ai-pause");
  const turnReminderDelay = element<HTMLInputElement>("turn-reminder-delay");
  const danger = element<HTMLInputElement>("danger-warning");
  const targetCardWidth = element<HTMLInputElement>("target-card-width");
  const keepGroups = element<HTMLInputElement>("keep-groups-together");
  const threshold = element<HTMLInputElement>("danger-threshold");
  const groupWild = element<HTMLInputElement>("group-except-wild");
  const groupTwo = element<HTMLInputElement>("group-except-two");
  const automaticDelay = element<HTMLInputElement>("automatic-delay");
  const checks = {
    showOpponentCardCount: "show-opponent-card-count",
    doubleClickToPickup: "double-click-to-pickup",
    autoWildSuit: "auto-wild-suit",
    autoStaged: "auto-staged", autoPass: "auto-pass", autoSingle: "auto-single",
    autoPickupNoEligible: "auto-pickup-no-eligible", autoPickupSameEligible: "auto-pickup-same-eligible",
    autoSingleExcludeWild: "auto-single-exclude-wild", autoSingleExcludeTwo: "auto-single-exclude-two",
    autoSingleExcludeQueen: "auto-single-exclude-queen",
    autoSingleIgnoreExclusionsWhenOpponentEmpty: "auto-single-ignore-exclusions-when-opponent-empty",
    autoSingleSkips: "auto-single-skips",
  } as const;
  for (const [key, id] of Object.entries(checks)) element<HTMLInputElement>(id).checked = settings[key as keyof typeof checks];
  animation.valueAsNumber = ANIMATION_SPEEDS.indexOf(settings.animationSpeed);
  pause.valueAsNumber = settings.aiPauseMs / 1000;
  turnReminderDelay.valueAsNumber = settings.turnReminderDelayMs / 1000;
  danger.checked = settings.dangerWarning;
  targetCardWidth.valueAsNumber = settings.targetCardWidth;
  keepGroups.checked = settings.keepGroupsTogether;
  threshold.valueAsNumber = settings.dangerThreshold;
  groupWild.checked = settings.groupExceptWild;
  groupTwo.checked = settings.groupExceptTwo;
  automaticDelay.valueAsNumber = settings.automaticDelayMs / 1000;
  const updateLabels = () => {
    const seconds = settings.aiPauseMs / 1000;
    element("animation-speed-value").textContent = `${settings.animationSpeed}×`;
    element("ai-pause-value").textContent = `${seconds} s`;
    animation.setAttribute("aria-valuetext", `${settings.animationSpeed} times normal speed`);
    pause.setAttribute("aria-valuetext", `${seconds} ${seconds === 1 ? "second" : "seconds"}`);
    const reminderSeconds = settings.turnReminderDelayMs / 1000;
    element("turn-reminder-delay-value").textContent = `${reminderSeconds} s`;
    turnReminderDelay.setAttribute("aria-valuetext", `${reminderSeconds} seconds`);
    const cards = `${settings.dangerThreshold} ${settings.dangerThreshold === 1 ? "card" : "cards"}`;
    element("danger-threshold-value").textContent = cards;
    threshold.setAttribute("aria-valuetext", cards);
    threshold.disabled = !settings.dangerWarning;
    element("danger-threshold-setting").hidden = !settings.dangerWarning;
    element("target-card-width-value").textContent = `${settings.targetCardWidth} dpi`;
    targetCardWidth.setAttribute("aria-valuetext", `${settings.targetCardWidth} dpi`);
    for (const id of [checks.autoPickupNoEligible, checks.autoPickupSameEligible]) {
      element<HTMLInputElement>(id).disabled = settings.doubleClickToPickup;
    }
    element("auto-single-options").hidden = !settings.autoSingle;
    const cancelSeconds = settings.automaticDelayMs / 1000;
    element("automatic-delay-value").textContent = `${cancelSeconds} s`;
    automaticDelay.setAttribute("aria-valuetext", `${cancelSeconds} ${cancelSeconds === 1 ? "second" : "seconds"}`);
  };
  const updateSettings = () => {
    settings = readSettings({
      handSortingStrategy: handSorting.value,
      animationSpeed: ANIMATION_SPEEDS[animation.valueAsNumber],
      aiPauseMs: pause.valueAsNumber * 1000,
      turnReminderDelayMs: turnReminderDelay.valueAsNumber * 1000,
      dangerWarning: danger.checked,
      targetCardWidth: targetCardWidth.valueAsNumber,
      keepGroupsTogether: keepGroups.checked,
      dangerThreshold: threshold.valueAsNumber,
      groupExceptWild: groupWild.checked,
      groupExceptTwo: groupTwo.checked,
      ...Object.fromEntries(Object.entries(checks).map(([key, id]) => [key, element<HTMLInputElement>(id).checked])),
      automaticDelayMs: automaticDelay.valueAsNumber * 1000,
    });
    updateLabels();
    cancelAutomaticAction(false);
    canceledAutomaticRevision = undefined;
    clearTurnReminder();
    sendTiming();
    if (view && !replaying) { showOpponentStatus(view); render(true); }
    try {
      localStorage.setItem(settingsKey, JSON.stringify(settings));
    } catch {
      // Changes remain available for the current game.
    }
  };
  updateLabels();
  animation.oninput = pause.oninput = turnReminderDelay.oninput = threshold.oninput = automaticDelay.oninput = updateSettings;
  for (const input of [danger, groupWild, groupTwo, ...Object.values(checks).map(id => element<HTMLInputElement>(id))]) {
    input.onchange = updateSettings;
  }
  keepGroups.onchange = targetCardWidth.oninput = () => {
    updateSettings();
    render(true);
  };
  if (!restored) reducedMotion.addEventListener("change", () => {
    if (reducedMotion.matches) clearTurnSweep();
    sendTiming();
  });
}

function setupDialogs(): void {
  const changed = () => {
    syncAutoplayPause();
    if (menu.matches(":popover-open") || document.querySelector("dialog[open]")) pauseAutomaticAction();
    else startAutomaticAction();
    updateTurnReminder();
  };
  const observer = new MutationObserver(changed);
  for (const dialog of document.querySelectorAll("dialog")) observer.observe(dialog, { attributes: true, attributeFilter: ["open"] });
  menu.addEventListener("beforetoggle", event => {
    if ((event as ToggleEvent).newState === "open") {
      pauseAutomaticAction();
      if (autoplay) worker?.postMessage(JSON.stringify({ paused: true }));
    }
  });
  menu.addEventListener("toggle", changed);
  roundDialog.addEventListener("cancel", event => event.preventDefault());
  roundDialog.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); }
  });
  roundDialog.addEventListener("close", () => {
    if (!paused && !roundDialog.open && view?.result && busy === undefined && (networkReady || !network)) roundDialog.showModal();
  });
  element("open-rules").onclick = () => {
    menu.hidePopover();
    rulesDialog.showModal();
  };
  element("open-settings").onclick = () => {
    menu.hidePopover();
    settingsDialog.showModal();
  };
  element("network-button").onclick = () => { menu.hidePopover(); void startNetwork(); };
  element("cancel-network").onclick = () => startLocal();
  element("network-offline").onclick = () => startLocal();
  networkDialog.addEventListener("cancel", event => { event.preventDefault(); startLocal(); });
  element("copy-network").onclick = async () => {
    const input = element<HTMLInputElement>("network-link");
    try { await navigator.clipboard.writeText(input.value); element("copy-network").textContent = "Copied"; }
    catch { input.focus(); input.select(); element("network-status").textContent = "Select and copy the invitation link."; }
  };
  element("share-network").hidden = !navigator.share;
  element("share-network").onclick = async () => {
    try { await navigator.share({ title: "Crazy Eights", url: element<HTMLInputElement>("network-link").value }); } catch { /* Share can be cancelled. */ }
  };
  restartButton.onclick = () => {
    menu.hidePopover();
    cancelAutomaticAction();
    restartDialog.showModal();
  };
  element("confirm-restart").onclick = () => {
    restartDialog.close();
    if (network) startLocal();
    else send({ type: "restart" });
  };
  const loadDebugScenario = (command: Extract<Command, { type: "debug-aggressiveness" | "debug-round-result" | "debug-pickup-cards" | "debug-wild-suit" | "debug-remaining-cards-plaque" }>) => {
    if (network || !debug || !view || !inputReady()) return;
    if (autoplay) setAutoplay(false);
    staged = [];
    playCapacity = 0;
    settingsDialog.close();
    send(command);
  };
  element("test-aggressiveness").onclick = () => loadDebugScenario({ type: "debug-aggressiveness", opponentCards: 1 });
  element("test-aggressiveness-eight").onclick = () => loadDebugScenario({ type: "debug-aggressiveness", opponentCards: 8 });
  element("test-losing-round").onclick = () => loadDebugScenario({ type: "debug-round-result", outcome: "loss" });
  element("test-winning-round").onclick = () => loadDebugScenario({ type: "debug-round-result", outcome: "win" });
  element("test-wild-suit").onclick = () => loadDebugScenario({ type: "debug-wild-suit" });
  element("test-tied-round").onclick = () => loadDebugScenario({ type: "debug-round-result", outcome: "tie" });
  element("test-player-picks-up-cards").onclick = () => loadDebugScenario({ type: "debug-pickup-cards", recipient: "player" });
  element("test-opponent-picks-up-cards").onclick = () => loadDebugScenario({ type: "debug-pickup-cards", recipient: "opponent" });
  element("test-remaining-cards-plaque").onclick = () => loadDebugScenario({ type: "debug-remaining-cards-plaque" });
  element("export-game-state").onclick = () => {
    if (!debug || network || !view || !worker) return;
    worker.postMessage(JSON.stringify({ exportGameState: true }));
  };
  element("copy-game-state").onclick = async () => {
    const json = element<HTMLTextAreaElement>("game-state-json");
    const status = element("game-state-copy-status");
    try {
      await navigator.clipboard.writeText(json.value);
      status.textContent = "Copied to clipboard.";
    } catch {
      json.focus();
      json.select();
      status.textContent = "Clipboard unavailable. Select and copy the JSON manually.";
    }
  };
  element("test-vibration").onclick = () => {
    if (!debug) return;
    const result = element("vibration-test-result");
    result.textContent = feedback.testVibration();
    result.hidden = false;
  };
  for (const button of document.querySelectorAll<HTMLButtonElement>("dialog [data-close]")) {
    button.onclick = () => button.closest("dialog")?.close();
  }
}

function autoplayPaused(): boolean {
  return autoplay && (menu.matches(":popover-open") || !!document.querySelector("dialog[open]"));
}

function syncAutoplayPause(): void {
  worker?.postMessage(JSON.stringify({ paused: autoplayPaused() }));
}

function setAutoplay(enabled: boolean): void {
  autoplay = enabled && debug;
  cancelAutomaticAction();
  const clear = autoplay && staged.length > 0 && !isQueued();
  const holdMs = clear && !reducedMotion.matches ? STAGE_FLIGHT / settings.animationSpeed + 48 : 0;
  if (clear) { staged = []; playCapacity = 0; }
  worker?.postMessage(JSON.stringify({ autoplay, paused: autoplayPaused(), holdMs }));
  if (clear) render(true);
  else { announce(); updateControls(); scene?.setLocked(autoplay || !inputReady()); }
}

function toggleDebug(): void {
  if (network) return;
  if (paused || replaying || deckAnimationLocked()) return;
  debug = !debug;
  undoStack.length = 0;
  checkpoint = beforeCommand = undefined;
  worker?.postMessage(JSON.stringify({ debug }));
  if (!debug && autoplay) setAutoplay(false);
  updateControls();
  showDebugStatus();
}

function showDebugStatus(): void {
  showDebugToast(`Debug mode ${debug ? "on" : "off"}`);
}

function setupDebug(): void {
  let opponentPointer = "";
  let lastTap: { time: number; x: number; y: number; pointerType: string } | undefined;
  opponentHand.onpointerdown = event => {
    if (!event.isPrimary) return;
    opponentPointer = event.pointerType;
    if (lastTap?.pointerType !== opponentPointer) lastTap = undefined;
  };
  opponentHand.onpointercancel = () => { lastTap = undefined; };
  opponentHand.onpointerup = event => {
    if (!event.isPrimary || event.pointerType === "mouse") return;
    const now = performance.now();
    const tappedTwice = lastTap?.pointerType === event.pointerType &&
      now - lastTap.time <= 450 &&
      Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) <= 30;
    if (tappedTwice) {
      lastTap = undefined;
      toggleDebug();
    } else {
      lastTap = { time: now, x: event.clientX, y: event.clientY, pointerType: event.pointerType };
    }
  };
  opponentHand.ondblclick = () => { if (opponentPointer === "mouse") toggleDebug(); };
  element("debug-reshuffle").onclick = () => {
    if (canDebugShuffle()) send({ type: "debug-reshuffle" });
  };
  autoplayCheck.onchange = () => setAutoplay(autoplayCheck.checked);
}

function currentSnapshot(): DebugSnapshot | undefined {
  if (network || !debug || !view || !checkpoint || checkpoint.match.revision !== view.revision) return;
  return { ...checkpoint, settings, autoplay, staged: staged.map(card => card.id), capacity: playCapacity,
    automatic: automaticActions.save(), canceled: canceledAutomaticRevision === view.revision,
    planned: automaticSession?.action.type === "play" };
}

function restorePosition(snapshot: DebugSnapshot): void {
  if (!debug || network) return;
  // Retire the entire worker, including pending timers and any replies already in transit.
  resetSession(true);
  scene?.resetPosition();
  paused = true;
  const { match, pickup, seed, manualDraw } = snapshot;
  checkpoint = { match, pickup, seed, manualDraw };
  autoplay = snapshot.autoplay;
  setupSettings(snapshot.settings);
  worker = new LocalServer();
  bindConnection();
  worker.postMessage(JSON.stringify({ debug: true }));
  sendTiming();
  worker.postMessage(JSON.stringify({ restore: checkpoint, autoplay }));
  view = GameServer.restoreLocalDebug(checkpoint, new DebugRandom(seed).index, autoplay).view(0);
  staged = snapshot.staged.map(id => view!.hand.find(card => card.id === id)!);
  playCapacity = snapshot.capacity;
  automaticActions.restore(snapshot.automatic);
  canceledAutomaticRevision = snapshot.canceled ? view.revision : undefined;
  if (snapshot.planned) automaticSession = { revision: view.revision, action: { type: "play", cards: staged.slice() } };
  message = undefined;
  render(false);
}

function setupSnapshots(): void {
  undoButton.onclick = () => {
    if (!debug || network) return;
    const before = undoStack.pop();
    if (before) restorePosition(before);
  };
  copyButton.onclick = async () => {
    const snapshot = currentSnapshot();
    if (!snapshot) return;
    const url = snapshotUrl(location.href, snapshot);
    try {
      await navigator.clipboard.writeText(url);
      showDebugToast("State link copied");
    } catch {
      window.prompt("Copy this game state link", url);
    }
  };
  resumeButton.onclick = () => {
    if (!paused || network || !debug || !view) return;
    paused = false;
    worker?.postMessage(JSON.stringify({ resume: true }));
    if (view.result) {
      announcedResultRevision = view.revision;
      roundDialog.showModal();
    }
    render(false);
    startAutomaticAction();
  };
}

async function start(): Promise<void> {
  const hasState = new URLSearchParams(location.hash.slice(1)).has("state");
  let initial: DebugSnapshot | undefined;
  if (hasState) {
    try {
      initial = decodeSnapshot(location.hash);
      debug = true;
    } catch { /* Report after local initialization clears old toasts. */ }
  }
  setupSnapshots();
  setupDialogs();
  setupSettings();
  feedback.setup();
  setupPwa();
  setupDebug();
  if (debug && !hasState) showDebugStatus();
  discardPile.onclick = confirmPlay;
  nextRound.onclick = continueRound;

  element("cancel-automatic").onclick = () => cancelAutomaticAction();
  table.addEventListener("contextmenu", event => event.preventDefault());
  table.addEventListener("selectstart", event => event.preventDefault());
  menuShield.onpointerup = menuShield.onclick = () => {
    if (menu.matches(":popover-open")) menu.hidePopover();
  };
  replayShield.onpointerdown = replayShield.onclick = () => replayController?.abort();
  replayShield.onkeydown = event => {
    if (event.key === "Escape") replayController?.abort();
  };
  replayButton.onclick = () => {
    if (replaying) replayController?.abort();
    else void replayOpponent();
  };
  let incomingInvitation: Invitation | undefined;
  let tableReady = false;
  if (!hasState) setupInvitationLinks(invite => {
    if (tableReady) void startNetwork(invite);
    else incomingInvitation = invite;
  });
  await document.fonts.load("700 14px Barlow Condensed");
  if (!initial) startLocal(false);
  if (hasState && !initial) showDebugToast("Invalid or incompatible state link. Starting a local game.");

  const density = Math.min(window.devicePixelRatio || 1, 3);
  scene = new CardTable(table, element("card-targets"), stockPile, discardPile, replayButton, automaticPanel, opponentHand, {
    tapCard, flickCard, dropCards, beginDeckDraw, releaseDeckDraw, deckClick: drawOrPass, playQueue: confirmPlay, clearPlay, suitTick: sound => feedback.suitTick(sound),
    fireRumble: duration => feedback.fireRumble(duration), stopFireRumble: () => feedback.stopFireRumble(),
    pickupThud: strength => feedback.pickupThud(strength),
    shuffleRiffle: () => feedback.shuffleRiffle(),
    pointRatchet: duration => feedback.pointRatchet(duration),
    stopPointRatchet: () => feedback.stopPointRatchet(),
    tableSlam: (score, shakeMs) => feedback.tableSlam(score, shakeMs),
    stopImpactVibration: () => feedback.stopImpactVibration(),
    powerPulse: (score, intensity) => feedback.powerPulse(score, intensity),
    stopPowerSounds: () => feedback.stopPowerSounds(),
    ready: () => {
      tableReady = true;
      if (initial) { restorePosition(initial); initial = undefined; return; }
      const hosted = hasState || incomingInvitation ? undefined : getHostedMatch();
      if (incomingInvitation || hosted) void startNetwork(incomingInvitation, hosted);
      else send({ type: "snapshot" });
    },
  }, density);
  new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    transparent: true,
    scale: { mode: Phaser.Scale.NONE, width: parent.clientWidth, height: parent.clientHeight, autoRound: true },
    input: { mouse: false, touch: false, keyboard: false },
    scene,
  });
}

function resetSession(keepUndo = false): void {
  if (!keepUndo) undoStack.length = 0;
  paused = false;
  checkpoint = beforeCommand = undefined;
  automaticActions.restore();
  clearTurnReminder();
  snapshotControls.hidden = true;
  element("hand-limit-toast").hidden = true;
  if (keepUndo) element("debug-toast").hidden = true;
  stopRoundTally?.();
  replayController?.abort();
  replayController = undefined;
  replaying = false;
  replayShield.hidden = true;
  cancelAutomaticAction(false);
  canceledAutomaticRevision = undefined;
  clearTimeout(animationTimer);
  animationTimer = undefined;
  dealPointRoll = undefined;
  if (network) network.leaveMatch();
  else worker?.terminate();
  worker = undefined;
  network = undefined;
  activeInvitation = undefined;
  networkReady = false;
  view = undefined;
  deckDraw = undefined;
  pendingDrawDiscard = false;
  busy = pendingCommand = undefined;
  networkPlay.reset();
  networkFrames.length = 0;
  staged = [];
  playCapacity = 0;
  autoplay = false;
  history.reset();
  lastTurnView = undefined;
  clearTurnSweep();
  clearHumanOpponentMarker();
  announcedResultRevision = paintedRevision = undefined;
  for (const dialog of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) dialog.close();
}

function startLocal(snapshot = true): void {
  ++networkGeneration;
  resetSession();
  history.network = false;
  window.history.replaceState(null, "", location.pathname + location.search);
  worker = new LocalServer();
  bindConnection();
  worker.postMessage(JSON.stringify({ debug }));
  sendTiming();
  if (snapshot) send({ type: "snapshot" });
}

async function startNetwork(invite?: Invitation, hosted?: HostedMatch): Promise<void> {
  // A launch can arrive through both hashchange and launchQueue. Join it once.
  if (invite && network && activeInvitation && invite.room === activeInvitation.room &&
    invite.password === activeInvitation.password) return;
  const generation = ++networkGeneration;
  resetSession();
  showHumanOpponentMarker();
  activeInvitation = invite;
  debug = false;
  history.network = true;
  element("network-invitation").hidden = true;
  element("network-offline").hidden = true;
  element("cancel-network").hidden = false;
  element("copy-network").textContent = "Copy link";
  element("network-status").textContent = invite ? "Joining the match…" : "Creating invitation…";
  networkDialog.showModal();
  const invitation = invite ?? (hosted ? { room: hosted.room, password: hosted.password }
    : { room: crypto.randomUUID(), password: crypto.randomUUID() });
  if (invite) window.history.replaceState(null, "", invitationUrl(location.href, invite));
  try {
    const connection = new NetworkConnection(invitation, !invite, {
      connected: () => {
        if (generation !== networkGeneration) return;
        networkReady = true;
        networkDialog.close();
        updateControls();
        scene?.setLocked(!inputReady());
      },
      waiting: text => {
        if (generation !== networkGeneration) return;
        networkReady = false;
        cancelAutomaticAction();
        deckDraw = undefined;
        busy = pendingCommand = undefined;
        networkPlay.reset();
        networkFrames.length = 0;
        element("network-status").textContent = text;
        if (view) element("network-invitation").hidden = true;
        if (!networkDialog.open) networkDialog.showModal();
        updateControls();
        scene?.setLocked(true);
      },
      disconnected: text => {
        if (generation !== networkGeneration) return;
        activeInvitation = undefined;
        networkReady = false;
        replayController?.abort();
        cancelAutomaticAction();
        deckDraw = undefined;
        busy = pendingCommand = undefined;
        networkPlay.reset();
        networkFrames.length = 0;
        for (const dialog of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) dialog.close();
        element("network-status").textContent = text;
        element("network-invitation").hidden = true;
        element("cancel-network").hidden = true;
        element("network-offline").hidden = false;
        networkDialog.showModal();
        updateControls();
        scene?.setLocked(true);
      },
    }, hosted?.credential);
    network = connection;
    worker = connection;
    bindConnection();
    if (!invite) {
      const created = await connection.getInvitation();
      if (generation !== networkGeneration) return;
      activeInvitation = created;
      element<HTMLInputElement>("network-link").value = invitationUrl(location.href, created);
      element("network-invitation").hidden = false;
      element("network-status").textContent = "Waiting for your opponent…";
    }
    updateControls();
  } catch (error) {
    if (generation !== networkGeneration) return;
    if (activeInvitation || !element("cancel-network").hidden) {
      element("network-status").textContent = error instanceof Error ? error.message : "Couldn’t start the connection.";
    }
  }
}

function bindConnection(): void {
  const connection = worker!;
  connection.onmessage = ({ data }) => {
    if (worker !== connection) return;
    const response = JSON.parse(data) as Response | { type: "debug-export"; state: ReturnType<GameServer["exportDebugState"]> };
    if (response.type === "debug-export") {
      if (!debug || network) return;
      element<HTMLTextAreaElement>("game-state-json").value = JSON.stringify({
        formatVersion: 1, exportedAt: new Date().toISOString(), mode: "ai",
        game: response.state,
        client: { staged, playCapacity, settings, replaying },
      }, null, 2);
      element("game-state-copy-status").textContent = "";
      if (!gameStateDialog.open) gameStateDialog.showModal();
      return;
    }
    if (replaying) replayController?.abort();
    if (network) {
      const frame = networkPlay.acknowledge(response, (command, revision) => {
        const id = ++requestId;
        connection.postMessage(JSON.stringify({ requestId: id, revision, command } satisfies Request));
        return id;
      });
      networkFrames.push(frame);
      playNetworkFrames();
    } else {
      receive(response);
    }
  };
  connection.onerror = () => {
    if (worker !== connection) return;
    cancelAutomaticAction();
    stockPile.disabled = true;
    discardPile.disabled = true;
    const error = "The game couldn’t continue. Reload to try again.";
    showNotice(error);
    status.textContent = error;
  };

}

void start().catch(error => {
  const message = "The table couldn’t load. Reload to try again.";
  showNotice(message);
  status.textContent = message;
  console.error(error);
});
