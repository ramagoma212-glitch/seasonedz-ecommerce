// Milestone 206.3: automatic multi-parcel packing rules. Pure functions
// only; nothing here touches the database or Courier Guy.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AllocationError,
  allocationMatchesOrder,
  choosePackaging,
  countUnits,
  planFromAllocation,
  planShipments,
  readParcelPlan,
  remeasurePlan,
  type PackLine,
  type PackUnit,
  type PlannedParcel,
  type ProfileForSelection,
} from "./parcelPacking.js";

// The shared flyer as it would look once the owner has weighed and
// measured it (test values only, not real measurements).
const FLYER: ProfileForSelection = {
  id: "courier-guy-a4-flyer",
  name: "Courier Guy A4 Flyer",
  isVerified: true,
  isActive: true,
  packagingType: "FLEXIBLE",
  packagingWeightKg: 0.02,
  packagingCost: 4,
  outer: [35, 25, null],
  heightAllowanceCm: 0.5,
  inner: null,
  maxContentsWeightKg: null,
  maxPackedWeightKg: 2,
};
// Today's production flyer: nominal size, 2 kg limit, nothing verified.
const FLYER_TODAY: ProfileForSelection = { ...FLYER, isVerified: false, packagingWeightKg: null, packagingCost: null, heightAllowanceCm: null };

const book = (key: string, label: string, grams: number, thickness: number | null, verified = true): PackUnit => ({
  key,
  label,
  quantity: 1,
  weightGrams: grams,
  weightVerified: verified,
  dims: thickness === null ? null : [29.7, 21, thickness],
  footprint: [29.7, 21],
  dimsVerified: verified && thickness !== null,
});
const line = (label: string, quantity: number, units: PackUnit[]): PackLine => ({ label, quantity, units, defaultProfileId: null });
const pack = (lines: PackLine[], profile = FLYER) => choosePackaging(lines, [profile], profile.id);

function totalPlaced(parcels: PlannedParcel[]): number {
  return parcels.reduce((n, p) => n + p.contents.reduce((m, c) => m + c.quantity, 0), 0);
}

test("single product: one flyer, contents listed, weight is products plus the empty flyer", () => {
  const decision = pack([line("ABC", 1, [book("i1", "ABC", 108, 0.6)])]);
  if (decision.status === "MANUAL") return assert.fail(decision.reason);
  assert.equal(decision.parcels.length, 1);
  const p = decision.parcels[0]!;
  assert.deepEqual(p.contents, [{ key: "i1", label: "ABC", quantity: 1 }]);
  assert.equal(p.weightKg, 0.128);
  assert.equal(p.heightCm, 1.1);
  assert.equal(p.contentsWeightGrams, 108);
  assert.equal(p.packagingWeightKg, 0.02);
  assert.equal(p.heightAllowanceCm, 0.5);
  assert.equal(p.verified, true);
});

test("multiple books: as many flyers as the thickness rule needs, every book placed exactly once", () => {
  const lines = [line("OT", 4, [book("i1", "OT", 187, 0.8)]), line("NT", 3, [book("i2", "NT", 187, 0.8)])];
  const decision = pack(lines);
  if (decision.status === "MANUAL") return assert.fail(decision.reason);
  // 21 cm wide + n x 0.8 cm must fit 25 cm: at most 5 books per flyer.
  assert.equal(decision.parcels.length, 2);
  assert.equal(totalPlaced(decision.parcels), 7);
  assert.ok(allocationMatchesOrder(countUnits(lines), decision.parcels));
  for (const p of decision.parcels) assert.ok(21 + (p.heightCm! - 0.5) <= 25 + 1e-9);
  assert.equal(decision.verified, true);
});

test("bundles: every part of every bundle is allocated exactly once", () => {
  const bundle = line("Bible bundle", 2, [book("b1:ot", "OT", 187, 0.8), book("b1:nt", "NT", 187, 0.8), { ...book("b1:m", "Markers", 250, 3), dims: [20, 18, 3], footprint: [20, 18] }]);
  const lines = [bundle, line("ABC", 1, [book("i2", "ABC", 108, 0.6)])];
  const decision = pack(lines);
  if (decision.status === "MANUAL") return assert.fail(decision.reason);
  assert.equal(totalPlaced(decision.parcels), 7);
  assert.ok(allocationMatchesOrder(countUnits(lines), decision.parcels));
  // Never over the 2 kg packed limit.
  for (const p of decision.parcels) assert.ok(p.weightKg! <= 2);
});

test("bulk order: 40 books become 8 flyers of 5, nothing omitted or duplicated", () => {
  const lines = [line("OT", 40, [book("i1", "OT", 187, 0.8)])];
  const decision = pack(lines);
  if (decision.status === "MANUAL") return assert.fail(decision.reason);
  assert.equal(decision.parcels.length, 8);
  assert.deepEqual(decision.parcels.map((p) => p.contents[0]!.quantity), [5, 5, 5, 5, 5, 5, 5, 5]);
  assert.deepEqual(decision.parcels.map((p) => p.index), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(allocationMatchesOrder(countUnits(lines), decision.parcels));
  assert.equal(decision.contentsWeightGrams, 40 * 187);
});

test("overweight: the 2 kg packed limit splits thin but heavy books by weight", () => {
  // 260 g books, 0.3 cm thick: size allows 13 per flyer, weight allows 7
  // (7 x 260 g + 20 g flyer = 1.84 kg; 8 would be 2.1 kg).
  const lines = [line("Mindfulness", 10, [book("i1", "Mindfulness", 260, 0.3)])];
  const decision = pack(lines);
  if (decision.status === "MANUAL") return assert.fail(decision.reason);
  assert.deepEqual(decision.parcels.map((p) => p.contents[0]!.quantity), [7, 3]);
  assert.ok(decision.parcels.every((p) => p.weightKg! <= 2));
  // A stricter limit is honoured too.
  const strict = pack(lines, { ...FLYER, maxPackedWeightKg: 1 });
  assert.ok(strict.status === "AUTO_STANDARD" && strict.parcels.every((p) => p.weightKg! <= 1));
});

test("overweight single item and oversized item go to staff, never into a flyer", () => {
  const heavy: PackUnit = { key: "h", label: "Gift box", quantity: 1, weightGrams: 2100, weightVerified: true, dims: [30, 20, 2], dimsVerified: true };
  const tooHeavy = pack([line("Gift box", 1, [heavy])]);
  assert.ok(tooHeavy.status === "MANUAL" && tooHeavy.doesNotFit);
  const poster: PackUnit = { key: "p", label: "Poster", quantity: 1, weightGrams: 150, weightVerified: true, dims: [60, 40, 0.5], dimsVerified: true };
  const oversized = pack([line("Poster", 1, [poster]), line("ABC", 1, [book("i2", "ABC", 108, 0.6)])]);
  assert.ok(oversized.status === "MANUAL" && /Poster \(60 x 40 cm\) is larger than one Courier Guy A4 Flyer/.test(oversized.reason));
  const thick: PackUnit = { key: "t", label: "Box set", quantity: 1, weightGrams: 900, weightVerified: true, dims: [29.7, 21, 5], dimsVerified: true };
  const tooThick = pack([line("Box set", 1, [thick])]);
  assert.ok(tooThick.status === "MANUAL" && /too thick/.test(tooThick.reason));
});

test("crayons that read 0.00 on the scale: weight unknown (not zero), parcel blocked, clear reason", () => {
  const crayons: PackUnit = { key: "c", label: "Rotating Wax Crayons", quantity: 1, weightGrams: null, weightVerified: false, weightBelowScaleResolution: true, dims: [15, 5, 2], dimsVerified: false };
  const decision = pack([line("Crayons", 1, [crayons]), line("ABC", 1, [book("i2", "ABC", 108, 0.6)])]);
  if (decision.status === "MANUAL") return assert.fail(decision.reason);
  assert.equal(decision.verified, false);
  assert.equal(decision.contentsWeightGrams, null);
  const p = decision.parcels[0]!;
  assert.equal(p.weightKg, null);
  assert.ok(p.issues.includes("Rotating Wax Crayons: too light for the scale (it read 0.00), weigh it on a more precise scale"));
  assert.ok(!p.issues.some((i) => /Rotating Wax Crayons: weight unknown/.test(i)));
});

test("today's data: nominal 35 x 25 flyer, unknown empty weight and book thickness give an honest minimum", () => {
  const lines = [line("ABC", 3, [book("i1", "ABC", 108, null, false)])];
  const decision = pack(lines, FLYER_TODAY);
  if (decision.status === "MANUAL") return assert.fail(decision.reason);
  assert.equal(decision.parcels.length, 1);
  assert.equal(decision.verified, false);
  assert.equal(decision.parcels[0]!.weightKg, null);
  assert.equal(decision.parcels[0]!.heightCm, null);
  assert.ok(decision.issues.includes("Courier Guy A4 Flyer: empty weight unknown"));
  assert.ok(decision.issues.includes("The number of parcels is a minimum until every item's weight and thickness are measured"));
});

test("staff allocation: valid plans are measured; omissions, duplicates, unknown items and overfull flyers are refused", () => {
  const lines = [line("OT", 3, [book("i1", "OT", 187, 0.8)]), line("ABC", 1, [book("i2", "ABC", 108, 0.6)])];
  const units = countUnits(lines);
  const parcels = planFromAllocation(FLYER, units, [
    { key: "i1", parcel: 3, quantity: 2 },
    { key: "i1", parcel: 7, quantity: 1 },
    { key: "i2", parcel: 7, quantity: 1 },
  ]);
  // Renumbered 1, 2 in the order used.
  assert.deepEqual(parcels.map((p) => p.index), [1, 2]);
  assert.deepEqual(parcels[1]!.contents.map((c) => `${c.key}=${c.quantity}`), ["i1=1", "i2=1"]);
  assert.ok(allocationMatchesOrder(units, parcels));

  assert.throws(() => planFromAllocation(FLYER, units, [{ key: "i1", parcel: 1, quantity: 3 }]), /ABC: 1 must be packed, but 0 are placed/);
  assert.throws(
    () => planFromAllocation(FLYER, units, [{ key: "i1", parcel: 1, quantity: 3 }, { key: "i2", parcel: 1, quantity: 1 }, { key: "i2", parcel: 2, quantity: 1 }]),
    /ABC: 1 must be packed, but 2 are placed/
  );
  assert.throws(() => planFromAllocation(FLYER, units, [{ key: "nope", parcel: 1, quantity: 1 }]), AllocationError);
  assert.throws(() => planFromAllocation(FLYER, units, [{ key: "i1", parcel: 0, quantity: 3 }, { key: "i2", parcel: 1, quantity: 1 }]), /whole numbers from 1/);
  const many = countUnits([line("OT", 6, [book("i1", "OT", 187, 0.8)])]);
  assert.throws(() => planFromAllocation(FLYER, many, [{ key: "i1", parcel: 1, quantity: 6 }]), /Parcel 1 is too full/);
  assert.throws(() => planFromAllocation({ ...FLYER, packagingType: "RIGID" }, units, []), /bag packaging/);
});

test("re-measuring keeps what is in each parcel; a changed order is worked out again", () => {
  const lines = [line("OT", 6, [book("i1", "OT", 187, 0.8)])];
  const decision = pack(lines);
  if (decision.status === "MANUAL") return assert.fail(decision.reason);
  const plan = { version: 1 as const, source: "STAFF_ALLOCATION", parcels: decision.parcels };
  // The flyer's empty weight changes: same contents, new weights.
  const again = remeasurePlan({ ...FLYER, packagingWeightKg: 0.05 }, countUnits(lines), plan)!;
  assert.deepEqual(again.map((p) => p.contents[0]!.quantity), [5, 1]);
  assert.equal(again[1]!.weightKg, 0.237);
  // A different order no longer matches the stored contents.
  assert.equal(remeasurePlan(FLYER, countUnits([line("OT", 7, [book("i1", "OT", 187, 0.8)])]), plan), null);
});

test("stored plans: read back as saved, and old single-parcel orders still work", () => {
  const legacy = readParcelPlan({ parcelSource: "MANUAL", parcelMeasurementsVerified: true, parcelWeightKg: "0.8", parcelLengthCm: 32, parcelWidthCm: 24, parcelHeightCm: 4 });
  assert.equal(legacy!.parcels.length, 1);
  assert.equal(legacy!.parcels[0]!.weightKg, 0.8);
  assert.equal(legacy!.parcels[0]!.verified, true);
  assert.equal(readParcelPlan({ parcelWeightKg: null }), null);
  const saved = readParcelPlan({ parcelPlan: { version: 1, source: "AUTO_STANDARD", parcels: [{ weightKg: 1, lengthCm: 35, widthCm: 25, heightCm: 3, contents: [{ key: "a", label: "A", quantity: 2 }], verified: true }] } });
  assert.equal(saved!.parcels[0]!.index, 1);
  assert.deepEqual(saved!.parcels[0]!.contents, [{ key: "a", label: "A", quantity: 2 }]);
});

test("shipments: door delivery is one shipment; locker delivery is one per parcel until more are allowed", () => {
  assert.deepEqual(planShipments(3, false, 1), [[1, 2, 3]]);
  assert.deepEqual(planShipments(3, true, 1), [[1], [2], [3]]);
  assert.deepEqual(planShipments(3, true, 2), [[1, 2], [3]]);
  assert.deepEqual(planShipments(1, true, 1), [[1]]);
  assert.deepEqual(planShipments(2, true, 0), [[1], [2]]);
});
