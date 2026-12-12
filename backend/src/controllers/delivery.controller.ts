// Milestone 205: public, read-only delivery settings — lets the
// storefront (cart free-delivery progress bar, per-product delivery
// line) show the real, currently-configured fees/threshold instead of
// a hardcoded frontend constant that could silently drift from what
// the admin actually set. Mirrors preorder.controller.ts's
// getPublicPreorderSettingsHandler exactly. No auth — these are not
// secret, the same way the fee/threshold rule was always visible in
// the plain config/delivery.ts constants before Milestone 205.

import type { NextFunction, Request, Response } from "express";
import { sendError, sendSuccess } from "../utils/apiResponse.js";
import { CourierLockerError, isLockerPickerAvailable, searchCourierLockers } from "../services/courierGuy.service.js";
import { getDeliverySettings } from "../services/deliverySettings.service.js";
import { timed } from "../utils/serverTiming.js";

export async function getPublicDeliverySettingsHandler(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const settings = await timed(res, "db", () => getDeliverySettings());
    sendSuccess(res, {
      message: "Delivery settings retrieved successfully",
      data: {
        courierLockerFee: settings.courierLockerFee,
        courierDoorFee: settings.courierDoorFee,
        freeDeliveryThreshold: settings.freeDeliveryThreshold,
      },
    });
  } catch (error) {
    next(error);
  }
}

// Milestone 206: checkout locker picker. Reports whether the picker is on
// (so checkout can fall back to city/province) and searches lockers.
export function getLockerAvailabilityHandler(_req: Request, res: Response): void {
  sendSuccess(res, { message: "Locker picker availability", data: { available: isLockerPickerAvailable() } });
}

export async function searchLockersHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const lockers = await searchCourierLockers(req.query.q);
    sendSuccess(res, { message: "Lockers found", data: { lockers } });
  } catch (error) {
    if (error instanceof CourierLockerError) {
      sendError(res, { message: error.message, statusCode: error.statusCode });
      return;
    }
    next(error);
  }
}
