import assert from "node:assert/strict";
import test from "node:test";
import type { Command, Response } from "@crazy-eights/protocol";
import { GameServer } from "../src/index.ts";
import { standardDeck } from "../src/rules.ts";

function send(server: GameServer, command: Command): Response {
  return JSON.parse(server.handleJSON(0, JSON.stringify({
    requestId: 1, revision: server.view(0).revision, command,
  }))) as Response;
}

for (const outcome of ["win", "loss"] as const) {
  test(`debug round ${outcome} starts from the specified hands and scores through normal play`, () => {
    const server = new GameServer(1, () => 0, true);
    server.setDebug(true);
    const deck = standardDeck();
    const clubsThree = deck.find(card => card.rank === 3 && card.suit === "clubs")!;
    const clubsFour = deck.find(card => card.rank === 4 && card.suit === "clubs")!;
    const hearts = deck.filter(card => card.suit === "hearts" && [3, 4, 6, 7, 9, 10].includes(card.rank));
    const heartsThree = hearts[0]!;
    const winner = outcome === "win" ? 0 : 1;
    const command = { type: "debug-round-result", outcome } as const;
    const { type, view } = send(server, command);
    assert.equal(type, "state");
    const state = server.saveMatch();
    assert.equal(view.round, 1);
    assert.equal(view.turn, winner);
    assert.deepEqual(view.visibleDiscard, [clubsFour]);
    assert.deepEqual(state.hands, winner === 0 ? [[clubsThree], hearts] : [hearts, [clubsThree]]);
    assert.deepEqual(view.roundsWon, [0, 0]);
    assert.deepEqual(view.points, [0, 0]);
    assert.equal(view.pointsPerCard, 1);
    assert.equal(view.stockCount, 44);
    assert.equal(new Set([...state.hands.flat(), ...state.stock, ...state.lastPlay].map(card => card.id)).size, 52);

    const play = (id: number) => assert.equal(send(server, { type: "play", cards: [id] }).type, "state");
    if (outcome === "win") {
      play(clubsThree.id);
      assert(server.stepAutomatic());
    } else {
      assert(server.stepAutomatic());
      assert.equal(server.view(0).result, null);
      play(heartsThree.id);
    }
    assert.deepEqual(server.view(0).result, { winner, points: 5 });
    const next = send(server, { type: "next-round" }).view;
    assert.equal(next.round, 2);
    assert.deepEqual(next.roundsWon, winner === 0 ? [1, 0] : [0, 1]);
    const reset = send(server, command).view;
    assert.deepEqual({ ...reset, revision: view.revision }, view);
  });
}

test("the round result scenarios require debug mode and an AI opponent", () => {
  for (const [server, debug] of [[new GameServer(1), false], [new GameServer(null), true]] as const) {
    server.setDebug(debug);
    const before = server.saveMatch();
    assert.equal(send(server, { type: "debug-round-result", outcome: "win" }).type, "error");
    assert.deepEqual(server.saveMatch(), before);
  }
});
