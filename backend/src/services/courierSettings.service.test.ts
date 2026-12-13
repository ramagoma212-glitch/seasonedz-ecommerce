// Milestone 206.2: packaging profile rules (pure parsing, no database).

import { test } from "node:test";
import assert from "node:assert/strict";
import { CourierSettingsError, parsePackagingProfileMeasurements, parseServiceParcelLimits, readServiceParcelLimits } from "./courierSettings.service.js";

test("a flexible bag needs no fixed height, and unknown weight stays unknown", () => {
  const out = parsePackagingProfileMeasurements({ packagingType: "FLEXIBLE", lengthCm: 35, widthCm: 25, heightCm: 9 });
  assert.equal(out.packagingType, "FLEXIBLE");
  assert.equal(out.heightCm, null);
  assert.equal(out.packagingWeightKg, null);
  assert.equal(out.heightAllowanceCm, null);
  assert.equal(parsePackagingProfileMeasurements({ packagingType: "FLEXIBLE", lengthCm: 35, widthCm: 25, heightAllowanceCm: "0.5" }).heightAllowanceCm, 0.5);
});

test("a box still needs its outside height", () => {
  assert.throws(() => parsePackagingProfileMeasurements({ lengthCm: 32, widthCm: 24 }), CourierSettingsError);
  assert.equal(parsePackagingProfileMeasurements({ lengthCm: 32, widthCm: 24, heightCm: 4 }).heightCm, 4);
});

test("length and width are always required", () => {
  assert.throws(() => parsePackagingProfileMeasurements({ packagingType: "FLEXIBLE", widthCm: 25 }), CourierSettingsError);
  assert.throws(() => parsePackagingProfileMeasurements({ packagingType: "FLEXIBLE", lengthCm: 35 }), CourierSettingsError);
});

test("packaging can't be marked verified before its empty weight is known", () => {
  assert.throws(() => parsePackagingProfileMeasurements({ packagingType: "FLEXIBLE", lengthCm: 35, widthCm: 25, isVerified: true }), /Weigh the empty packaging/);
  const ok = parsePackagingProfileMeasurements({ packagingType: "FLEXIBLE", lengthCm: 35, widthCm: 25, packagingWeightKg: "0.02", isVerified: true });
  assert.equal(ok.packagingWeightKg, 0.02);
});

test("out-of-range values are refused", () => {
  assert.throws(() => parsePackagingProfileMeasurements({ packagingType: "FLEXIBLE", lengthCm: 35, widthCm: 25, heightAllowanceCm: 50 }), CourierSettingsError);
  assert.throws(() => parsePackagingProfileMeasurements({ packagingType: "FLEXIBLE", lengthCm: 0, widthCm: 25 }), CourierSettingsError);
});

// --- Milestone 206.3 ---------------------------------------------------------------------

test("service weight limits: codes are cleaned, duplicates and nonsense refused", () => {
  assert.deepEqual(parseServiceParcelLimits([{ code: " lox ", maxWeightKg: "1.5" }]).serviceParcelLimits, [{ code: "LOX", maxWeightKg: 1.5 }]);
  assert.deepEqual(parseServiceParcelLimits(null).serviceParcelLimits, []);
  assert.deepEqual(parseServiceParcelLimits(undefined), {});
  assert.throws(() => parseServiceParcelLimits([{ code: "LOX", maxWeightKg: 1 }, { code: "lox", maxWeightKg: 2 }]), /listed twice/);
  assert.throws(() => parseServiceParcelLimits([{ code: "LOX", maxWeightKg: 0 }]), CourierSettingsError);
  assert.throws(() => parseServiceParcelLimits([{ code: "<script>", maxWeightKg: 1 }]), CourierSettingsError);
  // Stored values are read defensively.
  assert.deepEqual(readServiceParcelLimits([{ code: "eco", maxWeightKg: 5 }, { code: 3 }, "x", null]), [{ code: "ECO", maxWeightKg: 5 }]);
  assert.deepEqual(readServiceParcelLimits(null), []);
});
