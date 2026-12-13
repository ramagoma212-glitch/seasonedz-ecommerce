// Milestone 206.5: the owner's courier test quote. Prisma and fetch are
// replaced with in-memory fakes; nothing here reaches the database or
// Courier Guy, and nothing is booked, stored or charged.

import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Request, Response } from "express";
import { prisma } from "../config/prisma.js";
import { courierGuyConfig } from "../config/courierGuy.js";
import { CourierTestQuoteError, TEST_QUOTE_MAX_PARCELS, buildTestQuoteDiagnostics, getTestQuote, providerErrorMessage } from "./courierGuy.service.js";
import { courierTestQuoteHandler } from "../controllers/adminCourier.controller.js";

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

const API_KEY = "test-key-not-real-1234567890";

function enableCourier(overrides: Partial<typeof courierGuyConfig> = {}) {
  const values = {
    enabled: true,
    bookingEnabled: false,
    autoBookingEnabled: false,
    lockerPickerEnabled: false,
    apiKey: API_KEY,
    baseUrl: "https://courier.test",
    collection: { company: "Seasonedz Group", streetAddress: "99 Nikkel Street", localArea: "Proclamation Hill", city: "Pretoria", zone: "Gauteng", country: "ZA", code: "0183", type: "business" },
    ...overrides,
  };
  for (const [key, value] of Object.entries(values)) stub(courierGuyConfig, key as keyof typeof courierGuyConfig, value);
}

// Any database write, or any order read, fails the test: the tool must
// only ever read courier settings.
function forbidDatabaseChanges(settings: Record<string, unknown> | null = null) {
  stub(prisma.courierSettings, "findUnique", async () =>
    settings ? { id: "default", bookingCostLimit: null, trackingEmailsEnabled: true, staffMayApproveDispatch: false, lockerParcelsPerShipment: 1, defaultPackagingProfileId: null, updatedAt: new Date(), ...settings } : null
  );
  const forbidden = (name: string) => async () => {
    throw new Error(`test quote must not call ${name}`);
  };
  stub(prisma.order, "create", forbidden("order.create"));
  stub(prisma.order, "update", forbidden("order.update"));
  stub(prisma.order, "findUnique", forbidden("order.findUnique"));
  stub(prisma.shipping, "update", forbidden("shipping.update"));
  stub(prisma.shipping, "updateMany", forbidden("shipping.updateMany"));
  stub(prisma.courierEvent, "create", forbidden("courierEvent.create"));
  stub(prisma.courierShipmentPart, "create", forbidden("courierShipmentPart.create"));
  stub(prisma.product, "update", forbidden("product.update"));
  stub(prisma.packagingProfile, "update", forbidden("packagingProfile.update"));
}

type FetchCall = { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> };

function mockFetch(respond: (call: FetchCall) => { status: number; json?: unknown; text?: string } | "network-error") {
  const calls: FetchCall[] = [];
  stub(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    const call = { url: String(url), method: String(init.method), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body ?? "{}")) };
    calls.push(call);
    const reply = respond(call);
    if (reply === "network-error") throw new TypeError("fetch failed");
    const text = reply.text ?? JSON.stringify(reply.json ?? {});
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      text: async () => text,
      json: async () => JSON.parse(text),
    };
  });
  return calls;
}

const SANDTON = { streetAddress: "83 Rivonia Road", suburb: "Sandhurst", city: "Sandton", province: "Gauteng", postalCode: "2196" };
const CAPE_TOWN = { streetAddress: "19 Dock Road", suburb: "V&A Waterfront", city: "Cape Town", province: "Western Cape", postalCode: "8001", type: "business" };
const FLYER = { weightKg: 0.5, lengthCm: 35, widthCm: 25, heightCm: 3 };

const RATES = {
  rates: [
    { rate: 187.5, rate_excluding_vat: 163.04, service_level: { code: "OVN", name: "Overnight", delivery_date_from: "2026-12-15T00:00:00Z", delivery_date_to: "2026-12-15T00:00:00Z" } },
    { rate: 117.3, rate_excluding_vat: 102, service_level: { code: "ECO", name: "Economy", delivery_date_from: "2026-12-16T00:00:00Z", delivery_date_to: "2026-12-18T00:00:00Z" } },
  ],
};

test("multi-parcel test quote: one POST /rates with the dispatch address, the test address and every parcel; nothing stored", async () => {
  enableCourier();
  forbidDatabaseChanges();
  const calls = mockFetch(() => ({ status: 200, json: RATES }));

  const result = await getTestQuote({ destination: CAPE_TOWN, parcels: [{ weightKg: 1.8, lengthCm: 35, widthCm: 25, heightCm: 4 }, { weightKg: "0.9", lengthCm: "35", widthCm: "25", heightCm: "3" }] });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://courier.test/rates");
  assert.equal(calls[0]!.method, "POST");
  assert.equal(calls[0]!.headers.Authorization, `Bearer ${API_KEY}`);
  assert.deepEqual(calls[0]!.body.collection_address, {
    company: "Seasonedz Group",
    street_address: "99 Nikkel Street",
    local_area: "Proclamation Hill",
    city: "Pretoria",
    zone: "Gauteng",
    country: "ZA",
    code: "0183",
    type: "business",
  });
  assert.deepEqual(calls[0]!.body.delivery_address, {
    company: "Test quote",
    street_address: "19 Dock Road",
    local_area: "V&A Waterfront",
    city: "Cape Town",
    zone: "Western Cape",
    country: "ZA",
    code: "8001",
    type: "business",
  });
  assert.deepEqual(calls[0]!.body.parcels, [
    { submitted_length_cm: 35, submitted_width_cm: 25, submitted_height_cm: 4, submitted_weight_kg: 1.8 },
    { submitted_length_cm: 35, submitted_width_cm: 25, submitted_height_cm: 3, submitted_weight_kg: 0.9 },
  ]);

  // Cheapest first, VAT split and delivery dates read from service_level.
  assert.deepEqual(
    result.options.map((o) => [o.serviceLevelCode, o.serviceName, o.price, o.priceExVat, o.etaFrom, o.etaTo]),
    [
      ["ECO", "Economy", 117.3, 102, "2026-12-16T00:00:00Z", "2026-12-18T00:00:00Z"],
      ["OVN", "Overnight", 187.5, 163.04, "2026-12-15T00:00:00Z", "2026-12-15T00:00:00Z"],
    ]
  );
  assert.equal(result.parcels.length, 2);
  assert.equal(result.totalWeightKg, 2.7);
  assert.ok(!JSON.stringify(result).includes(API_KEY), "the API key must never be in the result");
});

test("single flyer to Sandton defaults to a residential address and applies stricter service limits without hiding the service", async () => {
  enableCourier();
  forbidDatabaseChanges({ serviceParcelLimits: [{ code: "ECO", maxWeightKg: 0.4 }] });
  const calls = mockFetch(() => ({ status: 200, json: RATES }));
  const result = await getTestQuote({ destination: SANDTON, parcels: [FLYER] });
  assert.equal((calls[0]!.body.delivery_address as { type: string }).type, "residential");
  const eco = result.options.find((o) => o.serviceLevelCode === "ECO")!;
  assert.match(String(eco.unavailableReason), /0.4 kg/);
  assert.equal(result.options.find((o) => o.serviceLevelCode === "OVN")!.unavailableReason, null);
});

test("invalid address and parcel details are rejected before Courier Guy is called", async () => {
  enableCourier();
  forbidDatabaseChanges();
  const calls = mockFetch(() => ({ status: 200, json: RATES }));
  await assert.rejects(
    getTestQuote({ destination: { streetAddress: " ", suburb: "Sandhurst", city: "Sandton", province: "Atlantis", postalCode: "21960" }, parcels: [{ weightKg: -1, lengthCm: 35, widthCm: 25, heightCm: "" }] }),
    (error: unknown) => {
      assert.ok(error instanceof CourierTestQuoteError);
      assert.equal(error.kind, "VALIDATION");
      assert.equal(error.statusCode, 400);
      const fields = error.fieldErrors.map((e) => e.field);
      for (const field of ["destination.streetAddress", "destination.province", "destination.postalCode", "parcels.0.weightKg", "parcels.0.heightCm"]) assert.ok(fields.includes(field), `missing ${field}`);
      return true;
    }
  );
  await assert.rejects(getTestQuote({ destination: SANDTON, parcels: [] }), (e: unknown) => e instanceof CourierTestQuoteError && e.kind === "VALIDATION");
  await assert.rejects(
    getTestQuote({ destination: SANDTON, parcels: Array.from({ length: TEST_QUOTE_MAX_PARCELS + 1 }, () => FLYER) }),
    (e: unknown) => e instanceof CourierTestQuoteError && e.fieldErrors.some((f) => f.field === "parcels")
  );
  assert.equal(calls.length, 0);
});

test("province names are matched loosely (KwaZulu Natal) and sent in Courier Guy's spelling", async () => {
  enableCourier();
  forbidDatabaseChanges();
  const calls = mockFetch(() => ({ status: 200, json: RATES }));
  await getTestQuote({ destination: { ...SANDTON, province: "kwazulu natal" }, parcels: [FLYER] });
  assert.equal((calls[0]!.body.delivery_address as { zone: string }).zone, "KwaZulu-Natal");
});

test("a rejected API key is reported as an authentication problem, never with the key, and never as HTTP 401", async () => {
  enableCourier();
  forbidDatabaseChanges();
  mockFetch(() => ({ status: 401, json: { message: `Invalid token ${API_KEY}` } }));
  await assert.rejects(getTestQuote({ destination: SANDTON, parcels: [FLYER] }), (error: unknown) => {
    assert.ok(error instanceof CourierTestQuoteError);
    assert.equal(error.kind, "AUTHENTICATION");
    assert.equal(error.statusCode, 502);
    assert.match(error.message, /rejected the API key \(HTTP 401\)/);
    assert.ok(!error.message.includes(API_KEY));
    return true;
  });
});

test("Courier Guy address errors include its own message", async () => {
  enableCourier();
  forbidDatabaseChanges();
  mockFetch(() => ({ status: 422, json: { message: "delivery_address.code is invalid" } }));
  await assert.rejects(getTestQuote({ destination: SANDTON, parcels: [FLYER] }), (error: unknown) => {
    assert.ok(error instanceof CourierTestQuoteError);
    assert.equal(error.kind, "ADDRESS");
    assert.equal(error.statusCode, 422);
    assert.match(error.message, /delivery_address\.code is invalid/);
    return true;
  });
});

test("downtime: network failure, 5xx and rate limiting are reported as Courier Guy being unavailable", async () => {
  enableCourier();
  forbidDatabaseChanges();
  for (const reply of ["network-error", { status: 503, text: "<html>Service Unavailable</html>" }, { status: 429, json: {} }] as const) {
    mockFetch(() => reply);
    await assert.rejects(getTestQuote({ destination: SANDTON, parcels: [FLYER] }), (error: unknown) => {
      assert.ok(error instanceof CourierTestQuoteError);
      assert.equal(error.kind, "UNAVAILABLE");
      assert.ok(!/<html/i.test(error.message));
      return true;
    });
    restores.pop()!(); // undo this fetch stub before the next one
  }
});

test("an unrecognised answer is reported as unreadable", async () => {
  enableCourier();
  forbidDatabaseChanges();
  mockFetch(() => ({ status: 200, json: { unexpected: true } }));
  await assert.rejects(getTestQuote({ destination: SANDTON, parcels: [FLYER] }), (e: unknown) => e instanceof CourierTestQuoteError && e.kind === "UNREADABLE");
});

test("quotes switched off or missing configuration: no call to Courier Guy", async () => {
  enableCourier({ enabled: false });
  forbidDatabaseChanges();
  const calls = mockFetch(() => ({ status: 200, json: RATES }));
  await assert.rejects(getTestQuote({ destination: SANDTON, parcels: [FLYER] }), (e: unknown) => e instanceof CourierTestQuoteError && e.kind === "NOT_CONNECTED" && e.statusCode === 503);
  restores.splice(0).reverse().forEach((r) => r());
  enableCourier({ apiKey: undefined });
  forbidDatabaseChanges();
  const calls2 = mockFetch(() => ({ status: 200, json: RATES }));
  await assert.rejects(getTestQuote({ destination: SANDTON, parcels: [FLYER] }), (e: unknown) => e instanceof CourierTestQuoteError && /API key/.test(e.message));
  assert.equal(calls.length + calls2.length, 0);
});

test("providerErrorMessage never passes on HTML, bearer tokens or the key, and is short", () => {
  enableCourier();
  assert.equal(providerErrorMessage("<!DOCTYPE html><html>oops</html>"), null);
  assert.equal(providerErrorMessage(""), null);
  assert.equal(providerErrorMessage(JSON.stringify({ error: { message: "Bad zone" } })), "Bad zone");
  assert.equal(providerErrorMessage(`Authorization: Bearer ${API_KEY} rejected`), "Authorization: Bearer [hidden] rejected");
  assert.equal(providerErrorMessage(`key ${API_KEY} rejected`), "key [hidden] rejected");
  assert.equal(providerErrorMessage("x".repeat(1000))!.length, 300);
});

test("the test quote tool only ever calls the rates endpoint", () => {
  const source = readFileSync(new URL("./courierGuy.service.ts", import.meta.url), "utf8");
  const start = source.indexOf("// --- Owner test quote (Milestone 206.5)");
  const end = source.indexOf("function parseDeclaredValue", start);
  const section = source.slice(start, end);
  assert.ok(start > 0 && end > start);
  assert.ok(!/fetch\(/.test(section), "the test quote section must not call fetch directly");
  assert.ok(!/\/shipments|\/pickup-points|bookCourierShipment|recordCourierEvent|prisma\./.test(section));
  assert.match(section, /postRates\(body\)/);
  const post = source.slice(source.indexOf("async function postRates"), source.indexOf("async function requestRates"));
  assert.equal((post.match(/fetch\(/g) ?? []).length, 1);
  assert.match(post, /\$\{courierGuyConfig\.baseUrl\}\/rates`/);
});

function fakeRes() {
  const res = { statusCode: 0, body: undefined as unknown, status(code: number) { res.statusCode = code; return res; }, json(payload: unknown) { res.body = payload; return res; } };
  return res;
}

async function callHandler(role: string, payload: unknown) {
  const req = { adminUser: { id: "admin-1", email: "owner@example.com", role }, body: payload, params: {}, query: {} } as unknown as Request;
  const res = fakeRes();
  let nextError: unknown;
  await courierTestQuoteHandler(req, res as unknown as Response, (error?: unknown) => {
    nextError = error;
  });
  return { res, nextError };
}

test("handler: staff are refused, admins get the quote, failures carry their kind", async () => {
  enableCourier();
  forbidDatabaseChanges();
  const calls = mockFetch(() => ({ status: 200, json: RATES }));

  const staff = await callHandler("STAFF", { destination: SANDTON, parcels: [FLYER] });
  assert.equal(staff.res.statusCode, 403);
  assert.equal(calls.length, 0);

  const admin = await callHandler("ADMIN", { destination: SANDTON, parcels: [FLYER] });
  assert.equal(admin.res.statusCode, 200);
  assert.equal((admin.res.body as { data: { options: unknown[] } }).data.options.length, 2);
  assert.equal(calls.length, 1);

  const invalid = await callHandler("ADMIN", { destination: {}, parcels: [] });
  assert.equal(invalid.res.statusCode, 400);
  const errors = (invalid.res.body as { errors: { field: string; message: string }[] }).errors;
  assert.deepEqual(errors[0], { field: "kind", message: "VALIDATION" });
  assert.ok(errors.some((e) => e.field === "destination.postalCode"));
});

test("handler: an unauthenticated request is refused", async () => {
  const req = { body: {}, params: {}, query: {} } as unknown as Request;
  const res = fakeRes();
  await courierTestQuoteHandler(req, res as unknown as Response, () => {});
  assert.equal(res.statusCode, 401);
});

// --- Milestone 206.6 -------------------------------------------------------------

const LIVE_STYLE_RATES = {
  message: "ok",
  charged_weight: 2.7,
  rates: [
    { rate: 128.86, rate_excluding_vat: 112.05, base_rate: { charge: 112.05, total_calculated_weight: 2.7, group_name: "Flyer" }, surcharges: [], service_level: { code: "LPF", name: "Local Priority Flyer" } },
    { rate: 154.34, rate_excluding_vat: 134.21, service_level: { code: "LSF", name: "Local Same Day Flyer" } },
    { rate: 1203.01, rate_excluding_vat: 1046.1, service_level: { code: "SDX", name: "Same Day Express" } },
  ],
};

test("206.6: the answer shows exactly which parcels were sent and Courier Guy's own breakdown per service", async () => {
  enableCourier();
  forbidDatabaseChanges();
  const calls = mockFetch(() => ({ status: 200, json: LIVE_STYLE_RATES }));
  const result = await getTestQuote({ destination: SANDTON, parcels: [{ weightKg: 1.8, lengthCm: 35, widthCm: 25, heightCm: 4 }, { weightKg: 0.9, lengthCm: 35, widthCm: 25, heightCm: 3 }] });

  // What the page shows as "sent" is exactly what went over the wire.
  assert.deepEqual(result.diagnostics.sentParcels, calls[0]!.body.parcels);
  assert.equal(result.diagnostics.sentParcels.length, 2);
  assert.deepEqual(result.diagnostics.providerSummary, { message: "ok", charged_weight: 2.7 });
  const lpf = result.diagnostics.services.find((s) => s.code === "LPF")!;
  assert.equal(lpf.name, "Local Priority Flyer");
  assert.equal(lpf.values["base_rate.total_calculated_weight"], 2.7);
  assert.equal(lpf.values["base_rate.group_name"], "Flyer");
  assert.equal(lpf.values.rate, 128.86);
  assert.ok(!JSON.stringify(result).includes(API_KEY));
});

test("206.6: LPF and ECO are the proposed preferred services; the preferred option skips services marked unavailable", async () => {
  enableCourier({ autoBookingServiceCodes: ["LPF", "ECO"] });
  forbidDatabaseChanges();
  mockFetch(() => ({ status: 200, json: LIVE_STYLE_RATES }));
  const gauteng = await getTestQuote({ destination: SANDTON, parcels: [FLYER] });
  assert.deepEqual(gauteng.preferredServiceCodes, ["LPF", "ECO"]);
  assert.deepEqual({ code: gauteng.preferredOption?.code, price: gauteng.preferredOption?.price }, { code: "LPF", price: 128.86 });

  restores.pop()!();
  mockFetch(() => ({ status: 200, json: { rates: [{ rate: 128.86, service_level: { code: "ECO", name: "Economy" } }, { rate: 215.62, service_level: { code: "PRI", name: "Priority" } }] } }));
  const national = await getTestQuote({ destination: CAPE_TOWN, parcels: [FLYER] });
  assert.deepEqual({ code: national.preferredOption?.code, price: national.preferredOption?.price }, { code: "ECO", price: 128.86 });

  // A stricter LPF limit makes LPF unavailable, so no preferred service is offered for Gauteng.
  restores.splice(0).reverse().forEach((r) => r());
  enableCourier({ autoBookingServiceCodes: ["LPF", "ECO"] });
  forbidDatabaseChanges({ serviceParcelLimits: [{ code: "LPF", maxWeightKg: 0.4 }] });
  mockFetch(() => ({ status: 200, json: LIVE_STYLE_RATES }));
  const limited = await getTestQuote({ destination: SANDTON, parcels: [FLYER] });
  assert.equal(limited.preferredOption, null);
});

test("206.6: the default automatic-booking services are LPF then ECO (LOF is no longer offered)", () => {
  const source = readFileSync(new URL("../config/env.ts", import.meta.url), "utf8");
  assert.match(source, /getEnv\("COURIER_GUY_AUTO_BOOKING_SERVICE_CODES", "LPF,ECO"\)/);
});

test("206.6: diagnostics are capped, shorten long text and never contain the key", () => {
  enableCourier();
  const big = { rates: [{ service_level: { code: "X", name: "Y" }, note: `token ${API_KEY} ${"z".repeat(500)}`, list: Array.from({ length: 50 }, (_, i) => i) }] };
  const d = buildTestQuoteDiagnostics(big, []);
  const values = d.services[0]!.values;
  assert.ok(String(values.note).length <= 120);
  assert.ok(!String(values.note).includes(API_KEY));
  assert.equal(values["list.length"], 50);
  assert.ok(Object.keys(values).length <= 80);
});

// --- Milestone 206.8: locker test quote ------------------------------------------------

test("206.8 locker test quote: sends delivery_pickup_point_id (and provider) instead of an address, like a locker order", async () => {
  enableCourier();
  forbidDatabaseChanges();
  const calls = mockFetch(() => ({ status: 200, json: RATES }));
  const result = await getTestQuote({ destinationType: "locker", pickupPoint: { id: "CG341", provider: "tcg-locker", name: "Sandton City Locker" }, parcels: [FLYER] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, "POST");
  assert.equal(calls[0]!.url, "https://courier.test/rates");
  assert.equal(calls[0]!.body.delivery_pickup_point_id, "CG341");
  assert.equal(calls[0]!.body.delivery_pickup_point_provider, "tcg-locker");
  assert.equal("delivery_address" in calls[0]!.body, false);
  assert.equal(result.deliveryAddress, null);
  assert.deepEqual(result.deliveryPickupPoint, { id: "CG341", provider: "tcg-locker", name: "Sandton City Locker" });
  assert.equal(result.options.length, 2);
});

test("206.8 locker test quote: needs a locker id from the search, never an address", async () => {
  enableCourier();
  forbidDatabaseChanges();
  const calls = mockFetch(() => ({ status: 200, json: RATES }));
  await assert.rejects(
    () => getTestQuote({ destinationType: "locker", pickupPoint: { id: "bad id <script>" }, parcels: [FLYER] }),
    (error: unknown) => error instanceof CourierTestQuoteError && error.kind === "VALIDATION" && error.fieldErrors.some((f) => f.field === "pickupPoint.id")
  );
  assert.equal(calls.length, 0);
  const noProvider = mockFetch(() => ({ status: 200, json: RATES }));
  await getTestQuote({ destinationType: "locker", pickupPoint: { id: "CG341" }, parcels: [FLYER] });
  assert.equal("delivery_pickup_point_provider" in noProvider[0]!.body, false);
});

test("206.9 locker test quote: proposes the Small compartment first and says its fit is not checked until limits are entered", async () => {
  enableCourier({ lockerServiceCodes: ["D2LS - ECO", "D2LM - ECO", "D2LL - ECO"] });
  forbidDatabaseChanges();
  mockFetch(() => ({
    status: 200,
    json: {
      rates: [
        { rate: 129.71, service_level: { code: "D2LM - ECO", name: "Door to Locker Medium" } },
        { rate: 97.01, service_level: { code: "D2LS - ECO", name: "Door to Locker Small" } },
      ],
    },
  }));
  const result = await getTestQuote({ destinationType: "locker", pickupPoint: { id: "CG1079", provider: "tcg-locker", name: "Erasmia Crossing" }, parcels: [FLYER] });
  assert.deepEqual(result.preferredServiceCodes, ["D2LS - ECO", "D2LM - ECO", "D2LL - ECO"]);
  assert.equal(result.preferredOption?.code, "D2LS - ECO");
  assert.equal(result.preferredOption?.price, 97.01);
  assert.equal(result.preferredOption?.fitChecked, false);
  assert.match(String(result.preferredOption?.note), /not entered/);
});
