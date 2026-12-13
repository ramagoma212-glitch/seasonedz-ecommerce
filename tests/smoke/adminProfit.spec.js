// Milestone 206.7: Admin, then Profit (product costs and profit report).
// Every API call is mocked; nothing reaches the backend or the database.
// Saving a cost only ever sends that one cost, never a price or a fee.
import { test, expect } from "@playwright/test";

function envelope(data, message = "OK") {
  return JSON.stringify({ success: true, message, data });
}

const COSTS = {
  missingCount: 2,
  standardPackaging: { id: "courier-guy-a4-flyer", name: "Courier Guy A4 Flyer", packagingCost: null },
  products: [
    { id: "p-abc", name: "ABC Colouring Book", slug: "abc", status: "ACTIVE", productType: "PHYSICAL", price: 100, costPrice: 35, effectiveCost: 35, costFrom: "product", margin: { amount: 65, percent: 65 }, variants: [], bundle: null },
    { id: "p-mind", name: "Mindfulness Book", slug: "mind", status: "ACTIVE", productType: "PHYSICAL", price: 150, costPrice: null, effectiveCost: null, costFrom: null, margin: { amount: null, percent: null }, variants: [], bundle: null },
    {
      id: "p-markers",
      name: "Acrylic Markers",
      slug: "markers",
      status: "ACTIVE",
      productType: "PHYSICAL",
      price: 120,
      costPrice: 60,
      effectiveCost: 60,
      costFrom: "product",
      margin: { amount: 60, percent: 50 },
      variants: [
        { id: "v-24", label: "24 Colours", sku: "SG-0011", isActive: true, price: 129.99, costPrice: null, effectiveCost: 60, costFrom: "product", margin: { amount: 69.99, percent: 53.84 } },
        { id: "v-60", label: "60 Colours", sku: "SG-0012", isActive: true, price: 249.99, costPrice: 140, effectiveCost: 140, costFrom: "option", margin: { amount: 109.99, percent: 44 } },
      ],
      bundle: null,
    },
    {
      id: "p-bundle",
      name: "ABC Book and Markers Bundle",
      slug: "bundle",
      status: "ACTIVE",
      productType: "PHYSICAL",
      price: 160,
      costPrice: null,
      effectiveCost: null,
      costFrom: null,
      margin: { amount: null, percent: null },
      variants: [],
      bundle: { components: [{ label: "ABC Colouring Book", quantity: 1, unitCost: 35 }, { label: "Crayons", quantity: 1, unitCost: null }], partsCost: null },
    },
  ],
};

const REPORT = {
  period: "2026-12",
  rows: [
    {
      orderNumber: "SG-2026-AAAA",
      createdAt: "2026-12-02T10:00:00.000Z",
      deliveryMethod: "COURIER_DOOR",
      total: 190,
      itemCount: 1,
      missingCostItems: [],
      profit: { goodsRevenue: 100, costOfGoods: 35, deliveryCharged: 90, courierCost: 128.86, courierCostKind: "estimate", packagingCost: null, deliveryResult: -38.86, profit: 26.14, costsComplete: true, usesCurrentCosts: false },
    },
    {
      orderNumber: "SG-2026-BBBB",
      createdAt: "2026-12-05T10:00:00.000Z",
      deliveryMethod: "COLLECTION",
      total: 150,
      itemCount: 1,
      missingCostItems: ["Mindfulness Book"],
      profit: { goodsRevenue: 150, costOfGoods: null, deliveryCharged: 0, courierCost: null, courierCostKind: null, packagingCost: null, deliveryResult: null, profit: null, costsComplete: false, usesCurrentCosts: false },
    },
  ],
  products: [
    { key: "p-mind|", label: "Mindfulness Book", unitsSold: 1, revenue: 150, costOfGoods: null },
    { key: "p-abc|", label: "ABC Colouring Book", unitsSold: 1, revenue: 100, costOfGoods: 35 },
  ],
  totals: { orders: 2, ordersWithCompleteCosts: 1, revenue: 340, goodsRevenue: 250, deliveryCharged: 90, costOfGoodsKnown: 35, courierCostKnown: 128.86, packagingCostKnown: 0, profitOfCompleteOrders: 26.14 },
  delivery: { courierOrders: 1, freeDeliveryOrders: 0, deliveryCharged: 90, courierCostKnown: 128.86, ordersWithCourierCost: 1, ordersWithoutCourierCost: 0, deliveryResultKnown: -38.86, ordersCostingMoreThanCharged: 1 },
};

async function mockAdmin(page, { role = "ADMIN" } = {}) {
  const calls = { costUpdates: [], reportPeriods: [], other: [] };
  await page.route("**/api/admin/**", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname.endsWith("/admin/auth/me")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ id: "admin-1", email: "owner@example.invalid", role }) });
    }
    if (role !== "ADMIN" && url.pathname.includes("/admin/profitability/")) {
      return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ success: false, message: "Only an admin can see or change product costs and profit." }) });
    }
    if (url.pathname.endsWith("/admin/profitability/costs") && req.method() === "GET") {
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope(COSTS) });
    }
    const costMatch = url.pathname.match(/\/admin\/profitability\/costs\/(products|variants)\/([^/]+)$/);
    if (costMatch && req.method() === "PUT") {
      calls.costUpdates.push({ kind: costMatch[1], id: decodeURIComponent(costMatch[2]), body: req.postDataJSON() });
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ id: costMatch[2], costPrice: req.postDataJSON().costPrice }) });
    }
    if (url.pathname.endsWith("/admin/profitability/report")) {
      calls.reportPeriods.push(url.searchParams.get("period"));
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ ...REPORT, period: url.searchParams.get("period") === "all" ? "all" : REPORT.period }) });
    }
    calls.other.push(`${req.method()} ${url.pathname}`);
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
  return calls;
}

test.describe("Admin profit and product costs (Milestone 206.7)", () => {
  test("the Profit link opens the report: summary, delivery against courier cost, and per-order profit", async ({ page }) => {
    const calls = await mockAdmin(page);
    await page.goto("/admin/product-costs");
    await expect(page.locator(".admin-nav__link--active")).toHaveText("Profit");
    await page.locator("[data-profit-subnav] a", { hasText: "Profit report" }).click();
    await expect(page.locator(".admin-page__title")).toHaveText("Profit");
    await expect(page.locator("[data-profit-total]")).toHaveText("R26.14");
    await expect(page.locator("[data-profit-incomplete]")).toContainText("1 order is missing a product cost or courier cost");
    await expect(page.locator("[data-profit-delivery]")).toContainText("Orders where delivery cost more than charged");
    await expect(page.locator("[data-profit-delivery]")).toContainText("-R38.86");
    const door = page.locator('[data-profit-order="SG-2026-AAAA"]');
    await expect(door).toContainText("estimate");
    await expect(door).toContainText("R26.14");
    const collected = page.locator('[data-profit-order="SG-2026-BBBB"]');
    await expect(collected).toContainText("Collected");
    await expect(collected).toContainText("No cost for: Mindfulness Book");
    await expect(page.locator("[data-profit-products]")).toContainText("R65.00 (65%)");
    expect(calls.reportPeriods[0]).toBe("");
    await expect(page.locator(".admin-nav__link", { hasText: "Profit" })).toHaveAttribute("href", "/admin/profit");
  });

  test("All time asks for the whole history", async ({ page }) => {
    const calls = await mockAdmin(page);
    await page.goto("/admin/profit");
    await page.locator(".admin-pagination a", { hasText: "All time" }).click();
    await expect(page.locator(".admin-pagination__label")).toHaveText("All time");
    expect(calls.reportPeriods).toContain("all");
  });

  test("Product costs lists products, options and bundles with margins and missing costs", async ({ page }) => {
    await mockAdmin(page);
    await page.goto("/admin/product-costs");
    await expect(page.locator(".admin-page__title")).toHaveText("Product costs");
    await expect(page.locator("[data-cost-missing-count]")).toHaveText("2 items have no cost yet.");
    await expect(page.locator('[data-admin-cost-form][data-id="p-abc"]')).toContainText("R65.00 (65%)");
    await expect(page.locator('[data-admin-cost-form][data-id="p-mind"]')).toContainText("Cost not entered");
    await expect(page.locator('[data-admin-cost-form][data-id="v-24"]')).toContainText("Using the product cost (R60.00)");
    await expect(page.locator('[data-admin-cost-form][data-id="p-bundle"]')).toContainText("Parts cost: not known until every part has a cost.");
    await expect(page.locator(".admin-product-form__hint")).toContainText("has no cost yet");
  });

  test("saving a cost sends only that cost and keeps the selling price as it was", async ({ page }) => {
    const calls = await mockAdmin(page);
    await page.goto("/admin/product-costs");
    const form = page.locator('[data-admin-cost-form][data-id="p-mind"]');
    await form.locator('input[name="costPrice"]').fill("52.50");
    await form.locator('button[type="submit"]').click();
    await expect(page.locator(".form-banner--success")).toHaveText("Cost saved. Customer prices are unchanged.");
    expect(calls.costUpdates).toEqual([{ kind: "products", id: "p-mind", body: { costPrice: "52.50" } }]);

    const option = page.locator('[data-admin-cost-form][data-id="v-60"]');
    await option.locator('input[name="costPrice"]').fill("");
    await option.locator('button[type="submit"]').click();
    await expect(page.locator(".form-banner--success")).toBeVisible();
    expect(calls.costUpdates[1]).toEqual({ kind: "variants", id: "v-60", body: { costPrice: null } });
    expect(calls.other.filter((c) => c.startsWith("PATCH") || c.includes("/products/"))).toEqual([]);
  });

  test("a staff account sees the no-permission page, not costs", async ({ page }) => {
    await mockAdmin(page, { role: "STAFF" });
    await page.goto("/admin/profit");
    await expect(page.locator(".form-banner--error")).toHaveText("You do not have permission to view this page.");
    await page.goto("/admin/product-costs");
    await expect(page.locator(".form-banner--error")).toHaveText("You do not have permission to view this page.");
  });

  test("on a phone the order table becomes stacked cards with no sideways scrolling", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await mockAdmin(page);
    await page.goto("/admin/profit");
    await expect(page.locator("[data-profit-orders]")).toBeVisible();
    await expect(page.locator("[data-profit-orders] thead")).toBeHidden();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const wrap = await page.locator("[data-profit-orders]").evaluate((el) => el.parentElement.scrollWidth - el.parentElement.clientWidth);
    expect(wrap).toBeLessThanOrEqual(1);
  });
});
