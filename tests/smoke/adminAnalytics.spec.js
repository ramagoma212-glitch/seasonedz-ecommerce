// Milestone 208: Admin Analytics and order attribution. Every API call is
// mocked; nothing reaches the backend, the database or Google.
import { test, expect } from "@playwright/test";

const envelope = (data, message = "OK") => JSON.stringify({ success: true, message, data });
const RANGE = { key: "last_30_days", label: "Last 30 days", from: "2026-11-15", to: "2026-12-14", days: 30, previous: { from: "2026-10-16", to: "2026-11-14" }, timeZone: "Africa/Johannesburg", currency: "ZAR" };
const GA4_OFF = { status: "not_configured", reason: "Google Analytics is not connected yet.", fetchedAt: null };
const m = (value, previous, unit = "count", quality = "measured", note = null) => ({ value, previous, unit, quality: value === null ? "unavailable" : quality, source: "database", note });

const DATA = {
  overview: {
    range: RANGE,
    ga4: GA4_OFF,
    metrics: {
      visitors: m(null, null, "count", "estimated", "Google Analytics is not connected yet."),
      sessions: m(null, null, "count", "estimated", "Google Analytics is not connected yet."),
      confirmedOrders: m(4, 1),
      revenue: m(1500.5, 1000, "rand"),
      productRevenue: m(1350.5, 900, "rand"),
      deliveryRevenue: m(150, 100, "rand"),
      discounts: m(0, 0, "rand"),
      refunds: m(0, 0, "rand"),
      costOfGoods: m(400, 300, "rand", "incomplete", "Some products have no cost price yet."),
      courierCost: m(145, 0, "rand"),
      packagingCost: m(5, 0, "rand"),
      contribution: m(600, 400, "rand", "incomplete"),
      margin: m(40, 40, "percent", "incomplete"),
      averageOrderValue: m(375.13, 1000, "rand"),
      conversionRate: m(null, null, "percent", "estimated", "Google Analytics is not connected yet."),
      newCustomers: m(3, 1),
      returningCustomers: m(1, 0),
    },
    costCoverage: { orders: 4, ordersWithCompleteCosts: 3, productsMissingCost: ["Crayons"] },
    contributionDefinition: "Order contribution: what customers paid, less cost of goods, courier and packaging. It is not net business profit.",
  },
  status: { ga4: { configured: false, propertyId: null, serviceAccountEmail: null, problem: null }, attributedOrders: 0, spendEntries: 0, attributionTrackingStart: "2026-12-14" },
  sales: {
    range: RANGE,
    daily: [{ date: "2026-12-13", orders: 1, revenue: 290 }, { date: "2026-12-14", orders: 0, revenue: 0 }],
    byDeliveryMethod: [{ key: "COURIER_DOOR", label: "Door", orders: 1, revenue: 290, deliveryCharged: 90 }],
    byPaymentMethod: [{ key: "PAYFAST", label: "PayFast", orders: 1, revenue: 290, deliveryCharged: 90 }],
    discounts: { total: 0, coupon: 0, referral: 0, preorder: 0, other: 0 },
    refunds: [],
    orders: [{ orderNumber: "SG-2026-AN01", date: "2026-12-13", deliveryMethod: "Door", paymentMethod: "PayFast", items: 2, discount: 0, total: 290 }],
  },
  products: {
    range: RANGE,
    ga4: GA4_OFF,
    products: [{ slug: "abc", name: "ABC Colouring Book", status: "ACTIVE", isBundle: false, views: null, addsToCart: null, addToCartRate: null, orders: 1, unitsSold: 2, revenue: 200, costOfGoods: 80, contribution: 120, margin: 60, conversionRate: null, costMissing: false }],
    bestSellers: [{ slug: "abc", name: "ABC Colouring Book", unitsSold: 2, revenue: 200 }],
    underperforming: [{ slug: "crayons", name: "Crayons", reason: "No confirmed sale in this period." }],
    productsMissingCost: ["Crayons"],
    notes: ["Revenue per product is the line price paid."],
  },
  marketing: {
    range: RANGE,
    ga4: GA4_OFF,
    channels: [{ channel: "FACEBOOK", label: "Facebook", sessions: null, users: null, orders: 1, revenue: 160, spend: 40, conversionRate: null, adReturn: 4 }],
    campaigns: [{ campaign: "holiday", sessions: null, orders: 1, revenue: 160, spend: 40, conversionRate: null, adReturn: 4 }],
    unattributed: { orders: 3, revenue: 340, reason: "No source recorded." },
    referralProgramme: { orders: 0, revenue: 0, discounts: 0, commissions: 0 },
    spend: { entries: [{ id: "sp1", spendDate: "2026-12-10", platform: "FACEBOOK", platformLabel: "Facebook", campaign: "holiday", amount: 40, notes: null, createdByAdminEmail: "owner@example.invalid" }], total: 40, byPlatform: [] },
    notes: [],
  },
  checkout: {
    range: RANGE,
    ga4: GA4_OFF,
    funnel: {
      steps: [
        { key: "visits", label: "Website visits (sessions)", value: null, source: "ga4", rateFromPrevious: null, comparable: false },
        { key: "checkout_started", label: "Started checkout (typed email)", value: 10, source: "database", rateFromPrevious: null, comparable: false },
        { key: "payment_attempted", label: "Payment attempted", value: 6, source: "database", rateFromPrevious: 60, comparable: true },
        { key: "payment_confirmed", label: "Payment confirmed", value: 4, source: "database", rateFromPrevious: 66.67, comparable: true },
      ],
      biggestDrop: { step: "payment_attempted", label: "Payment attempted", rateFromPrevious: 60 },
    },
    checkoutStarts: 10,
    gaBeginCheckoutVisitors: null,
    paymentAttempts: { total: 6, legacyOrders: 0, confirmed: 4, failedOrCancelled: 1, confirmedNotPaid: 0, unresolved: 1 },
    confirmedPurchases: 4,
    outcomes: { convertedWithin24h: 4, recoveredLater: 1, abandoned: 4, stillInProgress: 1, expiredProvisionalCheckouts: 2 },
    attentionNow: { openPaymentExceptions: 0, unresolvedPaymentAttempts: 1 },
    byDeliveryMethod: [{ method: "COURIER_DOOR", label: "Door", ordersPlaced: 3, confirmed: 2, conversionRate: 66.67 }],
    notes: ["Unpaid payment attempts are never counted as sales."],
  },
  delivery: {
    range: RANGE,
    byDeliveryMethod: [{ method: "COURIER_LOCKER", label: "Locker", orders: 1, revenue: 160, deliveryCharged: 60, courierCost: 75, packagingCost: 0, ordersMissingCourierCost: 0, averageCourierCost: 75, deliveryResult: -15 }],
    freeDelivery: { orders: 0, courierCostKnown: 0, ordersMissingCost: 0 },
    deliverySubsidy: { amount: 15, ordersCounted: 1, ordersMissingCost: 0 },
    estimatedVsActual: { orders: [], averageDifference: null },
    attention: { courierOrdersWithoutCost: [], ordersCostingMoreThanCharged: [{ orderNumber: "SG-2026-AN02", deliveryResult: -15 }], ordersMissingProductCost: [], paidCourierOrdersNotBookedYet: 0 },
    profit: { orders: 4, ordersWithCompleteCosts: 3, revenue: 1500.5, goodsRevenue: 1350.5, deliveryCharged: 150, costOfGoodsKnown: 400, courierCostKnown: 145, packagingCostKnown: 5, profitOfCompleteOrders: 600, revenueOfCompleteOrders: 1500, margin: 40, contribution: 600, advertisingSpendEntered: 40, contributionAfterAdvertising: 560 },
    contributionDefinition: "Order contribution is not net business profit.",
  },
  weekly: {
    week: { from: "2026-12-07", to: "2026-12-13", previous: { from: "2026-11-30", to: "2026-12-06" }, timeZone: "Africa/Johannesburg" },
    ga4: GA4_OFF,
    sections: [{ area: "Sales", text: "4 confirmed orders, R1500.50." }],
    recommendations: [{ area: "Profitability", title: "Add missing product costs", evidence: "1 product(s) have no cost price: Crayons.", action: "Enter each product's cost on Admin > Profit > Product costs." }],
    note: "Rules-based.",
  },
};

async function mockAnalytics(page, { role = "ADMIN" } = {}) {
  const calls = { reports: [], spend: [], deleted: [] };
  await page.route("**/api/admin/auth/me", (route) => route.fulfill({ status: 200, contentType: "application/json", body: envelope({ id: "admin-1", email: "owner@example.invalid", role }) }));
  await page.route("**/api/admin/analytics/**", async (route) => {
    const url = new URL(route.request().url());
    const name = url.pathname.split("/").filter(Boolean).pop();
    if (role !== "ADMIN") return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ success: false, message: "Only an admin can see business analytics." }) });
    if (url.pathname.endsWith("/ad-spend") && route.request().method() === "POST") {
      calls.spend.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, contentType: "application/json", body: envelope({ id: "sp2" }) });
    }
    if (url.pathname.includes("/ad-spend/") && route.request().method() === "DELETE") {
      calls.deleted.push(name);
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope(null) });
    }
    calls.reports.push(`${name}${url.search}`);
    return route.fulfill({ status: 200, contentType: "application/json", body: envelope(DATA[name]) });
  });
  return calls;
}

for (const screen of [
  { name: "desktop", use: { viewport: { width: 1280, height: 900 } } },
  { name: "mobile", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
]) {
  test.describe(`Admin Analytics (${screen.name})`, () => {
    test.use(screen.use);

    test("overview: key figures first, missing data reads Not available, never zero", async ({ page }) => {
      await mockAnalytics(page);
      await page.goto("/admin/analytics");
      await expect(page.locator("h1")).toHaveText("Analytics");
      await expect(page.locator('[data-metric-card="Revenue"]')).toContainText("R1,500.50");
      await expect(page.locator('[data-metric-card="Revenue"]')).toContainText("+50%");
      await expect(page.locator('[data-metric-card="Visitors"]')).toContainText("Not available");
      await expect(page.locator('[data-metric-card="Visitors"] .analytics-card__value')).not.toContainText("0");
      await expect(page.locator('[data-metric-card="Order contribution"]')).toContainText("Incomplete");
      await expect(page.locator('[data-metric-card="Margin"]')).toContainText("No change");
      await expect(page.locator("[data-ga4-status]")).toContainText("not connected");
      await expect(page.locator("[data-ga4-setup]")).toContainText("GA4_SERVICE_ACCOUNT_JSON");
      await expect(page.locator("[data-cost-coverage]")).toContainText("Crayons");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    });

    test("every tab renders, keeping the chosen period", async ({ page }) => {
      const calls = await mockAnalytics(page);
      await page.goto("/admin/analytics?tab=overview&period=this_month");
      for (const [label, text] of [["Sales", "Daily sales"], ["Products", "Product performance"], ["Marketing", "Traffic and sales by source"], ["Checkout", "Biggest drop"], ["Delivery and Profit", "Delivery methods"], ["Weekly Summary", "Add missing product costs"]]) {
        await page.locator(".analytics-tabs__tab", { hasText: label }).click();
        await expect(page.locator(".analytics-page")).toContainText(text);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      }
      expect(calls.reports).toContain("sales?period=this_month");
      expect(calls.reports).toContain("delivery?period=this_month");
    });
  });
}

test.describe("Admin Analytics actions", () => {
  test("custom dates show only when chosen, and are sent to the API", async ({ page }) => {
    const calls = await mockAnalytics(page);
    await page.goto("/admin/analytics?tab=sales");
    await expect(page.locator("[data-analytics-custom-dates]")).toBeHidden();
    await page.locator("#analyticsPeriod").selectOption("custom");
    await expect(page.locator("[data-analytics-custom-dates]")).toBeVisible();
    await page.locator("#analyticsFrom").fill("2026-12-01");
    await page.locator("#analyticsTo").fill("2026-12-07");
    await page.locator("[data-analytics-period-form] button[type=submit]").click();
    await expect(page).toHaveURL(/tab=sales&period=custom&from=2026-12-01&to=2026-12-07/);
    await expect.poll(() => calls.reports.at(-1)).toBe("sales?period=custom&from=2026-12-01&to=2026-12-07");
  });

  test("tables download as CSV", async ({ page }) => {
    await mockAnalytics(page);
    await page.goto("/admin/analytics?tab=sales");
    const [download] = await Promise.all([page.waitForEvent("download"), page.locator('[data-action="analytics-csv"][data-filename="confirmed-orders"]').click()]);
    expect(download.suggestedFilename()).toBe("seasonedz-confirmed-orders-last_30_days.csv");
    const text = await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString("utf8"));
    expect(text.replace(/^﻿/, "").split("\r\n")).toEqual(["Order,Date,Delivery,Payment,Items,Discount,Total", "SG-2026-AN01,2026-12-13,Door,PayFast,2,0,290"]);
  });

  test("advertising spend is entered and deleted", async ({ page }) => {
    const calls = await mockAnalytics(page);
    await page.goto("/admin/analytics?tab=marketing");
    await expect(page.locator(".analytics-page")).toContainText("4.00x");
    await page.locator("#spendDate").fill("2026-12-12");
    await page.locator("#spendPlatform").selectOption("TIKTOK");
    await page.locator("#spendCampaign").fill("Holiday");
    await page.locator("#spendAmount").fill("120.50");
    await page.locator("[data-analytics-spend-form] button[type=submit]").click();
    await expect(page.locator(".form-banner--success")).toHaveText("Advertising spend saved.");
    expect(calls.spend).toEqual([{ spendDate: "2026-12-12", platform: "TIKTOK", campaign: "Holiday", amount: "120.50", notes: "" }]);
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator('[data-action="analytics-delete-spend"]').first().click();
    await expect.poll(() => calls.deleted).toEqual(["sp1"]);
  });

  test("a staff account is refused", async ({ page }) => {
    await mockAnalytics(page, { role: "STAFF" });
    await page.goto("/admin/analytics");
    await expect(page.locator("body")).not.toContainText("R1,500.50");
    await expect(page.locator("#main-content")).toContainText("You do not have permission to view this page.");
  });
});

test.describe("Order attribution (Milestone 208)", () => {
  async function checkoutAndCapture(page) {
    const orders = [];
    await page.route("**/api/delivery/settings", (route) => route.fulfill({ status: 200, contentType: "application/json", body: envelope({ courierLockerFee: 60, courierDoorFee: 90, freeDeliveryThreshold: 350 }) }));
    await page.route("**/api/orders", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      orders.push(route.request().postDataJSON());
      await route.fulfill({ status: 201, contentType: "application/json", body: envelope({ orderNumber: "SG-2026-ATTR", order: { orderNumber: "SG-2026-ATTR", paymentMethod: "BANK_TRANSFER", paymentStatus: "PENDING", status: "PENDING" } }) });
    });
    await page.goto("/product/abc-colouring-book-for-kids-with-fun-facts?utm_source=facebook&utm_medium=social&utm_campaign=Holiday_Books&fbclid=abc123&email=someone@example.com");
    await page.locator('[data-action="add-to-cart"]').click();
    await page.goto("/checkout");
    await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
    await page.locator('input[name="collectionCity"][value="Pretoria"]').check();
    await page.locator("#fullName").fill("Thandiwe Nkosi");
    await page.locator("#email").fill("thandiwe@example.com");
    await page.locator("#phone").fill("0821234567");
    await page.locator('input[name="paymentMethod"][value="bank-transfer"]').check();
    await page.locator("#checkout-form [data-checkout-submit]").click();
    await expect(page).toHaveURL(/order-confirmation/);
    return orders[0];
  }

  test("with analytics consent, the campaign is sent with the order (no click id, no query string)", async ({ page }) => {
    await page.addInitScript(() => {
      if (!localStorage.getItem("seasonedz_cookie_consent")) localStorage.setItem("seasonedz_cookie_consent", JSON.stringify({ version: "1", necessary: true, preferences: true, analytics: true, marketing: false, timestamp: new Date().toISOString(), updatedAt: new Date().toISOString() }));
    });
    const order = await checkoutAndCapture(page);
    expect(order.attribution).toMatchObject({ source: "facebook", medium: "social", campaign: "Holiday_Books", hasFbclid: true, hasGclid: false, landingPath: "/product/abc-colouring-book-for-kids-with-fun-facts" });
    expect(JSON.stringify(order.attribution)).not.toContain("abc123");
    expect(JSON.stringify(order.attribution)).not.toContain("someone@example.com");
  });

  test("without analytics consent, nothing is stored or sent", async ({ page }) => {
    const order = await checkoutAndCapture(page);
    expect(order.attribution).toBeUndefined();
    expect(await page.evaluate(() => localStorage.getItem("seasonedz_traffic_source"))).toBeNull();
  });
});
