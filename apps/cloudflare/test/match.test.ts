import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { convertV4MiniflareOptions, Miniflare, type WebSocket } from "miniflare";
import { GameServer } from "@crazy-eights/game-server";
import type { TableView } from "@crazy-eights/protocol";
import { NETWORK_PROTOCOL } from "@crazy-eights/protocol/network";

async function setupWorker(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "crazy-eights-match-"));
  execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "deploy", "--dry-run", "--outdir", directory], {
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    stdio: "pipe",
  });

  const gameScript = (await readFile(join(directory, "index.js"), "utf8")).replace(/\n\/\/# sourceMappingURL=.*$/, "");
  const testScript = `
    import gameWorker, { MatchRoom } from "./game.mjs";
    export class TestMatchRoom extends MatchRoom {
      seedMatch(match) {
        this.ctx.storage.kv.put("room", { ...this.room, match });
      }
    }
    export default {
      async fetch(request, env) {
        const fixture = /^\\/fixtures\\/(.+)$/.exec(new URL(request.url).pathname);
        if (request.method !== "PUT" || !fixture) return gameWorker.fetch(request, env);
        await env.MATCHES.getByName(fixture[1]).seedMatch(await request.json());
        return new Response(null, { status: 204 });
      }
    };
  `;
  const worker = new Miniflare(convertV4MiniflareOptions({
      name: "crazy-cards",
      modules: [
        { type: "ESModule", path: "test.mjs", contents: testScript },
        { type: "ESModule", path: "game.mjs", contents: gameScript },
      ],
      compatibilityDate: "2026-11-27",
      durableObjects: { MATCHES: { className: "TestMatchRoom", useSQLite: true } },
      resourcePersistencePath: join(directory, "state"),
      unsafeInspectDurableObjects: true,
  }));
  t.after(async () => {
    await worker.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  const random = () => crypto.randomUUID();
  const invitation = random(), hostKey = random(), guestKey = random();
  const room = random();
  const path = "/rooms/" + room;
  async function connect(role: string, key: string, invite = invitation) {
    const response = await worker.dispatchFetch("http://localhost" + path, {
      headers: {
        Upgrade: "websocket",
        Origin: "https://jhusain.github.io",
        "Sec-WebSocket-Protocol": [NETWORK_PROTOCOL, role, key, invite].join(", "),
      },
    });
    assert.equal(response.status, 101);
    const socket = response.webSocket!;
    const received: any[] = [];
    const events = new EventTarget();
    socket.addEventListener("message", event => {
      received.push(JSON.parse(event.data as string));
      events.dispatchEvent(new Event("received"));
    });
    socket.addEventListener("close", event => {
      received.push({ type: "close", code: event.code });
      events.dispatchEvent(new Event("received"));
    });
    socket.accept();
    if (socket.readyState === 1) socket.send(JSON.stringify({ type: "join" }));
    async function next(predicate: (message: any) => boolean) {
      const available = received.findIndex(predicate);
      if (available >= 0) return received.splice(available, 1)[0];
      const timeout = AbortSignal.timeout(4_000);
      return new Promise<any>((resolve, reject) => {
        const onMessage = () => {
          const index = received.findIndex(predicate);
          if (index === -1) return;
          events.removeEventListener("received", onMessage);
          resolve(received.splice(index, 1)[0]);
        };
        events.addEventListener("received", onMessage, { signal: timeout });
        timeout.addEventListener("abort", () => reject(new Error(`Timed out waiting for ${role} ${String(predicate)} after receiving ${received.map(({ type, opponent, code }) => JSON.stringify({ type, opponent, code })).join(", ")}`)), { once: true });
      });
    }
    return { socket, next };
  }

  const send = (socket: WebSocket, requestId: number, revision: number, type: string) =>
    socket.send(JSON.stringify({ requestId, revision, command: { type } }));
  const evict = () => worker.unsafeEvictDurableObject("crazy-cards", "TestMatchRoom", { name: room, webSockets: "close" });
  const seedMatch = async (match: ReturnType<GameServer["saveMatch"]>) => {
    const response = await worker.dispatchFetch("http://localhost/fixtures/" + room, {
      method: "PUT", body: JSON.stringify(match),
    });
    assert.equal(response.status, 204, await response.text());
  };
  return { connect, evict, guestKey, hostKey, random, seedMatch, send };
}

test("Cloudflare authenticates seats, keeps draws private, and restores the match after eviction", { timeout: 30_000 }, async t => {
  const { connect, evict, guestKey, hostKey, random, send } = await setupWorker(t);
  const host = await connect("host", hostKey);
  assert.equal((await host.next(msg => msg.type === "presence")).opponent, false);
  const rejected = await connect("guest", random(), random());
  assert.equal((await rejected.next(msg => msg.type === "close")).code, 4001);
  const guest = await connect("guest", guestKey);
  const [hostState, guestState] = await Promise.all([host, guest].map(peer => peer.next(msg => msg.type === "state")));
  assert.equal(hostState.view.seat, 0);
  assert.equal(guestState.view.seat, 1);
  assert.equal(hostState.view.revealedOpponentHand, undefined);
  assert.equal(guestState.view.revealedOpponentHand, undefined);
  assert.equal(hostState.view.opponentCount, guestState.view.hand.length);
  assert(hostState.view.hand.every((card: { id: number }) => !guestState.view.hand.some((other: { id: number }) => other.id === card.id)));
  const uninvited = await connect("guest", random(), random());
  assert.equal((await uninvited.next(msg => msg.type === "close")).code, 4001);

  const [actor, opponent] = hostState.view.turn === 0 ? [host, guest] : [guest, host];
  send(actor.socket, 11, hostState.view.revision, "debug-reshuffle");
  send(actor.socket, 12, hostState.view.revision, "draw");
  const draw = await actor.next(msg => msg.requestId === 12);
  const observation = await opponent.next(msg => msg.view?.revision === draw.view.revision);
  assert.equal(draw.type, "state");
  assert.equal(draw.view.event.drawnCards.length, 1);
  assert.equal(observation.view.event.drawnCards, undefined);
  assert.equal(observation.requestId, undefined);

  const freshGuest = await connect("guest", random());
  const guestReconnected = await freshGuest.next(msg => msg.type === "state");
  assert.equal(guestReconnected.view.seat, 1);
  assert.equal(guestReconnected.view.revision, draw.view.revision);
  assert.equal((await guest.next(msg => msg.type === "close")).code, 4002);

  await evict();
  const rejoinedHost = await connect("host", hostKey);
  const restored = await rejoinedHost.next(msg => msg.type === "state");
  assert.equal(restored.view.revision, draw.view.revision);
  const rejoinedGuest = await connect("guest", random());
  const guestRestored = await rejoinedGuest.next(msg => msg.type === "state");
  assert.equal(guestRestored.view.revision, draw.view.revision);
  assert.equal(guestRestored.view.seat, 1);
  rejoinedHost.socket.send(JSON.stringify({ type: "leave" }));
  assert.equal((await rejoinedGuest.next(msg => msg.type === "close")).code, 4001);
});

test("a network round and match each advance only after both seats confirm that result", { timeout: 30_000 }, async t => {
  const { connect, evict, guestKey, hostKey, seedMatch, send } = await setupWorker(t);
  let host = await connect("host", hostKey);
  let guest = await connect("guest", guestKey);
  const [initial] = await Promise.all([host, guest].map(peer => peer.next(msg => msg.type === "state")));
  const initialRevision = initial.view.revision;

  const seed = new GameServer(null).saveMatch();
  const result = { winner: 0, points: 2 } as const;
  const roundRevision = initialRevision + 1;
  await seedMatch({ ...seed, revision: roundRevision, result, roundsWon: [1, 0], points: [2, -2] });
  send(host.socket, 10, roundRevision, "restart");
  assert.equal((await host.next(msg => msg.requestId === 10)).type, "error");
  send(host.socket, 11, roundRevision, "next-round");
  const first = await host.next(msg => msg.requestId === 11);
  assert.equal(first.type, "state");
  assert.equal(first.view.revision, roundRevision);
  assert.deepEqual(first.view.result, result);
  assert.equal(first.view.waitingForOpponent, true);

  send(host.socket, 12, roundRevision, "next-round");
  const duplicate = await host.next(msg => msg.requestId === 12);
  assert.equal(duplicate.type, "state");
  assert.deepEqual(duplicate.view, first.view);
  send(guest.socket, 13, initialRevision, "next-round");
  const stale = await guest.next(msg => msg.requestId === 13);
  assert.equal(stale.type, "error");
  assert.equal(stale.view.revision, roundRevision);
  assert.equal(stale.view.waitingForOpponent, undefined);

  await evict();
  host = await connect("host", hostKey);
  const restored = await host.next(msg => msg.type === "state");
  assert.deepEqual(restored.view, first.view);
  guest = await connect("guest", guestKey);
  const otherSeat = await guest.next(msg => msg.type === "state");
  assert.equal(otherSeat.view.waitingForOpponent, undefined);
  send(guest.socket, 14, roundRevision, "next-round");
  const nextRound = await guest.next(msg => msg.requestId === 14);
  assert.equal(nextRound.view.round, 2);
  assert.deepEqual(nextRound.view.points, [2, -2]);
  assert.equal(nextRound.view.revision, roundRevision + 1);
  assert.equal(nextRound.view.waitingForOpponent, undefined);
  const hostDealt = await host.next(msg => msg.view?.revision === nextRound.view.revision);
  assert.equal(hostDealt.view.result, null);
  assert.equal(hostDealt.view.waitingForOpponent, undefined);

  const matchRevision = nextRound.view.revision + 1;
  const matchResult = { winner: 0, points: 5, roundsWon: [3, 0] } as const;
  await seedMatch({
    ...seed, revision: matchRevision, round: 3, result,
    matchResult: { ...matchResult, roundsWon: [3, 0] }, roundsWon: [3, 0], points: [5, -5],
  });
  send(guest.socket, 15, matchRevision, "restart");
  const guestWaiting = await guest.next(msg => msg.requestId === 15);
  assert.equal(guestWaiting.type, "state");
  assert.equal(guestWaiting.view.revision, matchRevision);
  assert.deepEqual(guestWaiting.view.matchResult, matchResult);
  assert.equal(guestWaiting.view.waitingForOpponent, true);

  send(host.socket, 16, matchRevision, "restart");
  const newMatch = await host.next(msg => msg.requestId === 16);
  const guestDealt = await guest.next(msg => msg.view?.revision === matchRevision + 1);
  for (const { view } of [newMatch, guestDealt] as { view: TableView }[]) {
    assert.equal(view.revision, matchRevision + 1);
    assert.equal(view.round, 1);
    assert.equal(view.matchResult, null);
    assert.deepEqual(view.points, [0, 0]);
    assert.equal(view.waitingForOpponent, undefined);
  }
});
