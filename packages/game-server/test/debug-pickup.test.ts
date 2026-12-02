import assert from "node:assert/strict";
import test from "node:test";
import type { Command, Response } from "@crazy-eights/protocol";
import { GameServer } from "../src/index.ts";

function send(server: GameServer, command: Command): Response {
  const revision = server.view(0).revision;
  return JSON.parse(server.handleJSON(0, JSON.stringify({ requestId: 1, revision, command }))) as Response;
}

test("the player picks up eight cards from the AI's four twos", () => {
    const server = new GameServer(1, () => 0);
    server.setDebug(true);

    const setup = send(server, { type: "debug-pickup-cards", recipient: "player" });
    assert.equal(setup.type, "state");
    assert.equal(setup.view.round, 1);
    assert.equal(setup.view.pointsPerCard, 16);
    assert.equal(setup.view.turn, 1);
    assert.equal(setup.view.opponentCount, 4);
    assert.equal(setup.view.hand.length, 5);
    assert.equal(server.automaticMove, "computer");

    assert(server.stepAutomatic());
    const view = server.view(0);
    assert.equal(view.event?.kind, "play");
    assert.equal(view.event?.seat, 1);
    assert.deepEqual(view.event?.penalty, { seat: 0, count: 8 });
    assert.equal(view.event?.cards?.length, 4);
    assert(view.event?.cards?.every(card => card.rank === 2));
    assert.equal(view.hand.length, 13);
    assert.equal(view.opponentCount, 0);
});

test("the player can play four twos so the opponent picks up eight cards", () => {
    const server = new GameServer(1, () => 0);
    server.setDebug(true);

    const setup = send(server, { type: "debug-pickup-cards", recipient: "opponent" });
    assert.equal(setup.type, "state");
    assert.equal(setup.view.round, 1);
    assert.equal(setup.view.pointsPerCard, 16);
    assert.equal(setup.view.turn, 0);
    assert.equal(setup.view.opponentCount, 5);
    assert.equal(setup.view.hand.length, 4);
    assert(setup.view.hand.every(card => card.rank === 2));

    const clubsTwo = setup.view.hand.find(card => card.suit === "clubs")!;
    const played = send(server, {
      type: "play", cards: [clubsTwo.id, ...setup.view.hand.filter(card => card !== clubsTwo).map(card => card.id)],
    });
    assert.equal(played.type, "state");
    assert.equal(played.view.event?.kind, "play");
    assert.equal(played.view.event?.seat, 0);
    assert.deepEqual(played.view.event?.penalty, { seat: 1, count: 8 });
    assert.equal(played.view.hand.length, 0);
    assert.equal(played.view.opponentCount, 13);
});

test("pickup-card scenarios require debug mode and an AI opponent", () => {
    const server = new GameServer(1, () => 0);
    const before = server.saveMatch();
    const denied = send(server, { type: "debug-pickup-cards", recipient: "player" });
    assert.equal(denied.type, "error");
    assert.equal(denied.message, "Pickup-card tests require an AI game in debug mode.");
    assert.deepEqual(server.saveMatch(), before);

    const humanServer = new GameServer(null, () => 0);
    humanServer.setDebug(true);
    const humanDenied = send(humanServer, { type: "debug-pickup-cards", recipient: "opponent" });
    assert.equal(humanDenied.type, "error");
    assert.equal(humanDenied.message, "Pickup-card tests require an AI game in debug mode.");
});
