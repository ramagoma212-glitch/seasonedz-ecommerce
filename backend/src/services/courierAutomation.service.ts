// Milestone 206.13: the controls around automatic courier booking.
//
//   - Daily spending limit: the most the store spends on courier bookings
//     in one South African calendar day. Counts shipments booked today,
//     bookings still in progress, and bookings whose outcome is unknown
//     (money may have been spent), so a retry or a second booking can
//     never slip past it.
//   - Pilot gate: automatic booking stays off until an admin releases it,
//     and releasing is refused until the first real shipment proved the
//     booking, its waybill, a tracking lookup and a matched tracking
//     message with a recognised status word.
//   - Holds: when automatic booking leaves a packed order for a person, the
//     reason is stored on the order so it shows in the Exceptions list.
//
// This file never calls Courier Guy.

import type { Prisma } from "@prisma/client";
import { courierGuyConfig } from "../config/courierGuy.js";
import { prisma } from "../config/prisma.js";
import { COURIER_SETTINGS_ID, CourierSettingsError, getCourierSettings, recordCourierEvent, type CourierSettingsOutput } from "./courierSettings.service.js";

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

// True only when every switch and limit allows automatic booking.
export function isAutomaticBookingActive(settings: Pick<CourierSettingsOutput, "autoBookingReleasedAt" | "bookingCostLimit" | "dailyCourierSpendLimit">): boolean {
  return (
    courierGuyConfig.enabled &&
    courierGuyConfig.bookingEnabled &&
    courierGuyConfig.autoBookingEnabled &&
    settings.autoBookingReleasedAt instanceof Date &&
    typeof settings.bookingCostLimit === "number" &&
    typeof settings.dailyCourierSpendLimit === "number"
  );
}

// --- Holds (shown in the Exceptions list) -------------------------------------------

export async function holdForStaff(orderId: string, orderNumber: string, message: string): Promise<void> {
  console.warn(`[courier-guy] automatic booking left order=${orderNumber} for staff: ${message}`);
  try {
    await prisma.shipping.update({ where: { orderId }, data: { autoBookingHeldReason: message.slice(0, 500), autoBookingHeldAt: new Date() } });
  } catch {
    // The event below still records it.
  }
  await recordCourierEvent({ orderId, type: "AUTO_BOOKING_HELD", source: "SYSTEM", message });
}

// --- Pilot readiness and release ------------------------------------------------------

export interface AutomationCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
  // Needed before automatic booking can be released.
  requiredForRelease: boolean;
}

export interface AutomationReadiness {
  active: boolean;
  released: boolean;
  releasedAt: Date | null;
  canRelease: boolean;
  spentToday: number;
  bookingCostLimit: number | null;
  dailyCourierSpendLimit: number | null;
  trackingSyncObserveOnly: boolean;
  checks: AutomationCheck[];
}

const KNOWN = (knownStatuses: readonly string[]) => new Set(knownStatuses.map((s) => s.trim().toLowerCase()));

export async function getAutomationReadiness(knownStatuses: readonly string[], now: Date = new Date()): Promise<AutomationReadiness> {
  const settings = await getCourierSettings();
  const known = KNOWN(knownStatuses);
  const [booked, waybill, lookup, receipts, spentToday] = await Promise.all([
    prisma.courierEvent.findFirst({ where: { type: "BOOKED" }, orderBy: { createdAt: "asc" }, select: { createdAt: true, order: { select: { orderNumber: true } } } }),
    prisma.courierEvent.findFirst({ where: { type: { in: ["WAYBILL_READY", "WAYBILL_DOWNLOADED"] } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    prisma.courierEvent.findFirst({ where: { type: "TRACKING_LOOKUP_OK" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    prisma.courierWebhookReceipt.findMany({ where: { orderNumber: { not: null } }, orderBy: { receivedAt: "desc" }, take: 200, select: { rawStatus: true } }),
    courierSpendToday(now),
  ]);
  const matched = receipts.length;
  const recognised = receipts.filter((r) => r.rawStatus && known.has(r.rawStatus.trim().toLowerCase())).length;

  const checks: AutomationCheck[] = [
    {
      key: "booking",
      label: "A real shipment was booked through Admin",
      ok: Boolean(booked),
      detail: booked ? `First booking ${booked.order.orderNumber}.` : "Book the pilot shipment through Admin (approve and book).",
      requiredForRelease: true,
    },
    {
      key: "waybill",
      label: "Its waybill was retrieved",
      ok: Boolean(waybill),
      detail: waybill ? "A waybill came back from Courier Guy." : "Print the pilot shipment's waybill from Admin.",
      requiredForRelease: true,
    },
    {
      key: "tracking_lookup",
      label: "A tracking lookup worked",
      ok: Boolean(lookup),
      detail: lookup ? "Courier Guy answered a tracking lookup for a booked order." : "On the order page, use Look up tracking once Courier Guy has the parcel.",
      requiredForRelease: true,
    },
    {
      key: "webhook",
      label: "Tracking messages arrived, matched an order and used known status words",
      ok: recognised > 0,
      detail: matched === 0 ? "No tracking message has matched an order yet." : `${matched} matched message(s), ${recognised} with a recognised status word.`,
      requiredForRelease: true,
    },
    {
      key: "order_limit",
      label: "Per-order courier limit set",
      ok: settings.bookingCostLimit !== null,
      detail: settings.bookingCostLimit !== null ? `R${settings.bookingCostLimit.toFixed(2)} per order.` : "Set it in Booking rules below.",
      requiredForRelease: true,
    },
    {
      key: "daily_limit",
      label: "Daily courier limit set",
      ok: settings.dailyCourierSpendLimit !== null,
      detail: settings.dailyCourierSpendLimit !== null ? `R${settings.dailyCourierSpendLimit.toFixed(2)} per day, R${spentToday.toFixed(2)} used today.` : "Set it in Booking rules below.",
      requiredForRelease: true,
    },
    {
      key: "booking_switch",
      label: "Render: COURIER_GUY_BOOKING_ENABLED is true",
      ok: courierGuyConfig.enabled && courierGuyConfig.bookingEnabled,
      detail: "Needed for any booking, manual or automatic.",
      requiredForRelease: false,
    },
    {
      key: "auto_switch",
      label: "Render: COURIER_GUY_AUTO_BOOKING_ENABLED is true",
      ok: courierGuyConfig.autoBookingEnabled,
      detail: "Needed for automatic booking. Releasing here without it changes nothing.",
      requiredForRelease: false,
    },
  ];
  const canRelease = checks.filter((c) => c.requiredForRelease).every((c) => c.ok);
  return {
    active: isAutomaticBookingActive(settings),
    released: settings.autoBookingReleasedAt instanceof Date,
    releasedAt: settings.autoBookingReleasedAt,
    canRelease,
    spentToday,
    bookingCostLimit: settings.bookingCostLimit,
    dailyCourierSpendLimit: settings.dailyCourierSpendLimit,
    trackingSyncObserveOnly: settings.trackingSyncObserveOnly,
    checks,
  };
}

// Release refuses until the pilot is proven and both limits are set. Pausing
// is always allowed and takes effect for the next packed order.
export async function setAutomaticBookingReleased(raw: unknown, adminUserId: string, knownStatuses: readonly string[]): Promise<AutomationReadiness> {
  if (typeof raw !== "boolean") throw new CourierSettingsError("Choose whether automatic booking is released or paused.");
  if (raw) {
    const readiness = await getAutomationReadiness(knownStatuses);
    const missing = readiness.checks.filter((c) => c.requiredForRelease && !c.ok).map((c) => c.label);
    if (missing.length) throw new CourierSettingsError(`Automatic booking can't be released yet. Still needed: ${missing.join("; ")}.`, 409);
  }
  const data = { autoBookingReleasedAt: raw ? new Date() : null, autoBookingReleasedByAdminUserId: raw ? adminUserId : null, updatedByAdminUserId: adminUserId };
  await prisma.courierSettings.upsert({ where: { id: COURIER_SETTINGS_ID }, create: { id: COURIER_SETTINGS_ID, ...data }, update: data });
  console.info(`[courier-guy] automatic booking ${raw ? "released" : "paused"} by admin=${adminUserId}`);
  return getAutomationReadiness(knownStatuses);
}

