// Milestone 209 phase 2: every change ChatGPT can ASK for.
//
// Each action has two halves:
//   prepare(): runs when ChatGPT makes the request. It validates the input
//     with the same rules Seasonedz Admin uses (and stricter business
//     limits), records the CURRENT values of everything it would change
//     ("expect"), and builds the before/after list the owner reviews.
//     Nothing in the store changes.
//   execute(): runs only when the owner approves the request in
//     Seasonedz Admin > ChatGPT. It first checks that nothing it would
//     change has changed since the request (otherwise it stops, changes
//     nothing and asks for a fresh request), then calls the SAME service
//     functions the Admin pages call.
//
// Out of reach by design: refunds, payment confirmation, courier settings
// and bookings, delivery fees, administrator accounts, customer records,
// digital product files, deleting anything.
import { CampaignBriefStatus, Prisma, ProductStatus, ProductType } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import {
  createProduct,
  nonNegativeIntegerWithDefault,
  optionalDescriptionHtml,
  optionalTrimmedString,
  parseFeatures,
  requiredNonNegativeInteger,
  requirePositiveNumber,
  requireTrimmedString,
  updateProduct,
} from "../adminProduct.service.js";
import { updateVariant } from "../adminProductVariant.service.js";
import { updateProductImage, uploadImageForProduct, type UploadProductImageInput } from "../adminProductImage.service.js";
import { parseMeasurementInput, updateProductMeasurements } from "../productMeasurements.service.js";
import { parseCostInput, updateProductCost, updateVariantCost } from "../profitability.service.js";
import { createCoupon, normalizeCouponCode, setCouponActive } from "../coupon.service.js";
import { ALLOWED_STATUS_TRANSITIONS, archiveCampaignBrief, createCampaignBrief, parseCampaignFields, updateCampaignBrief, updateCampaignBriefStatus } from "../campaignBrief.service.js";
import { AgentAccessError, AgentStaleError } from "./agentErrors.js";
import { checkProductImage, type CheckedImage } from "./agentImage.js";
import { validateCouponRequest, type CouponRequestPayload } from "./agentCoupons.js";
import type { AgentScope } from "./agentScopes.js";

// --- Types ----------------------------------------------------------------------------

export interface Change {
  label: string;
  from: string | null;
  to: string | null;
}

export interface PreparedAction {
  summary: string;
  changes: Change[];
  warnings: string[];
  data: Record<string, unknown>;
  expect: Record<string, unknown> | null;
  dedupeKey: string | null;
  file?: CheckedImage;
}

export interface ExecuteContext {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: Record<string, any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  expect: Record<string, any> | null;
  file: { buffer: Buffer; mimeType: string; sizeBytes: number } | null;
  adminEmail: string;
  adminUserId: string | null;
  requestId: string;
}

export interface ActionResult {
  result: Record<string, unknown>;
  message: string;
}

export interface ActionDefinition {
  type: string;
  scope: AgentScope;
  title: string;
  description: string;
  prepare(raw: unknown, now: Date): Promise<PreparedAction>;
  execute(ctx: ExecuteContext): Promise<ActionResult>;
}

// Business safety limits for changes requested through ChatGPT. Anything
// outside them is done in Seasonedz Admin directly.
export const AGENT_LIMITS = {
  maxPrice: 50000,
  maxPriceChangeFactor: 2,
  maxStock: 10000,
  maxLinesPerRequest: 20,
  maxBundleComponents: 20,
  maxBundleQuantity: 50,
  lowMarginPercent: 20,
  largeStockChange: 200,
} as const;

// --- Small helpers --------------------------------------------------------------------

const obj = (raw: unknown): Record<string, unknown> => (raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {});
const money = (n: number | null | undefined) => (n === null || n === undefined ? "none" : `R${n.toFixed(2)}`);
const dec = (d: Prisma.Decimal | null | undefined) => (d ? d.toNumber() : null);
const yesNo = (b: boolean) => (b ? "yes" : "no");
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const has = (o: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(o, key);

export function plainText(html: string | null | undefined, max = 160): string | null {
  if (!html) return null;
  const text = html.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function idOf(raw: unknown, label: string): string {
  if (typeof raw !== "string" || !raw.trim() || raw.trim().length > 120) throw new AgentAccessError(`${label} is required.`);
  return raw.trim();
}

export function priceValue(raw: unknown, label: string): number {
  const value = requirePositiveNumber(raw, label);
  if (value > AGENT_LIMITS.maxPrice) throw new AgentAccessError(`${label} must be at most R${AGENT_LIMITS.maxPrice}.`);
  if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) throw new AgentAccessError(`${label} can have at most two decimals.`);
  return Math.round(value * 100) / 100;
}

function stockValue(raw: unknown, label = "stockQuantity"): number {
  const value = requiredNonNegativeInteger(raw, label);
  if (value > AGENT_LIMITS.maxStock) throw new AgentAccessError(`${label} must be at most ${AGENT_LIMITS.maxStock}.`);
  return value;
}

export function marginPercent(price: number, cost: number | null): number | null {
  if (cost === null || price <= 0) return null;
  return Math.round(((price - cost) / price) * 1000) / 10;
}

function linesOf(raw: Record<string, unknown>): Record<string, unknown>[] {
  const list = Array.isArray(raw.lines) ? raw.lines : [raw];
  if (!list.length) throw new AgentAccessError("Give at least one line.");
  if (list.length > AGENT_LIMITS.maxLinesPerRequest) throw new AgentAccessError(`At most ${AGENT_LIMITS.maxLinesPerRequest} lines per request.`);
  return list.map(obj);
}

function slugify(input: string): string {
  return input.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

// --- Products --------------------------------------------------------------------------

const MEASUREMENT_SELECT = {
  shippingWeightGrams: true,
  shippingWeightBelowScaleResolution: true,
  shippingLengthCm: true,
  shippingWidthCm: true,
  shippingHeightCm: true,
} as const;

const PRODUCT_SELECT = {
  id: true,
  name: true,
  slug: true,
  sku: true,
  status: true,
  productType: true,
  price: true,
  oldPrice: true,
  costPrice: true,
  stockQuantity: true,
  lowStockThreshold: true,
  shortDescription: true,
  description: true,
  ageRange: true,
  features: true,
  discountLabel: true,
  categoryId: true,
  isFeatured: true,
  isBestSeller: true,
  isNewArrival: true,
  hasVariants: true,
  ...MEASUREMENT_SELECT,
  category: { select: { name: true, isActive: true } },
  images: { where: { variantId: null }, orderBy: { sortOrder: "asc" }, select: { id: true, altText: true, isPrimary: true } },
  variants: { orderBy: { sortOrder: "asc" }, select: { id: true, sku: true, optionValues: true, price: true, costPrice: true, stockQuantity: true, isActive: true, ...MEASUREMENT_SELECT } },
  bundleComponents: {
    select: {
      componentProductId: true,
      componentVariantId: true,
      quantity: true,
      componentProduct: { select: { name: true, shippingWeightGrams: true, shippingWeightBelowScaleResolution: true } },
      componentVariant: { select: { optionValues: true, shippingWeightGrams: true } },
    },
  },
} satisfies Prisma.ProductSelect;

export type LoadedProduct = Prisma.ProductGetPayload<{ select: typeof PRODUCT_SELECT }>;

export async function loadProduct(ref: unknown): Promise<LoadedProduct> {
  const key = idOf(ref, "productId");
  const product =
    (await prisma.product.findUnique({ where: { id: key }, select: PRODUCT_SELECT })) ??
    (await prisma.product.findUnique({ where: { slug: key }, select: PRODUCT_SELECT }));
  if (!product) throw new AgentAccessError(`Product not found: ${key}. Use list_products to find its id.`, 404);
  return product;
}

export function variantLabel(optionValues: Prisma.JsonValue | null): string {
  return optionValues && typeof optionValues === "object" && !Array.isArray(optionValues) ? Object.values(optionValues as Record<string, string>).join(" / ") : "";
}

// What still stops a product from going live safely. Shared by the
// activation request (checked again at approval) and the product reads.
export function activationGaps(p: LoadedProduct): string[] {
  const gaps: string[] = [];
  if (p.productType !== ProductType.PHYSICAL) {
    gaps.push("Digital products are activated in Seasonedz Admin, after their download file is uploaded.");
    return gaps;
  }
  if (!p.images.some((image) => image.isPrimary)) gaps.push("Add a main product image.");
  if (!p.shortDescription) gaps.push("Add a short description (shown in search results and link previews).");
  if (!p.description) gaps.push("Add a full description.");
  if (p.price.toNumber() <= 0) gaps.push("Set a selling price.");
  if (!p.category.isActive) gaps.push(`Its category "${p.category.name}" is hidden. Activate the category first.`);
  const activeVariants = p.variants.filter((v) => v.isActive);
  if (p.hasVariants && !activeVariants.length) gaps.push("Add at least one active option.");

  const weighed = (m: { shippingWeightGrams: number | null; shippingWeightBelowScaleResolution: boolean }) => m.shippingWeightGrams !== null || m.shippingWeightBelowScaleResolution;
  const sized = (m: { shippingLengthCm: Prisma.Decimal | null; shippingWidthCm: Prisma.Decimal | null; shippingHeightCm: Prisma.Decimal | null }) => Boolean(m.shippingLengthCm && m.shippingWidthCm && m.shippingHeightCm);
  const bundleWeighed =
    p.bundleComponents.length > 0 &&
    p.bundleComponents.every((c) => (c.componentVariant?.shippingWeightGrams ?? c.componentProduct.shippingWeightGrams) !== null || c.componentProduct.shippingWeightBelowScaleResolution);
  const variantsWeighed = p.hasVariants && activeVariants.length > 0 && activeVariants.every(weighed);
  const variantsSized = p.hasVariants && activeVariants.length > 0 && activeVariants.every(sized);
  if (!weighed(p) && !bundleWeighed && !variantsWeighed) gaps.push("Add the shipping weight in grams (needed for courier quotes).");
  if (!sized(p) && !variantsSized) gaps.push("Add the length, width and height in cm (needed for courier quotes).");
  return gaps;
}

async function assertSkuFree(sku: string): Promise<void> {
  const [product, variant] = await Promise.all([
    prisma.product.findFirst({ where: { sku: { equals: sku, mode: "insensitive" } }, select: { name: true } }),
    prisma.productVariant.findFirst({ where: { sku: { equals: sku, mode: "insensitive" } }, select: { id: true } }),
  ]);
  if (product || variant) throw new AgentAccessError(`SKU ${sku} is already used${product ? ` by "${product.name}"` : " by a product option"}. Choose another SKU.`, 409);
}

async function resolveCategory(raw: unknown): Promise<{ id: string; name: string; isActive: boolean }> {
  const key = idOf(raw, "categoryId");
  const category =
    (await prisma.category.findUnique({ where: { id: key }, select: { id: true, name: true, isActive: true } })) ??
    (await prisma.category.findUnique({ where: { slug: key }, select: { id: true, name: true, isActive: true } }));
  if (!category) throw new AgentAccessError(`Category not found: ${key}. Use list_categories to find its id.`, 404);
  return category;
}

interface MeasurementData {
  weightGrams: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  verified: boolean;
}

function parseRequiredMeasurements(raw: unknown): MeasurementData {
  const m = obj(raw);
  for (const field of ["weightGrams", "lengthCm", "widthCm", "heightCm"]) {
    if (m[field] === undefined || m[field] === null || m[field] === "") {
      throw new AgentAccessError(`measurements.${field} is required: every physical product needs its packed weight (grams) and size (cm) for courier quotes.`);
    }
  }
  const verified = m.verified === true;
  const parsed = parseMeasurementInput({
    shippingWeightGrams: m.weightGrams,
    shippingLengthCm: m.lengthCm,
    shippingWidthCm: m.widthCm,
    shippingHeightCm: m.heightCm,
    shippingWeightVerified: verified,
    shippingDimensionsVerified: verified,
  });
  return {
    weightGrams: parsed.shippingWeightGrams!,
    lengthCm: parsed.shippingLengthCm!.toNumber(),
    widthCm: parsed.shippingWidthCm!.toNumber(),
    heightCm: parsed.shippingHeightCm!.toNumber(),
    verified,
  };
}

const measurementText = (m: MeasurementData) => `${m.weightGrams} g, ${m.lengthCm} x ${m.widthCm} x ${m.heightCm} cm${m.verified ? " (measured)" : " (not yet confirmed on a scale)"}`;

interface BundleLine {
  productId: string;
  variantId: string | null;
  quantity: number;
}

async function validateBundle(bundleProductId: string | null, raw: unknown): Promise<{ lines: BundleLine[]; labels: string[] }> {
  if (!Array.isArray(raw)) throw new AgentAccessError("components must be a list of { productId, variantId (only for products with options), quantity }.");
  if (raw.length > AGENT_LIMITS.maxBundleComponents) throw new AgentAccessError(`A bundle can have at most ${AGENT_LIMITS.maxBundleComponents} products.`);
  const seen = new Set<string>();
  const lines: BundleLine[] = [];
  const labels: string[] = [];
  for (const [index, item] of raw.entries()) {
    const c = obj(item);
    const component = await loadProduct(c.productId);
    if (bundleProductId && component.id === bundleProductId) throw new AgentAccessError("A bundle cannot contain itself.");
    if (component.productType !== ProductType.PHYSICAL) throw new AgentAccessError(`"${component.name}" is not a physical product and cannot be in a bundle.`);
    if (component.bundleComponents.length) throw new AgentAccessError(`"${component.name}" is itself a bundle. A bundle cannot contain another bundle.`);
    let variantId: string | null = null;
    let label = component.name;
    if (component.hasVariants) {
      variantId = idOf(c.variantId, `components[${index}].variantId`);
      const variant = component.variants.find((v) => v.id === variantId);
      if (!variant) throw new AgentAccessError(`components[${index}].variantId is not an option of "${component.name}".`);
      label = `${component.name} (${variantLabel(variant.optionValues)})`;
    } else if (c.variantId) {
      throw new AgentAccessError(`"${component.name}" has no options, so leave variantId out.`);
    }
    const quantity = c.quantity === undefined ? 1 : Number(c.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > AGENT_LIMITS.maxBundleQuantity) throw new AgentAccessError(`components[${index}].quantity must be a whole number from 1 to ${AGENT_LIMITS.maxBundleQuantity}.`);
    const key = `${component.id}:${variantId ?? ""}`;
    if (seen.has(key)) throw new AgentAccessError(`"${label}" is listed twice. List it once with the total quantity.`);
    seen.add(key);
    lines.push({ productId: component.id, variantId, quantity });
    labels.push(`${quantity} x ${label}`);
  }
  return { lines, labels };
}

const bundleSignature = (lines: { productId: string; variantId: string | null; quantity: number }[]) =>
  lines.map((l) => `${l.productId}:${l.variantId ?? ""}:${l.quantity}`).sort();

async function writeBundle(bundleProductId: string, lines: BundleLine[]): Promise<void> {
  await prisma.$transaction([
    prisma.productBundleComponent.deleteMany({ where: { bundleProductId } }),
    prisma.productBundleComponent.createMany({ data: lines.map((l) => ({ bundleProductId, componentProductId: l.productId, componentVariantId: l.variantId, quantity: l.quantity })) }),
  ]);
}

// 1. Create a product (as a hidden draft).
const createProductAction: ActionDefinition = {
  type: "CREATE_PRODUCT",
  scope: "catalogue:request",
  title: "Create a product",
  description: "Creates a new physical product as a hidden draft, with its price, stock, cost, packed weight and size, and optionally the products it bundles. Images and activation are separate requests.",
  async prepare(raw) {
    const b = obj(raw);
    const name = requireTrimmedString(b.name, "name");
    const sku = requireTrimmedString(b.sku, "sku");
    if (!/^[A-Za-z0-9._-]{2,64}$/.test(sku)) throw new AgentAccessError("sku must be 2 to 64 letters, numbers, dots, hyphens or underscores.");
    await assertSkuFree(sku);
    const category = await resolveCategory(b.categoryId ?? b.categorySlug);
    const shortDescription = optionalTrimmedString(b.shortDescription, "shortDescription", 200);
    if (!shortDescription) throw new AgentAccessError("shortDescription is required (up to 200 characters; it is used in search results and link previews).");
    const description = optionalDescriptionHtml(b.description);
    if (!description) throw new AgentAccessError("description is required.");
    const price = priceValue(b.price, "price");
    const oldPrice = b.oldPrice === undefined || b.oldPrice === null ? null : priceValue(b.oldPrice, "oldPrice");
    if (oldPrice !== null && oldPrice <= price) throw new AgentAccessError("oldPrice (the crossed-out \"was\" price) must be higher than price.");
    const costPrice = dec(parseCostInput(b.costPrice));
    if (costPrice !== null && costPrice >= price) throw new AgentAccessError(`The cost price (${money(costPrice)}) is not below the selling price (${money(price)}). ChatGPT cannot create a product that sells at a loss.`);
    const stockQuantity = stockValue(b.stockQuantity);
    const lowStockThreshold = nonNegativeIntegerWithDefault(b.lowStockThreshold, "lowStockThreshold", 5);
    const ageRange = optionalTrimmedString(b.ageRange, "ageRange", 200);
    const discountLabel = optionalTrimmedString(b.discountLabel, "discountLabel", 200);
    const features = parseFeatures(b.features) ?? null;
    const slugRaw = optionalTrimmedString(b.slug, "slug", 200);
    let slug: string | null = null;
    if (slugRaw) {
      slug = slugify(slugRaw);
      if (!slug) throw new AgentAccessError("slug is not valid.");
      if (await prisma.product.findUnique({ where: { slug }, select: { id: true } })) throw new AgentAccessError(`The web address ${slug} is already used. Choose another slug or leave it out.`, 409);
    }
    const measurements = parseRequiredMeasurements(b.measurements);
    const bundle = b.bundleComponents === undefined || b.bundleComponents === null ? { lines: [], labels: [] } : await validateBundle(null, b.bundleComponents);
    const flags = { isFeatured: b.isFeatured === true, isBestSeller: b.isBestSeller === true, isNewArrival: b.isNewArrival === true };

    const margin = marginPercent(price, costPrice);
    const warnings = ["It is created as a hidden draft. Customers see it only after you approve a separate activation request (which needs a main image)."];
    if (!category.isActive) warnings.push(`The category "${category.name}" is hidden.`);
    if (costPrice === null) warnings.push("No cost price given, so its profit cannot be calculated yet.");
    else if (margin !== null && margin < AGENT_LIMITS.lowMarginPercent) warnings.push(`Low margin: ${margin}% of the selling price.`);
    if (!measurements.verified) warnings.push("The weight and size are not marked as measured on a scale.");

    const changes: Change[] = [
      { label: "Name", from: null, to: name },
      { label: "SKU", from: null, to: sku },
      { label: "Category", from: null, to: category.name },
      { label: "Selling price", from: null, to: money(price) },
      ...(oldPrice !== null ? [{ label: "Was price", from: null, to: money(oldPrice) }] : []),
      { label: "Cost price", from: null, to: costPrice === null ? "not given" : `${money(costPrice)} (margin ${margin}%)` },
      { label: "Stock", from: null, to: String(stockQuantity) },
      { label: "Weight and size", from: null, to: measurementText(measurements) },
      { label: "Short description", from: null, to: shortDescription },
      { label: "Description", from: null, to: plainText(description, 300) },
      ...(bundle.labels.length ? [{ label: "Bundle contains", from: null, to: bundle.labels.join(", ") }] : []),
      ...(features?.length ? [{ label: "Features", from: null, to: features.join("; ") }] : []),
      ...(ageRange ? [{ label: "Age range", from: null, to: ageRange }] : []),
    ];
    return {
      summary: `New product "${name}" (${sku}): ${money(price)}, ${stockQuantity} in stock, created as a hidden draft.`,
      changes,
      warnings,
      data: { name, sku, slug, categoryId: category.id, shortDescription, description, price, oldPrice, costPrice, stockQuantity, lowStockThreshold, ageRange, discountLabel, features, ...flags, measurements, bundleComponents: bundle.lines },
      expect: null,
      dedupeKey: `sku:${sku.toLowerCase()}`,
    };
  },
  async execute({ data: d }) {
    await assertSkuFree(d.sku);
    const created = await createProduct({
      name: d.name,
      sku: d.sku,
      ...(d.slug ? { slug: d.slug } : {}),
      categoryId: d.categoryId,
      shortDescription: d.shortDescription,
      description: d.description,
      price: d.price,
      oldPrice: d.oldPrice,
      stockQuantity: d.stockQuantity,
      lowStockThreshold: d.lowStockThreshold,
      status: ProductStatus.DRAFT,
      productType: ProductType.PHYSICAL,
      ageRange: d.ageRange,
      features: d.features ?? undefined,
      discountLabel: d.discountLabel,
      isFeatured: d.isFeatured,
      isBestSeller: d.isBestSeller,
      isNewArrival: d.isNewArrival,
    });
    try {
      const m = d.measurements as MeasurementData;
      await updateProductMeasurements(created.id, {
        shippingWeightGrams: m.weightGrams,
        shippingLengthCm: m.lengthCm,
        shippingWidthCm: m.widthCm,
        shippingHeightCm: m.heightCm,
        shippingWeightVerified: m.verified,
        shippingDimensionsVerified: m.verified,
      });
      if (d.costPrice !== null && d.costPrice !== undefined) await updateProductCost(created.id, { costPrice: d.costPrice });
      if (Array.isArray(d.bundleComponents) && d.bundleComponents.length) await writeBundle(created.id, d.bundleComponents as BundleLine[]);
    } catch (error) {
      // The product was created a moment ago as a hidden draft with no
      // orders, images or links, so removing it leaves the store unchanged.
      await prisma.product.delete({ where: { id: created.id } }).catch(() => {});
      throw error;
    }
    return { result: { productId: created.id, slug: created.slug, sku: created.sku, status: "DRAFT" }, message: `Product "${created.name}" was created as a hidden draft.` };
  },
};

// 2. Edit product details and SEO.
const DETAIL_FIELDS = ["name", "shortDescription", "description", "ageRange", "features", "discountLabel", "categoryId", "isFeatured", "isBestSeller", "isNewArrival", "lowStockThreshold"] as const;
type DetailField = (typeof DETAIL_FIELDS)[number];
const DETAIL_LABELS: Record<DetailField, string> = {
  name: "Name (page title)",
  shortDescription: "Short description (search and link previews)",
  description: "Description",
  ageRange: "Age range",
  features: "Features",
  discountLabel: "Discount label",
  categoryId: "Category",
  isFeatured: "Featured",
  isBestSeller: "Best seller",
  isNewArrival: "New arrival",
  lowStockThreshold: "Low stock alert level",
};

function currentDetail(p: LoadedProduct, field: DetailField): unknown {
  return (p as unknown as Record<string, unknown>)[field] ?? null;
}

function displayDetail(field: DetailField, value: unknown, categoryName?: string): string | null {
  if (value === null || value === undefined) return null;
  if (field === "description") return plainText(value as string, 300);
  if (field === "features") return Array.isArray(value) ? (value as string[]).join("; ") : null;
  if (field === "categoryId") return categoryName ?? String(value);
  if (typeof value === "boolean") return yesNo(value);
  return String(value);
}

const updateProductDetailsAction: ActionDefinition = {
  type: "UPDATE_PRODUCT_DETAILS",
  scope: "catalogue:request",
  title: "Edit product details and SEO",
  description: "Changes a product's name, descriptions, features, category, labels or image alt texts. Prices, stock and activation are separate requests.",
  async prepare(raw) {
    const b = obj(raw);
    const product = await loadProduct(b.productId);
    const input = obj(b.changes);
    const unknown = Object.keys(input).filter((k) => !(DETAIL_FIELDS as readonly string[]).includes(k));
    if (unknown.length) {
      throw new AgentAccessError(`These fields cannot be changed here: ${unknown.join(", ")}. Allowed: ${DETAIL_FIELDS.join(", ")}. Prices, stock and activation have their own requests.`);
    }
    const next: Record<string, unknown> = {};
    const expect: Record<string, unknown> = {};
    const changes: Change[] = [];
    let newCategory: { id: string; name: string; isActive: boolean } | null = null;
    for (const field of DETAIL_FIELDS) {
      if (!has(input, field)) continue;
      let value: unknown;
      const v = input[field];
      switch (field) {
        case "name":
          value = requireTrimmedString(v, "name");
          break;
        case "shortDescription":
          value = optionalTrimmedString(v, "shortDescription", 200);
          if (!value) throw new AgentAccessError("shortDescription cannot be empty: it is used in search results and link previews.");
          break;
        case "description":
          value = optionalDescriptionHtml(v);
          if (!value) throw new AgentAccessError("description cannot be empty.");
          break;
        case "ageRange":
        case "discountLabel":
          value = optionalTrimmedString(v, field, 200);
          break;
        case "features":
          value = parseFeatures(v) ?? null;
          break;
        case "categoryId":
          newCategory = await resolveCategory(v);
          value = newCategory.id;
          break;
        case "lowStockThreshold":
          value = requiredNonNegativeInteger(v, "lowStockThreshold");
          break;
        default:
          if (typeof v !== "boolean") throw new AgentAccessError(`${field} must be true or false.`);
          value = v;
      }
      const current = currentDetail(product, field);
      if (same(current, value)) continue;
      next[field] = value;
      expect[field] = current;
      changes.push({ label: DETAIL_LABELS[field], from: displayDetail(field, current, product.category.name), to: displayDetail(field, value, newCategory?.name) });
    }

    const altInput = b.imageAltTexts === undefined ? [] : b.imageAltTexts;
    if (!Array.isArray(altInput)) throw new AgentAccessError("imageAltTexts must be a list of { imageId, altText }.");
    const altTexts: { imageId: string; altText: string }[] = [];
    for (const [index, item] of altInput.entries()) {
      const a = obj(item);
      const imageId = idOf(a.imageId, `imageAltTexts[${index}].imageId`);
      const image = product.images.find((i) => i.id === imageId);
      if (!image) throw new AgentAccessError(`imageAltTexts[${index}].imageId is not one of this product's images.`);
      const altText = requireTrimmedString(a.altText, "altText", 200);
      if (altText === image.altText) continue;
      altTexts.push({ imageId, altText });
      expect[`alt:${imageId}`] = image.altText;
      changes.push({ label: `Image alt text${image.isPrimary ? " (main image)" : ""}`, from: image.altText, to: altText });
    }

    if (!changes.length) throw new AgentAccessError("Nothing would change: every value given is already the current value.");
    const warnings: string[] = [];
    if (newCategory && !newCategory.isActive) warnings.push(`The category "${newCategory.name}" is hidden.`);
    if (has(next, "name")) warnings.push("The web address (slug) stays the same, so existing links keep working.");
    return {
      summary: `Edit "${product.name}": ${changes.map((c) => c.label.split(" (")[0]).join(", ")}.`,
      changes,
      warnings,
      data: { productId: product.id, fields: next, altTexts },
      expect,
      dedupeKey: null,
    };
  },
  async execute({ data, expect }) {
    const product = await loadProduct(data.productId);
    for (const [key, expected] of Object.entries(expect ?? {})) {
      if (key.startsWith("alt:")) {
        const image = product.images.find((i) => i.id === key.slice(4));
        if (!image) throw new AgentStaleError("An image in this request was removed.");
        if (!same(image.altText, expected)) throw new AgentStaleError("An image's alt text was changed since the request.");
      } else if (!same(currentDetail(product, key as DetailField), expected)) {
        throw new AgentStaleError(`"${DETAIL_LABELS[key as DetailField] ?? key}" was changed since the request.`);
      }
    }
    if (Object.keys(data.fields ?? {}).length) await updateProduct(product.id, data.fields);
    for (const alt of (data.altTexts ?? []) as { imageId: string; altText: string }[]) await updateProductImage(product.id, alt.imageId, { altText: alt.altText });
    return { result: { productId: product.id, slug: product.slug }, message: `"${product.name}" was updated.` };
  },
};

// 3. Selling prices and cost prices.
interface PriceLine {
  productId: string;
  variantId: string | null;
  label: string;
  set: { price?: number; oldPrice?: number | null; costPrice?: number | null };
}

function currentPrices(p: LoadedProduct, variantId: string | null) {
  if (variantId) {
    const v = p.variants.find((x) => x.id === variantId);
    if (!v) return null;
    return { price: v.price.toNumber(), oldPrice: null as number | null, costPrice: dec(v.costPrice) };
  }
  return { price: p.price.toNumber(), oldPrice: dec(p.oldPrice), costPrice: dec(p.costPrice) };
}

const updatePricesAction: ActionDefinition = {
  type: "UPDATE_PRICES",
  scope: "pricing:request",
  title: "Change selling or cost prices",
  description: `Changes the selling price, the crossed-out "was" price or the cost price of up to ${AGENT_LIMITS.maxLinesPerRequest} products or options. A selling price can at most halve or double per request, and never drop to or below cost.`,
  async prepare(raw) {
    const lines = linesOf(obj(raw));
    const prepared: PriceLine[] = [];
    const expect: Record<string, unknown> = {};
    const changes: Change[] = [];
    const warnings: string[] = [];
    const seen = new Set<string>();
    for (const [index, line] of lines.entries()) {
      const product = await loadProduct(line.productId);
      const variantId = line.variantId === undefined || line.variantId === null ? null : idOf(line.variantId, `lines[${index}].variantId`);
      const current = currentPrices(product, variantId);
      if (!current) throw new AgentAccessError(`lines[${index}].variantId is not an option of "${product.name}".`);
      const variant = variantId ? product.variants.find((v) => v.id === variantId)! : null;
      const label = variant ? `${product.name} (${variantLabel(variant.optionValues)})` : product.name;
      const key = `${product.id}:${variantId ?? ""}`;
      if (seen.has(key)) throw new AgentAccessError(`"${label}" is listed twice.`);
      seen.add(key);
      if (!has(line, "price") && !has(line, "oldPrice") && !has(line, "costPrice")) throw new AgentAccessError(`lines[${index}] must give price, oldPrice or costPrice.`);

      const set: PriceLine["set"] = {};
      const newPrice = has(line, "price") ? priceValue(line.price, "price") : current.price;
      if (has(line, "price")) {
        const f = AGENT_LIMITS.maxPriceChangeFactor;
        if (newPrice > current.price * f || newPrice < current.price / f) {
          throw new AgentAccessError(`"${label}": a price can at most halve or double in one request (now ${money(current.price)}). Make bigger changes in Seasonedz Admin.`);
        }
        if (newPrice !== current.price) set.price = newPrice;
      }
      if (has(line, "oldPrice")) {
        if (variantId) throw new AgentAccessError(`"${label}": options have no "was" price. Leave oldPrice out.`);
        const oldPrice = line.oldPrice === null ? null : priceValue(line.oldPrice, "oldPrice");
        if (oldPrice !== current.oldPrice) set.oldPrice = oldPrice;
      }
      const effectiveOld = has(set, "oldPrice") ? set.oldPrice! : current.oldPrice;
      if (!variantId && effectiveOld !== null && effectiveOld <= newPrice) {
        throw new AgentAccessError(`"${label}": the "was" price (${money(effectiveOld)}) must stay above the selling price (${money(newPrice)}). Set oldPrice to null to remove it, or higher.`);
      }
      if (has(line, "costPrice")) {
        const cost = dec(parseCostInput(line.costPrice));
        if (cost !== current.costPrice) set.costPrice = cost;
      }
      const effectiveCost = has(set, "costPrice") ? set.costPrice! : current.costPrice;
      if (effectiveCost !== null && effectiveCost >= newPrice) {
        throw new AgentAccessError(`"${label}" would sell at or below its cost (${money(effectiveCost)}). ChatGPT cannot set a loss-making price.`);
      }
      if (!Object.keys(set).length) continue;
      const margin = marginPercent(newPrice, effectiveCost);
      if (margin !== null && margin < AGENT_LIMITS.lowMarginPercent) warnings.push(`"${label}": low margin, ${margin}% of the selling price.`);
      if (has(set, "price")) changes.push({ label: `${label}: selling price`, from: money(current.price), to: money(set.price!) });
      if (has(set, "oldPrice")) changes.push({ label: `${label}: "was" price`, from: money(current.oldPrice), to: money(set.oldPrice!) });
      if (has(set, "costPrice")) changes.push({ label: `${label}: cost price`, from: money(current.costPrice), to: money(set.costPrice!) });
      expect[key] = current;
      prepared.push({ productId: product.id, variantId, label, set });
    }
    if (!prepared.length) throw new AgentAccessError("Nothing would change: every value given is already the current value.");
    warnings.push("Orders already placed keep the price they were placed at.");
    return {
      summary: prepared.length === 1 ? `Price change for "${prepared[0]!.label}".` : `Price changes for ${prepared.length} products.`,
      changes,
      warnings,
      data: { lines: prepared },
      expect,
      dedupeKey: null,
    };
  },
  async execute({ data, expect }) {
    const lines = data.lines as PriceLine[];
    const products = new Map<string, LoadedProduct>();
    for (const line of lines) {
      const product = products.get(line.productId) ?? (await loadProduct(line.productId));
      products.set(product.id, product);
      const now = currentPrices(product, line.variantId);
      if (!now) throw new AgentStaleError(`An option of "${product.name}" was removed.`);
      if (!same(now, (expect ?? {})[`${line.productId}:${line.variantId ?? ""}`])) throw new AgentStaleError(`The prices of "${line.label}" were changed since the request.`);
    }
    for (const line of lines) {
      const { price, oldPrice, costPrice } = line.set;
      if (line.variantId) {
        if (price !== undefined) await updateVariant(line.productId, line.variantId, { price });
        if (costPrice !== undefined) await updateVariantCost(line.variantId, { costPrice });
      } else {
        const fields: Record<string, unknown> = {};
        if (price !== undefined) fields.price = price;
        if (oldPrice !== undefined) fields.oldPrice = oldPrice;
        if (Object.keys(fields).length) await updateProduct(line.productId, fields);
        if (costPrice !== undefined) await updateProductCost(line.productId, { costPrice });
      }
    }
    return { result: { updated: lines.map((l) => ({ productId: l.productId, variantId: l.variantId, ...l.set })) }, message: `Prices updated for ${lines.length} ${lines.length === 1 ? "item" : "items"}.` };
  },
};

// 4. Stock quantities.
interface StockLine {
  productId: string;
  variantId: string | null;
  label: string;
  stockQuantity: number;
}

function currentStock(p: LoadedProduct, variantId: string | null): number | null {
  if (!variantId) return p.stockQuantity;
  return p.variants.find((v) => v.id === variantId)?.stockQuantity ?? null;
}

const updateStockAction: ActionDefinition = {
  type: "UPDATE_STOCK",
  scope: "stock:request",
  title: "Set stock quantities",
  description: `Sets the stock count of up to ${AGENT_LIMITS.maxLinesPerRequest} products or options to an exact number (0 to ${AGENT_LIMITS.maxStock}). If an order changes the stock before approval, the request stops and must be made again.`,
  async prepare(raw) {
    const lines = linesOf(obj(raw));
    const prepared: StockLine[] = [];
    const expect: Record<string, unknown> = {};
    const changes: Change[] = [];
    const warnings: string[] = [];
    const seen = new Set<string>();
    for (const [index, line] of lines.entries()) {
      const product = await loadProduct(line.productId);
      const variantId = line.variantId === undefined || line.variantId === null ? null : idOf(line.variantId, `lines[${index}].variantId`);
      if (product.hasVariants && !variantId) throw new AgentAccessError(`"${product.name}" has options, so stock is kept per option. Give variantId (see get_product).`);
      if (!product.hasVariants && variantId) throw new AgentAccessError(`"${product.name}" has no options. Leave variantId out.`);
      const current = currentStock(product, variantId);
      if (current === null) throw new AgentAccessError(`lines[${index}].variantId is not an option of "${product.name}".`);
      const variant = variantId ? product.variants.find((v) => v.id === variantId)! : null;
      const label = variant ? `${product.name} (${variantLabel(variant.optionValues)})` : product.name;
      const key = `${product.id}:${variantId ?? ""}`;
      if (seen.has(key)) throw new AgentAccessError(`"${label}" is listed twice.`);
      seen.add(key);
      const stockQuantity = stockValue(line.stockQuantity);
      if (stockQuantity === current) continue;
      if (Math.abs(stockQuantity - current) >= AGENT_LIMITS.largeStockChange) warnings.push(`"${label}": a large change (${current} to ${stockQuantity}). Check it is not a typing mistake.`);
      if (!variantId && current === 0 && stockQuantity > 0) {
        const waiting = await prisma.stockAlertSubscription.count({ where: { productId: product.id, status: "PENDING" } });
        if (waiting) warnings.push(`"${label}" is back in stock: ${waiting} ${waiting === 1 ? "customer" : "customers"} asked to be told and will get the usual back-in-stock email.`);
      }
      if (stockQuantity === 0 && product.status === ProductStatus.ACTIVE) warnings.push(`"${label}" will show as sold out.`);
      changes.push({ label: `${label}: stock`, from: String(current), to: String(stockQuantity) });
      expect[key] = current;
      prepared.push({ productId: product.id, variantId, label, stockQuantity });
    }
    if (!prepared.length) throw new AgentAccessError("Nothing would change: every stock count given is already the current count.");
    return {
      summary: prepared.length === 1 ? `Stock for "${prepared[0]!.label}": ${changes[0]!.from} to ${changes[0]!.to}.` : `Stock changes for ${prepared.length} items.`,
      changes,
      warnings,
      data: { lines: prepared },
      expect,
      dedupeKey: null,
    };
  },
  async execute({ data, expect }) {
    const lines = data.lines as StockLine[];
    for (const line of lines) {
      const product = await loadProduct(line.productId);
      const now = currentStock(product, line.variantId);
      const expected = (expect ?? {})[`${line.productId}:${line.variantId ?? ""}`];
      if (now !== expected) throw new AgentStaleError(`The stock of "${line.label}" changed since the request (it was ${expected}, it is now ${now ?? "gone"}), for example because of a new order.`);
    }
    for (const line of lines) {
      if (line.variantId) await updateVariant(line.productId, line.variantId, { stockQuantity: line.stockQuantity });
      else await updateProduct(line.productId, { stockQuantity: line.stockQuantity });
    }
    return { result: { updated: lines.map((l) => ({ productId: l.productId, variantId: l.variantId, stockQuantity: l.stockQuantity })) }, message: `Stock updated for ${lines.length} ${lines.length === 1 ? "item" : "items"}.` };
  },
};

// 5. Activate or deactivate.
const STATUS_TARGETS = { ACTIVE: "live in the shop", DRAFT: "hidden (draft)", ARCHIVED: "archived (hidden)" } as const;

const setProductStatusAction: ActionDefinition = {
  type: "SET_PRODUCT_STATUS",
  scope: "catalogue:request",
  title: "Activate or deactivate a product",
  description: "Makes a product live (ACTIVE) or hides it (DRAFT or ARCHIVED). A product goes live only with a main image, descriptions, a price, an active category and its packed weight and size.",
  async prepare(raw) {
    const b = obj(raw);
    const product = await loadProduct(b.productId);
    const status = b.status;
    if (status !== "ACTIVE" && status !== "DRAFT" && status !== "ARCHIVED") throw new AgentAccessError("status must be ACTIVE, DRAFT or ARCHIVED.");
    if (product.status === status) throw new AgentAccessError(`"${product.name}" is already ${status}.`);
    const warnings: string[] = [];
    if (status === "ACTIVE") {
      const gaps = activationGaps(product);
      if (gaps.length) throw new AgentAccessError(`"${product.name}" is not ready to go live: ${gaps.join(" ")}`);
      if (product.stockQuantity === 0 && !product.hasVariants) warnings.push("Its stock is 0, so it will show as sold out.");
      warnings.push("Customers can find and buy it as soon as you approve.");
    } else {
      warnings.push("Customers will no longer see it in the shop. Orders already placed are not affected.");
    }
    return {
      summary: `${status === "ACTIVE" ? "Activate" : "Deactivate"} "${product.name}": ${STATUS_TARGETS[status]}.`,
      changes: [{ label: "Status", from: product.status, to: status }],
      warnings,
      data: { productId: product.id, status },
      expect: { status: product.status },
      dedupeKey: `status:${product.id}`,
    };
  },
  async execute({ data, expect }) {
    const product = await loadProduct(data.productId);
    if (product.status !== expect?.status) throw new AgentStaleError(`The status of "${product.name}" changed since the request (now ${product.status}).`);
    if (data.status === "ACTIVE") {
      const gaps = activationGaps(product);
      if (gaps.length) throw new AgentAccessError(`"${product.name}" is no longer ready to go live: ${gaps.join(" ")}`, 409);
    }
    await updateProduct(product.id, { status: data.status });
    return { result: { productId: product.id, slug: product.slug, status: data.status }, message: `"${product.name}" is now ${STATUS_TARGETS[data.status as keyof typeof STATUS_TARGETS]}.` };
  },
};

// 6. Product images. The upload function can be replaced in tests so they
// never write to real storage.
export const agentImageStorage = {
  upload: (input: UploadProductImageInput) => uploadImageForProduct(input),
};

const addProductImageAction: ActionDefinition = {
  type: "ADD_PRODUCT_IMAGE",
  scope: "catalogue:request",
  title: "Add a product image",
  description: "Adds a JPEG, PNG or WebP photo (at most 5 MB, at least 300 x 300 pixels) to a product, as its main image or in its gallery. The image is held privately until approved.",
  async prepare(raw) {
    const b = obj(raw);
    const product = await loadProduct(b.productId);
    const altText = requireTrimmedString(b.altText, "altText", 200);
    const kind = b.kind === undefined || b.kind === null || b.kind === "" ? null : b.kind;
    if (kind !== null && kind !== "main" && kind !== "gallery") throw new AgentAccessError('kind must be "main" or "gallery".');
    const fileName = typeof b.fileName === "string" ? b.fileName.slice(0, 120) : "image";
    const image = checkProductImage(b.imageBase64);
    const becomesMain = kind === "main" || product.images.length === 0;
    const warnings = [becomesMain ? "It becomes the product's main image." : "It is added to the gallery."];
    if (product.status === ProductStatus.ACTIVE) warnings.push("The product is live, so customers see the image as soon as you approve.");
    return {
      summary: `Add ${becomesMain ? "main" : "gallery"} image to "${product.name}" (${image.width} x ${image.height}, ${Math.round(image.sizeBytes / 1024)} KB).`,
      changes: [
        { label: "Image", from: null, to: `${image.mimeType.replace("image/", "").toUpperCase()}, ${image.width} x ${image.height} pixels` },
        { label: "Alt text", from: null, to: altText },
      ],
      warnings,
      data: { productId: product.id, altText, kind, fileName },
      expect: null,
      dedupeKey: `image:${product.id}:${image.sha256}`,
      file: image,
    };
  },
  async execute({ data, file }) {
    if (!file) throw new AgentAccessError("The image for this request is no longer available. Ask ChatGPT to send it again.", 409);
    const product = await loadProduct(data.productId);
    const row = await agentImageStorage.upload({
      productId: product.id,
      buffer: file.buffer,
      mimetype: file.mimeType,
      size: file.sizeBytes,
      originalName: data.fileName,
      altText: data.altText,
      kind: data.kind ?? undefined,
    });
    return { result: { productId: product.id, imageId: row.id, isPrimary: row.isPrimary }, message: `Image added to "${product.name}".` };
  },
};

// 7. Categories.
const createCategoryAction: ActionDefinition = {
  type: "CREATE_CATEGORY",
  scope: "catalogue:request",
  title: "Create a category",
  description: "Creates a product category. Its web address is made from the name and does not change later.",
  async prepare(raw) {
    const b = obj(raw);
    const name = requireTrimmedString(b.name, "name", 60);
    const slug = slugify(name);
    if (slug.length < 2) throw new AgentAccessError("name must contain letters or numbers.");
    const clash = await prisma.category.findFirst({ where: { OR: [{ slug }, { name: { equals: name, mode: "insensitive" } }] }, select: { name: true } });
    if (clash) throw new AgentAccessError(`A category called "${clash.name}" already exists.`, 409);
    const description = optionalTrimmedString(b.description, "description", 500);
    const sortOrder = nonNegativeIntegerWithDefault(b.sortOrder, "sortOrder", 0);
    if (sortOrder > 1000) throw new AgentAccessError("sortOrder must be 1000 or less.");
    const isActive = b.isActive === undefined ? true : b.isActive === true;
    return {
      summary: `New category "${name}"${isActive ? "" : " (hidden)"}.`,
      changes: [
        { label: "Name", from: null, to: name },
        { label: "Web address", from: null, to: `/shop?category=${slug}` },
        ...(description ? [{ label: "Description", from: null, to: description }] : []),
        { label: "Visible", from: null, to: yesNo(isActive) },
      ],
      warnings: isActive ? ["An empty category is visible in the shop's category list once approved."] : [],
      data: { name, slug, description, sortOrder, isActive },
      expect: null,
      dedupeKey: `category:${slug}`,
    };
  },
  async execute({ data }) {
    const clash = await prisma.category.findFirst({ where: { OR: [{ slug: data.slug }, { name: { equals: data.name, mode: "insensitive" } }] }, select: { id: true } });
    if (clash) throw new AgentStaleError(`A category called "${data.name}" was created in the meantime.`);
    const category = await prisma.category.create({ data: { name: data.name, slug: data.slug, description: data.description, sortOrder: data.sortOrder, isActive: data.isActive } });
    return { result: { categoryId: category.id, slug: category.slug }, message: `Category "${category.name}" was created.` };
  },
};

const updateCategoryAction: ActionDefinition = {
  type: "UPDATE_CATEGORY",
  scope: "catalogue:request",
  title: "Edit a category",
  description: "Renames, describes, reorders, shows or hides a category. A category with live products cannot be hidden.",
  async prepare(raw) {
    const b = obj(raw);
    const ref = idOf(b.categoryId, "categoryId");
    const category = (await prisma.category.findUnique({ where: { id: ref } })) ?? (await prisma.category.findUnique({ where: { slug: ref } }));
    if (!category) throw new AgentAccessError(`Category not found: ${ref}.`, 404);
    const input = obj(b.changes);
    const allowed = ["name", "description", "sortOrder", "isActive"];
    const unknown = Object.keys(input).filter((k) => !allowed.includes(k));
    if (unknown.length) throw new AgentAccessError(`These fields cannot be changed: ${unknown.join(", ")}. Allowed: ${allowed.join(", ")}. The web address never changes.`);
    const next: Record<string, unknown> = {};
    const changes: Change[] = [];
    const warnings: string[] = [];
    if (has(input, "name")) {
      const name = requireTrimmedString(input.name, "name", 60);
      if (name !== category.name) {
        const clash = await prisma.category.findFirst({ where: { id: { not: category.id }, name: { equals: name, mode: "insensitive" } }, select: { id: true } });
        if (clash) throw new AgentAccessError(`Another category is already called "${name}".`, 409);
        next.name = name;
        changes.push({ label: "Name", from: category.name, to: name });
      }
    }
    if (has(input, "description")) {
      const description = optionalTrimmedString(input.description, "description", 500);
      if (description !== category.description) {
        next.description = description;
        changes.push({ label: "Description", from: category.description, to: description });
      }
    }
    if (has(input, "sortOrder")) {
      const sortOrder = requiredNonNegativeInteger(input.sortOrder, "sortOrder");
      if (sortOrder > 1000) throw new AgentAccessError("sortOrder must be 1000 or less.");
      if (sortOrder !== category.sortOrder) {
        next.sortOrder = sortOrder;
        changes.push({ label: "Position", from: String(category.sortOrder), to: String(sortOrder) });
      }
    }
    if (has(input, "isActive")) {
      if (typeof input.isActive !== "boolean") throw new AgentAccessError("isActive must be true or false.");
      if (input.isActive !== category.isActive) {
        if (!input.isActive) {
          const live = await prisma.product.count({ where: { categoryId: category.id, status: { in: [ProductStatus.ACTIVE, ProductStatus.OUT_OF_STOCK] } } });
          if (live) throw new AgentAccessError(`"${category.name}" has ${live} live ${live === 1 ? "product" : "products"}. Move or deactivate them before hiding the category.`);
          warnings.push("The category disappears from the shop.");
        }
        next.isActive = input.isActive;
        changes.push({ label: "Visible", from: yesNo(category.isActive), to: yesNo(input.isActive) });
      }
    }
    if (!changes.length) throw new AgentAccessError("Nothing would change: every value given is already the current value.");
    const expect = Object.fromEntries(Object.keys(next).map((k) => [k, (category as unknown as Record<string, unknown>)[k] ?? null]));
    return { summary: `Edit category "${category.name}": ${changes.map((c) => c.label).join(", ")}.`, changes, warnings, data: { categoryId: category.id, fields: next }, expect, dedupeKey: null };
  },
  async execute({ data, expect }) {
    const category = await prisma.category.findUnique({ where: { id: data.categoryId } });
    if (!category) throw new AgentStaleError("The category was removed.");
    for (const [key, expected] of Object.entries(expect ?? {})) {
      if (!same((category as unknown as Record<string, unknown>)[key], expected)) throw new AgentStaleError(`The category's ${key} changed since the request.`);
    }
    if (data.fields.isActive === false) {
      const live = await prisma.product.count({ where: { categoryId: category.id, status: { in: [ProductStatus.ACTIVE, ProductStatus.OUT_OF_STOCK] } } });
      if (live) throw new AgentAccessError(`"${category.name}" now has live products, so it cannot be hidden.`, 409);
    }
    const updated = await prisma.category.update({ where: { id: category.id }, data: data.fields });
    return { result: { categoryId: updated.id, slug: updated.slug }, message: `Category "${updated.name}" was updated.` };
  },
};

// 8. Bundles.
const setBundleAction: ActionDefinition = {
  type: "SET_BUNDLE_COMPONENTS",
  scope: "catalogue:request",
  title: "Set what a bundle contains",
  description: `Sets the products (and quantities) a bundle product contains, replacing its current list. At most ${AGENT_LIMITS.maxBundleComponents} products; bundles cannot contain bundles. An empty list turns it back into a normal product.`,
  async prepare(raw) {
    const b = obj(raw);
    const bundle = await loadProduct(b.bundleProductId ?? b.productId);
    if (bundle.productType !== ProductType.PHYSICAL) throw new AgentAccessError("Only a physical product can be a bundle.");
    if (bundle.hasVariants) throw new AgentAccessError(`"${bundle.name}" has options, and a product with options cannot be a bundle.`);
    const { lines, labels } = await validateBundle(bundle.id, b.components);
    const current = bundle.bundleComponents.map((c) => ({ productId: c.componentProductId, variantId: c.componentVariantId, quantity: c.quantity }));
    if (same(bundleSignature(current), bundleSignature(lines))) throw new AgentAccessError("Nothing would change: the bundle already contains exactly these products.");
    const currentLabels = bundle.bundleComponents.map((c) => `${c.quantity} x ${c.componentProduct.name}${c.componentVariant ? ` (${variantLabel(c.componentVariant.optionValues)})` : ""}`);
    const warnings = ["Its cost and parcel weight are worked out from these products where its own are not recorded. Orders already placed are not affected."];
    if (!lines.length) warnings.unshift("An empty list makes it a normal product again.");
    return {
      summary: `Set the contents of bundle "${bundle.name}" (${lines.length} ${lines.length === 1 ? "product" : "products"}).`,
      changes: [{ label: "Contains", from: currentLabels.join(", ") || "nothing (not a bundle)", to: labels.join(", ") || "nothing (normal product)" }],
      warnings,
      data: { bundleProductId: bundle.id, lines },
      expect: { components: bundleSignature(current) },
      dedupeKey: null,
    };
  },
  async execute({ data, expect }) {
    const bundle = await loadProduct(data.bundleProductId);
    const current = bundle.bundleComponents.map((c) => ({ productId: c.componentProductId, variantId: c.componentVariantId, quantity: c.quantity }));
    if (!same(bundleSignature(current), expect?.components)) throw new AgentStaleError(`The contents of "${bundle.name}" changed since the request.`);
    await validateBundle(bundle.id, data.lines);
    await writeBundle(bundle.id, data.lines as BundleLine[]);
    return { result: { bundleProductId: bundle.id, components: data.lines }, message: `The contents of "${bundle.name}" were updated.` };
  },
};

// --- Coupons -------------------------------------------------------------------------

const createCouponAction: ActionDefinition = {
  type: "CREATE_COUPON",
  scope: "coupons:request",
  title: "Create a coupon",
  description: "Creates a coupon within the ChatGPT limits. It goes live when approved.",
  async prepare(raw, now) {
    const { payload, summary } = validateCouponRequest(raw, now);
    const existing = await prisma.coupon.findUnique({ where: { code: payload.code }, select: { id: true } });
    if (existing) throw new AgentAccessError(`A coupon called ${payload.code} already exists. Choose another code.`, 409);
    return {
      summary,
      changes: [{ label: "Coupon", from: null, to: summary }],
      warnings: ["Customers can use it as soon as you approve."],
      data: payload as unknown as Record<string, unknown>,
      expect: null,
      dedupeKey: `coupon:${payload.code}`,
    };
  },
  async execute({ data, adminEmail }) {
    const p = data as CouponRequestPayload;
    // The same function, validation and checks as creating a coupon in Admin.
    const coupon = await createCoupon({
      code: p.code,
      description: p.description ?? `Requested through ChatGPT, approved by ${adminEmail}`,
      isActive: true,
      discountType: p.discountType,
      discountValue: p.discountValue,
      minimumOrderSubtotal: p.minimumOrderSubtotal,
      expiresAt: new Date(`${p.expiresAt}T21:59:59.000Z`).toISOString(),
      maxTotalUses: p.maxTotalUses,
      maxUsesPerCustomer: p.maxUsesPerCustomer,
      customerEligibility: "ALL",
      freeDelivery: p.freeDelivery,
    });
    return { result: { couponId: coupon.id, code: coupon.code }, message: `Coupon ${coupon.code} is live.` };
  },
};

const deactivateCouponAction: ActionDefinition = {
  type: "DEACTIVATE_COUPON",
  scope: "coupons:request",
  title: "Deactivate a coupon",
  description: "Switches a coupon off so it can no longer be used. Orders that already used it are not affected.",
  async prepare(raw) {
    const b = obj(raw);
    const code = typeof b.code === "string" ? normalizeCouponCode(b.code) : "";
    if (!code) throw new AgentAccessError("code is required.");
    const coupon = await prisma.coupon.findUnique({ where: { code }, select: { id: true, code: true, isActive: true, timesRedeemed: true } });
    if (!coupon) throw new AgentAccessError(`No coupon called ${code}.`, 404);
    if (!coupon.isActive) throw new AgentAccessError(`Coupon ${code} is already inactive.`);
    return {
      summary: `Deactivate coupon ${coupon.code} (used ${coupon.timesRedeemed} ${coupon.timesRedeemed === 1 ? "time" : "times"}).`,
      changes: [{ label: `Coupon ${coupon.code}`, from: "active", to: "inactive" }],
      warnings: ["Customers can no longer use it once you approve."],
      data: { couponId: coupon.id, code: coupon.code },
      expect: { isActive: true },
      dedupeKey: `coupon-off:${coupon.code}`,
    };
  },
  async execute({ data }) {
    const coupon = await prisma.coupon.findUnique({ where: { id: data.couponId }, select: { isActive: true } });
    if (!coupon) throw new AgentStaleError(`Coupon ${data.code} was removed.`);
    if (!coupon.isActive) throw new AgentStaleError(`Coupon ${data.code} was already switched off.`);
    await setCouponActive(data.couponId, false);
    return { result: { couponId: data.couponId, code: data.code, active: false }, message: `Coupon ${data.code} was deactivated.` };
  },
};

// --- Promotional campaign briefs -----------------------------------------------------

const CAMPAIGN_FIELDS = ["productId", "audienceId", "pillarId", "platforms", "goal", "campaignType", "contentQuantity", "campaignStartAt", "campaignEndAt", "callToAction", "additionalInstructions"] as const;

function campaignInput(raw: unknown): Record<string, unknown> {
  const b = obj(raw);
  const unknown = Object.keys(b).filter((k) => !(CAMPAIGN_FIELDS as readonly string[]).includes(k));
  if (unknown.length) throw new AgentAccessError(`Unknown campaign fields: ${unknown.join(", ")}. Allowed: ${CAMPAIGN_FIELDS.join(", ")}.`);
  return Object.fromEntries(CAMPAIGN_FIELDS.filter((k) => has(b, k)).map((k) => [k, b[k]]));
}

async function assertCampaignLinks(fields: { productId: string; audienceId: string; pillarId: string }) {
  const [product, audience, pillar] = await Promise.all([
    prisma.product.findUnique({ where: { id: fields.productId }, select: { name: true } }),
    prisma.audience.findUnique({ where: { id: fields.audienceId }, select: { name: true } }),
    prisma.contentPillar.findUnique({ where: { id: fields.pillarId }, select: { name: true } }),
  ]);
  if (!product) throw new AgentAccessError("productId does not match a product.", 404);
  if (!audience) throw new AgentAccessError("audienceId does not match an audience. Use get_campaign_options.", 404);
  if (!pillar) throw new AgentAccessError("pillarId does not match a content pillar. Use get_campaign_options.", 404);
  return { product: product.name, audience: audience.name, pillar: pillar.name };
}

const dateText = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

const createCampaignAction: ActionDefinition = {
  type: "CREATE_CAMPAIGN_BRIEF",
  scope: "campaigns:request",
  title: "Create a campaign brief",
  description: "Creates a promotional campaign brief (a plan for social media content) for a product. Nothing is posted or sent.",
  async prepare(raw) {
    const input = campaignInput(raw);
    const fields = parseCampaignFields(input);
    const names = await assertCampaignLinks(fields);
    return {
      summary: `New ${fields.goal.toLowerCase().replace(/_/g, " ")} campaign brief for "${names.product}" on ${fields.platforms.join(", ")}.`,
      changes: [
        { label: "Product", from: null, to: names.product },
        { label: "Audience", from: null, to: names.audience },
        { label: "Content pillar", from: null, to: names.pillar },
        { label: "Goal", from: null, to: fields.goal },
        { label: "Platforms", from: null, to: fields.platforms.join(", ") },
        ...(fields.campaignStartAt || fields.campaignEndAt ? [{ label: "Dates", from: null, to: `${dateText(fields.campaignStartAt) ?? "?"} to ${dateText(fields.campaignEndAt) ?? "?"}` }] : []),
        ...(fields.callToAction ? [{ label: "Call to action", from: null, to: fields.callToAction }] : []),
      ],
      warnings: ["A brief is a plan only: nothing is posted, scheduled or sent."],
      data: { input },
      expect: null,
      dedupeKey: null,
    };
  },
  async execute({ data, adminUserId }) {
    const brief = await createCampaignBrief(data.input, adminUserId);
    return { result: { campaignBriefId: brief.id }, message: "The campaign brief was created." };
  },
};

const updateCampaignAction: ActionDefinition = {
  type: "UPDATE_CAMPAIGN_BRIEF",
  scope: "campaigns:request",
  title: "Edit a campaign brief",
  description: "Changes the fields of a campaign brief that is not archived. Its text is regenerated from the new fields.",
  async prepare(raw) {
    const b = obj(raw);
    const id = idOf(b.campaignBriefId, "campaignBriefId");
    const brief = await prisma.campaignBrief.findUnique({ where: { id } });
    if (!brief) throw new AgentAccessError(`Campaign brief not found: ${id}.`, 404);
    if (brief.status === CampaignBriefStatus.ARCHIVED) throw new AgentAccessError("This campaign brief is archived and can no longer be edited.");
    const changesIn = campaignInput(b.changes);
    if (!Object.keys(changesIn).length) throw new AgentAccessError("changes must contain at least one field.");
    const current: Record<string, unknown> = {
      productId: brief.productId,
      audienceId: brief.audienceId,
      pillarId: brief.pillarId,
      platforms: brief.platforms,
      goal: brief.goal,
      campaignType: brief.campaignType,
      contentQuantity: brief.contentQuantity,
      campaignStartAt: brief.campaignStartAt?.toISOString() ?? null,
      campaignEndAt: brief.campaignEndAt?.toISOString() ?? null,
      callToAction: brief.callToAction,
      additionalInstructions: brief.additionalInstructions,
    };
    const fields = parseCampaignFields({ ...current, ...changesIn });
    await assertCampaignLinks(fields);
    const changes: Change[] = Object.entries(changesIn).map(([key, value]) => ({ label: key, from: current[key] === null || current[key] === undefined ? null : JSON.stringify(current[key]).replace(/^"|"$/g, ""), to: value === null || value === undefined ? null : JSON.stringify(value).replace(/^"|"$/g, "") }));
    return {
      summary: `Edit campaign brief ${id}: ${Object.keys(changesIn).join(", ")}.`,
      changes,
      warnings: ["The brief text is regenerated. Nothing is posted or sent."],
      data: { campaignBriefId: id, changes: changesIn },
      expect: { updatedAt: brief.updatedAt.toISOString() },
      dedupeKey: null,
    };
  },
  async execute({ data, expect, adminUserId }) {
    const brief = await prisma.campaignBrief.findUnique({ where: { id: data.campaignBriefId }, select: { updatedAt: true } });
    if (!brief) throw new AgentStaleError("The campaign brief was removed.");
    if (brief.updatedAt.toISOString() !== expect?.updatedAt) throw new AgentStaleError("The campaign brief was edited since the request.");
    await updateCampaignBrief(data.campaignBriefId, data.changes, adminUserId);
    return { result: { campaignBriefId: data.campaignBriefId }, message: "The campaign brief was updated." };
  },
};

const setCampaignStatusAction: ActionDefinition = {
  type: "SET_CAMPAIGN_BRIEF_STATUS",
  scope: "campaigns:request",
  title: "Move a campaign brief to another stage",
  description: `Moves a campaign brief along its stages (${Object.values(CampaignBriefStatus).join(", ")}), or archives it.`,
  async prepare(raw) {
    const b = obj(raw);
    const id = idOf(b.campaignBriefId, "campaignBriefId");
    const brief = await prisma.campaignBrief.findUnique({ where: { id }, select: { status: true } });
    if (!brief) throw new AgentAccessError(`Campaign brief not found: ${id}.`, 404);
    const status = b.status;
    if (typeof status !== "string" || !(Object.values(CampaignBriefStatus) as string[]).includes(status)) throw new AgentAccessError(`status must be one of: ${Object.values(CampaignBriefStatus).join(", ")}.`);
    const next = status as CampaignBriefStatus;
    if (next === CampaignBriefStatus.ARCHIVED) {
      if (brief.status === CampaignBriefStatus.ARCHIVED) throw new AgentAccessError("This campaign brief is already archived.");
    } else if (!(ALLOWED_STATUS_TRANSITIONS[brief.status] ?? []).includes(next)) {
      throw new AgentAccessError(`A brief cannot move from ${brief.status} to ${next}. Allowed next: ${(ALLOWED_STATUS_TRANSITIONS[brief.status] ?? []).join(", ") || "none"}, or ARCHIVED.`);
    }
    return {
      summary: `Move campaign brief ${id} from ${brief.status} to ${next}.`,
      changes: [{ label: "Stage", from: brief.status, to: next }],
      warnings: ["This only records the stage in Seasonedz. Nothing is posted or sent."],
      data: { campaignBriefId: id, status: next },
      expect: { status: brief.status },
      dedupeKey: `campaign-status:${id}`,
    };
  },
  async execute({ data, expect, adminUserId }) {
    const brief = await prisma.campaignBrief.findUnique({ where: { id: data.campaignBriefId }, select: { status: true } });
    if (!brief) throw new AgentStaleError("The campaign brief was removed.");
    if (brief.status !== expect?.status) throw new AgentStaleError(`The campaign brief moved to ${brief.status} since the request.`);
    if (data.status === CampaignBriefStatus.ARCHIVED) await archiveCampaignBrief(data.campaignBriefId, adminUserId);
    else await updateCampaignBriefStatus(data.campaignBriefId, data.status, adminUserId);
    return { result: { campaignBriefId: data.campaignBriefId, status: data.status }, message: `The campaign brief is now ${data.status}.` };
  },
};

// --- Registry --------------------------------------------------------------------------

export const AGENT_ACTIONS: Record<string, ActionDefinition> = Object.fromEntries(
  [
    createProductAction,
    updateProductDetailsAction,
    updatePricesAction,
    updateStockAction,
    setProductStatusAction,
    addProductImageAction,
    createCategoryAction,
    updateCategoryAction,
    setBundleAction,
    createCouponAction,
    deactivateCouponAction,
    createCampaignAction,
    updateCampaignAction,
    setCampaignStatusAction,
  ].map((a) => [a.type, a])
);

export function describeActions() {
  return Object.values(AGENT_ACTIONS).map((a) => ({ type: a.type, permission: a.scope, title: a.title, description: a.description }));
}
