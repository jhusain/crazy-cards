import assert from "node:assert/strict";
import test from "node:test";
import { PICKUP_DAMAGE_FADE_PER_MS,
  pickupDamageOpacity, pickupDamageTint, pickupFlightDuration, pickupImpact, pickupRecoil } from "../src/pickup-damage.ts";

test("forced-pickup redness scales to fifty percent and fades at one constant rate", () => {
  assert.equal(pickupDamageOpacity(0), 0);
  assert.equal(pickupDamageOpacity(1), .09375);
  assert.equal(pickupDamageOpacity(7), .25625);
  assert.equal(pickupDamageOpacity(16), .5);
  assert.equal(pickupDamageOpacity(32), .5);
  const impacts = [{ time: 100, pointsPerCard: 16 }];
  assert.equal(pickupDamageTint(99, impacts), 0);
  assert.equal(pickupDamageTint(100, impacts), .5);
  assert.equal(pickupDamageTint(600, impacts), .5 - 500 * PICKUP_DAMAGE_FADE_PER_MS);
  assert.equal(pickupDamageTint(725, impacts), 0);
});

test("a new forced card refreshes but never reduces the remaining damage tint", () => {
  const impacts = [{ time: 0, pointsPerCard: 16 }, { time: 300, pointsPerCard: 4 }];
  const before = pickupDamageTint(299, impacts);
  assert(before > pickupDamageOpacity(4));
  assert.equal(pickupDamageTint(300, impacts), .5 - 300 * PICKUP_DAMAGE_FADE_PER_MS);
  assert(pickupDamageTint(600, impacts) > 0);
});

test("the whole hand is knocked in the card's direction, overshoots, and settles", () => {
  const from = { x: 100, y: 100, width: 100 };
  const to = { x: 200, y: 400, width: 100 };
  const impact = pickupImpact(from, to, pickupFlightDuration(365, 16), 100, 16);
  const close = pickupImpact(from, { ...to, x: 100, y: 200 }, pickupFlightDuration(365, 16), 100, 16);
  const weak = pickupImpact(from, to, pickupFlightDuration(365, 1), 100, 1);
  assert(impact.y > close.y && impact.y > weak.y);
  assert(impact.duration > close.duration && impact.duration > weak.duration);
  assert(impact.feedbackStrength > close.feedbackStrength && impact.feedbackStrength > weak.feedbackStrength);
  assert.deepEqual(pickupRecoil(100, [impact]), { x: 0, y: 0 });
  const hit = pickupRecoil(100 + impact.duration * .16, [impact]);
  assert(hit.x > 0 && hit.y > 0);
  const overshoot = pickupRecoil(100 + impact.duration * .47, [impact]);
  assert(overshoot.x < 0 && overshoot.y < 0);
  assert.deepEqual(pickupRecoil(101 + impact.duration, [impact]), { x: 0, y: 0 });
});
