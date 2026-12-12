// Milestone 206: the admin fulfilment workflow around the existing Courier
// Guy integration. Payment status and fulfilment status stay separate:
// nothing here ever changes paymentStatus.

import { DeliveryMethod, FulfilmentStatus, OrderStatus, PaymentStatus, Prisma } from "@prisma/client";
import { courierGuyConfig } from "../config/courierGuy.js";
import { prisma } from "../config/prisma.js";
import * as notificationEngine from "./notificationEngine.service.js";
import { renderCollectionReadyEmail } from "./email/emailTemplates.js";
import { estimateOrderContents, type ContentsEstimate } from "./productMeasurements.service.js";
import { applyAutomaticPackaging } from "./packaging.service.js";
import { autoBookAfterPacking, autoQuoteForOrder, isPaidForFulfilment, BOOKING_IN_FLIGHT_STALE_MS, isDigitalOnlyOrder, isLockerPickerAvailable } from "./courierGuy.service.js";
import {
  canApproveDispatch,
  getCourierSettings,
  listCourierEventsForOrder,
  parseParcelMeasurements,
  recordCourierEvent,
  type CourierEventActor,
  type CourierEventOutput,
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
        },
      },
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
  confirmPacked?: unknown;
}

function hasMeasurements(input: RecordParcelInput): boolean {
  return [input.weightKg, input.lengthCm, input.widthCm, input.heightCm].some((v) => v !== undefined && v !== null && v !== "");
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
  if (order.shipping!.courierShipmentId || order.shipping!.courierBookedAt || order.shipping!.trackingNumber) {
    throw new FulfilmentError("This order is already booked with the courier, so its parcel details can't change.", 409);
  }
  if (order.shipping!.bookingInFlightAt || order.shipping!.bookingOutcomeUncertain) {
    throw new FulfilmentError("A booking attempt for this order is in progress or unresolved. Reconcile it first.", 409);
  }

  const confirmPacked = input.confirmPacked === true;
  const now = new Date();
  const packedData = confirmPacked ? { packedAt: now, packedByAdminUserId: actor.adminUserId, status: FulfilmentStatus.PACKING } : {};
  const orderPacked =
    confirmPacked && order.fulfilmentStatus === FulfilmentStatus.NOT_STARTED
      ? [prisma.order.update({ where: { id: order.id }, data: { fulfilmentStatus: FulfilmentStatus.PACKING } })]
      : [];

  if (!hasMeasurements(input)) {
    if (!confirmPacked) throw new FulfilmentError("Enter the packed weight and outside size, or confirm the order is packed.", 400);
    const s = order.shipping!;
    const automatic = s.parcelSource === "AUTO_STANDARD" || s.parcelSource === "AUTO_CAPACITY";
    const complete = Boolean(s.parcelWeightKg && s.parcelLengthCm && s.parcelWidthCm && s.parcelHeightCm);
    if (!automatic && !(complete && s.parcelMeasurementsVerified)) {
      throw new FulfilmentError("This order has no packaging chosen yet. Weigh and measure the packed parcel and enter it.", 400);
    }
    const verified = complete && s.parcelMeasurementsVerified;
    await prisma.$transaction([prisma.shipping.update({ where: { orderId: order.id }, data: packedData }), ...orderPacked]);
    await recordCourierEvent({
      orderId: order.id,
      type: "PACKED",
      source: "ADMIN",
      message: verified
        ? "Order confirmed packed using the automatically chosen packaging and measurements."
        : "Order confirmed packed. The parcel measurements are still an unverified estimate, so courier booking stays blocked until they are verified.",
      actor,
    });
    void autoBookAfterPacking(order.orderNumber).catch(() => {});
    return { orderNumber: order.orderNumber, parcel: null, packed: true };
  }

  let profile: { id: string; name: string; packagingCost: Prisma.Decimal | null; packagingWeightKg: Prisma.Decimal | null } | null = null;
  if (typeof input.packagingProfileId === "string" && input.packagingProfileId) {
    profile = await prisma.packagingProfile.findFirst({
      where: { id: input.packagingProfileId, isActive: true },
      select: { id: true, name: true, packagingCost: true, packagingWeightKg: true },
    });
    if (!profile) throw new FulfilmentError("That packaging profile was not found or is inactive.", 400);
  }

  const parcel = parseParcelMeasurements(
    { weightKg: input.weightKg, lengthCm: input.lengthCm, widthCm: input.widthCm, heightCm: input.heightCm },
    FulfilmentError
  );

  await prisma.$transaction([
    prisma.shipping.update({
      where: { orderId: order.id },
      data: {
        parcelWeightKg: new Prisma.Decimal(parcel.weightKg),
        parcelLengthCm: new Prisma.Decimal(parcel.lengthCm),
        parcelWidthCm: new Prisma.Decimal(parcel.widthCm),
        parcelHeightCm: new Prisma.Decimal(parcel.heightCm),
        packagingProfileId: profile?.id ?? null,
        packagingCost: profile?.packagingCost ?? null,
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

  const summary = `${parcel.weightKg} kg, ${parcel.lengthCm} x ${parcel.widthCm} x ${parcel.heightCm} cm`;
  await recordCourierEvent({ orderId: order.id, type: "PARCEL_RECORDED", source: "ADMIN", message: `Parcel measured by staff: ${summary}.`, actor });
  if (confirmPacked) {
    await recordCourierEvent({ orderId: order.id, type: "PACKED", source: "ADMIN", message: "Order confirmed packed and ready for dispatch approval.", actor });
    void autoBookAfterPacking(order.orderNumber).catch(() => {});
  }
  void autoQuoteForOrder(order.orderNumber).catch(() => {});
  return { orderNumber: order.orderNumber, parcel, packed: confirmPacked };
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
  if (order.shipping!.courierShipmentId || order.shipping!.courierBookedAt) throw new FulfilmentError("This order is already booked, so its locker can't change.", 409);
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
  if (!isPaidForFulfilment({ paymentStatus: order.paymentStatus, paymentMethod: order.paymentMethod, total: order.total.toNumber() })) {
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

  if (input.outcome === "NOT_CREATED") {
    await prisma.shipping.update({ where: { orderId: order.id }, data: { bookingOutcomeUncertain: false, bookingInFlightAt: null } });
    await recordCourierEvent({ orderId: order.id, type: "BOOKING_RECONCILED", source: "ADMIN", message: "Checked the Courier Guy portal: no shipment was created. Booking can be retried.", actor });
    return { orderNumber, outcome: "NOT_CREATED" as const };
  }

  if (input.outcome === "CREATED") {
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
const active: Prisma.OrderWhereInput = { status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] } };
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

export interface FulfilmentDetail {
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
  courier: { connected: boolean; bookingEnabled: boolean; autoBookingEnabled: boolean; lockerPickerEnabled: boolean; bookingCostLimit: number | null };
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
      shipping: {
        select: {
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
  return {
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
      lockerPickerEnabled: isLockerPickerAvailable(),
      bookingCostLimit: settings.bookingCostLimit,
    },
  };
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
    webhook: {
      secretConfigured: Boolean(courierGuyConfig.webhookSecret),
      url: COURIER_WEBHOOK_URL,
      lastEventAt: lastWebhook?.createdAt ?? null,
    },
    recentErrors: recent.map((row) => ({ orderNumber: row.order.orderNumber, type: row.type, message: row.message, createdAt: row.createdAt })),
  };
}
