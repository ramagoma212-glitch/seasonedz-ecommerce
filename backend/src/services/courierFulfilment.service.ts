// Milestone 206: the admin fulfilment workflow around the existing Courier
// Guy integration. Payment status and fulfilment status stay separate:
// nothing here ever changes paymentStatus.

import { DeliveryMethod, FulfilmentStatus, OrderStatus, PaymentStatus, Prisma } from "@prisma/client";
import { courierGuyConfig } from "../config/courierGuy.js";
import { prisma } from "../config/prisma.js";
import * as notificationEngine from "./notificationEngine.service.js";
import { renderCollectionReadyEmail } from "./email/emailTemplates.js";
import { estimateOrderContents, type ContentsEstimate } from "./productMeasurements.service.js";
import {
  AUTOMATIC_PLAN_SOURCES,
  ParcelAllocationError,
  applyAutomaticPackaging,
  countUnits,
  hasLockingParts,
  isParcelComplete,
  loadPackLines,
  loadProfilesForSelection,
  loadStoreDefaultProfileId,
  planShipments,
  readParcelPlan,
  resetParcelAllocation,
  saveParcelAllocation,
  type ParcelPlan,
  type PlannedParcel,
} from "./packaging.service.js";
import {
  autoBookAfterPacking,
  autoQuoteForOrder,
  finalizeSeparateShipments,
  isPaidForFulfilment,
  BOOKING_IN_FLIGHT_STALE_MS,
  isDigitalOnlyOrder,
  isLockerPickerAvailable,
} from "./courierGuy.service.js";
import { automationStage, isAutomaticBookingActive, type AutomationStage } from "./courierAutomation.service.js";
import {
  canApproveDispatch,
  getCourierSettings,
  listCourierEventsForOrder,
  parseParcelMeasurements,
  recordCourierEvent,
  type CourierEventActor,
  type CourierEventOutput,
  type ParcelMeasurements,
} from "./courierSettings.service.js";

export class FulfilmentError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "FulfilmentError";
    this.statusCode = statusCode;
  }
}

async function loadOrder(orderNumber: string) {
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    select: {
      id: true,
      orderNumber: true,
      checkoutState: true,
      isTestOrder: true,
      status: true,
      paymentStatus: true,
      paymentMethod: true,
      total: true,
      deliveryMethod: true,
      collectionCity: true,
      customerEmail: true,
      customerFirstName: true,
      fulfilmentStatus: true,
      items: { select: { productType: true } },
      shipping: {
        select: {
          id: true,
          courierShipmentId: true,
          courierBookedAt: true,
          trackingNumber: true,
          bookingInFlightAt: true,
          bookingOutcomeUncertain: true,
          readyForCollectionAt: true,
          packedAt: true,
          parcelWeightKg: true,
          parcelLengthCm: true,
          parcelWidthCm: true,
          parcelHeightCm: true,
          parcelSource: true,
          parcelMeasurementsVerified: true,
          parcelPlan: true,
          packagingProfileId: true,
          packagingProfileName: true,
        },
      },
      courierShipmentParts: { orderBy: { partIndex: "asc" }, select: { id: true, partIndex: true, status: true } },
    },
  });
  if (!order) throw new FulfilmentError(`Order not found: ${orderNumber}`, 404);
  if (!order.shipping) throw new FulfilmentError("This order has no shipping record.", 404);
  return order;
}

function assertActive(order: { status: OrderStatus }) {
  if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.REFUNDED) {
    throw new FulfilmentError("Cancelled or refunded orders cannot be fulfilled.", 400);
  }
}

// --- Parcel and packing ------------------------------------------------------

export interface RecordParcelInput {
  packagingProfileId?: unknown;
  weightKg?: unknown;
  lengthCm?: unknown;
  widthCm?: unknown;
  heightCm?: unknown;
  // Milestone 206.3: several parcels measured by hand, each with all four
  // values. Used instead of the single fields above.
  parcels?: unknown;
  confirmPacked?: unknown;
}

const MAX_PARCELS = 20;

function hasMeasurements(input: RecordParcelInput): boolean {
  if (Array.isArray(input.parcels)) return input.parcels.length > 0;
  return [input.weightKg, input.lengthCm, input.widthCm, input.heightCm].some((v) => v !== undefined && v !== null && v !== "");
}

// Every parcel staff measured, each with all four values.
export function parseMeasuredParcels(input: RecordParcelInput): ParcelMeasurements[] {
  if (input.parcels !== undefined) {
    if (!Array.isArray(input.parcels) || input.parcels.length === 0) throw new FulfilmentError("Enter at least one parcel.", 400);
    if (input.parcels.length > MAX_PARCELS) throw new FulfilmentError(`At most ${MAX_PARCELS} parcels can be entered.`, 400);
    return input.parcels.map((raw, i) => {
      const row = (raw ?? {}) as Record<string, unknown>;
      try {
        return parseParcelMeasurements({ weightKg: row.weightKg, lengthCm: row.lengthCm, widthCm: row.widthCm, heightCm: row.heightCm }, FulfilmentError);
      } catch (error) {
        if (error instanceof FulfilmentError && input.parcels && (input.parcels as unknown[]).length > 1) throw new FulfilmentError(`Parcel ${i + 1}: ${error.message}`, 400);
        throw error;
      }
    });
  }
  return [parseParcelMeasurements({ weightKg: input.weightKg, lengthCm: input.lengthCm, widthCm: input.widthCm, heightCm: input.heightCm }, FulfilmentError)];
}

function partsLocked(order: { courierShipmentParts?: { status: string }[] | null }): boolean {
  return hasLockingParts(order.courierShipmentParts);
}

// Two ways to use this:
// - Standard orders: packaging and measurements were filled in
//   automatically at payment, so staff send only confirmPacked (one click).
//   If the automatic parcel is still an unverified estimate, packing can be
//   confirmed but booking stays blocked until it is verified.
// - Exceptions: staff send all four measurements (and optionally the
//   packaging used). Those become the order's staff-confirmed parcel.
export async function recordParcelAndPacking(orderNumber: string, input: RecordParcelInput, actor: CourierEventActor) {
  const order = await loadOrder(orderNumber);
  assertActive(order);
  if (order.deliveryMethod === DeliveryMethod.COLLECTION) {
    throw new FulfilmentError("Customer collection orders don't need courier parcel details.", 400);
  }
  if (isDigitalOnlyOrder(order.items)) throw new FulfilmentError("Digital-only orders have nothing to pack.", 400);
  if (order.shipping!.courierShipmentId || order.shipping!.courierBookedAt || order.shipping!.trackingNumber || partsLocked(order)) {
    throw new FulfilmentError("This order is already booked with the courier, so its parcel details can't change.", 409);
  }
  if (order.shipping!.bookingInFlightAt || order.shipping!.bookingOutcomeUncertain) {
    throw new FulfilmentError("A booking attempt for this order is in progress or unresolved. Reconcile it first.", 409);
  }

  const confirmPacked = input.confirmPacked === true;
  const now = new Date();
  // Packing again clears an earlier automatic-booking hold: the order gets
  // a fresh automatic attempt with the new parcel.
  const packedData = confirmPacked
    ? { packedAt: now, packedByAdminUserId: actor.adminUserId, status: FulfilmentStatus.PACKING, autoBookingHeldReason: null, autoBookingHeldAt: null }
    : {};
  const orderPacked =
    confirmPacked && order.fulfilmentStatus === FulfilmentStatus.NOT_STARTED
      ? [prisma.order.update({ where: { id: order.id }, data: { fulfilmentStatus: FulfilmentStatus.PACKING } })]
      : [];

  if (!hasMeasurements(input)) {
    if (!confirmPacked) throw new FulfilmentError("Enter the packed weight and outside size, or confirm the order is packed.", 400);
    const s = order.shipping!;
    const plan = readParcelPlan(s);
    const automatic = s.parcelSource !== null && AUTOMATIC_PLAN_SOURCES.includes(s.parcelSource) && plan !== null;
    const complete = Boolean(plan && plan.parcels.every(isParcelComplete));
    const allVerified = Boolean(plan && plan.parcels.every((p) => p.verified));
    if (!automatic && !(complete && s.parcelMeasurementsVerified)) {
      throw new FulfilmentError("This order has no packaging chosen yet. Weigh and measure the packed parcel and enter it.", 400);
    }
    const verified = complete && allVerified && s.parcelMeasurementsVerified;
    const count = plan?.parcels.length ?? 1;
    await prisma.$transaction([prisma.shipping.update({ where: { orderId: order.id }, data: packedData }), ...orderPacked]);
    await recordCourierEvent({
      orderId: order.id,
      type: "PACKED",
      source: "ADMIN",
      message: verified
        ? `Order confirmed packed${count > 1 ? ` in ${count} parcels` : ""} using the automatically chosen packaging and measurements.`
        : `Order confirmed packed${count > 1 ? ` in ${count} parcels` : ""}. The parcel measurements are still an unverified estimate, so courier booking stays blocked until they are verified.`,
      actor,
    });
    // Milestone 206.13: when automatic booking is live, Pack and confirm waits
    // for it so staff see at once whether the order is booked (print the
    // waybill) or why it needs a person. autoBookAfterPacking never throws.
    const automaticBooking = await autoBookAfterPacking(order.orderNumber);
    return { orderNumber: order.orderNumber, parcel: null, packed: true, automaticBooking };
  }

  let profile: { id: string; name: string; packagingCost: Prisma.Decimal | null; packagingWeightKg: Prisma.Decimal | null } | null = null;
  if (typeof input.packagingProfileId === "string" && input.packagingProfileId) {
    profile = await prisma.packagingProfile.findFirst({
      where: { id: input.packagingProfileId, isActive: true },
      select: { id: true, name: true, packagingCost: true, packagingWeightKg: true },
    });
    if (!profile) throw new FulfilmentError("That packaging profile was not found or is inactive.", 400);
  }

  const measured = parseMeasuredParcels(input);
  const parcel = measured[0]!;
  const single = measured.length === 1;
  // Milestone 206.15: staff weighing the flyers the automatic plan listed
  // (Pack and confirm with the actual packed weights) keeps what goes in
  // each flyer; only the measurements become staff-confirmed.
  const previous = readParcelPlan(order.shipping!);
  const keepContents = previous !== null && previous.source !== "MANUAL" && previous.parcels.length === measured.length;
  const plan: ParcelPlan = {
    version: 1,
    source: "MANUAL",
    parcels: measured.map((m, i) => {
      const before = keepContents ? previous!.parcels[i] : undefined;
      return {
        index: i + 1,
        profileId: profile?.id ?? before?.profileId ?? null,
        profileName: profile?.name ?? before?.profileName ?? null,
        packagingType: before?.packagingType ?? null,
        weightKg: m.weightKg,
        lengthCm: m.lengthCm,
        widthCm: m.widthCm,
        heightCm: m.heightCm,
        contentsWeightGrams: before?.contentsWeightGrams ?? null,
        packagingWeightKg: profile?.packagingWeightKg ? profile.packagingWeightKg.toNumber() : null,
        heightAllowanceCm: null,
        contents: before?.contents ?? [],
        verified: true,
        issues: [],
      };
    }),
  };

  await prisma.$transaction([
    prisma.shipping.update({
      where: { orderId: order.id },
      data: {
        parcelPlan: plan as unknown as Prisma.InputJsonValue,
        // The single parcel columns only describe a one-parcel order.
        parcelWeightKg: single ? new Prisma.Decimal(parcel.weightKg) : null,
        parcelLengthCm: single ? new Prisma.Decimal(parcel.lengthCm) : null,
        parcelWidthCm: single ? new Prisma.Decimal(parcel.widthCm) : null,
        parcelHeightCm: single ? new Prisma.Decimal(parcel.heightCm) : null,
        packagingProfileId: profile?.id ?? null,
        packagingCost: profile?.packagingCost ? new Prisma.Decimal((profile.packagingCost.toNumber() * measured.length).toFixed(2)) : null,
        // Measured by a person: staff-confirmed, so bookable once packed.
        parcelSource: "MANUAL",
        parcelMeasurementsVerified: true,
        packagingProfileName: profile?.name ?? null,
        packagingWeightKgSnapshot: profile?.packagingWeightKg ?? null,
        // A stored quote was for different measurements.
        courierQuoteOptions: Prisma.DbNull,
        courierQuotedAt: null,
        ...packedData,
      },
    }),
    ...orderPacked,
  ]);
  if ((order.courierShipmentParts ?? []).some((p) => p.status === "PENDING" || p.status === "FAILED")) await clearUnbookedParts(order.id);

  const describe = (m: ParcelMeasurements) => `${m.weightKg} kg, ${m.lengthCm} x ${m.widthCm} x ${m.heightCm} cm`;
  const summary = single ? describe(parcel) : measured.map((m, i) => `parcel ${i + 1}: ${describe(m)}`).join("; ");
  await recordCourierEvent({ orderId: order.id, type: "PARCEL_RECORDED", source: "ADMIN", message: `${single ? "Parcel" : `${measured.length} parcels`} measured by staff: ${summary}.`, actor });
  if (confirmPacked) {
    await recordCourierEvent({ orderId: order.id, type: "PACKED", source: "ADMIN", message: "Order confirmed packed and ready for dispatch approval.", actor });
    const automaticBooking = await autoBookAfterPacking(order.orderNumber);
    if (automaticBooking === "NONE") void autoQuoteForOrder(order.orderNumber).catch(() => {});
    return { orderNumber: order.orderNumber, parcel, parcels: measured, packed: true, automaticBooking };
  }
  void autoQuoteForOrder(order.orderNumber).catch(() => {});
  return { orderNumber: order.orderNumber, parcel, parcels: measured, packed: confirmPacked, automaticBooking: "NONE" as const };
}


// Shipment rows that never booked describe old parcels.
async function clearUnbookedParts(orderId: string): Promise<void> {
  await prisma.courierShipmentPart.deleteMany({ where: { orderId, status: { in: ["PENDING", "FAILED"] } } });
}

// --- Staff choosing which items go in which parcel ---------------------------------

export async function allocateParcels(orderNumber: string, input: { allocation?: unknown; reset?: unknown }, actor: CourierEventActor) {
  const order = await loadOrder(orderNumber);
  assertActive(order);
  try {
    if (input.reset === true) return { reset: true, outcome: await resetParcelAllocation(orderNumber, actor) };
    return { reset: false, plan: await saveParcelAllocation(orderNumber, input.allocation, actor) };
  } catch (error) {
    if (error instanceof ParcelAllocationError) throw new FulfilmentError(error.message, error.statusCode);
    throw error;
  }
}

// Staff can ask for packaging to be chosen again, for example after
// saving new verified packaging profiles. Never overrides a booked or
// staff-measured parcel.
export async function recalculatePackaging(orderNumber: string, actor: CourierEventActor) {
  const order = await loadOrder(orderNumber);
  assertActive(order);
  const outcome = await applyAutomaticPackaging(orderNumber);
  if (!outcome.applied) {
    await recordCourierEvent({ orderId: order.id, type: "PACKAGING_NEEDS_STAFF", source: "ADMIN", message: `Recalculation by staff: ${outcome.reason}`, actor });
  }
  return outcome;
}

// --- Locker (admin side) ------------------------------------------------------

function cleanLockerField(raw: unknown, max: number, label: string, required: boolean): string | null {
  if (raw === undefined || raw === null || raw === "") {
    if (required) throw new FulfilmentError(`${label} is required.`, 400);
    return null;
  }
  if (typeof raw !== "string") throw new FulfilmentError(`${label} must be text.`, 400);
  const text = raw.replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim();
  if (!text && required) throw new FulfilmentError(`${label} is required.`, 400);
  return text ? text.slice(0, max) : null;
}

export function parseLockerSelection(input: Record<string, unknown>) {
  const id = cleanLockerField(input.id, 100, "Locker id", true)!;
  if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(id)) throw new FulfilmentError("Locker id is not valid.", 400);
  return {
    id,
    provider: cleanLockerField(input.provider, 60, "Locker provider", false),
    name: cleanLockerField(input.name, 120, "Locker name", true)!,
    address: cleanLockerField(input.address, 200, "Locker address", false),
  };
}

export async function setOrderLocker(orderNumber: string, input: Record<string, unknown>, actor: CourierEventActor) {
  const order = await loadOrder(orderNumber);
  assertActive(order);
  if (order.deliveryMethod !== DeliveryMethod.COURIER_LOCKER) throw new FulfilmentError("Only locker delivery orders have a locker.", 400);
  if (order.shipping!.courierShipmentId || order.shipping!.courierBookedAt || partsLocked(order)) {
    throw new FulfilmentError("This order is already booked, so its locker can't change.", 409);
  }
  const locker = parseLockerSelection(input);
  await prisma.order.update({
    where: { id: order.id },
    data: {
      lockerPickupPointId: locker.id,
      lockerPickupPointProvider: locker.provider,
      lockerPickupPointName: locker.name,
      lockerPickupPointAddress: locker.address,
    },
  });
  await recordCourierEvent({ orderId: order.id, type: "LOCKER_SET", source: "ADMIN", message: `Locker set to ${locker.name}${locker.address ? `, ${locker.address}` : ""}.`, actor });
  return locker;
}

// --- Customer collection ------------------------------------------------------

export async function markReadyForCollection(orderNumber: string, actor: CourierEventActor) {
  const order = await loadOrder(orderNumber);
  assertActive(order);
  if (order.deliveryMethod !== DeliveryMethod.COLLECTION) throw new FulfilmentError("Only customer collection orders can be marked ready for collection.", 400);
  if (!isPaidForFulfilment({ paymentStatus: order.paymentStatus, paymentMethod: order.paymentMethod, total: order.total.toNumber(), checkoutState: order.checkoutState, isTestOrder: order.isTestOrder })) {
    throw new FulfilmentError("Only paid orders can be marked ready for collection.", 400);
  }
  if (order.shipping!.readyForCollectionAt) throw new FulfilmentError("This order is already marked ready for collection.", 409);

  const claim = await prisma.shipping.updateMany({
    where: { orderId: order.id, readyForCollectionAt: null },
    data: { readyForCollectionAt: new Date(), status: FulfilmentStatus.READY },
  });
  if (claim.count !== 1) throw new FulfilmentError("This order is already marked ready for collection.", 409);
  if (order.fulfilmentStatus !== FulfilmentStatus.READY) {
    await prisma.order.update({ where: { id: order.id }, data: { fulfilmentStatus: FulfilmentStatus.READY } });
  }

  await recordCourierEvent({ orderId: order.id, type: "READY_FOR_COLLECTION", source: "ADMIN", message: "Marked ready for collection.", actor });
  await notificationEngine.enqueueAndSendNow({
    eventType: "COLLECTION_READY",
    templateName: "collection-ready",
    recipientEmail: order.customerEmail,
    orderNumber: order.orderNumber,
    dedupeKey: `COLLECTION_READY:${order.orderNumber}`,
    rendered: renderCollectionReadyEmail({ orderNumber: order.orderNumber, customerFirstName: order.customerFirstName, collectionCity: order.collectionCity }),
  });
  await recordCourierEvent({ orderId: order.id, type: "CUSTOMER_EMAIL_QUEUED", source: "SYSTEM", message: "Collection-ready email queued for the customer." });
  return { orderNumber: order.orderNumber, readyForCollection: true };
}

// --- Reconciling an uncertain booking -----------------------------------------

export interface ReconcileInput {
  outcome?: unknown;
  trackingNumber?: unknown;
  courierShipmentId?: unknown;
  courierCost?: unknown;
}

function parseReconcileFields(input: ReconcileInput) {
  const trackingNumber = typeof input.trackingNumber === "string" ? input.trackingNumber.trim() : "";
  if (!trackingNumber || trackingNumber.length > 100 || !/^[A-Za-z0-9 _-]+$/.test(trackingNumber)) {
    throw new FulfilmentError("Enter the tracking number shown in the Courier Guy portal.", 400);
  }
  const shipmentId = typeof input.courierShipmentId === "string" && input.courierShipmentId.trim() ? input.courierShipmentId.trim().slice(0, 100) : null;
  let cost: Prisma.Decimal | undefined;
  if (input.courierCost !== undefined && input.courierCost !== null && input.courierCost !== "") {
    const value = Number(input.courierCost);
    if (!Number.isFinite(value) || value < 0 || value > 10000) throw new FulfilmentError("Courier cost must be a number between 0 and 10000.", 400);
    cost = new Prisma.Decimal(value.toFixed(2));
  }
  return { trackingNumber, shipmentId, cost };
}

// Milestone 206.3: the unresolved attempt belongs to one shipment of a
// split order. NOT_CREATED lets that shipment be booked again; CREATED
// records it, and completes the order once every shipment is booked.
async function reconcileShipmentPart(
  order: { id: string; orderNumber: string },
  part: { id: string; partIndex: number },
  partCount: number,
  input: ReconcileInput,
  actor: CourierEventActor
) {
  const label = `shipment ${part.partIndex} of ${partCount}`;
  if (input.outcome === "NOT_CREATED") {
    await prisma.courierShipmentPart.update({ where: { id: part.id }, data: { status: "FAILED", error: "Checked the Courier Guy portal: not created." } });
    await prisma.shipping.update({ where: { orderId: order.id }, data: { bookingOutcomeUncertain: false, bookingInFlightAt: null } });
    await recordCourierEvent({ orderId: order.id, type: "BOOKING_RECONCILED", source: "ADMIN", message: `Checked the Courier Guy portal: ${label} was not created. It can be booked again.`, actor });
    return { orderNumber: order.orderNumber, outcome: "NOT_CREATED" as const, partIndex: part.partIndex };
  }
  if (input.outcome === "CREATED") {
    const { trackingNumber, shipmentId, cost } = parseReconcileFields(input);
    await prisma.courierShipmentPart.update({
      where: { id: part.id },
      data: { status: "BOOKED", trackingNumber, courierShipmentId: shipmentId, bookedAt: new Date(), error: null, ...(cost ? { courierCost: cost } : {}) },
    });
    await prisma.shipping.update({ where: { orderId: order.id }, data: { bookingOutcomeUncertain: false, bookingInFlightAt: null } });
    await recordCourierEvent({ orderId: order.id, type: "BOOKING_RECONCILED", source: "ADMIN", message: `Checked the Courier Guy portal: ${label} exists, tracking ${trackingNumber}. Recorded without booking again.`, actor });
    const parts = await prisma.courierShipmentPart.findMany({ where: { orderId: order.id }, select: { status: true } });
    if (parts.length > 0 && parts.every((p) => p.status === "BOOKED")) {
      await finalizeSeparateShipments(order.id, actor);
    } else {
      await prisma.shipping.update({
        where: { orderId: order.id },
        data: { courierBookingError: `Some shipments of this order are booked and some are not. Approve again to book only the remaining shipments.` },
      });
    }
    return { orderNumber: order.orderNumber, outcome: "CREATED" as const, partIndex: part.partIndex };
  }
  throw new FulfilmentError('Outcome must be "CREATED" or "NOT_CREATED".', 400);
}

// After checking the Courier Guy portal, staff say what really happened.
// "NOT_CREATED" unlocks a fresh booking; "CREATED" records the shipment
// they found so it can never be booked twice.
export async function reconcileUncertainBooking(orderNumber: string, input: ReconcileInput, actor: CourierEventActor) {
  const settings = await getCourierSettings();
  if (!canApproveDispatch(actor.role, settings)) throw new FulfilmentError("Only someone allowed to approve dispatch can reconcile a booking.", 403);

  const order = await loadOrder(orderNumber);
  const s = order.shipping!;
  const stale = s.bookingInFlightAt !== null && Date.now() - s.bookingInFlightAt.getTime() > BOOKING_IN_FLIGHT_STALE_MS;
  if (!s.bookingOutcomeUncertain && !stale) {
    throw new FulfilmentError("There is no unresolved booking attempt on this order.", 400);
  }

  const parts = order.courierShipmentParts ?? [];
  const unresolvedPart = parts.find((p) => p.status === "UNCERTAIN" || p.status === "IN_FLIGHT");
  if (unresolvedPart) return reconcileShipmentPart(order, unresolvedPart, parts.length, input, actor);
  if (parts.length > 0 && input.outcome === "CREATED") {
    // Split order with nothing in flight: never record one tracking number
    // for the whole order.
    throw new FulfilmentError("This order is booked as separate shipments and none of them is unresolved. Check each shipment instead.", 400);
  }

  if (input.outcome === "NOT_CREATED") {
    await prisma.shipping.update({ where: { orderId: order.id }, data: { bookingOutcomeUncertain: false, bookingInFlightAt: null } });
    await recordCourierEvent({ orderId: order.id, type: "BOOKING_RECONCILED", source: "ADMIN", message: "Checked the Courier Guy portal: no shipment was created. Booking can be retried.", actor });
    return { orderNumber, outcome: "NOT_CREATED" as const };
  }

  if (input.outcome === "CREATED") {
    const { trackingNumber, shipmentId, cost } = parseReconcileFields(input);
    await prisma.shipping.update({
      where: { orderId: order.id },
      data: {
        bookingOutcomeUncertain: false,
        bookingInFlightAt: null,
        trackingNumber,
        courierShipmentId: shipmentId,
        courierName: "The Courier Guy",
        courierProvider: "courier-guy",
        courierBookedAt: new Date(),
        courierBookingError: null,
        status: FulfilmentStatus.READY,
        ...(cost ? { courierCost: cost } : {}),
      },
    });
    await recordCourierEvent({ orderId: order.id, type: "BOOKING_RECONCILED", source: "ADMIN", message: `Checked the Courier Guy portal: shipment exists, tracking ${trackingNumber}. Recorded without booking again.`, actor });
    return { orderNumber, outcome: "CREATED" as const };
  }

  throw new FulfilmentError('Outcome must be "CREATED" or "NOT_CREATED".', 400);
}

// --- Admin views ---------------------------------------------------------------

export const FULFILMENT_VIEWS = [
  "awaiting_payment",
  "paid",
  "awaiting_packing",
  "ready_for_dispatch",
  "courier_booked",
  "in_transit",
  "delivered",
  "collection",
  "exceptions",
] as const;
export type FulfilmentView = (typeof FULFILMENT_VIEWS)[number];

export function isFulfilmentView(value: unknown): value is FulfilmentView {
  return typeof value === "string" && (FULFILMENT_VIEWS as readonly string[]).includes(value);
}

const notBooked: Prisma.ShippingWhereInput = { courierBookedAt: null, courierShipmentId: null, trackingNumber: null };
// Milestone 207: internal test orders, expired checkouts and payment
// exceptions never appear in the fulfilment queues. checkoutState is
// nullable (every order before Milestone 207 is null), so the exclusion
// is written as an OR: a plain NOT IN would also drop the null rows.
const active: Prisma.OrderWhereInput = {
  status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
  isTestOrder: false,
  AND: [{ OR: [{ checkoutState: null }, { checkoutState: { notIn: ["EXPIRED", "PAYMENT_EXCEPTION"] } }] }],
};
const courierMethods = { in: [DeliveryMethod.COURIER_DOOR, DeliveryMethod.COURIER_LOCKER] };

export function whereForFulfilmentView(view: FulfilmentView): Prisma.OrderWhereInput {
  switch (view) {
    case "awaiting_payment":
      return { ...active, paymentStatus: PaymentStatus.PENDING };
    case "paid":
      return { ...active, paymentStatus: PaymentStatus.PAID };
    case "awaiting_packing":
      return { ...active, paymentStatus: PaymentStatus.PAID, deliveryMethod: courierMethods, shipping: { is: { ...notBooked, packedAt: null } } };
    case "ready_for_dispatch":
      return { ...active, paymentStatus: PaymentStatus.PAID, deliveryMethod: courierMethods, shipping: { is: { ...notBooked, packedAt: { not: null } } } };
    case "courier_booked":
      return {
        ...active,
        deliveryMethod: courierMethods,
        shipping: { is: { courierBookedAt: { not: null }, status: { in: [FulfilmentStatus.NOT_STARTED, FulfilmentStatus.PACKING, FulfilmentStatus.READY] } } },
      };
    case "in_transit":
      return { ...active, shipping: { is: { status: FulfilmentStatus.SHIPPED } } };
    case "delivered":
      return { OR: [{ status: OrderStatus.DELIVERED }, { shipping: { is: { status: FulfilmentStatus.DELIVERED } } }] };
    case "collection":
      return { ...active, deliveryMethod: DeliveryMethod.COLLECTION, paymentStatus: PaymentStatus.PAID, status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED, OrderStatus.DELIVERED] } };
    case "exceptions":
      return {
        ...active,
        OR: [
          { shipping: { is: { bookingOutcomeUncertain: true } } },
          { shipping: { is: { courierBookingError: { not: null } } } },
          // Automatic packaging could not handle it (for example it does not
          // fit one A4 flyer bag): staff pack and measure it by hand.
          { paymentStatus: PaymentStatus.PAID, deliveryMethod: courierMethods, shipping: { is: { ...notBooked, parcelSource: null, autoPackagingNote: { not: null } } } },
          // Milestone 206.13: automatic booking left this packed order for a person.
          { shipping: { is: { ...notBooked, autoBookingHeldReason: { not: null } } } },
          { shipping: { is: { status: FulfilmentStatus.RETURNED } } },
          { shipping: { is: { lastCourierStatus: { in: ["cancelled", "undeliverable", "returned-to-sender", "failed-delivery", "exception"] } } } },
        ],
      };
  }
}

export async function countFulfilmentViews(): Promise<Record<FulfilmentView, number>> {
  const counts = await Promise.all(FULFILMENT_VIEWS.map((view) => prisma.order.count({ where: whereForFulfilmentView(view) })));
  return Object.fromEntries(FULFILMENT_VIEWS.map((view, index) => [view, counts[index]])) as Record<FulfilmentView, number>;
}

// --- Admin order detail augmentation -------------------------------------------

export interface FulfilmentShipmentPart {
  partIndex: number;
  parcels: number[];
  status: string;
  serviceName: string | null;
  quotedCost: number | null;
  courierCost: number | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  parcelReferences: string[];
  bookedAt: Date | null;
  error: string | null;
  // Milestone 206.11: this shipment's own courier tracking.
  lastCourierStatus: string | null;
  lastCourierStatusAt: Date | null;
  trackingStage: string | null;
  deliveredAt: Date | null;
}

export interface FulfilmentDetail {
  // Milestone 206.3: every parcel of the order (number, contents,
  // measurements, verified), and how they travel: one shipment for door
  // delivery, or one per locker shipment when the order must be split.
  parcels: PlannedParcel[];
  shipmentGroups: number[][];
  shipments: FulfilmentShipmentPart[];
  courierParcelReferences: string[];
  // Milestone 206.11: parcels of a one-shipment order reported delivered so far.
  courierParcelsDelivered: string[];
  // What staff can move between parcels (empty when not possible).
  allocation: { available: boolean; reason: string | null; items: { key: string; label: string; partOf: string | null; quantity: number }[] };
  // Cheapest bookable quoted total against the delivery fee collected.
  quoteCheck: { cheapestTotal: number | null; exceedsDeliveryFee: boolean };
  lockerParcelsPerShipment: number;
  parcel: { weightKg: number; lengthCm: number; widthCm: number; heightCm: number } | null;
  // Whatever is known of an automatic estimate, unknown values as null.
  parcelEstimate: { weightKg: number | null; lengthCm: number | null; widthCm: number | null; heightCm: number | null } | null;
  // Automatic packaging could not handle this order; staff must measure it.
  packagingNeedsStaff: boolean;
  // How the parcel was measured (snapshot, never recomputed later).
  parcelSource: string | null;
  parcelMeasurementsVerified: boolean;
  packagingProfileName: string | null;
  packagingWeightKg: number | null;
  contentsWeightGrams: number | null;
  autoPackagingNote: string | null;
  // Milestone 206.13: why automatic booking left this order for staff.
  autoBookingHeldReason: string | null;
  autoBookingHeldAt: Date | null;
  quote: { options: unknown[]; quotedAt: Date } | null;
  zeroTotal: boolean;
  packagingProfileId: string | null;
  packagingCost: number | null;
  packedAt: Date | null;
  readyForCollectionAt: Date | null;
  courierEstimatedCost: number | null;
  dispatchApprovedAt: Date | null;
  bookingInFlightAt: Date | null;
  bookingOutcomeUncertain: boolean;
  locker: { id: string; provider: string | null; name: string | null; address: string | null } | null;
  events: CourierEventOutput[];
  // Sum of the recorded product weights in this order (bundles counted by
  // their parts). A starting point for staff, never the booked weight.
  contents: ContentsEstimate;
  costs: DeliveryCostBreakdown;
  canApproveDispatch: boolean;
  courier: {
    connected: boolean;
    bookingEnabled: boolean;
    autoBookingEnabled: boolean;
    // Milestone 206.13: switches, release and both limits all allow it.
    autoBookingActive: boolean;
    // Milestone 206.15: OFF, PAUSED, PILOT_WAITING, PILOT_RUNNING or RELEASED.
    autoBookingStage: AutomationStage;
    lockerPickerEnabled: boolean;
    bookingCostLimit: number | null;
    dailyCourierSpendLimit: number | null;
  };
}

export interface DeliveryCostBreakdown {
  deliveryCharged: number;
  estimatedCourierCost: number | null;
  actualCourierCost: number | null;
  packagingCost: number | null;
  profitOrLoss: number | null;
  costExceedsCharge: boolean;
}

// Uses the actual courier cost when known, else the estimate. Profit or
// loss is only shown once at least one courier figure exists.
export function computeDeliveryCosts(input: { deliveryFee: number; estimated: number | null; actual: number | null; packaging: number | null }): DeliveryCostBreakdown {
  const courier = input.actual ?? input.estimated;
  const profitOrLoss = courier === null ? null : Math.round((input.deliveryFee - courier - (input.packaging ?? 0)) * 100) / 100;
  return {
    deliveryCharged: input.deliveryFee,
    estimatedCourierCost: input.estimated,
    actualCourierCost: input.actual,
    packagingCost: input.packaging,
    profitOrLoss,
    costExceedsCharge: courier !== null && courier + (input.packaging ?? 0) > input.deliveryFee,
  };
}

const num = (value: Prisma.Decimal | null | undefined) => (value ? value.toNumber() : null);

export async function getFulfilmentDetail(orderNumber: string, actorRole: CourierEventActor["role"]): Promise<FulfilmentDetail | null> {
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    select: {
      id: true,
      deliveryFee: true,
      total: true,
      paymentMethod: true,
      paymentStatus: true,
      lockerPickupPointId: true,
      lockerPickupPointProvider: true,
      lockerPickupPointName: true,
      lockerPickupPointAddress: true,
      deliveryMethod: true,
      courierShipmentParts: {
        orderBy: { partIndex: "asc" },
        select: {
          partIndex: true,
          parcelIndexes: true,
          status: true,
          serviceName: true,
          quotedCost: true,
          courierCost: true,
          trackingNumber: true,
          trackingUrl: true,
          parcelReferences: true,
          bookedAt: true,
          error: true,
          lastCourierStatus: true,
          lastCourierStatusAt: true,
          trackingStage: true,
          deliveredAt: true,
        },
      },
      shipping: {
        select: {
          parcelPlan: true,
          courierParcelReferences: true,
          courierParcelsDelivered: true,
          courierShipmentId: true,
          courierBookedAt: true,
          parcelWeightKg: true,
          parcelLengthCm: true,
          parcelWidthCm: true,
          parcelHeightCm: true,
          packagingProfileId: true,
          packagingCost: true,
          packedAt: true,
          readyForCollectionAt: true,
          courierEstimatedCost: true,
          courierCost: true,
          dispatchApprovedAt: true,
          bookingInFlightAt: true,
          bookingOutcomeUncertain: true,
          parcelSource: true,
          parcelMeasurementsVerified: true,
          packagingProfileName: true,
          packagingWeightKgSnapshot: true,
          contentsWeightGrams: true,
          autoPackagingNote: true,
          autoBookingHeldReason: true,
          autoBookingHeldAt: true,
          courierQuoteOptions: true,
          courierQuotedAt: true,
        },
      },
    },
  });
  if (!order || !order.shipping) return null;
  const s = order.shipping;
  const settings = await getCourierSettings();
  const parcelComplete = s.parcelWeightKg && s.parcelLengthCm && s.parcelWidthCm && s.parcelHeightCm;
  const plan = readParcelPlan(s);
  const parts = order.courierShipmentParts ?? [];
  const isCourier = order.deliveryMethod === DeliveryMethod.COURIER_DOOR || order.deliveryMethod === DeliveryMethod.COURIER_LOCKER;
  const shipmentGroups = !plan || !isCourier
    ? []
    : parts.some((p) => p.status === "BOOKED")
      ? parts.map((p) => [...p.parcelIndexes])
      : planShipments(plan.parcels.length, order.deliveryMethod === DeliveryMethod.COURIER_LOCKER, settings.lockerParcelsPerShipment);
  const quoteOptions = s.courierQuotedAt && Array.isArray(s.courierQuoteOptions) ? (s.courierQuoteOptions as { price?: unknown; unavailableReason?: unknown }[]) : [];
  const bookable = quoteOptions.filter((o) => !o.unavailableReason && Number.isFinite(Number(o.price))).map((o) => Number(o.price));
  const cheapestTotal = bookable.length ? Math.min(...bookable) : null;
  const deliveryFee = order.deliveryFee.toNumber();
  return {
    parcels: plan?.parcels ?? [],
    shipmentGroups,
    shipments: parts.map((p) => ({
      partIndex: p.partIndex,
      parcels: [...p.parcelIndexes],
      status: p.status,
      serviceName: p.serviceName,
      quotedCost: num(p.quotedCost),
      courierCost: num(p.courierCost),
      trackingNumber: p.trackingNumber,
      trackingUrl: p.trackingUrl,
      parcelReferences: Array.isArray(p.parcelReferences) ? (p.parcelReferences as unknown[]).map(String) : [],
      bookedAt: p.bookedAt,
      error: p.error,
      lastCourierStatus: p.lastCourierStatus,
      lastCourierStatusAt: p.lastCourierStatusAt,
      trackingStage: p.trackingStage,
      deliveredAt: p.deliveredAt,
    })),
    courierParcelReferences: Array.isArray(s.courierParcelReferences) ? (s.courierParcelReferences as unknown[]).map(String) : [],
    courierParcelsDelivered: Array.isArray(s.courierParcelsDelivered) ? (s.courierParcelsDelivered as unknown[]).map(String) : [],
    allocation: isCourier ? await allocationFor(order.id, s, parts) : { available: false, reason: "Not sent with a courier.", items: [] },
    quoteCheck: { cheapestTotal, exceedsDeliveryFee: cheapestTotal !== null && cheapestTotal + (num(s.packagingCost) ?? 0) > deliveryFee },
    lockerParcelsPerShipment: settings.lockerParcelsPerShipment,
    parcel: parcelComplete
      ? { weightKg: s.parcelWeightKg!.toNumber(), lengthCm: s.parcelLengthCm!.toNumber(), widthCm: s.parcelWidthCm!.toNumber(), heightCm: s.parcelHeightCm!.toNumber() }
      : null,
    parcelEstimate:
      s.parcelWeightKg || s.parcelLengthCm || s.parcelWidthCm || s.parcelHeightCm
        ? { weightKg: num(s.parcelWeightKg), lengthCm: num(s.parcelLengthCm), widthCm: num(s.parcelWidthCm), heightCm: num(s.parcelHeightCm) }
        : null,
    packagingNeedsStaff: s.parcelSource === null && Boolean(s.autoPackagingNote) && !s.packedAt,
    parcelSource: s.parcelSource,
    parcelMeasurementsVerified: s.parcelMeasurementsVerified,
    packagingProfileName: s.packagingProfileName,
    packagingWeightKg: num(s.packagingWeightKgSnapshot),
    contentsWeightGrams: s.contentsWeightGrams,
    autoPackagingNote: s.autoPackagingNote,
    autoBookingHeldReason: s.autoBookingHeldReason ?? null,
    autoBookingHeldAt: s.autoBookingHeldAt ?? null,
    quote: s.courierQuotedAt && Array.isArray(s.courierQuoteOptions) ? { options: s.courierQuoteOptions as unknown[], quotedAt: s.courierQuotedAt } : null,
    zeroTotal: order.total.toNumber() === 0 && order.paymentMethod === "MANUAL" && order.paymentStatus === PaymentStatus.PAID,
    packagingProfileId: s.packagingProfileId,
    packagingCost: num(s.packagingCost),
    packedAt: s.packedAt,
    readyForCollectionAt: s.readyForCollectionAt,
    courierEstimatedCost: num(s.courierEstimatedCost),
    dispatchApprovedAt: s.dispatchApprovedAt,
    bookingInFlightAt: s.bookingInFlightAt,
    bookingOutcomeUncertain: s.bookingOutcomeUncertain,
    locker: order.lockerPickupPointId
      ? { id: order.lockerPickupPointId, provider: order.lockerPickupPointProvider, name: order.lockerPickupPointName, address: order.lockerPickupPointAddress }
      : null,
    events: await listCourierEventsForOrder(order.id),
    contents: await estimateOrderContents(order.id),
    costs: computeDeliveryCosts({ deliveryFee: order.deliveryFee.toNumber(), estimated: num(s.courierEstimatedCost), actual: num(s.courierCost), packaging: num(s.packagingCost) }),
    canApproveDispatch: canApproveDispatch(actorRole, settings),
    courier: {
      connected: courierGuyConfig.enabled && Boolean(courierGuyConfig.apiKey),
      bookingEnabled: courierGuyConfig.enabled && courierGuyConfig.bookingEnabled,
      autoBookingEnabled: courierGuyConfig.enabled && courierGuyConfig.bookingEnabled && courierGuyConfig.autoBookingEnabled,
      autoBookingActive: isAutomaticBookingActive(settings),
      autoBookingStage: automationStage(settings),
      lockerPickerEnabled: isLockerPickerAvailable(),
      bookingCostLimit: settings.bookingCostLimit,
      dailyCourierSpendLimit: settings.dailyCourierSpendLimit,
    },
  };
}

// What staff may move between parcels. Only for the standard bag
// packaging, and never once a courier shipment is booked or in progress.
async function allocationFor(
  orderId: string,
  s: { courierShipmentId: string | null; courierBookedAt: Date | null; bookingInFlightAt: Date | null; bookingOutcomeUncertain: boolean; parcelPlan: unknown; packagingProfileId: string | null },
  parts: { status: string }[]
): Promise<FulfilmentDetail["allocation"]> {
  const lines = await loadPackLines(orderId);
  const items = countUnits(lines).map(({ unit, count }) => ({ key: unit.key ?? unit.label, label: unit.label, partOf: unit.partOf ?? null, quantity: count }));
  if (s.courierShipmentId || s.courierBookedAt || hasLockingParts(parts)) return { available: false, reason: "A courier shipment is booked, so the parcels are fixed.", items };
  if (s.bookingInFlightAt || s.bookingOutcomeUncertain) return { available: false, reason: "A booking attempt is in progress or unresolved.", items };
  const [profiles, storeDefault] = await Promise.all([loadProfilesForSelection(), loadStoreDefaultProfileId()]);
  const ids = [...new Set(lines.map((l) => l.defaultProfileId ?? storeDefault))];
  const bag = ids.length === 1 && ids[0] ? profiles.find((p) => p.id === ids[0] && p.packagingType === "FLEXIBLE") : undefined;
  const stored = s.packagingProfileId ? profiles.find((p) => p.id === s.packagingProfileId && p.packagingType === "FLEXIBLE") : undefined;
  if (!bag && !stored) return { available: false, reason: "Choosing parcels works with the standard flyer packaging. Enter measured parcels instead.", items };
  return { available: items.length > 0, reason: items.length > 0 ? null : "Nothing physical to pack.", items };
}

// --- Courier cost report ---------------------------------------------------------

export interface CourierCostRow {
  orderNumber: string;
  createdAt: Date;
  deliveryMethod: DeliveryMethod;
  costs: DeliveryCostBreakdown;
}

export interface CourierCostReport {
  month: string;
  rows: CourierCostRow[];
  totals: { deliveryCharged: number; estimatedCourierCost: number; actualCourierCost: number; packagingCost: number; profitOrLoss: number; ordersOverCharge: number };
}

export function parseReportMonth(raw: unknown, now: Date = new Date()): { month: string; start: Date; end: Date } {
  const fallback = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const month = typeof raw === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : fallback;
  const [year, m] = month.split("-").map(Number);
  return { month, start: new Date(Date.UTC(year!, m! - 1, 1)), end: new Date(Date.UTC(year!, m!, 1)) };
}

// Covers courier orders booked in the month (actual spend), plus paid
// courier orders not yet booked (so estimates show up early).
export async function getCourierCostReport(rawMonth: unknown): Promise<CourierCostReport> {
  const { month, start, end } = parseReportMonth(rawMonth);
  const orders = await prisma.order.findMany({
    where: {
      deliveryMethod: courierMethods,
      OR: [{ shipping: { is: { courierBookedAt: { gte: start, lt: end } } } }, { createdAt: { gte: start, lt: end }, paymentStatus: PaymentStatus.PAID }],
    },
    orderBy: { createdAt: "asc" },
    select: {
      orderNumber: true,
      createdAt: true,
      deliveryMethod: true,
      deliveryFee: true,
      shipping: { select: { courierCost: true, courierEstimatedCost: true, packagingCost: true } },
    },
  });

  const rows = orders.map((order) => ({
    orderNumber: order.orderNumber,
    createdAt: order.createdAt,
    deliveryMethod: order.deliveryMethod,
    costs: computeDeliveryCosts({
      deliveryFee: order.deliveryFee.toNumber(),
      estimated: num(order.shipping?.courierEstimatedCost),
      actual: num(order.shipping?.courierCost),
      packaging: num(order.shipping?.packagingCost),
    }),
  }));

  const round = (value: number) => Math.round(value * 100) / 100;
  const totals = rows.reduce(
    (acc, row) => ({
      deliveryCharged: acc.deliveryCharged + row.costs.deliveryCharged,
      estimatedCourierCost: acc.estimatedCourierCost + (row.costs.estimatedCourierCost ?? 0),
      actualCourierCost: acc.actualCourierCost + (row.costs.actualCourierCost ?? 0),
      packagingCost: acc.packagingCost + (row.costs.packagingCost ?? 0),
      profitOrLoss: acc.profitOrLoss + (row.costs.profitOrLoss ?? 0),
      ordersOverCharge: acc.ordersOverCharge + (row.costs.costExceedsCharge ? 1 : 0),
    }),
    { deliveryCharged: 0, estimatedCourierCost: 0, actualCourierCost: 0, packagingCost: 0, profitOrLoss: 0, ordersOverCharge: 0 }
  );

  return {
    month,
    rows,
    totals: {
      deliveryCharged: round(totals.deliveryCharged),
      estimatedCourierCost: round(totals.estimatedCourierCost),
      actualCourierCost: round(totals.actualCourierCost),
      packagingCost: round(totals.packagingCost),
      profitOrLoss: round(totals.profitOrLoss),
      ordersOverCharge: totals.ordersOverCharge,
    },
  };
}

// --- Integration status (Courier Settings page) ----------------------------------

export interface CourierIntegrationStatus {
  connected: boolean;
  apiKeyConfigured: boolean;
  mode: "sandbox" | "production" | "unknown";
  baseUrlHost: string | null;
  flags: { quotes: boolean; booking: boolean; autoBooking: boolean; statusSync: boolean; lockerPicker: boolean };
  dispatchAddress: { company: string | null; streetAddress: string | null; localArea: string | null; city: string | null; zone: string | null; code: string | null };
  dispatchContactConfigured: boolean;
  approvedServiceCodes: string[];
  lockerServiceCodes: string[];
  webhook: { secretConfigured: boolean; url: string; lastEventAt: Date | null };
  recentErrors: { orderNumber: string; type: string; message: string; createdAt: Date }[];
}

// Fixed public address; the secret travels only in the Authorization header.
const COURIER_WEBHOOK_URL = "https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event";

function modeForBaseUrl(baseUrl: string): { mode: CourierIntegrationStatus["mode"]; host: string | null } {
  try {
    const host = new URL(baseUrl).host;
    return { mode: /sandbox|staging|test/i.test(host) ? "sandbox" : "production", host };
  } catch {
    return { mode: "unknown", host: null };
  }
}

export async function getCourierIntegrationStatus(): Promise<CourierIntegrationStatus> {
  const { mode, host } = modeForBaseUrl(courierGuyConfig.baseUrl);
  const [lastWebhook, recent] = await Promise.all([
    prisma.courierEvent.findFirst({ where: { type: "COURIER_STATUS" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    prisma.courierEvent.findMany({
      where: { type: { in: ["BOOKING_FAILED", "BOOKING_UNCERTAIN", "AUTO_BOOKING_SKIPPED", "COST_LIMIT_BLOCKED", "COST_DIFFERENCE"] } },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: { type: true, message: true, createdAt: true, order: { select: { orderNumber: true } } },
    }),
  ]);
  const c = courierGuyConfig.collection;
  return {
    connected: courierGuyConfig.enabled && Boolean(courierGuyConfig.apiKey),
    apiKeyConfigured: Boolean(courierGuyConfig.apiKey),
    mode,
    baseUrlHost: host,
    flags: {
      quotes: courierGuyConfig.enabled,
      booking: courierGuyConfig.enabled && courierGuyConfig.bookingEnabled,
      autoBooking: courierGuyConfig.enabled && courierGuyConfig.bookingEnabled && courierGuyConfig.autoBookingEnabled,
      statusSync: courierGuyConfig.statusSyncEnabled,
      lockerPicker: isLockerPickerAvailable(),
    },
    dispatchAddress: {
      company: c.company ?? null,
      streetAddress: c.streetAddress ?? null,
      localArea: c.localArea ?? null,
      city: c.city ?? null,
      zone: c.zone ?? null,
      code: c.code ?? null,
    },
    dispatchContactConfigured: Boolean(courierGuyConfig.collectionContact.name && (courierGuyConfig.collectionContact.phone || courierGuyConfig.collectionContact.email)),
    approvedServiceCodes: courierGuyConfig.autoBookingServiceCodes,
    lockerServiceCodes: courierGuyConfig.lockerServiceCodes,
    webhook: {
      secretConfigured: Boolean(courierGuyConfig.webhookSecret),
      url: COURIER_WEBHOOK_URL,
      lastEventAt: lastWebhook?.createdAt ?? null,
    },
    recentErrors: recent.map((row) => ({ orderNumber: row.order.orderNumber, type: row.type, message: row.message, createdAt: row.createdAt })),
  };
}
