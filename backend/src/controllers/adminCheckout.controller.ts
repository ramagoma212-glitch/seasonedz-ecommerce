// Milestone 207: Admin checkout lifecycle endpoints. Reading is open to
// every signed-in admin; anything that changes settings or decides about
// money needs the ADMIN role (enforced in adminCheckout.routes.ts).
import type { NextFunction, Request, Response } from "express";
import { PaymentExceptionStatus } from "@prisma/client";
import { sendError, sendSuccess } from "../utils/apiResponse.js";
import { asRecord } from "../validators/shared.js";
import * as lifecycle from "../services/checkoutLifecycle.service.js";
import { CheckoutLifecycleError } from "../services/checkoutLifecycle.service.js";
import { verifyPayfastLookup } from "../services/payfastLookup.service.js";

function adminEmail(req: Request): string {
  return req.adminUser?.email ?? "unknown admin";
}

function handleError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof CheckoutLifecycleError) {
    sendError(res, { message: error.message, statusCode: error.statusCode });
    return;
  }
  next(error);
}

function param(req: Request, name: string): string {
  const value = req.params[name];
  return typeof value === "string" ? value.trim() : "";
}

export async function getCheckoutSettingsHandler(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const [settings, openExceptions] = await Promise.all([lifecycle.getCheckoutSettings(), lifecycle.countOpenPaymentExceptions()]);
    sendSuccess(res, { message: "Checkout settings retrieved.", data: { ...settings, openExceptions, ranges: { reservationMinutes: lifecycle.RESERVATION_MINUTES_RANGE, bankTransferReminderDays: lifecycle.REMINDER_DAYS_RANGE } } });
  } catch (error) {
    handleError(error, res, next);
  }
}

export async function updateCheckoutSettingsHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const settings = await lifecycle.updateCheckoutSettings(req.body ?? {}, adminEmail(req));
    sendSuccess(res, { message: "Checkout settings saved.", data: settings });
  } catch (error) {
    handleError(error, res, next);
  }
}

export async function verifyPayfastLookupHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await verifyPayfastLookup();
    await lifecycle.recordPayfastLookupVerified(adminEmail(req), result.verified);
    sendSuccess(res, { message: result.message, data: result });
  } catch (error) {
    handleError(error, res, next);
  }
}

export async function listPaymentExceptionsHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const raw = req.query.status;
    const status = raw === "ALL" ? "ALL" : raw === "RESOLVED" ? PaymentExceptionStatus.RESOLVED : PaymentExceptionStatus.OPEN;
    sendSuccess(res, { message: "Payment exceptions retrieved.", data: { exceptions: await lifecycle.listPaymentExceptions(status) } });
  } catch (error) {
    handleError(error, res, next);
  }
}

export async function acceptPaymentExceptionHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await lifecycle.acceptPaymentException(param(req, "id"), adminEmail(req), asRecord(req.body).note);
    sendSuccess(res, { message: `Payment accepted. Order ${result.orderNumber} is confirmed.`, data: result });
  } catch (error) {
    handleError(error, res, next);
  }
}

export async function resolvePaymentExceptionHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await lifecycle.resolvePaymentException(param(req, "id"), adminEmail(req), asRecord(req.body).note);
    sendSuccess(res, { message: "Payment exception resolved.", data: { resolved: true } });
  } catch (error) {
    handleError(error, res, next);
  }
}

export async function confirmAttemptNotPaidHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await lifecycle.confirmAttemptNotPaid(param(req, "reference"), adminEmail(req), asRecord(req.body).note);
    sendSuccess(res, { message: "Payment attempt confirmed as not paid.", data: { updated: true } });
  } catch (error) {
    handleError(error, res, next);
  }
}

export async function setTestOrderHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const body = asRecord(req.body);
    if (typeof body.isTest !== "boolean") {
      sendError(res, { message: "isTest must be true or false.", statusCode: 400 });
      return;
    }
    await lifecycle.setTestOrder(param(req, "orderNumber").toUpperCase(), body.isTest, body.note, adminEmail(req));
    sendSuccess(res, { message: body.isTest ? "Marked as an internal test order." : "No longer marked as a test order.", data: { isTestOrder: body.isTest } });
  } catch (error) {
    handleError(error, res, next);
  }
}

export async function orderCheckoutDetailHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const detail = await lifecycle.getOrderCheckoutDetail(param(req, "orderNumber").toUpperCase());
    if (!detail) {
      sendError(res, { message: "Order not found.", statusCode: 404 });
      return;
    }
    sendSuccess(res, { message: "Order checkout detail retrieved.", data: detail });
  } catch (error) {
    handleError(error, res, next);
  }
}

export async function listAbandonedCheckoutsHandler(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    lifecycle.triggerOpportunisticHousekeeping();
    sendSuccess(res, { message: "Abandoned checkouts retrieved.", data: await lifecycle.listAbandonedCheckouts() });
  } catch (error) {
    handleError(error, res, next);
  }
}
