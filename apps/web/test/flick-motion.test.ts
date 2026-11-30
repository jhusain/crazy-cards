import assert from "node:assert/strict";
import test from "node:test";
import { flickPosition, releaseVelocity } from "../src/flick-motion.ts";

const from = { x: 100, y: 500, width: 100 };
const to = { x: 200, y: 200, width: 80 };

test("release uses recent motion and stops carrying momentum after a pause", () => {
  assert.deepEqual(releaseVelocity([
    { x: 0, y: 500, time: 0 }, { x: 20, y: 400, time: 100 },
    { x: 40, y: 360, time: 140 }, { x: 50, y: 340, time: 160 },
  ]), { x: .5, y: -1 });
  assert.deepEqual(releaseVelocity([
    { x: 0, y: 500, time: 0 }, { x: 20, y: 400, time: 100 }, { x: 20, y: 400, time: 200 },
  ]), { x: 0, y: 0 });
  assert.deepEqual(releaseVelocity([]), { x: 0, y: 0 });
  assert.ok(Math.hypot(...Object.values(releaseVelocity([
    { x: 0, y: 0, time: 0 }, { x: 10000, y: -10000, time: 10 },
  ]))) <= 3.000001);
});

test("flight leaves in the release direction and lands exactly at rest", () => {
  const velocity = { x: -.5, y: -1 };
  const duration = 235;
  assert.deepEqual(flickPosition(from, to, velocity, duration, 0), from);
  assert.deepEqual(flickPosition(from, to, velocity, duration, 1), to);
  const dt = .00001;
  const first = flickPosition(from, to, velocity, duration, dt);
  assert.ok(Math.abs((first.x - from.x) / (duration * dt) - velocity.x) < .001);
  assert.ok(Math.abs((first.y - from.y) / (duration * dt) - velocity.y) < .001);
  const nearEnd = flickPosition(from, to, velocity, duration, 1 - dt);
  assert.ok(Math.hypot(to.x - nearEnd.x, to.y - nearEnd.y) / (duration * dt) < .001);
});

test("extreme and backward flicks never cross the target plane or bounce at landing", () => {
  const dx = to.x - from.x, dy = to.y - from.y;
  const d2 = dx * dx + dy * dy;
  for (const velocity of [{ x: 500, y: -1000 }, { x: -500, y: 1000 }, { x: 0, y: 0 }, { x: -2, y: -1 }]) {
    let previous = 0;
    for (let i = 0; i <= 1000; i++) {
      const p = flickPosition(from, to, velocity, 235, i / 1000);
      const along = ((p.x - from.x) * dx + (p.y - from.y) * dy) / d2;
      assert.ok(along <= 1 + 1e-10);
      if (i > 500) assert.ok(along >= previous - 1e-10);
      previous = along;
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    }
  }
  assert.deepEqual(flickPosition(to, to, { x: 3, y: 0 }, 235, .5), to);
});
