// Milestone 206.1: automatic packaging. When an order is paid, choose
// verified packaging and fill in the packed weight and outside size, so
// staff only pack, confirm and approve. Never invents measurements: any
// missing or unverified data sends the order to staff instead.

import { DeliveryMethod, OrderStatus, Prisma, ProductType } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { autoQuoteForOrder, isDigitalOnlyOrder, isPaidForFulfilment } from "./courierGuy.service.js";
import { recordCourierEvent } from "./courierSettings.service.js";

type Dims = [number, number, number];

export interface PackUnit {
  label: string;
  // How many of this unit ONE line unit contains (1 for a single product,
  // the component quantity for a bundle part).
  quantity: number;
  weightGrams: number | null;
  weightVerified: boolean;
  dims: Dims | null;
  dimsVerified: boolean;
}

export interface PackLine {
  label: string;
  quantity: number;
  defaultProfileId: string | null;
  units: PackUnit[];
}

export interface ProfileForSelection {
  id: string;
  name: string;
  isVerified: boolean;
  isActive: boolean;
  packagingWeightKg: number;
  packagingCost: number;
  outer: Dims;
  inner: Dims | null;
  maxContentsWeightKg: number | null;
}

export type PackagingDecision =
  | {
      status: "AUTO_STANDARD" | "AUTO_CAPACITY";
      profile: ProfileForSelection;
      parcel: { weightKg: number; lengthCm: number; widthCm: number; heightCm: number };
      contentsWeightGrams: number;
      note: string;
    }
  | { status: "MANUAL"; reason: string; contentsWeightGrams: number | null };

const desc = (d: Dims): Dims => [...d].sort((a, b) => b - a) as Dims;
const volume = (d: Dims) => d[0] * d[1] * d[2];

function packedParcel(profile: ProfileForSelection, contentsGrams: number) {
  return {
    weightKg: Math.round(contentsGrams + profile.packagingWeightKg * 1000) / 1000,
    lengthCm: profile.outer[0],
    widthCm: profile.outer[1],
    heightCm: profile.outer[2],
  };
}

// Conservative fit check for flat items stacked in one box: every item's
// two largest sides must fit the box's two largest inside sides, and the
// stacked thicknesses must fit the remaining inside side.
export function fitsStacked(inner: Dims, items: { dims: Dims; count: number }[]): boolean {
  const [A, B, C] = desc(inner);
  let stack = 0;
  for (const item of items) {
    const [a, b, c] = desc(item.dims);
    if (a > A || b > B) return false;
    stack += c * item.count;
  }
  return stack <= C;
}

export function choosePackaging(lines: PackLine[], profiles: ProfileForSelection[]): PackagingDecision {
  const units = lines.flatMap((line) => line.units.map((unit) => ({ unit, count: unit.quantity * line.quantity })));
  if (units.length === 0) return { status: "MANUAL", reason: "This order has no physical items to pack.", contentsWeightGrams: null };

  const unweighed = units.find(({ unit }) => unit.weightGrams === null || !unit.weightVerified);
  if (unweighed) {
    return {
      status: "MANUAL",
      reason: `${unweighed.unit.label} has no verified weight, so the parcel must be weighed and entered by hand.`,
      contentsWeightGrams: null,
    };
  }
  const contents = units.reduce((sum, { unit, count }) => sum + unit.weightGrams! * count, 0);
  const usable = profiles.filter((p) => p.isActive && p.isVerified);

  // Standard order: one unit of one product (or one bundle) with a
  // verified default packaging profile.
  let standardNote = "";
  if (lines.length === 1 && lines[0]!.quantity === 1 && lines[0]!.defaultProfileId) {
    const profile = usable.find((p) => p.id === lines[0]!.defaultProfileId);
    if (!profile) {
      standardNote = " Its default packaging is not verified.";
    } else if (profile.maxContentsWeightKg !== null && contents > profile.maxContentsWeightKg * 1000) {
      standardNote = " The contents are heavier than its default packaging allows.";
    } else {
      return {
        status: "AUTO_STANDARD",
        profile,
        parcel: packedParcel(profile, contents),
        contentsWeightGrams: contents,
        note: `Standard packaging for ${lines[0]!.label}.`,
      };
    }
  }

  // Mixed carts and multiple quantities: smallest verified packaging whose
  // inside size and weight limit really fit everything.
  const unsized = units.find(({ unit }) => !unit.dims || !unit.dimsVerified);
  if (unsized) {
    return {
      status: "MANUAL",
      reason: `${unsized.unit.label} has no verified size, so suitable packaging can't be chosen automatically.${standardNote}`,
      contentsWeightGrams: contents,
    };
  }
  const items = units.map(({ unit, count }) => ({ dims: unit.dims!, count }));
  const fitting = usable
    .filter((p) => p.inner && p.maxContentsWeightKg !== null && contents <= p.maxContentsWeightKg * 1000 && fitsStacked(p.inner, items))
    .sort((a, b) => volume(a.inner!) - volume(b.inner!) || a.packagingWeightKg - b.packagingWeightKg);
  const chosen = fitting[0];
  if (!chosen) {
    return {
      status: "MANUAL",
      reason: `No verified packaging with a known inside size and weight limit fits these items.${standardNote}`,
      contentsWeightGrams: contents,
    };
  }
  return {
    status: "AUTO_CAPACITY",
    profile: chosen,
    parcel: packedParcel(chosen, contents),
    contentsWeightGrams: contents,
    note: `Smallest verified packaging that fits all ${units.reduce((n, u) => n + u.count, 0)} item(s).`,
  };
}

// --- Loading an order ------------------------------------------------------------

const unitSelect = {
  shippingWeightGrams: true,
  shippingWeightVerified: true,
  shippingLengthCm: true,
  shippingWidthCm: true,
  shippingHeightCm: true,
  shippingDimensionsVerified: true,
} as const;

type UnitRow = {
  shippingWeightGrams: number | null;
  shippingWeightVerified: boolean;
  shippingLengthCm: Prisma.Decimal | null;
  shippingWidthCm: Prisma.Decimal | null;
  shippingHeightCm: Prisma.Decimal | null;
  shippingDimensionsVerified: boolean;
};

function dimsOf(row: UnitRow | null): Dims | null {
  if (!row?.shippingLengthCm || !row.shippingWidthCm || !row.shippingHeightCm) return null;
  return [row.shippingLengthCm.toNumber(), row.shippingWidthCm.toNumber(), row.shippingHeightCm.toNumber()];
}

// A variant's own values win; otherwise the product's apply.
function toUnit(label: string, quantity: number, product: UnitRow, variant: UnitRow | null): PackUnit {
  const useVariantWeight = variant && variant.shippingWeightGrams !== null;
  const variantDims = dimsOf(variant);
  return {
    label,
    quantity,
    weightGrams: useVariantWeight ? variant!.shippingWeightGrams : product.shippingWeightGrams,
    weightVerified: useVariantWeight ? variant!.shippingWeightVerified : product.shippingWeightGrams !== null && product.shippingWeightVerified,
    dims: variantDims ?? dimsOf(product),
    dimsVerified: variantDims ? variant!.shippingDimensionsVerified : product.shippingDimensionsVerified,
  };
}

export async function loadPackLines(orderId: string): Promise<PackLine[]> {
  const items = await prisma.orderItem.findMany({
    where: { orderId, productType: ProductType.PHYSICAL },
    select: {
      productName: true,
      quantity: true,
      variant: { select: { ...unitSelect, defaultPackagingProfileId: true } },
      product: {
        select: {
          name: true,
          ...unitSelect,
          defaultPackagingProfileId: true,
          bundleComponents: {
            select: { quantity: true, componentProduct: { select: { name: true, ...unitSelect } }, componentVariant: { select: unitSelect } },
          },
        },
      },
    },
  });

  return items.map((item) => {
    if (!item.product) {
      return { label: item.productName, quantity: item.quantity, defaultProfileId: null, units: [{ label: item.productName, quantity: 1, weightGrams: null, weightVerified: false, dims: null, dimsVerified: false }] };
    }
    const units = item.product.bundleComponents.length
      ? item.product.bundleComponents.map((c) => toUnit(c.componentProduct.name, c.quantity, c.componentProduct, c.componentVariant))
      : [toUnit(item.productName, 1, item.product, item.variant)];
    return {
      label: item.productName,
      quantity: item.quantity,
      defaultProfileId: item.variant?.defaultPackagingProfileId ?? item.product.defaultPackagingProfileId,
      units,
    };
  });
}

export async function loadProfilesForSelection(): Promise<ProfileForSelection[]> {
  const rows = await prisma.packagingProfile.findMany({ where: { isActive: true } });
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    isVerified: p.isVerified,
    isActive: p.isActive,
    packagingWeightKg: p.packagingWeightKg.toNumber(),
    packagingCost: p.packagingCost.toNumber(),
    outer: [p.lengthCm.toNumber(), p.widthCm.toNumber(), p.heightCm.toNumber()],
    inner: p.innerLengthCm && p.innerWidthCm && p.innerHeightCm ? [p.innerLengthCm.toNumber(), p.innerWidthCm.toNumber(), p.innerHeightCm.toNumber()] : null,
    maxContentsWeightKg: p.maxContentsWeightKg ? p.maxContentsWeightKg.toNumber() : null,
  }));
}

// --- Applying to an order -----------------------------------------------------------

export type AutoPackagingOutcome = { applied: true; decision: PackagingDecision } | { applied: false; reason: string; decision?: PackagingDecision };

// Writes the chosen packaging and measurements onto the order's Shipping
// row as a snapshot. Never overwrites staff-entered measurements or a
// packed or booked parcel.
export async function applyAutomaticPackaging(orderNumber: string): Promise<AutoPackagingOutcome> {
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    select: {
      id: true,
      status: true,
      paymentStatus: true,
      paymentMethod: true,
      total: true,
      deliveryMethod: true,
      items: { select: { productType: true } },
      shipping: { select: { parcelSource: true, packedAt: true, courierShipmentId: true, courierBookedAt: true, bookingInFlightAt: true, bookingOutcomeUncertain: true } },
    },
  });
  if (!order?.shipping) return { applied: false, reason: "Order not found." };
  if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.REFUNDED) return { applied: false, reason: "Order is closed." };
  if (order.deliveryMethod === DeliveryMethod.COLLECTION) return { applied: false, reason: "Collection orders are not sent with a courier." };
  if (isDigitalOnlyOrder(order.items)) return { applied: false, reason: "Nothing physical to pack." };
  if (!isPaidForFulfilment({ paymentStatus: order.paymentStatus, paymentMethod: order.paymentMethod, total: order.total.toNumber() })) {
    return { applied: false, reason: "Order is not paid." };
  }
  const s = order.shipping;
  if (s.courierShipmentId || s.courierBookedAt || s.bookingInFlightAt || s.bookingOutcomeUncertain) return { applied: false, reason: "A booking exists or is in progress." };
  if (s.packedAt) return { applied: false, reason: "Already packed; change measurements by hand if needed." };
  if (s.parcelSource === "MANUAL") return { applied: false, reason: "Staff entered measurements by hand; they are kept." };

  const decision = choosePackaging(await loadPackLines(order.id), await loadProfilesForSelection());

  if (decision.status === "MANUAL") {
    await prisma.shipping.update({
      where: { orderId: order.id },
      data: { autoPackagingNote: decision.reason.slice(0, 500), contentsWeightGrams: decision.contentsWeightGrams },
    });
    await recordCourierEvent({ orderId: order.id, type: "PACKAGING_NEEDS_STAFF", source: "SYSTEM", message: decision.reason });
    return { applied: false, reason: decision.reason, decision };
  }

  const { profile, parcel } = decision;
  await prisma.shipping.update({
    where: { orderId: order.id },
    data: {
      parcelWeightKg: new Prisma.Decimal(parcel.weightKg),
      parcelLengthCm: new Prisma.Decimal(parcel.lengthCm),
      parcelWidthCm: new Prisma.Decimal(parcel.widthCm),
      parcelHeightCm: new Prisma.Decimal(parcel.heightCm),
      packagingProfileId: profile.id,
      packagingCost: new Prisma.Decimal(profile.packagingCost),
      parcelSource: decision.status,
      parcelMeasurementsVerified: true,
      packagingProfileName: profile.name,
      packagingWeightKgSnapshot: new Prisma.Decimal(profile.packagingWeightKg),
      contentsWeightGrams: decision.contentsWeightGrams,
      autoPackagingNote: decision.note,
    },
  });
  await recordCourierEvent({
    orderId: order.id,
    type: "PACKAGING_ASSIGNED",
    source: "SYSTEM",
    message: `Packaging chosen automatically: ${profile.name}. Packed weight ${parcel.weightKg} kg (products ${decision.contentsWeightGrams} g), outside ${parcel.lengthCm} x ${parcel.widthCm} x ${parcel.heightCm} cm.`,
  });
  void autoQuoteForOrder(orderNumber).catch(() => {});
  return { applied: true, decision };
}

// --- After verified payment -----------------------------------------------------------

// Called once per order when payment becomes PAID (PayFast ITN, an
// admin's bank-transfer confirmation, or a fully discounted order). Records
// the next step and, for courier orders, chooses packaging. Never books a
// courier. Never throws.
export async function prepareFulfilmentForPaidOrder(orderNumber: string): Promise<void> {
  try {
    const order = await prisma.order.findUnique({
      where: { orderNumber },
      select: { id: true, paymentStatus: true, paymentMethod: true, total: true, status: true, deliveryMethod: true, items: { select: { productType: true } } },
    });
    if (!order) return;
    if (!isPaidForFulfilment({ paymentStatus: order.paymentStatus, paymentMethod: order.paymentMethod, total: order.total.toNumber() })) return;
    if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.REFUNDED) return;
    if (isDigitalOnlyOrder(order.items)) return;

    const already = await prisma.courierEvent.findFirst({ where: { orderId: order.id, type: "PAYMENT_VERIFIED" }, select: { id: true } });
    if (already) return;

    const isCollection = order.deliveryMethod === DeliveryMethod.COLLECTION;
    await recordCourierEvent({
      orderId: order.id,
      type: "PAYMENT_VERIFIED",
      source: "SYSTEM",
      message: isCollection
        ? "Payment verified. Prepare the order, then mark it ready for collection."
        : "Payment verified. Pack the parcel, confirm it is packed, then approve the courier booking.",
    });
    if (!isCollection) await applyAutomaticPackaging(orderNumber);
  } catch (error) {
    console.warn(`[packaging] could not prepare fulfilment for order=${orderNumber}: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}
