// Milestones 206.1 to 206.3: automatic packaging. When an order is paid,
// choose packaging and work out every parcel (how many flyers, what goes
// in each, each one's packed weight and outside size), so staff only pack,
// confirm and approve. Never invents measurements: anything unknown stays
// unknown, and a parcel is only marked verified when every input (product
// weights and sizes, the packaging itself) is verified. The packing rules
// themselves live in parcelPacking.ts (pure, no database).

import { DeliveryMethod, OrderStatus, PaymentStatus, Prisma, ProductType } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { AUTO_BOOKING_EARLIEST_ORDER_DATE, autoQuoteForOrder, isDigitalOnlyOrder, isPaidForFulfilment } from "./courierGuy.service.js";
import { recordCourierEvent, type CourierEventActor } from "./courierSettings.service.js";
import {
  AllocationError,
  allocationMatchesOrder,
  choosePackaging,
  countUnits,
  isParcelComplete,
  planFromAllocation,
  readParcelPlan,
  remeasurePlan,
  type AllocationEntry,
  type Dims,
  type PackLine,
  type PackUnit,
  type PackagingDecision,
  type ParcelPlan,
  type PlannedParcel,
  type ProfileForSelection,
} from "./parcelPacking.js";

export {
  AllocationError,
  allocationMatchesOrder,
  choosePackaging,
  countUnits,
  evaluateFlexibleBag,
  fitsStacked,
  isParcelComplete,
  measureBag,
  packIntoBags,
  planFromAllocation,
  planShipments,
  readParcelPlan,
  remeasurePlan,
  type AllocationEntry,
  type Counted,
  type PackLine,
  type PackUnit,
  type PackagingDecision,
  type PackedParcel,
  type ParcelPlan,
  type PlannedParcel,
  type PlannedParcelItem,
  type ProfileForSelection,
} from "./parcelPacking.js";

// --- Loading an order ------------------------------------------------------------

const unitSelect = {
  shippingWeightGrams: true,
  shippingWeightVerified: true,
  shippingWeightBelowScaleResolution: true,
  shippingLengthCm: true,
  shippingWidthCm: true,
  shippingHeightCm: true,
  shippingDimensionsVerified: true,
} as const;

type UnitRow = {
  shippingWeightGrams: number | null;
  shippingWeightVerified: boolean;
  shippingWeightBelowScaleResolution?: boolean;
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
function toUnit(key: string, label: string, quantity: number, product: UnitRow, variant: UnitRow | null, partOf: string | null = null): PackUnit {
  const useVariantWeight = variant && (variant.shippingWeightGrams !== null || variant.shippingWeightBelowScaleResolution === true);
  const weightRow = useVariantWeight ? variant! : product;
  const variantSize = sizeOfRow(variant);
  const useVariantSize = variantSize.footprint !== null;
  const size = useVariantSize ? variantSize : sizeOfRow(product);
  return {
    key,
    label,
    ...(partOf ? { partOf } : {}),
    quantity,
    weightGrams: weightRow.shippingWeightGrams,
    weightVerified: weightRow.shippingWeightGrams !== null && weightRow.shippingWeightVerified,
    weightBelowScaleResolution: weightRow.shippingWeightGrams === null && weightRow.shippingWeightBelowScaleResolution === true,
    dims: size.dims,
    footprint: size.footprint,
    dimsVerified: size.dims !== null && (useVariantSize ? variant!.shippingDimensionsVerified : product.shippingDimensionsVerified),
  };
}

export async function loadPackLines(orderId: string): Promise<PackLine[]> {
  const items = await prisma.orderItem.findMany({
    where: { orderId, productType: ProductType.PHYSICAL },
    orderBy: { id: "asc" },
    select: {
      id: true,
      productName: true,
      quantity: true,
      variant: { select: { ...unitSelect, defaultPackagingProfileId: true } },
      product: {
        select: {
          name: true,
          ...unitSelect,
          defaultPackagingProfileId: true,
          bundleComponents: {
            orderBy: { id: "asc" },
            select: {
              quantity: true,
              componentProductId: true,
              componentVariantId: true,
              componentProduct: { select: { name: true, ...unitSelect } },
              componentVariant: { select: unitSelect },
            },
          },
        },
      },
    },
  });

  return items.map((item) => {
    if (!item.product) {
      return {
        label: item.productName,
        quantity: item.quantity,
        defaultProfileId: null,
        units: [{ key: item.id, label: item.productName, quantity: 1, weightGrams: null, weightVerified: false, dims: null, footprint: null, dimsVerified: false }],
      };
    }
    const units = item.product.bundleComponents.length
      ? item.product.bundleComponents.map((c) =>
          toUnit(`${item.id}:${c.componentProductId}:${c.componentVariantId ?? "-"}`, c.componentProduct.name, c.quantity, c.componentProduct, c.componentVariant, item.productName)
        )
      : [toUnit(item.id, item.productName, 1, item.product, item.variant)];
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
    maxPackedWeightKg: p.maxPackedWeightKg ? p.maxPackedWeightKg.toNumber() : null,
  }));
}

// The flexible (bag) packaging this order is packed in: every line's
// default, or the store default, must be the same active bag profile.
function orderBagProfile(lines: PackLine[], profiles: ProfileForSelection[], storeDefault: string | null, plan: ParcelPlan | null): ProfileForSelection | null {
  const ids = [...new Set(lines.map((l) => l.defaultProfileId ?? storeDefault))];
  const fromDefault = ids.length === 1 && ids[0] ? profiles.find((p) => p.id === ids[0] && p.isActive && p.packagingType === "FLEXIBLE") : undefined;
  if (fromDefault) return fromDefault;
  const storedId = plan?.parcels[0]?.profileId;
  return (storedId && profiles.find((p) => p.id === storedId && p.isActive && p.packagingType === "FLEXIBLE")) || null;
}

// --- Applying to an order -----------------------------------------------------------

export type AutoPackagingOutcome =
  | { applied: true; changed: boolean; decision: PackagingDecision }
  | { applied: false; reason: string; decision?: PackagingDecision };

export const AUTO_SOURCES = ["AUTO_STANDARD", "AUTO_CAPACITY"];
// Staff chose what goes in each parcel; measurements are still worked out
// automatically, so this counts as automatic packaging.
export const STAFF_ALLOCATION = "STAFF_ALLOCATION";
export const AUTOMATIC_PLAN_SOURCES = [...AUTO_SOURCES, STAFF_ALLOCATION];
// Once any courier shipment of an order is booked, being booked, or
// unresolved, its parcels are fixed.
export const LOCKING_PART_STATUSES = ["BOOKED", "IN_FLIGHT", "UNCERTAIN"];

const dec = (n: number | null) => (n === null ? null : new Prisma.Decimal(n));

function describeParcel(p: PlannedParcel): string {
  const weight = p.weightKg === null ? "weight unknown" : `${p.weightKg} kg`;
  const height = p.heightCm === null ? "height unknown" : `${p.heightCm} cm`;
  return `${weight}, ${p.lengthCm} x ${p.widthCm} cm, ${height}`;
}

function describeContents(p: PlannedParcel): string {
  return p.contents.map((c) => `${c.quantity} x ${c.label}`).join(", ");
}

export function planNote(baseNote: string, issues: string[]): string {
  return (issues.length ? `${baseNote} Before booking: ${issues.join("; ")}.` : baseNote).slice(0, 500);
}

function planJson(plan: ParcelPlan | null): string {
  return JSON.stringify(plan ? readParcelPlan({ parcelPlan: plan }) : null);
}

// The Shipping columns that describe the parcels. The single parcel
// columns only hold a value for a one-parcel order; with several parcels
// the plan is the only source, so nothing can book one parcel by mistake.
export function shippingDataForPlan(plan: ParcelPlan, profile: ProfileForSelection | null, verified: boolean, contentsWeightGrams: number | null, note: string | null) {
  const single = plan.parcels.length === 1 ? plan.parcels[0]! : null;
  const bagCost = profile?.packagingCost ?? null;
  return {
    parcelPlan: plan as unknown as Prisma.InputJsonValue,
    parcelWeightKg: dec(single?.weightKg ?? null),
    parcelLengthCm: dec(single?.lengthCm ?? null),
    parcelWidthCm: dec(single?.widthCm ?? null),
    parcelHeightCm: dec(single?.heightCm ?? null),
    packagingProfileId: profile?.id ?? null,
    packagingCost: bagCost === null ? null : dec(Math.round(bagCost * plan.parcels.length * 100) / 100),
    parcelSource: plan.source,
    parcelMeasurementsVerified: verified,
    packagingProfileName: profile?.name ?? null,
    packagingWeightKgSnapshot: dec(profile?.packagingWeightKg ?? null),
    contentsWeightGrams,
    autoPackagingNote: note,
    // A stored quote was for the old parcels.
    courierQuoteOptions: Prisma.DbNull,
    courierQuotedAt: null,
  };
}

const CLEARED_PLAN = {
  parcelPlan: Prisma.DbNull,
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
} as const;

const shippingPlanSelect = {
  parcelSource: true,
  parcelPlan: true,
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
  packagingProfileName: true,
  parcelMeasurementsVerified: true,
  autoPackagingNote: true,
} as const;

type PartStatusRow = { status: string };

export function hasLockingParts(parts: PartStatusRow[] | undefined | null): boolean {
  return (parts ?? []).some((p) => LOCKING_PART_STATUSES.includes(p.status));
}

function plannedContentsSignature(parcels: PlannedParcel[]): string {
  return JSON.stringify(parcels.map((p) => p.contents.map((c) => `${c.key}=${c.quantity}`).sort()));
}

// Writes the chosen packaging and every parcel onto the order's Shipping
// row as a snapshot. Never overwrites staff-entered measurements or a
// booked parcel. An automatically packaged order is recalculated when
// measurements change; once packed (or when staff chose the allocation),
// what is in each parcel is kept and only the measurements are redone.
export async function applyAutomaticPackaging(orderNumber: string): Promise<AutoPackagingOutcome> {
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    select: {
      id: true,
      status: true,
      paymentStatus: true,
      paymentMethod: true,
      total: true,
      checkoutState: true,
      isTestOrder: true,
      deliveryMethod: true,
      items: { select: { productType: true } },
      shipping: { select: shippingPlanSelect },
      courierShipmentParts: { select: { id: true, status: true } },
    },
  });
  if (!order?.shipping) return { applied: false, reason: "Order not found." };
  if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.REFUNDED) return { applied: false, reason: "Order is closed." };
  if (order.deliveryMethod === DeliveryMethod.COLLECTION) return { applied: false, reason: "Collection orders are not sent with a courier." };
  if (isDigitalOnlyOrder(order.items)) return { applied: false, reason: "Nothing physical to pack." };
  if (!isPaidForFulfilment({ paymentStatus: order.paymentStatus, paymentMethod: order.paymentMethod, total: order.total.toNumber(), checkoutState: order.checkoutState, isTestOrder: order.isTestOrder })) {
    return { applied: false, reason: "Order is not paid." };
  }
  const s = order.shipping;
  if (s.courierShipmentId || s.courierBookedAt || s.bookingInFlightAt || s.bookingOutcomeUncertain || hasLockingParts(order.courierShipmentParts)) {
    return { applied: false, reason: "A booking exists or is in progress." };
  }
  if (s.parcelSource === "MANUAL") return { applied: false, reason: "Staff entered measurements by hand; they are kept." };
  const isAuto = s.parcelSource !== null && AUTOMATIC_PLAN_SOURCES.includes(s.parcelSource);
  if (s.packedAt && !isAuto) return { applied: false, reason: "Already packed; change measurements by hand if needed." };

  const [lines, profiles, storeDefault] = await Promise.all([loadPackLines(order.id), loadProfilesForSelection(), loadStoreDefaultProfileId()]);
  const storedPlan = isAuto ? readParcelPlan(s) : null;
  const units = countUnits(lines);

  // Keep what is in each parcel when staff chose it or it is already packed.
  let kept: { plan: ParcelPlan; profile: ProfileForSelection } | null = null;
  if (storedPlan && (s.parcelSource === STAFF_ALLOCATION || s.packedAt)) {
    const bag = orderBagProfile(lines, profiles, storeDefault, storedPlan);
    const parcels = bag ? remeasurePlan(bag, units, storedPlan) : null;
    if (bag && parcels) kept = { plan: { version: 1, source: s.parcelSource!, parcels }, profile: bag };
  }

  const decision = choosePackaging(lines, profiles, storeDefault);

  if (!kept && decision.status === "MANUAL") {
    const note = decision.reason.slice(0, 500);
    if (!isAuto && s.autoPackagingNote === note) return { applied: false, reason: decision.reason, decision };
    await prisma.shipping.update({
      where: { orderId: order.id },
      data: {
        autoPackagingNote: note,
        contentsWeightGrams: decision.contentsWeightGrams,
        // An earlier automatic estimate no longer applies: clear it so it
        // can never be booked. Staff measure this parcel by hand.
        ...(isAuto ? CLEARED_PLAN : {}),
      },
    });
    await clearStaleParts(order.id, order.courierShipmentParts);
    await recordCourierEvent({ orderId: order.id, type: "PACKAGING_NEEDS_STAFF", source: "SYSTEM", message: decision.reason });
    return { applied: false, reason: decision.reason, decision };
  }

  let plan: ParcelPlan;
  let profile: ProfileForSelection;
  let baseNote: string;
  if (kept) {
    plan = kept.plan;
    profile = kept.profile;
    const count = plan.parcels.length;
    const itemCount = units.reduce((n, u) => n + u.count, 0);
    // Same wording as when the plan was first made, so a re-measure that
    // changes nothing is recognised as unchanged.
    baseNote =
      s.parcelSource === STAFF_ALLOCATION
        ? `Parcels chosen by staff: ${count} x ${profile.name}.`
        : count === 1
          ? `Standard packaging for all ${itemCount} item(s).`
          : `Standard packaging: ${count} x ${profile.name} for ${itemCount} item(s).`;
  } else if (decision.status !== "MANUAL") {
    plan = { version: 1, source: decision.status, parcels: decision.parcels };
    profile = decision.profile;
    baseNote = decision.note;
  } else {
    return { applied: false, reason: decision.reason, decision };
  }

  const extraIssues = kept ? [] : decision.status !== "MANUAL" ? decision.issues.filter((i) => !plan.parcels.some((p) => p.issues.includes(i))) : [];
  const issues = [...new Set([...plan.parcels.flatMap((p) => p.issues), ...extraIssues])];
  const verified = plan.parcels.every((p) => p.verified) && extraIssues.length === 0;
  const contentsWeightGrams = plan.parcels.some((p) => p.contentsWeightGrams === null) ? null : plan.parcels.reduce((sum, p) => sum + p.contentsWeightGrams!, 0);
  const note = planNote(baseNote, issues);

  const unchanged = isAuto && s.parcelSource === plan.source && s.packagingProfileId === profile.id && planJson(storedPlan) === planJson(plan) && s.parcelMeasurementsVerified === verified && s.autoPackagingNote === note;
  const outcomeDecision: PackagingDecision =
    decision.status === "MANUAL" || kept
      ? {
          status: "AUTO_STANDARD",
          profile,
          parcel: { weightKg: plan.parcels[0]!.weightKg, lengthCm: plan.parcels[0]!.lengthCm!, widthCm: plan.parcels[0]!.widthCm!, heightCm: plan.parcels[0]!.heightCm },
          parcels: plan.parcels,
          contentsWeightGrams,
          verified,
          issues,
          note: baseNote,
        }
      : decision;
  if (unchanged) return { applied: true, changed: false, decision: outcomeDecision };

  // Packed, but the parcels themselves changed: staff must check the
  // parcels and confirm packing again.
  const repack = Boolean(s.packedAt) && storedPlan !== null && plannedContentsSignature(storedPlan.parcels) !== plannedContentsSignature(plan.parcels) && storedPlan.parcels.some((p) => p.contents.length > 0);
  await prisma.shipping.update({
    where: { orderId: order.id },
    data: { ...shippingDataForPlan(plan, profile, verified, contentsWeightGrams, note), ...(repack ? { packedAt: null, packedByAdminUserId: null } : {}) },
  });
  await clearStaleParts(order.id, order.courierShipmentParts);
  const contentsText = contentsWeightGrams === null ? "products weight unknown" : `products ${contentsWeightGrams} g`;
  const parcelsText =
    plan.parcels.length === 1
      ? `Packed parcel ${describeParcel(plan.parcels[0]!)}`
      : `${plan.parcels.length} parcels: ${plan.parcels.map((p) => `parcel ${p.index} (${describeContents(p)}): ${describeParcel(p)}`).join("; ")}`;
  await recordCourierEvent({
    orderId: order.id,
    type: "PACKAGING_ASSIGNED",
    source: "SYSTEM",
    message: `Packaging chosen automatically: ${profile.name}. ${parcelsText} (${contentsText}).${verified ? " All measurements verified." : ` Estimate only, not verified: ${issues.join("; ") || "incomplete"}.`}${repack ? " The parcels changed after packing, so confirm packing again." : ""}`.slice(0, 1000),
  });
  if (plan.parcels.every(isParcelComplete)) void autoQuoteForOrder(orderNumber).catch(() => {});
  return { applied: true, changed: true, decision: outcomeDecision };
}

// Shipment parts that never booked (waiting or rejected) describe the old
// parcels; remove them so a new plan starts clean. Booked, in-flight or
// unresolved parts are never touched (and lock the plan anyway).
async function clearStaleParts(orderId: string, parts: { id: string; status: string }[] | undefined | null): Promise<void> {
  const stale = (parts ?? []).filter((p) => p.status === "PENDING" || p.status === "FAILED");
  if (stale.length === 0) return;
  await prisma.courierShipmentPart.deleteMany({ where: { orderId, id: { in: stale.map((p) => p.id) }, status: { in: ["PENDING", "FAILED"] } } });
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
      courierShipmentParts: { none: { status: { in: LOCKING_PART_STATUSES } } },
      shipping: {
        is: {
          courierShipmentId: null,
          courierBookedAt: null,
          bookingInFlightAt: null,
          bookingOutcomeUncertain: false,
          OR: [{ parcelSource: null }, { parcelSource: { in: AUTOMATIC_PLAN_SOURCES } }],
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

// --- Staff choosing the parcels ------------------------------------------------------

export class ParcelAllocationError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "ParcelAllocationError";
    this.statusCode = statusCode;
  }
}

function parseAllocation(input: unknown): AllocationEntry[] {
  if (!Array.isArray(input) || input.length === 0) throw new ParcelAllocationError("Choose a parcel for every item.");
  if (input.length > 500) throw new ParcelAllocationError("Too many allocation lines.");
  return input.map((raw) => {
    const entry = (raw ?? {}) as Record<string, unknown>;
    if (typeof entry.key !== "string" || entry.key.length === 0 || entry.key.length > 200) throw new ParcelAllocationError("Each allocation line needs an item.");
    return { key: entry.key, parcel: Number(entry.parcel), quantity: Number(entry.quantity) };
  });
}

// For unusual orders: staff decide which items go in which flyer. Every
// item must be placed exactly once; each flyer is measured with the same
// rules as the automatic plan, and an overfull flyer is refused. Never
// books anything.
export async function saveParcelAllocation(orderNumber: string, rawAllocation: unknown, actor: CourierEventActor): Promise<ParcelPlan> {
  const allocation = parseAllocation(rawAllocation);
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    select: {
      id: true,
      status: true,
      paymentStatus: true,
      paymentMethod: true,
      total: true,
      checkoutState: true,
      isTestOrder: true,
      deliveryMethod: true,
      items: { select: { productType: true } },
      shipping: { select: shippingPlanSelect },
      courierShipmentParts: { select: { id: true, status: true } },
    },
  });
  if (!order?.shipping) throw new ParcelAllocationError(`Order not found: ${orderNumber}`, 404);
  if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.REFUNDED) throw new ParcelAllocationError("Cancelled or refunded orders cannot be fulfilled.");
  if (order.deliveryMethod === DeliveryMethod.COLLECTION) throw new ParcelAllocationError("Customer collection orders are not sent with a courier.");
  if (isDigitalOnlyOrder(order.items)) throw new ParcelAllocationError("Digital-only orders have nothing to pack.");
  if (!isPaidForFulfilment({ paymentStatus: order.paymentStatus, paymentMethod: order.paymentMethod, total: order.total.toNumber(), checkoutState: order.checkoutState, isTestOrder: order.isTestOrder })) {
    throw new ParcelAllocationError("This order is not paid yet.");
  }
  const s = order.shipping;
  if (s.courierShipmentId || s.courierBookedAt || hasLockingParts(order.courierShipmentParts)) {
    throw new ParcelAllocationError("A courier shipment for this order is already booked, so its parcels can't change.", 409);
  }
  if (s.bookingInFlightAt || s.bookingOutcomeUncertain) {
    throw new ParcelAllocationError("A booking attempt for this order is in progress or unresolved. Reconcile it first.", 409);
  }

  const [lines, profiles, storeDefault] = await Promise.all([loadPackLines(order.id), loadProfilesForSelection(), loadStoreDefaultProfileId()]);
  const storedPlan = readParcelPlan(s);
  const bag = orderBagProfile(lines, profiles, storeDefault, storedPlan);
  if (!bag) throw new ParcelAllocationError("Choosing parcels works with the standard flyer packaging. For other packaging, enter the measured parcels.");
  const units = countUnits(lines);
  let parcels: PlannedParcel[];
  try {
    parcels = planFromAllocation(bag, units, allocation);
  } catch (error) {
    if (error instanceof AllocationError) throw new ParcelAllocationError(error.message);
    throw error;
  }
  if (!allocationMatchesOrder(units, parcels)) throw new ParcelAllocationError("Every item must be in exactly one parcel.");

  const plan: ParcelPlan = { version: 1, source: STAFF_ALLOCATION, parcels };
  const issues = [...new Set(parcels.flatMap((p) => p.issues))];
  const verified = parcels.every((p) => p.verified);
  const contentsWeightGrams = parcels.some((p) => p.contentsWeightGrams === null) ? null : parcels.reduce((sum, p) => sum + p.contentsWeightGrams!, 0);
  const note = planNote(`Parcels chosen by staff: ${parcels.length} x ${bag.name}.`, issues);
  const changedContents = !storedPlan || plannedContentsSignature(storedPlan.parcels) !== plannedContentsSignature(parcels);

  await prisma.shipping.update({
    where: { orderId: order.id },
    data: {
      ...shippingDataForPlan(plan, bag, verified, contentsWeightGrams, note),
      // Different parcels than were packed: pack and confirm again.
      ...(s.packedAt && changedContents ? { packedAt: null, packedByAdminUserId: null } : {}),
    },
  });
  await clearStaleParts(order.id, order.courierShipmentParts);
  await recordCourierEvent({
    orderId: order.id,
    type: "PARCELS_ALLOCATED",
    source: "ADMIN",
    actor,
    message: `Parcels chosen by staff: ${parcels.map((p) => `parcel ${p.index} (${describeContents(p)}): ${describeParcel(p)}`).join("; ")}.${verified ? "" : ` Not verified yet: ${issues.join("; ") || "incomplete"}.`}`,
  });
  if (parcels.every(isParcelComplete)) void autoQuoteForOrder(orderNumber).catch(() => {});
  return plan;
}

// Puts an order back on the automatic plan after staff chose parcels.
export async function resetParcelAllocation(orderNumber: string, actor: CourierEventActor): Promise<AutoPackagingOutcome> {
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    select: { id: true, shipping: { select: { parcelSource: true, courierShipmentId: true, courierBookedAt: true, bookingInFlightAt: true, bookingOutcomeUncertain: true } }, courierShipmentParts: { select: { status: true } } },
  });
  if (!order?.shipping) throw new ParcelAllocationError(`Order not found: ${orderNumber}`, 404);
  const s = order.shipping;
  if (s.courierShipmentId || s.courierBookedAt || s.bookingInFlightAt || s.bookingOutcomeUncertain || hasLockingParts(order.courierShipmentParts)) {
    throw new ParcelAllocationError("A courier shipment for this order is booked or in progress, so its parcels can't change.", 409);
  }
  if (s.parcelSource !== STAFF_ALLOCATION) throw new ParcelAllocationError("This order is already on the automatic parcel plan.");
  await prisma.shipping.update({ where: { orderId: order.id }, data: { ...CLEARED_PLAN, packedAt: null, packedByAdminUserId: null } });
  await recordCourierEvent({ orderId: order.id, type: "PARCELS_ALLOCATED", source: "ADMIN", actor, message: "Staff parcel choice removed; the automatic parcel plan applies again." });
  return applyAutomaticPackaging(orderNumber);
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
      select: { id: true, paymentStatus: true, paymentMethod: true, total: true, checkoutState: true, isTestOrder: true, status: true, deliveryMethod: true, items: { select: { productType: true } } },
    });
    if (!order) return;
    if (!isPaidForFulfilment({ paymentStatus: order.paymentStatus, paymentMethod: order.paymentMethod, total: order.total.toNumber(), checkoutState: order.checkoutState, isTestOrder: order.isTestOrder })) return;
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
