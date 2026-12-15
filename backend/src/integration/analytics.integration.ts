// Milestone 208: analytics against a real (local) database. Builds a small,
// fully known June dataset (in an unused future year) and checks every figure end to end: the
// confirmed order rule, South African day boundaries, refunds, discounts,
// R0 orders, missing costs, multi-parcel courier costs, attribution,
// advertising return, checkout outcomes, and that Profit, Courier costs
// and Analytics agree. Run with `npm run test:integration` (local only).
import "./localDbOnly.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { clearGa4Cache } from "../services/ga4.service.js";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { validateOrderRequest } from "../validators/order.validator.js";
import { createOrder } from "../services/order.service.js";
import { resolveReportRange } from "../services/analyticsPeriod.js";
import * as analytics from "../services/analytics.service.js";
import { getProfitReport } from "../services/profitability.service.js";
import { getCourierCostReport } from "../services/courierFulfilment.service.js";
import { createMarketingSpend } from "../services/marketingSpend.service.js";
import { clearGa4Cache } from "../services/ga4.service.js";

const RUN = randomBytes(3).toString("hex");
// A fresh, empty far-future year for every run, so repeated runs against
// the same local database never see each other's orders.
const Y = 2040 + (parseInt(RUN, 16) % 900);
let seq = 0;
const uid = (p: string) => `${p}-${RUN}-${++seq}`;
const JUNE = resolveReportRange({ period: "custom", from: `${Y}-06-01`, to: `${Y}-06-30` });
const MAY_TO_JUNE = resolveReportRange({ period: "custom", from: `${Y}-05-01`, to: `${Y}-06-30` });

async function product(price: string, cost: string | null) {
  const category = await prisma.category.create({ data: { name: uid("Cat"), slug: uid("cat") } });
  const slug = uid("an-prod");
  return prisma.product.create({
    data: { name: `Analytics ${slug}`, slug, price: new Prisma.Decimal(price), costPrice: cost === null ? null : new Prisma.Decimal(cost), stockQuantity: 100, categoryId: category.id, status: "ACTIVE" } as Prisma.ProductUncheckedCreateInput,
  });
}

async function order(slug: string, qty: number, email: string, opts: { couponCode?: string; attribution?: Record<string, unknown> } = {}) {
  const result = validateOrderRequest({
    customer: { firstName: "Ana", lastName: "Lytics", email, phone: "0820000000" },
    deliveryMethod: "COLLECTION",
    collectionCity: "Pretoria",
    paymentMethod: "BANK_TRANSFER",
    items: [{ productSlug: slug, quantity: qty }],
    ...(opts.couponCode ? { couponCode: opts.couponCode } : {}),
    ...(opts.attribution ? { attribution: opts.attribution } : {}),
  });
  assert.ok(result.isValid && result.value, JSON.stringify(result.errors));
  return createOrder(result.value!);
}

async function settle(orderNumber: string, data: Prisma.OrderUpdateInput) {
  return prisma.order.update({ where: { orderNumber }, data: { paymentStatus: "PAID", status: "CONFIRMED", ...data } });
}

const emailA = `${uid("a")}@example.invalid`;
const emailB = `${uid("b")}@example.invalid`;
const emailZ = `${uid("z")}@example.invalid`;
let p1Slug = "";
let p2Slug = "";
const numbers: Record<string, string> = {};

test("setup: a known June dataset in an empty year", async () => {
  clearGa4Cache();
  assert.equal(await prisma.order.count({ where: { createdAt: { gte: MAY_TO_JUNE.start, lt: MAY_TO_JUNE.end } } }), 0, `year ${Y} must start empty`);
  const p1 = await product("100.00", "40.00");
  const p2 = await product("50.00", null);
  p1Slug = p1.slug;
  p2Slug = p2.slug;

  // A: door, R200 goods + R90 delivery, 23:30 SAST on 10 June. Courier R70 + packaging R5.
  const a = await order(p1.slug, 2, emailA);
  const aRow = await settle(a.orderNumber, { deliveryMethod: "COURIER_DOOR", deliveryFee: new Prisma.Decimal(90), total: new Prisma.Decimal(290), createdAt: new Date(`${Y}-06-10T21:30:00.000Z`) });
  await prisma.shipping.update({ where: { orderId: aRow.id }, data: { courierCost: new Prisma.Decimal(70), courierEstimatedCost: new Prisma.Decimal(65), packagingCost: new Prisma.Decimal(5) } });
  numbers.A = a.orderNumber;

  // B: locker, R100 + R60, 00:30 SAST on 11 June, two booked parcels R40 + R35 (a delivery loss). From Facebook.
  const b = await order(p1.slug, 1, emailB, { attribution: { source: "facebook", medium: "social", campaign: "Holiday", hasFbclid: true, visitedAt: new Date().toISOString() } });
  const bRow = await settle(b.orderNumber, { deliveryMethod: "COURIER_LOCKER", deliveryFee: new Prisma.Decimal(60), total: new Prisma.Decimal(160), createdAt: new Date(`${Y}-06-10T22:30:00.000Z`) });
  await prisma.courierShipmentPart.createMany({ data: [
    { orderId: bRow.id, partIndex: 1, parcelIndexes: [1], status: "BOOKED", courierCost: new Prisma.Decimal(40) },
    { orderId: bRow.id, partIndex: 2, parcelIndexes: [2], status: "BOOKED", courierCost: new Prisma.Decimal(35) },
  ] });
  numbers.B = b.orderNumber;

  // C: collection, product without a cost, returning customer A, 12 June.
  const c = await order(p2.slug, 1, emailA);
  await settle(c.orderNumber, { createdAt: new Date(`${Y}-06-12T08:00:00.000Z`) });

  // G: 100% coupon, R0, 13 June.
  const free = await prisma.coupon.create({ data: { code: uid("FREE").toUpperCase(), discountType: "PERCENTAGE", discountValue: new Prisma.Decimal(100), maxTotalUses: null } });
  const g = await order(p1.slug, 1, `${uid("g")}@example.invalid`, { couponCode: free.code });
  await prisma.order.update({ where: { orderNumber: g.orderNumber }, data: { createdAt: new Date(`${Y}-06-13T08:00:00.000Z`) } });

  // Not sales: a paid test order, a paid cancelled order, a refunded order.
  const d = await order(p1.slug, 1, `${uid("d")}@example.invalid`);
  await settle(d.orderNumber, { isTestOrder: true, createdAt: new Date(`${Y}-06-14T08:00:00.000Z`) });
  const e = await order(p1.slug, 1, `${uid("e")}@example.invalid`);
  await settle(e.orderNumber, { status: "CANCELLED", createdAt: new Date(`${Y}-06-14T08:00:00.000Z`) });
  const f = await order(p1.slug, 1, `${uid("f")}@example.invalid`);
  await prisma.order.update({ where: { orderNumber: f.orderNumber }, data: { paymentStatus: "REFUNDED", status: "REFUNDED", createdAt: new Date(`${Y}-06-15T08:00:00.000Z`) } });

  // Previous period (2 to 31 May): one R100 sale.
  const h = await order(p1.slug, 1, `${uid("h")}@example.invalid`);
  await settle(h.orderNumber, { createdAt: new Date(`${Y}-05-15T08:00:00.000Z`) });

  // Advertising spend and checkout intents.
  await createMarketingSpend({ spendDate: "2026-12-14", platform: "FACEBOOK", campaign: "Holiday", amount: "1.00" }, "admin@example.invalid"); // outside June
  await prisma.marketingSpend.create({ data: { spendDate: new Date(`${Y}-06-05T00:00:00.000Z`), platform: "FACEBOOK", campaign: "holiday", amount: new Prisma.Decimal(40), createdByAdminEmail: "admin@example.invalid" } });
  const intent = (email: string, at: string) => prisma.checkoutIntent.create({ data: { email, cartSnapshot: [], recoveryToken: uid("tok"), createdAt: new Date(at) } });
  await intent(emailA, `${Y}-06-10T20:00:00.000Z`); // converted within a day
  await intent(emailA, `${Y}-06-10T20:30:00.000Z`); // same email and day: counted once
  await intent(emailB, `${Y}-06-01T08:00:00.000Z`); // recovered 9 days later
  await intent(emailZ, `${Y}-06-20T08:00:00.000Z`); // abandoned
});

test("overview: only confirmed sales, South African days, honest incomplete costs", async () => {
  const o = await analytics.getOverview(JUNE);
  const m = o.metrics;
  assert.equal(m.confirmedOrders.value, 4, "A, B, C and the R0 order; never the test, cancelled or refunded ones");
  assert.equal(m.confirmedOrders.previous, 1);
  assert.equal(m.revenue.value, 500);
  assert.equal(m.revenue.previous, 100);
  assert.equal(m.deliveryRevenue.value, 150);
  assert.equal(m.productRevenue.value, 350);
  assert.equal(m.discounts.value, 100);
  assert.equal(m.refunds.value, 100);
  assert.equal(m.costOfGoods.value, 160);
  assert.equal(m.costOfGoods.quality, "incomplete");
  assert.equal(m.courierCost.value, 145);
  assert.equal(m.packagingCost.value, 5);
  // A 290-80-70-5 = 135; B 160-40-75 = 45; R0 order 0-40 = -40. C has no cost.
  assert.equal(m.contribution.value, 140);
  assert.equal(m.contribution.quality, "incomplete");
  assert.equal(m.margin.value, 31.11);
  assert.equal(m.averageOrderValue.value, 166.67, "R0 orders left out");
  assert.equal(m.newCustomers.value, 3);
  assert.equal(m.returningCustomers.value, 0, "A's second order is the same customer");
  assert.equal(m.visitors.value, null);
  assert.equal(m.visitors.quality, "unavailable");
  assert.equal(m.conversionRate.quality, "unavailable");
  assert.equal(o.costCoverage.ordersWithCompleteCosts, 3);
  assert.ok(o.costCoverage.productsMissingCost.some((n) => n.includes(p2Slug)));
});

test("Profit, Courier costs and Analytics give the same numbers", async () => {
  const profit = await getProfitReport(`${Y}-06`);
  assert.equal(profit.totals.orders, 4);
  assert.equal(profit.totals.profitOfCompleteOrders, 140);
  const courier = await getCourierCostReport(`${Y}-06`);
  assert.deepEqual(courier.rows.map((r) => r.orderNumber).sort(), [numbers.A, numbers.B].sort());
  assert.equal(courier.totals.actualCourierCost, 145, "both parcels of the locker order count");
  assert.equal(courier.totals.ordersOverCharge, 1);
});

test("sales: day boundaries in South African time and the discount split", async () => {
  const s = await analytics.getSales(JUNE);
  const day = (d: string) => s.daily.find((x) => x.date === d)!;
  assert.equal(day(`${Y}-06-10`).orders, 1, "23:30 SAST stays on the 10th");
  assert.equal(day(`${Y}-06-11`).orders, 1, "00:30 SAST is the 11th (22:30 UTC on the 10th)");
  assert.equal(s.discounts.coupon, 100);
  assert.equal(s.refunds.length, 1);
  assert.equal(s.byDeliveryMethod.find((g) => g.key === "COURIER_LOCKER")?.revenue, 160);
  assert.ok(!JSON.stringify(s).includes("@example.invalid"), "no customer emails in analytics");
});

test("products: units, revenue, cost and missing cost", async () => {
  const p = await analytics.getProducts(JUNE);
  const p1 = p.products.find((x) => x.slug === p1Slug)!;
  assert.equal(p1.unitsSold, 4);
  assert.equal(p1.revenue, 400);
  assert.equal(p1.costOfGoods, 160);
  assert.equal(p1.contribution, 240);
  assert.equal(p1.views, null, "not zero: GA4 is not connected");
  const p2 = p.products.find((x) => x.slug === p2Slug)!;
  assert.equal(p2.costMissing, true);
  assert.equal(p2.contribution, null);
});

test("marketing: attributed revenue against entered spend, unattributed shown separately", async () => {
  const mk = await analytics.getMarketing(JUNE);
  const fb = mk.channels.find((c) => c.channel === "FACEBOOK")!;
  assert.equal(fb.orders, 1);
  assert.equal(fb.revenue, 160);
  assert.equal(fb.spend, 40);
  assert.equal(fb.adReturn, 4);
  assert.equal(fb.sessions, null);
  const holiday = mk.campaigns.find((c) => c.campaign === "holiday")!;
  assert.deepEqual([holiday.orders, holiday.spend, holiday.adReturn], [1, 40, 4]);
  assert.equal(mk.unattributed.orders, 3);
  assert.equal(mk.spend.total, 40);
  // Spend before source tracking began never gets a return figure.
  const early = await analytics.getMarketing(resolveReportRange({ period: "custom", from: "2026-12-01", to: "2026-12-31" }));
  assert.ok(early.channels.every((c) => c.adReturn === null));
});

test("checkout: starts counted once per email per day; converted, recovered and abandoned", async () => {
  const c = await analytics.getCheckout(JUNE, new Date(`${Y}-07-15T10:00:00.000Z`));
  assert.equal(c.checkoutStarts, 3);
  assert.deepEqual([c.outcomes.convertedWithin24h, c.outcomes.recoveredLater, c.outcomes.abandoned], [1, 1, 1]);
  assert.equal(c.confirmedPurchases, 4);
  assert.equal(c.funnel.steps.find((s) => s.key === "visits")?.value, null);
  assert.equal(c.funnel.steps.find((s) => s.key === "payment_confirmed")?.value, 3, "R0 orders are not payments");
});

test("delivery and profit: multi-parcel cost, losses, estimate against actual", async () => {
  const d = await analytics.getDelivery(JUNE);
  const locker = d.byDeliveryMethod.find((x) => x.method === "COURIER_LOCKER")!;
  assert.deepEqual([locker.courierCost, locker.deliveryResult, locker.ordersMissingCourierCost], [75, -15, 0]);
  assert.deepEqual(d.attention.ordersCostingMoreThanCharged.map((o) => o.orderNumber), [numbers.B]);
  assert.equal(d.deliverySubsidy.amount, 15);
  assert.deepEqual(d.estimatedVsActual.orders.map((o) => [o.orderNumber, o.difference]), [[numbers.A, 5]]);
  assert.equal(d.profit.contribution, 140);
  assert.equal(d.profit.advertisingSpendEntered, 40);
  assert.equal(d.profit.contributionAfterAdvertising, 100);
});

test("weekly summary: Monday to Sunday, evidence-based recommendations, at most five", async () => {
  const now = new Date(`${Y}-06-17T10:00:00.000Z`);
  const w = await analytics.getWeeklySummary(now);
  assert.equal(new Date(`${w.week.from}T00:00:00Z`).getUTCDay(), 1, "starts on a Monday");
  assert.equal(new Date(`${w.week.to}T00:00:00Z`).getUTCDay(), 0, "ends on a Sunday");
  assert.ok(w.week.to < `${Y}-06-17`);
  assert.equal(w.sections.length, 8);
  assert.ok(w.recommendations.length >= 1 && w.recommendations.length <= 5);
  assert.ok(w.recommendations.some((r) => r.title === "Add missing product costs"));
  assert.ok(w.recommendations.every((r) => r.evidence && r.action));
});

test("a refused Search Console request leaves GA4 and order figures intact", async () => {
  const saved = globalThis.fetch;
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  let refused = 0;
  clearGa4Cache();
  try {
    process.env.GA4_PROPERTY_ID = "123456789";
    process.env.GA4_SERVICE_ACCOUNT_JSON = JSON.stringify({
      client_email: "isolated@example.invalid",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" })
    });
    process.env.GSC_ENABLED = "true";
    globalThis.fetch = async url => {
      if (String(url).startsWith("https://oauth2.googleapis.com/")) return Response.json({ access_token: "fixture" });
      if (String(url).startsWith("https://analyticsdata.googleapis.com/")) return Response.json({
        reports: [{ rows: [{ dimensionValues: [{ value: "current" }], metricValues: [{ value: "12" }, { value: "9" }, { value: "15" }] }] }]
      });
      if (String(url).includes("searchAnalytics/query")) refused++;
      return Response.json({ error: "private failure detail" }, { status: 403 });
    };
    const report = await analytics.getOverview(JUNE);
    assert.ok(refused > 0);
    assert.deepEqual(report.searchConsole, { status: "unavailable" });
    assert.equal(report.ga4.status, "ok");
    assert.equal(report.metrics.sessions.value, 15);
    assert.equal(report.metrics.confirmedOrders.value, 4);
    assert.equal(report.metrics.revenue.value, 500);
    assert.ok(!JSON.stringify(report).includes("private failure detail"));
  } finally {
    globalThis.fetch = saved;
    process.env.GSC_ENABLED = "false";
    process.env.GA4_PROPERTY_ID = "";
    process.env.GA4_SERVICE_ACCOUNT_JSON = "";
    clearGa4Cache();
  }
});

after(async () => {
  await prisma.$disconnect();
});
