// Milestone 206: product shipping measurements and the contents estimate
// for an order's parcel. Estimates only ever add up measurements staff
// have recorded; anything missing stays missing and is flagged. The final
// packed weight and size are always confirmed by staff before booking.

import { Prisma, ProductType } from "@prisma/client";
import { prisma } from "../config/prisma.js";

export class ProductMeasurementError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "ProductMeasurementError";
    this.statusCode = statusCode;
  }
}

export type MeasurementStatus = "verified" | "unverified" | "missing";

export interface MeasuredUnit {
  label: string;
  weightGrams: number | null;
  weightVerified: boolean;
  // Milestone 206.3: the scale read 0.00. The weight is below what the
  // scale can measure reliably, so it is unknown, never zero.
  weightBelowScaleResolution?: boolean;
}

export interface EstimateLine {
  label: string;
  partOf: string | null;
  quantity: number;
  unitWeightGrams: number | null;
  totalWeightGrams: number | null;
  status: MeasurementStatus;
  belowScaleResolution: boolean;
}

export interface ContentsEstimate {
  lines: EstimateLine[];
  knownWeightGrams: number;
  contentsWeightGrams: number | null;
  missingCount: number;
  unverifiedCount: number;
  complete: boolean;
}

export interface EstimateInputLine {
  quantity: number;
  unit: MeasuredUnit;
  // When set, the line is a bundle and only its parts are counted.
  components?: { quantity: number; unit: MeasuredUnit }[] | null;
}

export function statusFor(unit: MeasuredUnit): MeasurementStatus {
  if (unit.weightGrams === null) return "missing";
  return unit.weightVerified ? "verified" : "unverified";
}

// Pure: a bundle contributes only its components (never its own weight
// as well), so nothing is counted twice.
export function computeContentsEstimate(input: EstimateInputLine[]): ContentsEstimate {
  const lines: EstimateLine[] = [];
  const push = (unit: MeasuredUnit, quantity: number, partOf: string | null) => {
    lines.push({
      label: unit.label,
      partOf,
      quantity,
      unitWeightGrams: unit.weightGrams,
      totalWeightGrams: unit.weightGrams === null ? null : unit.weightGrams * quantity,
      status: statusFor(unit),
      belowScaleResolution: unit.weightGrams === null && unit.weightBelowScaleResolution === true,
    });
  };

  for (const line of input) {
    if (line.components && line.components.length > 0) {
      for (const component of line.components) push(component.unit, component.quantity * line.quantity, line.unit.label);
    } else {
      push(line.unit, line.quantity, null);
    }
  }

  const missingCount = lines.filter((l) => l.status === "missing").length;
  const unverifiedCount = lines.filter((l) => l.status === "unverified").length;
  const knownWeightGrams = lines.reduce((sum, l) => sum + (l.totalWeightGrams ?? 0), 0);
  return {
    lines,
    knownWeightGrams,
    contentsWeightGrams: missingCount === 0 ? knownWeightGrams : null,
    missingCount,
    unverifiedCount,
    complete: missingCount === 0 && unverifiedCount === 0,
  };
}

const measurementSelect = { shippingWeightGrams: true, shippingWeightVerified: true, shippingWeightBelowScaleResolution: true } as const;

export function variantLabel(optionValues: Prisma.JsonValue | null): string {
  if (!optionValues || typeof optionValues !== "object" || Array.isArray(optionValues)) return "";
  return Object.values(optionValues as Record<string, unknown>)
    .filter((v) => typeof v === "string")
    .join(", ");
}

// A variant's own weight wins; otherwise the product's applies.
type WeightRow = { shippingWeightGrams: number | null; shippingWeightVerified: boolean; shippingWeightBelowScaleResolution?: boolean };

function unitFrom(product: WeightRow & { name: string }, variant: (WeightRow & { optionValues: Prisma.JsonValue | null }) | null): MeasuredUnit {
  const label = variant ? `${product.name}${variantLabel(variant.optionValues) ? ` (${variantLabel(variant.optionValues)})` : ""}` : product.name;
  const row: WeightRow = variant && (variant.shippingWeightGrams !== null || variant.shippingWeightBelowScaleResolution === true) ? variant : product;
  return {
    label,
    weightGrams: row.shippingWeightGrams,
    weightVerified: row.shippingWeightGrams !== null && row.shippingWeightVerified,
    weightBelowScaleResolution: row.shippingWeightGrams === null && row.shippingWeightBelowScaleResolution === true,
  };
}

export async function estimateOrderContents(orderId: string): Promise<ContentsEstimate> {
  const items = await prisma.orderItem.findMany({
    where: { orderId, productType: ProductType.PHYSICAL },
    select: {
      productName: true,
      quantity: true,
      variant: { select: { ...measurementSelect, optionValues: true } },
      product: {
        select: {
          name: true,
          ...measurementSelect,
          bundleComponents: {
            select: {
              quantity: true,
              componentProduct: { select: { name: true, ...measurementSelect } },
              componentVariant: { select: { ...measurementSelect, optionValues: true } },
            },
          },
        },
      },
    },
  });

  return computeContentsEstimate(
    items.map((item) => {
      if (!item.product) {
        return { quantity: item.quantity, unit: { label: item.productName, weightGrams: null, weightVerified: false } };
      }
      return {
        quantity: item.quantity,
        unit: unitFrom(item.product, item.variant),
        components: item.product.bundleComponents.map((c) => ({ quantity: c.quantity, unit: unitFrom(c.componentProduct, c.componentVariant) })),
      };
    })
  );
}

// --- Admin: list and edit measurements ------------------------------------------

export interface MeasurementFields {
  defaultPackagingProfileId: string | null;
  shippingWeightGrams: number | null;
  shippingWeightVerified: boolean;
  shippingWeightBelowScaleResolution: boolean;
  shippingLengthCm: number | null;
  shippingWidthCm: number | null;
  shippingHeightCm: number | null;
  shippingDimensionsVerified: boolean;
}

export interface ProductMeasurementRow extends MeasurementFields {
  id: string;
  slug: string;
  name: string;
  status: string;
  variants: (MeasurementFields & { id: string; label: string; sku: string | null })[];
  bundle: { components: { label: string; quantity: number; status: MeasurementStatus; belowScaleResolution: boolean; weightGrams: number | null }[]; weightGrams: number | null } | null;
}

const fieldSelect = {
  defaultPackagingProfileId: true,
  shippingWeightGrams: true,
  shippingWeightVerified: true,
  shippingWeightBelowScaleResolution: true,
  shippingLengthCm: true,
  shippingWidthCm: true,
  shippingHeightCm: true,
  shippingDimensionsVerified: true,
} as const;

const dec = (value: Prisma.Decimal | null) => (value ? value.toNumber() : null);

function toFields(row: {
  defaultPackagingProfileId: string | null;
  shippingWeightGrams: number | null;
  shippingWeightVerified: boolean;
  shippingWeightBelowScaleResolution: boolean;
  shippingLengthCm: Prisma.Decimal | null;
  shippingWidthCm: Prisma.Decimal | null;
  shippingHeightCm: Prisma.Decimal | null;
  shippingDimensionsVerified: boolean;
}): MeasurementFields {
  return {
    defaultPackagingProfileId: row.defaultPackagingProfileId,
    shippingWeightGrams: row.shippingWeightGrams,
    shippingWeightVerified: row.shippingWeightVerified,
    shippingWeightBelowScaleResolution: row.shippingWeightBelowScaleResolution,
    shippingLengthCm: dec(row.shippingLengthCm),
    shippingWidthCm: dec(row.shippingWidthCm),
    shippingHeightCm: dec(row.shippingHeightCm),
    shippingDimensionsVerified: row.shippingDimensionsVerified,
  };
}

export async function listProductMeasurements(): Promise<ProductMeasurementRow[]> {
  const products = await prisma.product.findMany({
    where: { productType: ProductType.PHYSICAL, status: { not: "ARCHIVED" } },
    orderBy: { name: "asc" },
    select: {
      id: true,
      slug: true,
      name: true,
      status: true,
      ...fieldSelect,
      variants: { orderBy: { sortOrder: "asc" }, select: { id: true, sku: true, optionValues: true, ...fieldSelect } },
      bundleComponents: {
        select: {
          quantity: true,
          componentProduct: { select: { name: true, ...measurementSelect } },
          componentVariant: { select: { ...measurementSelect, optionValues: true } },
        },
      },
    },
  });

  return products.map((product) => {
    const bundle = product.bundleComponents.length
      ? computeContentsEstimate([
          {
            quantity: 1,
            unit: { label: product.name, weightGrams: null, weightVerified: false },
            components: product.bundleComponents.map((c) => ({ quantity: c.quantity, unit: unitFrom(c.componentProduct, c.componentVariant) })),
          },
        ])
      : null;
    return {
      id: product.id,
      slug: product.slug,
      name: product.name,
      status: product.status,
      ...toFields(product),
      variants: product.variants.map((v) => ({ id: v.id, sku: v.sku, label: variantLabel(v.optionValues) || v.sku || v.id, ...toFields(v) })),
      bundle: bundle
        ? {
            components: bundle.lines.map((l) => ({ label: l.label, quantity: l.quantity, status: l.status, belowScaleResolution: l.belowScaleResolution, weightGrams: l.unitWeightGrams })),
            weightGrams: bundle.contentsWeightGrams,
          }
        : null,
    };
  });
}

function optionalNumber(raw: unknown, label: string, min: number, max: number, integer = false): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new ProductMeasurementError(`${label} must be ${integer ? "a whole number " : ""}between ${min} and ${max}, or left empty.`);
  }
  return value;
}

// Verified can only be ticked for values that are actually filled in.
export function parseMeasurementInput(input: Record<string, unknown>) {
  const weight = optionalNumber(input.shippingWeightGrams, "Weight (g)", 1, 50000, true);
  const length = optionalNumber(input.shippingLengthCm, "Length (cm)", 0.1, 200);
  const width = optionalNumber(input.shippingWidthCm, "Width (cm)", 0.1, 200);
  const height = optionalNumber(input.shippingHeightCm, "Height (cm)", 0.1, 200);
  const weightVerified = input.shippingWeightVerified === true;
  const dimensionsVerified = input.shippingDimensionsVerified === true;
  if (weightVerified && weight === null) throw new ProductMeasurementError("Enter the weight before marking it verified.");
  // "The scale read 0.00": the item is lighter than the scale can measure
  // reliably. Its weight stays unknown (never zero) and blocks booking
  // until it is weighed on a more precise scale. Sent explicitly, or kept
  // as it was when the form did not include it; entering a weight clears it.
  const belowRaw = input.shippingWeightBelowScaleResolution;
  if (belowRaw === true && weight !== null) {
    throw new ProductMeasurementError("Leave the weight empty when the scale read 0.00, or untick \"scale read 0.00\" to enter a measured weight.");
  }
  const belowResolution = weight !== null ? { shippingWeightBelowScaleResolution: false } : belowRaw === true || belowRaw === false ? { shippingWeightBelowScaleResolution: belowRaw } : {};
  if (dimensionsVerified && (length === null || width === null || height === null)) {
    throw new ProductMeasurementError("Enter length, width and height before marking the size verified.");
  }
  return {
    shippingWeightGrams: weight,
    shippingWeightVerified: weightVerified,
    shippingLengthCm: length === null ? null : new Prisma.Decimal(length),
    shippingWidthCm: width === null ? null : new Prisma.Decimal(width),
    shippingHeightCm: height === null ? null : new Prisma.Decimal(height),
    shippingDimensionsVerified: dimensionsVerified,
    ...belowResolution,
  };
}

async function parseDefaultProfile(input: Record<string, unknown>): Promise<{ defaultPackagingProfileId?: string | null }> {
  if (!("defaultPackagingProfileId" in input)) return {};
  const raw = input.defaultPackagingProfileId;
  if (raw === null || raw === "" || raw === undefined) return { defaultPackagingProfileId: null };
  if (typeof raw !== "string") throw new ProductMeasurementError("Default packaging must be a packaging profile.");
  const exists = await prisma.packagingProfile.findUnique({ where: { id: raw }, select: { id: true } });
  if (!exists) throw new ProductMeasurementError("That packaging profile does not exist.");
  return { defaultPackagingProfileId: raw };
}

export async function updateProductMeasurements(productId: string, input: Record<string, unknown>): Promise<MeasurementFields> {
  const data = { ...parseMeasurementInput(input), ...(await parseDefaultProfile(input)) };
  const existing = await prisma.product.findUnique({ where: { id: productId }, select: { id: true } });
  if (!existing) throw new ProductMeasurementError("Product not found.", 404);
  return toFields(await prisma.product.update({ where: { id: productId }, data, select: fieldSelect }));
}

export async function updateVariantMeasurements(variantId: string, input: Record<string, unknown>): Promise<MeasurementFields> {
  const data = { ...parseMeasurementInput(input), ...(await parseDefaultProfile(input)) };
  const existing = await prisma.productVariant.findUnique({ where: { id: variantId }, select: { id: true } });
  if (!existing) throw new ProductMeasurementError("Variant not found.", 404);
  return toFields(await prisma.productVariant.update({ where: { id: variantId }, data, select: fieldSelect }));
}
