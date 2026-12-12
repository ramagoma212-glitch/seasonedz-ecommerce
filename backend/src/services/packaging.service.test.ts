// Milestone 206.1: automatic packaging. Pure selection rules plus the
// order-level apply/prepare steps with Prisma replaced by fakes.

import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { courierGuyConfig } from "../config/courierGuy.js";
import { applyAutomaticPackaging, choosePackaging, fitsStacked, prepareFulfilmentForPaidOrder, type PackLine, type PackUnit, type ProfileForSelection } from "./packaging.service.js";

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

test("an unverified default profile is never used", () => {
  const decision = choosePackaging([line("ABC", 1, [book("ABC", 108, null)], "draft")], [UNVERIFIED]);
  assert.equal(decision.status, "MANUAL");
  if (decision.status === "MANUAL") assert.match(decision.reason, /no verified size|not verified/);
});

test("missing or unverified product weight always needs staff", () => {
  const crayons: PackUnit = { label: "Crayons", quantity: 1, weightGrams: null, weightVerified: false, dims: null, dimsVerified: false };
  const decision = choosePackaging([line("ABC + crayons", 1, [book("ABC", 108, null), crayons], "box")], [BOX]);
  assert.equal(decision.status, "MANUAL");
  if (decision.status === "MANUAL") assert.match(decision.reason, /Crayons has no verified weight/);
  const unverified = choosePackaging([line("X", 1, [{ ...MARKERS, weightVerified: false }], "box")], [BOX]);
  assert.equal(unverified.status, "MANUAL");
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

function fakeDb(order: ReturnType<typeof orderRow> | null, items: unknown[] = [ITEM_ABC], profiles: unknown[] = [PROFILE_ROW], prepared = false) {
  const events: { type: string; message: string }[] = [];
  const updates: Record<string, unknown>[] = [];
  stub(prisma.order, "findUnique", async () => order);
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
  for (const shipping of [{ parcelSource: "MANUAL" }, { packedAt: new Date() }, { courierShipmentId: "9" }, { bookingOutcomeUncertain: true }]) {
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
