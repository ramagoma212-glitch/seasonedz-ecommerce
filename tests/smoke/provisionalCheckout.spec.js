// Milestone 207: provisional PayFast checkout in the browser. Every backend
// call is mocked with the real response shapes, and the PayFast process URL
// is intercepted, so no real order, payment or email is ever created.
import { test, expect } from "@playwright/test";

const SLUG = "abc-colouring-book-for-kids-with-fun-facts";
const ORDER_NUMBER = "SG-2026-PROV";
const TOKEN = "test-checkout-token-abcdefghijklmnopqrstuvwxyz";
const PROCESS_URL = "https://sandbox.payfast.co.za/eng/process";

const ORDER_CREATED = {
  success: true,
  message: "Order created successfully",
  data: {
    orderNumber: ORDER_NUMBER,
    order: { orderNumber: ORDER_NUMBER, paymentMethod: "PAYFAST", paymentStatus: "PENDING", status: "PENDING", total: 160 },
    checkout: { provisional: true, token: TOKEN, reservationExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() },
  },
};

const INITIATE_OK = {
  success: true,
  message: "PayFast payment prepared successfully",
  data: { processUrl: PROCESS_URL, method: "POST", fields: { merchant_id: "10000100", m_payment_id: `${ORDER_NUMBER}-A1`, amount: "160.00", signature: "testsignature" } },
};

function statusBody(overrides) {
  return {
    success: true,
    message: "OK",
    data: {
      orderNumber: ORDER_NUMBER,
      state: "AWAITING_PAYMENT",
      orderStatus: "PENDING",
      paymentStatus: "PENDING",
      total: 160,
      reservationExpiresAt: null,
      latestAttempt: null,
      canStartNewPayment: false,
      message: "We are still confirming your payment with PayFast.",
      purchasedItems: [],
      ...overrides,
    },
  };
}

async function mockBackend(page, { status = statusBody({}) } = {}) {
  const calls = { orders: [], initiate: [], status: [], release: [], payfastPost: null };
  await page.route("**/api/orders", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    calls.orders.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(ORDER_CREATED) });
  });
  await page.route("**/api/payments/payfast/initiate", async (route) => {
    calls.initiate.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(INITIATE_OK) });
  });
  await page.route(`**/api/checkout/${ORDER_NUMBER}/status`, async (route) => {
    calls.status.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(status) });
  });
  await page.route(`**/api/checkout/${ORDER_NUMBER}/release`, async (route) => {
    calls.release.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, message: "OK", data: { released: true } }) });
  });
  await page.route(`**/api/orders/${ORDER_NUMBER}**`, (route) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ success: false, message: "Not found" }) }));
  await page.route(`${PROCESS_URL}**`, async (route) => {
    calls.payfastPost = { body: route.request().postData() };
    await route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>PayFast sandbox stub</body></html>" });
  });
  return calls;
}

async function checkoutWithPayfast(page) {
  await page.goto(`/product/${SLUG}`);
  await page.locator('[data-action="add-to-cart"]').click();
  await page.goto("/checkout");
  await page.locator("#firstName").fill("Thandiwe");
  await page.locator("#lastName").fill("Nkosi");
  await page.locator("#email").fill("thandiwe@example.com");
  await page.locator("#phone").fill("0821234567");
  await page.locator('input[name="deliveryMethod"][value="COLLECTION"]').check();
  const city = page.locator('select[name="collectionCity"]');
  if (await city.count()) await city.selectOption({ index: 1 });
  else await page.locator('input[name="collectionCity"]').first().check();
  const radio = page.locator('input[name="paymentMethod"][value="payfast"]');
  await radio.evaluate((el) => { el.disabled = false; });
  await radio.check();
  await page.locator('#checkout-form button[type="submit"]').click();
}

// Wait until the browser has actually landed on the (stubbed) PayFast page,
// so the next navigation does not race it.
async function reachedPayfast(page, calls) {
  await expect.poll(() => calls.payfastPost).not.toBeNull();
  await page.waitForURL(`${PROCESS_URL}**`);
}

const cartQuantity = (page) => page.evaluate(() => (JSON.parse(localStorage.getItem("seasonedz_cart") || "[]")[0]?.quantity ?? 0));

async function setCartQuantity(page, quantity) {
  await page.evaluate((q) => {
    const cart = JSON.parse(localStorage.getItem("seasonedz_cart") || "[]");
    cart[0].quantity = q;
    localStorage.setItem("seasonedz_cart", JSON.stringify(cart));
  }, quantity);
}

test.describe("Provisional PayFast checkout (Milestone 207)", () => {
  test("the cart is kept when PayFast opens, and initiation carries the checkout token", async ({ page }) => {
    const calls = await mockBackend(page);
    await checkoutWithPayfast(page);
    await reachedPayfast(page, calls);
    expect(calls.orders).toHaveLength(1);
    expect(calls.initiate).toEqual([{ orderNumber: ORDER_NUMBER, context: "checkout", checkoutToken: TOKEN }]);
    expect(calls.payfastPost.body).toContain(`m_payment_id=${ORDER_NUMBER}-A1`);

    await page.goto("/cart");
    expect(await cartQuantity(page)).toBe(1);
  });

  test("an unsuccessful payment offers Try again, which releases the old checkout and restores the details", async ({ page }) => {
    const calls = await mockBackend(page, {
      status: statusBody({ latestAttempt: { status: "CANCELLED", initiatedAt: new Date().toISOString() }, canStartNewPayment: true, message: "Your last payment attempt was not completed. You can try again." }),
    });
    await checkoutWithPayfast(page);
    await reachedPayfast(page, calls);

    await page.goto(`/payment-cancelled?orderNumber=${ORDER_NUMBER}`);
    await expect(page.getByText("You have not been charged for this attempt.")).toBeVisible();
    expect(calls.status.at(-1)).toEqual({ checkoutToken: TOKEN, returned: "cancel" });
    expect(await cartQuantity(page)).toBe(1);

    await page.locator('[data-action="provisional-try-again"]').click();
    await expect(page).toHaveURL(/\/checkout$/);
    expect(calls.release).toEqual([{ checkoutToken: TOKEN }]);
    await expect(page.locator("#firstName")).toHaveValue("Thandiwe");
    await expect(page.locator("#email")).toHaveValue("thandiwe@example.com");
    await expect(page.locator("[data-provisional-banner]")).toHaveCount(0);
  });

  test("a payment still being confirmed never offers Try again", async ({ page }) => {
    const calls = await mockBackend(page, { status: statusBody({ latestAttempt: { status: "INITIATED", initiatedAt: new Date().toISOString() } }) });
    await checkoutWithPayfast(page);
    await reachedPayfast(page, calls);

    await page.goto(`/payment-cancelled?orderNumber=${ORDER_NUMBER}`);
    await expect(page.getByText("We are confirming your payment")).toBeVisible();
    await expect(page.locator('[data-action="provisional-try-again"]')).toHaveCount(0);

    await page.goto("/checkout");
    await expect(page.locator("[data-provisional-banner]")).toContainText(`You started paying for order ${ORDER_NUMBER}`);
  });

  test("a payment under review never offers Try again", async ({ page }) => {
    const calls = await mockBackend(page, { status: statusBody({ state: "PAYMENT_EXCEPTION", message: "We received a payment for this order that our team needs to check." }) });
    await checkoutWithPayfast(page);
    await reachedPayfast(page, calls);
    await page.goto(`/payment-failed?orderNumber=${ORDER_NUMBER}`);
    await expect(page.getByText("Your payment is being reviewed")).toBeVisible();
    await expect(page.locator('[data-action="provisional-try-again"]')).toHaveCount(0);
  });

  test("a confirmed payment takes out only the purchased quantity, once", async ({ page }) => {
    const calls = await mockBackend(page, {
      status: statusBody({ state: "CONFIRMED", orderStatus: "CONFIRMED", paymentStatus: "PAID", purchasedItems: [{ productSlug: SLUG, variantId: null, quantity: 1 }], message: "Paid." }),
    });
    await checkoutWithPayfast(page);
    await reachedPayfast(page, calls);

    await page.goto("/cart");
    await setCartQuantity(page, 3);
    await page.goto(`/payment-success?orderNumber=${ORDER_NUMBER}`);
    await expect(page.getByRole("heading", { name: "Payment Confirmed" })).toBeVisible();
    expect(calls.status.at(-1)).toEqual({ checkoutToken: TOKEN, returned: "success" });
    expect(await cartQuantity(page)).toBe(2);

    // A reload (or a second tab) must not take the quantity out again.
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [
      "seasonedz_provisional_checkout",
      JSON.stringify({ orderNumber: ORDER_NUMBER, token: TOKEN, reservationExpiresAt: null, createdAt: new Date().toISOString() }),
    ]);
    await page.goto(`/payment-success?orderNumber=${ORDER_NUMBER}`);
    await expect(page.getByRole("heading", { name: "Payment Confirmed" })).toBeVisible();
    expect(await cartQuantity(page)).toBe(2);
  });
});
