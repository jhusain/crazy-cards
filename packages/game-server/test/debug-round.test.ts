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
    assert.equal(view.revealedOpponentHand, undefined);
    assert.equal(server.view(1).revealedOpponentHand, undefined);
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
    assert.deepEqual(server.view(0).result, { winner, points: 5, revealedStockCard: state.stock.at(-1) });
    for (const seat of [0, 1] as const) {
      assert.deepEqual(server.view(seat).revealedOpponentHand, server.view(seat === 0 ? 1 : 0).hand);
    }
    const next = send(server, { type: "next-round" }).view;
    assert.equal(next.revealedOpponentHand, undefined);
    assert.equal(next.round, 2);
    assert.deepEqual(next.roundsWon, winner === 0 ? [1, 0] : [0, 1]);
    const reset = send(server, command).view;
    assert.deepEqual({ ...reset, revision: view.revision }, view);
  });
}

test("debug tied round uses the three specified cards and doubles the next deal through normal play", () => {
  const server = new GameServer(1, () => 0, true);
  server.setDebug(true);
  const preset = send(server, { type: "debug-round-result", outcome: "tie" });
  assert.equal(preset.type, "state");
  assert.equal(preset.view.round, 1);
  assert.equal(preset.view.turn, 1);
  assert.equal(preset.view.pointsPerCard, 1);
  const { hands, lastPlay, stock } = server.saveMatch();
  const deck = standardDeck();
  const [diamonds, clubs, spades] = (["diamonds", "clubs", "spades"] as const)
    .map(suit => deck.find(card => card.rank === 3 && card.suit === suit)!);
  assert.deepEqual(hands, [[diamonds], [clubs]]);
  assert.deepEqual(lastPlay, [spades]);
  assert.equal(new Set([...hands.flat(), ...lastPlay, ...stock].map(card => card.id)).size, 52);

  assert(server.stepAutomatic());
  assert.equal(server.view(0).turn, 0);
  assert.equal(server.view(0).result, null);
  const tied = send(server, { type: "play", cards: [diamonds!.id] });
  assert.equal(tied.type, "state");
  assert.deepEqual(tied.view.result, { winner: "tie", points: 0 });
  const next = send(server, { type: "next-round" }).view;
  assert.equal(next.round, 2);
  assert.equal(next.pointsPerCard, 2);
  assert.deepEqual(next.roundsWon, [0, 0]);
});

test("the round result scenarios require debug mode and an AI opponent", () => {
  for (const [server, debug] of [[new GameServer(1), false], [new GameServer(null), true]] as const) {
    server.setDebug(debug);
    const before = server.saveMatch();
    for (const outcome of ["win", "loss", "tie"] as const) {
      assert.equal(send(server, { type: "debug-round-result", outcome }).type, "error");
    }
    assert.deepEqual(server.saveMatch(), before);
  }
});

for (const finalRound of [false, true]) {
  test(`network snapshots reveal the opponent hand at the end of a ${finalRound ? "final" : "non-final"} round`, () => {
    const fixture = new GameServer(1, () => 0, true);
    fixture.setDebug(true);
    send(fixture, { type: "debug-round-result", outcome: "win" });
    const state = fixture.saveMatch();
    const server = GameServer.restoreMatch(finalRound ? { ...state, round: 3, roundsWon: [1, 1] } : state);
    const snapshot = (seat: 0 | 1) => (JSON.parse(server.stateJSON(seat)) as Response).view;
    assert.equal(snapshot(0).revealedOpponentHand, undefined);
    assert.equal(snapshot(1).revealedOpponentHand, undefined);
    assert.equal(send(server, { type: "play", cards: [state.hands[0][0]!.id] }).type, "state");
    assert.equal(snapshot(1).revealedOpponentHand, undefined);
    const reply = state.hands[1][0]!;
    assert.equal((JSON.parse(server.handleJSON(1, JSON.stringify({
      requestId: 2, revision: snapshot(1).revision, command: { type: "play", cards: [reply.id] },
    }))) as Response).type, "state");
    for (const seat of [0, 1] as const) {
      assert.deepEqual(snapshot(seat).result?.revealedStockCard, state.stock.at(-1));
      assert.equal(snapshot(seat).stockCount, state.stock.length);
    }
    assert.equal(snapshot(0).matchResult?.winner, finalRound ? 0 : undefined);
    assert.deepEqual(snapshot(0).revealedOpponentHand, snapshot(1).hand);
    assert.deepEqual(snapshot(1).revealedOpponentHand, snapshot(0).hand);
    assert.equal(send(server, { type: "restart" }).view.revealedOpponentHand, undefined);
    assert.equal(snapshot(1).revealedOpponentHand, undefined);
  });
}

test("debug wild suit leaves three clubs and allows calling clubs", () => {
  const command = { type: "debug-wild-suit" } as const;
  const server = new GameServer(1, () => 0, true);
  assert.equal(send(server, command).type, "error");
  const multiplayer = new GameServer(null);
  multiplayer.setDebug(true);
  assert.equal(send(multiplayer, command).type, "error");
  server.setDebug(true);
  const { type, view } = send(server, command);
  assert.equal(type, "state");
  assert.equal(view.turn, view.seat);
  assert.equal(view.hand.length, 4);
  assert.ok(view.opponentCount > 0);
  assert.equal(view.visibleDiscard.at(-1)?.rank, 9);
  assert.equal(view.activeSuit, "hearts");
  assert.ok(view.hand.every(card => card.rank !== 9));
  const wild = view.hand.find(card => card.special === "wild")!;
  assert.deepEqual(view.legalLeads, [wild.id]);
  const play = send(server, { type: "play", cards: [wild.id], suit: "clubs" });
  assert.equal(play.type, "state");
  assert.equal(play.view.activeSuit, "clubs");
  assert.equal(play.view.hand.length, 3);
  assert.ok(play.view.hand.every(card => card.suit === "clubs" && card.special !== "wild"));
});

for (const scenario of ["draw then play", "draw then pass", "full hand", "empty stock", "skip", "skip combo"] as const) {
  test(`no stock reveal after ${scenario}`, () => {
    const fixture = new GameServer(1);
    fixture.setDebug(true);
    send(fixture, { type: "debug-round-result", outcome: "loss" });
    const state = fixture.saveMatch();
    const reply = state.hands[0][0]!;
    if (scenario === "full hand") state.hands[0].push(...state.stock.splice(0, 20));
    if (scenario === "empty stock") state.discard.push(...state.stock.splice(0));
    if (scenario === "skip" || scenario === "skip combo") {
      const index = state.stock.findIndex(card => card.rank === 11 && card.suit === "clubs");
      state.hands[1].unshift(...state.stock.splice(index, 1));
      if (scenario === "skip") state.stock.push(state.hands[1].pop()!);
    }
    const server = GameServer.restoreMatch(state);
    const command = { type: "play-queue", cards: state.hands[1].map(card => card.id) };
    const response = JSON.parse(server.handleJSON(1, JSON.stringify({ requestId: 1, revision: state.revision, command })));
    assert.equal(response.type, "state");
    if (scenario === "skip combo") assert(server.stepAutomatic());
    if (scenario !== "skip") {
      assert.equal(server.view(0).result, null);
      if (scenario.startsWith("draw")) assert.equal(send(server, { type: "draw" }).type, "state");
      assert.equal(send(server, scenario === "draw then pass" ? { type: "pass" } : { type: "play", cards: [reply.id] }).type, "state");
    }
    assert.equal(server.view(0).result?.winner, 1);
    assert.equal(server.view(0).result?.revealedStockCard, undefined);
  });
}
