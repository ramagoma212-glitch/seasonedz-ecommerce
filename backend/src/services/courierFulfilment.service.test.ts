// Milestone 206: fulfilment workflow rules. Prisma is replaced with
// in-memory fakes; nothing here reaches the database or Courier Guy.

import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { courierGuyConfig } from "../config/courierGuy.js";
import {
  FulfilmentError,
  computeDeliveryCosts,
  markReadyForCollection,
  parseLockerSelection,
  parseReportMonth,
  reconcileUncertainBooking,
  recordParcelAndPacking,
  whereForFulfilmentView,
} from "./courierFulfilment.service.js";
import { canApproveDispatch, parseParcelMeasurements, CourierSettingsError } from "./courierSettings.service.js";
import { validateOrderRequest } from "../validators/order.validator.js";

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

const ADMIN = { adminUserId: "admin-1", email: "owner@example.com", role: "ADMIN" as const };
const STAFF = { adminUserId: "staff-1", email: "staff@example.com", role: "STAFF" as const };

function order(overrides: Record<string, unknown> = {}, shipping: Record<string, unknown> = {}) {
  return {
    id: "order-1",
    orderNumber: "SG-2026-TEST",
    status: "CONFIRMED",
    paymentStatus: "PAID",
    paymentMethod: "PAYFAST",
    total: new Prisma.Decimal(190),
    deliveryMethod: "COURIER_DOOR",
    collectionCity: null,
    customerEmail: "thandiwe@example.com",
    customerFirstName: "Thandiwe",
    fulfilmentStatus: "NOT_STARTED",
    items: [{ productType: "PHYSICAL" }],
    shipping: {
      id: "ship-1",
      courierShipmentId: null,
      courierBookedAt: null,
      trackingNumber: null,
      bookingInFlightAt: null,
      bookingOutcomeUncertain: false,
      readyForCollectionAt: null,
      packedAt: null,
      parcelWeightKg: null,
      parcelMeasurementsVerified: false,
      ...shipping,
    },
    ...overrides,
  };
}

function fakeDb(row: ReturnType<typeof order>, options: { claimCount?: number; settings?: Record<string, unknown> } = {}) {
  const events: string[] = [];
  const shippingUpdates: Record<string, unknown>[] = [];
  stub(prisma.order, "findUnique", async () => row);
  stub(prisma.order, "update", async () => ({}));
  stub(prisma.packagingProfile, "findFirst", async () => null);
  stub(prisma.courierSettings, "findUnique", async () =>
    options.settings ? { id: "default", bookingCostLimit: null, trackingEmailsEnabled: true, staffMayApproveDispatch: false, updatedAt: new Date(), ...options.settings } : null
  );
  stub(prisma.courierEvent, "create", async ({ data }: { data: { type: string } }) => {
    events.push(data.type);
    return data;
  });
  stub(prisma.shipping, "update", async ({ data }: { data: Record<string, unknown> }) => {
    shippingUpdates.push(data);
    return data;
  });
  stub(prisma.shipping, "updateMany", async () => ({ count: options.claimCount ?? 1 }));
  stub(prisma, "$transaction", async (ops: Promise<unknown>[]) => Promise.all(ops));
  const notifications = stub(prisma.notification, "create", async () => {
    throw new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" });
  });
  stub(courierGuyConfig, "enabled", false);
  return { events, shippingUpdates, notifications };
}

// --- Parcel and packing -------------------------------------------------------

test("parcel measurements are all required; there is no default parcel", () => {
  assert.throws(() => parseParcelMeasurements({ weightKg: 0.5, lengthCm: 30, widthCm: 20 }), CourierSettingsError);
  assert.throws(() => parseParcelMeasurements({ weightKg: 0, lengthCm: 30, widthCm: 20, heightCm: 3 }), CourierSettingsError);
  assert.throws(() => parseParcelMeasurements({ weightKg: 60, lengthCm: 30, widthCm: 20, heightCm: 3 }), CourierSettingsError);
  assert.deepEqual(parseParcelMeasurements({ weightKg: "0.75", lengthCm: 32, widthCm: 24, heightCm: 4 }), { weightKg: 0.75, lengthCm: 32, widthCm: 24, heightCm: 4 });
});

test("recording a parcel and confirming packed stores real values and an audit trail", async () => {
  const db = fakeDb(order());
  const result = await recordParcelAndPacking("SG-2026-TEST", { weightKg: 0.75, lengthCm: 32, widthCm: 24, heightCm: 4, confirmPacked: true }, STAFF);
  assert.equal(result.packed, true);
  const update = db.shippingUpdates[0]!;
  assert.equal(String(update.parcelWeightKg), "0.75");
  assert.ok(update.packedAt instanceof Date);
  assert.equal(update.packedByAdminUserId, "staff-1");
  assert.deepEqual(db.events, ["PARCEL_RECORDED", "PACKED"]);
});

test("staff-entered measurements are recorded as a verified, staff-measured snapshot", async () => {
  const db = fakeDb(order());
  await recordParcelAndPacking("SG-2026-TEST", { weightKg: 0.6, lengthCm: 30, widthCm: 22, heightCm: 4 }, STAFF);
  const update = db.shippingUpdates[0]!;
  assert.equal(update.parcelSource, "MANUAL");
  assert.equal(update.parcelMeasurementsVerified, true);
  assert.equal(update.packedAt, undefined);
});

const AUTO_PARCEL = {
  parcelSource: "AUTO_STANDARD",
  parcelWeightKg: new Prisma.Decimal(0.557),
  parcelLengthCm: new Prisma.Decimal(35),
  parcelWidthCm: new Prisma.Decimal(25),
  parcelHeightCm: new Prisma.Decimal(1.4),
  parcelMeasurementsVerified: true,
};

test("one-click packed confirmation uses the automatic parcel and needs no typing", async () => {
  const db = fakeDb(order({}, AUTO_PARCEL));
  const result = await recordParcelAndPacking("SG-2026-TEST", { confirmPacked: true }, STAFF);
  assert.equal(result.packed, true);
  assert.ok(db.shippingUpdates[0]!.packedAt instanceof Date);
  assert.equal(db.shippingUpdates[0]!.parcelWeightKg, undefined);
  assert.deepEqual(db.events, ["PACKED"]);
});

test("Milestone 206.2: an unverified automatic estimate can be confirmed packed, but stays unbookable", async () => {
  const db = fakeDb(order({}, { ...AUTO_PARCEL, parcelWeightKg: null, parcelHeightCm: null, parcelMeasurementsVerified: false }));
  const result = await recordParcelAndPacking("SG-2026-TEST", { confirmPacked: true }, STAFF);
  assert.equal(result.packed, true);
  assert.ok(db.shippingUpdates[0]!.packedAt instanceof Date);
  // Packing never marks measurements verified.
  assert.equal(db.shippingUpdates[0]!.parcelMeasurementsVerified, undefined);
  assert.deepEqual(db.events, ["PACKED"]);
});

test("one-click confirmation is refused when no verified parcel exists", async () => {
  fakeDb(order({}, { parcelWeightKg: new Prisma.Decimal(0.5), parcelMeasurementsVerified: false }));
  await assert.rejects(recordParcelAndPacking("SG-2026-TEST", { confirmPacked: true }, STAFF), FulfilmentError);
  while (restores.length) restores.pop()!();
  fakeDb(order());
  await assert.rejects(recordParcelAndPacking("SG-2026-TEST", { confirmPacked: true }, STAFF), FulfilmentError);
});

test("ready for collection treats a fully discounted order as paid", async () => {
  const db = fakeDb(order({ deliveryMethod: "COLLECTION", paymentMethod: "MANUAL", total: new Prisma.Decimal(0) }));
  await markReadyForCollection("SG-2026-TEST", STAFF);
  assert.ok(db.events.includes("READY_FOR_COLLECTION"));
});

test("missing parcel values are refused", async () => {
  fakeDb(order());
  await assert.rejects(recordParcelAndPacking("SG-2026-TEST", { weightKg: 0.75, confirmPacked: true }, STAFF), FulfilmentError);
});

test("collection orders have no courier parcel; booked orders can't change parcel", async () => {
  fakeDb(order({ deliveryMethod: "COLLECTION" }));
  await assert.rejects(recordParcelAndPacking("SG-2026-TEST", { weightKg: 1, lengthCm: 1, widthCm: 1, heightCm: 1 }, STAFF), FulfilmentError);
  while (restores.length) restores.pop()!();
  fakeDb(order({}, { courierShipmentId: "99" }));
  await assert.rejects(recordParcelAndPacking("SG-2026-TEST", { weightKg: 1, lengthCm: 1, widthCm: 1, heightCm: 1 }, STAFF), (error: unknown) => error instanceof FulfilmentError && error.statusCode === 409);
});

// --- Collection ----------------------------------------------------------------

test("ready for collection: paid collection orders only, email queued once", async () => {
  const db = fakeDb(order({ deliveryMethod: "COLLECTION", collectionCity: "Pretoria" }));
  await markReadyForCollection("SG-2026-TEST", STAFF);
  const keys = db.notifications.mock.calls.map((call: { arguments: { data: { dedupeKey: string } }[] }) => call.arguments[0]!.data.dedupeKey);
  assert.deepEqual(keys, ["COLLECTION_READY:SG-2026-TEST"]);
  assert.ok(db.events.includes("READY_FOR_COLLECTION"));
});

test("ready for collection is refused for courier, unpaid and already-ready orders", async () => {
  for (const row of [order(), order({ deliveryMethod: "COLLECTION", paymentStatus: "PENDING" }), order({ deliveryMethod: "COLLECTION" }, { readyForCollectionAt: new Date() })]) {
    const db = fakeDb(row);
    await assert.rejects(markReadyForCollection("SG-2026-TEST", STAFF), FulfilmentError);
    assert.equal(db.notifications.mock.calls.length, 0);
    while (restores.length) restores.pop()!();
  }
});

test("a concurrent second ready-for-collection click sends nothing", async () => {
  const db = fakeDb(order({ deliveryMethod: "COLLECTION" }), { claimCount: 0 });
  await assert.rejects(markReadyForCollection("SG-2026-TEST", STAFF), FulfilmentError);
  assert.equal(db.notifications.mock.calls.length, 0);
});

// --- Reconciling ---------------------------------------------------------------

test("only dispatch approvers can reconcile an uncertain booking", async () => {
  fakeDb(order({}, { bookingOutcomeUncertain: true }));
  await assert.rejects(reconcileUncertainBooking("SG-2026-TEST", { outcome: "NOT_CREATED" }, STAFF), (error: unknown) => error instanceof FulfilmentError && error.statusCode === 403);
});

test("reconcile NOT_CREATED unlocks a retry; CREATED records the portal shipment without booking again", async () => {
  let db = fakeDb(order({}, { bookingOutcomeUncertain: true }));
  await reconcileUncertainBooking("SG-2026-TEST", { outcome: "NOT_CREATED" }, ADMIN);
  assert.equal(db.shippingUpdates[0]!.bookingOutcomeUncertain, false);

  while (restores.length) restores.pop()!();
  db = fakeDb(order({}, { bookingOutcomeUncertain: true }));
  await assert.rejects(reconcileUncertainBooking("SG-2026-TEST", { outcome: "CREATED" }, ADMIN), FulfilmentError);
  await reconcileUncertainBooking("SG-2026-TEST", { outcome: "CREATED", trackingNumber: "TCG555", courierCost: "98.5" }, ADMIN);
  const update = db.shippingUpdates.at(-1)!;
  assert.equal(update.trackingNumber, "TCG555");
  assert.equal(update.bookingOutcomeUncertain, false);
  assert.equal(String(update.courierCost), "98.5");
});

test("reconcile is refused when nothing is unresolved", async () => {
  fakeDb(order());
  await assert.rejects(reconcileUncertainBooking("SG-2026-TEST", { outcome: "NOT_CREATED" }, ADMIN), FulfilmentError);
});

// --- Permissions, lockers, views, costs ------------------------------------------

test("dispatch approval: admins always, staff only when allowed", () => {
  assert.equal(canApproveDispatch("ADMIN", { staffMayApproveDispatch: false }), true);
  assert.equal(canApproveDispatch("STAFF", { staffMayApproveDispatch: false }), false);
  assert.equal(canApproveDispatch("STAFF", { staffMayApproveDispatch: true }), true);
});

test("admin locker selection is validated and cleaned", () => {
  assert.throws(() => parseLockerSelection({ id: "has spaces", name: "X" }), FulfilmentError);
  assert.throws(() => parseLockerSelection({ id: "LKR-1" }), FulfilmentError);
  assert.deepEqual(parseLockerSelection({ id: "LKR-1", name: " Menlyn <Locker> ", address: "Atterbury Rd" }), { id: "LKR-1", provider: null, name: "Menlyn Locker", address: "Atterbury Rd" });
});

test("fulfilment views keep payment and fulfilment separate", () => {
  const packing = JSON.stringify(whereForFulfilmentView("awaiting_packing"));
  assert.match(packing, /"paymentStatus":"PAID"/);
  assert.match(packing, /"packedAt":null/);
  assert.match(packing, /COURIER_DOOR/);
  assert.doesNotMatch(packing, /COLLECTION/);
  assert.match(JSON.stringify(whereForFulfilmentView("awaiting_payment")), /"paymentStatus":"PENDING"/);
  assert.match(JSON.stringify(whereForFulfilmentView("collection")), /"deliveryMethod":"COLLECTION"/);
});

test("delivery costs: profit, loss and the over-charge flag", () => {
  assert.deepEqual(computeDeliveryCosts({ deliveryFee: 90, estimated: 95, actual: null, packaging: 5 }), {
    deliveryCharged: 90,
    estimatedCourierCost: 95,
    actualCourierCost: null,
    packagingCost: 5,
    profitOrLoss: -10,
    costExceedsCharge: true,
  });
  const free = computeDeliveryCosts({ deliveryFee: 0, estimated: 95, actual: 101.4, packaging: null });
  assert.equal(free.profitOrLoss, -101.4);
  assert.equal(free.costExceedsCharge, true);
  const none = computeDeliveryCosts({ deliveryFee: 60, estimated: null, actual: null, packaging: null });
  assert.equal(none.profitOrLoss, null);
  assert.equal(none.costExceedsCharge, false);
});

test("report month parsing falls back safely", () => {
  assert.equal(parseReportMonth("2026-11").month, "2026-11");
  assert.equal(parseReportMonth("2026-13", new Date("2026-12-12T00:00:00Z")).month, "2026-12");
  assert.equal(parseReportMonth("drop table", new Date("2026-12-12T00:00:00Z")).month, "2026-12");
  const { start, end } = parseReportMonth("2026-12");
  // Milestone 208: months start at midnight South African time.
  assert.equal(start.toISOString(), "2026-11-30T22:00:00.000Z");
  assert.equal(end.toISOString(), "2026-12-31T22:00:00.000Z");
});

// --- Checkout locker validation ----------------------------------------------------

const BASE_ORDER = {
  customer: { firstName: "Thandiwe", lastName: "Nkosi", email: "t@example.com", phone: "0821234567" },
  paymentMethod: "BANK_TRANSFER",
  items: [{ productSlug: "abc-colouring-book", quantity: 1 }],
};

test("a chosen locker replaces city and province at checkout", () => {
  const result = validateOrderRequest({ ...BASE_ORDER, deliveryMethod: "COURIER_LOCKER", lockerPickupPoint: { id: "LKR-1", name: "Menlyn Locker", provider: "tcg-locker" } });
  assert.equal(result.isValid, true);
  assert.equal(result.value?.lockerPickupPoint?.id, "LKR-1");
  assert.equal(result.value?.deliveryAddress, null);
});

test("without a chosen locker, city and province are still required (fallback unchanged)", () => {
  assert.equal(validateOrderRequest({ ...BASE_ORDER, deliveryMethod: "COURIER_LOCKER", deliveryAddress: {} }).isValid, false);
  const ok = validateOrderRequest({ ...BASE_ORDER, deliveryMethod: "COURIER_LOCKER", deliveryAddress: { city: "Pretoria", province: "Gauteng" } });
  assert.equal(ok.isValid, true);
  assert.equal(ok.value?.lockerPickupPoint, null);
});

test("a malformed locker is rejected, and lockers are ignored for other methods", () => {
  const bad = validateOrderRequest({ ...BASE_ORDER, deliveryMethod: "COURIER_LOCKER", lockerPickupPoint: { id: "x y", name: "" } });
  assert.equal(bad.isValid, false);
  assert.ok(bad.errors.some((e) => e.field === "lockerPickupPoint"));
  const collection = validateOrderRequest({ ...BASE_ORDER, deliveryMethod: "COLLECTION", collectionCity: "Pretoria", lockerPickupPoint: { id: "LKR-1", name: "X" } });
  assert.equal(collection.isValid, true);
  assert.equal(collection.value?.lockerPickupPoint, null);
});

// --- Milestone 206.3: several parcels ------------------------------------------------------

test("staff can enter several measured parcels; the plan holds them all and single columns stay empty", async () => {
  const db = fakeDb(order());
  stub(prisma.courierShipmentPart, "deleteMany", async () => {
    throw new Error("no shipment rows exist, so none may be deleted");
  });
  const result = await recordParcelAndPacking(
    "SG-2026-TEST",
    { parcels: [{ weightKg: 1.2, lengthCm: 35, widthCm: 25, heightCm: 5 }, { weightKg: "0.4", lengthCm: 35, widthCm: 25, heightCm: 2 }], confirmPacked: true },
    STAFF
  );
  assert.equal(result.parcels?.length, 2);
  const u = db.shippingUpdates[0]!;
  const plan = u.parcelPlan as { source: string; parcels: { weightKg: number; verified: boolean }[] };
  assert.equal(plan.source, "MANUAL");
  assert.deepEqual(plan.parcels.map((p) => [p.weightKg, p.verified]), [[1.2, true], [0.4, true]]);
  assert.equal(u.parcelWeightKg, null);
  assert.equal(u.parcelSource, "MANUAL");
  assert.equal(u.parcelMeasurementsVerified, true);
  assert.deepEqual(db.events, ["PARCEL_RECORDED", "PACKED"]);
});

test("every measured parcel needs all four values; the faulty parcel is named", async () => {
  fakeDb(order());
  await assert.rejects(
    recordParcelAndPacking("SG-2026-TEST", { parcels: [{ weightKg: 1, lengthCm: 35, widthCm: 25, heightCm: 5 }, { weightKg: 1, lengthCm: 35, widthCm: 25 }] }, STAFF),
    (e: unknown) => e instanceof FulfilmentError && /^Parcel 2: Height \(cm\) is required/.test(e.message)
  );
  await assert.rejects(recordParcelAndPacking("SG-2026-TEST", { parcels: [] }, STAFF), FulfilmentError);
});

test("one-click packing works for an automatic several-flyer plan", async () => {
  const plan = {
    version: 1,
    source: "AUTO_STANDARD",
    parcels: [1, 2].map((index) => ({ index, weightKg: 0.5, lengthCm: 35, widthCm: 25, heightCm: 3, contents: [{ key: "a", label: "Book", quantity: 3 }], verified: true, issues: [] })),
  };
  const db = fakeDb(order({}, { parcelSource: "AUTO_STANDARD", parcelPlan: plan, parcelMeasurementsVerified: true }));
  const result = await recordParcelAndPacking("SG-2026-TEST", { confirmPacked: true }, STAFF);
  assert.equal(result.packed, true);
  assert.ok(db.shippingUpdates[0]!.packedAt instanceof Date);
  assert.deepEqual(db.events, ["PACKED"]);
});

test("206.15 weighing the flyers of an estimated plan keeps what goes in each flyer; the weights become staff-confirmed", async () => {
  const plan = {
    version: 1,
    source: "AUTO_STANDARD",
    parcels: [1, 2].map((index) => ({ index, profileId: "courier-guy-a4-flyer", profileName: "Courier Guy A4 Flyer", packagingType: "FLEXIBLE", weightKg: null, lengthCm: 35, widthCm: 25, heightCm: 2, contentsWeightGrams: 500, contents: [{ key: `k${index}`, label: `Book ${index}`, quantity: 2 }], verified: false, issues: ["Courier Guy A4 Flyer: empty weight unknown"] })),
  };
  const db = fakeDb(order({}, { parcelSource: "AUTO_STANDARD", parcelPlan: plan, parcelMeasurementsVerified: false }));
  stub(prisma.courierShipmentPart, "deleteMany", async () => ({ count: 0 }));
  await recordParcelAndPacking("SG-2026-TEST", { parcels: [{ weightKg: 0.52, lengthCm: 35, widthCm: 25, heightCm: 2 }, { weightKg: 0.51, lengthCm: 35, widthCm: 25, heightCm: 2 }], confirmPacked: true }, STAFF);
  const saved = db.shippingUpdates[0]!.parcelPlan as { source: string; parcels: { weightKg: number; verified: boolean; contents: { label: string }[]; profileName: string; issues: string[] }[] };
  assert.equal(saved.source, "MANUAL");
  assert.deepEqual(saved.parcels.map((p) => [p.weightKg, p.verified, p.contents[0]!.label, p.profileName, p.issues.length]), [
    [0.52, true, "Book 1", "Courier Guy A4 Flyer", 0],
    [0.51, true, "Book 2", "Courier Guy A4 Flyer", 0],
  ]);
  assert.equal(db.shippingUpdates[0]!.parcelMeasurementsVerified, true);
});

test("parcels can't change once a shipment of a split order is booked", async () => {
  fakeDb(order({ courierShipmentParts: [{ id: "p1", partIndex: 1, status: "BOOKED" }] }));
  await assert.rejects(
    recordParcelAndPacking("SG-2026-TEST", { weightKg: 1, lengthCm: 35, widthCm: 25, heightCm: 5 }, STAFF),
    (e: unknown) => e instanceof FulfilmentError && e.statusCode === 409
  );
});

test("reconciling one shipment of a split order: NOT_CREATED allows a retry, CREATED completes the order", async () => {
  const parts = [
    { id: "p1", partIndex: 1, status: "BOOKED", trackingNumber: "L901", courierCost: new Prisma.Decimal(95), serviceLevelCode: "ECO", serviceName: "Economy" },
    { id: "p2", partIndex: 2, status: "UNCERTAIN", trackingNumber: null as string | null, courierCost: null as Prisma.Decimal | null, serviceLevelCode: "ECO", serviceName: "Economy" },
  ];
  const row = order({ deliveryMethod: "COURIER_LOCKER", courierShipmentParts: parts }, { bookingOutcomeUncertain: true });
  const db = fakeDb(row);
  stub(prisma.courierShipmentPart, "update", async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => Object.assign(parts.find((p) => p.id === where.id)!, data));
  stub(prisma.courierShipmentPart, "findMany", async () => parts);
  stub(prisma.shipping, "findUniqueOrThrow", async () => ({ status: "READY", courierBookedAt: new Date() }));

  await reconcileUncertainBooking("SG-2026-TEST", { outcome: "NOT_CREATED" }, ADMIN);
  assert.equal(parts[1]!.status, "FAILED");
  assert.equal(db.shippingUpdates.at(-1)!.bookingOutcomeUncertain, false);

  parts[1]!.status = "UNCERTAIN";
  await reconcileUncertainBooking("SG-2026-TEST", { outcome: "CREATED", trackingNumber: "L902", courierCost: "96" }, ADMIN);
  assert.equal(parts[1]!.status, "BOOKED");
  assert.equal(parts[1]!.trackingNumber, "L902");
  // finalize ran: the order-level claim moved courierBookedAt.
  const finalizeCall = (prisma.shipping.updateMany as unknown as { mock: { calls: { arguments: { data: Record<string, unknown> }[] }[] } }).mock.calls.at(-1)!;
  assert.equal(String(finalizeCall.arguments[0]!.data.courierCost), "191");
  assert.ok(finalizeCall.arguments[0]!.data.courierBookedAt instanceof Date);
});
