// Milestone 206: courier booking safety. Prisma and fetch are replaced
// with in-memory fakes; nothing here reaches the database or Courier Guy.

import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { courierGuyConfig } from "../config/courierGuy.js";
import {
  AUTO_BOOKING_EARLIEST_ORDER_DATE,
  BOOKING_IN_FLIGHT_STALE_MS,
  CourierBookingError,
  CourierLockerError,
  CourierQuoteError,
  applyServiceLimits,
  autoBookAfterPacking,
  autoQuoteForOrder,
  chooseServiceOption,
  chooseAutomaticService,
  prepareWaybillsAfterBooking,
  fetchCheckoutLockers,
  lockerRelevance,
  parcelFitsSize,
  serviceCodesFor,
  bookCourierShipment,
  bookingBlockReason,
  costLimitDecision,
  getCourierQuote,
  isPaidForFulfilment,
  isSignificantCostDifference,
  mapBookingResponse,
  mapLockerResponse,
  parseWaybillResponse,
  searchCourierLockers,
  type BookabilityState,
  sweepWaitingOrders,
} from "./courierGuy.service.js";
import { PAUSED_HOLD, PILOT_WAIT_HOLD, automationAlerts } from "./courierAutomation.service.js";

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
const STAFF = { adminUserId: "staff-1", email: "staff@example.com", role: "STAFF" as const };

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

function baseState(overrides: Partial<BookabilityState> = {}): BookabilityState {
  return {
    orderStatus: "CONFIRMED",
    paymentStatus: "PAID",
    paymentMethod: "PAYFAST",
    total: 190,
    deliveryMethod: "COURIER_DOOR",
    digitalOnly: false,
    hasBooking: false,
    outcomeUncertain: false,
    inFlightAt: null,
    parcelRecorded: true,
    parcelVerified: true,
    packed: true,
    lockerChosen: false,
    preorderHoldUntil: null,
    ...overrides,
  };
}

function orderRow(overrides: Record<string, unknown> = {}, shippingOverrides: Record<string, unknown> = {}) {
  return {
    id: "order-1",
    orderNumber: "SG-2026-TEST",
    createdAt: new Date("2027-01-05T10:00:00Z"),
    customerFirstName: "Thandiwe",
    customerLastName: "Nkosi",
    customerEmail: "thandiwe@example.com",
    customerPhone: "0821234567",
    status: "CONFIRMED",
    paymentStatus: "PAID",
    paymentMethod: "PAYFAST",
    total: new Prisma.Decimal(190),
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
      courierShipmentId: null,
      courierBookedAt: null,
      parcelWeightKg: new Prisma.Decimal(0.8),
      parcelLengthCm: new Prisma.Decimal(32),
      parcelWidthCm: new Prisma.Decimal(24),
      parcelHeightCm: new Prisma.Decimal(4),
      parcelMeasurementsVerified: true,
      packedAt: new Date("2027-01-05T12:00:00Z"),
      bookingInFlightAt: null,
      bookingOutcomeUncertain: false,
      ...shippingOverrides,
    },
    ...overrides,
  };
}

interface FakeDbOptions {
  order?: ReturnType<typeof orderRow> | null;
  settings?: Record<string, unknown> | null;
  claimCount?: number;
  // Milestone 206.13: today's courier spending (sums returned by the stubs).
  spend?: { singles?: number; parts?: number; open?: number[]; openAfterClaim?: number[] };
}

function fakeDb(options: FakeDbOptions = {}) {
  const order = options.order === undefined ? orderRow() : options.order;
  const events: { type: string; message: string }[] = [];
  const shippingUpdates: Record<string, unknown>[] = [];
  stub(prisma.order, "findUnique", async () => order);
  stub(prisma.courierSettings, "findUnique", async () =>
    options.settings === undefined ? null : options.settings ? { id: "default", bookingCostLimit: null, trackingEmailsEnabled: true, staffMayApproveDispatch: false, updatedAt: new Date(), ...options.settings } : null
  );
  stub(prisma.courierEvent, "create", async ({ data }: { data: { type: string; message: string } }) => {
    events.push({ type: data.type, message: data.message });
    return data;
  });
  stub(prisma.courierEvent, "findFirst", async () => null);
  const claim = stub(prisma.shipping, "updateMany", async () => ({ count: options.claimCount ?? 1 }));
  stub(prisma.shipping, "update", async ({ data }: { data: Record<string, unknown> }) => {
    shippingUpdates.push(data);
    return { ...data };
  });
  stub(prisma, "$transaction", async (ops: Promise<unknown>[]) => Promise.all(ops));
  const spend = options.spend ?? {};
  stub(prisma.shipping, "aggregate", async () => ({ _sum: { courierCost: spend.singles ? new Prisma.Decimal(spend.singles) : null } }));
  stub(prisma.courierShipmentPart, "aggregate", async () => ({ _sum: { courierCost: spend.parts ? new Prisma.Decimal(spend.parts) : null } }));
  // The first call (before the claim) leaves this order out; later calls include it.
  let openCalls = 0;
  stub(prisma.shipping, "findMany", async () => {
    openCalls += 1;
    const list = openCalls === 1 ? (spend.open ?? []) : (spend.openAfterClaim ?? spend.open ?? []);
    return list.map((v) => ({ courierEstimatedCost: new Prisma.Decimal(v), order: { courierShipmentParts: [] } }));
  });
  stub(prisma.order, "update", async ({ data }: { data: Record<string, unknown> }) => ({ orderNumber: "SG-2026-TEST", fulfilmentStatus: data.fulfilmentStatus ?? "PACKING" }));
  const notifications = stub(prisma.notification, "create", async () => {
    throw new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" });
  });
  return { events, shippingUpdates, claim, notifications };
}

type FetchReply = { status?: number; json?: unknown; throws?: boolean; contentType?: string; body?: string };

function fakeFetch(routes: Record<string, FetchReply>) {
  const calls: { url: string; body: Record<string, unknown> | null }[] = [];
  stub(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
    const path = new URL(url).pathname;
    const reply = routes[path];
    if (!reply) throw new Error(`unexpected fetch ${url}`);
    if (reply.throws) throw new Error("network down");
    const text = reply.body ?? JSON.stringify(reply.json ?? {});
    return new Response(text, { status: reply.status ?? 200, headers: { "content-type": reply.contentType ?? "application/json" } });
  });
  return calls;
}

const RATES = { rates: [{ service_level: { name: "Economy", code: "ECO", id: 7 }, rate: 95 }, { service_level: { name: "Overnight", code: "OVN", id: 8 }, rate: 160 }] };

// --- Pure rules -------------------------------------------------------------------

test("a paid, packed door order with a parcel is bookable", () => {
  assert.equal(bookingBlockReason(baseState()), null);
});

test("customer collection orders are never bookable", () => {
  assert.equal(bookingBlockReason(baseState({ deliveryMethod: "COLLECTION" }))?.code, "COLLECTION");
});

test("unpaid orders are never bookable, whatever else is true", () => {
  for (const paymentStatus of ["PENDING", "FAILED", "CANCELLED", "REFUNDED"] as const) {
    assert.equal(bookingBlockReason(baseState({ paymentStatus }))?.code, "NOT_PAID");
  }
});

test("cancelled, digital-only, already booked and unpacked orders are blocked", () => {
  assert.equal(bookingBlockReason(baseState({ orderStatus: "CANCELLED" }))?.code, "ORDER_TERMINAL");
  assert.equal(bookingBlockReason(baseState({ digitalOnly: true }))?.code, "DIGITAL_ONLY");
  assert.equal(bookingBlockReason(baseState({ hasBooking: true }))?.code, "ALREADY_BOOKED");
  assert.equal(bookingBlockReason(baseState({ packed: false }))?.code, "NOT_PACKED");
  assert.equal(bookingBlockReason(baseState({ parcelRecorded: false }))?.code, "NOT_PACKED");
});

test("unverified parcel measurements can never be booked", () => {
  assert.equal(bookingBlockReason(baseState({ parcelVerified: false }))?.code, "PARCEL_UNVERIFIED");
});

test("zero-total orders count as paid only when the server marked them fully discounted", () => {
  assert.equal(isPaidForFulfilment({ paymentStatus: "PAID", paymentMethod: "MANUAL", total: 0 }), true);
  assert.equal(isPaidForFulfilment({ paymentStatus: "PAID", paymentMethod: "PAYFAST", total: 0 }), false);
  assert.equal(isPaidForFulfilment({ paymentStatus: "PENDING", paymentMethod: "MANUAL", total: 0 }), false);
  assert.equal(isPaidForFulfilment({ paymentStatus: "PENDING", paymentMethod: "BANK_TRANSFER", total: 190 }), false);
  assert.equal(isPaidForFulfilment({ paymentStatus: "PAID", paymentMethod: "BANK_TRANSFER", total: 190 }), true);
  assert.equal(bookingBlockReason(baseState({ paymentStatus: "PAID", paymentMethod: "MANUAL", total: 0 })), null);
  assert.equal(bookingBlockReason(baseState({ paymentStatus: "PENDING", paymentMethod: "BANK_TRANSFER", total: 190 }))?.code, "NOT_PAID");
});

test("a locker order needs a chosen locker", () => {
  assert.equal(bookingBlockReason(baseState({ deliveryMethod: "COURIER_LOCKER" }))?.code, "NO_LOCKER");
  assert.equal(bookingBlockReason(baseState({ deliveryMethod: "COURIER_LOCKER", lockerChosen: true })), null);
});

test("an uncertain or stuck booking blocks retries until reconciled", () => {
  const now = new Date("2027-01-05T12:00:00Z");
  assert.equal(bookingBlockReason(baseState({ outcomeUncertain: true }), now)?.code, "OUTCOME_UNCERTAIN");
  assert.equal(bookingBlockReason(baseState({ inFlightAt: new Date(now.getTime() - 5000) }), now)?.code, "IN_PROGRESS");
  assert.equal(bookingBlockReason(baseState({ inFlightAt: new Date(now.getTime() - BOOKING_IN_FLIGHT_STALE_MS - 1000) }), now)?.code, "OUTCOME_UNCERTAIN");
});

test("preorder hold blocks booking until the release date", () => {
  const now = new Date("2027-01-05T12:00:00Z");
  assert.equal(bookingBlockReason(baseState({ preorderHoldUntil: new Date("2027-02-01T00:00:00Z") }), now)?.code, "PREORDER_HOLD");
  assert.equal(bookingBlockReason(baseState({ preorderHoldUntil: new Date("2027-01-01T00:00:00Z") }), now), null);
});

test("cost limit: manual needs confirmation above the limit, automatic never exceeds it or runs without one", () => {
  assert.equal(costLimitDecision(120, 100, false, false), "NEEDS_CONFIRMATION");
  assert.equal(costLimitDecision(120, 100, true, false), "OK");
  assert.equal(costLimitDecision(80, 100, false, false), "OK");
  assert.equal(costLimitDecision(80, null, false, false), "OK");
  assert.equal(costLimitDecision(80, null, false, true), "BLOCKED");
  assert.equal(costLimitDecision(120, 100, true, true), "BLOCKED");
  assert.equal(costLimitDecision(80, 100, false, true), "OK");
});

test("cost differences are only flagged when meaningful", () => {
  assert.equal(isSignificantCostDifference(95, 97), false);
  assert.equal(isSignificantCostDifference(95, 120), true);
  assert.equal(isSignificantCostDifference(30, 34), false);
});

test("booking response without an id or tracking reference is never treated as a booking", () => {
  assert.equal(mapBookingResponse({}), null);
  assert.equal(mapBookingResponse("nope"), null);
  const mapped = mapBookingResponse({ id: 991, short_tracking_reference: "TCG123", rate: 101.5, tracking_url: "javascript:alert(1)" });
  assert.equal(mapped?.shipmentId, "991");
  assert.equal(mapped?.trackingNumber, "TCG123");
  assert.equal(mapped?.cost, 101.5);
  assert.equal(mapped?.trackingUrl, null);
});

test("waybill responses: PDF bytes, an https link, and nothing else", () => {
  assert.equal(parseWaybillResponse("application/pdf", Buffer.from("%PDF-1.4"))?.kind, "pdf");
  assert.deepEqual(parseWaybillResponse("application/json", Buffer.from(JSON.stringify({ url: "https://labels.test/a.pdf" }))), { kind: "url", url: "https://labels.test/a.pdf" });
  assert.equal(parseWaybillResponse("application/json", Buffer.from(JSON.stringify({ url: "http://labels.test/a.pdf" }))), null);
  assert.equal(parseWaybillResponse("text/html", Buffer.from("<html>")), null);
  assert.equal(parseWaybillResponse("application/pdf", Buffer.alloc(0)), null);
});

test("locker results are cleaned and invalid entries dropped", () => {
  const lockers = mapLockerResponse({
    pickup_points: [
      { id: "LKR-01", name: "Menlyn <b>Locker</b>", provider: "tcg-locker", address: { street_address: "Atterbury Rd", city: "Pretoria", code: "0181" } },
      { id: "bad id with spaces", name: "Broken" },
      { id: "LKR-02" },
      { pickup_point_id: 55, title: "Hatfield Plaza", address: "1 Burnett St, Hatfield" },
    ],
  });
  assert.equal(lockers.length, 2);
  assert.equal(lockers[0]!.name, "Menlyn  b Locker /b".replace(/\s+/g, " "));
  assert.equal(lockers[0]!.address, "Atterbury Rd, Pretoria, 0181");
  assert.equal(lockers[1]!.id, "55");
});

// --- Quotes ---------------------------------------------------------------------------

test("a quote is refused until real parcel details are recorded (no 0.3 kg default)", async () => {
  enableCourier();
  fakeDb({ order: orderRow({}, { parcelWeightKg: null }) });
  const calls = fakeFetch({});
  await assert.rejects(getCourierQuote("SG-2026-TEST"), (error: unknown) => error instanceof CourierQuoteError && error.statusCode === 400);
  assert.equal(calls.length, 0);
});

test("a quote sends the recorded parcel, not a default", async () => {
  enableCourier();
  fakeDb();
  const calls = fakeFetch({ "/rates": { json: RATES } });
  const result = await getCourierQuote("SG-2026-TEST");
  assert.equal(result.options.length, 2);
  const parcel = (calls[0]!.body!.parcels as Record<string, number>[])[0]!;
  assert.deepEqual(parcel, { submitted_length_cm: 32, submitted_width_cm: 24, submitted_height_cm: 4, submitted_weight_kg: 0.8 });
});

test("Milestone 206.2: a complete but unverified estimate is quoted automatically, never booked", async () => {
  enableCourier();
  const estimate = orderRow({}, { parcelMeasurementsVerified: false, parcelLengthCm: new Prisma.Decimal(35), parcelWidthCm: new Prisma.Decimal(25), parcelHeightCm: new Prisma.Decimal(1.4) });
  const db = fakeDb({ order: estimate, settings: { bookingCostLimit: new Prisma.Decimal(500) } });
  const calls = fakeFetch({ "/rates": { json: RATES } });
  await autoQuoteForOrder("SG-2026-TEST");
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.url.endsWith("/rates"));
  assert.ok(db.events.some((e) => e.type === "QUOTE_REQUESTED"));
  // Booking the same estimate is refused before any shipment call.
  await assert.rejects(bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO" }, ADMIN), CourierBookingError);
  assert.ok(!calls.some((c) => c.url.endsWith("/shipments")));
});

test("Milestone 206.2: an incomplete estimate (unknown weight or height) is never quoted", async () => {
  enableCourier();
  fakeDb({ order: orderRow({}, { parcelMeasurementsVerified: false, parcelWeightKg: null, parcelHeightCm: null }) });
  const calls = fakeFetch({});
  await autoQuoteForOrder("SG-2026-TEST");
  assert.equal(calls.length, 0);
});

// --- Booking --------------------------------------------------------------------------

test("booking is refused before any network call when booking is switched off", async () => {
  enableCourier({ bookingEnabled: false });
  fakeDb();
  const calls = fakeFetch({});
  await assert.rejects(bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO" }, ADMIN), (error: unknown) => error instanceof CourierBookingError && error.statusCode === 503);
  assert.equal(calls.length, 0);
});

test("staff cannot approve a booking unless an admin allowed it", async () => {
  enableCourier();
  fakeDb();
  const calls = fakeFetch({});
  await assert.rejects(bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO" }, STAFF), (error: unknown) => error instanceof CourierBookingError && error.statusCode === 403);
  assert.equal(calls.length, 0);
});

test("staff can approve once the setting allows it", async () => {
  enableCourier();
  fakeDb({ settings: { staffMayApproveDispatch: true } });
  fakeFetch({ "/rates": { json: RATES }, "/shipments": { json: { id: 501, short_tracking_reference: "TCG501", rate: 95 } } });
  const result = await bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO" }, STAFF);
  assert.equal(result.shipping.trackingNumber, "TCG501");
});

test("collection and unpaid orders never reach Courier Guy", async () => {
  enableCourier();
  for (const order of [orderRow({ deliveryMethod: "COLLECTION" }), orderRow({ paymentStatus: "PENDING" })]) {
    fakeDb({ order });
    const calls = fakeFetch({});
    await assert.rejects(bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO" }, ADMIN), CourierBookingError);
    assert.equal(calls.length, 0);
    while (restores.length) restores.pop()!();
    enableCourier();
  }
});

test("successful booking records approval, booking, cost and queues the dispatch email once", async () => {
  enableCourier();
  const db = fakeDb();
  const calls = fakeFetch({ "/rates": { json: RATES }, "/shipments": { json: { id: 777, short_tracking_reference: "TCG777", rate: 95, tracking_url: "https://track.test/TCG777" } } });
  const result = await bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "eco" }, ADMIN);
  await flush();

  assert.equal(result.shipping.courierShipmentId, "777");
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 1);
  const shipmentBody = calls.find((c) => c.url.endsWith("/shipments"))!.body!;
  assert.equal(shipmentBody.service_level_code, "ECO");
  assert.equal(shipmentBody.customer_reference, "SG-2026-TEST");
  assert.ok(shipmentBody.delivery_address);
  assert.deepEqual(
    db.events.map((e) => e.type),
    ["BOOKING_APPROVED", "BOOKED", "COLLECTION_ARRANGED", "CUSTOMER_EMAIL_QUEUED"].filter((t) => t !== "CUSTOMER_EMAIL_QUEUED" || db.events.some((e) => e.type === t))
  );
  // Milestone 206.15: the booking itself arranges collection from the dispatch address.
  assert.match(db.events.find((e) => e.type === "COLLECTION_ARRANGED")!.message, /Collection by Courier Guy from the dispatch address/);
  const dedupeKeys = db.notifications.mock.calls.map((call: { arguments: { data: { dedupeKey: string } }[] }) => call.arguments[0]!.data.dedupeKey);
  assert.deepEqual(dedupeKeys, ["SHIPMENT_DISPATCHED:SG-2026-TEST"]);
  const claimWhere = db.claim.mock.calls[0].arguments[0].where;
  assert.equal(claimWhere.bookingInFlightAt, null);
  assert.equal(claimWhere.bookingOutcomeUncertain, false);
});

test("a concurrent second click loses the atomic claim and never calls /shipments", async () => {
  enableCourier();
  fakeDb({ claimCount: 0 });
  const calls = fakeFetch({ "/rates": { json: RATES } });
  await assert.rejects(bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO" }, ADMIN), (error: unknown) => error instanceof CourierBookingError && error.statusCode === 409);
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 0);
});

test("a timeout leaves the booking marked uncertain, never silently retryable", async () => {
  enableCourier();
  const db = fakeDb();
  fakeFetch({ "/rates": { json: RATES }, "/shipments": { throws: true } });
  await assert.rejects(bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO" }, ADMIN), (error: unknown) => error instanceof CourierBookingError && error.code === "OUTCOME_UNCERTAIN");
  const last = db.shippingUpdates.at(-1)!;
  assert.equal(last.bookingOutcomeUncertain, true);
  assert.equal(last.bookingInFlightAt, null);
  assert.ok(db.events.some((e) => e.type === "BOOKING_UNCERTAIN"));
});

test("a 5xx is uncertain, a 4xx is a clean failure", async () => {
  enableCourier();
  let db = fakeDb();
  fakeFetch({ "/rates": { json: RATES }, "/shipments": { status: 503, json: {} } });
  await assert.rejects(bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO" }, ADMIN), (error: unknown) => error instanceof CourierBookingError && error.code === "OUTCOME_UNCERTAIN");
  assert.equal(db.shippingUpdates.at(-1)!.bookingOutcomeUncertain, true);

  while (restores.length) restores.pop()!();
  enableCourier();
  db = fakeDb();
  fakeFetch({ "/rates": { json: RATES }, "/shipments": { status: 422, json: { message: "bad address" } } });
  await assert.rejects(bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO" }, ADMIN), (error: unknown) => error instanceof CourierBookingError && error.code === "REJECTED");
  assert.equal(db.shippingUpdates.at(-1)!.bookingOutcomeUncertain, false);
  assert.ok(db.events.some((e) => e.type === "BOOKING_FAILED"));
});

test("a 2xx without a shipment id is uncertain, not a fake booking", async () => {
  enableCourier();
  const db = fakeDb();
  fakeFetch({ "/rates": { json: RATES }, "/shipments": { json: { ok: true } } });
  await assert.rejects(bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO" }, ADMIN), (error: unknown) => error instanceof CourierBookingError && error.code === "OUTCOME_UNCERTAIN");
  assert.equal(db.shippingUpdates.at(-1)!.bookingOutcomeUncertain, true);
});

test("above the cost limit needs an explicit confirmation; confirmed proceeds", async () => {
  enableCourier();
  fakeDb({ settings: { bookingCostLimit: new Prisma.Decimal(100) } });
  let calls = fakeFetch({ "/rates": { json: RATES } });
  await assert.rejects(bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "OVN" }, ADMIN), (error: unknown) => error instanceof CourierBookingError && error.code === "COST_LIMIT");
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 0);

  while (restores.length) restores.pop()!();
  enableCourier();
  fakeDb({ settings: { bookingCostLimit: new Prisma.Decimal(100) } });
  calls = fakeFetch({ "/rates": { json: RATES }, "/shipments": { json: { id: 9, short_tracking_reference: "T9", rate: 160 } } });
  await bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "OVN", confirmOverCostLimit: true }, ADMIN);
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 1);
});

test("a service missing from the fresh quote is refused (price never trusted from the browser)", async () => {
  enableCourier();
  fakeDb();
  const calls = fakeFetch({ "/rates": { json: RATES } });
  await assert.rejects(bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "SDX" }, ADMIN), (error: unknown) => error instanceof CourierBookingError && error.code === "SERVICE_UNAVAILABLE");
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 0);
});

test("a locker order is booked to its chosen locker, without a home address", async () => {
  enableCourier();
  fakeDb({ order: orderRow({ deliveryMethod: "COURIER_LOCKER", lockerPickupPointId: "LKR-01", lockerPickupPointProvider: "tcg-locker", deliveryStreetAddress: null }) });
  const calls = fakeFetch({ "/rates": { json: RATES }, "/shipments": { json: { id: 12, short_tracking_reference: "L12", rate: 95 } } });
  await bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO" }, ADMIN);
  const body = calls.find((c) => c.url.endsWith("/shipments"))!.body!;
  assert.equal(body.delivery_pickup_point_id, "LKR-01");
  assert.equal(body.delivery_pickup_point_provider, "tcg-locker");
  assert.equal(body.delivery_address, undefined);
});

// --- After payment, automatic booking, lockers -----------------------------------------

// Milestone 206.13: automatic booking is live only once released after the
// pilot shipment, with both the per-order and the daily limit set.
const RELEASED = { autoBookingReleasedAt: new Date("2026-12-20T08:00:00Z"), dailyCourierSpendLimit: new Prisma.Decimal(1000) };

test("automatic booking never touches historical orders", async () => {
  enableCourier({ autoBookingEnabled: true });
  const db = fakeDb({ order: orderRow({ createdAt: new Date(AUTO_BOOKING_EARLIEST_ORDER_DATE.getTime() - 1000) }), settings: { bookingCostLimit: new Prisma.Decimal(500), ...RELEASED } });
  const calls = fakeFetch({});
  await autoBookAfterPacking("SG-2026-TEST");
  assert.equal(calls.length, 0);
  assert.ok(db.events.some((e) => e.type === "AUTO_BOOKING_HELD"));
  assert.match(String(db.shippingUpdates.at(-1)?.autoBookingHeldReason), /before Milestone 206/);
});

test("206.13 until the owner releases it after the pilot, automatic booking does nothing at all", async () => {
  enableCourier({ autoBookingEnabled: true });
  const db = fakeDb({ settings: { bookingCostLimit: new Prisma.Decimal(500), dailyCourierSpendLimit: new Prisma.Decimal(1000) } });
  const calls = fakeFetch({});
  await autoBookAfterPacking("SG-2026-TEST");
  assert.equal(calls.length, 0);
  assert.equal(db.events.length, 0);
  assert.equal(db.shippingUpdates.length, 0);
});

test("206.13 a booking without a person is refused unless automatic booking is released", async () => {
  enableCourier({ autoBookingEnabled: true });
  fakeDb({ settings: { bookingCostLimit: new Prisma.Decimal(500), dailyCourierSpendLimit: new Prisma.Decimal(1000) } });
  const calls = fakeFetch({ "/rates": { json: RATES } });
  await assert.rejects(bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO" }, null), (error: unknown) => error instanceof CourierBookingError && error.code === "AUTO_NOT_ACTIVE");
  assert.equal(calls.length, 0);
});

test("automatic booking does nothing while its flag is off", async () => {
  enableCourier({ autoBookingEnabled: false });
  const db = fakeDb();
  const calls = fakeFetch({});
  await autoBookAfterPacking("SG-2026-TEST");
  assert.equal(calls.length, 0);
  assert.equal(db.events.length, 0);
});

test("automatic booking refuses to spend without a cost limit", async () => {
  enableCourier({ autoBookingEnabled: true });
  const db = fakeDb({ settings: { ...RELEASED } });
  const calls = fakeFetch({ "/rates": { json: RATES } });
  await autoBookAfterPacking("SG-2026-TEST");
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 0);
  assert.ok(db.events.some((e) => e.type === "AUTO_BOOKING_HELD" && /per-order and the daily courier limit/.test(e.message)));
});

test("206.13 automatic booking refuses to spend without a daily limit", async () => {
  enableCourier({ autoBookingEnabled: true });
  const db = fakeDb({ settings: { bookingCostLimit: new Prisma.Decimal(500), autoBookingReleasedAt: RELEASED.autoBookingReleasedAt, dailyCourierSpendLimit: null } });
  const calls = fakeFetch({});
  await autoBookAfterPacking("SG-2026-TEST");
  assert.equal(calls.length, 0);
  assert.ok(db.events.some((e) => e.type === "AUTO_BOOKING_HELD"));
});

test("automatic booking within the limits books the cheapest approved service and clears any hold", async () => {
  enableCourier({ autoBookingEnabled: true, autoBookingServiceCodes: ["OVN", "ECO"] });
  const db = fakeDb({ settings: { bookingCostLimit: new Prisma.Decimal(120), ...RELEASED } });
  const calls = fakeFetch({ "/rates": { json: RATES }, "/shipments": { json: { id: 3, short_tracking_reference: "A3", rate: 95 } } });
  // Pack and confirm shows this outcome to staff straight away.
  assert.equal(await autoBookAfterPacking("SG-2026-TEST"), "BOOKED");
  // OVN is listed first but ECO is cheaper.
  assert.equal(calls.find((c) => c.url.endsWith("/shipments"))!.body!.service_level_code, "ECO");
  const booked = db.shippingUpdates.find((u) => u.courierShipmentId === "3")!;
  assert.equal(booked.autoBookingHeldReason, null);
  assert.ok(db.events.some((e) => e.type === "BOOKED"));
});

test("206.13 automatic booking above the per-order limit is held for a person, nothing booked", async () => {
  enableCourier({ autoBookingEnabled: true });
  const db = fakeDb({ settings: { bookingCostLimit: new Prisma.Decimal(90), ...RELEASED } });
  const calls = fakeFetch({ "/rates": { json: RATES } });
  assert.equal(await autoBookAfterPacking("SG-2026-TEST"), "HELD");
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 0);
  assert.equal(db.claim.mock.callCount(), 0);
  assert.match(String(db.shippingUpdates.at(-1)?.autoBookingHeldReason), /above the per-order limit of R90.00/);
});

test("206.13 automatic booking that would pass the daily limit is held; nothing is claimed or booked", async () => {
  enableCourier({ autoBookingEnabled: true });
  const db = fakeDb({ settings: { bookingCostLimit: new Prisma.Decimal(200), ...RELEASED, dailyCourierSpendLimit: new Prisma.Decimal(300) }, spend: { singles: 150, parts: 60 } });
  const calls = fakeFetch({ "/rates": { json: RATES } });
  await autoBookAfterPacking("SG-2026-TEST");
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 0);
  assert.equal(db.claim.mock.callCount(), 0);
  assert.ok(db.events.some((e) => e.type === "DAILY_LIMIT_BLOCKED" && /R210.00 already spent today/.test(e.message)));
  assert.match(String(db.shippingUpdates.at(-1)?.autoBookingHeldReason), /daily limit/);
});

test("206.13 two automatic bookings at the same moment: the claim is given back when together they pass the daily limit", async () => {
  enableCourier({ autoBookingEnabled: true });
  // Before the claim: 200 spent, this R95 fits under 300. After the claim,
  // another order's R90 booking in progress shows up next to this one's R95.
  const db = fakeDb({ settings: { bookingCostLimit: new Prisma.Decimal(200), ...RELEASED, dailyCourierSpendLimit: new Prisma.Decimal(300) }, spend: { singles: 200, open: [], openAfterClaim: [95, 90] } });
  const calls = fakeFetch({ "/rates": { json: RATES } });
  await autoBookAfterPacking("SG-2026-TEST");
  assert.equal(db.claim.mock.callCount(), 1);
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 0);
  const released = db.shippingUpdates.find((u) => "bookingInFlightAt" in u && u.bookingInFlightAt === null && u.dispatchApprovedAt === null);
  assert.ok(released, "the in-flight claim was released");
  assert.ok(db.events.some((e) => e.type === "DAILY_LIMIT_BLOCKED"));
});

test("206.13 a person booking past the daily limit confirms first; confirmed proceeds", async () => {
  enableCourier();
  fakeDb({ settings: { dailyCourierSpendLimit: new Prisma.Decimal(100) }, spend: { singles: 50 } });
  let calls = fakeFetch({ "/rates": { json: RATES } });
  await assert.rejects(bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO" }, ADMIN), (error: unknown) => error instanceof CourierBookingError && error.code === "COST_LIMIT" && /daily limit of R100.00/.test(error.message));
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 0);

  while (restores.length) restores.pop()!();
  enableCourier();
  fakeDb({ settings: { dailyCourierSpendLimit: new Prisma.Decimal(100) }, spend: { singles: 50 } });
  calls = fakeFetch({ "/rates": { json: RATES }, "/shipments": { json: { id: 4, short_tracking_reference: "A4", rate: 95 } } });
  await bookCourierShipment("SG-2026-TEST", { serviceLevelCode: "ECO", confirmOverCostLimit: true }, ADMIN);
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 1);
});

test("206.13 an unverified parcel or a missing locker is held for staff with the reason", async () => {
  enableCourier({ autoBookingEnabled: true });
  const db = fakeDb({ order: orderRow({}, { parcelMeasurementsVerified: false }), settings: { bookingCostLimit: new Prisma.Decimal(200), ...RELEASED } });
  const calls = fakeFetch({});
  await autoBookAfterPacking("SG-2026-TEST");
  assert.equal(calls.length, 0);
  assert.match(String(db.shippingUpdates.at(-1)?.autoBookingHeldReason), /not verified/);
});

test("206.13 collection and unpaid orders are never booked and never flagged", async () => {
  for (const overrides of [{ deliveryMethod: "COLLECTION" }, { paymentStatus: "PENDING" }]) {
    enableCourier({ autoBookingEnabled: true });
    const db = fakeDb({ order: orderRow(overrides), settings: { bookingCostLimit: new Prisma.Decimal(200), ...RELEASED } });
    const calls = fakeFetch({});
    await autoBookAfterPacking("SG-2026-TEST");
    assert.equal(calls.length, 0);
    assert.equal(db.shippingUpdates.length, 0);
    while (restores.length) restores.pop()!();
  }
});

// --- Milestone 206.15: the automatic production pilot -------------------------------

const PILOT = { bookingCostLimit: new Prisma.Decimal(200), dailyCourierSpendLimit: new Prisma.Decimal(2000), autoPilotAuthorisedAt: new Date("2026-12-15T08:00:00Z") };

// The settings row as the service changes it (pilot claim, pause), and the
// administrator emails it would send.
function pilotSettings(initial: Record<string, unknown>) {
  const row: Record<string, unknown> = { id: "default", trackingEmailsEnabled: true, staffMayApproveDispatch: false, updatedAt: new Date(), autoPilotOrderId: null, autoBookingPausedAt: null, autoBookingReleasedAt: null, ...initial };
  stub(prisma.courierSettings, "findUnique", async () => ({ ...row }));
  const updates = stub(prisma.courierSettings, "updateMany", async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    for (const [key, value] of Object.entries(where)) {
      if (key === "id") continue;
      if (value && typeof value === "object" && "not" in (value as object)) {
        if (row[key] === null || row[key] === undefined) return { count: 0 };
        continue;
      }
      if (row[key] !== value) return { count: 0 };
    }
    Object.assign(row, data);
    return { count: 1 };
  });
  const alerts: string[] = [];
  stub(automationAlerts, "send", async (headline: string) => {
    alerts.push(headline);
  });
  return { row, updates, alerts };
}

test("206.15 the first eligible paid order claims the pilot and books itself without a person", async () => {
  enableCourier({ autoBookingEnabled: true, autoBookingServiceCodes: ["LPF", "ECO"] });
  const db = fakeDb();
  const settings = pilotSettings(PILOT);
  const calls = fakeFetch({ "/rates": { json: RATES }, "/shipments": { json: { id: 3, short_tracking_reference: "A3", rate: 95 } } });
  assert.equal(await autoBookAfterPacking("SG-2026-TEST"), "BOOKED");
  assert.equal(settings.row.autoPilotOrderId, "order-1");
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 1);
  const types = db.events.map((e) => e.type);
  assert.ok(types.indexOf("AUTO_PILOT_STARTED") < types.indexOf("BOOKED"));
  assert.ok(types.includes("COLLECTION_ARRANGED"));
  // Not released yet: that waits for the verified waybill.
  assert.equal(settings.row.autoBookingReleasedAt, null);
  assert.deepEqual(settings.alerts, ["The first automatic courier booking has started"]);
});

test("206.15 while the pilot runs, other packed orders wait (held, no quote, no booking)", async () => {
  enableCourier({ autoBookingEnabled: true });
  const db = fakeDb();
  pilotSettings({ ...PILOT, autoPilotOrderId: "order-pilot" });
  const calls = fakeFetch({});
  assert.equal(await autoBookAfterPacking("SG-2026-TEST"), "HELD");
  assert.equal(calls.length, 0);
  assert.ok(String(db.shippingUpdates.at(-1)?.autoBookingHeldReason).startsWith(PILOT_WAIT_HOLD));
});

test("206.15 paused: packed orders are held with the reason and nothing is quoted or booked", async () => {
  enableCourier({ autoBookingEnabled: true });
  const db = fakeDb();
  pilotSettings({ ...PILOT, autoBookingReleasedAt: new Date(), autoBookingPausedAt: new Date(), autoBookingPausedReason: "Paused by an administrator." });
  const calls = fakeFetch({});
  assert.equal(await autoBookAfterPacking("SG-2026-TEST"), "HELD");
  assert.equal(calls.length, 0);
  assert.ok(String(db.shippingUpdates.at(-1)?.autoBookingHeldReason).startsWith(PAUSED_HOLD));
});

test("206.15 without the owner's authorisation (and not released) automatic booking does nothing", async () => {
  enableCourier({ autoBookingEnabled: true });
  const db = fakeDb();
  pilotSettings({ ...PILOT, autoPilotAuthorisedAt: null });
  const calls = fakeFetch({});
  assert.equal(await autoBookAfterPacking("SG-2026-TEST"), "NONE");
  assert.equal(calls.length, 0);
  assert.equal(db.events.length, 0);
});

test("206.15 a pilot refused by Courier Guy pauses automatic booking and emails the admin", async () => {
  enableCourier({ autoBookingEnabled: true });
  const db = fakeDb();
  const settings = pilotSettings(PILOT);
  fakeFetch({ "/rates": { json: RATES }, "/shipments": { status: 400, json: { message: "Invalid delivery address" } } });
  assert.equal(await autoBookAfterPacking("SG-2026-TEST"), "HELD");
  assert.ok(settings.row.autoBookingPausedAt instanceof Date);
  assert.match(String(settings.row.autoBookingPausedReason), /first automatic booking .* was refused/);
  assert.ok(db.events.some((e) => e.type === "AUTO_BOOKING_PAUSED"));
  assert.ok(settings.alerts.includes("Automatic courier booking was paused"));
});

test("206.15 an automatic booking with an unknown outcome pauses even after the release", async () => {
  enableCourier({ autoBookingEnabled: true });
  fakeDb();
  const settings = pilotSettings({ ...PILOT, autoBookingReleasedAt: new Date() });
  fakeFetch({ "/rates": { json: RATES }, "/shipments": { throws: true } });
  assert.equal(await autoBookAfterPacking("SG-2026-TEST"), "HELD");
  assert.ok(settings.row.autoBookingPausedAt instanceof Date);
  assert.match(String(settings.row.autoBookingPausedReason), /without a clear answer/);
});

test("206.15 after the release a plain refusal only holds that order; automatic booking keeps running", async () => {
  enableCourier({ autoBookingEnabled: true });
  fakeDb();
  const settings = pilotSettings({ ...PILOT, autoBookingReleasedAt: new Date() });
  fakeFetch({ "/rates": { json: RATES }, "/shipments": { status: 400, json: { message: "Invalid delivery address" } } });
  assert.equal(await autoBookAfterPacking("SG-2026-TEST"), "HELD");
  assert.equal(settings.row.autoBookingPausedAt, null);
});

test("206.15 a pilot blocked before reaching Courier Guy (over the per-order limit) gives the pilot back", async () => {
  enableCourier({ autoBookingEnabled: true });
  fakeDb();
  const settings = pilotSettings({ ...PILOT, bookingCostLimit: new Prisma.Decimal(90) });
  const calls = fakeFetch({ "/rates": { json: RATES } });
  assert.equal(await autoBookAfterPacking("SG-2026-TEST"), "HELD");
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 0);
  assert.equal(settings.row.autoPilotOrderId, null);
  assert.equal(settings.row.autoBookingPausedAt, null);
});

test("206.15 waiting orders are found by their self-clearing hold and tried again one at a time", async () => {
  enableCourier({ autoBookingEnabled: false });
  const findMany = stub(prisma.shipping, "findMany", async () => [{ order: { orderNumber: "SG-A" } }, { order: { orderNumber: "SG-B" } }]);
  assert.deepEqual(await sweepWaitingOrders(), { checked: 2, booked: 0 });
  const where = findMany.mock.calls[0].arguments[0].where;
  assert.deepEqual(where.OR.map((c: { autoBookingHeldReason: { startsWith: string } }) => c.autoBookingHeldReason.startsWith), [PILOT_WAIT_HOLD, PAUSED_HOLD]);
  assert.equal(where.courierBookedAt, null);
});

test("206.13 door orders choose the cheapest approved service; lockers keep the smallest compartment", () => {
  const options = [
    { serviceName: "Local Parcel Flyer", serviceLevelCode: "LPF", serviceLevelId: "1", price: 128.86, etaFrom: null, etaTo: null, providerReference: null },
    { serviceName: "Economy", serviceLevelCode: "ECO", serviceLevelId: "2", price: 109.2, etaFrom: null, etaTo: null, providerReference: null },
    { serviceName: "Same day", serviceLevelCode: "SDX", serviceLevelId: "3", price: 60, etaFrom: null, etaTo: null, providerReference: null },
  ];
  const door = chooseAutomaticService(options, "COURIER_DOOR", ["LPF", "ECO"], []);
  assert.equal(door?.option.serviceLevelCode, "ECO");
  assert.match(String(door?.note), /Also offered: LPF R128.86/);
  // A service marked unusable (too heavy, too big) is never chosen.
  const limited = chooseAutomaticService([{ ...options[1]!, unavailableReason: "too heavy" }, options[0]!], "COURIER_DOOR", ["LPF", "ECO"], []);
  assert.equal(limited?.option.serviceLevelCode, "LPF");
  assert.equal(chooseAutomaticService(options, "COURIER_DOOR", ["OVN"], []), null);
  const locker = chooseAutomaticService(lockerOptions().reverse(), "COURIER_LOCKER", LOCKER_CODES, []);
  assert.equal(locker?.option.serviceLevelCode, "D2LS - ECO");
});

test("206.13 after booking, the waybill is fetched to confirm it is ready; a failure is recorded, never thrown", async () => {
  enableCourier();
  const db = fakeDb({ order: { ...orderRow(), shipping: { courierShipmentId: "777" }, courierShipmentParts: [] } as never });
  fakeFetch({ "/shipments/label": { contentType: "application/pdf", body: "%PDF-1.4" } });
  await prepareWaybillsAfterBooking("order-1", [0]);
  assert.deepEqual(db.events.map((e) => e.type), ["WAYBILL_READY"]);

  while (restores.length) restores.pop()!();
  enableCourier();
  const db2 = fakeDb({ order: { ...orderRow(), shipping: { courierShipmentId: null }, courierShipmentParts: [{ partIndex: 1, courierShipmentId: "81" }, { partIndex: 2, courierShipmentId: "82" }] } as never });
  const calls = fakeFetch({ "/shipments/label": { status: 400, body: "could not find shipment", contentType: "text/plain" } });
  await prepareWaybillsAfterBooking("order-1", [0, 0]);
  assert.equal(calls.length, 4);
  assert.deepEqual(db2.events.map((e) => e.type), ["WAYBILL_NOT_READY", "WAYBILL_NOT_READY"]);
  assert.match(db2.events[0]!.message, /shipment 1 of 2/);
});

test("locker search is unavailable until its flag is switched on", async () => {
  enableCourier({ lockerPickerEnabled: false });
  const calls = fakeFetch({});
  await assert.rejects(searchCourierLockers("Pretoria"), (error: unknown) => error instanceof CourierLockerError && error.statusCode === 503);
  assert.equal(calls.length, 0);
});

test("locker search validates the query and returns cleaned results", async () => {
  enableCourier({ lockerPickerEnabled: true });
  fakeFetch({ "/pickup-points": { json: [{ id: "LKR-9", name: "Sunnypark Locker", address: "Esselen St, Sunnyside" }] } });
  await assert.rejects(searchCourierLockers("a"), CourierLockerError);
  const lockers = await searchCourierLockers("Sunny");
  const { token, ...locker } = lockers[0]!;
  assert.deepEqual([locker], [{ id: "LKR-9", provider: null, name: "Sunnypark Locker", address: "Esselen St, Sunnyside" }]);
  // Milestone 206.9: each result carries the search's signature.
  assert.match(String(token), /^\d+\.[a-f0-9]{64}$/);
});

// --- Milestone 206.9: locker compartments and checkout locker search ---------------------

// Live service codes and prices from 13 December 2026 (one 0.5 kg flyer).
const LOCKER_CODES = ["D2LS - ECO", "D2LM - ECO", "D2LL - ECO"];
const LOCKER_RATES = {
  rates: [
    { service_level: { name: "Door to Locker Small", code: "D2LS - ECO", id: 278019 }, rate: 97.01 },
    { service_level: { name: "Door to Locker Medium", code: "D2LM - ECO", id: 278020 }, rate: 129.71 },
    { service_level: { name: "Door to Locker Large", code: "D2LL - ECO", id: 278021 }, rate: 191.84 },
  ],
};
const lockerOptions = () =>
  LOCKER_RATES.rates.map((r) => ({ serviceName: r.service_level.name, serviceLevelCode: r.service_level.code, serviceLevelId: String(r.service_level.id), price: r.rate, etaFrom: null, etaTo: null, providerReference: null }));
const FLYER = { weightKg: 0.5, lengthCm: 35, widthCm: 25, heightCm: 3 };

test("206.9 a parcel fits a size limit when turned to fit, side by side", () => {
  assert.equal(parcelFitsSize(FLYER, [8, 60, 41]), true);
  assert.equal(parcelFitsSize({ ...FLYER, heightCm: 9 }, [60, 41, 8]), false);
  assert.equal(parcelFitsSize({ ...FLYER, lengthCm: 61 }, [60, 41, 8]), false);
});

test("206.9 lockers start with the Small compartment; with no limits entered the fit is not claimed as checked", () => {
  const choice = chooseServiceOption(applyServiceLimits(lockerOptions(), [FLYER], []), LOCKER_CODES, []);
  assert.equal(choice?.option.serviceLevelCode, "D2LS - ECO");
  assert.equal(choice?.option.price, 97.01);
  assert.equal(choice?.fitChecked, false);
  assert.match(String(choice?.note), /limits for D2LS - ECO are not entered/);
});

test("206.9 a larger compartment is chosen only when the parcel's size or weight needs it", () => {
  const sizeLimits = [
    { code: "D2LS - ECO", maxWeightKg: 5, maxSizeCm: [60, 41, 8] as [number, number, number] },
    { code: "D2LM - ECO", maxWeightKg: 10, maxSizeCm: [60, 41, 19] as [number, number, number] },
  ];
  const flat = chooseServiceOption(applyServiceLimits(lockerOptions(), [FLYER], sizeLimits), LOCKER_CODES, sizeLimits);
  assert.equal(flat?.option.serviceLevelCode, "D2LS - ECO");
  assert.equal(flat?.fitChecked, true);

  const thick = { ...FLYER, heightCm: 12 };
  const bySize = chooseServiceOption(applyServiceLimits(lockerOptions(), [thick], sizeLimits), LOCKER_CODES, sizeLimits);
  assert.equal(bySize?.option.serviceLevelCode, "D2LM - ECO");
  assert.match(String(bySize?.note), /Skipped D2LS - ECO: A parcel of 35 x 25 x 12 cm is larger than the 60 x 41 x 8 cm/);

  const heavy = { ...FLYER, weightKg: 6 };
  const byWeight = chooseServiceOption(applyServiceLimits(lockerOptions(), [heavy], sizeLimits), LOCKER_CODES, sizeLimits);
  assert.equal(byWeight?.option.serviceLevelCode, "D2LM - ECO");
  assert.match(String(byWeight?.note), /6 kg, more than the 5 kg/);
});

test("206.9 a compartment Courier Guy didn't offer is skipped; codes match however their spaces are typed", () => {
  const options = lockerOptions().filter((o) => o.serviceLevelCode !== "D2LS - ECO");
  const choice = chooseServiceOption(options, ["d2ls  -  eco", "D2LM -  ECO"], []);
  assert.equal(choice?.option.serviceLevelCode, "D2LM - ECO");
  assert.match(String(choice?.note), /D2LS - ECO: not offered/);
});

test("206.9 locker orders use the locker services; door orders keep the door services", () => {
  enableCourier({ lockerServiceCodes: LOCKER_CODES, autoBookingServiceCodes: ["LPF", "ECO"] });
  assert.deepEqual(serviceCodesFor("COURIER_LOCKER"), LOCKER_CODES);
  assert.deepEqual(serviceCodesFor("COURIER_DOOR"), ["LPF", "ECO"]);
});

test("206.9 automatic booking never books a locker whose compartment limits aren't entered", async () => {
  enableCourier({ autoBookingEnabled: true, lockerServiceCodes: LOCKER_CODES });
  const db = fakeDb({ order: orderRow({ deliveryMethod: "COURIER_LOCKER", lockerPickupPointId: "CG10", lockerPickupPointProvider: "tcg-locker", deliveryStreetAddress: null }), settings: { bookingCostLimit: new Prisma.Decimal(200), ...RELEASED } });
  const calls = fakeFetch({ "/rates": { json: LOCKER_RATES } });
  await autoBookAfterPacking("SG-2026-TEST");
  assert.equal(calls.filter((c) => c.url.endsWith("/shipments")).length, 0);
  assert.ok(db.events.some((e) => e.type === "AUTO_BOOKING_HELD" && /not entered/.test(e.message)));
});

test("206.9 with limits entered (and automatic booking on, in a test only), a locker books the smallest compartment that fits", async () => {
  enableCourier({ autoBookingEnabled: true, lockerServiceCodes: LOCKER_CODES });
  const serviceParcelLimits = [
    { code: "D2LS - ECO", maxWeightKg: 5, maxSizeCm: [60, 41, 3] },
    { code: "D2LM - ECO", maxWeightKg: 10, maxSizeCm: [60, 41, 19] },
  ];
  // The order's parcel is 32 x 24 x 4 cm: too tall for the 3 cm test Small.
  fakeDb({ order: orderRow({ deliveryMethod: "COURIER_LOCKER", lockerPickupPointId: "CG10", lockerPickupPointProvider: "tcg-locker", deliveryStreetAddress: null }), settings: { bookingCostLimit: new Prisma.Decimal(200), serviceParcelLimits, ...RELEASED } });
  const calls = fakeFetch({ "/rates": { json: LOCKER_RATES }, "/shipments": { json: { id: 21, short_tracking_reference: "L21", rate: 129.71 } } });
  await autoBookAfterPacking("SG-2026-TEST");
  const body = calls.find((c) => c.url.endsWith("/shipments"))!.body!;
  assert.equal(body.service_level_code, "D2LM - ECO");
  assert.equal(body.delivery_pickup_point_id, "CG10");
});

test("206.9 checkout locker search asks for lockers only and never offers hidden or offline points", async () => {
  enableCourier({ lockerPickerEnabled: true });
  const calls = fakeFetch({
    "/pickup-points": {
      json: {
        count: 4,
        pickup_points: [
          { pickup_point_id: "CG10", pickup_point_provider: "tcg-locker", name: "Woodmead Retail Park", address: { street_address: "1 Waterval Crescent South", local_area: "Sandton", code: "2191" }, is_hidden: false, status: "online" },
          { pickup_point_id: "CG11", pickup_point_provider: "tcg-locker", name: "Hidden Locker", is_hidden: true, status: "online" },
          { pickup_point_id: "CG12", pickup_point_provider: "tcg-locker", name: "Offline Locker", status: "offline" },
          { pickup_point_id: "CG13", pickup_point_provider: "tcg-locker", name: "No Status Locker" },
        ],
      },
    },
  });
  const lockers = await searchCourierLockers("Sandton");
  assert.match(calls[0]!.url, /\/pickup-points\?search=Sandton&type=locker$/);
  assert.deepEqual(lockers.map((l) => l.id), ["CG10", "CG13"]);
  assert.equal(lockers[0]!.provider, "tcg-locker");
});

test("206.9 the owner's preview runs checkout's own search while the picker is off, but still needs Courier Guy on", async () => {
  enableCourier({ lockerPickerEnabled: false });
  fakeFetch({ "/pickup-points": { json: { pickup_points: [{ pickup_point_id: "CG10", pickup_point_provider: "tcg-locker", name: "Woodmead Retail Park", status: "online" }] } } });
  await assert.rejects(searchCourierLockers("Sandton"), (error: unknown) => error instanceof CourierLockerError && error.statusCode === 503);
  assert.deepEqual((await fetchCheckoutLockers("Sandton")).map((l) => l.id), ["CG10"]);
  while (restores.length) restores.pop()!();
  enableCourier({ enabled: false });
  await assert.rejects(fetchCheckoutLockers("Sandton"), CourierLockerError);
});

test("206.10 checkout locker search puts the closest matches first and keeps the signature", async () => {
  enableCourier({ lockerPickerEnabled: true });
  // Courier Guy's own order (by ID): a Germiston locker on Hatfield Avenue
  // comes before the lockers in Hatfield itself.
  fakeFetch({
    "/pickup-points": {
      json: {
        pickup_points: [
          { pickup_point_id: "CG1102", pickup_point_provider: "tcg-locker", name: "Albemarle", address: { street_address: "12 Hatfield Avenue", local_area: "Albemarle", city: "Germiston", code: "1401" }, status: "online" },
          { pickup_point_id: "CG1200", pickup_point_provider: "tcg-locker", name: "Burnett Street Spar", address: { street_address: "1 Burnett St", local_area: "Hatfield", city: "Pretoria", code: "0083" }, status: "online" },
          { pickup_point_id: "CG1300", pickup_point_provider: "tcg-locker", name: "Hatfield Plaza", address: { street_address: "2 Burnett St", local_area: "Hatfield", city: "Pretoria", code: "0083" }, status: "online" },
          { pickup_point_id: "CG1400", pickup_point_provider: "tcg-locker", name: "Hatfield Square", address: { street_address: "3 Burnett St", local_area: "Hatfield", city: "Pretoria", code: "0083" }, is_hidden: true, status: "online" },
        ],
      },
    },
  });
  const lockers = await searchCourierLockers("hatfield");
  assert.deepEqual(lockers.map((l) => l.id), ["CG1300", "CG1200", "CG1102"]);
  assert.ok(lockers.every((l) => /^\d+\.[0-9a-f]{64}$/.test(l.token ?? "")));
});

test("206.10 locker relevance: name, suburb, postal code and town beat a street match; no match keeps 0", () => {
  const point = { name: "Woodmead Retail Park", address: { street_address: "1 Waterval Crescent", local_area: "Woodmead", city: "Sandton", code: "2191" } };
  assert.equal(lockerRelevance(point, "Woodmead Retail Park"), 100);
  assert.equal(lockerRelevance(point, "woodmead"), 80);
  assert.equal(lockerRelevance(point, "Retail"), 60);
  assert.equal(lockerRelevance(point, "2191"), 70);
  assert.equal(lockerRelevance(point, "Sandton"), 50);
  assert.equal(lockerRelevance(point, "Waterval"), 10);
  assert.equal(lockerRelevance(point, "Polokwane"), 0);
});

test("206.10 a locker address never repeats the suburb, town or postal code its street line already has", () => {
  const [repeated, plain] = mapLockerResponse({
    pickup_points: [
      { pickup_point_id: "RVM00323", name: "Hatfield Corner", address: { street_address: ". 1270 Stanza Bopape Street & Gordon Road, Colbyn, Pretoria, 1183", local_area: "Colbyn", city: "Pretoria", code: "1183" } },
      { pickup_point_id: "CG90", name: "Sasol Hatfield", address: { street_address: "570 Jan Shoba Street", local_area: "Hatfield", city: "Pretoria", code: "0083" } },
    ],
  });
  assert.equal(repeated!.address, "1270 Stanza Bopape Street & Gordon Road, Colbyn, Pretoria, 1183");
  assert.equal(plain!.address, "570 Jan Shoba Street, Hatfield, Pretoria, 0083");
});
