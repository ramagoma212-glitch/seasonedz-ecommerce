// Milestone 209 phase 2: what ChatGPT can READ. Every function returns an
// explicit, minimal set of fields, and the route then passes the result
// through scrubForAgent() as a second safety net.
//
// Orders: only references, dates, products, quantities, totals, payment
// status and delivery status. Never names, email addresses, phone
// numbers, addresses, gift messages or tracking links.
import { CampaignBriefStatus, CampaignGoal, CampaignPlatform, FulfilmentStatus, OrderStatus, PaymentStatus, Prisma, ProductStatus } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { getProductForAdmin, listProductsForAdmin } from "../adminProduct.service.js";
import { getCheckout, getDelivery, getMarketing, getOverview, getProducts, getSales, getWeeklySummary, getAnalyticsStatus, rangeFromQuery } from "../analytics.service.js";
import { sastMidnight, addDays } from "../analyticsPeriod.js";
import { getProfitReport, listProductCosts } from "../profitability.service.js";
import { getCampaignBriefForAdmin, listCampaignBriefsForAdmin } from "../campaignBrief.service.js";
import { listAudiencesForAdmin } from "../audience.service.js";
import { listContentPillarsForAdmin } from "../contentPillar.service.js";
import { AgentAccessError } from "./agentErrors.js";
import { activationGaps, loadProduct, variantLabel } from "./agentActions.js";
import type { AgentScope } from "./agentScopes.js";

const SHOP_URL = "https://www.seasonedzgroup.co.za";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dec = (d: Prisma.Decimal | null | undefined) => (d ? d.toNumber() : null);

function pageOf(query: Record<string, unknown>, maxLimit = 100, defaultLimit = 50) {
  const page = Math.max(1, Math.min(1000, Number.parseInt(String(query.page ?? "1"), 10) || 1));
  const limit = Math.max(1, Math.min(maxLimit, Number.parseInt(String(query.limit ?? defaultLimit), 10) || defaultLimit));
  return { page, limit };
}

function enumOf<T extends string>(raw: unknown, values: readonly T[], label: string): T | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string" || !(values as readonly string[]).includes(raw)) throw new AgentAccessError(`${label} must be one of: ${values.join(", ")}.`);
  return raw as T;
}

// --- Catalogue -----------------------------------------------------------------------

export async function agentListProducts(query: Record<string, unknown>) {
  const { page, limit } = pageOf(query);
  const status = enumOf(query.status, Object.values(ProductStatus), "status");
  const search = typeof query.search === "string" && query.search.trim() ? query.search.trim().slice(0, 100) : undefined;
  const categoryId = typeof query.categoryId === "string" && query.categoryId.trim() ? query.categoryId.trim() : undefined;
  const result = await listProductsForAdmin({ page, limit, status, search, categoryId });
  return {
    products: result.products.map((p) => ({
      id: p.id,
      name: p.name,
      slug: p.slug,
      sku: p.sku,
      status: p.status,
      productType: p.productType,
      price: p.price,
      oldPrice: p.oldPrice,
      stockQuantity: p.stockQuantity,
      lowStockThreshold: p.lowStockThreshold,
      category: p.category.name,
      categoryId: p.category.id,
      hasVariants: p.hasVariants,
      isFeatured: p.isFeatured,
      isBestSeller: p.isBestSeller,
      isNewArrival: p.isNewArrival,
      updatedAt: p.updatedAt,
    })),
    total: result.total,
    page: result.page,
    totalPages: result.totalPages,
  };
}

export async function agentGetProduct(ref: unknown, scopes: AgentScope[]) {
  const loaded = await loadProduct(ref);
  const detail = await getProductForAdmin(loaded.id);
  if (!detail) throw new AgentAccessError("Product not found.", 404);
  const showCost = scopes.includes("reports:read") || scopes.includes("pricing:request");
  const gaps = activationGaps(loaded);
  const variantCost = new Map(loaded.variants.map((v) => [v.id, dec(v.costPrice)]));
  return {
    id: detail.id,
    name: detail.name,
    slug: detail.slug,
    sku: detail.sku,
    status: detail.status,
    productType: detail.productType,
    shopUrl: `${SHOP_URL}/product/${detail.slug}`,
    category: { id: detail.category.id, name: detail.category.name, slug: detail.category.slug, isActive: loaded.category.isActive },
    shortDescription: detail.shortDescription,
    description: detail.description,
    features: detail.features,
    ageRange: detail.ageRange,
    discountLabel: detail.discountLabel,
    isFeatured: detail.isFeatured,
    isBestSeller: detail.isBestSeller,
    isNewArrival: detail.isNewArrival,
    price: detail.price,
    oldPrice: detail.oldPrice,
    ...(showCost ? { costPrice: dec(loaded.costPrice) } : {}),
    stockQuantity: detail.stockQuantity,
    lowStockThreshold: detail.lowStockThreshold,
    images: detail.images.map((i) => ({ id: i.id, url: i.url, altText: i.altText, isPrimary: i.isPrimary })),
    hasVariants: detail.hasVariants,
    variantOptions: detail.variantOptions,
    variants: detail.variants.map((v) => ({
      id: v.id,
      label: variantLabel(v.optionValues as unknown as Prisma.JsonValue),
      optionValues: v.optionValues,
      sku: v.sku,
      price: v.price,
      ...(showCost ? { costPrice: variantCost.get(v.id) ?? null } : {}),
      stockQuantity: v.stockQuantity,
      isActive: v.isActive,
    })),
    measurements: {
      weightGrams: loaded.shippingWeightGrams,
      lengthCm: dec(loaded.shippingLengthCm),
      widthCm: dec(loaded.shippingWidthCm),
      heightCm: dec(loaded.shippingHeightCm),
      lighterThanScaleCanMeasure: loaded.shippingWeightBelowScaleResolution,
    },
    bundle: loaded.bundleComponents.length
      ? loaded.bundleComponents.map((c) => ({ productId: c.componentProductId, variantId: c.componentVariantId, name: c.componentProduct.name, option: c.componentVariant ? variantLabel(c.componentVariant.optionValues) : null, quantity: c.quantity }))
      : null,
    readyToActivate: gaps.length === 0,
    activationGaps: gaps,
    updatedAt: detail.updatedAt,
  };
}

export async function agentListCategories() {
  const [categories, counts] = await Promise.all([
    prisma.category.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, slug: true, description: true, isActive: true, sortOrder: true } }),
    prisma.product.groupBy({ by: ["categoryId", "status"], _count: { _all: true } }),
  ]);
  return categories.map((c) => {
    const byStatus = Object.fromEntries(counts.filter((r) => r.categoryId === c.id).map((r) => [r.status, r._count._all]));
    return { ...c, shopUrl: `${SHOP_URL}/shop?category=${c.slug}`, products: byStatus };
  });
}

// --- Orders (no customer contact details) -----------------------------------------------

const ORDER_SELECT = {
  orderNumber: true,
  createdAt: true,
  status: true,
  paymentStatus: true,
  paymentMethod: true,
  fulfilmentStatus: true,
  deliveryMethod: true,
  isTestOrder: true,
  containsPreorder: true,
  subtotal: true,
  giftWrapTotal: true,
  deliveryFee: true,
  discountTotal: true,
  total: true,
  items: { orderBy: { createdAt: "asc" }, select: { productName: true, productSlug: true, sku: true, variantLabel: true, productType: true, quantity: true, unitPrice: true, lineTotal: true, isGiftWrapped: true } },
  payment: { select: { status: true, method: true, amount: true, paidAt: true } },
  shipping: { select: { status: true, courierName: true, shippedAt: true, deliveredAt: true, lastCourierStatus: true, lastCourierStatusAt: true } },
} satisfies Prisma.OrderSelect;

type AgentOrderRow = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

function orderView(o: AgentOrderRow) {
  return {
    orderNumber: o.orderNumber,
    placedAt: o.createdAt,
    status: o.status,
    paymentStatus: o.paymentStatus,
    paymentMethod: o.paymentMethod,
    paidAt: o.payment?.paidAt ?? null,
    deliveryMethod: o.deliveryMethod,
    deliveryStatus: o.shipping?.status ?? o.fulfilmentStatus,
    courier: o.shipping ? { name: o.shipping.courierName, latestStatus: o.shipping.lastCourierStatus, latestStatusAt: o.shipping.lastCourierStatusAt, shippedAt: o.shipping.shippedAt, deliveredAt: o.shipping.deliveredAt } : null,
    isTestOrder: o.isTestOrder,
    containsPreorder: o.containsPreorder,
    items: o.items.map((i) => ({ product: i.productName, productSlug: i.productSlug, option: i.variantLabel, sku: i.sku, type: i.productType, quantity: i.quantity, unitPrice: i.unitPrice.toNumber(), lineTotal: i.lineTotal.toNumber(), giftWrapped: i.isGiftWrapped })),
    totals: { products: o.subtotal.toNumber(), giftWrap: o.giftWrapTotal.toNumber(), delivery: o.deliveryFee.toNumber(), discount: o.discountTotal.toNumber(), total: o.total.toNumber() },
  };
}

export async function agentListOrders(query: Record<string, unknown>) {
  const { page, limit } = pageOf(query);
  const and: Prisma.OrderWhereInput[] = [];
  if (query.includeTestOrders !== "true") and.push({ isTestOrder: false });
  const paymentStatus = enumOf(query.paymentStatus, Object.values(PaymentStatus), "paymentStatus");
  if (paymentStatus) and.push({ paymentStatus });
  const status = enumOf(query.status, Object.values(OrderStatus), "status");
  if (status) and.push({ status });
  const fulfilmentStatus = enumOf(query.deliveryStatus, Object.values(FulfilmentStatus), "deliveryStatus");
  if (fulfilmentStatus) and.push({ fulfilmentStatus });
  for (const [field, op] of [["from", "gte"], ["to", "lt"]] as const) {
    const raw = query[field];
    if (raw === undefined || raw === "") continue;
    if (typeof raw !== "string" || !DATE_RE.test(raw)) throw new AgentAccessError(`${field} must be a date as YYYY-MM-DD (South African time).`);
    const instant = sastMidnight(field === "to" ? addDays(raw, 1) : raw);
    and.push({ createdAt: { [op]: instant } });
  }
  const where: Prisma.OrderWhereInput = and.length ? { AND: and } : {};
  const [total, rows] = await Promise.all([prisma.order.count({ where }), prisma.order.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * limit, take: limit, select: ORDER_SELECT })]);
  return { orders: rows.map(orderView), total, page, totalPages: Math.max(1, Math.ceil(total / limit)), note: "Customer names, contact details and addresses are never shared with ChatGPT." };
}

export async function agentGetOrder(orderNumber: string) {
  const ref = orderNumber.trim();
  if (!ref || ref.length > 60) throw new AgentAccessError("orderNumber is required.");
  const order = await prisma.order.findUnique({ where: { orderNumber: ref }, select: ORDER_SELECT });
  if (!order) throw new AgentAccessError(`Order not found: ${ref}.`, 404);
  return orderView(order);
}

// --- Reports ----------------------------------------------------------------------------

type ReportFn = (query: Record<string, unknown>) => Promise<unknown>;

export const ANALYTICS_PERIODS = ["today", "yesterday", "last_7_days", "last_30_days", "this_month", "previous_month", "custom"] as const;

// The Admin pages quietly fall back to the last 30 days for an unknown
// period; for ChatGPT an unknown period is an error, so it can never
// report on a different period than the one it asked for.
function analyticsQuery(q: Record<string, unknown>): Record<string, unknown> {
  const period = q.period === undefined || q.period === "" ? (q.from || q.to ? "custom" : "last_30_days") : q.period;
  if (typeof period !== "string" || !(ANALYTICS_PERIODS as readonly string[]).includes(period)) {
    throw new AgentAccessError(`period must be one of: ${ANALYTICS_PERIODS.join(", ")} (custom needs from and to as YYYY-MM-DD).`);
  }
  return { ...q, period };
}

function profitPeriod(q: Record<string, unknown>): string | undefined {
  const period = q.period;
  if (period === undefined || period === "") return undefined; // this month
  if (period === "all" || (typeof period === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(period))) return period;
  throw new AgentAccessError("For the profit report, period is a month as YYYY-MM, or all.");
}

export const AGENT_REPORTS: Record<string, { description: string; run: ReportFn }> = {
  overview: { description: `Revenue, orders, profit, customers and website traffic for a period (${ANALYTICS_PERIODS.join(", ")}), compared with the period before.`, run: (q) => getOverview(rangeFromQuery(analyticsQuery(q))) },
  sales: { description: "Sales by day, payment method and delivery method.", run: (q) => getSales(rangeFromQuery(analyticsQuery(q))) },
  products: { description: "Units sold, revenue and margin per product.", run: (q) => getProducts(rangeFromQuery(analyticsQuery(q))) },
  marketing: { description: "Orders and revenue by traffic source and campaign, with advertising spend.", run: (q) => getMarketing(rangeFromQuery(analyticsQuery(q))) },
  checkout: { description: "Checkout starts, completions and abandoned checkouts (counts only).", run: (q) => getCheckout(rangeFromQuery(analyticsQuery(q))) },
  delivery: { description: "Delivery methods, fees charged and courier costs.", run: (q) => getDelivery(rangeFromQuery(analyticsQuery(q))) },
  weekly: { description: "Last complete week's summary with recommendations.", run: () => getWeeklySummary() },
  profit: { description: "Profit per order and per product for one month (period YYYY-MM, default this month) or all time (period all).", run: (q) => getProfitReport(profitPeriod(q)) },
  "product-costs": { description: "Cost price and margin of every product and option.", run: () => listProductCosts() },
  "analytics-status": { description: "Whether Google Analytics is connected and when order source tracking began.", run: () => getAnalyticsStatus() },
};

export async function agentRunReport(name: string, query: Record<string, unknown>) {
  const report = AGENT_REPORTS[name];
  if (!report) throw new AgentAccessError(`Unknown report "${name}". Available: ${Object.keys(AGENT_REPORTS).join(", ")}.`, 404);
  return { report: name, data: await report.run(query) };
}

// --- Campaign briefs ----------------------------------------------------------------

export async function agentListCampaigns(query: Record<string, unknown>) {
  const { page, limit } = pageOf(query, 50, 20);
  const status = enumOf(query.status, Object.values(CampaignBriefStatus), "status");
  return listCampaignBriefsForAdmin({ status, page, limit });
}

export async function agentGetCampaign(id: string) {
  const brief = await getCampaignBriefForAdmin(id);
  if (!brief) throw new AgentAccessError(`Campaign brief not found: ${id}.`, 404);
  return brief;
}

export async function agentCampaignOptions() {
  const [audiences, pillars] = await Promise.all([listAudiencesForAdmin(), listContentPillarsForAdmin()]);
  return {
    audiences: audiences.map((a) => ({ id: a.id, name: a.name, isActive: (a as { isActive?: boolean }).isActive ?? true })),
    pillars: pillars.map((p) => ({ id: p.id, name: p.name, isActive: (p as { isActive?: boolean }).isActive ?? true })),
    platforms: Object.values(CampaignPlatform),
    goals: Object.values(CampaignGoal),
    statuses: Object.values(CampaignBriefStatus),
  };
}
