// Milestone 206.13: daily courier limit, pilot release and holds. Every
// Prisma call is stubbed; nothing reaches the database or Courier Guy.
import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { courierGuyConfig } from "../config/courierGuy.js";
import { courierSpendToday, dailyLimitDecision, getAutomationReadiness, holdForStaff, isAutomaticBookingActive, setAutomaticBookingReleased, southAfricanDayStart } from "./courierAutomation.service.js";
import { CourierSettingsError } from "./courierSettings.service.js";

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

function switches(on: boolean) {
  for (const key of ["enabled", "bookingEnabled", "autoBookingEnabled"] as const) stub(courierGuyConfig, key, on);
}

const KNOWN = ["collected", "in-transit", "delivered"];

interface Evidence {
  booked?: boolean;
  waybill?: boolean;
  lookup?: boolean;
  receipts?: { rawStatus: string | null }[];
  settings?: Record<string, unknown> | null;
}

function fakeEvidence(e: Evidence) {
  stub(prisma.courierSettings, "findUnique", async () =>
    e.settings === null
      ? null
      : { id: "default", bookingCostLimit: null, dailyCourierSpendLimit: null, autoBookingReleasedAt: null, trackingEmailsEnabled: true, staffMayApproveDispatch: false, lockerParcelsPerShipment: 1, serviceParcelLimits: null, trackingSyncObserveOnly: true, defaultPackagingProfileId: null, updatedAt: new Date(), ...e.settings }
  );
  stub(prisma.courierEvent, "findFirst", async ({ where }: { where: { type: string | { in: string[] } } }) => {
    const type = typeof where.type === "string" ? where.type : where.type.in.join(",");
    if (type === "BOOKED") return e.booked ? { createdAt: new Date(), order: { orderNumber: "SG-2026-PILOT" } } : null;
    if (type.includes("WAYBILL")) return e.waybill ? { createdAt: new Date() } : null;
    if (type === "TRACKING_LOOKUP_OK") return e.lookup ? { createdAt: new Date() } : null;
    return null;
  });
  stub(prisma.courierWebhookReceipt, "findMany", async () => e.receipts ?? []);
  stub(prisma.shipping, "aggregate", async () => ({ _sum: { courierCost: null } }));
  stub(prisma.courierShipmentPart, "aggregate", async () => ({ _sum: { courierCost: null } }));
  stub(prisma.shipping, "findMany", async () => []);
  return stub(prisma.courierSettings, "upsert", async () => ({}));
}

const PROVEN: Evidence = {
  booked: true,
  waybill: true,
  lookup: true,
  receipts: [{ rawStatus: "In-Transit " }],
  settings: { bookingCostLimit: new Prisma.Decimal(150), dailyCourierSpendLimit: new Prisma.Decimal(600) },
};

test("the courier day starts at midnight South African time (UTC+2)", () => {
  assert.equal(southAfricanDayStart(new Date("2026-12-20T21:59:00Z")).toISOString(), "2026-12-19T22:00:00.000Z");
  assert.equal(southAfricanDayStart(new Date("2026-12-20T22:00:00Z")).toISOString(), "2026-12-20T22:00:00.000Z");
  assert.equal(southAfricanDayStart(new Date("2026-12-20T05:00:00Z")).toISOString(), "2026-12-19T22:00:00.000Z");
});

test("daily limit: automatic booking needs a limit and never passes it; a person confirms past it", () => {
  assert.equal(dailyLimitDecision(0, 100, null, false, true), "BLOCKED");
  assert.equal(dailyLimitDecision(200, 100, 300, false, true), "OK");
  assert.equal(dailyLimitDecision(200.01, 100, 300, false, true), "BLOCKED");
  assert.equal(dailyLimitDecision(250, 100, 300, false, false), "NEEDS_CONFIRMATION");
  assert.equal(dailyLimitDecision(250, 100, 300, true, false), "OK");
  assert.equal(dailyLimitDecision(9999, 100, null, false, false), "OK");
});

test("today's spending counts booked shipments, split parts and bookings still open (less their booked parts)", async () => {
  stub(prisma.shipping, "aggregate", async () => ({ _sum: { courierCost: new Prisma.Decimal(120) } }));
  stub(prisma.courierShipmentPart, "aggregate", async () => ({ _sum: { courierCost: new Prisma.Decimal(95) } }));
  const findMany = stub(prisma.shipping, "findMany", async () => [
    { courierEstimatedCost: new Prisma.Decimal(110), order: { courierShipmentParts: [] } },
    // A split order with one of two R95 shipments already booked (counted above).
    { courierEstimatedCost: new Prisma.Decimal(190), order: { courierShipmentParts: [{ courierCost: new Prisma.Decimal(95) }] } },
  ]);
  assert.equal(await courierSpendToday(new Date("2026-12-20T10:00:00Z"), "order-x"), 120 + 95 + 110 + 95);
  const where = findMany.mock.calls[0].arguments[0].where;
  assert.deepEqual(where.orderId, { not: "order-x" });
  // Unknown outcomes count too: the money may have been spent.
  assert.ok(where.OR.some((c: Record<string, unknown>) => c.bookingOutcomeUncertain === true));
});

test("automatic booking is active only with every switch, the release and both limits", () => {
  const ready = { autoBookingReleasedAt: new Date(), bookingCostLimit: 150, dailyCourierSpendLimit: 600 };
  switches(true);
  assert.equal(isAutomaticBookingActive(ready), true);
  assert.equal(isAutomaticBookingActive({ ...ready, autoBookingReleasedAt: null }), false);
  assert.equal(isAutomaticBookingActive({ ...ready, bookingCostLimit: null }), false);
  assert.equal(isAutomaticBookingActive({ ...ready, dailyCourierSpendLimit: null }), false);
  while (restores.length) restores.pop()!();
  switches(false);
  assert.equal(isAutomaticBookingActive(ready), false);
});

test("release is refused until the pilot shipment proved booking, waybill, tracking lookup and a recognised tracking message", async () => {
  switches(true);
  const upsert = fakeEvidence({ ...PROVEN, receipts: [{ rawStatus: "parcel-scanned-somewhere" }] });
  await assert.rejects(
    setAutomaticBookingReleased(true, "admin-1", KNOWN),
    (error: unknown) => error instanceof CourierSettingsError && error.statusCode === 409 && /Tracking messages arrived/.test(error.message)
  );
  assert.equal(upsert.mock.callCount(), 0);
});

test("release is refused without both limits, and before any pilot evidence lists everything missing", async () => {
  switches(true);
  fakeEvidence({ settings: null });
  const readiness = await getAutomationReadiness(KNOWN);
  assert.equal(readiness.canRelease, false);
  assert.equal(readiness.released, false);
  assert.deepEqual(
    readiness.checks.filter((c) => c.requiredForRelease && !c.ok).map((c) => c.key),
    ["booking", "waybill", "tracking_lookup", "webhook", "order_limit", "daily_limit"]
  );
  await assert.rejects(setAutomaticBookingReleased(true, "admin-1", KNOWN), /Per-order courier limit set; Daily courier limit set/);
});

test("with the pilot proven and both limits set, release is recorded; pausing is always allowed", async () => {
  switches(true);
  const upsert = fakeEvidence(PROVEN);
  const before = await getAutomationReadiness(KNOWN);
  assert.equal(before.canRelease, true);
  await setAutomaticBookingReleased(true, "admin-1", KNOWN);
  const data = upsert.mock.calls[0].arguments[0].update;
  assert.ok(data.autoBookingReleasedAt instanceof Date);
  assert.equal(data.autoBookingReleasedByAdminUserId, "admin-1");

  await setAutomaticBookingReleased(false, "admin-1", KNOWN);
  assert.equal(upsert.mock.calls[1].arguments[0].update.autoBookingReleasedAt, null);
  await assert.rejects(setAutomaticBookingReleased("yes", "admin-1", KNOWN), CourierSettingsError);
});

test("a hold stores the reason on the order (Exceptions list) and records an event", async () => {
  const update = stub(prisma.shipping, "update", async () => ({}));
  const events: string[] = [];
  stub(prisma.courierEvent, "create", async ({ data }: { data: { type: string } }) => {
    events.push(data.type);
    return data;
  });
  await holdForStaff("order-1", "SG-2026-TEST", "Quote above the per-order limit.");
  assert.equal(update.mock.calls[0].arguments[0].data.autoBookingHeldReason, "Quote above the per-order limit.");
  assert.ok(update.mock.calls[0].arguments[0].data.autoBookingHeldAt instanceof Date);
  assert.deepEqual(events, ["AUTO_BOOKING_HELD"]);
});
