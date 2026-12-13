// Milestone 206.8: owner courier checks. fetch and Prisma are replaced
// with fakes; nothing reaches Courier Guy or the database. Every Courier
// Guy call made by these checks must be a GET (never a booking).
import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { courierGuyConfig } from "../config/courierGuy.js";
import { prisma } from "../config/prisma.js";
import {
  CourierCheckError,
  checkPickupPoints,
  checkTracking,
  checkWaybill,
  parsePickupPointQuery,
  previewCheckoutLockers,
  previewLockerSelection,
  readTrackingResponse,
  recordWebhookReceipt,
} from "./courierChecks.service.js";

const restores: (() => void)[] = [];
afterEach(() => {
  while (restores.length) restores.pop()!();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function stub<T extends object, K extends keyof T>(obj: T, key: K, impl: any) {
  const original = obj[key];
  obj[key] = (typeof impl === "function" ? mock.fn(impl) : impl) as T[K];
  restores.push(() => {
    obj[key] = original;
  });
}

const API_KEY = "test-key-not-real-1234567890";

function enable(overrides: Record<string, unknown> = {}) {
  for (const [k, v] of Object.entries({ enabled: true, apiKey: API_KEY, baseUrl: "https://courier.test", lockerPickerEnabled: false, ...overrides })) {
    stub(courierGuyConfig, k as keyof typeof courierGuyConfig, v);
  }
}

type Reply = { status: number; json?: unknown; body?: Buffer; contentType?: string } | "network-error";

function mockFetch(respond: (url: string) => Reply) {
  const calls: { url: string; method: string; auth: string }[] = [];
  stub(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({ url: String(url), method: String(init.method), auth: (init.headers as Record<string, string>).Authorization ?? "" });
    const reply = respond(String(url));
    if (reply === "network-error") throw new TypeError("fetch failed");
    const buf = reply.body ?? Buffer.from(JSON.stringify(reply.json ?? {}));
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? (reply.contentType ?? "application/json") : null) },
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      json: async () => JSON.parse(buf.toString("utf8")),
    };
  });
  return calls;
}

const LOCKERS = {
  pickup_points: [
    { id: "CG341", provider: "tcg-locker", name: "Sandton City Locker", address: { street_address: "83 Rivonia Road", local_area: "Sandhurst", city: "Sandton", code: "2196" }, lat: -26.1, lng: 28.05, note: `contains ${API_KEY}` },
    { id: "CG342", provider: "tcg-locker", name: "Rosebank Locker", address: "50 Bath Ave, Rosebank" },
  ],
};

test("locker search: one GET /pickup-points with search and type=locker; lockers mapped; raw fields shown without the API key", async () => {
  enable();
  const calls = mockFetch(() => ({ status: 200, json: LOCKERS }));
  const result = await checkPickupPoints({ search: "Sandton", type: "locker" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, "GET");
  assert.equal(calls[0]!.url, "https://courier.test/pickup-points?search=Sandton&type=locker");
  assert.equal(calls[0]!.auth, `Bearer ${API_KEY}`);
  assert.equal(result.ok, true);
  assert.equal(result.returnedCount, 2);
  assert.equal(result.readableCount, 2);
  assert.deepEqual(result.lockers[0], { id: "CG341", provider: "tcg-locker", name: "Sandton City Locker", address: "83 Rivonia Road, Sandhurst, Sandton, 2196" });
  assert.equal(result.firstEntryValues["address.city"], "Sandton");
  assert.doesNotMatch(JSON.stringify(result), new RegExp(API_KEY));
  assert.deepEqual(result.topLevelFields, ["pickup_points"]);
});

test("locker search: lists the first 20 but counts every readable point, so hidden points are not called unreadable", async () => {
  enable();
  const points = Array.from({ length: 46 }, (_, i) => ({ pickup_point_id: `CG${i + 1}`, pickup_point_provider: "tcg-locker", name: `Locker ${i + 1}` }));
  points.push({ pickup_point_provider: "tcg-locker", name: "No id here" } as never);
  mockFetch(() => ({ status: 200, json: { pickup_points: points, count: points.length } }));
  const result = await checkPickupPoints({ search: "Sandton", type: "locker" });
  assert.equal(result.returnedCount, 47);
  assert.equal(result.readableCount, 46);
  assert.equal(result.lockers.length, 20);
  assert.equal(result.lockers[19]!.id, "CG20");
});

test("locker search: works while the checkout locker picker is still off; 'all' leaves out the type filter", async () => {
  enable({ lockerPickerEnabled: false });
  const calls = mockFetch(() => ({ status: 200, json: { pickup_points: [] } }));
  const result = await checkPickupPoints({ search: "0183", type: "all" });
  assert.equal(calls[0]!.url, "https://courier.test/pickup-points?search=0183");
  assert.equal(result.ok, true);
  assert.equal(result.returnedCount, 0);
});

test("locker search: Courier Guy errors are reported, not thrown; input is checked first", async () => {
  enable();
  mockFetch(() => ({ status: 404, json: { message: "Not found" } }));
  const result = await checkPickupPoints({ search: "Sandton" });
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
  assert.match(String(result.message), /HTTP 404.*Not found/);
  assert.throws(() => parsePickupPointQuery({ search: "a" }), CourierCheckError);
});

test("checks refuse to run when Courier Guy is off or has no key, and call nothing", async () => {
  enable({ enabled: false });
  const calls = mockFetch(() => ({ status: 200, json: {} }));
  await assert.rejects(() => checkPickupPoints({ search: "Sandton" }), /COURIER_GUY_ENABLED/);
  enable({ apiKey: "" });
  await assert.rejects(() => checkTracking("TCG123"), /API key/);
  assert.equal(calls.length, 0);
});

test("waybill: GET /shipments/label?id= returns the PDF; a refusal is reported with the HTTP status", async () => {
  enable();
  const pdf = Buffer.from("%PDF-1.4 test");
  let calls = mockFetch(() => ({ status: 200, body: pdf, contentType: "application/pdf" }));
  const ok = await checkWaybill("123456");
  assert.equal(calls[0]!.url, "https://courier.test/shipments/label?id=123456");
  assert.equal(calls[0]!.method, "GET");
  assert.equal(ok.ok && ok.waybill.kind, "pdf");

  calls = mockFetch(() => ({ status: 200, json: { url: "https://labels.courier.test/abc.pdf" } }));
  const link = await checkWaybill("123456");
  assert.deepEqual(link.ok && link.waybill, { kind: "url", url: "https://labels.courier.test/abc.pdf" });

  mockFetch(() => ({ status: 404, json: { message: "shipment not found" } }));
  const missing = await checkWaybill("999");
  assert.equal(missing.ok, false);
  assert.equal(!missing.ok && missing.status, 404);
  await assert.rejects(() => checkWaybill("12 34; drop"), CourierCheckError);
});

test("tracking: tries tracking_reference, then waybill; reads status and events", async () => {
  enable();
  const calls = mockFetch((url) =>
    url.includes("tracking_reference=")
      ? { status: 404, json: { message: "unknown parameter" } }
      : { status: 200, json: { shipments: [{ status: "in-transit", tracking_events: [{ date: "2026-12-14T09:00:00Z", status: "collected", location: "Pretoria" }] }] } }
  );
  const result = await checkTracking("tcg123456");
  assert.deepEqual(
    calls.map((c) => c.url),
    ["https://courier.test/tracking/shipments?tracking_reference=TCG123456", "https://courier.test/tracking/shipments?waybill=TCG123456"]
  );
  assert.ok(calls.every((c) => c.method === "GET"));
  assert.equal(result.ok, true);
  assert.equal(result.status, "in-transit");
  assert.deepEqual(result.events[0], { date: "2026-12-14T09:00:00Z", status: "collected", location: "Pretoria", message: null });
});

test("tracking: an authentication refusal stops at once (no second try)", async () => {
  enable();
  const calls = mockFetch(() => ({ status: 401, json: { message: "Unauthorized" } }));
  const result = await checkTracking("TCG123");
  assert.equal(calls.length, 1);
  assert.equal(result.ok, false);
  assert.match(String(result.message), /HTTP 401/);
});

test("tracking response reader copes with a flat shape", () => {
  const read = readTrackingResponse({ status: "delivered", events: [{ timestamp: "x", event: "delivered", description: "Signed by J" }] });
  assert.equal(read.status, "delivered");
  assert.deepEqual(read.events[0], { date: "x", status: "delivered", location: null, message: "Signed by J" });
});

test("webhook receipt: references cleaned and capped; a database failure never throws", async () => {
  const rows: Record<string, unknown>[] = [];
  stub(prisma.courierWebhookReceipt, "create", async ({ data }: { data: Record<string, unknown> }) => {
    rows.push(data);
    return data;
  });
  await recordWebhookReceipt({ outcome: "OBSERVED", observeOnly: true, rawStatus: " delivered ", references: ["TCG1", "TCG1", "<b>x</b>", "A", "B", "C", "D"], orderNumber: null, payloadShape: "status,tracking_reference" });
  assert.equal(rows[0]!.rawStatus, "delivered");
  assert.equal(rows[0]!.references, "TCG1, bxb, A, B, C");
  stub(prisma.courierWebhookReceipt, "create", async () => {
    throw new Error("db down");
  });
  await recordWebhookReceipt({ outcome: "OBSERVED", observeOnly: true, rawStatus: null, references: [], orderNumber: null, payloadShape: "" });
});

test("the checks module never creates a shipment: no POST and no /shipments booking call in its source", () => {
  const source = readFileSync(new URL("./courierChecks.service.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /method:\s*"POST"/);
  assert.doesNotMatch(source, /\/shipments["`]/);
});

// --- Milestone 206.9: checkout locker picker preview -------------------------------------

test("206.9 checkout preview: checkout's own search (lockers only), with the customer picker still off", async () => {
  enable({ lockerPickerEnabled: false });
  const calls = mockFetch(() => ({ status: 200, json: { pickup_points: [{ pickup_point_id: "CG10", pickup_point_provider: "tcg-locker", name: "Woodmead Retail Park", address: { street_address: "1 Waterval Crescent South", local_area: "Sandton", code: "2191" }, status: "online" }] } }));
  const result = await previewCheckoutLockers("Sandton");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, "GET");
  assert.equal(calls[0]!.url, "https://courier.test/pickup-points?search=Sandton&type=locker");
  assert.equal(result.lockers[0]!.id, "CG10");
  assert.equal(result.lockers[0]!.provider, "tcg-locker");
});

test("206.9 checkout preview: Courier Guy failures are reported without HTTP 401", async () => {
  enable();
  mockFetch(() => ({ status: 401, json: {} }));
  await assert.rejects(previewCheckoutLockers("Sandton"), (error: unknown) => error instanceof CourierCheckError && error.statusCode !== 401);
});

test("206.9 locker choice preview: a signed locker from the search shows exactly the Order columns checkout would save", async () => {
  enable({ lockerPickerEnabled: false });
  mockFetch(() => ({ status: 200, json: { pickup_points: [{ pickup_point_id: "CG10", pickup_point_provider: "tcg-locker", name: "Woodmead Retail Park", address: { street_address: "1 Waterval Crescent South", local_area: "Sandton", code: "2191" }, status: "online" }] } }));
  const [locker] = (await previewCheckoutLockers("Sandton")).lockers;
  assert.match(String(locker!.token), /^\d+\.[a-f0-9]{64}$/);
  const ok = previewLockerSelection({ ...locker });
  assert.equal(ok.valid, true);
  assert.equal(ok.choiceCheck, "ok");
  assert.deepEqual(ok.wouldSave, {
    lockerPickupPointId: "CG10",
    lockerPickupPointProvider: "tcg-locker",
    lockerPickupPointName: "Woodmead Retail Park",
    lockerPickupPointAddress: locker!.address,
  });
  // The signature never ends up in the saved fields.
  assert.doesNotMatch(JSON.stringify(ok.wouldSave), /token|[a-f0-9]{64}/);
});

test("206.9 locker choice preview: an edited, unsigned or malformed locker is refused, as checkout would", async () => {
  enable({ lockerPickerEnabled: false });
  mockFetch(() => ({ status: 200, json: { pickup_points: [{ pickup_point_id: "CG10", pickup_point_provider: "tcg-locker", name: "Woodmead Retail Park", status: "online" }] } }));
  const [locker] = (await previewCheckoutLockers("Sandton")).lockers;
  const edited = previewLockerSelection({ ...locker, id: "CG11" });
  assert.equal(edited.valid, false);
  assert.equal(edited.choiceCheck, "invalid");
  assert.equal(edited.wouldSave, null);
  const unsigned = previewLockerSelection({ id: "CG10", name: "Woodmead Retail Park", provider: "tcg-locker" });
  assert.equal(unsigned.choiceCheck, "missing");
  assert.match(unsigned.errors.join(" "), /from the locker search/);
  const bad = previewLockerSelection({ id: "CG 10 <x>", name: "X" });
  assert.equal(bad.valid, false);
  assert.match(bad.errors.join(" "), /choose a Courier Guy locker/);
  assert.equal(previewLockerSelection(undefined).valid, false);
});
