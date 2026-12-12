// Milestone 206.1/206.2: automatic packaging. When an order is paid, choose
// packaging and fill in the packed weight and outside size, so staff only
// pack, confirm and approve. Never invents measurements: anything unknown
// stays unknown, and the parcel is only marked verified when every input
// (product weights and sizes, the packaging itself) is verified.

import { DeliveryMethod, OrderStatus, PaymentStatus, Prisma, ProductType } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { AUTO_BOOKING_EARLIEST_ORDER_DATE, autoQuoteForOrder, isDigitalOnlyOrder, isPaidForFulfilment } from "./courierGuy.service.js";
import { PARCEL_LIMITS, recordCourierEvent } from "./courierSettings.service.js";

type Dims = [number, number, number];

export interface PackUnit {
  label: string;
  // How many of this unit ONE line unit contains (1 for a single product,
  // the component quantity for a bundle part).
  quantity: number;
  weightGrams: number | null;
  weightVerified: boolean;
  dims: Dims | null;
  // Length and width when the thickness is not known yet (A4 books).
  footprint?: [number, number] | null;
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
  // RIGID: a box with a fixed outside size. FLEXIBLE: a plastic courier
  // bag; its length and width are the usable flat size and the packed
  // height comes from what is inside.
  packagingType?: "RIGID" | "FLEXIBLE";
  packagingWeightKg: number | null;
  packagingCost: number | null;
  outer: [number, number, number | null];
  heightAllowanceCm?: number | null;
  inner: Dims | null;
  maxContentsWeightKg: number | null;
}

export interface PackedParcel {
  weightKg: number | null;
  lengthCm: number;
  widthCm: number;
  heightCm: number | null;
}

export type PackagingDecision =
  | {
      status: "AUTO_STANDARD" | "AUTO_CAPACITY";
      profile: ProfileForSelection;
      parcel: PackedParcel;
      contentsWeightGrams: number | null;
      // True only when every value is known and every input is verified.
      verified: boolean;
      // What is still unknown or unverified, in plain words.
      issues: string[];
      note: string;
    }
  | { status: "MANUAL"; reason: string; contentsWeightGrams: number | null; doesNotFit?: boolean };

const desc = (d: number[]) => [...d].sort((a, b) => b - a);
const roundUpTenth = (n: number) => Math.ceil(n * 10 - 1e-9) / 10;

// Conservative fit check for flat items stacked in one box: every item's
// two largest sides must fit the box's two largest inside sides, and the
// stacked thicknesses must fit the remaining inside side.
export function fitsStacked(inner: Dims, items: { dims: Dims; count: number }[]): boolean {
  const [A, B, C] = desc(inner) as Dims;
  let stack = 0;
  for (const item of items) {
    const [a, b, c] = desc(item.dims) as Dims;
    if (a > A || b > B) return false;
    stack += c * item.count;
  }
  return stack <= C;
}

type Counted = { unit: PackUnit; count: number };

function sizeOfUnit(unit: PackUnit): { footprint: [number, number] | null; thickness: number | null } {
  if (unit.dims) {
    const [a, b, c] = desc(unit.dims) as Dims;
    return { footprint: [a, b], thickness: c };
  }
  if (unit.footprint) {
    const [a, b] = desc(unit.footprint) as [number, number];
    return { footprint: [a, b], thickness: null };
  }
  return { footprint: null, thickness: null };
}

function weightIssues(units: Counted[]): string[] {
  const issues: string[] = [];
  for (const { unit } of units) {
    if (unit.weightGrams === null) issues.push(`${unit.label}: weight unknown`);
    else if (!unit.weightVerified) issues.push(`${unit.label}: weight not verified`);
  }
  return issues;
}

function sizeIssues(units: Counted[]): string[] {
  const issues: string[] = [];
  for (const { unit } of units) {
    const size = sizeOfUnit(unit);
    if (!size.footprint) issues.push(`${unit.label}: size unknown`);
    else if (size.thickness === null) issues.push(`${unit.label}: thickness unknown`);
    else if (!unit.dimsVerified) issues.push(`${unit.label}: size not verified`);
  }
  return issues;
}

function profileIssues(profile: ProfileForSelection): string[] {
  const issues: string[] = [];
  if (profile.packagingWeightKg === null) issues.push(`${profile.name}: empty weight unknown`);
  if (!profile.isVerified) issues.push(`${profile.name}: packaging not verified yet`);
  return issues;
}

function packedWeightKg(profile: ProfileForSelection, contentsGrams: number | null): number | null {
  if (contentsGrams === null || profile.packagingWeightKg === null) return null;
  return Math.round(contentsGrams + profile.packagingWeightKg * 1000) / 1000;
}

const unique = (items: string[]) => [...new Set(items)];

type Evaluation = { fits: true; parcel: PackedParcel; issues: string[] } | { fits: false; reason: string };

// A flexible courier bag stretches around its contents. Flat-bag rule:
// each item's length plus the total stack thickness must fit the bag's
// length, and its width plus the stack thickness must fit the bag's width.
// The packed height is the stack thickness plus the bag's allowance.
export function evaluateFlexibleBag(profile: ProfileForSelection, units: Counted[], contentsGrams: number | null): Evaluation {
  const [L, W] = desc([profile.outer[0], profile.outer[1]]) as [number, number];
  const sized = units.map((u) => ({ ...u, size: sizeOfUnit(u.unit) }));
  const knownStack = sized.reduce((sum, u) => sum + (u.size.thickness ?? 0) * u.count, 0);
  const stackKnown = sized.every((u) => u.size.thickness !== null);

  for (const { unit, size } of sized) {
    if (!size.footprint) continue;
    const [a, b] = size.footprint;
    if (a > L || b > W) {
      return { fits: false, reason: `${unit.label} (${a} x ${b} cm) is larger than one ${profile.name} (${L} x ${W} cm).` };
    }
    if (a + knownStack > L || b + knownStack > W) {
      return {
        fits: false,
        reason: `The items stack ${roundUpTenth(knownStack)} cm thick${stackKnown ? "" : " or more"}, which is too thick for one ${profile.name} (${L} x ${W} cm).`,
      };
    }
  }
  if (contentsGrams !== null && profile.maxContentsWeightKg !== null && contentsGrams > profile.maxContentsWeightKg * 1000) {
    return { fits: false, reason: `The items weigh ${contentsGrams} g, more than one ${profile.name} may hold (${profile.maxContentsWeightKg * 1000} g).` };
  }

  const heightCm = stackKnown ? Math.max(PARCEL_LIMITS.minDimensionCm, roundUpTenth(knownStack + (profile.heightAllowanceCm ?? 0))) : null;
  return {
    fits: true,
    parcel: { weightKg: packedWeightKg(profile, contentsGrams), lengthCm: profile.outer[0], widthCm: profile.outer[1], heightCm },
    issues: unique([...weightIssues(units), ...sizeIssues(units), ...profileIssues(profile)]),
  };
}

// A box keeps its outside size whatever is inside. As in Milestone 206.1 a
// box is only assumed to fit for its own product (one line, quantity 1);
// anything else goes through the inside-size check below.
function evaluateRigidStandard(profile: ProfileForSelection, units: Counted[], contentsGrams: number | null): Evaluation {
  if (contentsGrams !== null && profile.maxContentsWeightKg !== null && contentsGrams > profile.maxContentsWeightKg * 1000) {
    return { fits: false, reason: `The contents are heavier than ${profile.name} allows.` };
  }
  return {
    fits: true,
    parcel: { weightKg: packedWeightKg(profile, contentsGrams), lengthCm: profile.outer[0], widthCm: profile.outer[1], heightCm: profile.outer[2] },
    issues: unique([...weightIssues(units), ...profileIssues(profile)]),
  };
}

function auto(status: "AUTO_STANDARD" | "AUTO_CAPACITY", profile: ProfileForSelection, evaluation: { parcel: PackedParcel; issues: string[] }, contents: number | null, note: string): PackagingDecision {
  const { parcel, issues } = evaluation;
  const complete = parcel.weightKg !== null && parcel.heightCm !== null;
  return { status, profile, parcel, contentsWeightGrams: contents, verified: complete && issues.length === 0, issues, note };
}

const parcelVolume = (p: PackedParcel) => p.lengthCm * p.widthCm * (p.heightCm ?? 0);

export function choosePackaging(lines: PackLine[], profiles: ProfileForSelection[], storeDefaultProfileId: string | null = null): PackagingDecision {
  const units: Counted[] = lines.flatMap((line) => line.units.map((unit) => ({ unit, count: unit.quantity * line.quantity })));
  if (units.length === 0) return { status: "MANUAL", reason: "This order has no physical items to pack.", contentsWeightGrams: null };

  const contents = units.some(({ unit }) => unit.weightGrams === null) ? null : units.reduce((sum, { unit, count }) => sum + unit.weightGrams! * count, 0);
  const active = profiles.filter((p) => p.isActive);
  const itemCount = units.reduce((n, u) => n + u.count, 0);

  // 1. The order's default packaging: each line's product default, or the
  //    store-wide default when the product has none.
  const defaultIds = [...new Set(lines.map((l) => l.defaultProfileId ?? storeDefaultProfileId))];
  const defaultProfile = defaultIds.length === 1 && defaultIds[0] ? active.find((p) => p.id === defaultIds[0]) : undefined;
  const singleUnitOrder = lines.length === 1 && lines[0]!.quantity === 1;
  let defaultEval: Evaluation | null = null;
  if (defaultProfile?.packagingType === "FLEXIBLE") defaultEval = evaluateFlexibleBag(defaultProfile, units, contents);
  else if (defaultProfile && singleUnitOrder) defaultEval = evaluateRigidStandard(defaultProfile, units, contents);

  const defaultNote = defaultProfile
    ? singleUnitOrder && defaultProfile.packagingType !== "FLEXIBLE"
      ? `Standard packaging for ${lines[0]!.label}.`
      : `Standard packaging for all ${itemCount} item(s).`
    : "";
  if (defaultProfile && defaultEval?.fits && defaultProfile.isVerified) {
    return auto("AUTO_STANDARD", defaultProfile, defaultEval, contents, defaultNote);
  }

  // 2. Mixed carts and multiple quantities: the smallest verified
  //    packaging whose inside size (or flat-bag size) and weight limit
  //    really fit everything. Needs verified weights and sizes.
  const weightsReady = contents !== null && units.every(({ unit }) => unit.weightVerified);
  const unsized = units.find(({ unit }) => !unit.dims || !unit.dimsVerified);
  if (weightsReady && !unsized) {
    const items = units.map(({ unit, count }) => ({ dims: unit.dims!, count }));
    const fitting = active
      .filter((p) => p.isVerified && p.packagingWeightKg !== null && p.maxContentsWeightKg !== null && contents <= p.maxContentsWeightKg * 1000)
      .map((p) => {
        if (p.packagingType === "FLEXIBLE") {
          const evaluation = evaluateFlexibleBag(p, units, contents);
          return evaluation.fits ? { profile: p, evaluation } : null;
        }
        if (!p.inner || p.outer[2] === null || !fitsStacked(p.inner, items)) return null;
        return { profile: p, evaluation: { parcel: { weightKg: packedWeightKg(p, contents), lengthCm: p.outer[0], widthCm: p.outer[1], heightCm: p.outer[2] }, issues: [] as string[] } };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => parcelVolume(a.evaluation.parcel) - parcelVolume(b.evaluation.parcel) || a.profile.packagingWeightKg! - b.profile.packagingWeightKg!);
    const chosen = fitting[0];
    if (chosen) {
      return auto("AUTO_CAPACITY", chosen.profile, chosen.evaluation, contents, `Smallest verified packaging that fits all ${itemCount} item(s).`);
    }
  }

  // 3. Default packaging that is not verified yet (or whose contents are
  //    not fully measured): keep it as an estimate. Booking stays blocked
  //    until every value is verified.
  if (defaultProfile && defaultEval?.fits) {
    return auto("AUTO_STANDARD", defaultProfile, defaultEval, contents, defaultNote);
  }

  // 4. Needs a person: the order doesn't fit the default packaging, or
  //    there's nothing suitable.
  if (defaultEval && !defaultEval.fits) {
    return {
      status: "MANUAL",
      reason: `Does not fit one ${defaultProfile!.name}. ${defaultEval.reason} Pack it in suitable packaging and enter the measured parcel.`,
      contentsWeightGrams: contents,
      doesNotFit: true,
    };
  }
  const unweighed = units.find(({ unit }) => unit.weightGrams === null || !unit.weightVerified);
  if (unweighed) {
    return {
      status: "MANUAL",
      reason: `${unweighed.unit.label} has no verified weight, so the parcel must be weighed and entered by hand.`,
      contentsWeightGrams: contents,
    };
  }
  if (unsized) {
    return {
      status: "MANUAL",
      reason: `${unsized.unit.label} has no verified size, so suitable packaging can't be chosen automatically.`,
      contentsWeightGrams: contents,
    };
  }
  return {
    status: "MANUAL",
    reason: "No verified packaging with a known inside size and weight limit fits these items.",
    contentsWeightGrams: contents,
    doesNotFit: true,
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

function sizeOfRow(row: UnitRow | null): { dims: Dims | null; footprint: [number, number] | null } {
  if (!row?.shippingLengthCm || !row.shippingWidthCm) return { dims: null, footprint: null };
  const footprint: [number, number] = [row.shippingLengthCm.toNumber(), row.shippingWidthCm.toNumber()];
  if (!row.shippingHeightCm) return { dims: null, footprint };
  return { dims: [footprint[0], footprint[1], row.shippingHeightCm.toNumber()], footprint };
}

// A variant's own values win; otherwise the product's apply.
function toUnit(label: string, quantity: number, product: UnitRow, variant: UnitRow | null): PackUnit {
  const useVariantWeight = variant && variant.shippingWeightGrams !== null;
  const variantSize = sizeOfRow(variant);
  const useVariantSize = variantSize.footprint !== null;
  const size = useVariantSize ? variantSize : sizeOfRow(product);
  return {
    label,
    quantity,
    weightGrams: useVariantWeight ? variant!.shippingWeightGrams : product.shippingWeightGrams,
    weightVerified: useVariantWeight ? variant!.shippingWeightVerified : product.shippingWeightGrams !== null && product.shippingWeightVerified,
    dims: size.dims,
    footprint: size.footprint,
    dimsVerified: size.dims !== null && (useVariantSize ? variant!.shippingDimensionsVerified : product.shippingDimensionsVerified),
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
      return { label: item.productName, quantity: item.quantity, defaultProfileId: null, units: [{ label: item.productName, quantity: 1, weightGrams: null, weightVerified: false, dims: null, footprint: null, dimsVerified: false }] };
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

export async function loadStoreDefaultProfileId(): Promise<string | null> {
  const row = await prisma.courierSettings.findUnique({ where: { id: "default" }, select: { defaultPackagingProfileId: true } });
  return row?.defaultPackagingProfileId ?? null;
}

export async function loadProfilesForSelection(): Promise<ProfileForSelection[]> {
  const rows = await prisma.packagingProfile.findMany({ where: { isActive: true } });
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    isVerified: p.isVerified,
    isActive: p.isActive,
    packagingType: p.packagingType === "FLEXIBLE" ? "FLEXIBLE" : "RIGID",
    packagingWeightKg: p.packagingWeightKg ? p.packagingWeightKg.toNumber() : null,
    packagingCost: p.packagingCost ? p.packagingCost.toNumber() : null,
    outer: [p.lengthCm.toNumber(), p.widthCm.toNumber(), p.heightCm ? p.heightCm.toNumber() : null],
    heightAllowanceCm: p.heightAllowanceCm ? p.heightAllowanceCm.toNumber() : null,
    inner: p.innerLengthCm && p.innerWidthCm && p.innerHeightCm ? [p.innerLengthCm.toNumber(), p.innerWidthCm.toNumber(), p.innerHeightCm.toNumber()] : null,
    maxContentsWeightKg: p.maxContentsWeightKg ? p.maxContentsWeightKg.toNumber() : null,
  }));
}

// --- Applying to an order -----------------------------------------------------------

export type AutoPackagingOutcome =
  | { applied: true; changed: boolean; decision: PackagingDecision }
  | { applied: false; reason: string; decision?: PackagingDecision };

const AUTO_SOURCES = ["AUTO_STANDARD", "AUTO_CAPACITY"];
const dec = (n: number | null) => (n === null ? null : new Prisma.Decimal(n));
const num = (d: Prisma.Decimal | null) => (d === null ? null : d.toNumber());

function describeParcel(p: PackedParcel): string {
  const weight = p.weightKg === null ? "weight unknown" : `${p.weightKg} kg`;
  const height = p.heightCm === null ? "height unknown" : `${p.heightCm} cm`;
  return `${weight}, ${p.lengthCm} x ${p.widthCm} cm, ${height}`;
}

// Writes the chosen packaging and measurements onto the order's Shipping
// row as a snapshot. Never overwrites staff-entered measurements or a
// booked parcel. An automatically packaged order may be recalculated
// after packing (for example once the packaging is verified).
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
      shipping: {
        select: {
          parcelSource: true,
          packedAt: true,
          courierShipmentId: true,
          courierBookedAt: true,
          bookingInFlightAt: true,
          bookingOutcomeUncertain: true,
          parcelWeightKg: true,
          parcelLengthCm: true,
          parcelWidthCm: true,
          parcelHeightCm: true,
          packagingProfileId: true,
          parcelMeasurementsVerified: true,
          autoPackagingNote: true,
        },
      },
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
  if (s.parcelSource === "MANUAL") return { applied: false, reason: "Staff entered measurements by hand; they are kept." };
  const isAuto = s.parcelSource !== null && AUTO_SOURCES.includes(s.parcelSource);
  if (s.packedAt && !isAuto) return { applied: false, reason: "Already packed; change measurements by hand if needed." };

  const [lines, profiles, storeDefault] = await Promise.all([loadPackLines(order.id), loadProfilesForSelection(), loadStoreDefaultProfileId()]);
  const decision = choosePackaging(lines, profiles, storeDefault);

  if (decision.status === "MANUAL") {
    const note = decision.reason.slice(0, 500);
    if (!isAuto && s.autoPackagingNote === note) return { applied: false, reason: decision.reason, decision };
    await prisma.shipping.update({
      where: { orderId: order.id },
      data: {
        autoPackagingNote: note,
        contentsWeightGrams: decision.contentsWeightGrams,
        // An earlier automatic estimate no longer applies: clear it so it
        // can never be booked. Staff measure this parcel by hand.
        ...(isAuto
          ? {
              parcelWeightKg: null,
              parcelLengthCm: null,
              parcelWidthCm: null,
              parcelHeightCm: null,
              packagingProfileId: null,
              packagingCost: null,
              parcelSource: null,
              parcelMeasurementsVerified: false,
              packagingProfileName: null,
              packagingWeightKgSnapshot: null,
              courierQuoteOptions: Prisma.DbNull,
              courierQuotedAt: null,
            }
          : {}),
      },
    });
    await recordCourierEvent({ orderId: order.id, type: "PACKAGING_NEEDS_STAFF", source: "SYSTEM", message: decision.reason });
    return { applied: false, reason: decision.reason, decision };
  }

  const { profile, parcel, verified, issues } = decision;
  const note = (issues.length ? `${decision.note} Before booking: ${issues.join("; ")}.` : decision.note).slice(0, 500);
  const unchanged =
    isAuto &&
    s.parcelSource === decision.status &&
    s.packagingProfileId === profile.id &&
    num(s.parcelWeightKg) === parcel.weightKg &&
    num(s.parcelLengthCm) === parcel.lengthCm &&
    num(s.parcelWidthCm) === parcel.widthCm &&
    num(s.parcelHeightCm) === parcel.heightCm &&
    s.parcelMeasurementsVerified === verified &&
    s.autoPackagingNote === note;
  if (unchanged) return { applied: true, changed: false, decision };

  await prisma.shipping.update({
    where: { orderId: order.id },
    data: {
      parcelWeightKg: dec(parcel.weightKg),
      parcelLengthCm: dec(parcel.lengthCm),
      parcelWidthCm: dec(parcel.widthCm),
      parcelHeightCm: dec(parcel.heightCm),
      packagingProfileId: profile.id,
      packagingCost: dec(profile.packagingCost),
      parcelSource: decision.status,
      parcelMeasurementsVerified: verified,
      packagingProfileName: profile.name,
      packagingWeightKgSnapshot: dec(profile.packagingWeightKg),
      contentsWeightGrams: decision.contentsWeightGrams,
      autoPackagingNote: note,
      // A stored quote was for the old measurements.
      courierQuoteOptions: Prisma.DbNull,
      courierQuotedAt: null,
    },
  });
  const contentsText = decision.contentsWeightGrams === null ? "products weight unknown" : `products ${decision.contentsWeightGrams} g`;
  await recordCourierEvent({
    orderId: order.id,
    type: "PACKAGING_ASSIGNED",
    source: "SYSTEM",
    message: `Packaging chosen automatically: ${profile.name}. Packed parcel ${describeParcel(parcel)} (${contentsText}).${verified ? " All measurements verified." : ` Estimate only, not verified: ${issues.join("; ") || "incomplete"}.`}`.slice(0, 1000),
  });
  if (parcel.weightKg !== null && parcel.heightCm !== null) void autoQuoteForOrder(orderNumber).catch(() => {});
  return { applied: true, changed: true, decision };
}

// After packaging, a store default or product measurements change, refresh
// the automatic packaging of open orders that are paid, sent by courier,
// not booked and not measured by hand. Orders placed before courier
// automation existed are left alone. Never books anything.
export async function refreshOpenOrderPackaging(): Promise<{ checked: number; changed: number }> {
  const orders = await prisma.order.findMany({
    where: {
      createdAt: { gte: AUTO_BOOKING_EARLIEST_ORDER_DATE },
      paymentStatus: PaymentStatus.PAID,
      status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
      deliveryMethod: { not: DeliveryMethod.COLLECTION },
      shipping: {
        is: {
          courierShipmentId: null,
          courierBookedAt: null,
          bookingInFlightAt: null,
          bookingOutcomeUncertain: false,
          OR: [{ parcelSource: null }, { parcelSource: { in: AUTO_SOURCES } }],
        },
      },
    },
    select: { orderNumber: true },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  let changed = 0;
  for (const { orderNumber } of orders) {
    try {
      const outcome = await applyAutomaticPackaging(orderNumber);
      if (outcome.applied && outcome.changed) changed += 1;
    } catch (error) {
      console.warn(`[packaging] refresh failed for order=${orderNumber}: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }
  return { checked: orders.length, changed };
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
