// Admin courier and fulfilment endpoints (Milestones 108, 112, 206).
// Every route here sits behind requireAdminAuth; chargeable actions
// re-check the admin's permission inside the service as well.

import type { NextFunction, Request, Response } from "express";
import type { UserRole } from "@prisma/client";
import { sendError, sendSuccess } from "../utils/apiResponse.js";
import {
  CourierBookingError,
  CourierLockerError,
  CourierQuoteError,
  CourierTestQuoteError,
  bookCourierShipment,
  getCourierQuote,
  getCourierWaybill,
  getTestQuote,
  searchCourierLockers,
} from "../services/courierGuy.service.js";
import {
  FulfilmentError,
  allocateParcels,
  getCourierCostReport,
  getCourierIntegrationStatus,
  markReadyForCollection,
  recalculatePackaging,
  recordParcelAndPacking,
  reconcileUncertainBooking,
  setOrderLocker,
} from "../services/courierFulfilment.service.js";
import { loadStoreDefaultProfileId, refreshOpenOrderPackaging } from "../services/packaging.service.js";
import { getAutomationReadiness } from "../services/courierAutomation.service.js";
import { KNOWN_STATUS_STAGE } from "../services/courierStatusSync.service.js";
import { ProductMeasurementError, listProductMeasurements, updateProductMeasurements, updateVariantMeasurements } from "../services/productMeasurements.service.js";
import {
  CourierSettingsError,
  createPackagingProfile,
  getCourierSettings,
  listPackagingProfiles,
  updateCourierSettings,
  updatePackagingProfile,
  type CourierEventActor,
} from "../services/courierSettings.service.js";

const ORDER_NUMBER_PATTERN = /^SG-\d{4}-[A-Z0-9]{4}$/i;
// Generated ids, plus readable seeded ids such as "courier-guy-a4-flyer".
const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{9,39}$/i;

// Packaging, the store default or product sizes changed: refresh the
// automatic packaging of open, unbooked orders in the background. Never
// books anything.
function refreshOpenOrdersInBackground() {
  void refreshOpenOrderPackaging().catch((error) => {
    console.warn(`[packaging] open-order refresh failed: ${error instanceof Error ? error.message : "unknown error"}`);
  });
}

type KnownError = CourierQuoteError | CourierBookingError | CourierLockerError | FulfilmentError | CourierSettingsError | ProductMeasurementError;

function isKnownError(error: unknown): error is KnownError {
  return (
    error instanceof CourierQuoteError ||
    error instanceof CourierBookingError ||
    error instanceof CourierLockerError ||
    error instanceof FulfilmentError ||
    error instanceof CourierSettingsError ||
    error instanceof ProductMeasurementError
  );
}

function actorFrom(req: Request): CourierEventActor | null {
  if (!req.adminUser) return null;
  return { adminUserId: req.adminUser.id, email: req.adminUser.email, role: req.adminUser.role as UserRole };
}

function orderNumberFrom(req: Request, res: Response): string | null {
  const { orderNumber } = req.params;
  if (!orderNumber || !ORDER_NUMBER_PATTERN.test(orderNumber)) {
    sendError(res, {
      message: "Validation failed",
      errors: [{ field: "orderNumber", message: 'Order number format is invalid. Expected format: "SG-2026-A1B2".' }],
      statusCode: 400,
    });
    return null;
  }
  return orderNumber.toUpperCase();
}

function body(req: Request): Record<string, unknown> {
  return (req.body ?? {}) as Record<string, unknown>;
}

// Shared wrapper: auth check, known-error mapping, everything else to next().
function handler(work: (req: Request, res: Response, actor: CourierEventActor) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const actor = actorFrom(req);
      if (!actor) {
        sendError(res, { message: "Authentication required.", statusCode: 401 });
        return;
      }
      await work(req, res, actor);
    } catch (error) {
      if (isKnownError(error)) {
        const code = error instanceof CourierBookingError ? error.code : undefined;
        sendError(res, { message: error.message, statusCode: error.statusCode, ...(code ? { errors: [{ field: "code", message: code }] } : {}) });
        return;
      }
      next(error);
    }
  };
}

function requireAdminRole(actor: CourierEventActor, res: Response): boolean {
  if (actor.role !== "ADMIN") {
    sendError(res, { message: "Only an admin can change courier settings.", statusCode: 403 });
    return false;
  }
  return true;
}

export const getCourierQuoteHandler = handler(async (req, res) => {
  const orderNumber = orderNumberFrom(req, res);
  if (!orderNumber) return;
  const result = await getCourierQuote(orderNumber, { declaredValue: body(req).declaredValue });
  sendSuccess(res, { message: "Courier quote retrieved successfully", data: result });
});

export const bookCourierShipmentHandler = handler(async (req, res, actor) => {
  const orderNumber = orderNumberFrom(req, res);
  if (!orderNumber) return;
  const b = body(req);
  const result = await bookCourierShipment(
    orderNumber,
    {
      serviceLevelCode: b.serviceLevelCode,
      serviceLevelId: b.serviceLevelId,
      confirmOverCostLimit: b.confirmOverCostLimit,
      specialInstructionsCollection: b.specialInstructionsCollection,
      specialInstructionsDelivery: b.specialInstructionsDelivery,
    },
    actor
  );
  sendSuccess(res, { message: "Courier shipment booked successfully", data: result });
});

export const recordParcelHandler = handler(async (req, res, actor) => {
  const orderNumber = orderNumberFrom(req, res);
  if (!orderNumber) return;
  const result = await recordParcelAndPacking(orderNumber, body(req), actor);
  const message =
    result.automaticBooking === "BOOKED"
      ? "Packed and booked with The Courier Guy automatically. Print the waybill below."
      : result.automaticBooking === "HELD"
        ? "Packed. The courier is not booked yet: the note on the order says why (an order waiting for the pilot or a pause books itself later)."
        : result.packed
          ? "Order confirmed packed."
          : "Parcel details saved.";
  sendSuccess(res, { message, data: result });
});

export const markReadyForCollectionHandler = handler(async (req, res, actor) => {
  const orderNumber = orderNumberFrom(req, res);
  if (!orderNumber) return;
  const result = await markReadyForCollection(orderNumber, actor);
  sendSuccess(res, { message: "Order marked ready for collection. The customer has been emailed.", data: result });
});

export const reconcileBookingHandler = handler(async (req, res, actor) => {
  const orderNumber = orderNumberFrom(req, res);
  if (!orderNumber) return;
  const result = await reconcileUncertainBooking(orderNumber, body(req), actor);
  sendSuccess(res, { message: "Booking attempt reconciled.", data: result });
});

export const setOrderLockerHandler = handler(async (req, res, actor) => {
  const orderNumber = orderNumberFrom(req, res);
  if (!orderNumber) return;
  const result = await setOrderLocker(orderNumber, body(req), actor);
  sendSuccess(res, { message: "Locker saved for this order.", data: result });
});

export const adminLockerSearchHandler = handler(async (req, res) => {
  const lockers = await searchCourierLockers(req.query.q);
  sendSuccess(res, { message: "Lockers found", data: { lockers } });
});

export const courierWaybillHandler = handler(async (req, res, actor) => {
  const orderNumber = orderNumberFrom(req, res);
  if (!orderNumber) return;
  // Milestone 206.3: ?part=2 opens the waybill of shipment 2 of a split order.
  const part = typeof req.query.part === "string" && /^\d{1,2}$/.test(req.query.part) ? req.query.part : undefined;
  const waybill = await getCourierWaybill(orderNumber, actor, part);
  if (waybill.kind === "url") {
    sendSuccess(res, { message: "Waybill link retrieved", data: { url: waybill.url } });
    return;
  }
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="waybill-${orderNumber}${part ? `-shipment-${part}` : ""}.pdf"`);
  res.setHeader("Cache-Control", "no-store");
  res.send(waybill.data);
});

// Milestone 206.5: owner/admin test quote. Prices a test route without any
// order; nothing is booked, stored or emailed. Courier Guy failures are
// returned as 4xx/5xx with a "kind" so the page can explain them (never
// 401, which the admin pages treat as "signed out").
export const courierTestQuoteHandler = handler(async (req, res, actor) => {
  if (actor.role !== "ADMIN") {
    sendError(res, { message: "Only an admin can run a courier test quote.", statusCode: 403 });
    return;
  }
  try {
    const result = await getTestQuote(body(req));
    console.info(`[courier-guy] test quote by admin=${actor.adminUserId}: ${result.parcels.length} parcel(s) to ${result.deliveryAddress ? result.deliveryAddress.zone : "a locker"}, ${result.options.length} option(s)`);
    sendSuccess(res, { message: "Test quote retrieved. Nothing was booked or saved.", data: result });
  } catch (error) {
    if (error instanceof CourierTestQuoteError) {
      console.warn(`[courier-guy] test quote failed (${error.kind}) for admin=${actor.adminUserId}`);
      sendError(res, { message: error.message, statusCode: error.statusCode, errors: [{ field: "kind", message: error.kind }, ...error.fieldErrors] });
      return;
    }
    throw error;
  }
});

export const getCourierSettingsHandler = handler(async (_req, res) => {
  const [settings, packagingProfiles, status, automation] = await Promise.all([
    getCourierSettings(),
    listPackagingProfiles(),
    getCourierIntegrationStatus(),
    getAutomationReadiness(Object.keys(KNOWN_STATUS_STAGE)),
  ]);
  sendSuccess(res, { message: "Courier settings retrieved", data: { settings, packagingProfiles, status, automation } });
});

export const updateCourierSettingsHandler = handler(async (req, res, actor) => {
  if (!requireAdminRole(actor, res)) return;
  const settings = await updateCourierSettings(body(req), actor.adminUserId);
  refreshOpenOrdersInBackground();
  sendSuccess(res, { message: "Courier settings saved.", data: { settings } });
});

export const listPackagingProfilesHandler = handler(async (_req, res) => {
  const profiles = await listPackagingProfiles({ activeOnly: true });
  sendSuccess(res, { message: "Packaging profiles retrieved", data: { profiles } });
});

export const createPackagingProfileHandler = handler(async (req, res, actor) => {
  if (!requireAdminRole(actor, res)) return;
  const profile = await createPackagingProfile(body(req));
  refreshOpenOrdersInBackground();
  sendSuccess(res, { message: "Packaging profile created.", statusCode: 201, data: { profile } });
});

export const updatePackagingProfileHandler = handler(async (req, res, actor) => {
  if (!requireAdminRole(actor, res)) return;
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!PROFILE_ID_PATTERN.test(id)) {
    sendError(res, { message: "Packaging profile not found.", statusCode: 404 });
    return;
  }
  const profile = await updatePackagingProfile(id, body(req));
  refreshOpenOrdersInBackground();
  sendSuccess(res, { message: "Packaging profile saved.", data: { profile } });
});

export const courierCostReportHandler = handler(async (req, res) => {
  const report = await getCourierCostReport(req.query.month);
  sendSuccess(res, { message: "Courier cost report retrieved", data: report });
});

export const listProductMeasurementsHandler = handler(async (_req, res) => {
  const [products, storeDefaultPackagingProfileId] = await Promise.all([listProductMeasurements(), loadStoreDefaultProfileId()]);
  sendSuccess(res, { message: "Product measurements retrieved", data: { products, storeDefaultPackagingProfileId } });
});

function idParam(req: Request, res: Response): string | null {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!/^[a-z0-9]{10,40}$/i.test(id)) {
    sendError(res, { message: "Not found.", statusCode: 404 });
    return null;
  }
  return id;
}

export const updateProductMeasurementsHandler = handler(async (req, res, actor) => {
  if (!requireAdminRole(actor, res)) return;
  const id = idParam(req, res);
  if (!id) return;
  const measurements = await updateProductMeasurements(id, body(req));
  refreshOpenOrdersInBackground();
  sendSuccess(res, { message: "Product measurements saved.", data: { measurements } });
});

export const updateVariantMeasurementsHandler = handler(async (req, res, actor) => {
  if (!requireAdminRole(actor, res)) return;
  const id = idParam(req, res);
  if (!id) return;
  const measurements = await updateVariantMeasurements(id, body(req));
  refreshOpenOrdersInBackground();
  sendSuccess(res, { message: "Variant measurements saved.", data: { measurements } });
});

// Milestone 206.3: staff choose which items go in which parcel, or go
// back to the automatic plan ({ reset: true }). Never books anything.
export const parcelAllocationHandler = handler(async (req, res, actor) => {
  const orderNumber = orderNumberFrom(req, res);
  if (!orderNumber) return;
  const input = body(req);
  const result = await allocateParcels(orderNumber, { allocation: input.allocation, reset: input.reset }, actor);
  sendSuccess(res, { message: result.reset ? "Back on the automatic parcel plan." : "Parcels saved.", data: result });
});

export const recalculatePackagingHandler = handler(async (req, res, actor) => {
  const orderNumber = orderNumberFrom(req, res);
  if (!orderNumber) return;
  const outcome = await recalculatePackaging(orderNumber, actor);
  sendSuccess(res, { message: outcome.applied ? "Packaging chosen automatically." : outcome.reason, data: { applied: outcome.applied } });
});
