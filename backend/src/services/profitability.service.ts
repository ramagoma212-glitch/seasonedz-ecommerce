// Milestone 206.7: internal product costs and profit reporting.
//
// Admin-only (the controller refuses every role but ADMIN). Nothing here
// ever changes a product price, a delivery fee or the free-delivery
// threshold: customer prices are read, never written. Costs are the
// owner's own figures and are never returned by any public endpoint.
//
// Cost of one unit, most specific first:
//   1. the cost recorded on the order line when it was bought
//      (OrderItem.unitCostPrice, snapshotted from 206.7 onwards);
//   2. otherwise today's cost: the option's own cost, else the product's;
//   3. for a bundle with no cost of its own, the sum of its parts' costs;
//   4. otherwise unknown, and the order's profit is shown as incomplete.

import { OrderStatus, Prisma, PaymentStatus } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { monthSpan, parseMonth } from "./analyticsPeriod.js";
import { variantLabel } from "./productMeasurements.service.js";
import { courierGuyConfig } from "../config/courierGuy.js";

// A quote saved on the order (automatic or by staff) when no estimate was
// recorded: the proposed preferred service, else the cheapest one offered.
const normCode = (code: string) => code.trim().toUpperCase().replace(/\s+/g, " ");

// Milestone 206.9: locker orders are estimated on the locker compartment
// services (smallest first), other courier orders on the door services.
export function estimateCodesFor(deliveryMethod: string): readonly string[] {
  return deliveryMethod === "COURIER_LOCKER" ? courierGuyConfig.lockerServiceCodes : courierGuyConfig.autoBookingServiceCodes;
}

export function estimateFromSavedQuote(raw: unknown, approvedCodes: readonly string[]): number | null {
  if (!Array.isArray(raw)) return null;
  const options = raw
    .filter((o): o is { serviceLevelCode?: unknown; price?: unknown; unavailableReason?: unknown } => Boolean(o) && typeof o === "object")
    .filter((o) => !o.unavailableReason && typeof o.price === "number" && Number.isFinite(o.price) && o.price > 0)
    .map((o) => ({ code: typeof o.serviceLevelCode === "string" ? normCode(o.serviceLevelCode) : "", price: o.price as number }));
  if (options.length === 0) return null;
  for (const code of approvedCodes) {
    const matches = options.filter((o) => o.code === normCode(code));
    if (matches.length) return Math.min(...matches.map((o) => o.price));
  }
  return Math.min(...options.map((o) => o.price));
}

export class ProfitabilityError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "ProfitabilityError";
    this.statusCode = statusCode;
  }
}

const COST_MAX = 100000;
const round2 = (value: number) => Math.round(value * 100) / 100;
const dec = (value: Prisma.Decimal | null | undefined) => (value === null || value === undefined ? null : value.toNumber());

// --- Cost input --------------------------------------------------------------------

// Empty clears the cost (unknown). Zero is allowed (a free sample costs
// nothing). Never more than two decimals.
export function parseCostInput(raw: unknown): Prisma.Decimal | null {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) return null;
  const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim().replace(",", ".")) : NaN;
  if (!Number.isFinite(value) || value < 0 || value > COST_MAX) {
    throw new ProfitabilityError(`Cost must be a number between 0 and ${COST_MAX}, or left empty.`);
  }
  if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) {
    throw new ProfitabilityError("Cost can have at most two decimals (cents).");
  }
  return new Prisma.Decimal(value.toFixed(2));
}

export function marginOf(price: number, cost: number | null): { amount: number | null; percent: number | null } {
  if (cost === null) return { amount: null, percent: null };
  const amount = round2(price - cost);
  return { amount, percent: price > 0 ? round2((amount / price) * 100) : null };
}

// --- Product cost list ---------------------------------------------------------------

export interface ProductCostVariant {
  id: string;
  label: string;
  sku: string | null;
  isActive: boolean;
  price: number;
  costPrice: number | null;
  effectiveCost: number | null;
  costFrom: "option" | "product" | null;
  margin: { amount: number | null; percent: number | null };
}

export interface ProductCostRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  productType: string;
  price: number;
  costPrice: number | null;
  effectiveCost: number | null;
  costFrom: "product" | "parts" | null;
  margin: { amount: number | null; percent: number | null };
  variants: ProductCostVariant[];
  bundle: { components: { label: string; quantity: number; unitCost: number | null }[]; partsCost: number | null } | null;
}

export interface ProductCostList {
  products: ProductCostRow[];
  missingCount: number;
  standardPackaging: { id: string; name: string; packagingCost: number | null } | null;
}

type UnitCostSource = { costPrice: Prisma.Decimal | null };

// One unit of a bundle part: its option's cost, else its product's.
function partUnitCost(product: UnitCostSource, variant: UnitCostSource | null): number | null {
  return dec(variant?.costPrice) ?? dec(product.costPrice);
}

export function bundlePartsCost(components: { quantity: number; unitCost: number | null }[]): number | null {
  if (components.length === 0 || components.some((c) => c.unitCost === null)) return null;
  return round2(components.reduce((sum, c) => sum + c.quantity * (c.unitCost as number), 0));
}

export async function listProductCosts(): Promise<ProductCostList> {
  const [products, settings] = await Promise.all([
    prisma.product.findMany({
      where: { status: { not: "ARCHIVED" } },
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        productType: true,
        price: true,
        costPrice: true,
        hasVariants: true,
        variants: { orderBy: { sortOrder: "asc" }, select: { id: true, sku: true, optionValues: true, isActive: true, price: true, costPrice: true } },
        bundleComponents: {
          select: {
            quantity: true,
            componentProduct: { select: { name: true, costPrice: true } },
            componentVariant: { select: { optionValues: true, costPrice: true } },
          },
        },
      },
    }),
    prisma.courierSettings.findFirst({ select: { defaultPackagingProfile: { select: { id: true, name: true, packagingCost: true } } } }),
  ]);

  let missingCount = 0;
  const rows: ProductCostRow[] = products.map((p) => {
    const price = p.price.toNumber();
    const own = dec(p.costPrice);
    const bundle = p.bundleComponents.length
      ? (() => {
          const components = p.bundleComponents.map((c) => {
            const label = c.componentVariant ? `${c.componentProduct.name} (${variantLabel(c.componentVariant.optionValues) || "option"})` : c.componentProduct.name;
            return { label, quantity: c.quantity, unitCost: partUnitCost(c.componentProduct, c.componentVariant) };
          });
          return { components, partsCost: bundlePartsCost(components) };
        })()
      : null;
    const variants: ProductCostVariant[] = p.hasVariants
      ? p.variants.map((v) => {
          const optionCost = dec(v.costPrice);
          const effective = optionCost ?? own;
          const vPrice = v.price.toNumber();
          if (effective === null && v.isActive) missingCount += 1;
          return {
            id: v.id,
            label: variantLabel(v.optionValues) || v.sku || v.id,
            sku: v.sku,
            isActive: v.isActive,
            price: vPrice,
            costPrice: optionCost,
            effectiveCost: effective,
            costFrom: optionCost !== null ? "option" : own !== null ? "product" : null,
            margin: marginOf(vPrice, effective),
          };
        })
      : [];
    const effectiveCost = own ?? bundle?.partsCost ?? null;
    if (!p.hasVariants && effectiveCost === null) missingCount += 1;
    return {
      id: p.id,
      name: p.name,
      slug: p.slug,
      status: p.status,
      productType: p.productType,
      price,
      costPrice: own,
      effectiveCost,
      costFrom: own !== null ? "product" : bundle && bundle.partsCost !== null ? "parts" : null,
      margin: marginOf(price, effectiveCost),
      variants,
      bundle,
    };
  });

  const profile = settings?.defaultPackagingProfile ?? null;
  return {
    products: rows,
    missingCount,
    standardPackaging: profile ? { id: profile.id, name: profile.name, packagingCost: dec(profile.packagingCost) } : null,
  };
}

export async function updateProductCost(productId: string, input: Record<string, unknown>): Promise<{ id: string; costPrice: number | null }> {
  const costPrice = parseCostInput(input.costPrice);
  const existing = await prisma.product.findUnique({ where: { id: productId }, select: { id: true } });
  if (!existing) throw new ProfitabilityError("Product not found.", 404);
  const updated = await prisma.product.update({ where: { id: productId }, data: { costPrice }, select: { id: true, costPrice: true } });
  return { id: updated.id, costPrice: dec(updated.costPrice) };
}

export async function updateVariantCost(variantId: string, input: Record<string, unknown>): Promise<{ id: string; costPrice: number | null }> {
  const costPrice = parseCostInput(input.costPrice);
  const existing = await prisma.productVariant.findUnique({ where: { id: variantId }, select: { id: true } });
  if (!existing) throw new ProfitabilityError("Product option not found.", 404);
  const updated = await prisma.productVariant.update({ where: { id: variantId }, data: { costPrice }, select: { id: true, costPrice: true } });
  return { id: updated.id, costPrice: dec(updated.costPrice) };
}

// --- Profit report -------------------------------------------------------------------

export type ItemCostSource = "recorded" | "current" | "parts" | "unknown";

export interface ProfitItemInput {
  quantity: number;
  unitCost: number | null;
  costSource: ItemCostSource;
}

export interface OrderProfit {
  goodsRevenue: number;
  costOfGoods: number | null;
  deliveryCharged: number;
  courierCost: number | null;
  courierCostKind: "actual" | "estimate" | null;
  packagingCost: number | null;
  deliveryResult: number | null;
  profit: number | null;
  costsComplete: boolean;
  usesCurrentCosts: boolean;
}

const COURIER_METHODS = new Set(["COURIER_DOOR", "COURIER_LOCKER"]);

// Pure: everything the order brought in, less what it cost. Goods revenue
// is what the customer paid for everything but delivery (after
// discounts, including gift wrapping). PayFast fees, gift wrap materials
// and referral commissions are not included.
export function computeOrderProfit(input: {
  total: number;
  deliveryFee: number;
  deliveryMethod: string;
  items: ProfitItemInput[];
  courierActual: number | null;
  courierEstimated: number | null;
  packagingCost: number | null;
}): OrderProfit {
  const goodsRevenue = round2(input.total - input.deliveryFee);
  const itemCostsKnown = input.items.every((i) => i.unitCost !== null);
  const costOfGoods = itemCostsKnown ? round2(input.items.reduce((sum, i) => sum + i.quantity * (i.unitCost as number), 0)) : null;
  const isCourier = COURIER_METHODS.has(input.deliveryMethod);
  const courierCost = isCourier ? (input.courierActual ?? input.courierEstimated) : 0;
  const courierCostKind = !isCourier ? null : input.courierActual !== null ? "actual" : input.courierEstimated !== null ? "estimate" : null;
  const packaging = isCourier ? input.packagingCost : null;
  const deliveryResult = courierCost === null ? null : round2(input.deliveryFee - courierCost - (packaging ?? 0));
  const costsComplete = costOfGoods !== null && courierCost !== null;
  const profit = costsComplete ? round2(input.total - (costOfGoods as number) - (courierCost as number) - (packaging ?? 0)) : null;
  return {
    goodsRevenue,
    costOfGoods,
    deliveryCharged: input.deliveryFee,
    courierCost: isCourier ? courierCost : null,
    courierCostKind,
    packagingCost: packaging,
    deliveryResult: isCourier ? deliveryResult : null,
    profit,
    costsComplete,
    usesCurrentCosts: input.items.some((i) => i.costSource === "current" || i.costSource === "parts"),
  };
}

// --- The confirmed order rule (Milestone 208) -----------------------------------------

// The one definition of a real sale, shared by Profit, Courier costs and
// Analytics: paid, not an internal test, not cancelled or refunded. An
// unpaid payment attempt is never a sale.
export const CONFIRMED_ORDER_WHERE: Prisma.OrderWhereInput = {
  paymentStatus: PaymentStatus.PAID,
  isTestOrder: false,
  status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
};

// Milestone 208: months start at midnight South African time.
export function parseReportPeriod(raw: unknown, now: Date = new Date()): { period: string; start: Date | null; end: Date | null } {
  if (raw === "all") return { period: "all", start: null, end: null };
  const period = parseMonth(raw, now);
  const { start, end } = monthSpan(period);
  return { period, start, end };
}

// --- Courier cost of one order (shared with Courier costs) ---------------------------

export interface CourierCostSources {
  deliveryMethod: string;
  shipping: { courierCost: Prisma.Decimal | null; courierEstimatedCost: Prisma.Decimal | null; courierQuoteOptions: unknown; packagingCost: Prisma.Decimal | null } | null;
  courierShipmentParts: { status: string; courierCost: Prisma.Decimal | null; quotedCost: Prisma.Decimal | null }[];
}

export const COURIER_COST_SELECT = {
  deliveryMethod: true,
  shipping: { select: { courierCost: true, courierEstimatedCost: true, courierQuoteOptions: true, packagingCost: true } },
  courierShipmentParts: { select: { status: true, courierCost: true, quotedCost: true } },
} satisfies Prisma.OrderSelect;

// Actual cost from the booking (one parcel, or every booked parcel of a
// multi-parcel shipment), else the estimate saved before booking.
export function resolveCourierCosts(order: CourierCostSources): { actual: number | null; estimated: number | null; packaging: number | null } {
  const parts = order.courierShipmentParts;
  const bookedParts = parts.filter((p) => p.status === "BOOKED" && p.courierCost !== null);
  const partsActual = bookedParts.length ? round2(bookedParts.reduce((sum, p) => sum + (p.courierCost as Prisma.Decimal).toNumber(), 0)) : null;
  const partsQuoted = parts.length && parts.every((p) => p.quotedCost !== null) ? round2(parts.reduce((sum, p) => sum + (p.quotedCost as Prisma.Decimal).toNumber(), 0)) : null;
  return {
    actual: dec(order.shipping?.courierCost) ?? partsActual,
    estimated: dec(order.shipping?.courierEstimatedCost) ?? partsQuoted ?? estimateFromSavedQuote(order.shipping?.courierQuoteOptions, estimateCodesFor(order.deliveryMethod)),
    packaging: dec(order.shipping?.packagingCost),
  };
}

// --- Per-order profit rows (the single source for every margin figure) ---------------

export interface ProfitItemRow {
  productId: string | null;
  productSlug: string;
  label: string;
  productName: string;
  quantity: number;
  lineTotal: number;
  unitCost: number | null;
  costSource: ItemCostSource;
}

export interface ProfitReportRow {
  orderNumber: string;
  createdAt: Date;
  deliveryMethod: string;
  paymentMethod: string;
  total: number;
  discountTotal: number;
  customerEmail: string;
  itemCount: number;
  missingCostItems: string[];
  items: ProfitItemRow[];
  courierActual: number | null;
  courierEstimated: number | null;
  profit: OrderProfit;
}

export interface ProfitReportProductRow {
  key: string;
  label: string;
  unitsSold: number;
  revenue: number;
  costOfGoods: number | null;
}

export async function loadProfitRows(where: Prisma.OrderWhereInput): Promise<ProfitReportRow[]> {
  const orders = await prisma.order.findMany({
    where: { AND: [CONFIRMED_ORDER_WHERE, where] },
    orderBy: { createdAt: "asc" },
    select: {
      orderNumber: true,
      createdAt: true,
      paymentMethod: true,
      total: true,
      deliveryFee: true,
      discountTotal: true,
      customerEmail: true,
      ...COURIER_COST_SELECT,
      items: {
        select: {
          productId: true,
          productSlug: true,
          variantId: true,
          productName: true,
          variantLabel: true,
          quantity: true,
          lineTotal: true,
          unitCostPrice: true,
        },
      },
    },
  });

  // Today's costs, for lines bought before costs were recorded.
  const productIds = [...new Set(orders.flatMap((o) => o.items.map((i) => i.productId).filter((id): id is string => Boolean(id))))];
  const variantIds = [...new Set(orders.flatMap((o) => o.items.map((i) => i.variantId).filter((id): id is string => Boolean(id))))];
  const [products, variants] = await Promise.all([
    productIds.length
      ? prisma.product.findMany({
          where: { id: { in: productIds } },
          select: {
            id: true,
            costPrice: true,
            bundleComponents: { select: { quantity: true, componentProduct: { select: { costPrice: true } }, componentVariant: { select: { costPrice: true } } } },
          },
        })
      : Promise.resolve([]),
    variantIds.length ? prisma.productVariant.findMany({ where: { id: { in: variantIds } }, select: { id: true, costPrice: true } }) : Promise.resolve([]),
  ]);
  const productById = new Map(products.map((p) => [p.id, p]));
  const variantById = new Map(variants.map((v) => [v.id, v]));

  function currentCost(productId: string | null, variantId: string | null): { unitCost: number | null; costSource: ItemCostSource } {
    const product = productId ? productById.get(productId) : undefined;
    const variant = variantId ? variantById.get(variantId) : undefined;
    const direct = dec(variant?.costPrice) ?? dec(product?.costPrice);
    if (direct !== null) return { unitCost: direct, costSource: "current" };
    if (product && product.bundleComponents.length) {
      const parts = bundlePartsCost(product.bundleComponents.map((c) => ({ quantity: c.quantity, unitCost: partUnitCost(c.componentProduct, c.componentVariant) })));
      if (parts !== null) return { unitCost: parts, costSource: "parts" };
    }
    return { unitCost: null, costSource: "unknown" };
  }

  return orders.map((order) => {
    const items: ProfitItemRow[] = order.items.map((item) => {
      const recorded = dec(item.unitCostPrice);
      const cost = recorded !== null ? { unitCost: recorded, costSource: "recorded" as const } : currentCost(item.productId, item.variantId);
      return {
        productId: item.productId,
        productSlug: item.productSlug,
        productName: item.productName,
        label: item.variantLabel ? `${item.productName} (${item.variantLabel})` : item.productName,
        quantity: item.quantity,
        lineTotal: item.lineTotal.toNumber(),
        ...cost,
      };
    });
    const courier = resolveCourierCosts(order);
    const profit = computeOrderProfit({
      total: order.total.toNumber(),
      deliveryFee: order.deliveryFee.toNumber(),
      deliveryMethod: order.deliveryMethod,
      items,
      courierActual: courier.actual,
      courierEstimated: courier.estimated,
      packagingCost: courier.packaging,
    });
    return {
      orderNumber: order.orderNumber,
      createdAt: order.createdAt,
      deliveryMethod: order.deliveryMethod,
      paymentMethod: order.paymentMethod,
      total: order.total.toNumber(),
      discountTotal: order.discountTotal.toNumber(),
      customerEmail: order.customerEmail,
      itemCount: items.reduce((n, i) => n + i.quantity, 0),
      missingCostItems: [...new Set(items.filter((i) => i.unitCost === null).map((i) => i.label))],
      items,
      courierActual: courier.actual,
      courierEstimated: courier.estimated,
      profit,
    };
  });
}

export interface ProfitTotals {
  orders: number;
  ordersWithCompleteCosts: number;
  revenue: number;
  goodsRevenue: number;
  deliveryCharged: number;
  costOfGoodsKnown: number;
  courierCostKnown: number;
  packagingCostKnown: number;
  profitOfCompleteOrders: number;
  revenueOfCompleteOrders: number;
}

export interface DeliveryTotals {
  courierOrders: number;
  freeDeliveryOrders: number;
  deliveryCharged: number;
  courierCostKnown: number;
  ordersWithCourierCost: number;
  ordersWithoutCourierCost: number;
  deliveryResultKnown: number;
  ordersCostingMoreThanCharged: number;
}

const sum = (values: (number | null)[]) => round2(values.reduce<number>((acc, v) => acc + (v ?? 0), 0));

export function summariseProfit(rows: ProfitReportRow[]): { totals: ProfitTotals; delivery: DeliveryTotals; products: ProfitReportProductRow[] } {
  const courierRows = rows.filter((r) => COURIER_METHODS.has(r.deliveryMethod));
  const complete = rows.filter((r) => r.profit.costsComplete);
  const productRows = new Map<string, ProfitReportProductRow>();
  for (const row of rows) {
    for (const item of row.items) {
      const key = `${item.productId ?? item.productName}|${item.label}`;
      const p = productRows.get(key) ?? { key, label: item.label, unitsSold: 0, revenue: 0, costOfGoods: 0 as number | null };
      p.unitsSold += item.quantity;
      p.revenue = round2(p.revenue + item.lineTotal);
      p.costOfGoods = p.costOfGoods === null || item.unitCost === null ? null : round2(p.costOfGoods + item.unitCost * item.quantity);
      productRows.set(key, p);
    }
  }
  return {
    totals: {
      orders: rows.length,
      ordersWithCompleteCosts: complete.length,
      revenue: sum(rows.map((r) => r.total)),
      goodsRevenue: sum(rows.map((r) => r.profit.goodsRevenue)),
      deliveryCharged: sum(rows.map((r) => r.profit.deliveryCharged)),
      costOfGoodsKnown: sum(rows.map((r) => r.profit.costOfGoods)),
      courierCostKnown: sum(rows.map((r) => r.profit.courierCost)),
      packagingCostKnown: sum(rows.map((r) => r.profit.packagingCost)),
      profitOfCompleteOrders: sum(complete.map((r) => r.profit.profit)),
      revenueOfCompleteOrders: sum(complete.map((r) => r.total)),
    },
    delivery: {
      courierOrders: courierRows.length,
      freeDeliveryOrders: courierRows.filter((r) => r.profit.deliveryCharged === 0).length,
      deliveryCharged: sum(courierRows.map((r) => r.profit.deliveryCharged)),
      courierCostKnown: sum(courierRows.map((r) => r.profit.courierCost)),
      ordersWithCourierCost: courierRows.filter((r) => r.profit.courierCost !== null).length,
      ordersWithoutCourierCost: courierRows.filter((r) => r.profit.courierCost === null).length,
      deliveryResultKnown: sum(courierRows.map((r) => r.profit.deliveryResult)),
      ordersCostingMoreThanCharged: courierRows.filter((r) => r.profit.deliveryResult !== null && r.profit.deliveryResult < 0).length,
    },
    products: [...productRows.values()].sort((a, b) => b.revenue - a.revenue),
  };
}

export interface ProfitReport {
  period: string;
  rows: ProfitReportRow[];
  products: ProfitReportProductRow[];
  totals: ProfitTotals;
  delivery: DeliveryTotals;
}

export async function getProfitReport(rawPeriod: unknown): Promise<ProfitReport> {
  const { period, start, end } = parseReportPeriod(rawPeriod);
  const rows = await loadProfitRows(start && end ? { createdAt: { gte: start, lt: end } } : {});
  const summary = summariseProfit(rows);
  // The Profit page lists orders; customer emails are not needed there.
  return { period, rows: rows.map((r) => ({ ...r, customerEmail: "" })), ...summary };
}
