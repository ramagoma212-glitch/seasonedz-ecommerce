// Milestone 206.3: quoting and booking orders with several parcels.
// Prisma and fetch are replaced with in-memory fakes; nothing here
// reaches the database or Courier Guy, and nothing is ever charged.

import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { courierGuyConfig } from "../config/courierGuy.js";
import {
  CourierBookingError,
  applyServiceLimits,
  autoBookAfterPacking,
  autoQuoteForOrder,
  bookCourierShipment,
  combineShipmentQuotes,
  getCourierQuote,
  getCourierWaybill,
  groupsCoverParcels,
  mapBookingResponse,
  shipmentGroupsFor,
  type QuoteOption,
} from "./courierGuy.service.js";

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

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
const ADMIN = { adminUserId: "admin-1", email: "owner@example.com", role: "ADMIN" as const };

function enableCourier(overrides: Partial<typeof courierGuyConfig> = {}) {
  const values = {
    enabled: true,
    bookingEnabled: true,
    autoBookingEnabled: false,
    lockerPickerEnabled: false,
    apiKey: "test-key-not-real",
    baseUrl: "https://courier.test",
    autoBookingServiceCodes: ["ECO"],
    collection: { company: "Seasonedz", streetAddress: "1 Test St", localArea: "Area", city: "Pretoria", zone: "Gauteng", country: "ZA", code: "0001", type: "business" },
    collectionContact: { name: "Dispatch", phone: "0820000000", email: "dispatch@example.com" },
    ...overrides,
  };
  for (const [key, value] of Object.entries(values)) stub(courierGuyConfig, key as keyof typeof courierGuyConfig, value);
}

type Dims4 = [number, number, number, number];

function planOf(parcels: Dims4[], verified: boolean | boolean[] = true) {
  return {
    version: 1,
    source: "AUTO_STANDARD",
    parcels: parcels.map(([w, l, wd, h], i) => ({
      index: i + 1,
      profileId: "courier-guy-a4-flyer",
      profileName: "Courier Guy A4 Flyer",
      packagingType: "FLEXIBLE",
      weightKg: w,
      lengthCm: l,
      widthCm: wd,
      heightCm: h,
      contentsWeightGrams: null,
      packagingWeightKg: 0.02,
      heightAllowanceCm: 0.5,
      contents: [{ key: `item-${i + 1}`, label: "Book", quantity: 5 }],
      verified: Array.isArray(verified) ? verified[i]! : verified,
      issues: [],
    })),
  };
}

const TWO_PARCELS: Dims4[] = [
  [0.96, 35, 25, 4.5],
  [0.21, 35, 25, 1.3],
];

interface PartRow {
  id: string;
  orderId: string;
  partIndex: number;
  parcelIndexes: number[];
  status: string;
  courierShipmentId: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  courierCost: Prisma.Decimal | null;
  quotedCost: Prisma.Decimal | null;
  serviceLevelCode: string | null;
  serviceName: string | null;
  parcelReferences: unknown;
  bookedAt: Date | null;
  error: string | null;
}

function orderRow(overrides: Record<string, unknown> = {}, shipping: Record<string, unknown> = {}) {
  return {
    id: "order-1",
    orderNumber: "SG-2026-MULT",
    createdAt: new Date("2027-01-05T10:00:00Z"),
    customerFirstName: "Thandiwe",
    customerLastName: "Nkosi",
    customerEmail: "thandiwe@example.com",
    customerPhone: "0821234567",
    status: "CONFIRMED",
    paymentStatus: "PAID",
    paymentMethod: "PAYFAST",
    total: new Prisma.Decimal(990),
    fulfilmentStatus: "PACKING",
    deliveryMethod: "COURIER_DOOR",
    deliveryFee: new Prisma.Decimal(90),
    deliveryStreetAddress: "12 Church Street",
    deliverySuburb: "Arcadia",
    deliveryCity: "Pretoria",
    deliveryProvince: "Gauteng",
    deliveryPostalCode: "0083",
    deliveryCountry: "South Africa",
    lockerPickupPointId: null,
    lockerPickupPointProvider: null,
    lockerPickupPointName: null,
    latestPreorderReleaseAt: null,
    items: [{ productType: "PHYSICAL" }],
    shipping: {
      id: "ship-1",
      trackingNumber: null,
      trackingUrl: null,
      courierName: null,
      courierShipmentId: null,
      courierBookedAt: null,
      parcelWeightKg: null,
      parcelLengthCm: null,
      parcelWidthCm: null,
      parcelHeightCm: null,
      parcelMeasurementsVerified: true,
      parcelPlan: planOf(TWO_PARCELS),
      parcelSource: "AUTO_STANDARD",
      packagingProfileId: "courier-guy-a4-flyer",
      packagingProfileName: "Courier Guy A4 Flyer",
      packedAt: new Date("2027-01-05T12:00:00Z"),
      bookingInFlightAt: null,
      bookingOutcomeUncertain: false,
      courierBookingError: null,
      ...shipping,
    },
    ...overrides,
  };
}

const LOCKER = { deliveryMethod: "COURIER_LOCKER", lockerPickupPointId: "LKR-01", lockerPickupPointProvider: "tcg-locker", lockerPickupPointName: "Sunnypark Locker", deliveryStreetAddress: null };

// Matches Prisma-style where clauses used by the services: equality,
// null, { in: [...] } and { gt: n }.
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    if (key === "orderId" || key === "orderId_partIndex") continue;
    const value = row[key];
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as { in?: unknown[]; gt?: number };
      if (c.in && !c.in.includes(value)) return false;
      if (c.gt !== undefined && !((value as number) > c.gt)) return false;
    } else if (value !== cond && !(cond === null && value === undefined)) {
      return false;
    }
  }
  return true;
}

function fakeDb(order: ReturnType<typeof orderRow>, settings: Record<string, unknown> | null = null, initialParts: Partial<PartRow>[] = []) {
  const events: { type: string; message: string }[] = [];
  const shipping = order.shipping as Record<string, unknown>;
  const parts: PartRow[] = initialParts.map((p, i) => ({
    id: `part-${i + 1}`,
    orderId: order.id,
    partIndex: i + 1,
    parcelIndexes: [i + 1],
    status: "PENDING",
    courierShipmentId: null,
    trackingNumber: null,
    trackingUrl: null,
    courierCost: null,
    quotedCost: null,
    serviceLevelCode: null,
    serviceName: null,
    parcelReferences: null,
    bookedAt: null,
    error: null,
    ...p,
  }));
  const sorted = () => [...parts].sort((a, b) => a.partIndex - b.partIndex);
  const emails: { body: string; dedupeKey: string }[] = [];

  stub(prisma.order, "findUnique", async (args: { select?: { courierShipmentParts?: { where?: { status?: string } } } }) => {
    const filter = args?.select?.courierShipmentParts?.where?.status;
    return { ...order, shipping: { ...shipping }, courierShipmentParts: sorted().filter((p) => !filter || p.status === filter) };
  });
  stub(prisma.courierSettings, "findUnique", async () => (settings ? { id: "default", bookingCostLimit: null, trackingEmailsEnabled: true, staffMayApproveDispatch: false, updatedAt: new Date(), ...settings } : null));
  stub(prisma.courierEvent, "create", async ({ data }: { data: { type: string; message: string } }) => {
    events.push({ type: data.type, message: data.message });
    return data;
  });
  stub(prisma.courierEvent, "findFirst", async () => null);
  stub(prisma.shipping, "updateMany", async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    if (!matches(shipping, where)) return { count: 0 };
    Object.assign(shipping, data);
    return { count: 1 };
  });
  stub(prisma.shipping, "update", async ({ data }: { data: Record<string, unknown> }) => {
    Object.assign(shipping, data);
    return { ...shipping };
  });
  stub(prisma.shipping, "findUniqueOrThrow", async () => ({ ...shipping }));
  stub(prisma, "$transaction", async (ops: Promise<unknown>[]) => Promise.all(ops));
  stub(prisma.order, "update", async ({ data }: { data: Record<string, unknown> }) => ({ orderNumber: order.orderNumber, fulfilmentStatus: data.fulfilmentStatus ?? "PACKING" }));
  stub(prisma.courierShipmentPart, "upsert", async ({ where, create }: { where: { orderId_partIndex: { partIndex: number } }; create: Partial<PartRow> }) => {
    const existing = parts.find((p) => p.partIndex === where.orderId_partIndex.partIndex);
    if (existing) return existing;
    const row = { id: `part-${parts.length + 1}`, courierShipmentId: null, trackingNumber: null, trackingUrl: null, courierCost: null, quotedCost: null, serviceLevelCode: null, serviceName: null, parcelReferences: null, bookedAt: null, error: null, ...create } as PartRow;
    parts.push(row);
    return row;
  });
  stub(prisma.courierShipmentPart, "updateMany", async ({ where, data }: { where: Record<string, unknown>; data: Partial<PartRow> }) => {
    const hit = parts.filter((p) => matches(p as unknown as Record<string, unknown>, where));
    for (const p of hit) Object.assign(p, data);
    return { count: hit.length };
  });
  stub(prisma.courierShipmentPart, "update", async ({ where, data }: { where: { id?: string; orderId_partIndex?: { partIndex: number } }; data: Partial<PartRow> }) => {
    const p = parts.find((x) => (where.id ? x.id === where.id : x.partIndex === where.orderId_partIndex!.partIndex))!;
    Object.assign(p, data);
    return p;
  });
  stub(prisma.courierShipmentPart, "deleteMany", async ({ where }: { where: Record<string, unknown> }) => {
    const keep = parts.filter((p) => !matches(p as unknown as Record<string, unknown>, where));
    const count = parts.length - keep.length;
    parts.splice(0, parts.length, ...keep);
    return { count };
  });
  stub(prisma.courierShipmentPart, "findMany", async () => sorted());
  stub(prisma.notification, "findUnique", async () => null);
  stub(prisma.notification, "create", async ({ data }: { data: { renderedBody?: string; dedupeKey: string } }) => {
    emails.push({ body: String(data.renderedBody ?? ""), dedupeKey: data.dedupeKey });
    throw new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" });
  });
  return { events, shipping, parts, emails };
}

type FetchReply = { status?: number; json?: unknown; throws?: boolean; contentType?: string; body?: string };

// Each route takes a reply, or a list of replies used one per call.
function fakeFetch(routes: Record<string, FetchReply | FetchReply[]>) {
  const calls: { url: string; body: Record<string, unknown> | null }[] = [];
  const queues = new Map(Object.entries(routes).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]));
  stub(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
    const path = new URL(url).pathname;
    const entry = queues.get(path);
    const reply = Array.isArray(entry) ? entry.shift() : entry;
    if (!reply) throw new Error(`unexpected fetch ${url}`);
    if (reply.throws) throw new Error("network down");
    const text = reply.body ?? JSON.stringify(reply.json ?? {});
    return new Response(text, { status: reply.status ?? 200, headers: { "content-type": reply.contentType ?? "application/json" } });
  });
  return calls;
}

const RATES = { rates: [{ service_level: { name: "Economy", code: "ECO", id: 7 }, rate: 95 }, { service_level: { name: "Overnight", code: "OVN", id: 8 }, rate: 160 }] };
const shipmentCalls = <T extends { url: string }>(calls: T[]) => calls.filter((c) => c.url.endsWith("/shipments"));
const parcelsOf = (call: { body: Record<string, unknown> | null }) => call.body!.parcels as Record<string, number>[];

// --- Pure helpers -------------------------------------------------------------------

test("combining separate shipment quotes keeps only services offered for every shipment, priced as the sum", () => {
  const eco = (price: number): QuoteOption => ({ serviceName: "Economy", serviceLevelCode: "ECO", serviceLevelId: "7", price, etaFrom: null, etaTo: null, providerReference: "r" });
  const ovn: QuoteOption = { ...eco(160), serviceName: "Overnight", serviceLevelCode: "OVN", serviceLevelId: "8" };
  const combined = combineShipmentQuotes([
    { parcels: [1], options: [eco(95), ovn] },
    { parcels: [2], options: [eco(80)] },
  ]);
  assert.equal(combined.length, 1);
  assert.equal(combined[0]!.price, 175);
  assert.deepEqual(combined[0]!.shipments, [{ parcels: [1], price: 95 }, { parcels: [2], price: 80 }]);
  assert.equal(combined[0]!.providerReference, null);
  // One shipment: unchanged, with its shipment listed.
  assert.deepEqual(combineShipmentQuotes([{ parcels: [1, 2], options: [eco(120)] }])[0]!.shipments, [{ parcels: [1, 2], price: 120 }]);
});

test("service weight limits mark a service unavailable instead of hiding it", () => {
  const options: QuoteOption[] = [
    { serviceName: "Locker", serviceLevelCode: "LOX", serviceLevelId: "1", price: 60, etaFrom: null, etaTo: null, providerReference: null },
    { serviceName: "Economy", serviceLevelCode: "ECO", serviceLevelId: "2", price: 95, etaFrom: null, etaTo: null, providerReference: null },
  ];
  const parcels = [{ weightKg: 1.8, lengthCm: 35, widthCm: 25, heightCm: 4 }];
  const limited = applyServiceLimits(options, parcels, [{ code: "LOX", maxWeightKg: 1.5, maxSizeCm: null }]);
  assert.match(String(limited[0]!.unavailableReason), /1.8 kg, more than the 1.5 kg this service allows/);
  assert.equal(limited[1]!.unavailableReason, null);
});

test("shipment groups: door is one shipment, locker splits, booked shipments are never regrouped", () => {
  assert.deepEqual(shipmentGroupsFor({ deliveryMethod: "COURIER_DOOR" }, 3, 1), [[1, 2, 3]]);
  assert.deepEqual(shipmentGroupsFor({ deliveryMethod: "COURIER_LOCKER" }, 3, 1), [[1], [2], [3]]);
  assert.deepEqual(
    shipmentGroupsFor({ deliveryMethod: "COURIER_LOCKER", courierShipmentParts: [{ partIndex: 1, parcelIndexes: [1], status: "BOOKED" }, { partIndex: 2, parcelIndexes: [2, 3], status: "FAILED" }] }, 3, 3),
    [[1], [2, 3]]
  );
  assert.equal(groupsCoverParcels([[1], [2, 3]], 3), true);
  assert.equal(groupsCoverParcels([[1], [1, 2]], 2), false);
  assert.equal(groupsCoverParcels([[1]], 2), false);
});

test("booking responses: parcel references are read when present, never invented", () => {
  const mapped = mapBookingResponse({ id: 5, short_tracking_reference: "T5", parcels: [{ tracking_reference: "T5-1" }, { tracking_reference: "T5-2" }, { tracking_reference: "<bad>" }] });
  assert.deepEqual(mapped!.parcelReferences, ["T5-1", "T5-2"]);
  assert.deepEqual(mapBookingResponse({ id: 6 })!.parcelReferences, []);
});

// --- Door delivery: one shipment, several parcels -----------------------------------

test("door order with two flyers: one quote and one booking carrying both parcels", async () => {
  enableCourier();
  const db = fakeDb(orderRow());
  const calls = fakeFetch({
    "/rates": { json: RATES },
    "/shipments": { json: { id: 801, short_tracking_reference: "TCG801", rate: 120, parcels: [{ tracking_reference: "TCG801-1" }, { tracking_reference: "TCG801-2" }] } },
  });
  const quote = await getCourierQuote("SG-2026-MULT");
  assert.equal(calls.length, 1);
  assert.equal(parcelsOf(calls[0]!).length, 2);
  assert.deepEqual(parcelsOf(calls[0]!)[1], { submitted_length_cm: 35, submitted_width_cm: 25, submitted_height_cm: 1.3, submitted_weight_kg: 0.21 });
  assert.deepEqual(quote.shipmentGroups, [[1, 2]]);
  assert.equal(quote.parcels!.length, 2);

  const result = await bookCourierShipment("SG-2026-MULT", { serviceLevelCode: "ECO" }, ADMIN);
  await flush();
  assert.equal(shipmentCalls(calls).length, 1);
  assert.equal(parcelsOf(shipmentCalls(calls)[0]!).length, 2);
  assert.equal(result.shipping.trackingNumber, "TCG801");
  assert.deepEqual(db.shipping.courierParcelReferences, ["TCG801-1", "TCG801-2"]);
  assert.equal(db.parts.length, 0);
  assert.ok(db.events.some((e) => e.type === "BOOKED" && /2 parcel\(s\) in one shipment/.test(e.message)));
});

test("a plan with any unverified flyer is never booked, even if the order flag says verified", async () => {
  enableCourier();
  fakeDb(orderRow({}, { parcelPlan: planOf(TWO_PARCELS, [true, false]) }));
  const calls = fakeFetch({ "/rates": { json: RATES } });
  await assert.rejects(bookCourierShipment("SG-2026-MULT", { serviceLevelCode: "ECO" }, ADMIN), (e: unknown) => e instanceof CourierBookingError && e.code === "PARCEL_UNVERIFIED");
  assert.equal(calls.length, 0);
});

test("a plan with a missing measurement is never quoted or booked", async () => {
  enableCourier();
  const incomplete = planOf(TWO_PARCELS);
  incomplete.parcels[1]!.weightKg = null as unknown as number;
  fakeDb(orderRow({}, { parcelPlan: incomplete }));
  const calls = fakeFetch({});
  await autoQuoteForOrder("SG-2026-MULT");
  await assert.rejects(bookCourierShipment("SG-2026-MULT", { serviceLevelCode: "ECO" }, ADMIN), (e: unknown) => e instanceof CourierBookingError && e.code === "NOT_PACKED");
  assert.equal(calls.length, 0);
});

test("a stricter service weight limit blocks that service; another service can still be booked", async () => {
  enableCourier();
  fakeDb(orderRow(), { serviceParcelLimits: [{ code: "ECO", maxWeightKg: 0.5 }] });
  let calls = fakeFetch({ "/rates": { json: RATES } });
  const quote = await getCourierQuote("SG-2026-MULT");
  assert.match(String(quote.options.find((o) => o.serviceLevelCode === "ECO")!.unavailableReason), /0.96 kg/);
  await assert.rejects(bookCourierShipment("SG-2026-MULT", { serviceLevelCode: "ECO" }, ADMIN), (e: unknown) => e instanceof CourierBookingError && e.code === "SERVICE_LIMIT");
  assert.equal(shipmentCalls(calls).length, 0);

  while (restores.length) restores.pop()!();
  enableCourier();
  fakeDb(orderRow(), { serviceParcelLimits: [{ code: "ECO", maxWeightKg: 0.5 }] });
  calls = fakeFetch({ "/rates": { json: RATES }, "/shipments": { json: { id: 9, short_tracking_reference: "T9", rate: 160 } } });
  await bookCourierShipment("SG-2026-MULT", { serviceLevelCode: "OVN" }, ADMIN);
  assert.equal(shipmentCalls(calls).length, 1);
});

// --- Locker delivery: separate shipments --------------------------------------------

test("locker order with two flyers: quoted as two shipments, total is the sum", async () => {
  enableCourier();
  const db = fakeDb(orderRow(LOCKER));
  const calls = fakeFetch({ "/rates": [{ json: RATES }, { json: { rates: [{ service_level: { name: "Economy", code: "ECO", id: 7 }, rate: 80 }] } }] });
  const quote = await getCourierQuote("SG-2026-MULT");
  assert.equal(calls.length, 2);
  assert.equal(parcelsOf(calls[0]!).length, 1);
  assert.equal(parcelsOf(calls[1]!).length, 1);
  assert.equal(calls[0]!.body!.delivery_pickup_point_id, "LKR-01");
  assert.deepEqual(quote.shipmentGroups, [[1], [2]]);
  // Overnight was not offered for shipment 2, so it can't be chosen.
  assert.deepEqual(quote.options.map((o) => [o.serviceLevelCode, o.price]), [["ECO", 175]]);
  assert.equal(db.parts.length, 0);
});

test("locker order with two flyers: booked as two shipments, each with its own tracking number, one email", async () => {
  enableCourier();
  const db = fakeDb(orderRow(LOCKER));
  const calls = fakeFetch({
    "/rates": { json: RATES },
    "/shipments": [{ json: { id: 901, short_tracking_reference: "L901", rate: 95 } }, { json: { id: 902, short_tracking_reference: "L902", rate: 96 } }],
  });
  const result = await bookCourierShipment("SG-2026-MULT", { serviceLevelCode: "ECO" }, ADMIN);
  await flush();
  const posted = shipmentCalls(calls);
  assert.equal(posted.length, 2);
  assert.deepEqual(posted.map((c) => parcelsOf(c).length), [1, 1]);
  assert.deepEqual(posted.map((c) => parcelsOf(c)[0]!.submitted_weight_kg), [0.96, 0.21]);
  assert.deepEqual(db.parts.map((p) => [p.partIndex, p.status, p.trackingNumber, p.courierShipmentId]), [[1, "BOOKED", "L901", "901"], [2, "BOOKED", "L902", "902"]]);
  // The order is booked, cost is the sum, and no single order-level
  // tracking number pretends to cover both shipments.
  assert.ok(db.shipping.courierBookedAt instanceof Date);
  assert.equal(String(db.shipping.courierCost), "191");
  assert.equal(db.shipping.trackingNumber, null);
  assert.equal(db.shipping.courierShipmentId, null);
  assert.equal(db.shipping.bookingInFlightAt, null);
  assert.equal(result.fulfilmentStatus, "READY");
  assert.equal(db.emails.length, 1);
  assert.match(db.emails[0]!.body, /Tracking numbers: L901, L902/);
  assert.match(db.emails[0]!.body, /2 separate parcels/);
  assert.ok(db.events.some((e) => e.type === "BOOKED" && /All 2 shipments booked/.test(e.message)));
});

test("partial failure: a booked shipment stays booked, the order is not, and a retry books only the rest", async () => {
  enableCourier();
  const db = fakeDb(orderRow(LOCKER));
  let calls = fakeFetch({
    "/rates": { json: RATES },
    "/shipments": [{ json: { id: 901, short_tracking_reference: "L901", rate: 95 } }, { status: 422, json: { message: "locker full" } }],
  });
  await assert.rejects(bookCourierShipment("SG-2026-MULT", { serviceLevelCode: "ECO" }, ADMIN), (e: unknown) => e instanceof CourierBookingError && e.code === "PARTIAL_BOOKING");
  assert.equal(shipmentCalls(calls).length, 2);
  assert.deepEqual(db.parts.map((p) => p.status), ["BOOKED", "FAILED"]);
  assert.ok(db.shipping.courierBookedAt === null);
  assert.equal(db.shipping.bookingInFlightAt, null);
  assert.equal(db.shipping.bookingOutcomeUncertain, false);
  assert.match(String(db.shipping.courierBookingError), /1 of 2 shipments are booked/);
  assert.ok(db.events.some((e) => e.type === "BOOKING_PARTIAL"));

  // Retry: shipment 1 is never sent again.
  calls = fakeFetch({ "/rates": { json: RATES }, "/shipments": { json: { id: 902, short_tracking_reference: "L902", rate: 95 } } });
  await bookCourierShipment("SG-2026-MULT", { serviceLevelCode: "ECO" }, ADMIN);
  const retried = shipmentCalls(calls);
  assert.equal(retried.length, 1);
  assert.equal(parcelsOf(retried[0]!)[0]!.submitted_weight_kg, 0.21);
  assert.equal(calls.filter((c) => c.url.endsWith("/rates")).length, 1);
  assert.deepEqual(db.parts.map((p) => p.trackingNumber), ["L901", "L902"]);
  assert.ok((db.shipping.courierBookedAt as unknown) instanceof Date);
  assert.equal(String(db.shipping.courierCost), "190");
});

test("an unknown outcome on one shipment locks the whole order until staff reconcile it", async () => {
  enableCourier();
  const db = fakeDb(orderRow(LOCKER));
  let calls = fakeFetch({ "/rates": { json: RATES }, "/shipments": [{ json: { id: 901, short_tracking_reference: "L901", rate: 95 } }, { throws: true }] });
  await assert.rejects(bookCourierShipment("SG-2026-MULT", { serviceLevelCode: "ECO" }, ADMIN), (e: unknown) => e instanceof CourierBookingError && e.code === "OUTCOME_UNCERTAIN");
  assert.deepEqual(db.parts.map((p) => p.status), ["BOOKED", "UNCERTAIN"]);
  assert.equal(db.shipping.bookingOutcomeUncertain, true);
  calls = fakeFetch({});
  await assert.rejects(bookCourierShipment("SG-2026-MULT", { serviceLevelCode: "ECO" }, ADMIN), (e: unknown) => e instanceof CourierBookingError && e.code === "OUTCOME_UNCERTAIN");
  assert.equal(calls.length, 0);
});

test("a second approval while a split booking runs never sends a shipment", async () => {
  enableCourier();
  const db = fakeDb(orderRow(LOCKER, { bookingInFlightAt: new Date() }));
  const calls = fakeFetch({ "/rates": { json: RATES } });
  await assert.rejects(bookCourierShipment("SG-2026-MULT", { serviceLevelCode: "ECO" }, ADMIN), (e: unknown) => e instanceof CourierBookingError && e.statusCode === 409);
  assert.equal(shipmentCalls(calls).length, 0);
  assert.equal(db.parts.length, 0);
});

test("the cost limit applies to the total of every shipment", async () => {
  enableCourier();
  fakeDb(orderRow(LOCKER), { bookingCostLimit: new Prisma.Decimal(150) });
  const calls = fakeFetch({ "/rates": { json: RATES } });
  await assert.rejects(bookCourierShipment("SG-2026-MULT", { serviceLevelCode: "ECO" }, ADMIN), (e: unknown) => e instanceof CourierBookingError && e.code === "COST_LIMIT" && /R190.00/.test(e.message));
  assert.equal(shipmentCalls(calls).length, 0);
});

test("when Courier Guy allows two parcels per locker shipment, the order is one shipment again", async () => {
  enableCourier();
  const db = fakeDb(orderRow(LOCKER), { lockerParcelsPerShipment: 2 });
  const calls = fakeFetch({ "/rates": { json: RATES }, "/shipments": { json: { id: 950, short_tracking_reference: "L950", rate: 120 } } });
  await bookCourierShipment("SG-2026-MULT", { serviceLevelCode: "ECO" }, ADMIN);
  assert.equal(shipmentCalls(calls).length, 1);
  assert.equal(parcelsOf(shipmentCalls(calls)[0]!).length, 2);
  assert.equal(db.parts.length, 0);
  assert.equal(db.shipping.trackingNumber, "L950");
});

// Milestone 206.13: once released after the pilot, split locker orders book
// every shipment automatically, under the same limits for the whole order.
const RELEASED_SPLIT = {
  bookingCostLimit: new Prisma.Decimal(500),
  dailyCourierSpendLimit: new Prisma.Decimal(1000),
  autoBookingReleasedAt: new Date("2026-12-20T08:00:00Z"),
  serviceParcelLimits: [{ code: "ECO", maxWeightKg: 5, maxSizeCm: [60, 41, 19] }],
};
function stubSpendToday() {
  stub(prisma.shipping, "aggregate", async () => ({ _sum: { courierCost: null } }));
  stub(prisma.courierShipmentPart, "aggregate", async () => ({ _sum: { courierCost: null } }));
  stub(prisma.shipping, "findMany", async () => []);
}

test("206.13 automatic booking books every shipment of a split locker order once released", async () => {
  enableCourier({ autoBookingEnabled: true, lockerServiceCodes: ["ECO"] });
  const db = fakeDb(orderRow(LOCKER), RELEASED_SPLIT);
  stubSpendToday();
  const calls = fakeFetch({
    "/rates": { json: RATES },
    "/shipments": [{ json: { id: 901, short_tracking_reference: "L901", rate: 95 } }, { json: { id: 902, short_tracking_reference: "L902", rate: 96 } }],
  });
  await autoBookAfterPacking("SG-2026-MULT");
  await flush();
  assert.equal(shipmentCalls(calls).length, 2);
  assert.deepEqual(db.parts.map((p) => [p.partIndex, p.status]), [[1, "BOOKED"], [2, "BOOKED"]]);
  assert.ok(db.shipping.courierBookedAt instanceof Date);
  assert.equal(db.shipping.dispatchApprovedByAdminUserId, null);
  assert.ok(db.events.some((e) => e.type === "BOOKING_APPROVED" && /Automatic booking started/.test(e.message)));
});

test("206.13 a split order above the per-order limit (whole order) is held, no shipment booked", async () => {
  enableCourier({ autoBookingEnabled: true, lockerServiceCodes: ["ECO"] });
  const db = fakeDb(orderRow(LOCKER), { ...RELEASED_SPLIT, bookingCostLimit: new Prisma.Decimal(150) });
  stubSpendToday();
  const calls = fakeFetch({ "/rates": { json: RATES } });
  await autoBookAfterPacking("SG-2026-MULT");
  assert.equal(shipmentCalls(calls).length, 0);
  assert.equal(db.parts.length, 0);
  assert.match(String(db.shipping.autoBookingHeldReason), /2 shipments together cost R190.00/);
});

test("waybills: one per shipment of a split order; asking without a shipment number is refused", async () => {
  enableCourier();
  fakeDb(orderRow(LOCKER), null, [
    { status: "BOOKED", courierShipmentId: "901", trackingNumber: "L901" },
    { status: "BOOKED", courierShipmentId: "902", trackingNumber: "L902" },
  ]);
  const calls = fakeFetch({ "/shipments/label": { json: { url: "https://labels.test/902.pdf" } } });
  const waybill = await getCourierWaybill("SG-2026-MULT", ADMIN, "2");
  assert.deepEqual(waybill, { kind: "url", url: "https://labels.test/902.pdf" });
  assert.ok(calls[0]!.url.endsWith("id=902"));
  await assert.rejects(getCourierWaybill("SG-2026-MULT", ADMIN), /separate shipments/);
  await assert.rejects(getCourierWaybill("SG-2026-MULT", ADMIN, "3"), /not booked/);
});
