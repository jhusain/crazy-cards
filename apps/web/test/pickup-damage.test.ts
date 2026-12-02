import assert from "node:assert/strict";
import test from "node:test";
import { PICKUP_DAMAGE_FADE_PER_MS, PICKUP_DAMAGE_MAX_OPACITY, PICKUP_DAMAGE_MIN_OPACITY, PICKUP_RECOIL_DURATION,
  pickupDamageOpacity, pickupDamageTint, pickupRecoil } from "../src/pickup-damage.ts";

test("forced-pickup redness scales to eighty percent and fades at one constant rate", () => {
  assert.equal(pickupDamageOpacity(0), 0);
  assert.equal(pickupDamageOpacity(1), PICKUP_DAMAGE_MIN_OPACITY);
  assert.equal(pickupDamageOpacity(16), .8);
  assert.equal(pickupDamageOpacity(32), .8);
  const impacts = [{ time: 100, pointsPerCard: 16 }];
  assert.equal(pickupDamageTint(99, impacts), 0);
  assert.equal(pickupDamageTint(100, impacts), PICKUP_DAMAGE_MAX_OPACITY);
  assert.equal(pickupDamageTint(600, impacts), PICKUP_DAMAGE_MAX_OPACITY - 500 * PICKUP_DAMAGE_FADE_PER_MS);
  assert.equal(pickupDamageTint(1100, impacts), 0);
});

test("a new forced card refreshes but never reduces the remaining damage tint", () => {
  const impacts = [{ time: 0, pointsPerCard: 16 }, { time: 500, pointsPerCard: 4 }];
  const before = pickupDamageTint(499, impacts);
  assert(before > pickupDamageOpacity(4));
  assert.equal(pickupDamageTint(500, impacts), before - PICKUP_DAMAGE_FADE_PER_MS);
  assert(pickupDamageTint(900, impacts) > 0);
});

test("the whole hand is knocked in the card's direction, overshoots, and settles", () => {
  const impact = [{ time: 100, from: { x: 100, y: 100, width: 100 }, to: { x: 200, y: 400, width: 100 } }];
  assert.deepEqual(pickupRecoil(99, impact), { x: 0, y: 0 });
  const hit = pickupRecoil(100, impact);
  assert(hit.x > 0 && hit.y > 0);
  const overshoot = pickupRecoil(100 + PICKUP_RECOIL_DURATION * .5, impact);
  assert(overshoot.x < 0 && overshoot.y < 0);
  assert.deepEqual(pickupRecoil(100 + PICKUP_RECOIL_DURATION, impact), { x: 0, y: 0 });
});
