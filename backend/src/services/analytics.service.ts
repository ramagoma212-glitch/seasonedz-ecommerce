import { getSearchConsole } from "./searchConsole.js";
// Milestone 208: business analytics for Admin (ADMIN role only) and the
// read-only reporting endpoints future agents will use.
//
// Sources, never mixed silently:
//   - The production database is the only source for orders, money,
//     costs, checkout and delivery. A sale is CONFIRMED_ORDER_WHERE (paid,
//     not a test, not cancelled or refunded). Margin and contribution come
//     only from the Profit calculation (loadProfitRows/summariseProfit).
//   - GA4 (optional) supplies visitors, sessions, product views, add to
//     cart and traffic sources, for visitors who accepted analytics only.
// Every figure carries a quality label: measured, estimated (partial
// coverage, for example consent-limited), incomplete (some inputs missing)
// or unavailable (shown as "Not available", never as zero).
// Aggregates only: no customer names, emails or phone numbers are returned.

import { CheckoutState, DeliveryMethod, FulfilmentStatus, OrderStatus, PaymentAttemptStatus, PaymentExceptionStatus, PaymentMethod, PaymentStatus, ProductStatus } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { CONFIRMED_ORDER_WHERE, loadProfitRows, summariseProfit, type ProfitReportRow } from "./profitability.service.js";
import { datesIn, lastCompleteWeek, resolveReportRange, sastDate, weekBefore, type DateSpan, type ReportRange } from "./analyticsPeriod.js";
import { getGa4Snapshot, describeGa4Connection, type Ga4Snapshot } from "./ga4.service.js";
import { CHANNELS, CHANNEL_LABELS, channelForPlatform, type Channel } from "./attribution.js";
import { AD_PLATFORM_LABELS, listMarketingSpend, type AdPlatform, type MarketingSpendView } from "./marketingSpend.service.js";

// The day order source tracking went live. Advertising return is only
// calculated for spend on or after it.
export const ATTRIBUTION_TRACKING_START = "2026-12-14";

export type Quality = "measured" | "estimated" | "incomplete" | "unavailable";
export type Unit = "count" | "rand" | "percent";

export interface Metric {
  value: number | null;
  previous: number | null;
  unit: Unit;
  quality: Quality;
  source: "database" | "ga4" | "database+ga4";
  note: string | null;
}

const round2 = (v: number) => Math.round(v * 100) / 100;
const pct = (part: number, whole: number) => (whole > 0 ? round2((part / whole) * 100) : null);
const sumOf = <T>(rows: T[], pick: (row: T) => number) => round2(rows.reduce((acc, r) => acc + pick(r), 0));
const COURIER = new Set(["COURIER_DOOR", "COURIER_LOCKER"]);
const DELIVERY_LABELS: Record<string, string> = { COLLECTION: "Collection", COURIER_LOCKER: "Locker", COURIER_DOOR: "Door" };
const PAYMENT_LABELS: Record<string, string> = { PAYFAST: "PayFast", BANK_TRANSFER: "Bank transfer", MANUAL: "No payment needed (R0)", CASH_ON_DELIVERY: "Cash on delivery" };

function metric(value: number | null, previous: number | null, unit: Unit, quality: Quality, source: Metric["source"] = "database", note: string | null = null): Metric {
  return { value: value === null ? null : round2(value), previous: previous === null ? null : round2(previous), unit, quality: value === null ? "unavailable" : quality, source, note };
}

const inSpan = (s: Pick<DateSpan, "start" | "end">) => ({ createdAt: { gte: s.start, lt: s.end } });

export function rangeFromQuery(query: Record<string, unknown>, now: Date = new Date()): ReportRange {
  return resolveReportRange({ period: query.period, from: query.from, to: query.to }, now);
}

function rangeView(range: ReportRange) {
  return { key: range.key, label: range.label, from: range.from, to: range.to, days: range.days, previous: { from: range.previous.from, to: range.previous.to }, timeZone: "Africa/Johannesburg", currency: "ZAR" };
}

async function ga4For(range: ReportRange): Promise<Ga4Snapshot> {
  return getGa4Snapshot({ from: range.from, to: range.to }, { from: range.previous.from, to: range.previous.to });
}

function ga4View(snapshot: Ga4Snapshot) {
  return { status: snapshot.status, reason: snapshot.reason, fetchedAt: snapshot.fetchedAt };
}

// --- Overview --------------------------------------------------------------------------

async function firstConfirmedOrderByEmail(): Promise<Map<string, number>> {
  const all = await prisma.order.findMany({ where: CONFIRMED_ORDER_WHERE, select: { customerEmail: true, createdAt: true } });
  const first = new Map<string, number>();
  for (const o of all) {
    const key = o.customerEmail.trim().toLowerCase();
    const t = o.createdAt.getTime();
    if (!first.has(key) || t < first.get(key)!) first.set(key, t);
  }
  return first;
}

function customerSplit(rows: ProfitReportRow[], first: Map<string, number>) {
  const seen = new Set<string>();
  let newCustomers = 0;
  let returningCustomers = 0;
  for (const row of rows) {
    const key = row.customerEmail.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (first.get(key) === row.createdAt.getTime()) newCustomers += 1;
    else returningCustomers += 1;
  }
  return { newCustomers, returningCustomers };
}

async function refundsIn(s: DateSpan) {
  const rows = await prisma.order.findMany({
    where: { ...inSpan(s), isTestOrder: false, OR: [{ status: OrderStatus.REFUNDED }, { paymentStatus: PaymentStatus.REFUNDED }] },
    select: { total: true },
  });
  return { count: rows.length, value: sumOf(rows, (r) => r.total.toNumber()) };
}

function periodFigures(rows: ProfitReportRow[]) {
  const s = summariseProfit(rows);
  const paidRows = rows.filter((r) => r.total > 0);
  const courierRows = rows.filter((r) => COURIER.has(r.deliveryMethod));
  return {
    summary: s,
    orders: rows.length,
    zeroTotalOrders: rows.length - paidRows.length,
    revenue: s.totals.revenue,
    productRevenue: s.totals.goodsRevenue,
    deliveryRevenue: s.totals.deliveryCharged,
    discounts: sumOf(rows, (r) => r.discountTotal),
    costOfGoods: s.totals.costOfGoodsKnown,
    costOfGoodsComplete: rows.every((r) => r.profit.costOfGoods !== null),
    courierCost: s.totals.courierCostKnown,
    courierComplete: courierRows.every((r) => r.profit.courierCost !== null),
    courierUsesEstimates: courierRows.some((r) => r.profit.courierCostKind === "estimate"),
    packagingCost: s.totals.packagingCostKnown,
    contribution: s.totals.ordersWithCompleteCosts ? s.totals.profitOfCompleteOrders : null,
    margin: s.totals.ordersWithCompleteCosts ? pct(s.totals.profitOfCompleteOrders, s.totals.revenueOfCompleteOrders) : null,
    averageOrderValue: paidRows.length ? round2(sumOf(paidRows, (r) => r.total) / paidRows.length) : null,
  };
}

export async function getOverview(range: ReportRange) {
  const [rows, prevRows, first, refunds, prevRefunds, ga4, searchConsole] = await Promise.all([
    loadProfitRows(inSpan(range)),
    loadProfitRows(inSpan(range.previous)),
    firstConfirmedOrderByEmail(),
    refundsIn(range),
    refundsIn(range.previous),
    ga4For(range),
    getSearchConsole(range.from, range.to),
  ]);
  const cur = periodFigures(rows);
  const prev = periodFigures(prevRows);
  const customers = customerSplit(rows, first);
  const prevCustomers = customerSplit(prevRows, first);
  const ga4ok = ga4.status === "ok";
  const incompleteCosts = cur.orders - cur.summary.totals.ordersWithCompleteCosts;
  const costNote = incompleteCosts ? `${incompleteCosts} of ${cur.orders} orders are missing a product or courier cost, so they are left out.` : null;
  const consentNote = "Google Analytics only counts visitors who accepted analytics cookies.";

  return {
    range: rangeView(range),
    searchConsole,
    ga4: ga4View(ga4),
    metrics: {
      visitors: metric(ga4ok ? ga4.totals!.users : null, ga4ok ? ga4.previousTotals!.users : null, "count", "estimated", "ga4", ga4ok ? consentNote : ga4.reason),
      sessions: metric(ga4ok ? ga4.totals!.sessions : null, ga4ok ? ga4.previousTotals!.sessions : null, "count", "estimated", "ga4", ga4ok ? consentNote : ga4.reason),
      confirmedOrders: metric(cur.orders, prev.orders, "count", "measured", "database", cur.zeroTotalOrders ? `Includes ${cur.zeroTotalOrders} order(s) that discounts brought to R0.` : null),
      revenue: metric(cur.revenue, prev.revenue, "rand", "measured"),
      productRevenue: metric(cur.productRevenue, prev.productRevenue, "rand", "measured"),
      deliveryRevenue: metric(cur.deliveryRevenue, prev.deliveryRevenue, "rand", "measured"),
      discounts: metric(cur.discounts, prev.discounts, "rand", "measured"),
      refunds: metric(refunds.value, prevRefunds.value, "rand", "measured", "database", `${refunds.count} order(s) placed in this period were later refunded (whole orders only).`),
      costOfGoods: metric(cur.costOfGoods, prev.costOfGoods, "rand", cur.costOfGoodsComplete ? "measured" : "incomplete", "database", cur.costOfGoodsComplete ? null : "Some products have no cost price yet."),
      courierCost: metric(cur.courierCost, prev.courierCost, "rand", !cur.courierComplete ? "incomplete" : cur.courierUsesEstimates ? "estimated" : "measured", "database", !cur.courierComplete ? "Some courier orders have no actual or estimated courier cost." : cur.courierUsesEstimates ? "Includes estimates where the booking cost is not known yet." : null),
      packagingCost: metric(cur.packagingCost, prev.packagingCost, "rand", "measured"),
      contribution: metric(cur.contribution, prev.contribution, "rand", incompleteCosts ? "incomplete" : "measured", "database", cur.contribution === null ? "No order in this period has complete costs yet." : costNote),
      margin: metric(cur.margin, prev.margin, "percent", incompleteCosts ? "incomplete" : "measured", "database", cur.margin === null ? "No order in this period has complete costs yet." : costNote),
      averageOrderValue: metric(cur.averageOrderValue, prev.averageOrderValue, "rand", "measured", "database", cur.zeroTotalOrders ? "R0 orders are left out." : null),
      conversionRate: metric(ga4ok ? pct(cur.orders, ga4.totals!.sessions) : null, ga4ok ? pct(prev.orders, ga4.previousTotals!.sessions) : null, "percent", "estimated", "database+ga4", ga4ok ? `Confirmed orders per GA4 session. ${consentNote}` : ga4.reason),
      newCustomers: metric(customers.newCustomers, prevCustomers.newCustomers, "count", "measured", "database", "First confirmed order ever for that email address."),
      returningCustomers: metric(customers.returningCustomers, prevCustomers.returningCustomers, "count", "measured"),
    },
    costCoverage: {
      orders: cur.orders,
      ordersWithCompleteCosts: cur.summary.totals.ordersWithCompleteCosts,
      productsMissingCost: [...new Set(rows.flatMap((r) => r.missingCostItems))],
    },
    contributionDefinition: "Order contribution: what customers paid, less cost of goods, courier and packaging. It is not net business profit: PayFast fees, referral commissions, advertising and overheads are not included.",
  };
}

// --- Sales -----------------------------------------------------------------------------

export async function getSales(range: ReportRange) {
  const rows = await loadProfitRows(inSpan(range));
  const numbers = rows.map((r) => r.orderNumber);
  const extras = numbers.length
    ? await prisma.order.findMany({
        where: { orderNumber: { in: numbers } },
        select: { orderNumber: true, couponRedemption: { select: { discountAmountSnapshot: true } }, preorderDiscountRedemption: { select: { discountAmountSnapshot: true, status: true } }, affiliateCommission: { select: { discountAmount: true } } },
      })
    : [];
  const coupon = sumOf(extras, (e) => e.couponRedemption?.discountAmountSnapshot.toNumber() ?? 0);
  const preorder = sumOf(extras, (e) => (e.preorderDiscountRedemption && e.preorderDiscountRedemption.status !== "RELEASED" ? e.preorderDiscountRedemption.discountAmountSnapshot.toNumber() : 0));
  const referral = sumOf(extras, (e) => e.affiliateCommission?.discountAmount.toNumber() ?? 0);
  const total = sumOf(rows, (r) => r.discountTotal);

  const byDay = new Map(datesIn(range).map((d) => [d, { date: d, orders: 0, revenue: 0 }]));
  for (const r of rows) {
    const day = byDay.get(sastDate(r.createdAt));
    if (day) {
      day.orders += 1;
      day.revenue = round2(day.revenue + r.total);
    }
  }
  const group = (key: (r: ProfitReportRow) => string, labels: Record<string, string>) => {
    const map = new Map<string, { key: string; label: string; orders: number; revenue: number; deliveryCharged: number }>();
    for (const r of rows) {
      const k = key(r);
      const g = map.get(k) ?? { key: k, label: labels[k] ?? k, orders: 0, revenue: 0, deliveryCharged: 0 };
      g.orders += 1;
      g.revenue = round2(g.revenue + r.total);
      g.deliveryCharged = round2(g.deliveryCharged + r.profit.deliveryCharged);
      map.set(k, g);
    }
    return [...map.values()].sort((a, b) => b.revenue - a.revenue);
  };
  const refunded = await prisma.order.findMany({
    where: { ...inSpan(range), isTestOrder: false, OR: [{ status: OrderStatus.REFUNDED }, { paymentStatus: PaymentStatus.REFUNDED }] },
    select: { orderNumber: true, createdAt: true, total: true },
    orderBy: { createdAt: "asc" },
  });

  return {
    range: rangeView(range),
    daily: [...byDay.values()],
    byDeliveryMethod: group((r) => r.deliveryMethod, DELIVERY_LABELS),
    byPaymentMethod: group((r) => r.paymentMethod, PAYMENT_LABELS),
    discounts: { total, coupon, referral, preorder, other: round2(Math.max(0, total - coupon - referral - preorder)) },
    refunds: refunded.map((r) => ({ orderNumber: r.orderNumber, date: sastDate(r.createdAt), total: r.total.toNumber() })),
    orders: rows.map((r) => ({ orderNumber: r.orderNumber, date: sastDate(r.createdAt), deliveryMethod: DELIVERY_LABELS[r.deliveryMethod] ?? r.deliveryMethod, paymentMethod: PAYMENT_LABELS[r.paymentMethod] ?? r.paymentMethod, items: r.itemCount, discount: r.discountTotal, total: r.total })),
  };
}

// --- Products --------------------------------------------------------------------------

export async function getProducts(range: ReportRange) {
  const [rows, catalogue, ga4] = await Promise.all([
    loadProfitRows(inSpan(range)),
    prisma.product.findMany({
      where: { status: { not: ProductStatus.DRAFT } },
      select: { id: true, name: true, slug: true, status: true, costPrice: true, variants: { select: { costPrice: true } }, _count: { select: { bundleComponents: true } } },
      orderBy: { name: "asc" },
    }),
    ga4For(range),
  ]);
  const ga4ok = ga4.status === "ok";
  const views = new Map(ga4.items.map((i) => [i.itemId, i]));

  const sales = new Map<string, { units: number; revenue: number; cost: number | null; orders: Set<string> }>();
  for (const r of rows) {
    for (const item of r.items) {
      const s = sales.get(item.productSlug) ?? { units: 0, revenue: 0, cost: 0 as number | null, orders: new Set<string>() };
      s.units += item.quantity;
      s.revenue = round2(s.revenue + item.lineTotal);
      s.cost = s.cost === null || item.unitCost === null ? null : round2(s.cost + item.unitCost * item.quantity);
      s.orders.add(r.orderNumber);
      sales.set(item.productSlug, s);
    }
  }

  const products = catalogue.map((p) => {
    const s = sales.get(p.slug);
    const g = views.get(p.slug);
    const hasOwnCost = p.costPrice !== null || (p.variants.length > 0 && p.variants.every((v) => v.costPrice !== null));
    const contribution = s && s.cost !== null ? round2(s.revenue - s.cost) : null;
    return {
      slug: p.slug,
      name: p.name,
      status: p.status,
      isBundle: p._count.bundleComponents > 0,
      views: ga4ok ? (g?.views ?? 0) : null,
      addsToCart: ga4ok ? (g?.addsToCart ?? 0) : null,
      addToCartRate: ga4ok && g ? pct(g.addsToCart, g.views) : null,
      orders: s ? s.orders.size : 0,
      unitsSold: s?.units ?? 0,
      revenue: s?.revenue ?? 0,
      costOfGoods: s ? s.cost : null,
      contribution,
      margin: contribution !== null && s && s.revenue > 0 ? pct(contribution, s.revenue) : null,
      conversionRate: ga4ok && g && g.views > 0 ? pct(s?.orders.size ?? 0, g.views) : null,
      costMissing: !hasOwnCost && !(s && s.cost !== null),
    };
  });
  // Sold lines whose product is no longer listed (archived or deleted).
  for (const [slug, s] of sales) {
    if (products.some((p) => p.slug === slug)) continue;
    products.push({ slug, name: rows.flatMap((r) => r.items).find((i) => i.productSlug === slug)?.productName ?? slug, status: ProductStatus.ARCHIVED, isBundle: false, views: null, addsToCart: null, addToCartRate: null, orders: s.orders.size, unitsSold: s.units, revenue: s.revenue, costOfGoods: s.cost, contribution: s.cost === null ? null : round2(s.revenue - s.cost), margin: s.cost === null || s.revenue <= 0 ? null : pct(s.revenue - s.cost, s.revenue), conversionRate: null, costMissing: s.cost === null });
  }

  const active = products.filter((p) => p.status === ProductStatus.ACTIVE);
  const underperforming = active
    .filter((p) => p.unitsSold === 0)
    .map((p) => ({ slug: p.slug, name: p.name, reason: p.views !== null && p.views > 0 ? `${p.views} product views and ${p.addsToCart ?? 0} adds to cart, but no confirmed sale.` : "No confirmed sale in this period." }));

  return {
    range: rangeView(range),
    ga4: ga4View(ga4),
    products: products.sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name)),
    bestSellers: products.filter((p) => p.unitsSold > 0).slice(0, 5).map((p) => ({ slug: p.slug, name: p.name, unitsSold: p.unitsSold, revenue: p.revenue })),
    underperforming,
    productsMissingCost: products.filter((p) => p.costMissing && p.status !== ProductStatus.ARCHIVED).map((p) => p.name),
    notes: [
      "Revenue per product is the line price paid, before order-level discounts (coupons, referral and preorder discounts are recorded per order, not per product).",
      ga4ok ? "Views and adds to cart come from Google Analytics (visitors who accepted analytics only)." : `Views and adds to cart are not available: ${ga4.reason}`,
    ],
  };
}

// --- Marketing -------------------------------------------------------------------------

export async function getMarketing(range: ReportRange) {
  const [rows, ga4, spend] = await Promise.all([loadProfitRows(inSpan(range)), ga4For(range), listMarketingSpend(range)]);
  const numbers = rows.map((r) => r.orderNumber);
  const extras = numbers.length
    ? await prisma.order.findMany({
        where: { orderNumber: { in: numbers } },
        select: { orderNumber: true, total: true, attribution: { select: { channel: true, campaign: true, source: true, medium: true } }, affiliateCommission: { select: { discountAmount: true, commissionAmount: true, status: true } } },
      })
    : [];
  const ga4ok = ga4.status === "ok";

  const channelRows = new Map<Channel, { channel: Channel; label: string; sessions: number | null; users: number | null; orders: number; revenue: number; spend: number }>();
  const ensure = (c: Channel) => {
    const row = channelRows.get(c) ?? { channel: c, label: CHANNEL_LABELS[c], sessions: ga4ok ? 0 : null, users: ga4ok ? 0 : null, orders: 0, revenue: 0, spend: 0 };
    channelRows.set(c, row);
    return row;
  };
  for (const g of ga4.channels) {
    const row = ensure(g.channel);
    row.sessions = (row.sessions ?? 0) + g.sessions;
    row.users = (row.users ?? 0) + g.users;
  }
  let unattributedOrders = 0;
  let unattributedRevenue = 0;
  for (const e of extras) {
    if (!e.attribution) {
      unattributedOrders += 1;
      unattributedRevenue = round2(unattributedRevenue + e.total.toNumber());
      continue;
    }
    const row = ensure((CHANNELS as readonly string[]).includes(e.attribution.channel) ? (e.attribution.channel as Channel) : "OTHER_CAMPAIGN");
    row.orders += 1;
    row.revenue = round2(row.revenue + e.total.toNumber());
  }
  const spendByPlatform = new Map<string, number>();
  for (const s of spend) spendByPlatform.set(s.platform, round2((spendByPlatform.get(s.platform) ?? 0) + s.amount));
  for (const [platform, amount] of spendByPlatform) {
    const c = channelForPlatform(platform);
    if (c) ensure(c).spend = round2(ensure(c).spend + amount);
  }
  const trackingCovered = range.from >= ATTRIBUTION_TRACKING_START;
  const channels = [...channelRows.values()]
    .map((row) => ({
      ...row,
      conversionRate: row.sessions ? pct(row.orders, row.sessions) : null,
      adReturn: row.spend > 0 && trackingCovered ? round2(row.revenue / row.spend) : null,
    }))
    .sort((a, b) => b.revenue - a.revenue || (b.sessions ?? 0) - (a.sessions ?? 0));

  // Campaigns (UTM campaign names).
  const campaigns = new Map<string, { campaign: string; sessions: number | null; orders: number; revenue: number; spend: number }>();
  const ensureCampaign = (name: string) => {
    const row = campaigns.get(name) ?? { campaign: name, sessions: ga4ok ? 0 : null, orders: 0, revenue: 0, spend: 0 };
    campaigns.set(name, row);
    return row;
  };
  for (const g of ga4.channels) if (g.campaign) ensureCampaign(g.campaign).sessions = (ensureCampaign(g.campaign).sessions ?? 0) + g.sessions;
  for (const e of extras) {
    if (!e.attribution?.campaign) continue;
    const row = ensureCampaign(e.attribution.campaign);
    row.orders += 1;
    row.revenue = round2(row.revenue + e.total.toNumber());
  }
  for (const s of spend) if (s.campaign) ensureCampaign(s.campaign).spend = round2(ensureCampaign(s.campaign).spend + s.amount);

  const referred = extras.filter((e) => e.affiliateCommission && e.affiliateCommission.status !== "REVERSED");

  return {
    range: rangeView(range),
    ga4: ga4View(ga4),
    channels,
    campaigns: [...campaigns.values()].map((c) => ({ ...c, conversionRate: c.sessions ? pct(c.orders, c.sessions) : null, adReturn: c.spend > 0 && trackingCovered ? round2(c.revenue / c.spend) : null })).sort((a, b) => b.revenue - a.revenue || (b.sessions ?? 0) - (a.sessions ?? 0)),
    unattributed: { orders: unattributedOrders, revenue: unattributedRevenue, reason: "No source recorded: placed before source tracking began on 14 December 2026, or the visitor did not accept analytics cookies." },
    referralProgramme: { orders: referred.length, revenue: sumOf(referred, (e) => e.total.toNumber()), discounts: sumOf(referred, (e) => e.affiliateCommission!.discountAmount.toNumber()), commissions: sumOf(referred, (e) => e.affiliateCommission!.commissionAmount.toNumber()) },
    spend: { entries: spend, total: sumOf(spend, (s) => s.amount), byPlatform: [...spendByPlatform].map(([platform, amount]) => ({ platform, label: AD_PLATFORM_LABELS[platform as AdPlatform] ?? platform, amount })) },
    notes: [
      "Orders by source are recorded only for visitors who accepted analytics cookies, so they cover some sales, not all.",
      trackingCovered ? "Advertising return is attributed revenue divided by spend entered for the same period. It is an estimate: sales from visitors who declined analytics are not attributed." : "Advertising return is not shown for periods starting before 14 December 2026, when source tracking began.",
      ga4ok ? "Sessions come from Google Analytics." : `Sessions are not available: ${ga4.reason}`,
    ],
  };
}

// --- Checkout --------------------------------------------------------------------------

const HOUR = 60 * 60 * 1000;

export async function getCheckout(range: ReportRange, now: Date = new Date()) {
  const [intents, placed, attempts, legacyPayfast, confirmedRows, expired, openExceptions, unresolved, ga4] = await Promise.all([
    prisma.checkoutIntent.findMany({ where: inSpan(range), select: { email: true, createdAt: true } }),
    prisma.order.findMany({ where: { ...inSpan(range), isTestOrder: false }, select: { deliveryMethod: true, total: true, paymentMethod: true } }),
    prisma.paymentAttempt.findMany({ where: { initiatedAt: { gte: range.start, lt: range.end }, order: { isTestOrder: false } }, select: { status: true } }),
    prisma.order.count({ where: { ...inSpan(range), isTestOrder: false, paymentMethod: PaymentMethod.PAYFAST, checkoutState: null, total: { gt: 0 } } }),
    loadProfitRows(inSpan(range)),
    prisma.order.count({ where: { ...inSpan(range), isTestOrder: false, checkoutState: CheckoutState.EXPIRED } }),
    prisma.paymentException.count({ where: { status: PaymentExceptionStatus.OPEN } }),
    prisma.paymentAttempt.count({ where: { status: PaymentAttemptStatus.INITIATED, order: { isTestOrder: false } } }),
    ga4For(range),
  ]);

  // Checkout started: one per email per South African day.
  const starts = new Map<string, Date>();
  for (const i of intents) {
    const key = `${i.email.trim().toLowerCase()}|${sastDate(i.createdAt)}`;
    if (!starts.has(key) || i.createdAt < starts.get(key)!) starts.set(key, i.createdAt);
  }
  const emails = [...new Set([...starts.keys()].map((k) => k.split("|")[0]!))];
  const laterOrders = emails.length
    ? await prisma.order.findMany({ where: { AND: [CONFIRMED_ORDER_WHERE, { createdAt: { gte: range.start } }] }, select: { customerEmail: true, createdAt: true } })
    : [];
  let converted = 0;
  let recovered = 0;
  let abandoned = 0;
  let inProgress = 0;
  for (const [key, at] of starts) {
    const email = key.split("|")[0]!;
    const next = laterOrders.filter((o) => o.customerEmail.trim().toLowerCase() === email && o.createdAt >= at).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
    const gap = next ? next.createdAt.getTime() - at.getTime() : null;
    if (gap !== null && gap <= 24 * HOUR) converted += 1;
    else if (gap !== null && gap <= 30 * 24 * HOUR) recovered += 1;
    else if (now.getTime() - at.getTime() < 24 * HOUR) inProgress += 1;
    else abandoned += 1;
  }

  const count = (statuses: string[]) => attempts.filter((a) => statuses.includes(a.status)).length;
  const attemptsTotal = attempts.length + legacyPayfast;
  const paidPlaced = placed.filter((o) => Number(o.total) > 0);
  const byMethod = ["COLLECTION", "COURIER_LOCKER", "COURIER_DOOR"].map((m) => {
    const placedCount = paidPlaced.filter((o) => o.deliveryMethod === m).length;
    const confirmed = confirmedRows.filter((r) => r.deliveryMethod === m && r.total > 0).length;
    return { method: m, label: DELIVERY_LABELS[m], ordersPlaced: placedCount, confirmed, conversionRate: pct(confirmed, placedCount) };
  });

  const ga4ok = ga4.status === "ok";
  const steps = [
    { key: "visits", label: "Website visits (sessions)", value: ga4ok ? ga4.totals!.sessions : null, source: "ga4" },
    { key: "product_views", label: "Viewed a product", value: ga4ok ? ga4.eventUsers!.view_item : null, source: "ga4" },
    { key: "add_to_cart", label: "Added to cart", value: ga4ok ? ga4.eventUsers!.add_to_cart : null, source: "ga4" },
    { key: "checkout_started", label: "Started checkout (typed email)", value: starts.size, source: "database" },
    { key: "payment_attempted", label: "Payment attempted", value: attemptsTotal, source: "database" },
    { key: "payment_confirmed", label: "Payment confirmed", value: confirmedRows.filter((r) => r.total > 0).length, source: "database" },
  ].map((step, i, all) => {
    const prev = i > 0 ? all[i - 1]!.value : null;
    const rate = prev !== null && step.value !== null && prev > 0 ? pct(step.value, prev) : null;
    return { ...step, rateFromPrevious: rate, comparable: rate !== null && rate <= 100 };
  });
  const comparable = steps.filter((s) => s.comparable && s.rateFromPrevious !== null);
  const weakest = comparable.length ? comparable.reduce((a, b) => (b.rateFromPrevious! < a.rateFromPrevious! ? b : a)) : null;

  return {
    range: rangeView(range),
    ga4: ga4View(ga4),
    funnel: { steps, biggestDrop: weakest ? { step: weakest.key, label: weakest.label, rateFromPrevious: weakest.rateFromPrevious } : null },
    checkoutStarts: starts.size,
    gaBeginCheckoutVisitors: ga4ok ? ga4.eventUsers!.begin_checkout : null,
    paymentAttempts: { total: attemptsTotal, legacyOrders: legacyPayfast, confirmed: count(["COMPLETE"]), failedOrCancelled: count(["FAILED", "CANCELLED"]), confirmedNotPaid: count(["NOT_PAID_CONFIRMED"]), unresolved: count(["INITIATED"]) },
    confirmedPurchases: confirmedRows.length,
    outcomes: { convertedWithin24h: converted, recoveredLater: recovered, abandoned, stillInProgress: inProgress, expiredProvisionalCheckouts: expired },
    attentionNow: { openPaymentExceptions: openExceptions, unresolvedPaymentAttempts: unresolved },
    byDeliveryMethod: byMethod,
    notes: [
      "Unpaid payment attempts are never counted as sales.",
      "Checkout started counts one per email address per day, from the checkout page once an email is typed.",
      "Recovered means the same email placed a confirmed order 1 to 30 days later. No reminder emails are sent automatically.",
      ga4ok ? "Visits, product views and adds to cart come from Google Analytics (consented visitors only), so they are lower than the real numbers and later steps can exceed them." : `Visits, product views and adds to cart are not available: ${ga4.reason}`,
    ],
  };
}

// --- Delivery and profit ---------------------------------------------------------------

export async function getDelivery(range: ReportRange) {
  const [rows, spend, awaitingBooking] = await Promise.all([
    loadProfitRows(inSpan(range)),
    listMarketingSpend(range),
    prisma.order.count({ where: { AND: [CONFIRMED_ORDER_WHERE, { deliveryMethod: { in: [DeliveryMethod.COURIER_DOOR, DeliveryMethod.COURIER_LOCKER] } }, { OR: [{ shipping: { is: null } }, { shipping: { is: { courierBookedAt: null, status: { notIn: [FulfilmentStatus.SHIPPED, FulfilmentStatus.DELIVERED, FulfilmentStatus.RETURNED] } } } }] }] } }),
  ]);
  const summary = summariseProfit(rows);
  const methods = ["COLLECTION", "COURIER_LOCKER", "COURIER_DOOR"].map((m) => {
    const r = rows.filter((x) => x.deliveryMethod === m);
    const withCost = r.filter((x) => x.profit.courierCost !== null);
    return {
      method: m,
      label: DELIVERY_LABELS[m],
      orders: r.length,
      revenue: sumOf(r, (x) => x.total),
      deliveryCharged: sumOf(r, (x) => x.profit.deliveryCharged),
      courierCost: COURIER.has(m) ? sumOf(withCost, (x) => x.profit.courierCost ?? 0) : null,
      packagingCost: COURIER.has(m) ? sumOf(r, (x) => x.profit.packagingCost ?? 0) : null,
      ordersMissingCourierCost: COURIER.has(m) ? r.length - withCost.length : 0,
      averageCourierCost: COURIER.has(m) && withCost.length ? round2(sumOf(withCost, (x) => x.profit.courierCost ?? 0) / withCost.length) : null,
      deliveryResult: COURIER.has(m) && withCost.length ? sumOf(withCost, (x) => x.profit.deliveryResult ?? 0) : null,
    };
  });
  const courierRows = rows.filter((r) => COURIER.has(r.deliveryMethod));
  const known = courierRows.filter((r) => r.profit.courierCost !== null);
  const freeRows = courierRows.filter((r) => r.profit.deliveryCharged === 0);
  const subsidy = sumOf(known, (r) => Math.max(0, (r.profit.courierCost ?? 0) + (r.profit.packagingCost ?? 0) - r.profit.deliveryCharged));
  const both = courierRows.filter((r) => r.courierActual !== null && r.courierEstimated !== null);
  const adSpend = sumOf(spend, (s) => s.amount);
  const contribution = summary.totals.ordersWithCompleteCosts ? summary.totals.profitOfCompleteOrders : null;

  return {
    range: rangeView(range),
    byDeliveryMethod: methods,
    freeDelivery: { orders: freeRows.length, courierCostKnown: sumOf(freeRows, (r) => r.profit.courierCost ?? 0), ordersMissingCost: freeRows.filter((r) => r.profit.courierCost === null).length },
    deliverySubsidy: { amount: subsidy, ordersCounted: known.length, ordersMissingCost: courierRows.length - known.length },
    estimatedVsActual: {
      orders: both.map((r) => ({ orderNumber: r.orderNumber, estimated: r.courierEstimated, actual: r.courierActual, difference: round2((r.courierActual ?? 0) - (r.courierEstimated ?? 0)) })),
      averageDifference: both.length ? round2(sumOf(both, (r) => (r.courierActual ?? 0) - (r.courierEstimated ?? 0)) / both.length) : null,
    },
    attention: {
      courierOrdersWithoutCost: courierRows.filter((r) => r.profit.courierCost === null).map((r) => r.orderNumber),
      ordersCostingMoreThanCharged: courierRows.filter((r) => r.profit.deliveryResult !== null && r.profit.deliveryResult < 0).map((r) => ({ orderNumber: r.orderNumber, deliveryResult: r.profit.deliveryResult })),
      ordersMissingProductCost: rows.filter((r) => r.missingCostItems.length).map((r) => ({ orderNumber: r.orderNumber, products: r.missingCostItems })),
      paidCourierOrdersNotBookedYet: awaitingBooking,
    },
    profit: {
      ...summary.totals,
      margin: summary.totals.ordersWithCompleteCosts ? pct(summary.totals.profitOfCompleteOrders, summary.totals.revenueOfCompleteOrders) : null,
      contribution,
      advertisingSpendEntered: adSpend,
      contributionAfterAdvertising: contribution === null ? null : round2(contribution - adSpend),
    },
    contributionDefinition: "Order contribution is what customers paid less cost of goods, courier and packaging, for orders with complete costs. It is not net business profit: PayFast fees, referral commissions and overheads are not recorded per order.",
  };
}

// --- Weekly summary (rules-based) ------------------------------------------------------

interface Recommendation {
  area: string;
  title: string;
  evidence: string;
  action: string;
}

const money = (v: number) => `R${v.toFixed(2)}`;

export async function getWeeklySummary(now: Date = new Date()) {
  const week = lastCompleteWeek(now);
  const prior = weekBefore(week);
  const range: ReportRange = { ...week, key: "custom", label: `Week of ${week.from}`, previous: prior };
  const [overview, products, marketing, checkout, delivery] = await Promise.all([getOverview(range), getProducts(range), getMarketing(range), getCheckout(range, now), getDelivery(range)]);
  const m = overview.metrics;
  const ga4ok = overview.ga4.status === "ok";
  const change = (cur: number | null, prev: number | null) => (cur === null || prev === null || prev === 0 ? null : round2(((cur - prev) / prev) * 100));
  const revenueChange = change(m.revenue.value, m.revenue.previous);

  const sections = [
    { area: "Sales", text: `${m.confirmedOrders.value} confirmed orders, ${money(m.revenue.value ?? 0)} (previous week: ${m.confirmedOrders.previous} orders, ${money(m.revenue.previous ?? 0)}).` },
    { area: "Website traffic", text: ga4ok ? `${m.visitors.value} visitors and ${m.sessions.value} sessions (previous week: ${m.visitors.previous} and ${m.sessions.previous}).` : `Not available: ${overview.ga4.reason}` },
    { area: "Conversion", text: m.conversionRate.value !== null ? `${m.conversionRate.value}% of sessions led to a confirmed order (previous week: ${m.conversionRate.previous ?? "not available"}%).` : `Checkout: ${checkout.checkoutStarts} checkouts started, ${checkout.confirmedPurchases} confirmed. Website conversion needs Google Analytics.` },
    { area: "Products", text: products.bestSellers.length ? `Best sellers: ${products.bestSellers.slice(0, 3).map((p) => `${p.name} (${p.unitsSold})`).join(", ")}.` : "No product sold this week." },
    { area: "Marketing", text: marketing.channels.some((c) => c.orders > 0) ? `Top source: ${marketing.channels[0]!.label} (${marketing.channels[0]!.orders} orders, ${money(marketing.channels[0]!.revenue)}). ${marketing.unattributed.orders} order(s) had no source recorded.` : `No order had a traffic source recorded this week (${marketing.unattributed.orders} without a source).` },
    { area: "Checkout", text: `${checkout.checkoutStarts} started, ${checkout.outcomes.abandoned} abandoned, ${checkout.outcomes.recoveredLater} recovered later, ${checkout.paymentAttempts.failedOrCancelled} failed or cancelled payments, ${checkout.attentionNow.unresolvedPaymentAttempts} unresolved now.` },
    { area: "Delivery", text: `Courier cost known ${money(overview.metrics.courierCost.value ?? 0)} against ${money(overview.metrics.deliveryRevenue.value ?? 0)} delivery charged. Free delivery subsidy ${money(delivery.deliverySubsidy.amount)}.` },
    { area: "Profitability", text: m.contribution.value !== null ? `Order contribution ${money(m.contribution.value)} (${m.margin.value}% margin) on orders with complete costs.` : "Not available: no order this week has complete product and courier costs." },
  ];

  const recs: Recommendation[] = [];
  const add = (r: Recommendation) => recs.length < 5 && recs.push(r);
  if (checkout.attentionNow.openPaymentExceptions + checkout.attentionNow.unresolvedPaymentAttempts > 0) {
    add({ area: "Checkout", title: "Resolve payments waiting for you", evidence: `${checkout.attentionNow.openPaymentExceptions} open payment exception(s) and ${checkout.attentionNow.unresolvedPaymentAttempts} unresolved PayFast attempt(s). Those customers cannot place another paid order until you act.`, action: "Open Admin > Orders > Payment exceptions and Payment attempts, check PayFast, then accept, resolve or confirm not paid." });
  }
  if (products.productsMissingCost.length) {
    add({ area: "Profitability", title: "Add missing product costs", evidence: `${products.productsMissingCost.length} product(s) have no cost price: ${products.productsMissingCost.slice(0, 4).join(", ")}${products.productsMissingCost.length > 4 ? "..." : ""}. Margins cannot be calculated for orders containing them.`, action: "Enter each product's cost on Admin > Profit > Product costs." });
  }
  if ((m.confirmedOrders.value ?? 0) === 0) {
    add({ area: "Sales", title: "No confirmed sales last week", evidence: `0 confirmed orders (previous week: ${m.confirmedOrders.previous}).`, action: "Share a tagged link (Admin > Marketing Link Builder) for a best seller on WhatsApp and social media, so the sales and their source are measured." });
  } else if (revenueChange !== null && revenueChange <= -20 && (m.confirmedOrders.previous ?? 0) >= 3) {
    add({ area: "Sales", title: "Sales fell", evidence: `Revenue down ${Math.abs(revenueChange)}% on the previous week (${money(m.revenue.value ?? 0)} against ${money(m.revenue.previous ?? 0)}).`, action: "Check which source dropped on the Marketing tab and repeat what worked in the previous week." });
  }
  if (checkout.outcomes.abandoned >= 2) {
    add({ area: "Checkout", title: "Follow up abandoned checkouts", evidence: `${checkout.outcomes.abandoned} checkouts were started and not completed.`, action: "Review Admin > Orders > Abandoned checkouts for patterns (delivery method, totals). No reminder emails are sent automatically." });
  }
  const lossOrders = delivery.attention.ordersCostingMoreThanCharged;
  if (lossOrders.length) {
    add({ area: "Delivery", title: "Courier cost above delivery charged", evidence: `${lossOrders.length} order(s) cost ${money(Math.abs(sumOf(lossOrders, (o) => o.deliveryResult ?? 0)))} more to ship than was charged.`, action: "Review packaging and the free delivery threshold for these order types on the Delivery and Profit tab." });
  }
  const weak = products.products.filter((p) => p.views !== null && p.views >= 20 && (p.addToCartRate ?? 0) < 2).sort((a, b) => (b.views ?? 0) - (a.views ?? 0))[0];
  if (weak) {
    add({ area: "Products", title: `Improve ${weak.name}`, evidence: `${weak.views} views but only ${weak.addsToCart} adds to cart (${weak.addToCartRate ?? 0}%).`, action: "Check its photos, price, description and stock status." });
  }
  const topChannel = marketing.channels.find((c) => c.orders > 0);
  if (topChannel) {
    add({ area: "Marketing", title: `Do more of ${topChannel.label}`, evidence: `${topChannel.orders} order(s) and ${money(topChannel.revenue)} came from ${topChannel.label}.`, action: "Plan this week's posts and campaigns around this source, using tagged links." });
  }
  if (!ga4ok) {
    add({ area: "Website traffic", title: "Connect Google Analytics", evidence: overview.ga4.reason ?? "Google Analytics is not connected.", action: "Follow the GA4 setup steps so visitors, product views and conversion rates appear here." });
  }
  if (marketing.unattributed.orders > 0 && marketing.channels.every((c) => c.orders === 0)) {
    add({ area: "Marketing", title: "Tag every link you share", evidence: `${marketing.unattributed.orders} order(s) had no traffic source recorded.`, action: "Use Admin > Marketing Link Builder for every post, message and email, so sales can be traced to their source." });
  }

  return {
    week: { from: week.from, to: week.to, previous: { from: prior.from, to: prior.to }, timeZone: "Africa/Johannesburg" },
    ga4: overview.ga4,
    sections,
    recommendations: recs,
    note: "Rules-based: each recommendation shows the evidence that triggered it. No AI service is used and nothing is emailed.",
  };
}

export async function getAnalyticsStatus() {
  const [attributedOrders, spendEntries] = await Promise.all([prisma.orderAttribution.count(), prisma.marketingSpend.count()]);
  return { ga4: describeGa4Connection(), attributedOrders, spendEntries, attributionTrackingStart: ATTRIBUTION_TRACKING_START, generatedAt: new Date().toISOString() };
}
