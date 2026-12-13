// Milestone 206.11: what a customer sees for a locker order and for an
// order sent as separate shipments. Every API call is mocked.
import { test, expect } from "@playwright/test";

function tracking(overrides = {}) {
  return {
    orderNumber: "SG-2026-LKR9",
    createdAt: new Date().toISOString(),
    status: "PROCESSING",
    paymentStatus: "PAID",
    paymentMethod: "PAYFAST",
    fulfilmentStatus: "PACKING",
    shippingStatus: "PACKING",
    deliveryMethod: "COURIER_LOCKER",
    deliveryCity: null,
    deliveryProvince: null,
    collectionCity: null,
    lockerName: "Hatfield Plaza Locker",
    trackingSteps: [
      { key: "placed", label: "Order Placed", isComplete: true, isCurrent: false, isPending: false },
      { key: "processing", label: "Processing", isComplete: false, isCurrent: true, isPending: false },
    ],
    trackingSource: "courier-guy-automatic",
    hasPhysicalItems: true,
    hasDigitalItems: false,
    isDigitalOnly: false,
    ...overrides,
  };
}

async function openTracking(page, data) {
  await page.route(`**/api/orders/${data.orderNumber}/tracking`, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, message: "OK", data }) })
  );
  await page.goto(`/track-order?order=${data.orderNumber}`);
}

test.describe("Track Order: delivery destination", () => {
  test("a locker order chosen with the picker shows its locker, never a bare comma", async ({ page }) => {
    await openTracking(page, tracking());
    const body = page.locator(".tracking-result");
    await expect(body).toContainText("Courier Guy locker: Hatfield Plaza Locker");
    await expect(body).not.toContainText("Delivering To, ");
  });

  test("a door order shows its city and province; nothing known shows To be confirmed", async ({ page }) => {
    await openTracking(page, tracking({ orderNumber: "SG-2026-DR01", deliveryMethod: "COURIER_DOOR", lockerName: null, deliveryCity: "Pretoria", deliveryProvince: "Gauteng" }));
    await expect(page.locator(".tracking-result")).toContainText("Pretoria, Gauteng");
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await openTracking(page, tracking({ orderNumber: "SG-2026-DR02", deliveryMethod: "COURIER_DOOR", lockerName: null }));
    await expect(page.locator(".tracking-result")).toContainText("To be confirmed");
  });
});

test.describe("Account order detail: locker and separate shipments", () => {
  test("shows the chosen locker and one tracking number per shipment", async ({ page }) => {
    await page.route("**/api/customers/orders/SG-2026-LKR9", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          message: "OK",
          data: {
            order: {
              orderNumber: "SG-2026-LKR9",
              status: "PROCESSING",
              paymentStatus: "PAID",
              paymentMethod: "PAYFAST",
              subtotal: 400,
              deliveryFee: 0,
              discountTotal: 0,
              total: 400,
              createdAt: new Date().toISOString(),
              customer: { firstName: "Test", lastName: "Customer", email: "test@example.invalid", phone: "0821234567" },
              deliveryMethod: "COURIER_LOCKER",
              collectionCity: null,
              deliveryAddress: { streetAddress: "", suburb: "", city: "", province: "", postalCode: "", country: "South Africa", deliveryNotes: null },
              locker: { name: "Hatfield Plaza Locker", address: "Burnett St, Hatfield, Pretoria, 0083" },
              items: [{ productName: "Mock Book", productSlug: "mock-book", quantity: 2, unitPrice: 200, lineTotal: 400, imageUrl: null }],
              shipping: {
                status: "SHIPPED",
                courierName: "The Courier Guy",
                trackingNumber: null,
                trackingUrl: null,
                estimatedDelivery: null,
                shippedAt: null,
                deliveredAt: null,
                shipments: [
                  { trackingNumber: "TCG901", trackingUrl: null },
                  { trackingNumber: "TCG902", trackingUrl: "https://example.invalid/track/TCG902" },
                ],
              },
              hasPhysicalItems: true,
              hasDigitalItems: false,
              isDigitalOnly: false,
            },
          },
        }),
      })
    );
    await page.goto("/account/orders/SG-2026-LKR9");
    await expect(page.locator("[data-account-locker]")).toContainText("Hatfield Plaza Locker");
    await expect(page.locator(".order-confirmation__card", { hasText: "Your Locker" })).not.toContainText("Area");
    const shipments = page.locator("[data-account-shipment]");
    await expect(shipments).toHaveCount(2);
    await expect(shipments.nth(0)).toContainText("Shipment 1 of 2");
    await expect(shipments.nth(0)).toContainText("TCG901");
    await expect(shipments.nth(1).locator("a")).toHaveAttribute("href", "https://example.invalid/track/TCG902");
  });
});
