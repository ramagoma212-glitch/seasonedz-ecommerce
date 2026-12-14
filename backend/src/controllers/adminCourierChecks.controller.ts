// Milestone 206.8: owner courier checks (ADMIN role only). Read-only
// Courier Guy lookups plus the tracking observe-only switch. Courier Guy
// failures never use HTTP 401 (the admin pages treat 401 as signed out).

import type { NextFunction, Request, Response } from "express";
import { sendError, sendSuccess } from "../utils/apiResponse.js";
import {
  CourierCheckError,
  checkPickupPoints,
  checkTracking,
  checkWaybill,
  listWebhookReceipts,
  previewCheckoutLockers,
  previewLockerSelection,
} from "../services/courierChecks.service.js";
import { getCourierIntegrationStatus } from "../services/courierFulfilment.service.js";
import { CourierSettingsError, getCourierSettings, setTrackingSyncObserveOnly } from "../services/courierSettings.service.js";
import { KNOWN_STATUS_STAGE, findOrderNumberForTrackingReferences } from "../services/courierStatusSync.service.js";
import { getAutomationReadiness, setAutomaticBookingPaused } from "../services/courierAutomation.service.js";
import { prisma } from "../config/prisma.js";
import { recordCourierEvent, type CourierEventActor } from "../services/courierSettings.service.js";

function adminOnly(work: (req: Request, res: Response, adminUserId: string) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.adminUser) {
        sendError(res, { message: "Authentication required.", statusCode: 401 });
        return;
      }
      if (req.adminUser.role !== "ADMIN") {
        sendError(res, { message: "Only an admin can run courier checks.", statusCode: 403 });
        return;
      }
      await work(req, res, req.adminUser.id);
    } catch (error) {
      if (error instanceof CourierCheckError || error instanceof CourierSettingsError) {
        sendError(res, { message: error.message, statusCode: error.statusCode });
        return;
      }
      next(error);
    }
  };
}

const query = (req: Request) => req.query as Record<string, unknown>;

export const courierChecksOverviewHandler = adminOnly(async (_req, res) => {
  const [status, settings, receipts] = await Promise.all([getCourierIntegrationStatus(), getCourierSettings(), listWebhookReceipts(20)]);
  // Milestone 206.11: the status words the sync understands, so observe-only
  // receipts can show whether each one would be recognised once applied.
  sendSuccess(res, { message: "Courier checks", data: { status, trackingSyncObserveOnly: settings.trackingSyncObserveOnly, receipts, knownStatuses: Object.keys(KNOWN_STATUS_STAGE) } });
});

export const courierCheckPickupPointsHandler = adminOnly(async (req, res, adminUserId) => {
  const result = await checkPickupPoints(query(req));
  console.info(`[courier-guy] locker check by admin=${adminUserId}: HTTP ${result.status ?? "none"}, ${result.returnedCount} returned`);
  sendSuccess(res, { message: "Locker search checked. Nothing was booked or saved.", data: result });
});

export const courierCheckWaybillHandler = adminOnly(async (req, res, adminUserId) => {
  const result = await checkWaybill(query(req).shipmentId);
  console.info(`[courier-guy] waybill check by admin=${adminUserId}: HTTP ${result.status ?? "none"}, ${result.ok ? result.waybill.kind : "failed"}`);
  if (!result.ok) {
    sendError(res, {
      message: result.message,
      statusCode: result.status === null || result.status >= 500 ? 502 : 422,
      errors: [
        { field: "providerStatus", message: String(result.status ?? "none") },
        { field: "contentType", message: result.contentType || "none" },
      ],
    });
    return;
  }
  if (result.waybill.kind === "url") {
    sendSuccess(res, { message: "Waybill link retrieved", data: { url: result.waybill.url } });
    return;
  }
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", 'inline; filename="waybill-check.pdf"');
  res.setHeader("Cache-Control", "no-store");
  res.send(result.waybill.data);
});

export const courierCheckTrackingHandler = adminOnly(async (req, res, adminUserId) => {
  const reference = query(req).reference;
  const result = await checkTracking(reference);
  console.info(`[courier-guy] tracking check by admin=${adminUserId}: ${result.attempts.map((a) => a.status ?? "none").join("/")}`);
  // Milestone 206.13: a lookup that works for a booked order is pilot
  // evidence (Courier Settings, Automatic booking).
  if (result.ok) {
    const actor = { adminUserId, email: req.adminUser!.email, role: req.adminUser!.role as CourierEventActor["role"] };
    await recordTrackingLookup(String(reference ?? "").trim().toUpperCase(), result.status, actor).catch(() => {});
  }
  sendSuccess(res, { message: "Tracking lookup checked. Nothing was changed.", data: result });
});

// Milestone 206.9: checkout's own locker search, with the picker still off.
export const courierCheckoutLockersPreviewHandler = adminOnly(async (req, res, adminUserId) => {
  const result = await previewCheckoutLockers(query(req).q);
  console.info(`[courier-guy] checkout locker preview by admin=${adminUserId}: ${result.lockers.length} shown`);
  sendSuccess(res, { message: "Checkout locker search previewed. Nothing was saved.", data: result });
});

// What an order would store for the chosen locker. No order is created.
export const courierLockerSelectionPreviewHandler = adminOnly(async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  sendSuccess(res, { message: "Locker choice checked. No order was created.", data: previewLockerSelection(body.lockerPickupPoint) });
});

export const courierTrackingModeHandler = adminOnly(async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const settings = await setTrackingSyncObserveOnly(body.observeOnly, String(req.adminUser!.id));
  sendSuccess(res, {
    message: settings.trackingSyncObserveOnly ? "Tracking messages are now only logged." : "Tracking messages will now update orders.",
    data: { trackingSyncObserveOnly: settings.trackingSyncObserveOnly },
  });
});

async function recordTrackingLookup(reference: string, status: string | null, actor: CourierEventActor): Promise<void> {
  const orderNumber = await findOrderNumberForTrackingReferences([reference]);
  if (!orderNumber) return;
  const order = await prisma.order.findUnique({ where: { orderNumber }, select: { id: true } });
  if (!order) return;
  await recordCourierEvent({
    orderId: order.id,
    type: "TRACKING_LOOKUP_OK",
    source: "ADMIN",
    message: `Tracking lookup answered by Courier Guy${status ? `: status "${status.slice(0, 60)}"` : ""}. Nothing was changed.`,
    actor,
  });
}

// Milestone 206.15: the emergency Pause button, and Resume. Releasing is
// automatic once the pilot booking and its waybill are verified.
export const courierAutomationReleaseHandler = adminOnly(async (req, res, adminUserId) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  await setAutomaticBookingPaused(body.paused, adminUserId);
  const automation = await getAutomationReadiness(Object.keys(KNOWN_STATUS_STAGE));
  sendSuccess(res, {
    message: automation.paused
      ? "Automatic booking paused. Nothing books itself until you press Resume; bookings can still be approved on each order."
      : automation.released
        ? "Automatic booking resumed. Packed orders book themselves within your limits."
        : "Automatic booking resumed. The next eligible packed order books itself as the pilot.",
    data: { automation },
  });
});
