import assert from "node:assert/strict";
import test from "node:test";
import { GameServer } from "@crazy-eights/game-server";
import type { Command } from "@crazy-eights/protocol";
import { DebugRandom, decodeSnapshot, snapshotUrl, type DebugSnapshot } from "../src/debug-snapshot.ts";
import { DEFAULT_SETTINGS } from "../src/settings.ts";

const base = "https://jhusain.github.io/crazy-cards/";
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
function capture(game: GameServer, rng: DebugRandom, autoplay = false): DebugSnapshot {
  return { ...game.saveLocalDebug(), seed: rng.state, manualDraw: false,
    settings: { ...DEFAULT_SETTINGS, handSortingStrategy: "anupa", autoPickupSameEligible: true },
    autoplay, staged: game.view(0).queuedCards, capacity: 0, automatic: { leads: null, pass: null },
    canceled: false, planned: false };
}
function command(game: GameServer, command: Command) {
  const result = JSON.parse(game.handleJSON(0, JSON.stringify({ requestId: 1, revision: game.view(0).revision, command })));
  assert.equal(result.type, "state", result.message);
}
function roundTrip(snapshot: DebugSnapshot, lengths: number[] = []) {
  const url = snapshotUrl(base + "?debug=true#old", snapshot);
  assert.match(url, /^https:\/\/jhusain.github.io\/crazy-cards\/#state=[A-Za-z0-9_-]+$/);
  lengths.push(url.length);
  const loaded = decodeSnapshot(new URL(url).hash);
  assert.deepEqual(json(loaded), json(snapshot));
  const rng = new DebugRandom(loaded.seed);
  const game = GameServer.restoreLocalDebug(loaded, rng.index, loaded.autoplay);
  assert.equal(rng.state, loaded.seed);
  return { game, rng };
}

test("complete seeded matches round-trip and reproduce every AI action, shuffle and deal", () => {
  const lengths: number[] = [];
  for (let seed = 0; seed < 20; seed++) {
    const rng = new DebugRandom(seed);
    const game = new GameServer(1, rng.index, true);
    game.setDebug(true);
    for (let i = 0; i < 2000; i++) {
      const restored = roundTrip(capture(game, rng, true), lengths);
      const view = game.view(0);
      if (view.matchResult) break;
      for (const server of [game, restored.game]) {
        if (view.result) command(server, { type: "next-round" });
        else assert(server.stepAutomatic());
      }
      assert.equal(rng.state, restored.rng.state);
      assert.deepEqual(json(game.saveMatch()), json(restored.game.saveMatch()));
    }
    assert(game.view(0).matchResult);
  }
  lengths.sort((a, b) => a - b);
  console.log("Snapshot URL sample", { count: lengths.length, median: lengths[lengths.length >> 1], max: lengths.at(-1) });
});

test("scripted AI pickups and client automatic-action memory survive reload", () => {
  const rng = new DebugRandom(123);
  const game = new GameServer(1, rng.index);
  game.setDebug(true);
  command(game, { type: "debug-pickup-cards", recipient: "player" });
  const snapshot = capture(game, rng);
  snapshot.automatic = { leads: [1, 2], pass: null };
  const restored = roundTrip(snapshot);
  assert(game.stepAutomatic() && restored.game.stepAutomatic());
  assert.deepEqual(game.saveMatch(), restored.game.saveMatch());
});

test("queued plays resume individually", () => {
  const rng = new DebugRandom(42);
  const game = new GameServer(1, rng.index);
  game.setDebug(true);
  command(game, { type: "debug-aggressiveness" });
  game.stepAutomatic();
  command(game, { type: "play-queue", cards: [26, 36, 27] });
  const restored = roundTrip(capture(game, rng));
  for (let i = 0; i < 2; i++) {
    assert(game.stepAutomatic() && restored.game.stepAutomatic());
    assert.deepEqual(json(game.saveMatch()), json(restored.game.saveMatch()));
  }
});

test("debug captures are isolated and broken or incompatible fragments fail closed", () => {
  const game = new GameServer(1);
  assert.throws(() => game.saveLocalDebug());
  const room = new GameServer(null);
  room.setDebug(true);
  assert.throws(() => room.saveLocalDebug());
  game.setDebug(true);
  const snapshot = capture(game, new DebugRandom(45));
  const hash = new URL(snapshotUrl(base, snapshot)).hash;
  for (const invalid of ["", "#state=!", hash.slice(0, -4), hash + "&network=1"]) assert.throws(() => decodeSnapshot(invalid));
  const data = JSON.parse(Buffer.from(hash.slice(7), "base64url").toString());
  for (const patch of [{ v: 2 }, { seed: -1 }, { settings: [] }, { staged: [99] },
    { match: { ...data.match, stock: [data.match.hands[0][0]] } },
    { match: { ...data.match, turn: 2 } }, { match: { ...data.match, queued: { seat: 0, moves: [] } } }]) {
    const broken = Buffer.from(JSON.stringify({ ...data, ...patch })).toString("base64url");
    assert.throws(() => decodeSnapshot("#state=" + broken));
  }
});
