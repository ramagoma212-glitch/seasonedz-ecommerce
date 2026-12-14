// Milestone 207: the simplified customer checkout. One page, a single
// "Full name" field, only the address a method really needs, optional
// extras folded away, one clear pay button, details kept for the session
// and remembered on the device only when the customer asks. Run on a desktop and a phone-sized screen. Every API call
// is mocked, so no real order is created.
import { test, expect } from "@playwright/test";

const SLUG = "abc-colouring-book-for-kids-with-fun-facts";
const LOCKER = { id: "LKR-01", provider: "tcg-locker", name: "Menlyn Maine Locker", address: "Aramist Ave, Waterkloof Glen, Pretoria, 0181", token: `${Date.now()}.${"a".repeat(64)}` };

async function setup(page) {
  const calls = { orders: [] };
  await page.route("**/api/delivery/settings", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: { courierLockerFee: 60, courierDoorFee: 90, freeDeliveryThreshold: 350 } }) })
  );
  await page.route("**/api/delivery/lockers/availability", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: { available: true } }) })
  );
  await page.route("**/api/delivery/lockers?*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: { lockers: [LOCKER] } }) })
  );
  await page.route("**/api/orders", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    calls.orders.push(route.request().postDataJSON());
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: { orderNumber: "SG-2026-ESSN", order: { orderNumber: "SG-2026-ESSN", paymentMethod: "BANK_TRANSFER", paymentStatus: "PENDING", status: "PENDING" } } }),
    });
  });
  return calls;
}

async function goToCheckout(page) {
  await page.goto(`/product/${SLUG}`);
  await page.locator('[data-action="add-to-cart"]').click();
  await page.goto("/checkout");
  await expect(page.locator("#checkout-form")).toBeVisible();
}

async function fillContact(page, name = "Thandiwe Nkosi") {
  await page.locator("#fullName").fill(name);
  await page.locator("#email").fill("thandiwe@example.com");
  await page.locator("#phone").fill("0821234567");
}

// Smoke builds switch PayFast off, so bank transfer is the pre-selected
// option there. These tests place bank transfer orders (mocked).
const submit = (page) => page.locator("#checkout-form [data-checkout-submit]").click();
const visibleRequiredMarks = (page) => page.locator("#checkout-form .form-field__required:visible").count();
const overflowX = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const screen of [
  { name: "desktop", use: { viewport: { width: 1280, height: 900 } } },
  { name: "mobile", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
]) {
  test.describe(`Checkout essentials (${screen.name})`, () => {
    test.use(screen.use);

    test("collection: 5 required answers, no address, one name field", async ({ page }) => {
      const calls = await setup(page);
      await goToCheckout(page);
      await expect(page.locator("#firstName")).toHaveCount(0);
      await expect(page.locator("#lastName")).toHaveCount(0);
      await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
      // Delivery method, collection location, full name, email, mobile.
      expect(await visibleRequiredMarks(page)).toBe(5);
      await expect(page.locator("#street")).toBeHidden();
      await page.locator('input[name="collectionCity"][value="Pretoria"]').check();
      await fillContact(page, "Thandiwe van der Merwe");
      expect(await overflowX(page)).toBeLessThanOrEqual(0);
      await submit(page);
      await expect(page).toHaveURL(/order-confirmation/);
      expect(calls.orders[0].customer).toEqual({ firstName: "Thandiwe", lastName: "van der Merwe", email: "thandiwe@example.com", phone: "0821234567" });
      expect(calls.orders[0].deliveryAddress).toBeUndefined();
    });

    test("locker: 5 required answers, the picked locker is the address", async ({ page }) => {
      const calls = await setup(page);
      await goToCheckout(page);
      await page.locator('input[name="deliveryMethod"][value="COURIER_LOCKER"]').check();
      // Delivery method, locker, full name, email, mobile.
      expect(await visibleRequiredMarks(page)).toBe(5);
      await expect(page.locator("#street")).toBeHidden();
      await expect(page.locator("#city")).toBeHidden();
      await page.locator("[data-locker-search]").fill("Menlyn");
      await page.locator('[data-action="search-lockers"]').click();
      await page.locator("[data-locker-results] .locker-option").first().click();
      await fillContact(page);
      expect(await overflowX(page)).toBeLessThanOrEqual(0);
      await submit(page);
      await expect(page).toHaveURL(/order-confirmation/);
      expect(calls.orders[0].lockerPickupPoint?.id).toBe("LKR-01");
      expect(calls.orders[0].deliveryAddress).toBeUndefined();
    });

    test("door: 9 required answers, phone-friendly keyboards and autofill, notes folded away", async ({ page }) => {
      const calls = await setup(page);
      await goToCheckout(page);
      await page.locator('input[name="deliveryMethod"][value="COURIER_DOOR"]').check();
      // Delivery method, street, suburb, city, province, postal code, full name, email, mobile.
      expect(await visibleRequiredMarks(page)).toBe(9);
      await expect(page.locator("#fullName")).toHaveAttribute("autocomplete", "name");
      await expect(page.locator("#email")).toHaveAttribute("inputmode", "email");
      await expect(page.locator("#phone")).toHaveAttribute("type", "tel");
      await expect(page.locator("#street")).toHaveAttribute("autocomplete", "address-line1");
      await expect(page.locator("#postalCode")).toHaveAttribute("inputmode", "numeric");
      await expect(page.locator("#deliveryNotes")).toBeHidden();
      await expect(page.getByText("Add delivery notes (optional)")).toBeVisible();
      await expect(page.locator("[data-coupon-toggle]")).not.toHaveAttribute("open", "");

      await page.locator("#street").fill("12 Colouring Lane");
      await page.locator("#suburb").fill("Sunnyside");
      await page.locator("#city").fill("Pretoria");
      await page.locator("#province").selectOption("Gauteng");
      await page.locator("#postalCode").fill("0002");
      await fillContact(page);
      await expect(page.locator("[data-checkout-total]")).toHaveText(/R\d+\.\d{2}/);
      expect(await overflowX(page)).toBeLessThanOrEqual(0);
      await submit(page);
      await expect(page).toHaveURL(/order-confirmation/);
      expect(calls.orders[0].deliveryAddress).toMatchObject({ streetAddress: "12 Colouring Lane", suburb: "Sunnyside", city: "Pretoria", province: "Gauteng", postalCode: "0002" });
    });
  });
}

test.describe("Checkout essentials", () => {
  test("a single word name asks for first and last name and places no order", async ({ page }) => {
    const calls = await setup(page);
    await goToCheckout(page);
    await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
    await page.locator('input[name="collectionCity"][value="Pretoria"]').check();
    await fillContact(page, "Thandiwe");
    await submit(page);
    await expect(page.locator('[data-error-for="fullName"]')).toHaveText("Please enter your first and last name.");
    expect(calls.orders).toHaveLength(0);
  });

  test("Remember my details is unticked by default; unticked, a new visit starts empty", async ({ page, context }) => {
    await setup(page);
    await goToCheckout(page);
    await expect(page.locator('input[name="rememberDetails"]')).not.toBeChecked();
    await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
    await page.locator('input[name="collectionCity"][value="Pretoria"]').check();
    await fillContact(page);
    await submit(page);
    await expect(page).toHaveURL(/order-confirmation/);

    // A new tab (a new browser session for this site's checkout).
    const next = await context.newPage();
    await setup(next);
    await goToCheckout(next);
    await expect(next.locator("#fullName")).toHaveValue("");
    await expect(next.locator("#email")).toHaveValue("");
    expect(await next.evaluate(() => Object.keys(localStorage).filter((key) => /checkout_draft|remembered_details/.test(key)))).toEqual([]);
  });

  test("ticked, a returning customer finds their details filled in, without the old notes", async ({ page, context }) => {
    await setup(page);
    await goToCheckout(page);
    await page.locator('input[name="deliveryMethod"][value="COURIER_DOOR"]').check();
    await page.locator("#street").fill("12 Colouring Lane");
    await page.locator("#suburb").fill("Sunnyside");
    await page.locator("#city").fill("Pretoria");
    await page.locator("#province").selectOption("Gauteng");
    await page.locator("#postalCode").fill("0002");
    await page.getByText("Add delivery notes (optional)").click();
    await page.locator("#deliveryNotes").fill("Gate code 1234");
    await fillContact(page);
    await page.locator('input[name="rememberDetails"]').check();
    await submit(page);
    await expect(page).toHaveURL(/order-confirmation/);

    const next = await context.newPage();
    await setup(next);
    await goToCheckout(next);
    await expect(next.locator("#fullName")).toHaveValue("Thandiwe Nkosi");
    await expect(next.locator("#email")).toHaveValue("thandiwe@example.com");
    await expect(next.locator("#phone")).toHaveValue("0821234567");
    await expect(next.locator('input[name="deliveryMethod"][value="COURIER_DOOR"]')).toBeChecked();
    await expect(next.locator("#street")).toHaveValue("12 Colouring Lane");
    await expect(next.locator("#province")).toHaveValue("Gauteng");
    await expect(next.locator("#deliveryNotes")).toHaveValue("");
    await expect(next.locator('input[name="rememberDetails"]')).toBeChecked();

    // Unticking it and ordering again forgets the details on this device.
    await next.locator('input[name="rememberDetails"]').uncheck();
    await next.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
    await next.locator('input[name="collectionCity"][value="Pretoria"]').check();
    await submit(next);
    await expect(next).toHaveURL(/order-confirmation/);
    expect(await next.evaluate(() => localStorage.getItem("seasonedz_remembered_details"))).toBeNull();
  });

  test("during the session, leaving checkout and coming back keeps everything typed", async ({ page }) => {
    await setup(page);
    await goToCheckout(page);
    await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
    await page.locator('input[name="collectionCity"][value="Pretoria"]').check();
    await fillContact(page);
    await page.goto("/shop");
    await page.goto("/checkout");
    await expect(page.locator("#fullName")).toHaveValue("Thandiwe Nkosi");
    await expect(page.locator("#phone")).toHaveValue("0821234567");
    await expect(page.locator('input[name="collectionCity"][value="Pretoria"]')).toBeChecked();
    // Nothing was kept on the device: the box was never ticked.
    expect(await page.evaluate(() => localStorage.getItem("seasonedz_remembered_details"))).toBeNull();
  });
});
