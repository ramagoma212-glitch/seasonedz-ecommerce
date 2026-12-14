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
import { PARCEL_LIMITS, canApproveDispatch, getCourierSettings, normalizeServiceCode, recordCourierEvent, type CourierEventActor, type CourierSettingsOutput, type ServiceParcelLimit } from "./courierSettings.service.js";
import { isParcelComplete, planShipments, readParcelPlan } from "./parcelPacking.js";
import { signLockerChoice } from "../utils/lockerChoiceToken.js";
import { isRunningTestFiles } from "../config/testDbGuard.js";
import {
  automationAlerts,
  PAUSED_HOLD,
  PILOT_WAIT_HOLD,
  SELF_CLEARING_HOLDS,
  automaticBookingAllowedFor,
  automationSweep,
  claimPilot,
  courierSpendToday,
  dailyLimitDecision,
  holdForStaff,
  isAutomaticBookingActive,
  pauseAutomaticBooking,
  verifyPilotAfterWaybill,
} from "./courierAutomation.service.js";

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

export const REQUEST_TIMEOUT_MS = 10_000;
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
  // Milestone 206.5: price before VAT, when Courier Guy gives it.
  priceExVat?: number;
  rawProvider?: unknown;
  // Milestone 206.3: the courier shipments this price covers (one for
  // door delivery; one per locker shipment when an order must be split),
  // each with the parcel numbers it carries and its own price.
  shipments?: { parcels: number[]; price: number }[];
  // Set when this service can't carry one of the parcels (a stricter
  // service weight limit). Shown, but never bookable.
  unavailableReason?: string | null;
}

export interface QuoteResult {
  options: QuoteOption[];
  message?: string;
  parcel?: { weightKg: number; lengthCm: number; widthCm: number; heightCm: number };
  parcels?: StoredParcel[];
  shipmentGroups?: number[][];
  bookingCostLimit?: number | null;
}

// --- Shared order shape and validation ---------------------------------------

const courierOrderSelect = {
  id: true,
  orderNumber: true,
  createdAt: true,
  checkoutState: true,
  isTestOrder: true,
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
      parcelPlan: true,
      parcelSource: true,
      packagingProfileId: true,
      packagingProfileName: true,
      packedAt: true,
      bookingInFlightAt: true,
      bookingOutcomeUncertain: true,
    },
  },
  courierShipmentParts: {
    orderBy: { partIndex: "asc" },
    select: {
      id: true,
      partIndex: true,
      parcelIndexes: true,
      status: true,
      courierShipmentId: true,
      trackingNumber: true,
      trackingUrl: true,
      courierCost: true,
      quotedCost: true,
      serviceLevelCode: true,
      serviceName: true,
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

export function missingConnectionConfig(): string[] {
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

export interface StoredParcel {
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
}

type ShippingParcelFields = Parameters<typeof readParcelPlan>[0];
type ShipmentPartRow = CourierOrder["courierShipmentParts"][number];

// Every parcel of the order (Milestone 206.3), or null while any parcel
// is missing a measurement. Orders saved before 206.3 have one parcel.
export function storedParcels(order: { shipping: ShippingParcelFields | null }): StoredParcel[] | null {
  const plan = order.shipping ? readParcelPlan(order.shipping) : null;
  if (!plan || !plan.parcels.every(isParcelComplete)) return null;
  return plan.parcels.map((p) => ({ weightKg: p.weightKg!, lengthCm: p.lengthCm!, widthCm: p.widthCm!, heightCm: p.heightCm! }));
}

// Bookable only when the order's verified flag is set AND every parcel is
// verified (an automatic estimate with any unknown value never is).
function parcelsVerified(order: { shipping: (ShippingParcelFields & { parcelMeasurementsVerified: boolean }) | null }): boolean {
  const s = order.shipping;
  if (!s?.parcelMeasurementsVerified) return false;
  const plan = readParcelPlan(s);
  return Boolean(plan && plan.parcels.every((p) => p.verified && isParcelComplete(p)));
}

export function buildParcels(parcels: StoredParcel[]) {
  return parcels.map((parcel) => ({
    submitted_length_cm: parcel.lengthCm,
    submitted_width_cm: parcel.widthCm,
    submitted_height_cm: parcel.heightCm,
    submitted_weight_kg: parcel.weightKg,
  }));
}

// Door delivery: one shipment carrying every parcel. Locker delivery: at
// most lockerParcelsPerShipment parcels per shipment (1 until Courier Guy
// confirms more), so a several-parcel locker order becomes several
// shipments. Once part of an order is booked, its stored shipments win.
export function shipmentGroupsFor(
  order: { deliveryMethod: DeliveryMethod; courierShipmentParts?: { partIndex: number; parcelIndexes: number[]; status: string }[] | null },
  parcelCount: number,
  lockerParcelsPerShipment: number
): number[][] {
  const parts = [...(order.courierShipmentParts ?? [])].sort((a, b) => a.partIndex - b.partIndex);
  if (parts.some((p) => p.status === "BOOKED")) return parts.map((p) => [...p.parcelIndexes]);
  return planShipments(parcelCount, order.deliveryMethod === DeliveryMethod.COURIER_LOCKER, lockerParcelsPerShipment);
}

// Every parcel 1..count appears in exactly one shipment.
export function groupsCoverParcels(groups: number[][], count: number): boolean {
  const seen = groups.flat().sort((a, b) => a - b);
  return seen.length === count && seen.every((n, i) => n === i + 1);
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const serviceKey = (o: QuoteOption) => (o.serviceLevelCode ? `code:${o.serviceLevelCode.trim().toUpperCase()}` : o.serviceLevelId ? `id:${o.serviceLevelId}` : null);

// Combines the quotes of separate shipments: only services offered for
// every shipment are kept, priced as the sum of the shipments.
export function combineShipmentQuotes(results: { parcels: number[]; options: QuoteOption[] }[]): QuoteOption[] {
  if (results.length === 0) return [];
  if (results.length === 1) return results[0]!.options.map((o) => ({ ...o, shipments: [{ parcels: results[0]!.parcels, price: o.price }] }));
  const cheapestByKey = results.map((r) => {
    const map = new Map<string, QuoteOption>();
    for (const o of r.options) {
      const key = serviceKey(o);
      if (!key) continue;
      const existing = map.get(key);
      if (!existing || o.price < existing.price) map.set(key, o);
    }
    return map;
  });
  const combined: QuoteOption[] = [];
  for (const [key, first] of cheapestByKey[0]!) {
    const perShipment = cheapestByKey.map((m) => m.get(key));
    if (perShipment.some((o) => !o)) continue;
    const shipments = perShipment.map((o, i) => ({ parcels: results[i]!.parcels, price: o!.price }));
    const { rawProvider: _raw, ...rest } = first;
    combined.push({ ...rest, providerReference: null, price: round2(shipments.reduce((sum, x) => sum + x.price, 0)), shipments });
  }
  return combined.sort((a, b) => a.price - b.price);
}

// A parcel fits a size limit when, longest side against longest side, every
// side is within it (the parcel may be turned to fit).
export function parcelFitsSize(parcel: StoredParcel, maxSizeCm: readonly [number, number, number]): boolean {
  const sides = [parcel.lengthCm, parcel.widthCm, parcel.heightCm].sort((a, b) => b - a);
  const room = [...maxSizeCm].sort((a, b) => b - a);
  return sides.every((side, i) => side <= room[i]!);
}

const formatSize = (size: readonly number[]) => `${size.join(" x ")} cm`;

// Marks services that can't carry a parcel (stricter weight or size limits
// set in Courier Settings). Never removes them silently.
export function applyServiceLimits(options: QuoteOption[], parcels: StoredParcel[], limits: ServiceParcelLimit[]): QuoteOption[] {
  const heaviest = parcels.reduce((max, p) => Math.max(max, p.weightKg), 0);
  return options.map((o) => {
    const code = o.serviceLevelCode ? normalizeServiceCode(o.serviceLevelCode) : undefined;
    const limit = code ? limits.find((l) => l.code === code) : undefined;
    let unavailableReason: string | null = null;
    if (limit?.maxWeightKg !== null && limit?.maxWeightKg !== undefined && heaviest > limit.maxWeightKg) {
      unavailableReason = `A parcel weighs ${heaviest} kg, more than the ${limit.maxWeightKg} kg this service allows per parcel.`;
    } else if (limit?.maxSizeCm) {
      const tooBig = parcels.find((p) => !parcelFitsSize(p, limit.maxSizeCm!));
      if (tooBig) unavailableReason = `A parcel of ${formatSize([tooBig.lengthCm, tooBig.widthCm, tooBig.heightCm])} is larger than the ${formatSize(limit.maxSizeCm)} this service takes.`;
    }
    return { ...o, unavailableReason };
  });
}

// Milestone 206.9: the services tried for an order, in order. Locker orders
// use the compartment sizes, smallest first; every other courier order uses
// the approved door services.
export function serviceCodesFor(deliveryMethod: DeliveryMethod | string | null | undefined): string[] {
  return deliveryMethod === DeliveryMethod.COURIER_LOCKER ? [...courierGuyConfig.lockerServiceCodes] : [...courierGuyConfig.autoBookingServiceCodes];
}

export interface ServiceChoice {
  option: QuoteOption;
  // True only when the chosen service has both a weight and a size limit
  // entered, so the parcel's fit was actually checked, not assumed.
  fitChecked: boolean;
  note: string;
}

// Picks the first code in order that Courier Guy offered and the parcels fit
// (options must already have been through applyServiceLimits). For lockers
// this is the smallest compartment that is offered and fits.
export function chooseServiceOption(options: QuoteOption[], codes: readonly string[], limits: ServiceParcelLimit[]): ServiceChoice | null {
  const option = selectApprovedServiceOption(options, codes);
  if (!option?.serviceLevelCode) return null;
  const code = normalizeServiceCode(option.serviceLevelCode);
  const limit = limits.find((l) => l.code === code);
  const fitChecked = Boolean(limit && limit.maxWeightKg !== null && limit.maxSizeCm);
  const skipped = codes
    .map(normalizeServiceCode)
    .slice(0, codes.map(normalizeServiceCode).indexOf(code))
    .map((c) => {
      const o = options.find((x) => x.serviceLevelCode && normalizeServiceCode(x.serviceLevelCode) === c);
      return o ? `${c}: ${o.unavailableReason ?? "not usable"}` : `${c}: not offered`;
    });
  const note = [
    skipped.length ? `Skipped ${skipped.join("; ")}.` : "",
    fitChecked ? `The parcels fit the ${code} limits entered in Courier settings.` : `The weight and size limits for ${code} are not entered in Courier settings, so the fit has not been checked.`,
  ]
    .filter(Boolean)
    .join(" ");
  return { option, fitChecked, note };
}

// Milestone 206.13: what automatic booking picks. Door delivery takes the
// cheapest approved service Courier Guy offered that can carry the parcels.
// Locker delivery keeps the smallest compartment that fits (in the order of
// the locker codes), since a compartment that is too small can't be closed.
export function chooseAutomaticService(
  options: QuoteOption[],
  deliveryMethod: DeliveryMethod | string,
  codes: readonly string[],
  limits: ServiceParcelLimit[]
): ServiceChoice | null {
  if (deliveryMethod === DeliveryMethod.COURIER_LOCKER) return chooseServiceOption(options, codes, limits);
  const approved = new Set(codes.map(normalizeServiceCode));
  const eligible = options
    .filter((o) => !o.unavailableReason && o.serviceLevelCode && approved.has(normalizeServiceCode(o.serviceLevelCode)) && Number.isFinite(o.price))
    .sort((a, b) => a.price - b.price);
  const option = eligible[0];
  if (!option?.serviceLevelCode) return null;
  const code = normalizeServiceCode(option.serviceLevelCode);
  const limit = limits.find((l) => l.code === code);
  const others = eligible.slice(1).map((o) => `${normalizeServiceCode(o.serviceLevelCode!)} R${o.price.toFixed(2)}`);
  return {
    option,
    fitChecked: Boolean(limit && limit.maxWeightKg !== null && limit.maxSizeCm),
    note: `Cheapest approved service: ${code} R${option.price.toFixed(2)}.${others.length ? ` Also offered: ${others.join(", ")}.` : ""}`,
  };
}

export function isDigitalOnlyOrder(items: { productType: ProductType }[]): boolean {
  return !items.some((item) => item.productType === ProductType.PHYSICAL);
}

// --- Response normalisation ----------------------------------------------------

export function findArray(raw: unknown, keys: string[]): unknown[] | null {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(obj[key])) return obj[key] as unknown[];
    }
  }
  return null;
}

export function pickFirst(obj: Record<string, unknown>, paths: string[]): unknown {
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
  const etaFromRaw = pickFirst(obj, ["transit_days_min", "eta_from", "min_transit_days", "delivery_date_from", "service_level.delivery_date_from"]);
  const etaToRaw = pickFirst(obj, ["transit_days_max", "eta_to", "max_transit_days", "delivery_date_to", "transit_days", "service_level.delivery_date_to"]);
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
  const exVatRaw = pickFirst(obj, ["rate_excluding_vat", "price_excluding_vat", "total_excluding_vat"]);
  const exVat = typeof exVatRaw === "number" ? exVatRaw : Number(exVatRaw);
  if (exVatRaw !== undefined && Number.isFinite(exVat)) option.priceExVat = exVat;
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

// Milestone 206.5: the one Courier Guy rates call, shared by order quotes
// and the owner's test quote tool. POST {baseUrl}/rates only: read-only,
// it never creates a shipment or a charge.
class RatesHttpError extends Error {
  constructor(
    readonly kind: "unreachable" | "status" | "unreadable",
    readonly status: number | null,
    readonly providerMessage: string | null
  ) {
    super(kind);
    this.name = "RatesHttpError";
  }
}

// A short, safe summary of Courier Guy's error body: never HTML, never
// the API key or an Authorization header, at most 300 characters.
export function providerErrorMessage(raw: string): string | null {
  if (!raw) return null;
  let text = raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    const picked = parsed && typeof parsed === "object" ? pickFirst(parsed as Record<string, unknown>, ["message", "error.message", "error", "errors", "detail", "title"]) : parsed;
    text = typeof picked === "string" ? picked : JSON.stringify(picked ?? parsed);
  } catch {
    // Plain text body.
  }
  if (/<html|<!doctype/i.test(text)) return null;
  const key = courierGuyConfig.apiKey;
  if (key) text = text.split(key).join("[hidden]");
  text = text.replace(/Bearer\s+\S+/gi, "Bearer [hidden]").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 300) : null;
}

async function postRates(body: Record<string, unknown>): Promise<unknown> {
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
    throw new RatesHttpError("unreachable", null, null);
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    let text = "";
    try {
      text = await response.text();
    } catch {
      text = "";
    }
    throw new RatesHttpError("status", response.status, providerErrorMessage(text));
  }

  try {
    return await response.json();
  } catch {
    throw new RatesHttpError("unreadable", response.status, null);
  }
}

async function requestRates(order: CourierOrder, parcels: StoredParcel[], declaredValue?: number): Promise<QuoteResult> {
  const body: Record<string, unknown> = {
    collection_address: buildCollectionAddress(),
    ...buildDestination(order, CourierQuoteError),
    parcels: buildParcels(parcels),
  };
  if (declaredValue !== undefined) body.declared_value = declaredValue;

  let json: unknown;
  try {
    json = await postRates(body);
  } catch (error) {
    if (error instanceof RatesHttpError) {
      if (error.kind === "unreachable") throw new CourierQuoteError("Could not reach Courier Guy. Please try again shortly.", 502);
      if (error.kind === "status") throw new CourierQuoteError(`Courier Guy rate request failed (${error.status}).`, 502);
      throw new CourierQuoteError("Courier Guy returned a response that could not be read.", 502);
    }
    throw error;
  }
  return normalizeQuoteResponse(json);
}

// --- Owner test quote (Milestone 206.5) ---------------------------------------
// Prices a test route and test parcels without any order. Calls POST
// /rates only (through postRates above) and stores nothing: no order,
// shipment, courier event, email, product or packaging measurement is
// created or changed.

export const TEST_QUOTE_MAX_PARCELS = 10;
export const SA_PROVINCES = ["Eastern Cape", "Free State", "Gauteng", "KwaZulu-Natal", "Limpopo", "Mpumalanga", "Northern Cape", "North West", "Western Cape"] as const;

export type TestQuoteErrorKind = "NOT_CONNECTED" | "VALIDATION" | "AUTHENTICATION" | "ADDRESS" | "UNAVAILABLE" | "UNREADABLE" | "PROVIDER";

export class CourierTestQuoteError extends CourierQuoteError {
  kind: TestQuoteErrorKind;
  fieldErrors: { field: string; message: string }[];

  constructor(kind: TestQuoteErrorKind, message: string, statusCode: number, fieldErrors: { field: string; message: string }[] = []) {
    super(message, statusCode);
    this.name = "CourierTestQuoteError";
    this.kind = kind;
    this.fieldErrors = fieldErrors;
  }
}

export interface TestQuoteAddress {
  company: string;
  street_address: string;
  local_area: string;
  city: string;
  zone: string;
  country: string;
  code: string;
  type: string;
}

// Milestone 206.6: what was actually sent to Courier Guy and the
// primitive values of its answer, so a surprising price can be checked
// (for example whether every parcel was counted). Courier Guy's answer
// holds no secrets; strings are shortened and the key is never included.
export interface TestQuoteDiagnostics {
  sentParcels: ReturnType<typeof buildParcels>;
  providerSummary: Record<string, string | number | boolean>;
  services: { code: string | null; name: string | null; values: Record<string, string | number | boolean> }[];
}

export interface TestQuoteResult {
  options: QuoteOption[];
  message?: string;
  // The proposed preferred service for this route: the first of
  // COURIER_GUY_AUTO_BOOKING_SERVICE_CODES that was offered (same rule
  // automatic booking would use). Display only.
  preferredServiceCodes: string[];
  // Milestone 206.9: for a locker this is the smallest compartment offered
  // that the parcel fits; fitChecked says whether its limits were entered.
  preferredOption: { code: string | null; price: number; fitChecked: boolean; note: string } | null;
  diagnostics: TestQuoteDiagnostics;
  parcels: StoredParcel[];
  totalWeightKg: number;
  collectionAddress: Record<string, unknown>;
  // Door test: the address priced. Locker test (Milestone 206.8): null,
  // and deliveryPickupPoint holds the locker instead.
  deliveryAddress: TestQuoteAddress | null;
  deliveryPickupPoint: TestQuotePickupPoint | null;
  quotedAt: string;
}

export interface TestQuotePickupPoint {
  id: string;
  provider: string | null;
  name: string | null;
}

const provinceKey = (value: string) => value.toLowerCase().replace(/[^a-z]/g, "");

export function parseTestQuoteInput(input: unknown): {
  deliveryAddress: TestQuoteAddress | null;
  deliveryPickupPoint: TestQuotePickupPoint | null;
  parcels: StoredParcel[];
  declaredValue?: number;
} {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const dest = (raw.destination && typeof raw.destination === "object" ? raw.destination : {}) as Record<string, unknown>;
  const errors: { field: string; message: string }[] = [];

  // Milestone 206.8: a locker test sends the same fields a locker order
  // does (delivery_pickup_point_id, plus the provider when known) instead
  // of a street address.
  const isLocker = raw.destinationType === "locker";
  let deliveryPickupPoint: TestQuotePickupPoint | null = null;
  if (isLocker) {
    const pp = (raw.pickupPoint && typeof raw.pickupPoint === "object" ? raw.pickupPoint : {}) as Record<string, unknown>;
    const id = typeof pp.id === "string" || typeof pp.id === "number" ? String(pp.id).trim() : "";
    if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(id)) errors.push({ field: "pickupPoint.id", message: "Choose a locker from the search results." });
    const clean = (v: unknown, max: number) => (typeof v === "string" && v.replace(/[\u0000-\u001f<>]/g, " ").trim() ? v.replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : null);
    deliveryPickupPoint = { id, provider: clean(pp.provider, 60), name: clean(pp.name, 120) };
  }

  const text = (field: string, label: string, max: number): string => {
    const value = typeof dest[field] === "string" ? (dest[field] as string).replace(/\s+/g, " ").trim() : "";
    if (!value) errors.push({ field: `destination.${field}`, message: `${label} is required.` });
    else if (value.length > max) errors.push({ field: `destination.${field}`, message: `${label} must be at most ${max} characters.` });
    return value.slice(0, max);
  };

  let deliveryAddress: TestQuoteAddress | null = null;
  if (!isLocker) {
    const streetAddress = text("streetAddress", "Street address", 120);
    const suburb = text("suburb", "Suburb", 80);
    const city = text("city", "City", 80);
    const provinceRaw = typeof dest.province === "string" ? dest.province.trim() : "";
    const province = SA_PROVINCES.find((p) => provinceKey(p) === provinceKey(provinceRaw));
    if (!province) errors.push({ field: "destination.province", message: "Choose a South African province." });
    const postalCode = typeof dest.postalCode === "string" ? dest.postalCode.trim() : "";
    if (!/^\d{4}$/.test(postalCode)) errors.push({ field: "destination.postalCode", message: "Postal code must be 4 digits." });
    const type = dest.type === "business" ? "business" : "residential";
    deliveryAddress = { company: "Test quote", street_address: streetAddress, local_area: suburb, city, zone: province ?? "", country: "ZA", code: postalCode, type };
  }

  const parcelsRaw = Array.isArray(raw.parcels) ? raw.parcels : [];
  if (parcelsRaw.length === 0) errors.push({ field: "parcels", message: "Enter at least one parcel." });
  if (parcelsRaw.length > TEST_QUOTE_MAX_PARCELS) errors.push({ field: "parcels", message: `At most ${TEST_QUOTE_MAX_PARCELS} parcels can be quoted.` });
  const parcels: StoredParcel[] = [];
  parcelsRaw.slice(0, TEST_QUOTE_MAX_PARCELS).forEach((entry, i) => {
    const p = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const num = (field: string, label: string, min: number, max: number, digits: number): number => {
      const value = typeof p[field] === "number" ? (p[field] as number) : Number(p[field]);
      if (p[field] === "" || p[field] === null || p[field] === undefined || !Number.isFinite(value) || value < min || value > max) {
        errors.push({ field: `parcels.${i}.${field}`, message: `Parcel ${i + 1}: ${label} must be between ${min} and ${max}.` });
        return 0;
      }
      return Number(value.toFixed(digits));
    };
    parcels.push({
      // Same limits as a parcel recorded on an order.
      weightKg: num("weightKg", "weight (kg)", PARCEL_LIMITS.minWeightKg, PARCEL_LIMITS.maxWeightKg, 3),
      lengthCm: num("lengthCm", "length (cm)", PARCEL_LIMITS.minDimensionCm, PARCEL_LIMITS.maxDimensionCm, 1),
      widthCm: num("widthCm", "width (cm)", PARCEL_LIMITS.minDimensionCm, PARCEL_LIMITS.maxDimensionCm, 1),
      heightCm: num("heightCm", "height (cm)", PARCEL_LIMITS.minDimensionCm, PARCEL_LIMITS.maxDimensionCm, 1),
    });
  });

  let declaredValue: number | undefined;
  if (raw.declaredValue !== undefined && raw.declaredValue !== null && raw.declaredValue !== "") {
    const value = Number(raw.declaredValue);
    if (!Number.isFinite(value) || value < 0 || value > 1_000_000) errors.push({ field: "declaredValue", message: "Declared value must be between 0 and 1000000." });
    else declaredValue = value;
  }

  if (errors.length > 0) {
    throw new CourierTestQuoteError("VALIDATION", "Check the highlighted test quote details.", 400, errors);
  }

  return {
    deliveryAddress,
    deliveryPickupPoint,
    parcels,
    ...(declaredValue !== undefined ? { declaredValue } : {}),
  };
}

const DIAGNOSTIC_MAX_VALUES = 80;

export function flattenProviderValues(value: unknown, prefix: string, out: Record<string, string | number | boolean>, depth: number): void {
  if (Object.keys(out).length >= DIAGNOSTIC_MAX_VALUES || depth > 5) return;
  if (value === null || value === undefined) return;
  if (typeof value === "number" || typeof value === "boolean") {
    out[prefix] = value;
    return;
  }
  if (typeof value === "string") {
    const key = courierGuyConfig.apiKey;
    const safe = key ? value.split(key).join("[hidden]") : value;
    out[prefix] = safe.length > 120 ? `${safe.slice(0, 117)}...` : safe;
    return;
  }
  if (Array.isArray(value)) {
    value.slice(0, 10).forEach((item, i) => flattenProviderValues(item, `${prefix}[${i}]`, out, depth + 1));
    if (value.length > 10) out[`${prefix}.length`] = value.length;
    return;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      flattenProviderValues(v, prefix ? `${prefix}.${k}` : k, out, depth + 1);
    }
  }
}

export function buildTestQuoteDiagnostics(raw: unknown, sentParcels: ReturnType<typeof buildParcels>): TestQuoteDiagnostics {
  const rateArray = findArray(raw, ["rates", "data", "results"]) ?? [];
  const providerSummary: Record<string, string | number | boolean> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v === rateArray) continue;
      flattenProviderValues(v, k, providerSummary, 1);
    }
  }
  const services = rateArray.map((entry) => {
    const obj = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const code = pickFirst(obj, ["service_level.code", "serviceLevelCode", "code"]);
    const name = pickFirst(obj, ["service_level.name", "serviceName", "name"]);
    const values: Record<string, string | number | boolean> = {};
    flattenProviderValues(obj, "", values, 0);
    return { code: typeof code === "string" ? code : null, name: typeof name === "string" ? name : null, values };
  });
  return { sentParcels, providerSummary, services };
}

function testQuoteFailure(error: RatesHttpError): CourierTestQuoteError {
  const detail = error.providerMessage ? ` Courier Guy said: "${error.providerMessage}"` : "";
  if (error.kind === "unreachable") {
    return new CourierTestQuoteError("UNAVAILABLE", "Courier Guy could not be reached (no answer within 10 seconds). Nothing was charged. Try again shortly.", 502);
  }
  if (error.kind === "unreadable") {
    return new CourierTestQuoteError("UNREADABLE", "Courier Guy answered, but the answer could not be read. Nothing was charged.", 502);
  }
  const status = error.status ?? 0;
  if (status === 401 || status === 403) {
    return new CourierTestQuoteError(
      "AUTHENTICATION",
      `Courier Guy rejected the API key (HTTP ${status}). Check COURIER_GUY_API_KEY and COURIER_GUY_BASE_URL in Render.${detail}`,
      502
    );
  }
  if (status === 400 || status === 404 || status === 422) {
    return new CourierTestQuoteError("ADDRESS", `Courier Guy could not price this destination or parcel (HTTP ${status}). Check the address (street, suburb, city, province, postal code) or the locker.${detail}`, 422);
  }
  if (status === 429 || status >= 500) {
    return new CourierTestQuoteError("UNAVAILABLE", `Courier Guy is busy or having problems (HTTP ${status}). Nothing was charged. Try again in a few minutes.${detail}`, 502);
  }
  return new CourierTestQuoteError("PROVIDER", `Courier Guy refused the quote request (HTTP ${status}).${detail}`, 502);
}

export async function getTestQuote(input: unknown): Promise<TestQuoteResult> {
  if (!courierGuyConfig.enabled) {
    throw new CourierTestQuoteError("NOT_CONNECTED", "Courier quotes are switched off. COURIER_GUY_ENABLED must be true in Render.", 503);
  }
  const missing = missingConnectionConfig();
  if (missing.length > 0) {
    throw new CourierTestQuoteError("NOT_CONNECTED", `Courier Guy is not fully configured in Render. Missing: ${missing.join(", ")}.`, 503);
  }

  const { deliveryAddress, deliveryPickupPoint, parcels, declaredValue } = parseTestQuoteInput(input);
  const collectionAddress = buildCollectionAddress();
  const sentParcels = buildParcels(parcels);
  // Same destination fields as buildDestination() sends for a real order.
  const destination: Record<string, unknown> = deliveryPickupPoint
    ? {
        delivery_pickup_point_id: deliveryPickupPoint.id,
        ...(deliveryPickupPoint.provider ? { delivery_pickup_point_provider: deliveryPickupPoint.provider } : {}),
      }
    : { delivery_address: deliveryAddress };
  const body: Record<string, unknown> = { collection_address: collectionAddress, ...destination, parcels: sentParcels };
  if (declaredValue !== undefined) body.declared_value = declaredValue;

  let json: unknown;
  try {
    json = await postRates(body);
  } catch (error) {
    if (error instanceof RatesHttpError) throw testQuoteFailure(error);
    throw error;
  }

  let result: QuoteResult;
  try {
    result = normalizeQuoteResponse(json);
  } catch {
    throw new CourierTestQuoteError("UNREADABLE", "Courier Guy answered in a format this tool doesn't recognise. Nothing was charged.", 502);
  }

  const settings = await getCourierSettings();
  const options = applyServiceLimits(result.options, parcels, settings.serviceParcelLimits)
    .map(({ rawProvider: _raw, ...rest }) => rest)
    .sort((a, b) => a.price - b.price);
  const codes = deliveryPickupPoint ? [...courierGuyConfig.lockerServiceCodes] : [...courierGuyConfig.autoBookingServiceCodes];
  const preferred = chooseServiceOption(options, codes, settings.serviceParcelLimits);
  return {
    options,
    ...(options.length === 0 ? { message: result.message ?? "Courier Guy returned no services for this route and parcel." } : {}),
    preferredServiceCodes: codes,
    preferredOption: preferred ? { code: preferred.option.serviceLevelCode, price: preferred.option.price, fitChecked: preferred.fitChecked, note: preferred.note } : null,
    diagnostics: buildTestQuoteDiagnostics(json, sentParcels),
    parcels,
    totalWeightKg: Number(parcels.reduce((sum, p) => sum + p.weightKg, 0).toFixed(3)),
    collectionAddress,
    deliveryAddress,
    deliveryPickupPoint,
    quotedAt: new Date().toISOString(),
  };
}

function parseDeclaredValue(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new CourierQuoteError("declaredValue must be a non-negative number.");
  return value;
}

// Quotes the complete parcel configuration: one rate request per courier
// shipment (one for door delivery, which carries every parcel), combined
// into one total per service. Read-only towards Courier Guy.
async function quoteForParcels(order: CourierOrder, parcels: StoredParcel[], settings: CourierSettingsOutput, declaredValue?: number): Promise<QuoteResult> {
  const groups = shipmentGroupsFor(order, parcels.length, settings.lockerParcelsPerShipment);
  if (!groupsCoverParcels(groups, parcels.length)) {
    throw new CourierQuoteError("The order's parcels no longer match its booked shipments. Check the order before quoting.", 409);
  }
  const results: { parcels: number[]; options: QuoteOption[] }[] = [];
  for (const group of groups) {
    // A declared value covers the whole order, so it is only sent when the
    // order travels as one shipment.
    const result = await requestRates(order, group.map((i) => parcels[i - 1]!), groups.length === 1 ? declaredValue : undefined);
    results.push({ parcels: group, options: result.options });
  }
  const options = applyServiceLimits(combineShipmentQuotes(results), parcels, settings.serviceParcelLimits);
  const message =
    options.length === 0
      ? groups.length > 1
        ? `No courier service was offered for all ${groups.length} shipments of this order.`
        : "No courier quote options were returned for this destination and parcel."
      : undefined;
  return { options, ...(message ? { message } : {}), parcels, shipmentGroups: groups };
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
    const parcels = storedParcels(order);
    // An unverified estimate may be quoted (shown as an estimate); booking
    // still needs verified measurements and fetches its own fresh quote.
    if (!parcels || !order.shipping) return;
    if (order.shipping.courierShipmentId || order.shipping.courierBookedAt) return;
    if ((order.courierShipmentParts ?? []).some((p) => p.status !== "PENDING" && p.status !== "FAILED")) return;
    if (order.deliveryMethod === DeliveryMethod.COURIER_LOCKER && !order.lockerPickupPointId) {
      await recordCourierEvent({ orderId: order.id, type: "QUOTE_SKIPPED", source: "SYSTEM", message: "Quote waits until the customer's locker is chosen." });
      return;
    }
    const result = await quoteForParcels(order, parcels, await getCourierSettings());
    await storeQuote(order.id, result);
    const shipmentsText = (result.shipmentGroups?.length ?? 1) > 1 ? ` for ${result.shipmentGroups!.length} separate shipments` : "";
    await recordCourierEvent({
      orderId: order.id,
      type: "QUOTE_REQUESTED",
      source: "SYSTEM",
      message: `Quote fetched automatically for ${parcels.length} parcel(s)${shipmentsText}: ${result.options.length} option(s).`,
    });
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

  const parcels = storedParcels(order);
  if (!parcels) {
    throw new CourierQuoteError("Record the real weight and size of every parcel for this order before getting a quote.", 400);
  }

  const settings = await getCourierSettings();
  const result = await quoteForParcels(order, parcels, settings, parseDeclaredValue(input.declaredValue));
  await storeQuote(order.id, result);
  void recordCourierEvent({
    orderId: order.id,
    type: "QUOTE_REQUESTED",
    source: "ADMIN",
    message: `Quote requested for ${parcels.length} parcel(s)${(result.shipmentGroups?.length ?? 1) > 1 ? ` in ${result.shipmentGroups!.length} separate shipments` : ""}: ${result.options.length} option(s) returned.`,
  });
  return { ...result, ...(parcels.length === 1 ? { parcel: parcels[0] } : {}), bookingCostLimit: settings.bookingCostLimit };
}

// --- Booking rules (pure, unit-tested) --------------------------------------------

// A positive-total order counts as paid only once its payment is PAID. A
// zero-total order counts only when the server itself created it as a
// fully discounted order (paymentMethod MANUAL and PAID), so an unpaid
// order can never slip through by looking "free".
//
// Milestone 207: an order still waiting for payment, expired, or held as
// a payment exception is never fulfilled, and neither is an order staff
// marked as an internal test. Both fields are optional so callers that
// predate them keep working; every live caller passes them.
const NON_FULFILLABLE_CHECKOUT_STATES = new Set(["AWAITING_PAYMENT", "EXPIRED", "PAYMENT_EXCEPTION"]);

export function isPaidForFulfilment(order: { paymentStatus: PaymentStatus; paymentMethod: PaymentMethod; total: number; checkoutState?: string | null; isTestOrder?: boolean }): boolean {
  if (order.isTestOrder) return false;
  if (order.checkoutState && NON_FULFILLABLE_CHECKOUT_STATES.has(order.checkoutState)) return false;
  if (order.paymentStatus !== PaymentStatus.PAID) return false;
  if (order.total > 0) return true;
  return order.paymentMethod === PaymentMethod.MANUAL;
}

export interface BookabilityState {
  // Milestone 207 (optional so older callers and tests keep working).
  checkoutState?: string | null;
  isTestOrder?: boolean;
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
  if (!isPaidForFulfilment({ paymentStatus: state.paymentStatus, paymentMethod: state.paymentMethod, total: state.total, checkoutState: state.checkoutState, isTestOrder: state.isTestOrder })) {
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
  const parts = order.courierShipmentParts ?? [];
  return {
    checkoutState: order.checkoutState,
    isTestOrder: order.isTestOrder,
    orderStatus: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    total: order.total.toNumber(),
    deliveryMethod: order.deliveryMethod,
    digitalOnly: isDigitalOnlyOrder(order.items),
    hasBooking: Boolean(s && (s.trackingNumber || s.courierShipmentId || s.courierBookedAt)),
    // A shipment part whose outcome is unknown (or left in flight without
    // an order claim) blocks everything until staff reconcile it.
    outcomeUncertain:
      Boolean(s?.bookingOutcomeUncertain) || parts.some((p) => p.status === "UNCERTAIN" || (p.status === "IN_FLIGHT" && !s?.bookingInFlightAt)),
    inFlightAt: s?.bookingInFlightAt ?? null,
    parcelRecorded: storedParcels(order) !== null,
    parcelVerified: parcelsVerified(order),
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
  // One reference per parcel when Courier Guy returns them (field names
  // unverified; empty when none are found).
  parcelReferences: string[];
  // Milestone 206.15: when Courier Guy plans to collect from the dispatch
  // address, if the reply says (field names unverified until the pilot).
  collectionFrom: string | null;
}

function parcelReferencesFrom(obj: Record<string, unknown>): string[] {
  const parcels = Array.isArray(obj.parcels) ? obj.parcels : [];
  const refs: string[] = [];
  for (const parcel of parcels.slice(0, 50)) {
    if (!parcel || typeof parcel !== "object") continue;
    const raw = pickFirst(parcel as Record<string, unknown>, ["tracking_reference", "parcel_reference", "reference", "waybill_number"]);
    if (typeof raw !== "string" && typeof raw !== "number") continue;
    const ref = String(raw).trim();
    if (ref && ref.length <= 100 && /^[A-Za-z0-9 _./-]+$/.test(ref)) refs.push(ref);
  }
  return refs;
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
  const collectionRaw = pickFirst(obj, ["estimated_collection", "collection_min_date", "collection_after", "collection_date"]);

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
    parcelReferences: parcelReferencesFrom(obj),
    collectionFrom: typeof collectionRaw === "string" && collectionRaw.trim() ? collectionRaw.trim().slice(0, 40) : null,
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
      courierShipmentParts: { where: { status: "BOOKED" }, orderBy: { partIndex: "asc" }, select: { trackingNumber: true, trackingUrl: true } },
    },
  });
  if (!order?.shipping) return;
  // Separate shipments: every tracking number, and no single link.
  const parts = order.courierShipmentParts ?? [];
  const several = !order.shipping.trackingNumber && parts.length > 1;
  const trackingNumber = several ? parts.map((p) => p.trackingNumber).filter(Boolean).join(", ") || null : order.shipping.trackingNumber ?? parts[0]?.trackingNumber ?? null;
  const trackingUrl = several ? null : order.shipping.trackingUrl ?? parts[0]?.trackingUrl ?? null;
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
      trackingNumber,
      trackingUrl,
      deliveryMethod: order.deliveryMethod,
      lockerName: order.lockerPickupPointName,
      ...(several ? { shipmentCount: parts.length } : {}),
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
  // Milestone 206.13 and 206.15: a booking without a person needs both
  // spending limits, no pause, and either the release or this order being
  // the claimed pilot.
  if (actor === null && !automaticBookingAllowedFor(settings, order.id)) {
    throw new CourierBookingError("Automatic courier booking is not on for this order (paused, not released, or a spending limit is missing).", 503, "AUTO_NOT_ACTIVE");
  }

  const block = bookingBlockReason(bookabilityStateFor(order));
  if (block) throw new CourierBookingError(block.message, block.statusCode, block.code);

  validateDeliveryContact(order);
  const destination = buildDestination(order, CourierBookingError);
  const selection = parseServiceSelection(input);
  const parcels = storedParcels(order)!;
  const groups = shipmentGroupsFor(order, parcels.length, settings.lockerParcelsPerShipment);
  if (!groupsCoverParcels(groups, parcels.length)) {
    throw new CourierBookingError("The order's parcels no longer match its booked shipments. Nothing was booked; check the order.", 409, "PARCELS_CHANGED");
  }
  // Several shipments (a split locker order), or a split booking already
  // under way: each shipment is booked and tracked on its own.
  if (groups.length > 1 || (order.courierShipmentParts ?? []).length > 0) {
    return bookSeparateShipments({ order, parcels, groups, selection, input, actor, settings, destination });
  }

  // The estimate always comes from a fresh server-side quote, never from
  // a price the browser sends.
  let quote: QuoteResult;
  try {
    quote = await quoteForParcels(order, parcels, settings);
  } catch (error) {
    const message = error instanceof CourierQuoteError ? error.message : "Could not get a fresh quote.";
    throw new CourierBookingError(`${message} No booking was created.`, 502);
  }
  const option = findQuotedOption(quote.options, selection);
  if (!option) {
    throw new CourierBookingError("That service is no longer offered for this parcel. Get a new quote and choose again. No booking was created.", 409, "SERVICE_UNAVAILABLE");
  }
  if (option.unavailableReason) {
    throw new CourierBookingError(`${option.unavailableReason} Choose another service. No booking was created.`, 409, "SERVICE_LIMIT");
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
        : `Automatic booking is held: the quote of ${formatRand(option.price)} is above the per-order limit${settings.bookingCostLimit !== null ? ` of ${formatRand(settings.bookingCostLimit)}` : " (none is set)"}. Approve it manually if the cost is acceptable.`,
      409,
      "COST_LIMIT"
    );
  }
  await checkDailyLimit(order.id, option.price, settings, input, actor);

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
  await recheckDailyLimitAfterClaim(order.id, settings, actor);

  await recordCourierEvent({
    orderId: order.id,
    type: "BOOKING_APPROVED",
    source: actor ? "ADMIN" : "SYSTEM",
    message: `${actor ? "Dispatch approved" : "Automatic booking started"}: ${option.serviceName}${option.serviceLevelCode ? ` (${option.serviceLevelCode})` : ""}, ${parcels.length} parcel(s), quoted ${formatRand(option.price)}.`,
    actor,
  });

  const serviceField = option.serviceLevelCode ? { service_level_code: option.serviceLevelCode } : { service_level_id: option.serviceLevelId };
  const body: Record<string, unknown> = {
    collection_address: buildCollectionAddress(),
    collection_contact: buildCollectionContact(),
    ...destination,
    delivery_contact: buildDeliveryContact(order),
    parcels: buildParcels(parcels),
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
    if (actor === null) await pauseAfterAutomaticFailure(order.id, order.orderNumber, settings, uncertain, outcome.message);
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
    autoBookingHeldReason: null,
    autoBookingHeldAt: null,
  };
  if (mapped.trackingNumber) shippingData.trackingNumber = mapped.trackingNumber;
  if (mapped.trackingUrl) shippingData.trackingUrl = mapped.trackingUrl;
  if (mapped.parcelReferences.length) shippingData.courierParcelReferences = mapped.parcelReferences;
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
    message: `Courier booked: ${parcels.length} parcel(s) in one shipment. Tracking ${mapped.trackingNumber ?? "not returned"}${mapped.parcelReferences.length ? ` (parcel references ${mapped.parcelReferences.join(", ")})` : ""}. Cost ${formatRand(actualCost)}.`,
    actor,
  });
  await recordCollectionArranged(order.id, [mapped.collectionFrom]);
  if (mapped.cost !== null && isSignificantCostDifference(option.price, mapped.cost)) {
    await recordCourierEvent({
      orderId: order.id,
      type: "COST_DIFFERENCE",
      source: "SYSTEM",
      message: `Actual courier charge ${formatRand(mapped.cost)} differs from the quote of ${formatRand(option.price)}. Check the Courier Guy invoice.`,
    });
  }
  void queueDispatchEmail(order.orderNumber, order.id).catch(() => {});
  void afterBookingHooks.prepareWaybills(order.id).catch(() => {});

  return { orderNumber: updatedOrder.orderNumber, fulfilmentStatus: updatedOrder.fulfilmentStatus, shipping: updatedShipping };
}

// Milestone 206.13: the daily spending limit, checked before the order is
// claimed (with a clear message), and for automatic booking again right
// after the claim, counting every booking in progress (its own included),
// so two bookings at the same moment can't both slip under the limit.
async function checkDailyLimit(orderId: string, cost: number, settings: CourierSettingsOutput, input: BookCourierShipmentInput, actor: CourierEventActor | null): Promise<void> {
  // No daily limit: nothing to check for a person (automatic booking never
  // gets here without one, see isAutomaticBookingActive).
  if (settings.dailyCourierSpendLimit === null && actor !== null) return;
  const spent = await courierSpendToday(new Date(), orderId);
  const decision = dailyLimitDecision(spent, cost, settings.dailyCourierSpendLimit, input.confirmOverCostLimit === true, actor === null);
  if (decision === "OK") return;
  const limitText = settings.dailyCourierSpendLimit !== null ? formatRand(settings.dailyCourierSpendLimit) : "none";
  await recordCourierEvent({
    orderId,
    type: "DAILY_LIMIT_BLOCKED",
    source: actor ? "ADMIN" : "SYSTEM",
    message: `Booking held: ${formatRand(cost)} on top of ${formatRand(spent)} already spent today is above the daily courier limit (${limitText}).`,
    actor,
  });
  throw new CourierBookingError(
    decision === "NEEDS_CONFIRMATION"
      ? `This booking (${formatRand(cost)}) would take today's courier spending to ${formatRand(spent + cost)}, above your daily limit of ${limitText}. Confirm the higher cost to continue.`
      : `Automatic booking is held: ${formatRand(cost)} would take today's courier spending to ${formatRand(spent + cost)}, above the daily limit (${limitText}). Approve it manually, or it can wait until tomorrow.`,
    409,
    "COST_LIMIT"
  );
}

async function recheckDailyLimitAfterClaim(orderId: string, settings: CourierSettingsOutput, actor: CourierEventActor | null): Promise<void> {
  if (actor !== null) return;
  const limit = settings.dailyCourierSpendLimit;
  const spentWithOpen = await courierSpendToday(new Date());
  if (limit !== null && spentWithOpen <= limit) return;
  await prisma.shipping.update({ where: { orderId }, data: { bookingInFlightAt: null, dispatchApprovedAt: null } });
  await recordCourierEvent({ orderId, type: "DAILY_LIMIT_BLOCKED", source: "SYSTEM", message: "Booking held: another booking at the same moment took today's courier spending to the daily limit. Nothing was booked." });
  throw new CourierBookingError("Automatic booking is held: bookings in progress at the same moment reached today's courier limit. Approve it manually, or it can wait until tomorrow.", 409, "COST_LIMIT");
}

// --- Separate shipments (Milestone 206.3) ----------------------------------------------

// Courier Guy has not confirmed that one locker booking can carry several
// parcels, so a several-parcel locker order is booked as separate
// shipments, each with its own cost, tracking number and waybill. Safety:
//   - one order-level claim (as for single bookings) so two approvals can
//     never run at once;
//   - each shipment has its own row, claimed atomically before its request,
//     and a booked shipment is never sent again (retries skip it);
//   - a rejected shipment stops the run: the shipments already booked stay
//     booked, the order shows a partial booking, and a retry books only the
//     rest after a fresh quote;
//   - an unknown outcome locks the whole order until staff reconcile that
//     shipment against the Courier Guy portal.
// The order counts as booked (courierBookedAt) only when every shipment is.
interface SeparateShipmentsContext {
  order: CourierOrder;
  parcels: StoredParcel[];
  groups: number[][];
  selection: { code: string | null; id: string | null };
  input: BookCourierShipmentInput;
  actor: CourierEventActor | null;
  settings: CourierSettingsOutput;
  destination: Record<string, unknown>;
}

const dec2 = (n: number) => new Prisma.Decimal(n.toFixed(2));

async function bookSeparateShipments(ctx: SeparateShipmentsContext): Promise<BookingResult> {
  const { order, parcels, groups, selection, input, actor, settings, destination } = ctx;
  // Milestone 206.13: split orders may also book automatically (actor null),
  // under the same per-order and daily limits, counted for the whole order.
  const source = actor ? "ADMIN" : "SYSTEM";
  const total = groups.length;
  const parts = order.courierShipmentParts ?? [];
  const bookedParts = parts.filter((p) => p.status === "BOOKED");
  const bookedIndexes = new Set(bookedParts.map((p) => p.partIndex));
  const pending = groups.map((group, i) => ({ partIndex: i + 1, parcels: group })).filter((g) => !bookedIndexes.has(g.partIndex));
  if (pending.length === 0) {
    // Every shipment is booked already; finish the order record only.
    return finalizeSeparateShipments(order.id, actor);
  }

  // Fresh server-side quotes for the shipments still to book.
  const quoted: { partIndex: number; parcels: number[]; option: QuoteOption }[] = [];
  for (const g of pending) {
    const groupParcels = g.parcels.map((i) => parcels[i - 1]!);
    let result: QuoteResult;
    try {
      result = await requestRates(order, groupParcels);
    } catch (error) {
      const message = error instanceof CourierQuoteError ? error.message : "Could not get a fresh quote.";
      throw new CourierBookingError(`${message} No booking was created.`, 502);
    }
    const option = findQuotedOption(applyServiceLimits(result.options, groupParcels, settings.serviceParcelLimits), selection);
    if (!option) {
      throw new CourierBookingError(
        `That service is no longer offered for shipment ${g.partIndex} of ${total}. Get a new quote and choose again. No booking was created.`,
        409,
        "SERVICE_UNAVAILABLE"
      );
    }
    if (option.unavailableReason) {
      throw new CourierBookingError(`Shipment ${g.partIndex} of ${total}: ${option.unavailableReason} Choose another service. No booking was created.`, 409, "SERVICE_LIMIT");
    }
    quoted.push({ ...g, option });
  }
  const alreadySpent = round2(bookedParts.reduce((sum, p) => sum + (p.courierCost?.toNumber() ?? 0), 0));
  const remaining = round2(quoted.reduce((sum, q) => sum + q.option.price, 0));
  const orderTotal = round2(alreadySpent + remaining);
  const serviceName = quoted[0]!.option.serviceName;

  const decision = costLimitDecision(orderTotal, settings.bookingCostLimit, input.confirmOverCostLimit === true, actor === null);
  if (decision !== "OK") {
    await recordCourierEvent({
      orderId: order.id,
      type: "COST_LIMIT_BLOCKED",
      source,
      message: `Booking held: ${total} shipments quoted ${formatRand(orderTotal)} in total, above the booking cost limit${settings.bookingCostLimit !== null ? ` of ${formatRand(settings.bookingCostLimit)}` : ""}.`,
      actor,
    });
    throw new CourierBookingError(
      decision === "NEEDS_CONFIRMATION"
        ? `The ${total} shipments together cost ${formatRand(orderTotal)}, above your booking cost limit of ${formatRand(settings.bookingCostLimit ?? 0)}. Confirm the higher cost to continue.`
        : `Automatic booking is held: the ${total} shipments together cost ${formatRand(orderTotal)}, above the per-order limit${settings.bookingCostLimit !== null ? ` of ${formatRand(settings.bookingCostLimit)}` : " (none is set)"}. Approve it manually if the cost is acceptable.`,
      409,
      "COST_LIMIT"
    );
  }
  // Only what is still to be booked is new spending today.
  await checkDailyLimit(order.id, remaining, settings, input, actor);

  const specialInstructionsCollection =
    typeof input.specialInstructionsCollection === "string" && input.specialInstructionsCollection.trim() ? input.specialInstructionsCollection.trim().slice(0, 500) : undefined;
  const specialInstructionsDelivery =
    typeof input.specialInstructionsDelivery === "string" && input.specialInstructionsDelivery.trim() ? input.specialInstructionsDelivery.trim().slice(0, 500) : undefined;

  // Order-level claim, exactly as for a single booking.
  const now = new Date();
  const claim = await prisma.shipping.updateMany({
    where: { orderId: order.id, courierShipmentId: null, courierBookedAt: null, trackingNumber: null, bookingOutcomeUncertain: false, bookingInFlightAt: null },
    data: { bookingInFlightAt: now, dispatchApprovedAt: now, dispatchApprovedByAdminUserId: actor?.adminUserId ?? null, courierEstimatedCost: dec2(orderTotal) },
  });
  if (claim.count !== 1) {
    throw new CourierBookingError("A booking for this order is already in progress or complete.", 409, "IN_PROGRESS");
  }
  await recheckDailyLimitAfterClaim(order.id, settings, actor);

  // One row per shipment, created before any request so nothing can be
  // booked without a record. Rows that never booked take the new parcels.
  try {
    for (const q of quoted) {
      await prisma.courierShipmentPart.upsert({
        where: { orderId_partIndex: { orderId: order.id, partIndex: q.partIndex } },
        create: { orderId: order.id, partIndex: q.partIndex, parcelIndexes: q.parcels, status: "PENDING" },
        update: {},
      });
      await prisma.courierShipmentPart.updateMany({
        where: { orderId: order.id, partIndex: q.partIndex, status: { in: ["PENDING", "FAILED"] } },
        data: { parcelIndexes: q.parcels },
      });
    }
    await prisma.courierShipmentPart.deleteMany({ where: { orderId: order.id, partIndex: { gt: total }, status: { in: ["PENDING", "FAILED"] } } });
  } catch (error) {
    await prisma.shipping.update({ where: { orderId: order.id }, data: { bookingInFlightAt: null } });
    throw error;
  }

  await recordCourierEvent({
    orderId: order.id,
    type: "BOOKING_APPROVED",
    source,
    message: `${actor ? "Dispatch approved" : "Automatic booking started"}: ${serviceName}, ${parcels.length} parcels as ${total} separate locker shipments${bookedParts.length ? ` (${bookedParts.length} already booked)` : ""}, quoted ${formatRand(orderTotal)} in total.`,
    actor,
  });

  let bookedCount = bookedParts.length;
  const collections: (string | null)[] = [];
  for (const q of quoted) {
    const label = `Shipment ${q.partIndex} of ${total} (parcel${q.parcels.length > 1 ? "s" : ""} ${q.parcels.join(", ")})`;
    const partClaim = await prisma.courierShipmentPart.updateMany({
      where: { orderId: order.id, partIndex: q.partIndex, status: { in: ["PENDING", "FAILED"] } },
      data: {
        status: "IN_FLIGHT",
        attemptedAt: new Date(),
        quotedCost: dec2(q.option.price),
        serviceLevelCode: q.option.serviceLevelCode,
        serviceName: q.option.serviceName,
        error: null,
      },
    });
    if (partClaim.count !== 1) {
      // Can't happen while the order claim is held; never guess.
      const message = `${label} was not in a bookable state. Check the Courier Guy portal before doing anything else.`;
      await prisma.shipping.update({ where: { orderId: order.id }, data: { bookingInFlightAt: null, bookingOutcomeUncertain: true, courierBookingAttemptedAt: new Date(), courierBookingError: message.slice(0, 500) } });
      await recordCourierEvent({ orderId: order.id, type: "BOOKING_UNCERTAIN", source, message, actor });
      if (actor === null) await pauseAfterAutomaticFailure(order.id, order.orderNumber, settings, true, message);
      throw new CourierBookingError(message, 409, "OUTCOME_UNCERTAIN");
    }

    const serviceField = q.option.serviceLevelCode ? { service_level_code: q.option.serviceLevelCode } : { service_level_id: q.option.serviceLevelId };
    const body: Record<string, unknown> = {
      collection_address: buildCollectionAddress(),
      collection_contact: buildCollectionContact(),
      ...destination,
      delivery_contact: buildDeliveryContact(order),
      parcels: buildParcels(q.parcels.map((i) => parcels[i - 1]!)),
      customer_reference: order.orderNumber,
      customer_reference_name: "Order No",
      mute_notifications: false,
      ...serviceField,
    };
    if (specialInstructionsCollection) body.special_instructions_collection = specialInstructionsCollection;
    if (specialInstructionsDelivery) body.special_instructions_delivery = specialInstructionsDelivery;

    const outcome = await postShipment(body);

    if (outcome.kind === "created") {
      const mapped = outcome.mapped;
      const cost = mapped.cost ?? q.option.price;
      await prisma.courierShipmentPart.update({
        where: { orderId_partIndex: { orderId: order.id, partIndex: q.partIndex } },
        data: {
          status: "BOOKED",
          courierShipmentId: mapped.shipmentId,
          trackingNumber: mapped.trackingNumber,
          trackingUrl: mapped.trackingUrl,
          courierCost: dec2(cost),
          serviceLevelCode: mapped.serviceLevelCode ?? q.option.serviceLevelCode,
          serviceName: mapped.serviceLevelName ?? q.option.serviceName,
          parcelReferences: mapped.parcelReferences.length ? mapped.parcelReferences : Prisma.DbNull,
          bookedAt: new Date(),
          error: null,
        },
      });
      bookedCount += 1;
      collections.push(mapped.collectionFrom);
      await recordCourierEvent({
        orderId: order.id,
        type: "BOOKED",
        source,
        message: `${label} booked. Tracking ${mapped.trackingNumber ?? "not returned"}. Cost ${formatRand(cost)}.`,
        actor,
      });
      if (mapped.cost !== null && isSignificantCostDifference(q.option.price, mapped.cost)) {
        await recordCourierEvent({
          orderId: order.id,
          type: "COST_DIFFERENCE",
          source: "SYSTEM",
          message: `${label}: actual charge ${formatRand(mapped.cost)} differs from the quote of ${formatRand(q.option.price)}. Check the Courier Guy invoice.`,
        });
      }
      continue;
    }

    const uncertain = outcome.kind === "uncertain";
    const partial = bookedCount > 0;
    const message = uncertain
      ? `${label}: ${outcome.message}${partial ? ` ${bookedCount} of ${total} shipments are booked.` : ""}`
      : partial
        ? `${label} was rejected by Courier Guy. ${bookedCount} of ${total} shipments are booked and stay booked; the rest are not. Approve again to book only the remaining shipments.`
        : `${label}: ${outcome.message}`;
    await prisma.courierShipmentPart.update({
      where: { orderId_partIndex: { orderId: order.id, partIndex: q.partIndex } },
      data: { status: uncertain ? "UNCERTAIN" : "FAILED", error: outcome.message.slice(0, 500) },
    });
    await prisma.shipping.update({
      where: { orderId: order.id },
      data: { bookingInFlightAt: null, bookingOutcomeUncertain: uncertain, courierBookingAttemptedAt: new Date(), courierBookingError: message.slice(0, 500) },
    });
    await recordCourierEvent({ orderId: order.id, type: uncertain ? "BOOKING_UNCERTAIN" : partial ? "BOOKING_PARTIAL" : "BOOKING_FAILED", source, message, actor });
    if (actor === null) await pauseAfterAutomaticFailure(order.id, order.orderNumber, settings, uncertain || partial, message);
    throw new CourierBookingError(
      uncertain ? `${message} Check the Courier Guy portal before doing anything else, then reconcile on this page.` : message,
      502,
      uncertain ? "OUTCOME_UNCERTAIN" : partial ? "PARTIAL_BOOKING" : "REJECTED"
    );
  }

  await recordCollectionArranged(order.id, collections);
  return finalizeSeparateShipments(order.id, actor);
}

// Milestone 206.15: a shipment booked through the API is collected from the
// dispatch address (collection_address); no separate collection request
// exists. The date Courier Guy plans, if its reply carries one, is kept on
// the order so the pilot shows what was arranged.
async function recordCollectionArranged(orderId: string, collectionDates: (string | null)[]): Promise<void> {
  const dates = [...new Set(collectionDates.filter((d): d is string => Boolean(d)))];
  const address = [courierGuyConfig.collection.streetAddress, courierGuyConfig.collection.city].filter(Boolean).join(", ");
  await recordCourierEvent({
    orderId,
    type: "COLLECTION_ARRANGED",
    source: "SYSTEM",
    message: `Collection by Courier Guy from the dispatch address${address ? ` (${address})` : ""} is part of the booking.${dates.length ? ` Courier Guy collection date: ${dates.join(", ")}.` : " Courier Guy's reply gave no collection date; it collects on its next run."}`,
  });
}

// Milestone 206.15: when a booking made without a person fails, automatic
// booking pauses (and the administrator is emailed) if the outcome is
// unknown, part of a split order is booked, or it was the pilot. A plain
// refusal after the release only holds that one order (Exceptions list).
async function pauseAfterAutomaticFailure(orderId: string, orderNumber: string, settings: CourierSettingsOutput, uncertain: boolean, message: string): Promise<void> {
  const pilot = !(settings.autoBookingReleasedAt instanceof Date) && settings.autoPilotOrderId === orderId;
  if (!uncertain && !pilot) return;
  try {
    await pauseAutomaticBooking(
      uncertain
        ? `An automatic booking for order ${orderNumber} ended without a clear answer from Courier Guy (${message.slice(0, 200)}). Check the Courier Guy portal, reconcile the order, then press Resume.`
        : `The first automatic booking (order ${orderNumber}) was refused by Courier Guy (${message.slice(0, 200)}). Fix the cause and book it from the order, then press Resume.`,
      { orderId, orderNumber }
    );
  } catch (error) {
    console.warn(`[courier-guy] could not pause automatic booking: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

const bookingResultShippingSelect = {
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
} as const;

// When every shipment of a split order is booked: the order counts as
// booked, its courier cost is the sum, and the customer gets one email
// listing every tracking number. The order-level shipment id and tracking
// number stay empty on purpose: each shipment keeps its own, and status
// updates for one shipment can never mark the whole order delivered.
export async function finalizeSeparateShipments(orderId: string, actor: CourierEventActor | null): Promise<BookingResult> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      orderNumber: true,
      fulfilmentStatus: true,
      courierShipmentParts: { orderBy: { partIndex: "asc" }, select: { partIndex: true, status: true, trackingNumber: true, courierCost: true, serviceLevelCode: true, serviceName: true } },
    },
  });
  if (!order) throw new CourierBookingError("Order not found.", 404);
  const parts = order.courierShipmentParts;
  if (parts.length === 0 || parts.some((p) => p.status !== "BOOKED")) {
    throw new CourierBookingError("Not every shipment of this order is booked yet.", 409, "PARTIAL_BOOKING");
  }
  const totalCost = round2(parts.reduce((sum, p) => sum + (p.courierCost?.toNumber() ?? 0), 0));
  const newFulfilmentStatus = order.fulfilmentStatus === FulfilmentStatus.NOT_STARTED || order.fulfilmentStatus === FulfilmentStatus.PACKING ? FulfilmentStatus.READY : undefined;
  const claimed = await prisma.shipping.updateMany({
    where: { orderId, courierBookedAt: null },
    data: {
      courierName: "The Courier Guy",
      courierProvider: "courier-guy",
      courierServiceCode: parts[0]!.serviceLevelCode,
      courierServiceName: parts[0]!.serviceName,
      courierCost: dec2(totalCost),
      courierBookedAt: new Date(),
      bookingInFlightAt: null,
      bookingOutcomeUncertain: false,
      courierBookingAttemptedAt: null,
      courierBookingError: null,
      autoBookingHeldReason: null,
      autoBookingHeldAt: null,
      ...(newFulfilmentStatus ? { status: newFulfilmentStatus } : {}),
    },
  });
  const [updatedOrder, updatedShipping] = await prisma.$transaction([
    prisma.order.update({ where: { id: orderId }, data: newFulfilmentStatus && claimed.count === 1 ? { fulfilmentStatus: newFulfilmentStatus } : {}, select: { orderNumber: true, fulfilmentStatus: true } }),
    prisma.shipping.findUniqueOrThrow({ where: { orderId }, select: bookingResultShippingSelect }),
  ]);
  if (claimed.count === 1) {
    await recordCourierEvent({
      orderId,
      type: "BOOKED",
      source: actor ? "ADMIN" : "SYSTEM",
      message: `All ${parts.length} shipments booked. Tracking ${parts.map((p) => p.trackingNumber ?? "not returned").join(", ")}. Total courier cost ${formatRand(totalCost)}.`,
      actor,
    });
    void queueDispatchEmail(order.orderNumber, orderId).catch(() => {});
    void afterBookingHooks.prepareWaybills(orderId).catch(() => {});
  }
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

// One waybill per courier shipment. A door order (even with several
// parcels) is one shipment; a split locker order has one per shipment,
// chosen with `part` (1, 2, ...).
export async function getCourierWaybill(orderNumber: string, actor: CourierEventActor, part?: unknown): Promise<WaybillResult> {
  if (!courierGuyConfig.enabled || !courierGuyConfig.apiKey) {
    throw new CourierBookingError("Courier Guy is not connected yet.", 503);
  }
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    select: {
      id: true,
      shipping: { select: { courierShipmentId: true } },
      courierShipmentParts: { where: { status: "BOOKED" }, orderBy: { partIndex: "asc" }, select: { partIndex: true, courierShipmentId: true } },
    },
  });
  if (!order) throw new CourierBookingError(`Order not found: ${orderNumber}`, 404);
  const bookedParts = order.courierShipmentParts ?? [];
  let shipmentId: string | null | undefined = order.shipping?.courierShipmentId;
  let label = "";
  if (part !== undefined && part !== null && part !== "") {
    const partIndex = Number(part);
    if (!Number.isInteger(partIndex) || partIndex < 1) throw new CourierBookingError("Choose a shipment number.", 400);
    const found = bookedParts.find((p) => p.partIndex === partIndex);
    if (!found?.courierShipmentId) throw new CourierBookingError(`Shipment ${partIndex} of this order is not booked, so there is no waybill for it.`, 400);
    shipmentId = found.courierShipmentId;
    label = ` (shipment ${partIndex} of ${bookedParts.length})`;
  } else if (!shipmentId && bookedParts.length > 0) {
    throw new CourierBookingError("This order was sent as separate shipments. Open the waybill of each shipment.", 400);
  }
  if (!shipmentId) throw new CourierBookingError("This order has no Courier Guy shipment yet, so there is no waybill.", 400);

  const fetched = await fetchWaybill(shipmentId);
  if (!fetched.ok) throw new CourierBookingError(fetched.message, 502);
  await recordCourierEvent({ orderId: order.id, type: "WAYBILL_DOWNLOADED", source: "ADMIN", message: `Waybill opened${label}.`, actor });
  // Milestone 206.15: a waybill opened for the pilot order also verifies it.
  await verifyPilotAfterWaybill(order.id, orderNumber, true, "").catch(() => {});
  return fetched.result;
}

// One GET /shipments/label request. Never books or changes anything.
async function fetchWaybill(shipmentId: string): Promise<{ ok: true; result: WaybillResult } | { ok: false; message: string }> {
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
    return { ok: false, message: "Could not reach Courier Guy for the waybill. Please try again shortly." };
  } finally {
    clearTimeout(timeoutId);
  }
  if (!response.ok) {
    return { ok: false, message: `Courier Guy waybill request failed (${response.status}). You can also print it from the Courier Guy portal.` };
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const result = parseWaybillResponse(response.headers.get("content-type") ?? "", buffer);
  if (!result) return { ok: false, message: "Courier Guy returned a waybill response this site doesn't recognise. Print it from the Courier Guy portal instead." };
  return { ok: true, result };
}

export const WAYBILL_PREPARE_DELAYS_MS = [5_000, 30_000];

// Booking tests stub one Courier Guy call at a time; the delayed waybill
// check would outlive them, so it is switched off while test files run.
// Its own tests call prepareWaybillsAfterBooking directly.
export const afterBookingHooks: { prepareWaybills: (orderId: string) => Promise<void> } = {
  prepareWaybills: (orderId) => (isRunningTestFiles() ? Promise.resolve() : prepareWaybillsAfterBooking(orderId)),
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Milestone 206.13: right after a booking, checks that Courier Guy has the
// waybill of every shipment, so staff see "Waybill ready" and just print.
// Tries twice (Courier Guy may need a moment). Nothing is stored but the
// result. Never throws.
export async function prepareWaybillsAfterBooking(orderId: string, delaysMs: readonly number[] = WAYBILL_PREPARE_DELAYS_MS): Promise<void> {
  if (!courierGuyConfig.enabled || !courierGuyConfig.apiKey) return;
  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        orderNumber: true,
        shipping: { select: { courierShipmentId: true, trackingNumber: true } },
        courierShipmentParts: { where: { status: "BOOKED" }, orderBy: { partIndex: "asc" }, select: { partIndex: true, courierShipmentId: true, trackingNumber: true } },
      },
    });
    if (!order) return;
    let allReady = true;
    let lastProblem = "";
    const parts = order.courierShipmentParts ?? [];
    const targets = parts.length
      ? parts.filter((p) => p.courierShipmentId).map((p) => ({ id: p.courierShipmentId!, label: ` for shipment ${p.partIndex} of ${parts.length}` }))
      : order.shipping?.courierShipmentId
        ? [{ id: order.shipping.courierShipmentId, label: "" }]
        : [];
    for (const target of targets) {
      let last = "";
      let ready = false;
      for (const delay of delaysMs) {
        await wait(delay);
        const fetched = await fetchWaybill(target.id);
        if (fetched.ok) {
          ready = true;
          break;
        }
        last = fetched.message;
      }
      await recordCourierEvent({
        orderId,
        type: ready ? "WAYBILL_READY" : "WAYBILL_NOT_READY",
        source: "SYSTEM",
        message: ready ? `Waybill ready to print${target.label}.` : `Waybill not available yet${target.label}: ${last} Try Print waybill again shortly.`,
      });
      if (!ready) {
        allReady = false;
        lastProblem = last;
      }
    }
    if (targets.length === 0) return;
    // Milestone 206.15: the pilot order's waybill releases (or pauses)
    // automatic booking; the first booking also proves a tracking lookup.
    await verifyPilotAfterWaybill(orderId, order.orderNumber, allReady, lastProblem || "no waybill returned");
    const trackingRef = order.shipping?.trackingNumber ?? (order.courierShipmentParts ?? []).find((p) => p.trackingNumber)?.trackingNumber ?? null;
    if (trackingRef) await firstTrackingLookup(orderId, order.orderNumber, trackingRef);
  } catch (error) {
    console.warn(`[courier-guy] waybill check after booking failed: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

// Milestone 206.15: until one tracking lookup has worked, every booking
// tries one read-only lookup of its tracking number, so the first genuine
// shipment proves it. A failure is recorded and the administrator told;
// booking carries on (tracking lookups are not needed to book).
async function firstTrackingLookup(orderId: string, orderNumber: string, reference: string): Promise<void> {
  const proven = await prisma.courierEvent.findFirst({ where: { type: "TRACKING_LOOKUP_OK" }, select: { id: true } });
  if (proven) return;
  try {
    const { checkTracking } = await import("./courierChecks.service.js");
    const result = await checkTracking(reference);
    if (result.ok) {
      await recordCourierEvent({ orderId, type: "TRACKING_LOOKUP_OK", source: "SYSTEM", message: `Tracking lookup worked for ${reference}${result.status ? ` (Courier Guy status: ${result.status})` : ""}.` });
      return;
    }
    const message = `Tracking lookup for ${reference} did not work: ${result.message ?? "no answer"}. Booking is not affected; the order page has Look up tracking to try again.`;
    await recordCourierEvent({ orderId, type: "TRACKING_LOOKUP_FAILED", source: "SYSTEM", message });
    await automationAlerts.send("A tracking lookup did not work", message, orderNumber, `tracking-lookup-failed:${orderId}`);
  } catch (error) {
    console.warn(`[courier-guy] first tracking lookup failed: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

// Milestone 206.15: orders held only because the pilot was not verified yet
// or automatic booking was paused book themselves once that clears. One at
// a time, each through the same checks and limits as Pack and confirm.
export async function sweepWaitingOrders(): Promise<{ checked: number; booked: number }> {
  const waiting = await prisma.shipping.findMany({
    where: { courierBookedAt: null, courierShipmentId: null, OR: SELF_CLEARING_HOLDS.map((prefix) => ({ autoBookingHeldReason: { startsWith: prefix } })) },
    orderBy: { autoBookingHeldAt: "asc" },
    take: 50,
    select: { order: { select: { orderNumber: true } } },
  });
  let booked = 0;
  for (const row of waiting) {
    if ((await autoBookAfterPacking(row.order.orderNumber)) === "BOOKED") booked += 1;
  }
  return { checked: waiting.length, booked };
}
automationSweep.run = async () => {
  await sweepWaitingOrders();
};

// --- Locker search -------------------------------------------------------------------

export interface LockerOption {
  id: string;
  provider: string | null;
  name: string;
  address: string;
  // Milestone 206.9: set only by checkout's locker search (see
  // utils/lockerChoiceToken.ts).
  token?: string;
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
    // Milestone 206.10: some live street lines already end with the suburb,
    // town and postal code (". 1270 Stanza Bopape Street, Colbyn,
    // Pretoria, 1183"), which printed them twice. A part already in the
    // street line is left out, and stray leading punctuation is dropped.
    const street = (cleanText(a.street_address, 80) ?? "").replace(/^[\s.,;-]+/, "");
    const streetWords = ` ${normaliseForMatch(street)} `;
    const rest = ["local_area", "city", "code"]
      .map((key) => cleanText(a[key], 80))
      .filter((part): part is string => Boolean(part) && !streetWords.includes(` ${normaliseForMatch(part)} `));
    return [street, ...rest].filter(Boolean).join(", ");
  }
  return "";
}

// Milestone 206.9: live answers mark each point with is_hidden and a status
// ("online"). A customer is never offered a hidden point or one Courier Guy
// reports as anything but online. A point without these fields is kept.
export function isOpenPickupPoint(obj: Record<string, unknown>): boolean {
  if (obj.is_hidden === true) return false;
  return typeof obj.status !== "string" || obj.status.trim().toLowerCase() === "online";
}

export function mapLockerResponse(raw: unknown, max: number = LOCKER_RESULTS_MAX, openOnly = false): LockerOption[] {
  const entries = findArray(raw, ["pickup_points", "data", "results"]) ?? [];
  const lockers: LockerOption[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    if (openOnly && !isOpenPickupPoint(obj)) continue;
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
    if (lockers.length >= max) break;
  }
  return lockers;
}

// Milestone 206.10: Courier Guy answers in locker ID order, so a search for
// "Hatfield" can list a Germiston locker on Hatfield Avenue before the
// lockers in Hatfield itself. Checkout shows five results first, so the
// closest matches are moved up: a match on the locker's name, suburb,
// postal code or town beats a match on its street. Ties keep Courier Guy's
// order. Nothing is added or removed here.
function normaliseForMatch(raw: unknown): string {
  return typeof raw === "string" ? raw.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() : "";
}

export function lockerRelevance(obj: Record<string, unknown>, query: string): number {
  const q = normaliseForMatch(query);
  if (!q) return 0;
  const name = normaliseForMatch(pickFirst(obj, ["name", "title", "description"]));
  const rawAddress = pickFirst(obj, ["address", "location.address"]);
  const address = rawAddress && typeof rawAddress === "object" ? (rawAddress as Record<string, unknown>) : {};
  const suburb = normaliseForMatch(address.local_area);
  const city = normaliseForMatch(address.city);
  const code = normaliseForMatch(address.code);
  const street = normaliseForMatch(typeof rawAddress === "string" ? rawAddress : address.street_address);

  let score = 0;
  if (name === q) score = Math.max(score, 100);
  else if (name.startsWith(q)) score = Math.max(score, 80);
  else if (` ${name}`.includes(` ${q}`)) score = Math.max(score, 60);
  else if (name.includes(q)) score = Math.max(score, 30);
  if (suburb && suburb === q) score = Math.max(score, 70);
  else if (suburb && ` ${suburb}`.includes(` ${q}`)) score = Math.max(score, 45);
  if (code && code === q) score = Math.max(score, 70);
  if (city && city === q) score = Math.max(score, 50);
  else if (city && ` ${city}`.includes(` ${q}`)) score = Math.max(score, 35);
  if (street && street.includes(q)) score = Math.max(score, 10);
  return score;
}

export function rankLockerEntries(raw: unknown, query: string): { pickup_points: unknown[] } {
  const entries = findArray(raw, ["pickup_points", "data", "results"]) ?? [];
  const ranked = entries
    .map((entry, index) => ({
      entry,
      index,
      score: entry && typeof entry === "object" ? lockerRelevance(entry as Record<string, unknown>, query) : 0,
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((item) => item.entry);
  return { pickup_points: ranked };
}

export function isLockerPickerAvailable(): boolean {
  return courierGuyConfig.enabled && courierGuyConfig.lockerPickerEnabled && Boolean(courierGuyConfig.apiKey);
}

export async function searchCourierLockers(rawQuery: unknown): Promise<LockerOption[]> {
  if (!isLockerPickerAvailable()) {
    throw new CourierLockerError("Locker search is not available yet.", 503);
  }
  return fetchCheckoutLockers(rawQuery);
}

// The search checkout uses, exactly. Milestone 206.9: the owner's Courier
// checks page calls this too (with the picker still off) to preview what a
// customer would see; nothing else may bypass the picker flag.
export async function fetchCheckoutLockers(rawQuery: unknown): Promise<LockerOption[]> {
  if (!courierGuyConfig.enabled || !courierGuyConfig.apiKey) {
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
    // type=locker: without it Courier Guy also returns points that are not
    // lockers (82 against 46 for "Sandton" on 13 December 2026).
    response = await fetch(`${courierGuyConfig.baseUrl}/pickup-points?search=${encodeURIComponent(query)}&type=locker`, {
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
  // Each locker carries the search's signature; order creation only
  // accepts a locker that comes back with it (Milestone 206.9).
  const now = Date.now();
  // Milestone 206.10: closest matches first, before the 20 result cap.
  return mapLockerResponse(rankLockerEntries(json, query), LOCKER_RESULTS_MAX, true).map((locker) => ({ ...locker, token: signLockerChoice(locker, now) }));
}

// Picks the first approved code (in priority order) present in the quote,
// cheapest if several share it.
export function selectApprovedServiceOption(options: QuoteOption[], approvedCodes: readonly string[]): QuoteOption | null {
  for (const rawApprovedCode of approvedCodes) {
    const approvedCode = normalizeServiceCode(rawApprovedCode);
    const matches = options.filter((option) => !option.unavailableReason && option.serviceLevelCode && normalizeServiceCode(option.serviceLevelCode) === approvedCode);
    if (matches.length === 0) continue;
    return [...matches].sort((a, b) => a.price - b.price)[0] ?? null;
  }
  return null;
}

// Codes that mean "nothing for a person to do here": never booked
// (collection, digital, unpaid, cancelled) or already being handled.
const SILENT_BLOCKS = new Set(["ORDER_TERMINAL", "COLLECTION", "DIGITAL_ONLY", "NOT_PAID", "ALREADY_BOOKED", "IN_PROGRESS"]);

// Milestone 206.13: once released after the pilot shipment, a packed order
// books itself: cheapest approved door service, or the smallest locker
// compartment that fits, within the per-order and daily limits. Split
// orders book every shipment. Anything it can't do is left for a person
// with the reason on the order (Exceptions list). Never throws.
export type AutomaticBookingOutcome = "BOOKED" | "HELD" | "NONE";

export async function autoBookAfterPacking(orderNumber: string): Promise<AutomaticBookingOutcome> {
  if (!courierGuyConfig.enabled || !courierGuyConfig.bookingEnabled || !courierGuyConfig.autoBookingEnabled) return "NONE";
  try {
    const settings = await getCourierSettings();
    const released = settings.autoBookingReleasedAt instanceof Date;
    // Neither released nor an authorised pilot: every booking is approved by
    // a person.
    if (!released && !(settings.autoPilotAuthorisedAt instanceof Date)) return "NONE";

    const order = await loadCourierOrder(orderNumber);
    if (!order) return "NONE";
    const hold = async (message: string): Promise<AutomaticBookingOutcome> => {
      await holdForStaff(order.id, orderNumber, message);
      return "HELD";
    };
    if (order.createdAt < AUTO_BOOKING_EARLIEST_ORDER_DATE) {
      return hold("Automatic booking never runs for orders placed before Milestone 206. Approve this booking manually.");
    }
    const block = bookingBlockReason(bookabilityStateFor(order));
    // Collection, digital, unpaid, cancelled or already booked: never booked
    // and nothing for a person to do. Anything else is held with its reason.
    if (block) return SILENT_BLOCKS.has(block.code) ? "NONE" : hold(block.message);
    if (settings.autoBookingPausedAt instanceof Date) {
      return hold(`${PAUSED_HOLD}${settings.autoBookingPausedReason ? ` (${settings.autoBookingPausedReason})` : ""}. This order books itself when automatic booking is resumed in Courier Settings, or approve it manually.`);
    }
    if (!isAutomaticBookingActive(settings)) {
      return hold("Automatic booking needs both the per-order and the daily courier limit set in Courier Settings. Approve this booking manually.");
    }
    // Milestone 206.15: before the release only the pilot books itself.
    const waitForPilot = async (): Promise<AutomaticBookingOutcome> => {
      const pilot = settings.autoPilotOrderId ? await prisma.order.findUnique({ where: { id: settings.autoPilotOrderId }, select: { orderNumber: true } }).catch(() => null) : null;
      return hold(`${PILOT_WAIT_HOLD}${pilot ? ` (order ${pilot.orderNumber})` : ""}. This order books itself automatically once that passes, or approve it manually.`);
    };
    if (!released && settings.autoPilotOrderId && settings.autoPilotOrderId !== order.id) return waitForPilot();
    const codes = serviceCodesFor(order.deliveryMethod);
    if (codes.length === 0) {
      return hold("No approved Courier Guy service codes are configured for automatic booking. Approve the booking manually.");
    }

    const parcels = storedParcels(order)!;
    let quote: QuoteResult;
    try {
      quote = await quoteForParcels(order, parcels, settings);
    } catch {
      return hold("Automatic booking could not get a courier quote. Approve the booking manually.");
    }
    await storeQuote(order.id, quote).catch(() => {});
    const choice = chooseAutomaticService(quote.options, order.deliveryMethod, codes, settings.serviceParcelLimits);
    if (!choice?.option.serviceLevelCode) {
      return hold("No approved Courier Guy service was offered that can carry these parcels. Approve the booking manually.");
    }
    // A locker compartment that is too small can't be closed, so a locker is
    // only booked automatically once its size limits are entered and checked.
    if (order.deliveryMethod === DeliveryMethod.COURIER_LOCKER && !choice.fitChecked) {
      return hold(`${choice.note} Approve the locker booking manually.`);
    }

    // The first eligible order claims the pilot; if another order claimed it
    // a moment ago, this one waits for it.
    let claimedPilot = false;
    if (!released) {
      if (!(await claimPilot(order.id, orderNumber))) return waitForPilot();
      claimedPilot = true;
    }

    try {
      await bookCourierShipment(orderNumber, { serviceLevelCode: choice.option.serviceLevelCode }, null);
      return "BOOKED";
    } catch (error) {
      // Nothing reached Courier Guy (a limit, a changed quote, a claim held
      // elsewhere): the pilot goes back to the next eligible order.
      const reachedCourier = error instanceof CourierBookingError && ["OUTCOME_UNCERTAIN", "REJECTED", "PARTIAL_BOOKING"].includes(error.code ?? "");
      if (claimedPilot && !reachedCourier) {
        await prisma.courierSettings.updateMany({ where: { id: "default", autoPilotOrderId: order.id, autoBookingReleasedAt: null }, data: { autoPilotOrderId: null } }).catch(() => {});
      }
      if (error instanceof CourierBookingError && error.code && SILENT_BLOCKS.has(error.code)) return "NONE";
      // Rejections and unknown outcomes were also recorded on the order by
      // bookCourierShipment; an unknown outcome stays locked until reconciled.
      return hold(error instanceof Error ? error.message : "Automatic booking failed. Approve the booking manually.");
    }
  } catch (error) {
    console.warn(`[courier-guy] automatic booking failed for order=${orderNumber}: ${error instanceof Error ? error.message : "unknown error"}`);
    return "NONE";
  }
}
