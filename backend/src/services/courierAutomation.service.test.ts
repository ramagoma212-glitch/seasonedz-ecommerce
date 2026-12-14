// Milestone 206.13 and 206.15: daily courier limit, the automatic production
// pilot, pause and resume, tracking release and holds. Every Prisma call is
// stubbed; nothing reaches the database, Courier Guy or an inbox.
import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { courierGuyConfig } from "../config/courierGuy.js";
import {
  automaticBookingAllowedFor,
  automationAlerts,
  automationStage,
  claimPilot,
  courierSpendToday,
  dailyLimitDecision,
  getAutomationReadiness,
  holdForStaff,
  isAutomaticBookingActive,
  pauseAutomaticBooking,
  resumeAutomaticBooking,
  setAutomaticBookingPaused,
  southAfricanDayStart,
  verifyPilotAfterWaybill,
  verifyTrackingMessage,
} from "./courierAutomation.service.js";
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

// A settings row the tests change as the service writes to it.
function fakeSettings(initial: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id: "default",
    bookingCostLimit: new Prisma.Decimal(200),
    dailyCourierSpendLimit: new Prisma.Decimal(2000),
    autoBookingReleasedAt: null,
    autoPilotAuthorisedAt: new Date("2026-12-15T08:00:00Z"),
    autoPilotOrderId: null,
    autoBookingPausedAt: null,
    autoBookingPausedReason: null,
    trackingReleasedAt: null,
    trackingEmailsEnabled: true,
    staffMayApproveDispatch: false,
    lockerParcelsPerShipment: 1,
    serviceParcelLimits: null,
    trackingSyncObserveOnly: true,
    defaultPackagingProfileId: null,
    updatedAt: new Date(),
    ...initial,
  };
  stub(prisma.courierSettings, "findUnique", async () => ({ ...row }));
  // Applies the update only when every plain condition in `where` holds.
  const updateMany = stub(prisma.courierSettings, "updateMany", async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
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
  const events: { type: string; message: string; orderId: string }[] = [];
  stub(prisma.courierEvent, "create", async ({ data }: { data: { type: string; message: string; orderId: string } }) => {
    events.push(data);
    return data;
  });
  const alerts: { headline: string; detail: string; orderNumber: string | null }[] = [];
  stub(automationAlerts, "send", async (headline: string, detail: string, orderNumber: string | null) => {
    alerts.push({ headline, detail, orderNumber });
  });
  return { row, updateMany, events, alerts };
}

function noSpend() {
  stub(prisma.shipping, "aggregate", async () => ({ _sum: { courierCost: null } }));
  stub(prisma.courierShipmentPart, "aggregate", async () => ({ _sum: { courierCost: null } }));
  stub(prisma.shipping, "findMany", async () => []);
}

// Events of the pilot order (BOOKED, waybill) for the evidence checks.
function pilotEvents(types: string[]) {
  const at = (i: number) => new Date(Date.UTC(2026, 11, 20, 10, i));
  const rows = types.map((type, i) => ({ type, message: type, createdAt: at(i) }));
  stub(prisma.courierEvent, "findFirst", async ({ where }: { where: { type: string | { in: string[] }; createdAt?: { gte: Date } } }) => {
    const wanted = typeof where.type === "string" ? [where.type] : where.type.in;
    return rows.find((r) => wanted.includes(r.type) && (!where.createdAt || r.createdAt >= where.createdAt.gte)) ?? null;
  });
  stub(prisma.courierEvent, "findMany", async () => rows);
}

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

test("automatic booking is on with the switches, both limits and either the release or the authorised pilot, never while paused", () => {
  const base = { autoBookingReleasedAt: null, autoPilotAuthorisedAt: new Date(), autoPilotOrderId: null, autoBookingPausedAt: null, bookingCostLimit: 200, dailyCourierSpendLimit: 2000 };
  switches(true);
  assert.equal(isAutomaticBookingActive(base), true);
  assert.equal(isAutomaticBookingActive({ ...base, autoPilotAuthorisedAt: null }), false);
  assert.equal(isAutomaticBookingActive({ ...base, autoPilotAuthorisedAt: null, autoBookingReleasedAt: new Date() }), true);
  assert.equal(isAutomaticBookingActive({ ...base, autoBookingPausedAt: new Date() }), false);
  assert.equal(isAutomaticBookingActive({ ...base, bookingCostLimit: null }), false);
  assert.equal(isAutomaticBookingActive({ ...base, dailyCourierSpendLimit: null }), false);
  // Before the release only the claimed pilot order may book itself.
  assert.equal(automaticBookingAllowedFor({ ...base, autoPilotOrderId: "order-1" }, "order-1"), true);
  assert.equal(automaticBookingAllowedFor({ ...base, autoPilotOrderId: "order-1" }, "order-2"), false);
  assert.equal(automaticBookingAllowedFor({ ...base, autoPilotOrderId: null }, "order-2"), false);
  assert.equal(automaticBookingAllowedFor({ ...base, autoBookingReleasedAt: new Date() }, "order-2"), true);
  while (restores.length) restores.pop()!();
  switches(false);
  assert.equal(isAutomaticBookingActive({ ...base, autoBookingReleasedAt: new Date() }), false);
});

test("206.15 the pilot is claimed once: the first order gets it, the next order does not, and the admin is told", async () => {
  const db = fakeSettings();
  assert.equal(await claimPilot("order-1", "SG-1"), true);
  assert.equal(db.row.autoPilotOrderId, "order-1");
  assert.equal(await claimPilot("order-2", "SG-2"), false);
  // The same order again (packed a second time) is still the pilot.
  assert.equal(await claimPilot("order-1", "SG-1"), true);
  assert.deepEqual(db.events.map((e) => e.type), ["AUTO_PILOT_STARTED"]);
  assert.equal(db.alerts.length, 1);
});

test("206.15 the pilot is never claimed while paused, released or not authorised", async () => {
  for (const initial of [{ autoBookingPausedAt: new Date() }, { autoBookingReleasedAt: new Date() }, { autoPilotAuthorisedAt: null }]) {
    const db = fakeSettings(initial);
    assert.equal(await claimPilot("order-1", "SG-1"), false);
    assert.equal(db.row.autoPilotOrderId, null);
    while (restores.length) restores.pop()!();
  }
});

test("206.15 the pilot's verified waybill releases automatic booking for every order and tells the admin", async () => {
  const db = fakeSettings({ autoPilotOrderId: "order-1" });
  pilotEvents(["BOOKED", "WAYBILL_READY"]);
  await verifyPilotAfterWaybill("order-1", "SG-1", true, "");
  assert.ok(db.row.autoBookingReleasedAt instanceof Date);
  assert.equal(db.row.autoBookingReleasedByAdminUserId, null);
  assert.deepEqual(db.events.map((e) => e.type), ["AUTO_BOOKING_RELEASED"]);
  assert.match(db.alerts[0]!.headline, /now on/);
  // A second waybill check changes nothing.
  await verifyPilotAfterWaybill("order-1", "SG-1", true, "");
  assert.equal(db.events.length, 1);
});

test("206.15 a waybill for another order, or without a booking, never releases", async () => {
  const db = fakeSettings({ autoPilotOrderId: "order-1" });
  pilotEvents(["WAYBILL_READY"]);
  await verifyPilotAfterWaybill("order-2", "SG-2", true, "");
  await verifyPilotAfterWaybill("order-1", "SG-1", true, "");
  assert.equal(db.row.autoBookingReleasedAt, null);
  assert.equal(db.events.length, 0);
});

test("206.15 a missing pilot waybill pauses automatic booking and emails the admin", async () => {
  const db = fakeSettings({ autoPilotOrderId: "order-1" });
  pilotEvents(["BOOKED"]);
  await verifyPilotAfterWaybill("order-1", "SG-1", false, "Courier Guy waybill request failed (404).");
  assert.ok(db.row.autoBookingPausedAt instanceof Date);
  assert.match(String(db.row.autoBookingPausedReason), /waybill could not be retrieved/);
  assert.equal(db.row.autoBookingReleasedAt, null);
  assert.deepEqual(db.events.map((e) => e.type), ["AUTO_BOOKING_PAUSED"]);
  assert.match(db.alerts[0]!.headline, /paused/);
  // Already paused: the first reason is kept, no second email.
  await pauseAutomaticBooking("something else");
  assert.match(String(db.row.autoBookingPausedReason), /waybill/);
  assert.equal(db.alerts.length, 1);
});

test("206.15 resume: a verified pilot is released; a pilot that never booked is cleared for the next order", async () => {
  let db = fakeSettings({ autoPilotOrderId: "order-1", autoBookingPausedAt: new Date(), autoBookingPausedReason: "x" });
  pilotEvents(["BOOKED", "WAYBILL_DOWNLOADED"]);
  stub(prisma.order, "findUnique", async () => ({ orderNumber: "SG-1" }));
  await resumeAutomaticBooking("admin-1");
  assert.equal(db.row.autoBookingPausedAt, null);
  assert.ok(db.row.autoBookingReleasedAt instanceof Date);

  while (restores.length) restores.pop()!();
  db = fakeSettings({ autoPilotOrderId: "order-1", autoBookingPausedAt: new Date(), autoBookingPausedReason: "refused" });
  pilotEvents([]);
  await resumeAutomaticBooking("admin-1");
  assert.equal(db.row.autoBookingPausedAt, null);
  assert.equal(db.row.autoPilotOrderId, null);
  assert.equal(db.row.autoBookingReleasedAt, null);
});

test("206.15 the admin Pause button pauses without emailing; Resume clears it; anything else is refused", async () => {
  const db = fakeSettings({ autoBookingReleasedAt: new Date() });
  await setAutomaticBookingPaused(true, "admin-1");
  assert.ok(db.row.autoBookingPausedAt instanceof Date);
  assert.equal(db.row.autoBookingPausedReason, "Paused by an administrator.");
  assert.equal(db.alerts.length, 0);
  await setAutomaticBookingPaused(false, "admin-1");
  assert.equal(db.row.autoBookingPausedAt, null);
  await assert.rejects(setAutomaticBookingPaused("yes", "admin-1"), CourierSettingsError);
});

function fakeOrder(booked: boolean) {
  stub(prisma.order, "findUnique", async () => ({ id: "order-1", shipping: { courierShipmentId: booked ? "777" : null }, courierShipmentParts: [] }));
}

test("206.15 a genuine, matched, recognised tracking message for a booked order switches tracking on, once", async () => {
  const db = fakeSettings();
  fakeOrder(true);
  assert.equal(await verifyTrackingMessage("SG-1", " Collected ", KNOWN), "RELEASED");
  assert.equal(db.row.trackingSyncObserveOnly, false);
  assert.ok(db.row.trackingReleasedAt instanceof Date);
  assert.deepEqual(db.events.map((e) => e.type), ["TRACKING_RELEASED"]);
  assert.match(db.alerts[0]!.headline, /Tracking updates are now on/);
  assert.equal(await verifyTrackingMessage("SG-1", "delivered", KNOWN), "NONE");
});

test("206.15 tracking stays observe only for unmatched messages, unbooked orders and an unauthorised pilot", async () => {
  let db = fakeSettings();
  fakeOrder(true);
  assert.equal(await verifyTrackingMessage(null, "collected", KNOWN), "NONE");
  while (restores.length) restores.pop()!();
  db = fakeSettings();
  fakeOrder(false);
  assert.equal(await verifyTrackingMessage("SG-1", "collected", KNOWN), "NONE");
  while (restores.length) restores.pop()!();
  db = fakeSettings({ autoPilotAuthorisedAt: null });
  fakeOrder(true);
  assert.equal(await verifyTrackingMessage("SG-1", "collected", KNOWN), "NONE");
  assert.equal(db.row.trackingSyncObserveOnly, true);
  assert.equal(db.alerts.length, 0);
});

test("206.15 an unrecognised status for a booked order keeps observe only, records it and tells the admin", async () => {
  const db = fakeSettings();
  fakeOrder(true);
  assert.equal(await verifyTrackingMessage("SG-1", "parcel-scanned-somewhere", KNOWN), "NOT_RECOGNISED");
  assert.equal(db.row.trackingSyncObserveOnly, true);
  assert.deepEqual(db.events.map((e) => e.type), ["TRACKING_NOT_VERIFIED"]);
  assert.match(db.alerts[0]!.detail, /parcel-scanned-somewhere/);
});

test("206.15 Courier Settings shows the stage and the pilot checklist", async () => {
  switches(true);
  fakeSettings({ autoPilotOrderId: "order-1" });
  noSpend();
  pilotEvents(["AUTO_PILOT_STARTED", "BOOKED", "COLLECTION_ARRANGED"]);
  stub(prisma.order, "findUnique", async () => ({ orderNumber: "SG-1" }));
  stub(prisma.courierWebhookReceipt, "findMany", async () => []);
  const status = await getAutomationReadiness(KNOWN);
  assert.equal(status.stage, "PILOT_RUNNING");
  assert.equal(status.pilotOrderNumber, "SG-1");
  const ok = Object.fromEntries(status.checks.map((c) => [c.key, c.ok]));
  assert.deepEqual(ok, { switches: true, limits: true, pilot_authorised: true, booking: true, collection: true, waybill: false, tracking_lookup: false, webhook: false });
});

test("206.15 stage: off without the switches or limits, paused wins, then pilot waiting, running and released", () => {
  const base = { autoBookingReleasedAt: null, autoPilotAuthorisedAt: new Date(), autoPilotOrderId: null, autoBookingPausedAt: null, bookingCostLimit: 200, dailyCourierSpendLimit: 2000 } as never;
  switches(true);
  const stage = (extra: Record<string, unknown>) => automationStage({ ...(base as object), ...extra } as never);
  assert.equal(stage({}), "PILOT_WAITING");
  assert.equal(stage({ autoPilotOrderId: "order-1" }), "PILOT_RUNNING");
  assert.equal(stage({ autoBookingReleasedAt: new Date() }), "RELEASED");
  assert.equal(stage({ autoBookingPausedAt: new Date(), autoBookingReleasedAt: new Date() }), "PAUSED");
  assert.equal(stage({ bookingCostLimit: null }), "OFF");
  assert.equal(stage({ autoPilotAuthorisedAt: null }), "OFF");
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
