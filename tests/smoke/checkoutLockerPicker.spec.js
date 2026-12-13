// Milestone 206: checkout locker picker. Every API call is mocked, so no
// real order is created and Courier Guy is never contacted.
import { test, expect } from "@playwright/test";

const SLUG = "abc-colouring-book-for-kids-with-fun-facts";
const LOCKERS = [
  { id: "LKR-01", provider: "tcg-locker", name: "Menlyn Maine Locker", address: "Aramist Ave, Waterkloof Glen, Pretoria, 0181", token: "1765648800000.aaaa" },
  { id: "LKR-02", provider: "tcg-locker", name: "Hatfield Plaza Locker", address: "Burnett St, Hatfield, Pretoria, 0083", token: "1765648800000.bbbb" },
];

async function setup(page, { available = true } = {}) {
  const calls = { orders: [], searches: [] };
  await page.route("**/api/delivery/settings", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: { courierLockerFee: 60, courierDoorFee: 90, freeDeliveryThreshold: 350 } }) })
  );
  await page.route("**/api/delivery/lockers/availability", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: { available } }) })
  );
  await page.route("**/api/delivery/lockers?*", (route) => {
    calls.searches.push(new URL(route.request().url()).searchParams.get("q"));
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: { lockers: LOCKERS } }) });
  });
  await page.route("**/api/orders", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    calls.orders.push(route.request().postDataJSON());
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: { orderNumber: "SG-2026-LKR1", order: { orderNumber: "SG-2026-LKR1", paymentMethod: "BANK_TRANSFER", paymentStatus: "PENDING", status: "PENDING" } } }),
    });
  });
  await page.goto(`/product/${SLUG}`);
  await page.locator('[data-action="add-to-cart"]').click();
  await page.goto("/checkout");
  await expect(page.locator("#checkout-form")).toBeVisible();
  return calls;
}

async function fillDetails(page) {
  await page.locator("#firstName").fill("Thandiwe");
  await page.locator("#lastName").fill("Nkosi");
  await page.locator("#email").fill("thandiwe@example.com");
  await page.locator("#phone").fill("0821234567");
  await page.locator('input[name="paymentMethod"][value="bank-transfer"]').check();
}

test.describe("Checkout locker picker", () => {
  test("when switched on, locker delivery asks for a locker instead of city and province", async ({ page }) => {
    await setup(page);
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await expect(page.locator("[data-locker-picker]")).toBeVisible();
    await expect(page.locator("#city")).toBeHidden();
    await expect(page.locator("#province")).toBeHidden();

    await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
    await expect(page.locator("[data-locker-picker]")).toBeHidden();
  });

  test("submitting without a locker shows a clear message and creates no order", async ({ page }) => {
    const calls = await setup(page);
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await fillDetails(page);
    await page.locator("[data-checkout-submit]").click();
    await expect(page.locator('[data-error-for="lockerId"]')).toHaveText("Please choose a Courier Guy locker.");
    await expect(page.locator("[data-locker-search]")).toBeFocused();
    expect(calls.orders).toHaveLength(0);
  });

  test("Enter in the search box searches and never submits the order", async ({ page }) => {
    const calls = await setup(page);
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await fillDetails(page);
    await page.locator("[data-locker-search]").fill("Pretoria");
    await page.locator("[data-locker-search]").press("Enter");
    await expect(page.locator(".locker-option")).toHaveCount(2);
    expect(calls.searches).toContain("Pretoria");
    expect(calls.orders).toHaveLength(0);
  });

  test("a chosen locker is sent with the order, and no address is sent", async ({ page }) => {
    const calls = await setup(page);
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await fillDetails(page);
    await page.locator("[data-locker-search]").fill("Hatfield");
    await page.locator('[data-action="search-lockers"]').click();
    await page.locator('input[name="lockerChoice"][value="LKR-02"]').check();
    await page.locator("[data-checkout-submit]").click();

    await expect(page).toHaveURL(/order-confirmation/);
    expect(calls.orders).toHaveLength(1);
    // Milestone 206.9: the search's signature goes back with the chosen locker.
    expect(calls.orders[0].lockerPickupPoint).toEqual({ id: "LKR-02", name: "Hatfield Plaza Locker", provider: "tcg-locker", address: "Burnett St, Hatfield, Pretoria, 0083", token: "1765648800000.bbbb" });
    expect(calls.orders[0].deliveryAddress).toBeUndefined();
  });

  test("when switched off, checkout keeps the city and province fallback", async ({ page }) => {
    const calls = await setup(page, { available: false });
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await expect(page.locator("[data-locker-picker]")).toHaveCount(0);
    await expect(page.locator("#city")).toBeVisible();
    await fillDetails(page);
    await page.locator("#city").fill("Polokwane");
    await page.locator("#province").selectOption("Limpopo");
    await page.locator("[data-checkout-submit]").click();
    await expect(page).toHaveURL(/order-confirmation/);
    expect(calls.orders[0].deliveryAddress.city).toBe("Polokwane");
    expect(calls.orders[0].lockerPickupPoint).toBeUndefined();
  });

  test("locker search results fit a 320px phone", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await setup(page);
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await page.locator("[data-locker-search]").fill("Pretoria");
    await page.locator('[data-action="search-lockers"]').click();
    await expect(page.locator(".locker-option")).toHaveCount(2);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.locator("[data-locker-picker]").screenshot({ path: "test-results/m206-locker-picker-320.png" });
  });
});
