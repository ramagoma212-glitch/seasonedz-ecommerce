// Milestone 206: parcel contents estimate. Pure functions only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { computeContentsEstimate, parseMeasurementInput, ProductMeasurementError, type MeasuredUnit } from "./productMeasurements.service.js";

// The owner-confirmed weights (grams).
const ABC: MeasuredUnit = { label: "ABC Colouring Book", weightGrams: 108, weightVerified: true };
const OT: MeasuredUnit = { label: "Old Testament", weightGrams: 187, weightVerified: true };
const NT: MeasuredUnit = { label: "New Testament", weightGrams: 187, weightVerified: true };
const MINDFUL: MeasuredUnit = { label: "Mindfulness", weightGrams: 260, weightVerified: true };
const MARKERS_24: MeasuredUnit = { label: "Acrylic Markers (24 Colours)", weightGrams: 250, weightVerified: true };
const MARKERS_60: MeasuredUnit = { label: "Acrylic Markers (60 Colours)", weightGrams: null, weightVerified: false };
const CRAYONS: MeasuredUnit = { label: "12 Rotating Crayons", weightGrams: null, weightVerified: false };
const bundle = (label: string): MeasuredUnit => ({ label, weightGrams: 999, weightVerified: true });

test("single products multiply by quantity", () => {
  const estimate = computeContentsEstimate([{ quantity: 2, unit: ABC }, { quantity: 1, unit: MINDFUL }]);
  assert.equal(estimate.contentsWeightGrams, 108 * 2 + 260);
  assert.equal(estimate.complete, true);
});

test("a bundle counts only its parts, never its own weight as well", () => {
  const estimate = computeContentsEstimate([{ quantity: 1, unit: bundle("Old and New Testament Bundle"), components: [{ quantity: 1, unit: OT }, { quantity: 1, unit: NT }] }]);
  assert.equal(estimate.contentsWeightGrams, 374);
  assert.deepEqual(estimate.lines.map((l) => l.partOf), ["Old and New Testament Bundle", "Old and New Testament Bundle"]);
});

test("the confirmed bundles add up from their parts", () => {
  const cases: [MeasuredUnit[], number][] = [
    [[NT, MARKERS_24], 437],
    [[OT, MARKERS_24], 437],
    [[MINDFUL, MARKERS_24], 510],
  ];
  for (const [parts, grams] of cases) {
    const estimate = computeContentsEstimate([{ quantity: 1, unit: bundle("Bundle"), components: parts.map((unit) => ({ quantity: 1, unit })) }]);
    assert.equal(estimate.contentsWeightGrams, grams);
  }
});

test("bundle quantity multiplies every part", () => {
  const estimate = computeContentsEstimate([{ quantity: 3, unit: bundle("NT + markers"), components: [{ quantity: 1, unit: NT }, { quantity: 1, unit: MARKERS_24 }] }]);
  assert.equal(estimate.contentsWeightGrams, 437 * 3);
  assert.deepEqual(estimate.lines.map((l) => l.quantity), [3, 3]);
});

test("a missing measurement leaves the total unknown and is flagged, never guessed", () => {
  const estimate = computeContentsEstimate([
    { quantity: 1, unit: bundle("ABC and crayons"), components: [{ quantity: 1, unit: ABC }, { quantity: 1, unit: CRAYONS }] },
    { quantity: 1, unit: MARKERS_60 },
  ]);
  assert.equal(estimate.contentsWeightGrams, null);
  assert.equal(estimate.knownWeightGrams, 108);
  assert.equal(estimate.missingCount, 2);
  assert.equal(estimate.complete, false);
  assert.deepEqual(estimate.lines.map((l) => l.status), ["verified", "missing", "missing"]);
});

test("an unverified measurement is counted but flagged", () => {
  const estimate = computeContentsEstimate([{ quantity: 1, unit: { label: "Estimated item", weightGrams: 200, weightVerified: false } }]);
  assert.equal(estimate.contentsWeightGrams, 200);
  assert.equal(estimate.unverifiedCount, 1);
  assert.equal(estimate.complete, false);
});

test("measurement input: verified needs a value; book size without thickness can't be verified", () => {
  assert.throws(() => parseMeasurementInput({ shippingWeightVerified: true }), ProductMeasurementError);
  assert.throws(() => parseMeasurementInput({ shippingLengthCm: 29.7, shippingWidthCm: 21, shippingDimensionsVerified: true }), ProductMeasurementError);
  assert.throws(() => parseMeasurementInput({ shippingWeightGrams: 108.5 }), ProductMeasurementError);
  const ok = parseMeasurementInput({ shippingWeightGrams: "108", shippingWeightVerified: true, shippingLengthCm: 29.7, shippingWidthCm: 21 });
  assert.equal(ok.shippingWeightGrams, 108);
  assert.equal(ok.shippingWeightVerified, true);
  assert.equal(ok.shippingHeightCm, null);
  assert.equal(ok.shippingDimensionsVerified, false);
});

// --- Milestone 206.3: "the scale read 0.00" --------------------------------------------

test("scale read 0.00: the weight stays unknown (never zero) and can't be verified", () => {
  const out = parseMeasurementInput({ shippingWeightBelowScaleResolution: true });
  assert.equal(out.shippingWeightGrams, null);
  assert.equal(out.shippingWeightVerified, false);
  assert.equal(out.shippingWeightBelowScaleResolution, true);
  assert.throws(() => parseMeasurementInput({ shippingWeightBelowScaleResolution: true, shippingWeightGrams: 1 }), ProductMeasurementError);
  assert.throws(() => parseMeasurementInput({ shippingWeightGrams: 0 }), ProductMeasurementError);
  // Entering a real weight later clears the flag; leaving the field out keeps it.
  assert.equal(parseMeasurementInput({ shippingWeightGrams: 45 }).shippingWeightBelowScaleResolution, false);
  assert.equal("shippingWeightBelowScaleResolution" in parseMeasurementInput({}), false);
});

test("scale read 0.00: the contents estimate marks the item as below the scale, still missing", () => {
  const estimate = computeContentsEstimate([{ quantity: 1, unit: { label: "Crayons", weightGrams: null, weightVerified: false, weightBelowScaleResolution: true } }]);
  assert.equal(estimate.lines[0]!.status, "missing");
  assert.equal(estimate.lines[0]!.belowScaleResolution, true);
  assert.equal(estimate.contentsWeightGrams, null);
});
