import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { DebugRandom } from "../src/debug-snapshot.ts";
import { GameServer, randomIndex } from "@crazy-eights/game-server";
import type { Response } from "@crazy-eights/protocol";
import ts from "typescript";
import { standardDeck } from "../../../packages/game-server/src/rules.ts";
import { DEFAULT_SETTINGS, readSettings } from "../src/settings.ts";
import { tiedDealPointRoll } from "../src/table-timing.ts";

test("the AI match worker draws for a blocked human only when the no-eligible option is enabled", () => {
  const cards = standardDeck();
  const card = (rank: number, suit: string) => cards.find(c => c.rank === rank && c.suit === suit)!;
  const engine = new GameServer(1);
  Object.assign(engine, {
    turn: 0,
    hands: [[card(3, "hearts")], [card(6, "clubs")]],
    lastPlay: [card(4, "clubs")],
    stock: [card(4, "hearts")],
  });
  const published: Response[] = [];
  const self = {
    postMessage: (response: string) => published.push(JSON.parse(response)),
    onmessage: undefined as ((event: { data: string }) => void) | undefined,
  };
  const source = readFileSync(new URL("../src/game.worker.ts", import.meta.url), "utf8");
  const script = ts.transpileModule(source.replace(/^import .*;$/gm, ""), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  let pending: (() => void) | undefined;
  runInNewContext(script, {
    self, DEFAULT_SETTINGS, readSettings, GameServer: function () { return engine; },
    tiedDealPointRoll, tableAnimationTime: () => 0, performance: { now: () => 0 },
    setTimeout: (fn: () => void) => { pending = fn; },
    clearTimeout: () => { pending = undefined; },
  });
  const send = (message: object) => self.onmessage!({ data: JSON.stringify(message) });
  send({ requestId: 1, revision: 0, command: { type: "snapshot" } });
  assert.deepEqual(published[0]?.view.legalLeads, []);
  assert.equal(pending, undefined);
  send({ timing: { autoPickupSameEligible: true } });
  assert.equal(pending, undefined);
  send({ timing: { autoPickupNoEligible: true } });
  assert.equal(typeof pending, "function");
  send({ timing: { autoPickupNoEligible: true, doubleClickToPickup: true } });
  assert.equal(pending, undefined);
  send({ timing: { autoPickupNoEligible: true, doubleClickToPickup: false } });
  assert.equal(typeof pending, "function");
  pending!();
  assert.equal(published.at(-1)?.view.event?.kind, "draw");
  assert.equal(published.at(-1)?.view.event?.drawCount, 1);
});

test("restoring cancels pending pickup, ignores unpause notifications and resumes the appropriate seat once", () => {
  const timers = new Map<number, () => void>();
  let next = 0;
  const messages: Response[] = [];
  const self = {
    postMessage: (value: string) => messages.push(JSON.parse(value)),
    onmessage: undefined as ((event: { data: string }) => void) | undefined,
  };
  const source = readFileSync(new URL("../src/game.worker.ts", import.meta.url), "utf8");
  const script = ts.transpileModule(source.replace(/^import .*;$/gm, ""), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(script, {
    self, DEFAULT_SETTINGS, readSettings, GameServer, DebugRandom, randomIndex,
    tiedDealPointRoll, tableAnimationTime: () => 0, performance: { now: () => 0 },
    setTimeout: (fn: () => void) => { timers.set(++next, fn); return next; },
    clearTimeout: (id: number) => timers.delete(id),
  });
  const send = (message: object) => self.onmessage!({ data: JSON.stringify(message) });
  const engine = new GameServer(1);
  engine.setDebug(true);
  const deck = standardDeck();
  Object.assign(engine, { turn: 0, hands: [[deck[2]], [deck[30]]], lastPlay: [deck[29]], stock: [deck[5]] });
  const blocked = { ...engine.saveLocalDebug(), seed: 1, manualDraw: false };
  send({ debug: true });
  send({ timing: { autoPickupNoEligible: true } });
  send({ restore: blocked });
  assert.equal(timers.size, 0);
  send({ resume: true });
  assert.equal(timers.size, 1);
  const cpu = { ...blocked, match: { ...blocked.match, turn: 1 } };
  send({ restore: cpu });
  send({ paused: false });
  send({ timing: DEFAULT_SETTINGS });
  send({ requestId: 1, revision: cpu.match.revision, command: { type: "draw" } });
  assert.equal(messages.length, 0);
  assert.equal(timers.size, 0);
  send({ resume: true });
  assert.equal(timers.size, 1);
  timers.values().next().value!();
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.view.event?.seat, 1);
  send({ restore: blocked });
  send({ resume: true });
  assert.equal(timers.size, 0);
  send({ requestId: 2, revision: blocked.match.revision, command: { type: "draw" } });
  assert.equal(messages.at(-1)?.view.event?.seat, 0);
  assert.equal(timers.size, 0, "a manual draw must not trigger a forced pass");
});
