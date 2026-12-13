// Milestone 206.9: a locker saved on an order must come from this site's own
// locker search, unedited and recent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LOCKER_CHOICE_TTL_MS, checkLockerChoice, signLockerChoice } from "./lockerChoiceToken.js";
import { assertLockerChoice, OrderError } from "../services/order.service.js";
import { validateLockerPickupPoint } from "../validators/order.validator.js";

const LOCKER = { id: "CG1079", provider: "tcg-locker", name: "Erasmia Crossing", address: "517 Helena Street, Erasmia, Centurion, 0183" };
const NOW = Date.UTC(2026, 11, 13, 18, 0, 0);

test("a locker from the search, sent back unchanged, is accepted", () => {
  const token = signLockerChoice(LOCKER, NOW);
  assert.equal(checkLockerChoice(LOCKER, token, NOW + 60_000), "ok");
});

test("an edited locker id, name, provider or address is refused", () => {
  const token = signLockerChoice(LOCKER, NOW);
  assert.equal(checkLockerChoice({ ...LOCKER, id: "CG1080" }, token, NOW), "invalid");
  assert.equal(checkLockerChoice({ ...LOCKER, name: "Somewhere Else" }, token, NOW), "invalid");
  assert.equal(checkLockerChoice({ ...LOCKER, provider: "other" }, token, NOW), "invalid");
  assert.equal(checkLockerChoice({ ...LOCKER, address: null }, token, NOW), "invalid");
});

test("a missing, made-up or expired signature is refused", () => {
  assert.equal(checkLockerChoice(LOCKER, undefined, NOW), "missing");
  assert.equal(checkLockerChoice(LOCKER, "", NOW), "missing");
  assert.equal(checkLockerChoice(LOCKER, "abc", NOW), "invalid");
  assert.equal(checkLockerChoice(LOCKER, `${NOW}.${"0".repeat(64)}`, NOW), "invalid");
  const token = signLockerChoice(LOCKER, NOW);
  assert.equal(checkLockerChoice(LOCKER, token, NOW + LOCKER_CHOICE_TTL_MS + 1), "expired");
  assert.equal(checkLockerChoice(LOCKER, signLockerChoice(LOCKER, NOW + 60 * 60 * 1000), NOW), "expired");
});

test("the signature survives order validation's own cleaning of the locker fields", () => {
  const token = signLockerChoice(LOCKER, NOW);
  const { point } = validateLockerPickupPoint({ id: ` ${LOCKER.id} `, name: `${LOCKER.name}  `, provider: LOCKER.provider, address: LOCKER.address, token });
  assert.ok(point);
  assert.equal(checkLockerChoice(point!, point!.token, NOW), "ok");
});

test("order creation: a locker order needs a signed locker; picker on means a locker is required; other methods are untouched", () => {
  const point = { ...LOCKER, token: signLockerChoice(LOCKER, NOW) };
  assert.doesNotThrow(() => assertLockerChoice({ deliveryMethod: "COURIER_LOCKER", lockerPickupPoint: point }, true, NOW));
  assert.throws(() => assertLockerChoice({ deliveryMethod: "COURIER_LOCKER", lockerPickupPoint: { ...point, token: null } }, true, NOW), (e: unknown) => e instanceof OrderError && /from the locker search/.test(e.message));
  assert.throws(() => assertLockerChoice({ deliveryMethod: "COURIER_LOCKER", lockerPickupPoint: { ...point, id: "CG9999" } }, false, NOW), (e: unknown) => e instanceof OrderError && e.statusCode === 400);
  assert.throws(() => assertLockerChoice({ deliveryMethod: "COURIER_LOCKER", lockerPickupPoint: null }, true, NOW), OrderError);
  // Picker still off: the existing "we arrange the nearest locker" order keeps working.
  assert.doesNotThrow(() => assertLockerChoice({ deliveryMethod: "COURIER_LOCKER", lockerPickupPoint: null }, false, NOW));
  assert.doesNotThrow(() => assertLockerChoice({ deliveryMethod: "COURIER_DOOR", lockerPickupPoint: null }, true, NOW));
});
