// Milestone 206: checkout locker picker. Every API call is mocked, so no
// real order is created and Courier Guy is never contacted.
import { test, expect } from "@playwright/test";

const SLUG = "abc-colouring-book-for-kids-with-fun-facts";
const LOCKERS = [
  { id: "LKR-01", provider: "tcg-locker", name: "Menlyn Maine Locker", address: "Aramist Ave, Waterkloof Glen, Pretoria, 0181", token: "1765648800000.aaaa" },
  { id: "LKR-02", provider: "tcg-locker", name: "Hatfield Plaza Locker", address: "Burnett St, Hatfield, Pretoria, 0083", token: "1765648800000.bbbb" },
];

// Milestone 206.10: a fresh signature (the picker keeps a pick for this tab
// only while its signature is under 47 hours old).
const FRESH = (letter) => `${Date.now()}.${letter.repeat(64)}`;
const MANY = Array.from({ length: 12 }, (_, i) => ({
  id: `CG${100 + i}`,
  provider: "tcg-locker",
  name: `Locker ${i + 1}`,
  address: `${i + 1} Main Rd, Hatfield, Pretoria, 0083`,
  token: FRESH(String.fromCharCode(97 + (i % 6))),
}));
const PROCESS_URL = "https://sandbox.payfast.co.za/eng/process";

async function setup(page, { available = true, lockers = LOCKERS, orderResult = null, payfast = false } = {}) {
  const calls = { orders: [], searches: [], initiate: [], payfastPost: null };
  await page.route("**/api/delivery/settings", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: { courierLockerFee: 60, courierDoorFee: 90, freeDeliveryThreshold: 350 } }) })
  );
  await page.route("**/api/delivery/lockers/availability", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: { available } }) })
  );
  await page.route("**/api/delivery/lockers?*", (route) => {
    calls.searches.push(new URL(route.request().url()).searchParams.get("q"));
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: { lockers } }) });
  });
  await page.route("**/api/orders", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    calls.orders.push(route.request().postDataJSON());
    if (orderResult) return route.fulfill({ status: orderResult.status, contentType: "application/json", body: JSON.stringify(orderResult.body) });
    const paymentMethod = payfast ? "PAYFAST" : "BANK_TRANSFER";
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: { orderNumber: "SG-2026-LKR1", order: { orderNumber: "SG-2026-LKR1", paymentMethod, paymentStatus: "PENDING", status: "PENDING" } } }),
    });
  });
  await page.route("**/api/payments/payfast/initiate", async (route) => {
    calls.initiate.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: { processUrl: PROCESS_URL, method: "POST", fields: { m_payment_id: "SG-2026-LKR1", amount: "160.00", signature: "testsignature" } } }),
    });
  });
  await page.route(`${PROCESS_URL}**`, async (route) => {
    calls.payfastPost = { method: route.request().method(), body: route.request().postData() };
    await route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>PayFast sandbox stub</body></html>" });
  });
  await page.goto(`/product/${SLUG}`);
  await page.locator('[data-action="add-to-cart"]').click();
  await page.goto("/checkout");
  await expect(page.locator("#checkout-form")).toBeVisible();
  return calls;
}

async function fillDetails(page, { payment = "bank-transfer" } = {}) {
  await page.locator("#firstName").fill("Thandiwe");
  await page.locator("#lastName").fill("Nkosi");
  await page.locator("#email").fill("thandiwe@example.com");
  await page.locator("#phone").fill("0821234567");
  const radio = page.locator(`input[name="paymentMethod"][value="${payment}"]`);
  // Smoke builds switch PayFast off; the PayFast test turns the radio on.
  await radio.evaluate((el) => { el.disabled = false; });
  await radio.check();
}

async function searchFor(page, text) {
  await page.locator("[data-locker-search]").fill(text);
  await page.locator('[data-action="search-lockers"]').click();
  await expect(page.locator("[data-locker-status]")).toContainText("found");
}

const visibleOptions = (page) => page.locator("[data-locker-results] > li:not([hidden]) .locker-option");
const overflowX = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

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
  // --- Milestone 206.10 -------------------------------------------------

  test("206.10 shows the first five lockers, and Show more lockers adds five at a time", async ({ page }) => {
    await setup(page, { lockers: MANY });
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await expect(page.locator("[data-locker-search]")).toHaveAttribute("placeholder", "Suburb, town, postal code or locker name");
    await searchFor(page, "Hatfield");
    await expect(visibleOptions(page)).toHaveCount(5);
    await expect(page.locator("[data-locker-status]")).toHaveText("12 lockers found. Showing the closest 5. Pick one.");
    const more = page.locator('[data-action="show-more-lockers"]');
    await more.click();
    await expect(visibleOptions(page)).toHaveCount(10);
    await more.click();
    await expect(visibleOptions(page)).toHaveCount(12);
    await expect(more).toBeHidden();
    await expect(page.locator("[data-locker-status]")).toHaveText("Showing all 12 lockers. Pick one.");
  });

  test("206.10 five or fewer results need no Show more button", async ({ page }) => {
    await setup(page);
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await searchFor(page, "Pretoria");
    await expect(visibleOptions(page)).toHaveCount(2);
    await expect(page.locator('[data-action="show-more-lockers"]')).toBeHidden();
  });

  test("206.10 picking a locker folds the search into a summary; Change locker reopens it and the new pick is sent", async ({ page }) => {
    const calls = await setup(page, { lockers: MANY });
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await fillDetails(page);
    await searchFor(page, "Hatfield");
    await page.locator('input[name="lockerChoice"][value="CG101"]').check();

    const summary = page.locator("[data-locker-selected]");
    await expect(summary).toBeVisible();
    await expect(summary.locator("[data-locker-selected-name]")).toHaveText("Locker 2");
    await expect(summary.locator("[data-locker-selected-address]")).toHaveText("2 Main Rd, Hatfield, Pretoria, 0083");
    await expect(page.locator("[data-locker-search-panel]")).toBeHidden();
    await expect(page.locator('[data-action="change-locker"]')).toBeFocused();

    await page.locator('[data-action="change-locker"]').click();
    await expect(page.locator("[data-locker-search-panel]")).toBeVisible();
    await expect(summary).toBeHidden();
    await expect(page.locator("[data-locker-search]")).toBeFocused();
    await expect(page.locator('input[name="lockerChoice"]:checked')).toHaveCount(0);
    await expect(page.locator('input[name="lockerId"]')).toHaveValue("");

    // Changing and then not picking again is caught before any order.
    await page.locator("[data-checkout-submit]").click();
    await expect(page.locator('[data-error-for="lockerId"]')).toHaveText("Please choose a Courier Guy locker.");
    expect(calls.orders).toHaveLength(0);

    await page.locator('[data-action="show-more-lockers"]').click();
    await page.locator('input[name="lockerChoice"][value="CG107"]').check();
    await expect(summary.locator("[data-locker-selected-name]")).toHaveText("Locker 8");
    await page.locator("[data-checkout-submit]").click();
    await expect(page).toHaveURL(/order-confirmation/);
    expect(calls.orders).toHaveLength(1);
    expect(calls.orders[0].lockerPickupPoint).toEqual({ id: "CG107", name: "Locker 8", provider: "tcg-locker", address: "8 Main Rd, Hatfield, Pretoria, 0083", token: MANY[7].token });
  });

  test("206.10 switching delivery method keeps the picked locker, and other methods never send it", async ({ page }) => {
    const calls = await setup(page, { lockers: MANY });
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await fillDetails(page);
    await searchFor(page, "Hatfield");
    await page.locator('input[name="lockerChoice"][value="CG100"]').check();
    await expect(page.locator('[data-delivery-method-fee="COURIER_LOCKER"]')).toHaveText("R60.00");
    await expect(page.locator('[data-delivery-method-fee="COURIER_DOOR"]')).toHaveText("R90.00");

    await page.locator('input[name="deliveryMethod"][value="COURIER_DOOR"]').check();
    await expect(page.locator("[data-locker-picker]")).toBeHidden();
    await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await expect(page.locator("[data-locker-selected-name]")).toHaveText("Locker 1");
    await expect(page.locator("[data-locker-selected]")).toBeVisible();

    // Collection with a locker still remembered: no locker goes with it.
    await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
    const city = page.locator('select[name="collectionCity"]');
    if (await city.count()) await city.selectOption({ index: 1 });
    else await page.locator('input[name="collectionCity"]').first().check();
    await page.locator("[data-checkout-submit]").click();
    await expect(page).toHaveURL(/order-confirmation/);
    expect(calls.orders[0].deliveryMethod).toBe("COLLECTION");
    expect(calls.orders[0].lockerPickupPoint).toBeUndefined();
  });

  test("206.10 the picked locker survives leaving checkout and coming back, and is forgotten after the order", async ({ page }) => {
    const calls = await setup(page, { lockers: MANY });
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await searchFor(page, "Hatfield");
    await page.locator('input[name="lockerChoice"][value="CG103"]').check();
    const searchesBefore = calls.searches.length;

    await page.goto("/cart");
    await page.goto("/checkout");
    await expect(page.locator("#checkout-form")).toBeVisible();
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await expect(page.locator("[data-locker-selected-name]")).toHaveText("Locker 4");
    await expect(page.locator("[data-locker-search-panel]")).toBeHidden();

    await fillDetails(page);
    await page.locator("[data-checkout-submit]").click();
    await expect(page).toHaveURL(/order-confirmation/);
    expect(calls.searches).toHaveLength(searchesBefore);
    expect(calls.orders[0].lockerPickupPoint).toEqual({ id: "CG103", name: "Locker 4", provider: "tcg-locker", address: "4 Main Rd, Hatfield, Pretoria, 0083", token: MANY[3].token });
    expect(await page.evaluate(() => sessionStorage.getItem("seasonedz_checkout_locker"))).toBeNull();
  });

  test("206.10 a stored pick older than its signature allows is not restored", async ({ page }) => {
    await setup(page);
    await page.evaluate(() => {
      const old = Date.now() - 48 * 60 * 60 * 1000;
      sessionStorage.setItem("seasonedz_checkout_locker", JSON.stringify({ lockerId: "CG1", lockerName: "Old Locker", lockerProvider: "tcg-locker", lockerAddress: "", lockerToken: `${old}.${"a".repeat(64)}` }));
    });
    await page.goto("/checkout");
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await expect(page.locator("[data-locker-search-panel]")).toBeVisible();
    await expect(page.locator("[data-locker-selected]")).toBeHidden();
    await expect(page.locator('input[name="lockerId"]')).toHaveValue("");
  });

  test("206.10 a locker the server refuses reopens the search with its message, and nothing is ordered", async ({ page }) => {
    const message = "That locker isn't one from the locker search. Please search and choose your locker again.";
    const calls = await setup(page, { orderResult: { status: 400, body: { success: false, message } } });
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await fillDetails(page);
    await searchFor(page, "Hatfield");
    await page.locator('input[name="lockerChoice"][value="LKR-02"]').check();
    await page.locator("[data-checkout-submit]").click();

    await expect(page.locator('[data-error-for="lockerId"]')).toHaveText(message);
    await expect(page.locator("[data-locker-search-panel]")).toBeVisible();
    await expect(page.locator("[data-locker-selected]")).toBeHidden();
    await expect(page.locator('input[name="lockerId"]')).toHaveValue("");
    await expect(page).toHaveURL(/\/checkout/);
    expect(calls.orders).toHaveLength(1);
    expect(await page.evaluate(() => sessionStorage.getItem("seasonedz_checkout_locker"))).toBeNull();
  });

  test("206.10 keyboard: arrows move through lockers without folding, Enter picks and never submits", async ({ page }) => {
    const calls = await setup(page, { lockers: MANY });
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await fillDetails(page);
    await searchFor(page, "Hatfield");
    await page.locator('input[name="lockerChoice"][value="CG100"]').focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("[data-locker-search-panel]")).toBeVisible();
    await expect(page.locator('input[name="lockerChoice"][value="CG102"]')).toBeChecked();
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-locker-selected-name]")).toHaveText("Locker 3");
    expect(calls.orders).toHaveLength(0);
  });

  test("206.11 the same search is not run twice, so a locker picked meanwhile stays picked", async ({ page }) => {
    const calls = await setup(page, { lockers: MANY });
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await page.locator("[data-locker-search]").fill("Hatfield");
    // Let the typing search run on its own, then press Search for the same words.
    await expect(page.locator("[data-locker-status]")).toContainText("found", { timeout: 5000 });
    await page.locator("[data-locker-search]").focus();
    await page.locator("[data-locker-search]").press("Enter");
    await page.locator('[data-action="search-lockers"]').click();
    expect(calls.searches).toEqual(["Hatfield"]);
    // A different search still runs.
    await searchFor(page, "Pretoria");
    expect(calls.searches).toEqual(["Hatfield", "Pretoria"]);
  });

  test("206.10 a locker order paid by PayFast still initiates PayFast with the same order", async ({ page }) => {
    const calls = await setup(page, { lockers: MANY, payfast: true });
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await fillDetails(page, { payment: "payfast" });
    await searchFor(page, "Hatfield");
    await page.locator('input[name="lockerChoice"][value="CG100"]').check();
    await page.locator("[data-checkout-submit]").click();
    await expect.poll(() => calls.payfastPost).not.toBeNull();
    expect(calls.orders).toHaveLength(1);
    expect(calls.orders[0].paymentMethod).toBe("PAYFAST");
    expect(calls.orders[0].lockerPickupPoint.id).toBe("CG100");
    expect(calls.initiate).toEqual([{ orderNumber: "SG-2026-LKR1", context: "checkout" }]);
    expect(calls.payfastPost.body).toContain("m_payment_id=SG-2026-LKR1");
  });

  for (const viewport of [{ width: 320, height: 720 }, { width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    test(`206.10 compact picker fits ${viewport.width}px, searching and picked`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await setup(page, { lockers: MANY });
      await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
      await searchFor(page, "Hatfield");
      await expect(visibleOptions(page)).toHaveCount(5);
      expect(await overflowX(page)).toBeLessThanOrEqual(0);
      await page.locator("[data-locker-picker]").screenshot({ path: `test-results/m20610-locker-search-${viewport.width}.png` });
      await page.locator('input[name="lockerChoice"][value="CG100"]').check();
      await expect(page.locator("[data-locker-selected]")).toBeVisible();
      expect(await overflowX(page)).toBeLessThanOrEqual(0);
      await page.locator("[data-locker-picker]").screenshot({ path: `test-results/m20610-locker-picked-${viewport.width}.png` });
    });
  }
});
