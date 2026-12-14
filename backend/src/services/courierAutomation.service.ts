// Milestone 206.13 and 206.15: the controls around automatic courier booking.
//
//   - Daily spending limit: the most the store spends on courier bookings
//     in one South African calendar day. Counts shipments booked today,
//     bookings still in progress, and bookings whose outcome is unknown
//     (money may have been spent), so a retry or a second booking can
//     never slip past it.
//   - Production pilot (206.15): once the owner has authorised it, the first
//     eligible paid order books itself. Every other order waits (held, with
//     the reason, in the Exceptions list) until that booking and its waybill
//     are verified; automatic booking is then released on its own and the
//     waiting orders book themselves.
//   - Pause: an admin, or the system when a verification fails, pauses
//     automatic booking. Nothing books itself until it is resumed. The
//     administrator is emailed whenever the system pauses or releases it.
//   - Tracking release (206.15): tracking stays observe only until a genuine,
//     authenticated tracking message matches a booked order and uses a
//     status word this site recognises; then it switches to applying
//     updates on its own.
//   - Holds: when automatic booking leaves a packed order for a person, the
//     reason is stored on the order so it shows in the Exceptions list.
//
// This file never calls Courier Guy.

import type { Prisma } from "@prisma/client";
import { courierGuyConfig } from "../config/courierGuy.js";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { isRunningTestFiles } from "../config/testDbGuard.js";
import { COURIER_SETTINGS_ID, CourierSettingsError, getCourierSettings, recordCourierEvent, type CourierSettingsOutput } from "./courierSettings.service.js";
import { renderAdminCourierAutomationEmail } from "./email/emailTemplates.js";
import * as notificationEngine from "./notificationEngine.service.js";

// South Africa has no daylight saving: always UTC+2.
const SA_OFFSET_MS = 2 * 60 * 60 * 1000;

export function southAfricanDayStart(now: Date = new Date()): Date {
  const local = new Date(now.getTime() + SA_OFFSET_MS);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - SA_OFFSET_MS);
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (d: Prisma.Decimal | null | undefined) => (d ? d.toNumber() : 0);

// What today's courier bookings have cost or may have cost. `excludeOrderId`
// leaves out one order's own booking in progress (used before it claims).
export async function courierSpendToday(now: Date = new Date(), excludeOrderId?: string): Promise<number> {
  const start = southAfricanDayStart(now);
  const [singles, parts, open] = await Promise.all([
    // Orders booked today as one shipment (split orders are counted per part).
    prisma.shipping.aggregate({ _sum: { courierCost: true }, where: { courierBookedAt: { gte: start }, order: { courierShipmentParts: { none: {} } } } }),
    prisma.courierShipmentPart.aggregate({ _sum: { courierCost: true }, where: { status: "BOOKED", bookedAt: { gte: start } } }),
    // Bookings in progress, or tried today with an unknown outcome.
    prisma.shipping.findMany({
      where: {
        courierBookedAt: null,
        ...(excludeOrderId ? { orderId: { not: excludeOrderId } } : {}),
        OR: [{ bookingInFlightAt: { not: null } }, { bookingOutcomeUncertain: true, courierBookingAttemptedAt: { gte: start } }],
      },
      select: { courierEstimatedCost: true, order: { select: { courierShipmentParts: { where: { status: "BOOKED" }, select: { courierCost: true } } } } },
    }),
  ]);
  // An open split order's estimate covers its whole order; its parts that
  // are already booked were counted above.
  const openTotal = open.reduce((sum, s) => {
    const bookedParts = s.order.courierShipmentParts.reduce((acc, p) => acc + num(p.courierCost), 0);
    return sum + Math.max(0, num(s.courierEstimatedCost) - bookedParts);
  }, 0);
  return round2(num(singles._sum.courierCost) + num(parts._sum.courierCost) + openTotal);
}

export type SpendDecision = "OK" | "NEEDS_CONFIRMATION" | "BLOCKED";

// Automatic booking never runs without a daily limit and never goes over
// it. A person booking over it confirms the higher spend first.
export function dailyLimitDecision(spentToday: number, cost: number, limit: number | null, confirmed: boolean, automatic: boolean): SpendDecision {
  const over = limit !== null && round2(spentToday + cost) > limit;
  if (automatic) return limit === null || over ? "BLOCKED" : "OK";
  return over && !confirmed ? "NEEDS_CONFIRMATION" : "OK";
}

// --- Is automatic booking on? ---------------------------------------------------------

type AutomationSettings = Pick<
  CourierSettingsOutput,
  "autoBookingReleasedAt" | "bookingCostLimit" | "dailyCourierSpendLimit" | "autoPilotAuthorisedAt" | "autoPilotOrderId" | "autoBookingPausedAt"
>;

const isDate = (value: unknown): value is Date => value instanceof Date;

function switchesOn(): boolean {
  return courierGuyConfig.enabled && courierGuyConfig.bookingEnabled && courierGuyConfig.autoBookingEnabled;
}

// True when packed orders book themselves (released), or the authorised
// pilot is still to run or running. Never while paused or without limits.
export function isAutomaticBookingActive(settings: Partial<AutomationSettings> & Pick<AutomationSettings, "autoBookingReleasedAt" | "bookingCostLimit" | "dailyCourierSpendLimit">): boolean {
  return (
    switchesOn() &&
    typeof settings.bookingCostLimit === "number" &&
    typeof settings.dailyCourierSpendLimit === "number" &&
    !isDate(settings.autoBookingPausedAt) &&
    (isDate(settings.autoBookingReleasedAt) || isDate(settings.autoPilotAuthorisedAt))
  );
}

// Whether this one order may be booked without a person right now: after
// the release any eligible order, before it only the claimed pilot order.
export function automaticBookingAllowedFor(settings: Partial<AutomationSettings> & Pick<AutomationSettings, "autoBookingReleasedAt" | "bookingCostLimit" | "dailyCourierSpendLimit">, orderId: string): boolean {
  if (!isAutomaticBookingActive(settings)) return false;
  return isDate(settings.autoBookingReleasedAt) || settings.autoPilotOrderId === orderId;
}

// --- Holds (shown in the Exceptions list) -------------------------------------------

// Holds that clear themselves: these orders are booked automatically as soon
// as the pilot passes or automatic booking is resumed.
export const PILOT_WAIT_HOLD = "Waiting for the first automatic booking to be verified";
export const PAUSED_HOLD = "Automatic booking is paused";
export const SELF_CLEARING_HOLDS = [PILOT_WAIT_HOLD, PAUSED_HOLD];

export async function holdForStaff(orderId: string, orderNumber: string, message: string): Promise<void> {
  console.warn(`[courier-guy] automatic booking left order=${orderNumber} for staff: ${message}`);
  try {
    await prisma.shipping.update({ where: { orderId }, data: { autoBookingHeldReason: message.slice(0, 500), autoBookingHeldAt: new Date() } });
  } catch {
    // The event below still records it.
  }
  await recordCourierEvent({ orderId, type: "AUTO_BOOKING_HELD", source: "SYSTEM", message });
}

// --- Administrator alerts ------------------------------------------------------------

// Booking tests run these paths with stubbed databases; the real email is
// switched off while test files run (tests replace `send` to see alerts).
export const automationAlerts: { send: (headline: string, detail: string, orderNumber: string | null, dedupeKey: string) => Promise<void> } = {
  send: async (headline, detail, orderNumber, dedupeKey) => {
    if (isRunningTestFiles()) return;
    try {
      await notificationEngine.enqueueAndSendNow({
        eventType: "ADMIN_COURIER_AUTOMATION",
        templateName: "admin-courier-automation",
        recipientEmail: env.adminNotificationEmail,
        orderNumber: orderNumber ?? undefined,
        dedupeKey: `ADMIN_COURIER_AUTOMATION:${dedupeKey}`,
        rendered: renderAdminCourierAutomationEmail({ headline, detail, orderNumber }),
      });
    } catch (error) {
      console.warn(`[courier-guy] could not email the administrator: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  },
};

// Waiting orders are booked by courierGuy.service.ts (which imports this
// file), so it registers the sweep here instead of this file importing it.
export const automationSweep: { run: () => Promise<void> } = { run: async () => {} };

function startSweep(): void {
  if (isRunningTestFiles()) return;
  void automationSweep.run().catch((error) => {
    console.warn(`[courier-guy] booking waiting orders failed: ${error instanceof Error ? error.message : "unknown error"}`);
  });
}

// --- The production pilot ------------------------------------------------------------

// Claims the pilot for this order, once. True when this order is (or already
// was) the pilot; false when another order got there first.
export async function claimPilot(orderId: string, orderNumber: string): Promise<boolean> {
  const claim = await prisma.courierSettings.updateMany({
    where: { id: COURIER_SETTINGS_ID, autoPilotOrderId: null, autoBookingReleasedAt: null, autoBookingPausedAt: null, autoPilotAuthorisedAt: { not: null } },
    data: { autoPilotOrderId: orderId },
  });
  if (claim.count === 1) {
    await recordCourierEvent({
      orderId,
      type: "AUTO_PILOT_STARTED",
      source: "SYSTEM",
      message: "This is the first automatic courier booking (the production pilot). Other orders wait until its booking and waybill are verified.",
    });
    await automationAlerts.send("The first automatic courier booking has started", "This order is the production pilot. Other packed orders wait until its booking and waybill are verified, then book themselves.", orderNumber, `pilot-started:${orderId}`);
    return true;
  }
  return (await getCourierSettings()).autoPilotOrderId === orderId;
}

async function pilotEvidence(orderId: string): Promise<{ booked: boolean; waybill: boolean }> {
  const booked = await prisma.courierEvent.findFirst({ where: { orderId, type: "BOOKED" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
  if (!booked) return { booked: false, waybill: false };
  const waybill = await prisma.courierEvent.findFirst({
    where: { orderId, type: { in: ["WAYBILL_READY", "WAYBILL_DOWNLOADED"] }, createdAt: { gte: booked.createdAt } },
    select: { createdAt: true },
  });
  return { booked: true, waybill: Boolean(waybill) };
}

// Releases automatic booking for every eligible order, once, and books the
// orders that were waiting for it.
async function release(orderId: string | null, orderNumber: string | null, adminUserId: string | null): Promise<boolean> {
  const done = await prisma.courierSettings.updateMany({
    where: { id: COURIER_SETTINGS_ID, autoBookingReleasedAt: null },
    data: { autoBookingReleasedAt: new Date(), autoBookingReleasedByAdminUserId: adminUserId },
  });
  if (done.count !== 1) return false;
  const message = "The first automatic booking and its waybill were verified, so automatic booking is now on for every eligible order within the limits.";
  if (orderId) await recordCourierEvent({ orderId, type: "AUTO_BOOKING_RELEASED", source: "SYSTEM", message });
  console.info(`[courier-guy] automatic booking released after pilot order=${orderNumber ?? "unknown"}`);
  await automationAlerts.send("Automatic courier booking is now on", `${message} Orders that were waiting are being booked now.`, orderNumber, `released:${orderId ?? "manual"}`);
  startSweep();
  return true;
}

// Called after the waybill check of an automatic booking. For the pilot
// order: a ready waybill releases automatic booking; a missing one pauses
// it and tells the administrator.
export async function verifyPilotAfterWaybill(orderId: string, orderNumber: string, waybillReady: boolean, detail: string): Promise<void> {
  const settings = await getCourierSettings();
  if (isDate(settings.autoBookingReleasedAt) || settings.autoPilotOrderId !== orderId) return;
  if (waybillReady) {
    if (isDate(settings.autoBookingPausedAt)) return;
    const evidence = await pilotEvidence(orderId);
    if (evidence.booked && evidence.waybill) await release(orderId, orderNumber, null);
    return;
  }
  await pauseAutomaticBooking(`The first automatic booking's waybill could not be retrieved from Courier Guy (${detail}). Print it from the order or the Courier Guy portal, then press Resume.`, { orderId, orderNumber });
}

// --- Pause and resume ------------------------------------------------------------------

export async function pauseAutomaticBooking(reason: string, context: { orderId?: string; orderNumber?: string; adminUserId?: string } = {}): Promise<void> {
  const paused = await prisma.courierSettings.updateMany({
    where: { id: COURIER_SETTINGS_ID, autoBookingPausedAt: null },
    data: { autoBookingPausedAt: new Date(), autoBookingPausedReason: reason.slice(0, 500), ...(context.adminUserId ? { updatedByAdminUserId: context.adminUserId } : {}) },
  });
  if (paused.count !== 1) return;
  console.warn(`[courier-guy] automatic booking paused${context.adminUserId ? ` by admin=${context.adminUserId}` : ""}: ${reason}`);
  if (context.orderId) await recordCourierEvent({ orderId: context.orderId, type: "AUTO_BOOKING_PAUSED", source: context.adminUserId ? "ADMIN" : "SYSTEM", message: `Automatic booking paused: ${reason}` });
  if (!context.adminUserId) {
    await automationAlerts.send("Automatic courier booking was paused", reason, context.orderNumber ?? null, `paused:${Date.now()}`);
  }
}

// Resuming before the release: if the pilot booking and its waybill are
// verified, automatic booking is released; otherwise the pilot is cleared
// and the next eligible order becomes the pilot.
export async function resumeAutomaticBooking(adminUserId: string): Promise<void> {
  await prisma.courierSettings.updateMany({
    where: { id: COURIER_SETTINGS_ID },
    data: { autoBookingPausedAt: null, autoBookingPausedReason: null, updatedByAdminUserId: adminUserId },
  });
  console.info(`[courier-guy] automatic booking resumed by admin=${adminUserId}`);
  const settings = await getCourierSettings();
  if (!isDate(settings.autoBookingReleasedAt) && settings.autoPilotOrderId) {
    const evidence = await pilotEvidence(settings.autoPilotOrderId);
    if (evidence.booked && evidence.waybill) {
      const order = await prisma.order.findUnique({ where: { id: settings.autoPilotOrderId }, select: { orderNumber: true } });
      await release(settings.autoPilotOrderId, order?.orderNumber ?? null, null);
      return;
    }
    if (!evidence.booked) {
      // The pilot never booked (refused, or recorded by hand while paused):
      // the next eligible order becomes the pilot.
      await prisma.courierSettings.updateMany({ where: { id: COURIER_SETTINGS_ID, autoPilotOrderId: settings.autoPilotOrderId }, data: { autoPilotOrderId: null } });
    }
  }
  startSweep();
}

export async function setAutomaticBookingPaused(raw: unknown, adminUserId: string): Promise<void> {
  if (typeof raw !== "boolean") throw new CourierSettingsError("Choose whether automatic booking is paused or resumed.");
  if (raw) await pauseAutomaticBooking("Paused by an administrator.", { adminUserId });
  else await resumeAutomaticBooking(adminUserId);
}

// --- Tracking release ----------------------------------------------------------------

export type TrackingVerification = "RELEASED" | "NOT_RECOGNISED" | "NONE";

// Called for every authenticated tracking message while tracking is observe
// only. Switches tracking on when the message matched an order that has a
// booked shipment and used a recognised status word. An unrecognised word
// for a booked order keeps observe only and tells the administrator.
export async function verifyTrackingMessage(orderNumber: string | null, rawStatus: string | null, knownStatuses: readonly string[]): Promise<TrackingVerification> {
  if (!orderNumber) return "NONE";
  const settings = await getCourierSettings();
  if (!settings.trackingSyncObserveOnly || !isDate(settings.autoPilotAuthorisedAt)) return "NONE";
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    select: { id: true, shipping: { select: { courierShipmentId: true } }, courierShipmentParts: { where: { status: "BOOKED" }, select: { id: true } } },
  });
  const booked = Boolean(order && (order.shipping?.courierShipmentId || (order.courierShipmentParts ?? []).length > 0));
  if (!order || !booked) return "NONE";

  const known = new Set(knownStatuses.map((s) => s.trim().toLowerCase()));
  const status = rawStatus ? rawStatus.trim().toLowerCase() : "";
  if (!status || !known.has(status)) {
    const shown = rawStatus ? rawStatus.trim().slice(0, 60) : "no status";
    await recordCourierEvent({ orderId: order.id, type: "TRACKING_NOT_VERIFIED", source: "COURIER", message: `A tracking message arrived for this order with the status "${shown}", which this site does not recognise. Tracking stays observe only (nothing applied).` });
    await automationAlerts.send(
      "A tracking message could not be interpreted",
      `Courier Guy sent the status "${shown}", which this site does not recognise. Tracking updates stay off (observe only) and nothing was changed on the order. Check Courier checks, Tracking messages.`,
      orderNumber,
      `tracking-unrecognised:${status || "none"}`
    );
    return "NOT_RECOGNISED";
  }

  const released = await prisma.courierSettings.updateMany({
    where: { id: COURIER_SETTINGS_ID, trackingSyncObserveOnly: true },
    data: { trackingSyncObserveOnly: false, trackingReleasedAt: new Date() },
  });
  if (released.count !== 1) return "NONE";
  const message = `A genuine tracking message ("${rawStatus!.trim().slice(0, 60)}") was authenticated, matched this order and recognised, so tracking updates are now applied to orders and customers get tracking emails.`;
  await recordCourierEvent({ orderId: order.id, type: "TRACKING_RELEASED", source: "SYSTEM", message });
  console.info(`[courier-status-sync] tracking released after a verified message for order=${orderNumber}`);
  await automationAlerts.send("Tracking updates are now on", message, orderNumber, "tracking-released");
  return "RELEASED";
}

// --- Status for Courier Settings -------------------------------------------------------

export type AutomationStage = "OFF" | "PAUSED" | "PILOT_WAITING" | "PILOT_RUNNING" | "RELEASED";

export interface AutomationCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface AutomationReadiness {
  stage: AutomationStage;
  active: boolean;
  released: boolean;
  releasedAt: Date | null;
  paused: boolean;
  pausedAt: Date | null;
  pausedReason: string | null;
  pilotAuthorised: boolean;
  pilotOrderNumber: string | null;
  spentToday: number;
  bookingCostLimit: number | null;
  dailyCourierSpendLimit: number | null;
  trackingSyncObserveOnly: boolean;
  trackingReleasedAt: Date | null;
  checks: AutomationCheck[];
}

export function automationStage(settings: CourierSettingsOutput): AutomationStage {
  if (isDate(settings.autoBookingPausedAt)) return "PAUSED";
  if (!isAutomaticBookingActive(settings)) return "OFF";
  if (isDate(settings.autoBookingReleasedAt)) return "RELEASED";
  return settings.autoPilotOrderId ? "PILOT_RUNNING" : "PILOT_WAITING";
}

export async function getAutomationReadiness(knownStatuses: readonly string[], now: Date = new Date()): Promise<AutomationReadiness> {
  const settings = await getCourierSettings();
  const known = new Set(knownStatuses.map((s) => s.trim().toLowerCase()));
  const pilotId = settings.autoPilotOrderId;
  const [pilotOrder, pilotEvents, lookup, receipts, spentToday] = await Promise.all([
    pilotId ? prisma.order.findUnique({ where: { id: pilotId }, select: { orderNumber: true } }) : Promise.resolve(null),
    pilotId ? prisma.courierEvent.findMany({ where: { orderId: pilotId }, orderBy: { createdAt: "asc" }, select: { type: true, message: true, createdAt: true } }) : Promise.resolve([]),
    prisma.courierEvent.findFirst({ where: { type: "TRACKING_LOOKUP_OK" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    prisma.courierWebhookReceipt.findMany({ where: { orderNumber: { not: null } }, orderBy: { receivedAt: "desc" }, take: 200, select: { rawStatus: true } }),
    courierSpendToday(now),
  ]);
  const has = (type: string) => pilotEvents.find((e) => e.type === type) ?? null;
  const booked = has("BOOKED");
  const waybill = pilotEvents.find((e) => (e.type === "WAYBILL_READY" || e.type === "WAYBILL_DOWNLOADED") && booked && e.createdAt >= booked.createdAt) ?? null;
  const collection = has("COLLECTION_ARRANGED");
  const matched = receipts.length;
  const recognised = receipts.filter((r) => r.rawStatus && known.has(r.rawStatus.trim().toLowerCase())).length;
  const released = isDate(settings.autoBookingReleasedAt);
  const pilotNumber = pilotOrder?.orderNumber ?? null;
  const limitsSet = settings.bookingCostLimit !== null && settings.dailyCourierSpendLimit !== null;

  const checks: AutomationCheck[] = [
    {
      key: "switches",
      label: "Render: booking and automatic booking switched on",
      ok: switchesOn(),
      detail: switchesOn() ? "COURIER_GUY_BOOKING_ENABLED and COURIER_GUY_AUTO_BOOKING_ENABLED are true." : "Set COURIER_GUY_BOOKING_ENABLED and COURIER_GUY_AUTO_BOOKING_ENABLED to true in Render.",
    },
    {
      key: "limits",
      label: "Per-order and daily courier limits set",
      ok: limitsSet,
      detail: limitsSet ? `R${settings.bookingCostLimit!.toFixed(2)} per order, R${settings.dailyCourierSpendLimit!.toFixed(2)} per day (R${spentToday.toFixed(2)} used today).` : "Set both in Booking rules below.",
    },
    {
      key: "pilot_authorised",
      label: "Owner authorised the automatic production pilot",
      ok: isDate(settings.autoPilotAuthorisedAt) || released,
      detail: isDate(settings.autoPilotAuthorisedAt) ? "The first eligible paid order books itself as the pilot." : "Not authorised: bookings are approved by a person.",
    },
    {
      key: "booking",
      label: "First automatic booking",
      ok: released || Boolean(booked),
      detail: booked ? `Order ${pilotNumber} was booked automatically.` : released ? "Done." : pilotNumber ? `Order ${pilotNumber} is the pilot; its booking has not completed.` : "Waiting for the first eligible paid order to be packed.",
    },
    {
      key: "collection",
      label: "Collection from the dispatch address arranged with the booking",
      ok: released || Boolean(collection),
      detail: collection ? collection.message : released ? "Done." : "Shown once the pilot is booked.",
    },
    {
      key: "waybill",
      label: "Its waybill was retrieved",
      ok: released || Boolean(waybill),
      detail: waybill ? "Courier Guy returned the waybill." : released ? "Done." : "Checked automatically right after the booking.",
    },
    {
      key: "tracking_lookup",
      label: "A tracking lookup worked",
      ok: Boolean(lookup),
      detail: lookup ? "Courier Guy answered a tracking lookup for a booked order." : "Tried automatically after the first booking. Not needed for booking.",
    },
    {
      key: "webhook",
      label: "Genuine tracking messages authenticated, matched and recognised",
      ok: !settings.trackingSyncObserveOnly,
      detail: !settings.trackingSyncObserveOnly
        ? `Tracking updates are on${settings.trackingReleasedAt ? ` (since ${settings.trackingReleasedAt.toISOString().slice(0, 16).replace("T", " ")} UTC)` : ""}.`
        : matched === 0
          ? "Observe only until the first tracking message for a booked order arrives."
          : `Observe only: ${matched} matched message(s), ${recognised} with a recognised status word.`,
    },
  ];
  return {
    stage: automationStage(settings),
    active: isAutomaticBookingActive(settings),
    released,
    releasedAt: settings.autoBookingReleasedAt,
    paused: isDate(settings.autoBookingPausedAt),
    pausedAt: settings.autoBookingPausedAt,
    pausedReason: settings.autoBookingPausedReason,
    pilotAuthorised: isDate(settings.autoPilotAuthorisedAt),
    pilotOrderNumber: pilotNumber,
    spentToday,
    bookingCostLimit: settings.bookingCostLimit,
    dailyCourierSpendLimit: settings.dailyCourierSpendLimit,
    trackingSyncObserveOnly: settings.trackingSyncObserveOnly,
    trackingReleasedAt: settings.trackingReleasedAt,
    checks,
  };
}
