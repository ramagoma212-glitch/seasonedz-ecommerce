// Milestone 207: customer-facing provisional checkout endpoints. Every
// call needs the customer's own checkout token (returned once, at order
// creation, to their browser only). A wrong token and an unknown order get
// the same 404, so neither is revealed.
import type { NextFunction, Request, Response } from "express";
import { sendError, sendSuccess } from "../utils/apiResponse.js";
import { asRecord } from "../validators/shared.js";
import { CheckoutLifecycleError, getCheckoutStatus, releaseForNewCheckout, triggerOpportunisticHousekeeping } from "../services/checkoutLifecycle.service.js";

const ORDER_NUMBER_PATTERN = /^SG-\d{4}-[A-Z0-9]{4}$/i;

function orderNumberFrom(req: Request): string | null {
  const raw = typeof req.params.orderNumber === "string" ? req.params.orderNumber.trim().toUpperCase() : "";
  return ORDER_NUMBER_PATTERN.test(raw) ? raw : null;
}

function tokenFrom(req: Request): unknown {
  const header = req.get("x-checkout-token");
  if (header) return header;
  return asRecord(req.body).checkoutToken;
}

function handleError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof CheckoutLifecycleError) {
    sendError(res, { message: error.message, statusCode: error.statusCode });
    return;
  }
  next(error);
}

export async function checkoutStatusHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const orderNumber = orderNumberFrom(req);
    if (!orderNumber) {
      sendError(res, { message: "Checkout not found.", statusCode: 404 });
      return;
    }
    triggerOpportunisticHousekeeping();
    const rawReturned = asRecord(req.body).returned;
    const returned = rawReturned === "cancel" ? "cancel" : rawReturned === "success" ? "success" : undefined;
    const status = await getCheckoutStatus(orderNumber, tokenFrom(req), returned);
    res.set("Cache-Control", "no-store");
    sendSuccess(res, { message: "Checkout status retrieved.", data: status });
  } catch (error) {
    handleError(error, res, next);
  }
}

export async function releaseCheckoutHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const orderNumber = orderNumberFrom(req);
    if (!orderNumber) {
      sendError(res, { message: "Checkout not found.", statusCode: 404 });
      return;
    }
    const result = await releaseForNewCheckout(orderNumber, tokenFrom(req));
    sendSuccess(res, { message: "You can check out again.", data: result });
  } catch (error) {
    handleError(error, res, next);
  }
}
