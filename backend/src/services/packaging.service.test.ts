// Milestone 206.1/206.2: automatic packaging. Pure selection rules
// (boxes and the A4 flyer bag) plus the order-level apply, prepare and
// refresh steps with Prisma replaced by fakes.

import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { courierGuyConfig } from "../config/courierGuy.js";
import {
  ParcelAllocationError,
  applyAutomaticPackaging,
  choosePackaging,
  evaluateFlexibleBag,
  fitsStacked,
  prepareFulfilmentForPaidOrder,
  readParcelPlan,
  refreshOpenOrderPackaging,
  saveParcelAllocation,
  type PackLine,
  type PackUnit,
  type ParcelPlan,
  type ProfileForSelection,
} from "./packaging.service.js";

const restores: (() => void)[] = [];
afterEach(() => {
  while (restores.length) restores.pop()!();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function stub<T extends object, K extends keyof T>(obj: T, key: K, impl: any) {
  const original = obj[key];
  const value = typeof impl === "function" ? mock.fn(impl) : impl;
  obj[key] = value as T[K];
  restores.push(() => {
    obj[key] = original;
  });
  return value;
}

const MAILER: ProfileForSelection = { id: "mailer", name: "A4 mailer", isVerified: true, isActive: true, packagingWeightKg: 0.06, packagingCost: 6, outer: [32, 24, 4], inner: [31, 22.5, 3], maxContentsWeightKg: 1.5 };
const BOX: ProfileForSelection = { id: "box", name: "A4 box", isVerified: true, isActive: true, packagingWeightKg: 0.15, packagingCost: 9, outer: [33, 25, 10], inner: [31, 23, 9], maxContentsWeightKg: 5 };
const UNVERIFIED: ProfileForSelection = { id: "draft", name: "Draft box", isVerified: false, isActive: true, packagingWeightKg: 0.1, packagingCost: 5, outer: [40, 30, 10], inner: [39, 29, 9], maxContentsWeightKg: 10 };

const book = (label: string, grams: number, thickness: number | null): PackUnit => ({
  label,
  quantity: 1,
  weightGrams: grams,
  weightVerified: true,
  dims: thickness === null ? null : [29.7, 21, thickness],
  dimsVerified: thickness !== null,
});
const MARKERS: PackUnit = { label: "Markers 24", quantity: 1, weightGrams: 250, weightVerified: true, dims: [20, 18, 3], dimsVerified: true };
const line = (label: string, quantity: number, units: PackUnit[], defaultProfileId: string | null = null): PackLine => ({ label, quantity, units, defaultProfileId });

test("standard order: one product with a verified default profile is packed automatically", () => {
  const decision = choosePackaging([line("ABC", 1, [book("ABC", 108, null)], "mailer")], [MAILER, BOX]);
  assert.equal(decision.status, "AUTO_STANDARD");
  if ("profile" in decision) {
    assert.equal(decision.profile.id, "mailer");
    assert.deepEqual(decision.parcel, { weightKg: 0.168, lengthCm: 32, widthCm: 24, heightCm: 4 });
    assert.equal(decision.contentsWeightGrams, 108);
  }
});

test("standard bundle: the bundle's own default profile is used and its weight comes from its parts", () => {
  const decision = choosePackaging([line("NT + markers", 1, [book("NT", 187, null), MARKERS], "box")], [MAILER, BOX]);
  assert.equal(decision.status, "AUTO_STANDARD");
  if ("profile" in decision) assert.equal(decision.parcel.weightKg, 0.587);
});

test("an unverified default profile gives an estimate only, never a verified parcel", () => {
  const decision = choosePackaging([line("ABC", 1, [book("ABC", 108, null)], "draft")], [UNVERIFIED]);
  assert.equal(decision.status, "AUTO_STANDARD");
  if ("profile" in decision) {
    assert.equal(decision.verified, false);
    assert.ok(decision.issues.some((i) => /Draft box: packaging not verified/.test(i)));
  }
});

test("missing or unverified product weight never gives a verified parcel and is never guessed", () => {
  const crayons: PackUnit = { label: "Crayons", quantity: 1, weightGrams: null, weightVerified: false, dims: null, dimsVerified: false };
  const decision = choosePackaging([line("ABC + crayons", 1, [book("ABC", 108, null), crayons], "box")], [BOX]);
  assert.equal(decision.status, "AUTO_STANDARD");
  if ("profile" in decision) {
    assert.equal(decision.parcel.weightKg, null);
    assert.equal(decision.contentsWeightGrams, null);
    assert.equal(decision.verified, false);
    assert.ok(decision.issues.includes("Crayons: weight unknown"));
  }
  const unverified = choosePackaging([line("X", 1, [{ ...MARKERS, weightVerified: false }], "box")], [BOX]);
  assert.ok("profile" in unverified && unverified.verified === false && unverified.issues.includes("Markers 24: weight not verified"));
  // With no default packaging at all, unknown weight still needs staff.
  const noDefault = choosePackaging([line("ABC + crayons", 2, [book("ABC", 108, null), crayons])], [BOX]);
  assert.equal(noDefault.status, "MANUAL");
  if (noDefault.status === "MANUAL") assert.match(noDefault.reason, /Crayons has no verified weight/);
});

test("multiple quantities: the smallest verified packaging that really fits is chosen", () => {
  const two = choosePackaging([line("OT", 2, [book("OT", 187, 0.8)], "mailer")], [BOX, MAILER]);
  assert.equal(two.status, "AUTO_CAPACITY");
  if ("profile" in two) {
    assert.equal(two.profile.id, "mailer");
    assert.equal(two.parcel.weightKg, 0.434);
  }
  const five = choosePackaging([line("OT", 5, [book("OT", 187, 0.8)], "mailer")], [BOX, MAILER]);
  assert.equal(five.status, "AUTO_CAPACITY");
  if ("profile" in five) assert.equal(five.profile.id, "box");
});

test("mixed cart: items must all fit and stay within the weight limit", () => {
  const mixed = choosePackaging([line("Mindfulness", 1, [book("Mindfulness", 260, 1)]), line("Markers", 1, [MARKERS])], [MAILER, BOX]);
  assert.equal(mixed.status, "AUTO_CAPACITY");
  if ("profile" in mixed) assert.equal(mixed.profile.id, "box");

  const heavy = choosePackaging([line("Mindfulness", 30, [book("Mindfulness", 260, 0.1)])], [MAILER, BOX]);
  assert.equal(heavy.status, "MANUAL");
  if (heavy.status === "MANUAL") assert.match(heavy.reason, /No verified packaging/);
});

test("multiple items with an unverified size (book thickness unknown) go to staff", () => {
  const decision = choosePackaging([line("OT", 2, [book("OT", 187, null)], "mailer")], [MAILER, BOX]);
  assert.equal(decision.status, "MANUAL");
  if (decision.status === "MANUAL") {
    assert.match(decision.reason, /OT has no verified size/);
    assert.equal(decision.contentsWeightGrams, 374);
  }
});

test("profiles without an inside size or weight limit are never used for capacity matching", () => {
  const noInner: ProfileForSelection = { ...BOX, id: "noinner", inner: null };
  const noLimit: ProfileForSelection = { ...BOX, id: "nolimit", maxContentsWeightKg: null };
  const decision = choosePackaging([line("OT", 2, [book("OT", 187, 0.8)])], [noInner, noLimit]);
  assert.equal(decision.status, "MANUAL");
});

// --- Milestone 206.2: the Courier Guy A4 flyer bag ------------------------------------

const FLYER_UNVERIFIED: ProfileForSelection = {
  id: "courier-guy-a4-flyer",
  name: "Courier Guy A4 Flyer",
  isVerified: false,
  isActive: true,
  packagingType: "FLEXIBLE",
  packagingWeightKg: null,
  packagingCost: null,
  outer: [35, 25, null],
  heightAllowanceCm: null,
  inner: null,
  maxContentsWeightKg: null,
};
const FLYER: ProfileForSelection = { ...FLYER_UNVERIFIED, isVerified: true, packagingWeightKg: 0.02, packagingCost: 3.5, heightAllowanceCm: 0.5 };
const measuredBook = (label: string, grams: number, thickness: number): PackUnit => ({ ...book(label, grams, thickness) });
const footprintBook = (label: string, grams: number): PackUnit => ({ ...book(label, grams, null), footprint: [29.7, 21] });

test("flyer: a standard book order is fully automatic once everything is verified", () => {
  const decision = choosePackaging([line("ABC", 1, [measuredBook("ABC", 108, 0.6)])], [FLYER], "courier-guy-a4-flyer");
  assert.equal(decision.status, "AUTO_STANDARD");
  if ("profile" in decision) {
    assert.equal(decision.profile.id, "courier-guy-a4-flyer");
    // Weight: products + empty bag. Height: stack thickness + allowance.
    assert.deepEqual(decision.parcel, { weightKg: 0.128, lengthCm: 35, widthCm: 25, heightCm: 1.1 });
    assert.equal(decision.verified, true);
    assert.deepEqual(decision.issues, []);
  }
});

test("flyer: the store default applies to products without their own packaging", () => {
  const decision = choosePackaging([line("OT", 1, [measuredBook("OT", 187, 0.8)]), line("NT", 1, [measuredBook("NT", 187, 0.8)])], [FLYER, BOX], "courier-guy-a4-flyer");
  assert.equal(decision.status, "AUTO_STANDARD");
  if ("profile" in decision) {
    assert.equal(decision.profile.id, "courier-guy-a4-flyer");
    assert.deepEqual(decision.parcel, { weightKg: 0.394, lengthCm: 35, widthCm: 25, heightCm: 2.1 });
  }
});

test("flyer: today's data (unverified bag, unknown book thickness) gives an honest partial estimate", () => {
  const decision = choosePackaging([line("ABC", 1, [footprintBook("ABC", 108)])], [FLYER_UNVERIFIED], "courier-guy-a4-flyer");
  assert.equal(decision.status, "AUTO_STANDARD");
  if ("profile" in decision) {
    assert.equal(decision.verified, false);
    // Nothing is invented: unknown bag weight and book thickness stay unknown.
    assert.deepEqual(decision.parcel, { weightKg: null, lengthCm: 35, widthCm: 25, heightCm: null });
    assert.equal(decision.contentsWeightGrams, 108);
    assert.deepEqual(decision.issues, ["ABC: thickness unknown", "Courier Guy A4 Flyer: empty weight unknown", "Courier Guy A4 Flyer: packaging not verified yet"]);
  }
});

test("flyer: an unverified size or weight keeps the parcel unverified even when the bag is verified", () => {
  const decision = choosePackaging([line("Markers", 1, [{ ...MARKERS, dimsVerified: false }])], [FLYER], "courier-guy-a4-flyer");
  assert.ok("profile" in decision);
  if ("profile" in decision) {
    assert.deepEqual(decision.parcel, { weightKg: 0.27, lengthCm: 35, widthCm: 25, heightCm: 3.5 });
    assert.equal(decision.verified, false);
    assert.deepEqual(decision.issues, ["Markers 24: size not verified"]);
  }
});

test("flyer (206.3): orders that don't fit one bag go into more bags; only items that fit no bag go to staff", () => {
  // Six books of 0.8 cm: 21 cm + 4.8 cm is wider than the 25 cm bag, so
  // five go in one flyer (21 + 4.0 = 25) and one in a second.
  const six = choosePackaging([line("OT", 6, [measuredBook("OT", 187, 0.8)])], [FLYER], "courier-guy-a4-flyer");
  if (six.status === "MANUAL") return assert.fail(six.reason);
  {
    assert.equal(six.parcels.length, 2);
    assert.deepEqual(six.parcels.map((p) => p.contents[0]!.quantity), [5, 1]);
    assert.equal(six.contentsWeightGrams, 1122);
    assert.equal(six.verified, true);
    assert.match(six.note, /2 x Courier Guy A4 Flyer for 6 item\(s\)/);
  }
  // Five fit exactly in one.
  const five = choosePackaging([line("OT", 5, [measuredBook("OT", 187, 0.8)])], [FLYER], "courier-guy-a4-flyer");
  assert.ok(five.status === "AUTO_STANDARD" && five.parcels.length === 1);
  // Larger than the bag itself: no number of bags helps.
  const poster: PackUnit = { label: "Poster", quantity: 1, weightGrams: 200, weightVerified: true, dims: [42, 30, 0.2], dimsVerified: true };
  const big = choosePackaging([line("Poster", 1, [poster])], [FLYER], "courier-guy-a4-flyer");
  assert.ok(big.status === "MANUAL" && big.doesNotFit && /larger than one Courier Guy A4 Flyer/.test(big.reason));
  // Over the bag's weight limit: split by weight (two books of 187 g per 500 g bag).
  const heavy = choosePackaging([line("OT", 4, [measuredBook("OT", 187, 0.8)])], [{ ...FLYER, maxContentsWeightKg: 0.5 }], "courier-guy-a4-flyer");
  assert.ok(heavy.status === "AUTO_STANDARD" && heavy.parcels.length === 2 && heavy.parcels.every((p) => (p.contentsWeightGrams ?? 0) <= 500));
  // One item heavier than a whole bag may carry goes to staff.
  const anvil: PackUnit = { label: "Heavy set", quantity: 1, weightGrams: 2500, weightVerified: true, dims: [30, 20, 3], dimsVerified: true };
  const tooHeavy = choosePackaging([line("Heavy set", 1, [anvil])], [{ ...FLYER, maxPackedWeightKg: 2 }], "courier-guy-a4-flyer");
  assert.ok(tooHeavy.status === "MANUAL" && tooHeavy.doesNotFit && /more than one Courier Guy A4 Flyer may carry/.test(tooHeavy.reason));
  // Unknown thicknesses: the bags are counted with what is known, and the
  // count is flagged as a minimum.
  const unknownPlus = choosePackaging([line("Markers", 2, [MARKERS]), line("ABC", 1, [footprintBook("ABC", 108)])], [FLYER_UNVERIFIED], "courier-guy-a4-flyer");
  assert.ok(unknownPlus.status === "AUTO_STANDARD" && unknownPlus.parcels.length === 2 && !unknownPlus.verified);
  if (unknownPlus.status === "AUTO_STANDARD") assert.ok(unknownPlus.issues.includes("The number of parcels is a minimum until every item's weight and thickness are measured"));
});

test("flyer (206.3): the store's standard flyer is used even when another verified box would fit", () => {
  // Milestone 206.2 preferred a verified box over an unverified flyer. The
  // A4 flyer is now the store's standard packaging, so it always applies;
  // booking stays blocked until the flyer itself is verified.
  const decision = choosePackaging([line("OT", 2, [measuredBook("OT", 187, 0.8)])], [FLYER_UNVERIFIED, MAILER], "courier-guy-a4-flyer");
  assert.equal(decision.status, "AUTO_STANDARD");
  if ("profile" in decision) {
    assert.equal(decision.profile.id, "courier-guy-a4-flyer");
    assert.equal(decision.verified, false);
  }
});

test("flexible bag rule: length and width each need room for the stack thickness", () => {
  const units = (thickness: number, count: number) => [{ unit: measuredBook("Book", 100, thickness), count }];
  assert.equal(evaluateFlexibleBag(FLYER, units(4, 1), 100).fits, true);
  assert.equal(evaluateFlexibleBag(FLYER, units(4.1, 1), 100).fits, false);
  const tiny = evaluateFlexibleBag(FLYER, [{ unit: { label: "Card", quantity: 1, weightGrams: 5, weightVerified: true, dims: [10, 8, 0.1], dimsVerified: true }, count: 1 }], 5);
  // Never below the courier's 1 cm minimum.
  assert.ok(tiny.fits && tiny.parcel.heightCm === 1);
});

test("stacked fit check respects footprint and total thickness", () => {
  assert.equal(fitsStacked([31, 22.5, 3], [{ dims: [29.7, 21, 0.8], count: 3 }]), true);
  assert.equal(fitsStacked([31, 22.5, 3], [{ dims: [29.7, 21, 0.8], count: 4 }]), false);
  assert.equal(fitsStacked([25, 20, 10], [{ dims: [29.7, 21, 0.8], count: 1 }]), false);
});

// --- Applying to an order -------------------------------------------------------------

function orderRow(overrides: Record<string, unknown> = {}, shipping: Record<string, unknown> = {}) {
  return {
    id: "order-1",
    status: "CONFIRMED",
    paymentStatus: "PAID",
    paymentMethod: "PAYFAST",
    total: new Prisma.Decimal(190),
    deliveryMethod: "COURIER_DOOR",
    items: [{ productType: "PHYSICAL" }],
    shipping: { parcelSource: null, packedAt: null, courierShipmentId: null, courierBookedAt: null, bookingInFlightAt: null, bookingOutcomeUncertain: false, ...shipping },
    ...overrides,
  };
}

const ITEM_ABC = {
  productName: "ABC Colouring Book",
  quantity: 1,
  variant: null,
  product: {
    name: "ABC Colouring Book",
    shippingWeightGrams: 108,
    shippingWeightVerified: true,
    shippingLengthCm: new Prisma.Decimal(29.7),
    shippingWidthCm: new Prisma.Decimal(21),
    shippingHeightCm: null,
    shippingDimensionsVerified: false,
    defaultPackagingProfileId: "mailer",
    bundleComponents: [],
  },
};

const PROFILE_ROW = {
  id: "mailer",
  name: "A4 mailer",
  isVerified: true,
  isActive: true,
  packagingType: "RIGID",
  heightAllowanceCm: null,
  packagingWeightKg: new Prisma.Decimal(0.06),
  packagingCost: new Prisma.Decimal(6),
  lengthCm: new Prisma.Decimal(32),
  widthCm: new Prisma.Decimal(24),
  heightCm: new Prisma.Decimal(4),
  innerLengthCm: null,
  innerWidthCm: null,
  innerHeightCm: null,
  maxContentsWeightKg: null,
};

const FLYER_ROW = {
  id: "courier-guy-a4-flyer",
  name: "Courier Guy A4 Flyer",
  isVerified: false,
  isActive: true,
  packagingType: "FLEXIBLE",
  packagingWeightKg: null,
  packagingCost: null,
  lengthCm: new Prisma.Decimal(35),
  widthCm: new Prisma.Decimal(25),
  heightCm: null,
  heightAllowanceCm: null,
  innerLengthCm: null,
  innerWidthCm: null,
  innerHeightCm: null,
  maxContentsWeightKg: null,
};

function fakeDb(order: ReturnType<typeof orderRow> | null, items: unknown[] = [ITEM_ABC], profiles: unknown[] = [PROFILE_ROW], prepared = false, storeDefault: string | null = null) {
  const events: { type: string; message: string }[] = [];
  const updates: Record<string, unknown>[] = [];
  stub(prisma.order, "findUnique", async () => order);
  stub(prisma.courierSettings, "findUnique", async () => (storeDefault ? { defaultPackagingProfileId: storeDefault } : null));
  stub(prisma.orderItem, "findMany", async () => items);
  stub(prisma.packagingProfile, "findMany", async () => profiles);
  stub(prisma.shipping, "update", async ({ data }: { data: Record<string, unknown> }) => {
    updates.push(data);
    return data;
  });
  stub(prisma.courierEvent, "create", async ({ data }: { data: { type: string; message: string } }) => {
    events.push({ type: data.type, message: data.message });
    return data;
  });
  stub(prisma.courierEvent, "findFirst", async () => (prepared ? { id: "e1" } : null));
  stub(courierGuyConfig, "enabled", false);
  return { events, updates };
}

test("apply: a standard paid order gets packaging and a verified measurement snapshot", async () => {
  const db = fakeDb(orderRow());
  const outcome = await applyAutomaticPackaging("SG-2026-TEST");
  assert.equal(outcome.applied, true);
  const u = db.updates[0]!;
  assert.equal(String(u.parcelWeightKg), "0.168");
  assert.equal(u.parcelSource, "AUTO_STANDARD");
  assert.equal(u.parcelMeasurementsVerified, true);
  assert.equal(u.packagingProfileName, "A4 mailer");
  assert.equal(String(u.packagingWeightKgSnapshot), "0.06");
  assert.equal(u.contentsWeightGrams, 108);
  assert.equal(u.packedAt, undefined);
  assert.equal(db.events[0]!.type, "PACKAGING_ASSIGNED");
});

test("apply: never overrides staff measurements, a packed parcel or a booking", async () => {
  for (const shipping of [
    { parcelSource: "MANUAL" },
    { parcelSource: "MANUAL", packedAt: new Date() },
    { packedAt: new Date() },
    { courierShipmentId: "9" },
    { parcelSource: "AUTO_STANDARD", courierBookedAt: new Date() },
    { bookingOutcomeUncertain: true },
    { parcelSource: "AUTO_STANDARD", bookingInFlightAt: new Date() },
  ]) {
    const db = fakeDb(orderRow({}, shipping));
    const outcome = await applyAutomaticPackaging("SG-2026-TEST");
    assert.equal(outcome.applied, false);
    assert.equal(db.updates.length, 0);
    while (restores.length) restores.pop()!();
  }
});

test("apply: unpaid, collection and unverified-only profiles never produce a bookable parcel", async () => {
  for (const [row, profiles] of [
    [orderRow({ paymentStatus: "PENDING" }), [PROFILE_ROW]],
    [orderRow({ deliveryMethod: "COLLECTION" }), [PROFILE_ROW]],
    [orderRow(), [{ ...PROFILE_ROW, isVerified: false }]],
  ] as const) {
    const db = fakeDb(row as ReturnType<typeof orderRow>, [ITEM_ABC], [...profiles]);
    await applyAutomaticPackaging("SG-2026-TEST");
    assert.ok(!db.updates.some((u) => u.parcelMeasurementsVerified === true));
    while (restores.length) restores.pop()!();
  }
});

test("apply: a zero-total order is packed only when the server marked it fully discounted", async () => {
  let db = fakeDb(orderRow({ total: new Prisma.Decimal(0), paymentMethod: "MANUAL" }));
  assert.equal((await applyAutomaticPackaging("SG-2026-TEST")).applied, true);
  while (restores.length) restores.pop()!();
  db = fakeDb(orderRow({ total: new Prisma.Decimal(0), paymentMethod: "PAYFAST" }));
  assert.equal((await applyAutomaticPackaging("SG-2026-TEST")).applied, false);
  assert.equal(db.updates.length, 0);
});

test("prepare: courier order gets PAYMENT_VERIFIED then automatic packaging, exactly once", async () => {
  const db = fakeDb(orderRow());
  await prepareFulfilmentForPaidOrder("SG-2026-TEST");
  assert.deepEqual(db.events.map((e) => e.type), ["PAYMENT_VERIFIED", "PACKAGING_ASSIGNED"]);
  while (restores.length) restores.pop()!();
  const again = fakeDb(orderRow(), [ITEM_ABC], [PROFILE_ROW], true);
  await prepareFulfilmentForPaidOrder("SG-2026-TEST");
  assert.equal(again.events.length, 0);
});

test("prepare: collection orders are never packaged for a courier; unpaid orders are skipped", async () => {
  let db = fakeDb(orderRow({ deliveryMethod: "COLLECTION" }));
  await prepareFulfilmentForPaidOrder("SG-2026-TEST");
  assert.deepEqual(db.events.map((e) => e.type), ["PAYMENT_VERIFIED"]);
  assert.equal(db.updates.length, 0);
  while (restores.length) restores.pop()!();
  db = fakeDb(orderRow({ paymentStatus: "PENDING" }));
  await prepareFulfilmentForPaidOrder("SG-2026-TEST");
  assert.equal(db.events.length, 0);
});

// --- Milestone 206.2: applying the A4 flyer ----------------------------------------------

const ITEM_ABC_NO_DEFAULT = { ...ITEM_ABC, product: { ...ITEM_ABC.product, defaultPackagingProfileId: null } };

test("apply: today's flyer gives a stored estimate with unknowns left empty, never verified", async () => {
  const db = fakeDb(orderRow(), [ITEM_ABC_NO_DEFAULT], [FLYER_ROW], false, "courier-guy-a4-flyer");
  const outcome = await applyAutomaticPackaging("SG-2026-TEST");
  assert.equal(outcome.applied, true);
  const u = db.updates[0]!;
  assert.equal(u.parcelSource, "AUTO_STANDARD");
  assert.equal(u.parcelMeasurementsVerified, false);
  assert.equal(u.parcelWeightKg, null);
  assert.equal(String(u.parcelLengthCm), "35");
  assert.equal(String(u.parcelWidthCm), "25");
  assert.equal(u.parcelHeightCm, null);
  assert.equal(u.packagingProfileName, "Courier Guy A4 Flyer");
  assert.equal(u.packagingWeightKgSnapshot, null);
  assert.equal(u.packagingCost, null);
  assert.equal(u.contentsWeightGrams, 108);
  assert.match(String(u.autoPackagingNote), /Before booking: ABC Colouring Book: thickness unknown; Courier Guy A4 Flyer: empty weight unknown; Courier Guy A4 Flyer: packaging not verified yet\./);
  assert.equal(db.events[0]!.type, "PACKAGING_ASSIGNED");
  assert.match(db.events[0]!.message, /Estimate only, not verified/);
});

test("apply: once the flyer and the book are verified, the parcel becomes verified with no typing", async () => {
  const verifiedFlyer = { ...FLYER_ROW, isVerified: true, packagingWeightKg: new Prisma.Decimal(0.02), heightAllowanceCm: new Prisma.Decimal(0.5) };
  const measured = { ...ITEM_ABC_NO_DEFAULT, product: { ...ITEM_ABC_NO_DEFAULT.product, shippingHeightCm: new Prisma.Decimal(0.6), shippingDimensionsVerified: true } };
  const db = fakeDb(orderRow(), [measured], [verifiedFlyer], false, "courier-guy-a4-flyer");
  await applyAutomaticPackaging("SG-2026-TEST");
  const u = db.updates[0]!;
  assert.equal(u.parcelMeasurementsVerified, true);
  assert.equal(String(u.parcelWeightKg), "0.128");
  assert.equal(String(u.parcelHeightCm), "1.1");
  assert.equal(u.autoPackagingNote, "Standard packaging for all 1 item(s).");
});

test("apply: an automatic parcel is recalculated after packing, but an unchanged one is left alone", async () => {
  const packedAuto = { parcelSource: "AUTO_STANDARD", packedAt: new Date(), parcelLengthCm: new Prisma.Decimal(35), parcelWidthCm: new Prisma.Decimal(25), parcelWeightKg: null, parcelHeightCm: null, packagingProfileId: "courier-guy-a4-flyer", parcelMeasurementsVerified: false, autoPackagingNote: "old" };
  let db = fakeDb(orderRow({}, packedAuto), [ITEM_ABC_NO_DEFAULT], [FLYER_ROW], false, "courier-guy-a4-flyer");
  let outcome = await applyAutomaticPackaging("SG-2026-TEST");
  assert.ok(outcome.applied && outcome.changed);
  assert.equal(db.updates[0]!.packedAt, undefined);
  const note = String(db.updates[0]!.autoPackagingNote);
  while (restores.length) restores.pop()!();

  // What the first run stored (the plan included) is what the second sees.
  db = fakeDb(orderRow({}, { ...packedAuto, autoPackagingNote: note, parcelPlan: db.updates[0]!.parcelPlan }), [ITEM_ABC_NO_DEFAULT], [FLYER_ROW], false, "courier-guy-a4-flyer");
  outcome = await applyAutomaticPackaging("SG-2026-TEST");
  assert.ok(outcome.applied && !outcome.changed);
  assert.equal(db.updates.length, 0);
  assert.equal(db.events.length, 0);
});

test("apply: an order that no longer fits loses its old automatic estimate and is flagged", async () => {
  // A poster larger than the flyer: no number of flyers can carry it.
  const poster = { ...ITEM_ABC_NO_DEFAULT, productName: "Poster", product: { ...ITEM_ABC_NO_DEFAULT.product, name: "Poster", shippingLengthCm: new Prisma.Decimal(42), shippingWidthCm: new Prisma.Decimal(30), shippingHeightCm: new Prisma.Decimal(0.2), shippingDimensionsVerified: true } };
  const db = fakeDb(orderRow({}, { parcelSource: "AUTO_STANDARD", parcelMeasurementsVerified: true }), [poster], [FLYER_ROW], false, "courier-guy-a4-flyer");
  const outcome = await applyAutomaticPackaging("SG-2026-TEST");
  assert.equal(outcome.applied, false);
  const u = db.updates[0]!;
  assert.equal(u.parcelSource, null);
  assert.equal(u.parcelMeasurementsVerified, false);
  assert.equal(u.parcelWeightKg, null);
  assert.match(String(u.autoPackagingNote), /Does not fit one Courier Guy A4 Flyer/);
  assert.equal(u.parcelPlan, Prisma.DbNull);
  assert.equal(db.events[0]!.type, "PACKAGING_NEEDS_STAFF");
});

test("refresh: only recent, paid, unbooked courier orders without hand measurements are looked at", async () => {
  let where: Record<string, any> = {};
  stub(prisma.order, "findMany", async (args: { where: Record<string, unknown> }) => {
    where = args.where;
    return [];
  });
  const result = await refreshOpenOrderPackaging();
  assert.deepEqual(result, { checked: 0, changed: 0 });
  assert.equal(where.paymentStatus, "PAID");
  assert.deepEqual(where.deliveryMethod, { not: "COLLECTION" });
  assert.equal(where.createdAt.gte.toISOString(), "2026-12-12T22:00:00.000Z");
  assert.deepEqual(where.status, { notIn: ["CANCELLED", "REFUNDED"] });
  const shipping = where.shipping.is;
  assert.equal(shipping.courierShipmentId, null);
  assert.equal(shipping.courierBookedAt, null);
  assert.equal(shipping.bookingInFlightAt, null);
  assert.equal(shipping.bookingOutcomeUncertain, false);
  assert.deepEqual(shipping.OR, [{ parcelSource: null }, { parcelSource: { in: ["AUTO_STANDARD", "AUTO_CAPACITY", "STAFF_ALLOCATION"] } }]);
  // Never an order with a booked, in-flight or unresolved shipment.
  assert.deepEqual(where.courierShipmentParts, { none: { status: { in: ["BOOKED", "IN_FLIGHT", "UNCERTAIN"] } } });
});

// --- Milestone 206.3: several flyers per order ------------------------------------------

const VERIFIED_FLYER_ROW = {
  ...FLYER_ROW,
  isVerified: true,
  packagingWeightKg: new Prisma.Decimal(0.02),
  packagingCost: new Prisma.Decimal(4),
  heightAllowanceCm: new Prisma.Decimal(0.5),
  maxPackedWeightKg: new Prisma.Decimal(2),
};
const otBooks = (quantity: number) => ({
  id: "item-ot",
  productName: "Old Testament",
  quantity,
  variant: null,
  product: {
    name: "Old Testament",
    shippingWeightGrams: 187,
    shippingWeightVerified: true,
    shippingWeightBelowScaleResolution: false,
    shippingLengthCm: new Prisma.Decimal(29.7),
    shippingWidthCm: new Prisma.Decimal(21),
    shippingHeightCm: new Prisma.Decimal(0.8),
    shippingDimensionsVerified: true,
    defaultPackagingProfileId: null,
    bundleComponents: [],
  },
});
const CRAYONS = {
  id: "item-crayons",
  productName: "Rotating Wax Crayons",
  quantity: 1,
  variant: null,
  product: {
    name: "Rotating Wax Crayons",
    shippingWeightGrams: null,
    shippingWeightVerified: false,
    shippingWeightBelowScaleResolution: true,
    shippingLengthCm: null,
    shippingWidthCm: null,
    shippingHeightCm: null,
    shippingDimensionsVerified: false,
    defaultPackagingProfileId: null,
    bundleComponents: [],
  },
};
const ACTOR = { adminUserId: "staff-1", email: "staff@example.com", role: "STAFF" as const };

test("apply (206.3): six books become two flyers stored as a plan; single parcel columns stay empty", async () => {
  const db = fakeDb(orderRow(), [otBooks(6)], [VERIFIED_FLYER_ROW], false, "courier-guy-a4-flyer");
  const outcome = await applyAutomaticPackaging("SG-2026-TEST");
  assert.ok(outcome.applied && outcome.changed);
  const u = db.updates[0]!;
  const plan = readParcelPlan({ parcelPlan: u.parcelPlan })!;
  assert.equal(plan.parcels.length, 2);
  assert.deepEqual(plan.parcels.map((p) => p.contents[0]!.quantity), [5, 1]);
  assert.deepEqual(plan.parcels.map((p) => p.weightKg), [0.955, 0.207]);
  assert.equal(u.parcelWeightKg, null);
  assert.equal(u.parcelHeightCm, null);
  assert.equal(String(u.packagingCost), "8");
  assert.equal(u.parcelMeasurementsVerified, true);
  assert.equal(u.contentsWeightGrams, 1122);
  assert.match(String(u.autoPackagingNote), /2 x Courier Guy A4 Flyer for 6 item\(s\)/);
  assert.match(db.events[0]!.message, /2 parcels: parcel 1 \(5 x Old Testament\)/);
});

test("apply (206.3): a booked, in-flight or unresolved shipment fixes the parcels", async () => {
  for (const status of ["BOOKED", "IN_FLIGHT", "UNCERTAIN"]) {
    const db = fakeDb(orderRow({ courierShipmentParts: [{ id: "p1", status }] }, { parcelSource: "AUTO_STANDARD" }), [otBooks(6)], [VERIFIED_FLYER_ROW], false, "courier-guy-a4-flyer");
    const outcome = await applyAutomaticPackaging("SG-2026-TEST");
    assert.equal(outcome.applied, false);
    assert.equal(db.updates.length, 0);
    while (restores.length) restores.pop()!();
  }
});

test("apply (206.3): crayons that read 0.00 keep the parcel blocked with a clear reason", async () => {
  const db = fakeDb(orderRow(), [CRAYONS, otBooks(1)], [VERIFIED_FLYER_ROW], false, "courier-guy-a4-flyer");
  await applyAutomaticPackaging("SG-2026-TEST");
  const u = db.updates[0]!;
  assert.equal(u.parcelMeasurementsVerified, false);
  assert.equal(u.parcelWeightKg, null);
  assert.equal(u.contentsWeightGrams, null);
  assert.match(String(u.autoPackagingNote), /Rotating Wax Crayons: too light for the scale \(it read 0\.00\), weigh it on a more precise scale/);
});

function stubAllocationDb(shipping: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}) {
  return fakeDb(orderRow(overrides, { parcelSource: "AUTO_STANDARD", ...shipping }), [otBooks(6)], [VERIFIED_FLYER_ROW], false, "courier-guy-a4-flyer");
}

test("staff allocation (206.3): staff choose 3 + 3; both flyers are measured and saved", async () => {
  const db = stubAllocationDb();
  const plan = await saveParcelAllocation(
    "SG-2026-TEST",
    [
      { key: "item-ot", parcel: 1, quantity: 3 },
      { key: "item-ot", parcel: 2, quantity: 3 },
    ],
    ACTOR
  );
  assert.equal(plan.source, "STAFF_ALLOCATION");
  assert.deepEqual(plan.parcels.map((p) => p.contents[0]!.quantity), [3, 3]);
  const u = db.updates[0]!;
  assert.equal(u.parcelSource, "STAFF_ALLOCATION");
  assert.equal(u.parcelMeasurementsVerified, true);
  assert.equal(db.events[0]!.type, "PARCELS_ALLOCATED");
});

test("staff allocation (206.3): every book must be placed exactly once", async () => {
  stubAllocationDb();
  await assert.rejects(saveParcelAllocation("SG-2026-TEST", [{ key: "item-ot", parcel: 1, quantity: 5 }], ACTOR), (e: unknown) => e instanceof ParcelAllocationError && /6 must be packed, but 5 are placed/.test(e.message));
  await assert.rejects(
    saveParcelAllocation("SG-2026-TEST", [{ key: "item-ot", parcel: 1, quantity: 4 }, { key: "item-ot", parcel: 2, quantity: 3 }], ACTOR),
    /6 must be packed, but 7 are placed/
  );
  await assert.rejects(saveParcelAllocation("SG-2026-TEST", [{ key: "item-ot", parcel: 1, quantity: 6 }], ACTOR), /Parcel 1 is too full/);
  await assert.rejects(saveParcelAllocation("SG-2026-TEST", [], ACTOR), ParcelAllocationError);
});

test("staff allocation (206.3): refused once a shipment is booked; packed orders must be packed again after a change", async () => {
  stubAllocationDb({}, { courierShipmentParts: [{ id: "p1", status: "BOOKED" }] });
  await assert.rejects(saveParcelAllocation("SG-2026-TEST", [{ key: "item-ot", parcel: 1, quantity: 3 }, { key: "item-ot", parcel: 2, quantity: 3 }], ACTOR), (e: unknown) => e instanceof ParcelAllocationError && e.statusCode === 409);
  while (restores.length) restores.pop()!();

  const db = stubAllocationDb({ packedAt: new Date() });
  await saveParcelAllocation("SG-2026-TEST", [{ key: "item-ot", parcel: 1, quantity: 3 }, { key: "item-ot", parcel: 2, quantity: 3 }], ACTOR);
  assert.equal(db.updates[0]!.packedAt, null);
});

test("apply (206.3): a staff allocation is kept and only re-measured", async () => {
  const staffPlan: ParcelPlan = {
    version: 1,
    source: "STAFF_ALLOCATION",
    parcels: [1, 2].map((index) => ({
      index,
      profileId: "courier-guy-a4-flyer",
      profileName: "Courier Guy A4 Flyer",
      packagingType: "FLEXIBLE" as const,
      weightKg: null,
      lengthCm: 35,
      widthCm: 25,
      heightCm: null,
      contentsWeightGrams: null,
      packagingWeightKg: null,
      heightAllowanceCm: null,
      contents: [{ key: "item-ot", label: "Old Testament", quantity: 3 }],
      verified: false,
      issues: [],
    })),
  };
  const db = fakeDb(orderRow({}, { parcelSource: "STAFF_ALLOCATION", parcelPlan: staffPlan, packagingProfileId: "courier-guy-a4-flyer" }), [otBooks(6)], [VERIFIED_FLYER_ROW], false, "courier-guy-a4-flyer");
  await applyAutomaticPackaging("SG-2026-TEST");
  const plan = readParcelPlan({ parcelPlan: db.updates[0]!.parcelPlan })!;
  // Automatic packing would choose 5 + 1; the staff choice of 3 + 3 stays.
  assert.deepEqual(plan.parcels.map((p) => p.contents[0]!.quantity), [3, 3]);
  assert.deepEqual(plan.parcels.map((p) => p.weightKg), [0.581, 0.581]);
  assert.equal(db.updates[0]!.parcelSource, "STAFF_ALLOCATION");
});
