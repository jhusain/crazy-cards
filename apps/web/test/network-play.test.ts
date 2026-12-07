import assert from "node:assert/strict";
import test from "node:test";
import { GameServer } from "@crazy-eights/game-server";
import type { Card, PlayMove, Request, Response } from "@crazy-eights/protocol";
import { NetworkPlay } from "../src/network-play.ts";

const cards: Card[] = [
  { id: 10, rank: 11, suit: "hearts", special: "skip" },
  { id: 23, rank: 11, suit: "diamonds", special: "skip" },
  { id: 13, rank: 1, suit: "diamonds", special: "reverse" },
  { id: 26, rank: 1, suit: "clubs", special: "reverse" },
  { id: 30, rank: 5, suit: "clubs", special: "normal" },
  { id: 43, rank: 5, suit: "spades", special: "normal" },
];

test("confirmed network batches submit in staged order while both tables can defer rendering", () => {
  const match = new GameServer(null).saveMatch();
  const server = GameServer.restoreMatch({
    ...match, turn: 0, hands: [cards, [{ id: 9, rank: 10, suit: "hearts", special: "normal" }]],
    lastPlay: [{ id: 2, rank: 3, suit: "hearts", special: "normal" }],
  });
  const sequence = new NetworkPlay();
  const requests: Request[] = [];
  const send = (command: PlayMove, revision = match.revision) => {
    requests.push({ requestId: requests.length + 1, revision, command });
    return requests.length;
  };

  sequence.start(cards, undefined, send);
  assert.equal(requests.length, 1);
  const ownFrames: Response[] = [], opponentFrames: Response[] = [];
  for (const index of [0, 1, 2]) {
    const request = requests[index]!;
    const response = JSON.parse(server.handleJSON(0, JSON.stringify(request))) as Response;
    assert.equal(response.type, "state");
    assert.equal(response.view.revision, request.revision + 1);
    ownFrames.push(sequence.acknowledge(response, send));
    opponentFrames.push(JSON.parse(server.stateJSON(1)));
    assert.equal(requests.length, Math.min(index + 2, 3));
    assert.equal(sequence.acknowledge(response, send), response);
    assert.equal(requests.length, Math.min(index + 2, 3));
  }

  assert.deepEqual(requests.map(({ command }) => command), [
    { type: "play", cards: [10, 23] },
    { type: "play", cards: [13, 26] },
    { type: "play", cards: [30, 43] },
  ]);
  assert.deepEqual(ownFrames.map(frame => frame.view.queuedCards), [[13, 26, 30, 43], [30, 43], []]);
  assert.deepEqual(opponentFrames.map(frame => frame.view.event?.cards?.map(card => card.id)), [[10, 23], [13, 26], [30, 43]]);
  assert.deepEqual(opponentFrames.map(frame => frame.view.turn), [0, 0, 1]);
  assert.equal(sequence.pending, false);
});

test("a rejected, disconnected, or completed turn cannot send a stale staged batch", () => {
  const sequence = new NetworkPlay();
  const view = { ...new GameServer(null).view(0), turn: 0 as const };
  const unsolicited: Response = { type: "state", view };
  const noSend = () => { throw new Error("Unexpected follow-up"); };

  sequence.start(cards, undefined, () => 1);
  assert.equal(sequence.acknowledge(unsolicited, noSend), unsolicited);
  assert.equal(sequence.pending, true);
  sequence.acknowledge({ type: "error", requestId: 1, message: "stale", view }, noSend);
  assert.equal(sequence.pending, false);

  sequence.start(cards, undefined, () => 2);
  sequence.acknowledge({ type: "state", requestId: 2, view: { ...view, turn: 1 } }, noSend);
  assert.equal(sequence.pending, false);

  sequence.start(cards, undefined, () => 3);
  sequence.reset();
  sequence.acknowledge({ type: "state", requestId: 3, view }, noSend);
  assert.equal(sequence.pending, false);
});
