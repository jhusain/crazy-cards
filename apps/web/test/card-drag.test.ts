import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { CardClicks } from "../src/card-click.ts";
import * as flickMotion from "../src/flick-motion.ts";
import * as gestures from "../src/card-gesture.ts";
import * as protocol from "@crazy-eights/protocol";
import * as layout from "../src/table-layout.ts";
import { DEFAULT_SETTINGS } from "../src/settings.ts";

// Exercise the table's real pointer handlers and position cache without a WebGL renderer.
const compiled = ts.transpileModule(readFileSync(new URL("../src/table.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
const output: any = {};
runInNewContext(compiled, { exports: output, window: { addEventListener() {}, removeEventListener() {} }, require: (name: string) => {
  if (name === "phaser") return {
    Scene: class {}, GameObjects: { Container: class {} },
    Math: { Linear: (a: number, b: number, t: number) => a + (b - a) * t,
      Clamp: (v: number, a: number, b: number) => Math.max(a, Math.min(b, v)), Easing: { Sine: { InOut: (t: number) => t } } },
  };
  if (name === "./flick-motion.ts") return flickMotion;
  if (name === "./card-gesture.ts") return gestures;
  if (name === "./table-layout.ts") return layout;
  if (name === "@crazy-eights/protocol") return protocol;
  return {};
} });

function setup(staged = false) {
  const cards: protocol.Card[] = [
    { id: 30, rank: 5, suit: "clubs", special: "normal" },
    { id: 17, rank: 5, suit: "diamonds", special: "normal" },
    { id: 44, rank: 6, suit: "spades", special: "normal" },
  ];
  const scene = Object.create(output.CardTable.prototype);
  const events: string[] = [];
  const tweens: any[] = [];
  scene.state = { view: { hand: cards, legalLeads: [30], turn: 0, seat: 0, queuedCards: [] },
    staged: staged ? cards.slice(0, 2) : [], flickSettings: DEFAULT_SETTINGS };
  scene.board = { clientWidth: 400, clientHeight: 800, getBoundingClientRect: () => ({ width: 400, height: 800 }) };
  scene.cardImages = new Map(cards.map((card, i) => [card.id, { x: i * 30, y: 400, depth: i,
    setDepth(depth: number) { this.depth = depth; } }]));
  scene.priorCardPositions = new Map(cards.map((card, i) => [card.id, { x: i * 30, y: 400, width: 100 }]));
  scene.dragged = new Map();
  scene.releaseMotions = new Map();
  scene.cardClicks = new CardClicks();
  scene.placeImage = (image: any, position: any) => Object.assign(image, { x: position.x, y: position.y });
  scene.tween = (_duration: number, frame: any, done: any) => {
    const tween = { frame, done, stop() {} }; tweens.push(tween); return tween;
  };
  scene.controls = { flickCard: (id: number) => events.push(`flick:${id}`), tapCard: (id: number) => events.push(`tap:${id}`),
    dropCards: (ids: number[], destination: string) => events.push(`drop:${ids.join(",")}:${destination}`),
    playQueue: () => events.push("play"), clearPlay: () => events.push("clear") };
  const button: any = {};
  scene.bindCardGesture(button, 17, staged);
  const pointer = (x: number, y: number, time = 0, id = 1) => ({
    clientX: x, clientY: y, timeStamp: time, pointerId: id, pointerType: "touch", isPrimary: true, button: 0, isTrusted: false,
  });
  const finishReturn = () => { const tween = tweens.at(-1)!; tween.frame(1); tween.done(); };
  return { scene, events, button, pointer, finishReturn };
}

test("hand drag follows the whole eligible group and preserves its release positions for the flight", () => {
  const { scene, button, pointer, events } = setup();
  button.onpointerdown(pointer(100, 500));
  button.onpointermove(pointer(103, 480, 30));
  assert.deepEqual([...scene.dragged.keys()], [30, 17]);
  for (const id of [30, 17]) {
    assert.equal(scene.cardImages.get(id).y, 380);
    assert.equal(scene.priorCardPositions.get(id).y, 380);
  }
  assert.equal(scene.cardImages.get(44).y, 400);
  // An unfinished staging animation cannot steal a card from the finger.
  assert.equal(scene.moveCard(scene.cardImages.get(17), { x: 0, y: 0, width: 100 }, { x: 0, y: 0, width: 100 }, .5, 17).y, 380);
  button.onpointerup(pointer(105, 450, 90));
  assert.deepEqual(events, ["flick:17"]);
  assert.equal(scene.priorCardPositions.get(17).y, 350);
  assert.equal(scene.cardImages.get(17).y, 350);
  button.onclick({ detail: 1 });
  assert.deepEqual(events, ["flick:17"]);
});

test("small jitter stays a tap; a deliberate short drag returns without a click", () => {
  const { scene, button, pointer, events, finishReturn } = setup();
  button.onpointerdown(pointer(100, 500));
  button.onpointermove(pointer(102, 495, 20));
  assert.equal(scene.dragged.size, 0);
  button.onpointerup(pointer(102, 495, 50)); button.onclick({ detail: 1 });
  assert.deepEqual(events, ["tap:17"]);
  button.onpointerdown(pointer(100, 500));
  button.onpointermove(pointer(100, 492, 20));
  button.onpointerup(pointer(100, 492, 50)); button.onclick({ detail: 1 });
  assert.deepEqual(events, ["tap:17"]);
  finishReturn();
  assert.equal(scene.cardImages.get(17).y, 400);
  assert.equal(scene.dragged.size, 0);
});

test("staged groups track upward, leftward and downward flicks together", () => {
  for (const [dx, dy, action] of [[0, -50, "play"], [-50, 0, "play"], [0, 50, "clear"]] as const) {
    const { scene, button, pointer, events } = setup(true);
    button.onpointerdown(pointer(100, 500));
    button.onpointermove(pointer(100 + dx, 500 + dy, 30));
    for (const id of [30, 17]) assert.equal(scene.cardImages.get(id).y, 400 + dy);
    button.onpointerup(pointer(100 + dx, 500 + dy, 100));
    assert.deepEqual(events, [action]);
    assert.equal(scene.priorCardPositions.get(17).x, 30 + dx);
  }
});

test("cancellation, capture loss and slow releases return the group and suppress taps", () => {
  for (const ending of ["onpointercancel", "onlostpointercapture", "onpointerup"]) {
    const { scene, button, pointer, events, finishReturn } = setup();
    button.onpointerdown(pointer(100, 500));
    button.onpointermove(pointer(100, 450, 30));
    button[ending](pointer(100, 450, 700));
    button.onclick({ detail: 1 });
    finishReturn();
    assert.deepEqual(events, []);
    assert.equal(scene.cardImages.get(17).y, 400);
    assert.equal(scene.cardImages.get(17).depth, 1);
  }
});

test("a slow hand drag drops the selected group in the region it covers most", () => {
  const { scene, button, pointer, events } = setup();
  scene.priorLayout = { tableWidth: 400, inset: 10, piles: { discard: [{ x: 0, y: 200, width: 100 }] } };
  button.onpointerdown(pointer(100, 500));
  button.onpointermove(pointer(200, 300, 700));
  button.onpointerup(pointer(200, 300, 800));
  assert.deepEqual(events, ["drop:30,17:play"]);
});

function stockSetup() {
  const context = setup();
  const { scene, events } = context;
  scene.stockButton = {};
  scene.priorStockPosition = { x: 50, y: 200, width: 100 };
  scene.state.back = 0; scene.state.view.pointsPerCard = 1;
  scene.art = { back: () => "back", face: (card: protocol.Card) => `face:${card.id}` };
  scene.events = { once() {} };
  scene.drawImage = (texture: string, position: any) => ({ texture, ...position, destroy() { this.destroyed = true; } });
  scene.controls.beginDeckDraw = () => { events.push("begin"); return true; };
  scene.controls.releaseDeckDraw = () => events.push("release");
  scene.controls.deckClick = () => events.push("click");
  scene.bindStockGesture();
  return { ...context, stock: scene.stockButton };
}

test("deck presses reveal the confirmed card and every release commits its flight from the finger", () => {
  for (const ending of ["onpointerup", "onpointercancel", "onlostpointercapture"]) {
    const { scene, stock, pointer, events } = stockSetup();
    stock.onpointerdown(pointer(50, 200, 1000));
    assert.deepEqual(events, ["begin"]);
    scene.revealStockDraw(scene.state.view.hand[0]);
    assert.equal(scene.stockDrag.image.texture, "face:30");
    stock.onpointermove(pointer(75, 400, 1200));
    assert.equal(scene.stockDrag.image.y, 400);
    stock[ending](pointer(75, 400, 1500));
    assert.deepEqual(events, ["begin", "release"]);
    assert.equal(scene.stockDrawOrigin.id, 30);
    assert.equal(scene.stockDrawOrigin.position.y, 400);
    stock.onlostpointercapture(pointer(75, 400, 1500));
    stock.onclick({ detail: 1 });
    assert.deepEqual(events, ["begin", "release"]);
  }
});

test("a released deck press can reveal later without losing the release position", () => {
  const { scene, stock, pointer, events } = stockSetup();
  stock.onpointerdown(pointer(50, 200, 1000));
  stock.onpointerup(pointer(60, 500, 1200));
  scene.revealStockDraw(scene.state.view.hand[0]);
  assert.equal(scene.stockDrawOrigin.position.y, 500);
  assert.equal(scene.stockDrag.image.y, 500);
  assert.deepEqual(events, ["begin", "release"]);
});

test("mouse double clicks flick hand cards and play staged groups without an initial tap", context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  for (const staged of [false, true]) {
    const { button, pointer, events } = setup(staged);
    for (const time of [0, 150]) {
      button.onpointerdown({ ...pointer(100, 500, time), pointerType: "mouse" });
      button.onpointerup({ ...pointer(100, 500, time + 20), pointerType: "mouse" });
      button.onclick({ detail: 1, timeStamp: time + 20 });
    }
    context.mock.timers.tick(500);
    assert.deepEqual(events, [staged ? "play" : "flick:17"]);
  }
});

test("deck releases use the same discard and play hitboxes, while cancellation goes to hand", () => {
  for (const [x, expected] of [[70, "discard"], [240, "play"], [-100, undefined]] as const) {
    const { scene, stock, pointer } = stockSetup();
    const destinations: (string | undefined)[] = [];
    scene.priorLayout = { tableWidth: 400, inset: 10, piles: { discard: [{ x: 150, y: 200, width: 100 }] } };
    scene.controls.releaseDeckDraw = (destination?: string) => destinations.push(destination);
    stock.onpointerdown(pointer(50, 200, 1000));
    stock.onpointermove(pointer(x, 200, 1600));
    stock.onpointerup(pointer(x, 200, 1800));
    assert.deepEqual(destinations, [expected]);
  }
  const { scene, stock, pointer } = stockSetup();
  scene.priorLayout = { tableWidth: 400, inset: 10, piles: { discard: [{ x: 150, y: 200, width: 100 }] } };
  const destinations: (string | undefined)[] = [];
  scene.controls.releaseDeckDraw = (destination?: string) => destinations.push(destination);
  stock.onpointerdown(pointer(50, 200, 1000));
  stock.onpointermove(pointer(160, 200, 1200));
  stock.onpointercancel(pointer(160, 200, 1500));
  assert.deepEqual(destinations, [undefined]);
});

test("a quick deck flick in any direction draws into the hand", () => {
  for (const [x, y] of [[150, 200], [-50, 200], [50, 100], [50, 300], [150, 300]] as const) {
    const { scene, stock, pointer } = stockSetup();
    scene.priorLayout = { tableWidth: 400, inset: 10, piles: { discard: [{ x, y, width: 100 }] } };
    const destinations: (string | undefined)[] = [];
    scene.controls.releaseDeckDraw = (destination?: string) => destinations.push(destination);
    stock.onpointerdown(pointer(50, 200, 1000));
    stock.onpointermove(pointer(x, y, 1150));
    stock.onpointerup(pointer(x, y, 1200));
    assert.deepEqual(destinations, [undefined]);
  }
});

test("double-click pickup sends one hand draw for a pair of mouse clicks or touch taps", () => {
  for (const pointerType of ["mouse", "touch"]) {
    const { scene, stock, pointer, events } = stockSetup();
    scene.state.doubleClickToPickup = true;
    scene.controls.deckClick = (allowDraw = true) => {
      if (allowDraw) events.push("draw");
      return allowDraw;
    };
    for (const [index, time] of [1000, 1200, 1400].entries()) {
      stock.onpointerdown({ ...pointer(50, 200, time, index), pointerType });
      stock.onpointerup({ ...pointer(50, 200, time + 20, index), pointerType });
      stock.onclick({ detail: index + 1, timeStamp: time + 20 });
      assert.deepEqual(events, index === 0 ? [] : ["draw"]);
    }
  }
});

test("double-click pickup rejects drag, flick, cancellation, and slow click pairs", () => {
  const { scene, stock, pointer, events } = stockSetup();
  scene.state.doubleClickToPickup = true;
  scene.controls.deckClick = (allowDraw = true) => {
    if (allowDraw) events.push("draw");
    return allowDraw;
  };
  stock.onpointerdown(pointer(50, 200, 1000));
  stock.onpointerup(pointer(50, 200, 1020));
  stock.onpointerdown(pointer(50, 200, 1100));
  stock.onpointermove(pointer(50, 280, 1140));
  stock.onpointerup(pointer(50, 280, 1150));
  stock.onpointerdown(pointer(50, 200, 1200));
  stock.onpointermove(pointer(150, 200, 1700));
  stock.onpointerup(pointer(150, 200, 1750));
  stock.onpointerdown(pointer(50, 200, 1800));
  stock.onpointerup(pointer(50, 200, 1820));
  stock.onpointerdown(pointer(50, 200, 1900));
  stock.onpointercancel(pointer(50, 200, 1920));
  for (const time of [2000, 2500]) {
    stock.onpointerdown(pointer(50, 200, time));
    stock.onpointerup(pointer(50, 200, time + 20));
  }
  assert.deepEqual(events, []);
});

test("a slow deck drag can still drop onto a pile", () => {
  const { scene, stock, pointer } = stockSetup();
  scene.priorLayout = { tableWidth: 400, inset: 10, piles: { discard: [{ x: 150, y: 200, width: 100 }] } };
  const destinations: (string | undefined)[] = [];
  scene.controls.releaseDeckDraw = (destination?: string) => destinations.push(destination);
  stock.onpointerdown(pointer(50, 200, 1000));
  stock.onpointermove(pointer(150, 200, 1650));
  stock.onpointerup(pointer(150, 200, 1700));
  assert.deepEqual(destinations, ["discard"]);
});

function scatteredGroup() {
  const context = setup();
  const { scene } = context;
  for (const [id, suit, x, y] of [[43, "spades", 120, 200], [4, "hearts", 90, 300]] as const) {
    scene.state.view.hand.push({ id, suit, rank: 5, special: "normal" });
    scene.priorCardPositions.set(id, { x, y, width: 90, clipHeight: 40 });
    scene.cardImages.set(id, { x, y, depth: id, setDepth(depth: number) { this.depth = depth; } });
  }
  scene.priorCardPositions.set(17, { x: 30, y: 400, width: 100, clipHeight: 40 });
  return context;
}

test("drag initiation fans a scattered group before the anchored top card and samples its order once", context => {
  let samples = 0;
  context.mock.method(Math, "random", () => { samples++; return 0; });
  const { scene, button, pointer } = scatteredGroup();
  const original = scene.state.view.hand.map((card: protocol.Card) => card.id);
  let released: readonly number[] | undefined;
  scene.controls.flickCard = (_id: number, order?: readonly number[]) => { released = order; };
  button.onpointerdown(pointer(100, 500));
  button.onpointermove(pointer(104, 492, 30));
  const order = [...scene.dragged.keys()];
  assert.deepEqual(order, [30, 43, 4, 17]);
  assert.equal(samples, 2);
  for (const [index, id] of order.entries()) {
    const position = scene.priorCardPositions.get(id);
    assert.equal(position.x, 34 + (index - 3) * 27);
    assert.equal(position.y, 392);
    assert.equal(position.width, 100);
    assert.equal(position.clipHeight, undefined);
  }
  assert.equal(scene.cardImages.get(17).x, 34);
  assert.equal(scene.cardImages.get(44).x, 60);
  assert.deepEqual(scene.state.view.hand.map((card: protocol.Card) => card.id), original);
  button.onpointermove(pointer(106, 450, 60));
  button.onpointerup(pointer(106, 440, 90));
  assert.deepEqual(released, order);
  assert.equal(samples, 2);
  assert.equal(scene.cardImages.get(17).x, 36);
  assert.equal(scene.cardImages.get(17).y, 340);
});

test("canceling a reordered hover fan restores every original row, width, crop and depth", () => {
  const { scene, button, pointer, finishReturn } = scatteredGroup();
  const before = new Map([...scene.priorCardPositions].map(([id, position]: any) => [id, { ...position }]));
  const depths = new Map([...scene.cardImages].map(([id, image]: any) => [id, image.depth]));
  button.onpointerdown(pointer(100, 500));
  button.onpointermove(pointer(110, 480, 30));
  button.onpointercancel(pointer(110, 480, 40));
  finishReturn();
  for (const id of [30, 17, 43, 4]) {
    assert.deepEqual({ ...scene.priorCardPositions.get(id) }, before.get(id));
    assert.equal(scene.cardImages.get(id).depth, depths.get(id));
  }
  assert.equal(scene.dragFlickOrder, undefined);
});

test("released group retains shared recent pointer velocity and cancellation clears it", () => {
  const { scene, button, pointer } = setup();
  button.onpointerdown(pointer(100, 500));
  button.onpointermove(pointer(95, 480, 20));
  button.onpointermove(pointer(85, 450, 50));
  button.onpointerup(pointer(80, 430, 70));
  assert.equal(scene.releaseMotions.size, 2);
  assert.ok(scene.releaseMotions.get(17).x < 0);
  assert.ok(scene.releaseMotions.get(17).y < 0);
  assert.deepEqual(scene.releaseMotions.get(17), scene.releaseMotions.get(30));
  scene.returnDraggedCards();
  assert.equal(scene.releaseMotions.size, 0);
});
