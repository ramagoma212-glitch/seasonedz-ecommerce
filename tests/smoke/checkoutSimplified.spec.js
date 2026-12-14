// Simplified checkout: delivery first, minimal details per fulfilment
// method. Every order call is mocked, so no real order is created.
import { test, expect } from "@playwright/test";

const SLUG = "abc-colouring-book-for-kids-with-fun-facts";

async function mockOrders(page) {
  const calls = { orders: [] };
  await page.route("**/api/orders", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    calls.orders.push(route.request().postDataJSON());
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: { orderNumber: "SG-2026-SMPL", order: { orderNumber: "SG-2026-SMPL", paymentMethod: "BANK_TRANSFER", paymentStatus: "PENDING", status: "PENDING" } } }),
    });
  });
  return calls;
}

async function mockDeliverySettings(page, settings = { courierLockerFee: 60, courierDoorFee: 90, freeDeliveryThreshold: 350 }) {
  await page.route("**/api/delivery/settings", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: settings }) })
  );
}

async function goToCheckout(page) {
  await page.goto(`/product/${SLUG}`);
  await page.locator('[data-action="add-to-cart"]').click();
  await page.goto("/checkout");
  await expect(page.locator("#checkout-form")).toBeVisible();
}

async function fillContact(page) {
  await page.locator("#fullName").fill("Thandiwe Nkosi");
  await page.locator("#email").fill("thandiwe@example.com");
  await page.locator("#phone").fill("0821234567");
}

const submit = (page) => page.locator("#checkout-form [data-checkout-submit]").click();

test.describe("Simplified checkout", () => {
  test("sections run delivery, details, payment, with collection listed first", async ({ page }) => {
    await mockDeliverySettings(page);
    await goToCheckout(page);
    const legends = await page.locator("#checkout-form .checkout-section__label").allInnerTexts();
    expect(legends.map((text) => text.replace(/\s*\*$/, "").trim())).toEqual([
      "1. How would you like to get your order?",
      "2. Your details",
      "3. Payment",
    ]);
    await expect(page.locator('input[name="deliveryMethod"]').first()).toHaveValue("COLLECTION");
  });

  test("guest collection needs no address and sends none", async ({ page }) => {
    await mockDeliverySettings(page);
    const calls = await mockOrders(page);
    await goToCheckout(page);
    await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();

    await expect(page.locator("[data-delivery-address-fields]")).toBeHidden();
    for (const id of ["street", "suburb", "city", "province", "postalCode", "deliveryNotes"]) {
      await expect(page.locator(`#${id}`)).toBeHidden();
    }
    await expect(page.locator("[data-collection-fields]")).toContainText("we'll contact you by email or phone");
    expect(await page.locator('input[name="collectionCity"]').evaluateAll((els) => els.map((el) => el.value))).toEqual(["Pretoria", "Thohoyandou"]);
    await expect(page.locator('[data-delivery-method-fee="COLLECTION"]')).toHaveText("FREE");

    await fillContact(page);
    await page.locator('input[name="collectionCity"][value="Thohoyandou"]').check();
    await page.locator('input[name="paymentMethod"][value="bank-transfer"]').check();
    await submit(page);

    await expect(page).toHaveURL(/order-confirmation/);
    expect(calls.orders).toHaveLength(1);
    expect(calls.orders[0].deliveryMethod).toBe("COLLECTION");
    expect(calls.orders[0].collectionCity).toBe("Thohoyandou");
    expect(calls.orders[0].deliveryAddress).toBeUndefined();
  });

  test("registered customer collection is prefilled and submits", async ({ page }) => {
    await mockDeliverySettings(page);
    await page.route("**/api/customers/me", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: { customer: { id: "c1", firstName: "Lerato", lastName: "Mokoena", email: "lerato@example.com", phone: "0827654321" } } }) })
    );
    const calls = await mockOrders(page);
    await goToCheckout(page);
    await expect(page.locator("#fullName")).toHaveValue("Lerato Mokoena");
    await expect(page.locator("#email")).toHaveValue("lerato@example.com");

    await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
    await page.locator('input[name="collectionCity"][value="Pretoria"]').check();
    await page.locator('input[name="paymentMethod"][value="bank-transfer"]').check();
    await submit(page);
    await expect(page).toHaveURL(/order-confirmation/);
    expect(calls.orders[0].customer).toEqual({ firstName: "Lerato", lastName: "Mokoena", email: "lerato@example.com", phone: "0827654321" });
  });

  test("locker asks only for city and province", async ({ page }) => {
    await mockDeliverySettings(page);
    const calls = await mockOrders(page);
    await goToCheckout(page);
    await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
    await expect(page.locator("#city")).toBeVisible();
    await expect(page.locator("#province")).toBeVisible();
    await expect(page.locator("#street")).toBeHidden();
    await expect(page.locator("#postalCode")).toBeHidden();
    await expect(page.locator("[data-collection-fields]")).toBeHidden();

    await fillContact(page);
    await page.locator("#city").fill("Polokwane");
    await page.locator("#province").selectOption("Limpopo");
    await page.locator('input[name="paymentMethod"][value="bank-transfer"]').check();
    await submit(page);
    await expect(page).toHaveURL(/order-confirmation/);
    expect(calls.orders[0].deliveryAddress.city).toBe("Polokwane");
    expect(calls.orders[0].deliveryAddress.streetAddress).toBeFalsy();
    expect(calls.orders[0].collectionCity).toBeUndefined();
  });

  test("door delivery validates the address and uses autofill hints", async ({ page }) => {
    await mockDeliverySettings(page);
    const calls = await mockOrders(page);
    await goToCheckout(page);
    await page.locator('input[name="deliveryMethod"][value="COURIER_DOOR"]').check();
    await expect(page.locator("#street")).toHaveAttribute("autocomplete", "address-line1");
    await expect(page.locator("#postalCode")).toHaveAttribute("inputmode", "numeric");
    await expect(page.locator('label[for="street"] .form-field__required')).toBeVisible();
    await expect(page.locator('label[for="street"] .form-field__optional')).toHaveCount(0);

    await fillContact(page);
    await page.locator("#city").fill("Pretoria");
    await page.locator("#province").selectOption("Gauteng");
    await page.locator("#postalCode").fill("12");
    await page.locator('input[name="paymentMethod"][value="bank-transfer"]').check();
    await submit(page);

    await expect(page.locator('[data-error-for="street"]')).toHaveText("Street address is required.");
    await expect(page.locator('[data-error-for="postalCode"]')).toHaveText("Postal code must be 4 digits.");
    await expect(page.locator("#street")).toBeFocused();
    expect(calls.orders).toHaveLength(0);
  });

  test("switching from door to collection clears hidden-field errors and sends no stale address", async ({ page }) => {
    await mockDeliverySettings(page);
    const calls = await mockOrders(page);
    await goToCheckout(page);
    await page.locator('input[name="deliveryMethod"][value="COURIER_DOOR"]').check();
    await page.locator("#street").fill("12 Church Street");
    await page.locator("#city").fill("Pretoria");
    await submit(page);
    await expect(page.locator('[data-error-for="suburb"]')).not.toHaveText("");

    await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
    await expect(page.locator('[data-error-for="suburb"]')).toHaveText("");
    await expect(page.locator('[data-error-for="city"]')).toHaveText("");

    await fillContact(page);
    await page.locator('input[name="collectionCity"][value="Pretoria"]').check();
    await page.locator('input[name="paymentMethod"][value="bank-transfer"]').check();
    await submit(page);
    await expect(page).toHaveURL(/order-confirmation/);
    expect(calls.orders).toHaveLength(1);
    expect(calls.orders[0].deliveryAddress).toBeUndefined();
  });

  test("delivery fees and the total come from the live admin settings", async ({ page }) => {
    await mockDeliverySettings(page, { courierLockerFee: 75, courierDoorFee: 110, freeDeliveryThreshold: 5000 });
    await goToCheckout(page);
    await expect(page.locator('[data-delivery-method-fee="COURIER_LOCKER"]')).toHaveText("R75.00");
    await expect(page.locator('[data-delivery-method-fee="COURIER_DOOR"]')).toHaveText("R110.00");
    await expect(page.locator("[data-checkout-total]")).toHaveText("select a delivery option");

    await page.locator('input[name="deliveryMethod"][value="COURIER_DOOR"]').check();
    await expect(page.locator("[data-order-summary-delivery-value]")).toHaveText("R110.00");
    const summaryTotal = await page.locator("[data-order-summary-total-value]").innerText();
    await expect(page.locator("[data-checkout-total]")).toHaveText(summaryTotal);

    await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
    await expect(page.locator("[data-order-summary-delivery-value]")).toHaveText("FREE");
  });

  test("empty submit focuses the delivery choice first and shows clear messages", async ({ page }) => {
    await mockDeliverySettings(page);
    const calls = await mockOrders(page);
    await goToCheckout(page);
    await submit(page);
    await expect(page.locator('[data-error-for="deliveryMethod"]')).toHaveText("Please select a delivery method.");
    await expect(page.locator('[data-error-for="email"]')).toHaveText("Email address is required.");
    await expect(page.locator('input[name="deliveryMethod"]').first()).toBeFocused();
    expect(calls.orders).toHaveLength(0);

    await page.keyboard.press("Space");
    await expect(page.locator('input[name="deliveryMethod"][value="COLLECTION"]')).toBeChecked();
    await expect(page.locator("[data-collection-fields]")).toBeVisible();
  });

  test("one clear button: Pay securely with PayFast, or Place order for bank transfer", async ({ page }) => {
    await mockDeliverySettings(page);
    await goToCheckout(page);
    const button = page.locator("[data-checkout-submit]");
    const payfast = page.locator('input[name="paymentMethod"][value="payfast"]');
    // PayFast is listed first; with PayFast switched off in this build, bank transfer is pre-selected.
    await expect(page.locator('input[name="paymentMethod"]').first()).toHaveAttribute("value", "payfast");
    await expect(page.locator('input[name="paymentMethod"][value="bank-transfer"]')).toBeChecked();
    await expect(button).toHaveText("Place order");
    await payfast.evaluate((el) => { el.disabled = false; });
    await payfast.check();
    await expect(button).toHaveText("Pay securely with PayFast");
    await page.locator('input[name="paymentMethod"][value="bank-transfer"]').check();
    await expect(button).toHaveText("Place order");
  });

  test("discount code sits behind a Have a discount code? toggle", async ({ page }) => {
    await mockDeliverySettings(page);
    await goToCheckout(page);
    const toggle = page.locator("[data-coupon-toggle]");
    await expect(toggle.locator("summary")).toHaveText("Have a discount code?");
    await expect(page.locator("#couponCodeInput")).toBeHidden();
    await toggle.locator("summary").click();
    await expect(page.locator("#couponCodeInput")).toBeVisible();
  });

  test("320px phone: no horizontal scroll, collection flow fits", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await mockDeliverySettings(page);
    await goToCheckout(page);
    await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
    await page.screenshot({ path: "test-results/checkout-mobile-320.png", fullPage: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test("desktop screenshot", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockDeliverySettings(page);
    await goToCheckout(page);
    await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
    await page.screenshot({ path: "test-results/checkout-desktop.png", fullPage: true });
  });
});
