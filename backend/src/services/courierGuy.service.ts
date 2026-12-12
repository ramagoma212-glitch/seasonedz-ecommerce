// Courier Guy (ShipLogic) integration: quotes, approved booking,
// waybills, locker search and post-payment preparation.
//
// History: Milestone 108 (quotes), 112 (manual booking), 139/141
// (automatic booking, quote-first), Milestone 206 (this rework):
//   - No default parcel. Quotes and bookings use the real weight and
//     size staff recorded on the order's Shipping row.
//   - Booking needs a PAID order, a packed parcel, an authorised
//     approval (or the separately enabled automatic path), and an atomic
//     claim on the Shipping row so two clicks can never book twice.
//   - A booking whose outcome is unknown (timeout, 5xx, unreadable 2xx)
//     is marked uncertain and blocks every retry until staff reconcile
//     it against the Courier Guy portal.
//   - Customer Collection and digital-only orders are never booked.
//
// Every network call is gated by env flags that default to false
// (COURIER_GUY_ENABLED, COURIER_GUY_BOOKING_ENABLED,
// COURIER_GUY_AUTO_BOOKING_ENABLED, COURIER_GUY_LOCKER_PICKER_ENABLED).
//
// Field names marked "unverified" (pickup points, labels) follow
// ShipLogic's public naming but could not be checked against the live
// documentation, which refuses automated readers; they must be confirmed
// with the real account before the related flag is switched on. Response
// parsing is defensive throughout and fails safe, never guessing.

import { DeliveryMethod, FulfilmentStatus, OrderStatus, PaymentMethod, PaymentStatus, Prisma, ProductType } from "@prisma/client";
import { courierGuyConfig } from "../config/courierGuy.js";
import { isProduction } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import * as notificationEngine from "./notificationEngine.service.js";
import { renderShipmentDispatchedEmail } from "./email/emailTemplates.js";
import { canApproveDispatch, getCourierSettings, recordCourierEvent, type CourierEventActor } from "./courierSettings.service.js";

export class CourierQuoteError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "CourierQuoteError";
    this.statusCode = statusCode;
  }
}

export class CourierBookingError extends Error {
  statusCode: number;
  code?: string;

  constructor(message: string, statusCode = 400, code?: string) {
    super(message);
    this.name = "CourierBookingError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class CourierLockerError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "CourierLockerError";
    this.statusCode = statusCode;
  }
}

const REQUEST_TIMEOUT_MS = 10_000;
const BOOKING_REQUEST_TIMEOUT_MS = 15_000;
const MAX_SERVICE_FIELD_LENGTH = 200;
// A claim older than this means the process died mid-booking: treated as
// an uncertain outcome, never silently released.
export const BOOKING_IN_FLIGHT_STALE_MS = 2 * 60 * 1000;
// Automatic booking never touches orders placed before this milestone
// went live, so none of the historical orders can be booked by itself.
export const AUTO_BOOKING_EARLIEST_ORDER_DATE = new Date("2026-12-12T22:00:00.000Z");
// A booking whose real charge differs from the quote by more than this
// (in rand, or as a fraction of the quote) is flagged for the owner.
const COST_DIFFERENCE_ABSOLUTE = 5;
const COST_DIFFERENCE_RATIO = 0.1;

export interface QuoteOption {
  serviceName: string;
  serviceLevelCode: string | null;
  serviceLevelId: string | null;
  price: number;
  etaFrom: string | number | null;
  etaTo: string | number | null;
  providerReference: string | null;
  rawProvider?: unknown;
}

export interface QuoteResult {
  options: QuoteOption[];
  message?: string;
  parcel?: { weightKg: number; lengthCm: number; widthCm: number; heightCm: number };
  bookingCostLimit?: number | null;
}

// --- Shared order shape and validation ---------------------------------------

const courierOrderSelect = {
  id: true,
  orderNumber: true,
  createdAt: true,
  customerFirstName: true,
  customerLastName: true,
  customerEmail: true,
  customerPhone: true,
  status: true,
  paymentStatus: true,
  paymentMethod: true,
  total: true,
  fulfilmentStatus: true,
  deliveryMethod: true,
  deliveryFee: true,
  deliveryStreetAddress: true,
  deliverySuburb: true,
  deliveryCity: true,
  deliveryProvince: true,
  deliveryPostalCode: true,
  deliveryCountry: true,
  lockerPickupPointId: true,
  lockerPickupPointProvider: true,
  lockerPickupPointName: true,
  latestPreorderReleaseAt: true,
  items: { select: { productType: true } },
  shipping: {
    select: {
      id: true,
      trackingNumber: true,
      courierShipmentId: true,
      courierBookedAt: true,
      parcelWeightKg: true,
      parcelLengthCm: true,
      parcelWidthCm: true,
      parcelHeightCm: true,
      parcelMeasurementsVerified: true,
      packedAt: true,
      bookingInFlightAt: true,
      bookingOutcomeUncertain: true,
    },
  },
} satisfies Prisma.OrderSelect;

type CourierOrder = Prisma.OrderGetPayload<{ select: typeof courierOrderSelect }>;

async function loadCourierOrder(orderNumber: string): Promise<CourierOrder | null> {
  return prisma.order.findUnique({ where: { orderNumber }, select: courierOrderSelect });
}

export interface OrderDeliveryFields {
  customerFirstName: string;
  customerLastName: string;
  deliveryStreetAddress: string | null;
  deliverySuburb: string | null;
  deliveryCity: string | null;
  deliveryProvince: string | null;
  deliveryPostalCode: string | null;
  deliveryCountry: string;
}

interface CourierErrorConstructor {
  new (message: string, statusCode?: number): Error & { statusCode: number };
}

// South Africa is the only country this business ships within.
function toCountryCode(country: string): string {
  const trimmed = country.trim();
  if (trimmed.toLowerCase() === "south africa") return "ZA";
  if (/^[A-Za-z]{2}$/.test(trimmed)) return trimmed.toUpperCase();
  return trimmed;
}

function validateOrderDeliveryAddress(order: OrderDeliveryFields, ErrorClass: CourierErrorConstructor) {
  const missing: string[] = [];
  if (!order.deliveryStreetAddress?.trim()) missing.push("street address");
  if (!order.deliverySuburb?.trim()) missing.push("suburb");
  if (!order.deliveryCity?.trim()) missing.push("city");
  if (!order.deliveryProvince?.trim()) missing.push("province");
  if (!order.deliveryPostalCode?.trim()) missing.push("postal code");
  if (!order.deliveryCountry?.trim()) missing.push("country");

  if (missing.length > 0) {
    throw new ErrorClass(`This order's delivery address is missing: ${missing.join(", ")}.`, 400);
  }
}

function missingConnectionConfig(): string[] {
  const missing: string[] = [];
  if (!courierGuyConfig.apiKey) missing.push("API key");
  if (!courierGuyConfig.collection.company) missing.push("collection company");
  if (!courierGuyConfig.collection.streetAddress) missing.push("collection street address");
  if (!courierGuyConfig.collection.localArea) missing.push("collection local area");
  if (!courierGuyConfig.collection.city) missing.push("collection city");
  if (!courierGuyConfig.collection.zone) missing.push("collection zone");
  if (!courierGuyConfig.collection.code) missing.push("collection postal code");
  return missing;
}

function buildCollectionAddress() {
  const { collection } = courierGuyConfig;
  return {
    company: collection.company,
    street_address: collection.streetAddress,
    local_area: collection.localArea,
    city: collection.city,
    zone: collection.zone,
    country: collection.country,
    code: collection.code,
    type: collection.type,
  };
}

function buildDeliveryAddress(order: OrderDeliveryFields) {
  return {
    company: `${order.customerFirstName} ${order.customerLastName}`.trim(),
    street_address: order.deliveryStreetAddress,
    local_area: order.deliverySuburb,
    city: order.deliveryCity,
    zone: order.deliveryProvince,
    country: toCountryCode(order.deliveryCountry),
    code: order.deliveryPostalCode,
    type: "residential",
  };
}

// Door delivery sends the verified address; locker delivery sends the
// chosen pickup point (field names unverified, see header).
function buildDestination(order: CourierOrder, ErrorClass: CourierErrorConstructor): Record<string, unknown> {
  if (order.deliveryMethod === DeliveryMethod.COURIER_LOCKER) {
    if (!order.lockerPickupPointId) {
      throw new ErrorClass("Choose the customer's Courier Guy locker for this order before quoting or booking.", 400);
    }
    const destination: Record<string, unknown> = { delivery_pickup_point_id: order.lockerPickupPointId };
    if (order.lockerPickupPointProvider) destination.delivery_pickup_point_provider = order.lockerPickupPointProvider;
    return destination;
  }
  validateOrderDeliveryAddress(order, ErrorClass);
  return { delivery_address: buildDeliveryAddress(order) };
}

interface StoredParcel {
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
}

function storedParcel(order: CourierOrder): StoredParcel | null {
  const s = order.shipping;
  if (!s || !s.parcelWeightKg || !s.parcelLengthCm || !s.parcelWidthCm || !s.parcelHeightCm) return null;
  return {
    weightKg: s.parcelWeightKg.toNumber(),
    lengthCm: s.parcelLengthCm.toNumber(),
    widthCm: s.parcelWidthCm.toNumber(),
    heightCm: s.parcelHeightCm.toNumber(),
  };
}

function buildParcels(parcel: StoredParcel) {
  return [
    {
      submitted_length_cm: parcel.lengthCm,
      submitted_width_cm: parcel.widthCm,
      submitted_height_cm: parcel.heightCm,
      submitted_weight_kg: parcel.weightKg,
    },
  ];
}

export function isDigitalOnlyOrder(items: { productType: ProductType }[]): boolean {
  return !items.some((item) => item.productType === ProductType.PHYSICAL);
}

// --- Response normalisation ----------------------------------------------------

function findArray(raw: unknown, keys: string[]): unknown[] | null {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(obj[key])) return obj[key] as unknown[];
    }
  }
  return null;
}

function pickFirst(obj: Record<string, unknown>, paths: string[]): unknown {
  for (const path of paths) {
    let value: unknown = obj;
    for (const segment of path.split(".")) {
      if (value && typeof value === "object") {
        value = (value as Record<string, unknown>)[segment];
      } else {
        value = undefined;
        break;
      }
    }
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function mapRateEntry(entry: unknown): QuoteOption | null {
  if (!entry || typeof entry !== "object") return null;
  const obj = entry as Record<string, unknown>;

  const serviceNameRaw = pickFirst(obj, ["service_level.name", "serviceName", "name", "service.name", "description"]);
  const priceRaw = pickFirst(obj, ["rate", "total_charge", "total", "price", "charge"]);

  const serviceName = typeof serviceNameRaw === "string" ? serviceNameRaw : undefined;
  const price = typeof priceRaw === "number" ? priceRaw : Number(priceRaw);
  if (!serviceName || !Number.isFinite(price)) return null;

  const serviceLevelCodeRaw = pickFirst(obj, ["service_level.code", "serviceLevelCode", "code"]);
  const serviceLevelIdRaw = pickFirst(obj, ["service_level.id", "serviceLevelId", "id"]);
  const etaFromRaw = pickFirst(obj, ["transit_days_min", "eta_from", "min_transit_days", "delivery_date_from"]);
  const etaToRaw = pickFirst(obj, ["transit_days_max", "eta_to", "max_transit_days", "delivery_date_to", "transit_days"]);
  const referenceRaw = pickFirst(obj, ["reference", "rate_id", "service_level.id", "id"]);

  const option: QuoteOption = {
    serviceName,
    serviceLevelCode: typeof serviceLevelCodeRaw === "string" ? serviceLevelCodeRaw : null,
    serviceLevelId: serviceLevelIdRaw !== undefined ? String(serviceLevelIdRaw) : null,
    price,
    etaFrom: typeof etaFromRaw === "string" || typeof etaFromRaw === "number" ? etaFromRaw : null,
    etaTo: typeof etaToRaw === "string" || typeof etaToRaw === "number" ? etaToRaw : null,
    providerReference: referenceRaw !== undefined ? String(referenceRaw) : null,
  };
  if (!isProduction) option.rawProvider = entry;
  return option;
}

export function normalizeQuoteResponse(raw: unknown): QuoteResult {
  const rateArray = findArray(raw, ["rates", "data", "results"]);
  if (rateArray === null) {
    throw new CourierQuoteError("Courier Guy returned a response this quote feature doesn't recognise yet. No quote could be shown.", 502);
  }
  const options = rateArray.map(mapRateEntry).filter((option): option is QuoteOption => option !== null);
  if (options.length === 0) {
    return { options: [], message: "No courier quote options were returned for this destination and parcel." };
  }
  return { options };
}

// --- Quotes ----------------------------------------------------------------------

export interface GetCourierQuoteInput {
  declaredValue?: unknown;
}

async function requestRates(order: CourierOrder, parcel: StoredParcel, declaredValue?: number): Promise<QuoteResult> {
  const body: Record<string, unknown> = {
    collection_address: buildCollectionAddress(),
    ...buildDestination(order, CourierQuoteError),
    parcels: buildParcels(parcel),
  };
  if (declaredValue !== undefined) body.declared_value = declaredValue;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${courierGuyConfig.baseUrl}/rates`, {
      method: "POST",
      headers: { Authorization: `Bearer ${courierGuyConfig.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    throw new CourierQuoteError("Could not reach Courier Guy. Please try again shortly.", 502);
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    throw new CourierQuoteError(`Courier Guy rate request failed (${response.status}).`, 502);
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new CourierQuoteError("Courier Guy returned a response that could not be read.", 502);
  }
  return normalizeQuoteResponse(json);
}

function parseDeclaredValue(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new CourierQuoteError("declaredValue must be a non-negative number.");
  return value;
}

// Keeps the latest quote on the order so staff see prices without asking
// again. Display only: booking always re-quotes on the server.
async function storeQuote(orderId: string, result: QuoteResult): Promise<void> {
  const options = result.options.map(({ rawProvider: _raw, ...option }) => option);
  await prisma.shipping.update({
    where: { orderId },
    data: { courierQuoteOptions: options as unknown as Prisma.InputJsonValue, courierQuotedAt: new Date() },
  });
}

function courierConnectionReady(): boolean {
  return courierGuyConfig.enabled && missingConnectionConfig().length === 0;
}

// Milestone 206.1: fetches and stores a quote once the parcel is known,
// when the connection is configured. Read-only towards Courier Guy (no
// booking, no charge). Never throws.
export async function autoQuoteForOrder(orderNumber: string): Promise<void> {
  if (!courierConnectionReady()) return;
  try {
    const order = await loadCourierOrder(orderNumber);
    if (!order || order.deliveryMethod === DeliveryMethod.COLLECTION || isDigitalOnlyOrder(order.items)) return;
    const parcel = storedParcel(order);
    // An unverified estimate may be quoted (shown as an estimate); booking
    // still needs verified measurements and fetches its own fresh quote.
    if (!parcel || !order.shipping) return;
    if (order.shipping.courierShipmentId || order.shipping.courierBookedAt) return;
    if (order.deliveryMethod === DeliveryMethod.COURIER_LOCKER && !order.lockerPickupPointId) {
      await recordCourierEvent({ orderId: order.id, type: "QUOTE_SKIPPED", source: "SYSTEM", message: "Quote waits until the customer's locker is chosen." });
      return;
    }
    const result = await requestRates(order, parcel);
    await storeQuote(order.id, result);
    await recordCourierEvent({ orderId: order.id, type: "QUOTE_REQUESTED", source: "SYSTEM", message: `Quote fetched automatically: ${result.options.length} option(s).` });
  } catch (error) {
    console.warn(`[courier-guy] automatic quote failed for order=${orderNumber}: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

export async function getCourierQuote(orderNumber: string, input: GetCourierQuoteInput = {}): Promise<QuoteResult> {
  if (!courierGuyConfig.enabled) {
    throw new CourierQuoteError("Courier quote is not enabled yet.", 503);
  }
  const missingConfig = missingConnectionConfig();
  if (missingConfig.length > 0) {
    throw new CourierQuoteError(`Courier Guy is enabled but not fully configured. Missing: ${missingConfig.join(", ")}.`, 500);
  }

  const order = await loadCourierOrder(orderNumber);
  if (!order) throw new CourierQuoteError(`Order not found: ${orderNumber}`, 404);
  if (order.deliveryMethod === DeliveryMethod.COLLECTION) {
    throw new CourierQuoteError("Customer collection orders are never sent with a courier.", 400);
  }
  if (isDigitalOnlyOrder(order.items)) {
    throw new CourierQuoteError("Digital-only orders have nothing to deliver.", 400);
  }

  const parcel = storedParcel(order);
  if (!parcel) {
    throw new CourierQuoteError("Record the real parcel weight and size for this order before getting a quote.", 400);
  }

  const result = await requestRates(order, parcel, parseDeclaredValue(input.declaredValue));
  await storeQuote(order.id, result);
  const settings = await getCourierSettings();
  void recordCourierEvent({
    orderId: order.id,
    type: "QUOTE_REQUESTED",
    source: "ADMIN",
    message: `Quote requested: ${result.options.length} option(s) returned.`,
  });
  return { ...result, parcel, bookingCostLimit: settings.bookingCostLimit };
}

// --- Booking rules (pure, unit-tested) --------------------------------------------

// A positive-total order counts as paid only once its payment is PAID. A
// zero-total order counts only when the server itself created it as a
// fully discounted order (paymentMethod MANUAL and PAID), so an unpaid
// order can never slip through by looking "free".
export function isPaidForFulfilment(order: { paymentStatus: PaymentStatus; paymentMethod: PaymentMethod; total: number }): boolean {
  if (order.paymentStatus !== PaymentStatus.PAID) return false;
  if (order.total > 0) return true;
  return order.paymentMethod === PaymentMethod.MANUAL;
}

export interface BookabilityState {
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  total: number;
  deliveryMethod: DeliveryMethod;
  digitalOnly: boolean;
  hasBooking: boolean;
  outcomeUncertain: boolean;
  inFlightAt: Date | null;
  parcelRecorded: boolean;
  // Measurements come from verified product and packaging data, or were
  // confirmed by staff. Unverified estimates can never be booked.
  parcelVerified: boolean;
  packed: boolean;
  lockerChosen: boolean;
  preorderHoldUntil: Date | null;
}

export interface BlockReason {
  message: string;
  statusCode: number;
  code: string;
}

export function bookingBlockReason(state: BookabilityState, now: Date = new Date()): BlockReason | null {
  if (state.orderStatus === OrderStatus.CANCELLED || state.orderStatus === OrderStatus.REFUNDED) {
    return { message: "Cancelled or refunded orders cannot be booked.", statusCode: 400, code: "ORDER_TERMINAL" };
  }
  if (state.deliveryMethod === DeliveryMethod.COLLECTION) {
    return { message: "Customer collection orders are never sent with a courier.", statusCode: 400, code: "COLLECTION" };
  }
  if (state.digitalOnly) {
    return { message: "Digital-only orders have nothing to deliver.", statusCode: 400, code: "DIGITAL_ONLY" };
  }
  if (!isPaidForFulfilment({ paymentStatus: state.paymentStatus, paymentMethod: state.paymentMethod, total: state.total })) {
    return { message: "Only paid orders can be booked with a courier.", statusCode: 400, code: "NOT_PAID" };
  }
  if (state.hasBooking) {
    return { message: "This order already has a courier booking. Booking again is not allowed.", statusCode: 409, code: "ALREADY_BOOKED" };
  }
  if (state.outcomeUncertain) {
    return {
      message: "A previous booking attempt has an unknown outcome. Check the Courier Guy portal and reconcile it on this page before booking again.",
      statusCode: 409,
      code: "OUTCOME_UNCERTAIN",
    };
  }
  if (state.inFlightAt) {
    const stale = now.getTime() - state.inFlightAt.getTime() > BOOKING_IN_FLIGHT_STALE_MS;
    return stale
      ? {
          message: "A previous booking attempt did not finish. Check the Courier Guy portal and reconcile it on this page before booking again.",
          statusCode: 409,
          code: "OUTCOME_UNCERTAIN",
        }
      : { message: "A booking for this order is already in progress.", statusCode: 409, code: "IN_PROGRESS" };
  }
  if (!state.parcelRecorded || !state.packed) {
    return { message: "Record the real parcel weight and size and confirm the order is packed before booking.", statusCode: 400, code: "NOT_PACKED" };
  }
  if (!state.parcelVerified) {
    return { message: "The parcel measurements are not verified. Confirm the packed weight and size before booking.", statusCode: 400, code: "PARCEL_UNVERIFIED" };
  }
  if (state.deliveryMethod === DeliveryMethod.COURIER_LOCKER && !state.lockerChosen) {
    return { message: "Choose the customer's Courier Guy locker for this order before booking.", statusCode: 400, code: "NO_LOCKER" };
  }
  if (state.preorderHoldUntil && now < state.preorderHoldUntil) {
    return {
      message: `This order contains a preorder item not yet available until ${state.preorderHoldUntil.toISOString()}. Courier booking is blocked until then.`,
      statusCode: 409,
      code: "PREORDER_HOLD",
    };
  }
  return null;
}

function bookabilityStateFor(order: CourierOrder): BookabilityState {
  const s = order.shipping;
  return {
    orderStatus: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    total: order.total.toNumber(),
    deliveryMethod: order.deliveryMethod,
    digitalOnly: isDigitalOnlyOrder(order.items),
    hasBooking: Boolean(s && (s.trackingNumber || s.courierShipmentId || s.courierBookedAt)),
    outcomeUncertain: Boolean(s?.bookingOutcomeUncertain),
    inFlightAt: s?.bookingInFlightAt ?? null,
    parcelRecorded: storedParcel(order) !== null,
    parcelVerified: Boolean(s?.parcelMeasurementsVerified),
    packed: Boolean(s?.packedAt),
    lockerChosen: Boolean(order.lockerPickupPointId),
    preorderHoldUntil: order.latestPreorderReleaseAt,
  };
}

export type CostLimitDecision = "OK" | "NEEDS_CONFIRMATION" | "BLOCKED";

// Manual approvals above the limit need an explicit second confirmation;
// automatic booking never runs without a limit and never exceeds it.
export function costLimitDecision(estimatedCost: number, limit: number | null, confirmedOverLimit: boolean, automatic: boolean): CostLimitDecision {
  if (automatic) {
    if (limit === null) return "BLOCKED";
    return estimatedCost > limit ? "BLOCKED" : "OK";
  }
  if (limit !== null && estimatedCost > limit && !confirmedOverLimit) return "NEEDS_CONFIRMATION";
  return "OK";
}

export function isSignificantCostDifference(estimated: number, actual: number): boolean {
  const difference = Math.abs(actual - estimated);
  return difference > COST_DIFFERENCE_ABSOLUTE && difference > estimated * COST_DIFFERENCE_RATIO;
}

// --- Booking ---------------------------------------------------------------------

export interface BookCourierShipmentInput {
  serviceLevelCode?: unknown;
  serviceLevelId?: unknown;
  confirmOverCostLimit?: unknown;
  specialInstructionsCollection?: unknown;
  specialInstructionsDelivery?: unknown;
}

export interface BookingResult {
  orderNumber: string;
  fulfilmentStatus: FulfilmentStatus;
  shipping: {
    status: FulfilmentStatus;
    courierName: string | null;
    courierProvider: string | null;
    courierShipmentId: string | null;
    courierServiceCode: string | null;
    courierServiceName: string | null;
    courierCost: Prisma.Decimal | null;
    courierEstimatedCost: Prisma.Decimal | null;
    courierBookedAt: Date | null;
    trackingNumber: string | null;
    trackingUrl: string | null;
    estimatedDelivery: Date | null;
  };
}

function parseServiceSelection(input: BookCourierShipmentInput): { code: string | null; id: string | null } {
  const code = typeof input.serviceLevelCode === "string" ? input.serviceLevelCode.trim() : "";
  const id = typeof input.serviceLevelId === "string" || typeof input.serviceLevelId === "number" ? String(input.serviceLevelId).trim() : "";
  if (!code && !id) {
    throw new CourierBookingError("Select a courier service from the quote before booking.", 400);
  }
  return { code: code || null, id: id || null };
}

function findQuotedOption(options: QuoteOption[], selection: { code: string | null; id: string | null }): QuoteOption | null {
  const code = selection.code?.toUpperCase();
  return (
    options.find((option) => (code && option.serviceLevelCode?.trim().toUpperCase() === code) || (selection.id && option.serviceLevelId === selection.id)) ??
    null
  );
}

function validateBookingCollectionContact() {
  const { collectionContact } = courierGuyConfig;
  const missing: string[] = [];
  if (!collectionContact.name) missing.push("collection contact name");
  if (!collectionContact.phone && !collectionContact.email) missing.push("collection contact phone or email");
  if (missing.length > 0) {
    throw new CourierBookingError(`Courier Guy booking is enabled but not fully configured. Missing: ${missing.join(", ")}.`, 500);
  }
}

function validateDeliveryContact(order: CourierOrder) {
  const missing: string[] = [];
  if (!order.customerEmail?.trim()) missing.push("email");
  if (!order.customerPhone?.trim()) missing.push("phone");
  if (missing.length > 0) {
    throw new CourierBookingError(`This order's customer contact details are missing: ${missing.join(", ")}.`, 400);
  }
}

function buildCollectionContact() {
  const { collectionContact } = courierGuyConfig;
  return { name: collectionContact.name, mobile_number: collectionContact.phone, email: collectionContact.email };
}

function buildDeliveryContact(order: CourierOrder) {
  return {
    name: `${order.customerFirstName} ${order.customerLastName}`.trim(),
    mobile_number: order.customerPhone,
    email: order.customerEmail,
  };
}

function truncateServiceField(raw: string): string {
  return raw.length > MAX_SERVICE_FIELD_LENGTH ? raw.slice(0, MAX_SERVICE_FIELD_LENGTH) : raw;
}

export interface MappedBookingResponse {
  shipmentId: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  serviceLevelCode: string | null;
  serviceLevelName: string | null;
  cost: number | null;
  estimatedDeliveryFrom: string | null;
}

// Returns null (never a hollow booking) when neither a shipment id nor a
// tracking reference can be found.
export function mapBookingResponse(raw: unknown): MappedBookingResponse | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;

  const shipmentIdRaw = pickFirst(obj, ["id", "shipment_id"]);
  const trackingRaw = pickFirst(obj, ["short_tracking_reference", "custom_tracking_reference", "tracking_reference"]);
  const trackingUrlRaw = pickFirst(obj, ["tracking_url", "trackingUrl"]);
  const serviceLevelCodeRaw = pickFirst(obj, ["service_level.code", "service_level_code"]);
  const serviceLevelNameRaw = pickFirst(obj, ["service_level.name", "service_level_name"]);
  const rateRaw = pickFirst(obj, ["rate", "total_charge", "total", "price"]);
  const etaFromRaw = pickFirst(obj, ["estimated_delivery_from", "delivery_date_from"]);

  const shipmentId = shipmentIdRaw !== undefined ? String(shipmentIdRaw) : null;
  const trackingNumber = trackingRaw !== undefined ? String(trackingRaw) : null;
  if (!shipmentId && !trackingNumber) return null;

  let trackingUrl: string | null = null;
  if (typeof trackingUrlRaw === "string") {
    try {
      const url = new URL(trackingUrlRaw);
      if (url.protocol === "https:" || url.protocol === "http:") trackingUrl = trackingUrlRaw;
    } catch {
      // Not a usable link: left empty rather than saved broken.
    }
  }

  const rate = typeof rateRaw === "number" ? rateRaw : Number(rateRaw);
  return {
    shipmentId,
    trackingNumber,
    trackingUrl,
    serviceLevelCode: typeof serviceLevelCodeRaw === "string" ? truncateServiceField(serviceLevelCodeRaw) : null,
    serviceLevelName: typeof serviceLevelNameRaw === "string" ? truncateServiceField(serviceLevelNameRaw) : null,
    cost: Number.isFinite(rate) ? rate : null,
    estimatedDeliveryFrom: typeof etaFromRaw === "string" ? etaFromRaw : null,
  };
}

type BookingHttpOutcome =
  | { kind: "created"; mapped: MappedBookingResponse }
  | { kind: "rejected"; message: string }
  | { kind: "uncertain"; message: string };

// Network errors, timeouts, 5xx responses and unreadable success bodies
// may still have created a shipment, so they are "uncertain", never a
// plain failure that would invite a second booking.
async function postShipment(body: Record<string, unknown>): Promise<BookingHttpOutcome> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BOOKING_REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${courierGuyConfig.baseUrl}/shipments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${courierGuyConfig.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    return { kind: "uncertain", message: "No response from Courier Guy (timeout or connection problem). A shipment may or may not have been created." };
  } finally {
    clearTimeout(timeoutId);
  }

  if (response.status >= 500) {
    return { kind: "uncertain", message: `Courier Guy returned a server error (${response.status}). A shipment may or may not have been created.` };
  }
  if (!response.ok) {
    return { kind: "rejected", message: `Courier Guy rejected the booking (${response.status}). No booking was created.` };
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    return { kind: "uncertain", message: "Courier Guy accepted the request but its reply could not be read." };
  }
  const mapped = mapBookingResponse(json);
  if (!mapped) {
    return { kind: "uncertain", message: "Courier Guy accepted the request but its reply had no shipment id or tracking number." };
  }
  return { kind: "created", mapped };
}

function formatRand(amount: number): string {
  return `R${amount.toFixed(2)}`;
}

async function queueDispatchEmail(orderNumber: string, orderId: string): Promise<void> {
  const settings = await getCourierSettings();
  if (!settings.trackingEmailsEnabled) return;
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    select: {
      customerEmail: true,
      customerFirstName: true,
      deliveryMethod: true,
      lockerPickupPointName: true,
      shipping: { select: { courierName: true, trackingNumber: true, trackingUrl: true } },
    },
  });
  if (!order?.shipping) return;
  await notificationEngine.enqueueAndSendNow({
    eventType: "SHIPMENT_DISPATCHED",
    templateName: "shipment-dispatched",
    recipientEmail: order.customerEmail,
    orderNumber,
    dedupeKey: `SHIPMENT_DISPATCHED:${orderNumber}`,
    rendered: renderShipmentDispatchedEmail({
      orderNumber,
      customerFirstName: order.customerFirstName,
      courierName: order.shipping.courierName ?? "The Courier Guy",
      trackingNumber: order.shipping.trackingNumber,
      trackingUrl: order.shipping.trackingUrl,
      deliveryMethod: order.deliveryMethod,
      lockerName: order.lockerPickupPointName,
    }),
  });
  await recordCourierEvent({ orderId, type: "CUSTOMER_EMAIL_QUEUED", source: "SYSTEM", message: "Dispatch email with tracking details queued for the customer." });
}

// actor null means the automatic path, which the caller only uses when
// COURIER_GUY_AUTO_BOOKING_ENABLED is on.
export async function bookCourierShipment(orderNumber: string, input: BookCourierShipmentInput, actor: CourierEventActor | null): Promise<BookingResult> {
  if (!courierGuyConfig.enabled) {
    throw new CourierBookingError("Courier quote is not enabled yet.", 503);
  }
  if (!courierGuyConfig.bookingEnabled) {
    throw new CourierBookingError("Courier booking is not enabled yet.", 503);
  }
  if (actor === null && !courierGuyConfig.autoBookingEnabled) {
    throw new CourierBookingError("Automatic courier booking is not enabled.", 503);
  }
  const missingConfig = missingConnectionConfig();
  if (missingConfig.length > 0) {
    throw new CourierBookingError(`Courier Guy is enabled but not fully configured. Missing: ${missingConfig.join(", ")}.`, 500);
  }
  validateBookingCollectionContact();

  const settings = await getCourierSettings();
  if (actor && !canApproveDispatch(actor.role, settings)) {
    throw new CourierBookingError("Only an admin can approve a courier booking. Ask an admin, or have an admin allow staff approvals in Courier Settings.", 403);
  }

  const order = await loadCourierOrder(orderNumber);
  if (!order) throw new CourierBookingError(`Order not found: ${orderNumber}`, 404);
  if (!order.shipping) throw new CourierBookingError("This order has no shipping record to book against.", 404);

  const block = bookingBlockReason(bookabilityStateFor(order));
  if (block) throw new CourierBookingError(block.message, block.statusCode, block.code);

  validateDeliveryContact(order);
  const destination = buildDestination(order, CourierBookingError);
  const selection = parseServiceSelection(input);
  const parcel = storedParcel(order)!;

  // The estimate always comes from a fresh server-side quote, never from
  // a price the browser sends.
  let quote: QuoteResult;
  try {
    quote = await requestRates(order, parcel);
  } catch (error) {
    const message = error instanceof CourierQuoteError ? error.message : "Could not get a fresh quote.";
    throw new CourierBookingError(`${message} No booking was created.`, 502);
  }
  const option = findQuotedOption(quote.options, selection);
  if (!option) {
    throw new CourierBookingError("That service is no longer offered for this parcel. Get a new quote and choose again. No booking was created.", 409, "SERVICE_UNAVAILABLE");
  }

  const decision = costLimitDecision(option.price, settings.bookingCostLimit, input.confirmOverCostLimit === true, actor === null);
  if (decision !== "OK") {
    await recordCourierEvent({
      orderId: order.id,
      type: "COST_LIMIT_BLOCKED",
      source: actor ? "ADMIN" : "SYSTEM",
      message: `Booking held: quote ${formatRand(option.price)} is above the booking cost limit${settings.bookingCostLimit !== null ? ` of ${formatRand(settings.bookingCostLimit)}` : " (no limit is set for automatic booking)"}.`,
      actor,
    });
    throw new CourierBookingError(
      decision === "NEEDS_CONFIRMATION"
        ? `The quoted cost ${formatRand(option.price)} is above your booking cost limit of ${formatRand(settings.bookingCostLimit ?? 0)}. Confirm the higher cost to continue.`
        : "Automatic booking is held because the cost is above the limit or no limit is set.",
      409,
      "COST_LIMIT"
    );
  }

  const specialInstructionsCollection =
    typeof input.specialInstructionsCollection === "string" && input.specialInstructionsCollection.trim() ? input.specialInstructionsCollection.trim().slice(0, 500) : undefined;
  const specialInstructionsDelivery =
    typeof input.specialInstructionsDelivery === "string" && input.specialInstructionsDelivery.trim() ? input.specialInstructionsDelivery.trim().slice(0, 500) : undefined;

  // Atomic claim: only one request can move the row from "free" to
  // "in flight". Every competing click gets 0 rows and stops here.
  const now = new Date();
  const claim = await prisma.shipping.updateMany({
    where: {
      orderId: order.id,
      courierShipmentId: null,
      courierBookedAt: null,
      trackingNumber: null,
      bookingOutcomeUncertain: false,
      bookingInFlightAt: null,
    },
    data: {
      bookingInFlightAt: now,
      dispatchApprovedAt: now,
      dispatchApprovedByAdminUserId: actor?.adminUserId ?? null,
      courierEstimatedCost: new Prisma.Decimal(option.price.toFixed(2)),
    },
  });
  if (claim.count !== 1) {
    throw new CourierBookingError("A booking for this order is already in progress or complete.", 409, "IN_PROGRESS");
  }

  await recordCourierEvent({
    orderId: order.id,
    type: "BOOKING_APPROVED",
    source: actor ? "ADMIN" : "SYSTEM",
    message: `${actor ? "Dispatch approved" : "Automatic booking started"}: ${option.serviceName}${option.serviceLevelCode ? ` (${option.serviceLevelCode})` : ""}, quoted ${formatRand(option.price)}.`,
    actor,
  });

  const serviceField = option.serviceLevelCode ? { service_level_code: option.serviceLevelCode } : { service_level_id: option.serviceLevelId };
  const body: Record<string, unknown> = {
    collection_address: buildCollectionAddress(),
    collection_contact: buildCollectionContact(),
    ...destination,
    delivery_contact: buildDeliveryContact(order),
    parcels: buildParcels(parcel),
    customer_reference: order.orderNumber,
    customer_reference_name: "Order No",
    mute_notifications: false,
    ...serviceField,
  };
  if (specialInstructionsCollection) body.special_instructions_collection = specialInstructionsCollection;
  if (specialInstructionsDelivery) body.special_instructions_delivery = specialInstructionsDelivery;

  const outcome = await postShipment(body);

  if (outcome.kind !== "created") {
    const uncertain = outcome.kind === "uncertain";
    await prisma.shipping.update({
      where: { orderId: order.id },
      data: {
        bookingInFlightAt: null,
        bookingOutcomeUncertain: uncertain,
        courierBookingAttemptedAt: new Date(),
        courierBookingError: outcome.message.slice(0, 500),
      },
    });
    await recordCourierEvent({
      orderId: order.id,
      type: uncertain ? "BOOKING_UNCERTAIN" : "BOOKING_FAILED",
      source: actor ? "ADMIN" : "SYSTEM",
      message: outcome.message,
      actor,
    });
    throw new CourierBookingError(
      uncertain ? `${outcome.message} Check the Courier Guy portal before doing anything else, then reconcile on this page.` : outcome.message,
      502,
      uncertain ? "OUTCOME_UNCERTAIN" : "REJECTED"
    );
  }

  const mapped = outcome.mapped;
  const newFulfilmentStatus = order.fulfilmentStatus === FulfilmentStatus.NOT_STARTED || order.fulfilmentStatus === FulfilmentStatus.PACKING ? FulfilmentStatus.READY : undefined;
  const actualCost = mapped.cost ?? option.price;

  const shippingData: Prisma.ShippingUpdateInput = {
    courierName: "The Courier Guy",
    courierProvider: "courier-guy",
    courierShipmentId: mapped.shipmentId,
    courierServiceCode: mapped.serviceLevelCode ?? option.serviceLevelCode,
    courierServiceName: mapped.serviceLevelName ?? option.serviceName,
    courierCost: new Prisma.Decimal(actualCost.toFixed(2)),
    courierBookedAt: new Date(),
    bookingInFlightAt: null,
    bookingOutcomeUncertain: false,
    courierBookingAttemptedAt: null,
    courierBookingError: null,
  };
  if (mapped.trackingNumber) shippingData.trackingNumber = mapped.trackingNumber;
  if (mapped.trackingUrl) shippingData.trackingUrl = mapped.trackingUrl;
  if (newFulfilmentStatus) shippingData.status = newFulfilmentStatus;
  if (mapped.estimatedDeliveryFrom) {
    const parsedEta = new Date(mapped.estimatedDeliveryFrom);
    if (!Number.isNaN(parsedEta.getTime())) shippingData.estimatedDelivery = parsedEta;
  }

  const [updatedOrder, updatedShipping] = await prisma.$transaction([
    prisma.order.update({
      where: { id: order.id },
      data: newFulfilmentStatus ? { fulfilmentStatus: newFulfilmentStatus } : {},
      select: { orderNumber: true, fulfilmentStatus: true },
    }),
    prisma.shipping.update({
      where: { orderId: order.id },
      data: shippingData,
      select: {
        status: true,
        courierName: true,
        courierProvider: true,
        courierShipmentId: true,
        courierServiceCode: true,
        courierServiceName: true,
        courierCost: true,
        courierEstimatedCost: true,
        courierBookedAt: true,
        trackingNumber: true,
        trackingUrl: true,
        estimatedDelivery: true,
      },
    }),
  ]);

  await recordCourierEvent({
    orderId: order.id,
    type: "BOOKED",
    source: actor ? "ADMIN" : "SYSTEM",
    message: `Courier booked. Tracking ${mapped.trackingNumber ?? "not returned"}. Cost ${formatRand(actualCost)}.`,
    actor,
  });
  if (mapped.cost !== null && isSignificantCostDifference(option.price, mapped.cost)) {
    await recordCourierEvent({
      orderId: order.id,
      type: "COST_DIFFERENCE",
      source: "SYSTEM",
      message: `Actual courier charge ${formatRand(mapped.cost)} differs from the quote of ${formatRand(option.price)}. Check the Courier Guy invoice.`,
    });
  }
  void queueDispatchEmail(order.orderNumber, order.id).catch(() => {});

  return { orderNumber: updatedOrder.orderNumber, fulfilmentStatus: updatedOrder.fulfilmentStatus, shipping: updatedShipping };
}

// --- Waybill -------------------------------------------------------------------------

export type WaybillResult = { kind: "url"; url: string } | { kind: "pdf"; data: Buffer };

// Accepts either a JSON body carrying a link, or the PDF itself
// (endpoint and response shape unverified, see header).
export function parseWaybillResponse(contentType: string, body: Buffer): WaybillResult | null {
  if (contentType.toLowerCase().includes("application/pdf")) {
    return body.length > 0 ? { kind: "pdf", data: body } : null;
  }
  let json: unknown;
  try {
    json = JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
  if (!json || typeof json !== "object") return null;
  const urlRaw = pickFirst(json as Record<string, unknown>, ["url", "label_url", "data.url", "label.url"]);
  if (typeof urlRaw !== "string") return null;
  try {
    const url = new URL(urlRaw);
    return url.protocol === "https:" ? { kind: "url", url: urlRaw } : null;
  } catch {
    return null;
  }
}

export async function getCourierWaybill(orderNumber: string, actor: CourierEventActor): Promise<WaybillResult> {
  if (!courierGuyConfig.enabled || !courierGuyConfig.apiKey) {
    throw new CourierBookingError("Courier Guy is not connected yet.", 503);
  }
  const order = await prisma.order.findUnique({ where: { orderNumber }, select: { id: true, shipping: { select: { courierShipmentId: true } } } });
  if (!order) throw new CourierBookingError(`Order not found: ${orderNumber}`, 404);
  const shipmentId = order.shipping?.courierShipmentId;
  if (!shipmentId) throw new CourierBookingError("This order has no Courier Guy shipment yet, so there is no waybill.", 400);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${courierGuyConfig.baseUrl}/shipments/label?id=${encodeURIComponent(shipmentId)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${courierGuyConfig.apiKey}` },
      signal: controller.signal,
    });
  } catch {
    throw new CourierBookingError("Could not reach Courier Guy for the waybill. Please try again shortly.", 502);
  } finally {
    clearTimeout(timeoutId);
  }
  if (!response.ok) {
    throw new CourierBookingError(`Courier Guy waybill request failed (${response.status}). You can also print it from the Courier Guy portal.`, 502);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const result = parseWaybillResponse(response.headers.get("content-type") ?? "", buffer);
  if (!result) {
    throw new CourierBookingError("Courier Guy returned a waybill response this site doesn't recognise. Print it from the Courier Guy portal instead.", 502);
  }
  await recordCourierEvent({ orderId: order.id, type: "WAYBILL_DOWNLOADED", source: "ADMIN", message: "Waybill opened.", actor });
  return result;
}

// --- Locker search -------------------------------------------------------------------

export interface LockerOption {
  id: string;
  provider: string | null;
  name: string;
  address: string;
}

const LOCKER_SEARCH_MIN = 2;
const LOCKER_SEARCH_MAX = 60;
const LOCKER_RESULTS_MAX = 20;

function cleanText(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
}

function formatLockerAddress(raw: unknown): string {
  if (typeof raw === "string") return cleanText(raw, 200) ?? "";
  if (raw && typeof raw === "object") {
    const a = raw as Record<string, unknown>;
    return ["street_address", "local_area", "city", "code"]
      .map((key) => cleanText(a[key], 80))
      .filter(Boolean)
      .join(", ");
  }
  return "";
}

export function mapLockerResponse(raw: unknown): LockerOption[] {
  const entries = findArray(raw, ["pickup_points", "data", "results"]) ?? [];
  const lockers: LockerOption[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const idRaw = pickFirst(obj, ["pickup_point_id", "id", "code"]);
    const name = cleanText(pickFirst(obj, ["name", "title", "description"]), 120);
    if ((typeof idRaw !== "string" && typeof idRaw !== "number") || !name) continue;
    const id = String(idRaw).trim();
    if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(id)) continue;
    lockers.push({
      id,
      provider: cleanText(pickFirst(obj, ["provider", "pickup_point_provider", "type"]), 60),
      name,
      address: formatLockerAddress(pickFirst(obj, ["address", "location.address"])),
    });
    if (lockers.length >= LOCKER_RESULTS_MAX) break;
  }
  return lockers;
}

export function isLockerPickerAvailable(): boolean {
  return courierGuyConfig.enabled && courierGuyConfig.lockerPickerEnabled && Boolean(courierGuyConfig.apiKey);
}

export async function searchCourierLockers(rawQuery: unknown): Promise<LockerOption[]> {
  if (!isLockerPickerAvailable()) {
    throw new CourierLockerError("Locker search is not available yet.", 503);
  }
  const query = cleanText(rawQuery, LOCKER_SEARCH_MAX);
  if (!query || query.length < LOCKER_SEARCH_MIN) {
    throw new CourierLockerError("Type at least 2 characters of a town, suburb or postal code.", 400);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${courierGuyConfig.baseUrl}/pickup-points?search=${encodeURIComponent(query)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${courierGuyConfig.apiKey}` },
      signal: controller.signal,
    });
  } catch {
    throw new CourierLockerError("Locker search is temporarily unavailable.", 502);
  } finally {
    clearTimeout(timeoutId);
  }
  if (!response.ok) throw new CourierLockerError("Locker search is temporarily unavailable.", 502);
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new CourierLockerError("Locker search is temporarily unavailable.", 502);
  }
  return mapLockerResponse(json);
}

// Picks the first approved code (in priority order) present in the quote,
// cheapest if several share it.
export function selectApprovedServiceOption(options: QuoteOption[], approvedCodes: readonly string[]): QuoteOption | null {
  for (const rawApprovedCode of approvedCodes) {
    const approvedCode = rawApprovedCode.trim().toUpperCase();
    const matches = options.filter((option) => option.serviceLevelCode?.trim().toUpperCase() === approvedCode);
    if (matches.length === 0) continue;
    return [...matches].sort((a, b) => a.price - b.price)[0] ?? null;
  }
  return null;
}

async function recordAutoBookingSkip(orderId: string, orderNumber: string, message: string): Promise<void> {
  console.warn(`[courier-guy] automatic booking not done for order=${orderNumber}: ${message}`);
  await recordCourierEvent({ orderId, type: "AUTO_BOOKING_SKIPPED", source: "SYSTEM", message });
}

// Optional later stage: when COURIER_GUY_AUTO_BOOKING_ENABLED is on, a
// packed order books itself (approved service, within the cost limit)
// instead of waiting for a second approval click. Never throws.
export async function autoBookAfterPacking(orderNumber: string): Promise<void> {
  if (!courierGuyConfig.enabled || !courierGuyConfig.bookingEnabled || !courierGuyConfig.autoBookingEnabled) return;

  const order = await loadCourierOrder(orderNumber);
  if (!order) return;
  if (order.createdAt < AUTO_BOOKING_EARLIEST_ORDER_DATE) {
    await recordAutoBookingSkip(order.id, orderNumber, "Automatic booking never runs for orders placed before Milestone 206. Approve this booking manually.");
    return;
  }
  if (bookingBlockReason(bookabilityStateFor(order))) return;
  if (courierGuyConfig.autoBookingServiceCodes.length === 0) {
    await recordAutoBookingSkip(order.id, orderNumber, "No approved Courier Guy service codes are configured for automatic booking.");
    return;
  }

  let quote: QuoteResult;
  try {
    quote = await requestRates(order, storedParcel(order)!);
  } catch {
    await recordAutoBookingSkip(order.id, orderNumber, "Automatic booking could not get a courier quote. Approve the booking manually.");
    return;
  }
  const selected = selectApprovedServiceOption(quote.options, courierGuyConfig.autoBookingServiceCodes);
  if (!selected?.serviceLevelCode) {
    await recordAutoBookingSkip(order.id, orderNumber, "No approved Courier Guy service was offered for this parcel. Approve the booking manually.");
    return;
  }

  try {
    await bookCourierShipment(orderNumber, { serviceLevelCode: selected.serviceLevelCode }, null);
  } catch (error) {
    if (error instanceof CourierBookingError && error.statusCode === 409 && error.code === "ALREADY_BOOKED") return;
    // Failures were already recorded on the order by bookCourierShipment.
    console.warn(`[courier-guy] automatic booking failed for order=${orderNumber}: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}
