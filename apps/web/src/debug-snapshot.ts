import { GameServer, standardDeck } from "@crazy-eights/game-server";
import { MAX_HAND_CARDS, PLAY_SLOTS, SUITS, type Card, type PlayedCard } from "@crazy-eights/protocol";
import type { AutomaticActions } from "./automatic-actions.ts";
import { DEFAULT_SETTINGS, readSettings, type GameSettings } from "./settings.ts";

export type Checkpoint = ReturnType<GameServer["saveLocalDebug"]> & { seed: number; manualDraw: boolean };
export interface DebugSnapshot extends Checkpoint {
  settings: GameSettings;
  autoplay: boolean;
  staged: number[];
  capacity: number;
  automatic: ReturnType<AutomaticActions["save"]>;
  canceled: boolean;
  planned: boolean;
}

// Mulberry32. Save the accumulator, not the last output.
export class DebugRandom {
  state: number;
  constructor(seed = crypto.getRandomValues(new Uint32Array(1))[0]!) { this.state = seed; }

  index = (limit: number): number => {
    let n = this.state = (this.state + 0x6d2b79f5) >>> 0;
    n = Math.imul(n ^ n >>> 15, n | 1);
    n ^= n + Math.imul(n ^ n >>> 7, n | 61);
    return Math.floor(((n ^ n >>> 14) >>> 0) / 2 ** 32 * limit);
  };
}

// Redraws and abandoned drags must never advance the deal/shuffle stream.
export function positionRandom(seed: number | undefined, revision: number, card: number) {
  if (seed === undefined) return Math.random;
  const rng = new DebugRandom((seed ^ Math.imul(revision, 53) ^ card) >>> 0);
  return () => rng.index(2 ** 32) / 2 ** 32;
}

const deck = standardDeck();
const id = (card: Card) => card.id;
const keys = Object.keys(DEFAULT_SETTINGS).sort() as (keyof GameSettings)[];

export function snapshotUrl(base: string, snapshot: DebugSnapshot): string {
  const { match, settings, ...rest } = snapshot;
  const { hands, stock, discard, lastPlay, event, ...fields } = match;
  const data = {
    v: 1, ...rest, settings: keys.map(key => settings[key]),
    match: { ...fields, hands: hands.map(hand => hand.map(id)), stock: stock.map(id), discard: discard.map(id),
      lastPlay: lastPlay.map(id), called: lastPlay.at(-1)?.calledSuit,
      event: event && { ...event, cards: undefined } },
  };
  const url = new URL(base);
  url.search = "";
  url.hash = "state=" + btoa(JSON.stringify(data)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return url.href;
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Invalid game state");
}
const seat = (n: unknown) => n === 0 || n === 1;
const count = (n: number, max = 1_000_000) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const pair = (a: number[]) => Array.isArray(a) && a.length === 2;
const points = (n: number) => [1, 2, 4, 8, 16].includes(n);
function ids(list: number[], max = 52) {
  check(Array.isArray(list) && list.length <= max && list.every(n => count(n, 51)) && new Set(list).size === list.length);
  return list;
}
const cards = (list: number[]) => ids(list).map(n => deck[n]!);

export function decodeSnapshot(hash: string): DebugSnapshot {
  check(hash.length < 8192 && /^#state=[A-Za-z0-9_-]+$/.test(hash));
  const data = JSON.parse(atob(hash.slice(7).replaceAll("-", "+").replaceAll("_", "/")));
  check(data.v === 1 && Array.isArray(data.settings) && data.settings.length === keys.length);
  const settings = readSettings(Object.fromEntries(keys.map((key, i) => [key, data.settings[i]])));
  check(keys.every((key, i) => settings[key] === data.settings[i]));
  const { seed, manualDraw, autoplay, capacity, staged, automatic, canceled, planned, pickup } = data;
  check(count(seed, 0xffffffff) && count(capacity, PLAY_SLOTS + 4));
  check([manualDraw, autoplay, canceled, planned].every(v => typeof v === "boolean"));
  const m = data.match;
  check(pair(m.hands) && m.hands.every(Array.isArray));
  const hands: [Card[], Card[]] = [cards(m.hands[0]), cards(m.hands[1])];
  check(hands.every(h => h.length <= MAX_HAND_CARDS));
  check(Array.isArray(m.stock) && Array.isArray(m.discard) && Array.isArray(m.lastPlay));
  // Debug reshuffle deliberately discards unconsumed stock.
  ids([...m.hands[0], ...m.hands[1], ...m.stock, ...m.discard, ...m.lastPlay]);
  const lastPlay: PlayedCard[] = cards(m.lastPlay);
  check(count(m.lastPlaySize, lastPlay.length) && m.lastPlaySize > 0 && lastPlay.length <= 4);
  if (m.called !== undefined) {
    check(SUITS.includes(m.called) && lastPlay.at(-1)!.special === "wild");
    lastPlay[lastPlay.length - 1] = { ...lastPlay.at(-1)!, calledSuit: m.called };
  }
  // Whitelist the fields passed to the match constructor. Never assign arbitrary URL keys.
  const match: Checkpoint["match"] = {
    hands, stock: cards(m.stock), discard: cards(m.discard), lastPlay,
    lastPlaySize: m.lastPlaySize, lastPlaySeat: m.lastPlaySeat, points: m.points, roundsWon: m.roundsWon,
    roundStartingPpc: m.roundStartingPpc, pointsPerCard: m.pointsPerCard, matchResult: m.matchResult,
    revision: m.revision, round: m.round, turn: m.turn, first: m.first, nextFirst: m.nextFirst,
    drewThisTurn: m.drewThisTurn, passesWithoutProgress: m.passesWithoutProgress,
    ...(m.wentOutAfterSkip === true ? { wentOutAfterSkip: true } : {}),
    event: m.event, result: m.result, queued: m.queued,
  };
  check(seat(match.turn) && seat(match.first) && [match.lastPlaySeat, match.nextFirst].every(n => n === null || seat(n)));
  check(count(match.round) && match.round && count(match.revision) && match.revision >= match.round &&
    typeof match.drewThisTurn === "boolean" && count(match.passesWithoutProgress));
  check(points(match.pointsPerCard) && points(match.roundStartingPpc) && pair(match.points) &&
    match.points.every(n => count(Math.abs(n))) && match.points[0] === -match.points[1] &&
    pair(match.roundsWon) && match.roundsWon.every(n => count(n)));
  for (const result of [match.result, match.matchResult]) {
    if (result !== null) check((seat(result.winner) || result.winner === "tie") && count(result.points));
  }
  if (match.matchResult) check(match.result && pair(match.matchResult.roundsWon) &&
    match.matchResult.roundsWon.every((n, i) => n === match.roundsWon[i]));
  const e = match.event;
  if (e !== null) {
    check(seat(e.seat) && ["play", "draw", "pass", "shuffle"].includes(e.kind) && e.cards === undefined);
    if (e.kind === "play") e.cards = lastPlay.slice(-match.lastPlaySize);
    if (e.drawnCards !== undefined) ids(e.drawnCards, MAX_HAND_CARDS);
    if (e.penalty !== undefined) check(seat(e.penalty.seat) && count(e.penalty.count, MAX_HAND_CARDS));
    if (e.reshuffles !== undefined) check(Array.isArray(e.reshuffles) && e.reshuffles.length <= 1 &&
      e.reshuffles.every(r => count(r.drawIndex, 26) && count(r.stockCount, 52) && points(r.pointsBefore) && points(r.pointsAfter)));
    for (const n of [e.aggressiveness, e.drawCount]) check(n === undefined || count(n, 26));
    for (const flag of [e.burnsPreviousPlay, e.handLimitReached, e.skips]) check(flag === undefined || typeof flag === "boolean");
  }
  check(ids(staged, PLAY_SLOTS).every(n => m.hands[0].includes(n)));
  check(!planned || staged.length > 0);
  check(!match.queued || !match.result);
  check(match.result || hands[match.turn].length > 0);
  if (automatic.leads !== null) ids(automatic.leads, MAX_HAND_CARDS);
  check(automatic.pass === null || automatic.pass === match.revision);
  const snapshot = { match, pickup, seed, manualDraw, settings, autoplay, staged, capacity, automatic, canceled, planned };
  // Exercise pending moves on a disposable copy so malformed queues cannot fail later in the worker.
  if (match.queued !== null || pickup !== null) {
    check(!match.result && !(match.queued && pickup));
    const game = GameServer.restoreLocalDebug(snapshot, new DebugRandom(seed).index, autoplay);
    if (match.queued) {
      const { seat, moves } = match.queued;
      check(seat === 0 && match.turn === seat && Array.isArray(moves) && moves.length && moves.length <= PLAY_SLOTS);
      check(moves.every(move => move.type === "play" && ids(move.cards, 4).length && (!move.suit || SUITS.includes(move.suit))));
      check(JSON.stringify(game.view(0).queuedCards) === JSON.stringify(staged));
      for (const _ of moves) check(game.automaticMove === "queued" && game.stepAutomatic());
    } else {
      check(pickup.seat === 1 && match.turn === 1 && ids(pickup.cards, 4).length && game.stepComputer());
    }
  }
  return snapshot;
}
