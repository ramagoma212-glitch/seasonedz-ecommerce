// Milestone 206: admin fulfilment panel, order views, Courier Settings and
// Courier Costs. Every admin API call is mocked; nothing reaches the
// backend, the database or Courier Guy.
import { test, expect } from "@playwright/test";

function envelope(data, message = "OK") {
  return JSON.stringify({ success: true, message, data });
}

function mockAdminAuth(page) {
  return page.route("**/api/admin/auth/me", (route) => route.fulfill({ status: 200, contentType: "application/json", body: envelope({ id: "admin-1", email: "owner@example.invalid", role: "ADMIN" }) }));
}

function fulfilment(overrides = {}) {
  return {
    parcel: null,
    parcelSource: null,
    parcelMeasurementsVerified: false,
    packagingProfileName: null,
    packagingWeightKg: null,
    contentsWeightGrams: null,
    autoPackagingNote: null,
    quote: null,
    zeroTotal: false,
    packagingProfileId: null,
    packagingCost: null,
    packedAt: null,
    readyForCollectionAt: null,
    courierEstimatedCost: null,
    dispatchApprovedAt: null,
    bookingInFlightAt: null,
    bookingOutcomeUncertain: false,
    locker: null,
    events: [],
    contents: { lines: [], knownWeightGrams: 0, contentsWeightGrams: null, missingCount: 0, unverifiedCount: 0, complete: true },
    costs: { deliveryCharged: 90, estimatedCourierCost: null, actualCourierCost: null, packagingCost: null, profitOrLoss: null, costExceedsCharge: false },
    canApproveDispatch: true,
    courier: { connected: true, bookingEnabled: true, autoBookingEnabled: false, lockerPickerEnabled: false, bookingCostLimit: 120 },
    ...overrides,
  };
}

function order(overrides = {}) {
  return {
    orderNumber: "SG-2026-FUL1",
    createdAt: "2026-12-13T08:00:00.000Z",
    customer: { firstName: "Thandiwe", lastName: "Nkosi", email: "thandiwe@example.com", phone: "0821234567" },
    deliveryMethod: "COURIER_DOOR",
    deliveryAddress: { streetAddress: "12 Church Street", suburb: "Arcadia", city: "Pretoria", province: "Gauteng", postalCode: "0083", country: "South Africa", deliveryNotes: null },
    collectionCity: null,
    locker: null,
    status: "CONFIRMED",
    paymentStatus: "PAID",
    fulfilmentStatus: "NOT_STARTED",
    paymentMethod: "PAYFAST",
    items: [{ productSlug: "abc", productName: "ABC Colouring Book", sku: null, quantity: 1, unitPrice: 100, lineTotal: 100, productType: "PHYSICAL" }],
    subtotal: 100,
    giftWrapTotal: 0,
    deliveryFee: 90,
    discountTotal: 0,
    total: 190,
    payment: { method: "PAYFAST", status: "PAID", amount: 190, provider: "PAYFAST", paidAt: "2026-12-13T08:01:00.000Z" },
    shipping: { status: "NOT_STARTED", courierName: null, trackingNumber: null, trackingUrl: null, estimatedDelivery: null, shippedAt: null, deliveredAt: null, courierShipmentId: null, courierBookedAt: null },
    hasPhysicalItems: true,
    hasDigitalItems: false,
    isDigitalOnly: false,
    fulfilment: fulfilment(),
    ...overrides,
  };
}

async function openOrder(page, orderData, { profiles = [] } = {}) {
  const calls = { parcel: [], quote: 0, book: [], reconcile: [], ready: 0, locker: [] };
  await mockAdminAuth(page);
  await page.route(`**/api/admin/orders/${orderData.orderNumber}`, (route) => route.fulfill({ status: 200, contentType: "application/json", body: envelope(orderData) }));
  await page.route(`**/api/admin/orders/${orderData.orderNumber}/status-history`, (route) => route.fulfill({ status: 200, contentType: "application/json", body: envelope({ statusHistory: [] }) }));
  await page.route("**/api/admin/courier/packaging-profiles", (route) => route.fulfill({ status: 200, contentType: "application/json", body: envelope({ profiles }) }));
  await page.route(`**/api/admin/orders/${orderData.orderNumber}/fulfilment/parcel`, (route) => {
    calls.parcel.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ packed: true }, "Parcel recorded and order confirmed packed.") });
  });
  await page.route(`**/api/admin/orders/${orderData.orderNumber}/courier/quote`, (route) => {
    calls.quote += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: envelope({ options: [{ serviceName: "Economy", serviceLevelCode: "ECO", serviceLevelId: "7", price: 95 }, { serviceName: "Overnight", serviceLevelCode: "OVN", serviceLevelId: "8", price: 160 }], bookingCostLimit: 120 }),
    });
  });
  await page.route(`**/api/admin/orders/${orderData.orderNumber}/courier/book`, (route) => {
    const body = route.request().postDataJSON();
    calls.book.push(body);
    if (body.serviceLevelCode === "OVN" && !body.confirmOverCostLimit) {
      return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ success: false, message: "The quoted cost R160.00 is above your booking cost limit of R120.00. Confirm the higher cost to continue.", errors: [{ field: "code", message: "COST_LIMIT" }] }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ orderNumber: orderData.orderNumber }) });
  });
  await page.route(`**/api/admin/orders/${orderData.orderNumber}/courier/reconcile`, (route) => {
    calls.reconcile.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: "application/json", body: envelope({}) });
  });
  await page.route(`**/api/admin/orders/${orderData.orderNumber}/fulfilment/ready-for-collection`, (route) => {
    calls.ready += 1;
    return route.fulfill({ status: 200, contentType: "application/json", body: envelope({}) });
  });
  await page.route(`**/api/admin/orders/${orderData.orderNumber}/courier/locker`, (route) => {
    calls.locker.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: "application/json", body: envelope({}) });
  });
  await page.goto(`/admin/orders/${orderData.orderNumber}`);
  await expect(page.locator(".admin-fulfilment")).toBeVisible();
  return calls;
}

test.describe("Admin fulfilment panel", () => {
  test("standard order: packaging and measurements are already filled in; packing is one click", async ({ page }) => {
    const calls = await openOrder(
      page,
      order({
        fulfilment: fulfilment({
          parcel: { weightKg: 0.168, lengthCm: 32, widthCm: 24, heightCm: 4 },
          parcelSource: "AUTO_STANDARD",
          parcelMeasurementsVerified: true,
          packagingProfileName: "A4 mailer",
          packagingWeightKg: 0.06,
          contentsWeightGrams: 108,
          autoPackagingNote: "Standard packaging for ABC Colouring Book.",
        }),
      })
    );
    await expect(page.locator(".admin-fulfilment__parcel")).toContainText("Chosen automatically (standard packaging)");
    await expect(page.locator(".admin-fulfilment__parcel")).toContainText("A4 mailer");
    await expect(page.locator(".admin-fulfilment__parcel")).toContainText("0.168 kg");
    await expect(page.locator(".admin-fulfilment__parcel")).toContainText("108 g + packaging 0.06 kg");
    await expect(page.locator("#fulfilmentWeight")).toBeHidden();
    await page.locator('[data-action="fulfilment-confirm-packed"]').click();
    await expect.poll(() => calls.parcel.length).toBe(1);
    expect(calls.parcel[0]).toEqual({ confirmPacked: true });
  });

  test("Milestone 206.2: an unverified A4 flyer estimate shows what is unknown, can be packed in one click, and can't be booked", async ({ page }) => {
    const note = "Standard packaging for all 1 item(s). Before booking: ABC Colouring Book: thickness unknown; Courier Guy A4 Flyer: empty weight unknown; Courier Guy A4 Flyer: packaging not verified yet.";
    const calls = await openOrder(
      page,
      order({
        fulfilment: fulfilment({
          parcel: null,
          parcelEstimate: { weightKg: null, lengthCm: 35, widthCm: 25, heightCm: null },
          parcelSource: "AUTO_STANDARD",
          parcelMeasurementsVerified: false,
          packagingProfileName: "Courier Guy A4 Flyer",
          contentsWeightGrams: 108,
          autoPackagingNote: note,
        }),
      })
    );
    const parcel = page.locator(".admin-fulfilment__parcel");
    await expect(parcel).toContainText("Courier Guy A4 Flyer");
    await expect(parcel).toContainText("Estimate, not verified");
    await expect(parcel).toContainText("35 cm × 25 cm");
    await expect(parcel.locator(".order-confirmation__row").filter({ hasText: "Packed weight" })).toContainText("Unknown");
    await expect(parcel.locator(".order-confirmation__row").filter({ hasText: "Packed height" })).toContainText("Unknown");
    await expect(page.locator(".admin-fulfilment__warning").first()).toContainText("thickness unknown");
    await expect(page.locator(".admin-fulfilment__stage")).toContainText("estimate until verified");
    await expect(page.locator('[data-action="fulfilment-recalculate"]')).toBeVisible();
    // Staff never type measurements for a standard order; the hand form stays folded away.
    await expect(page.locator("#fulfilmentWeight")).toBeHidden();
    await page.locator('[data-action="fulfilment-confirm-packed"]').click();
    await expect.poll(() => calls.parcel.length).toBe(1);
    expect(calls.parcel[0]).toEqual({ confirmPacked: true });
  });

  test("Milestone 206.2: a packed but unverified parcel says booking is blocked", async ({ page }) => {
    await openOrder(
      page,
      order({
        fulfilment: fulfilment({
          parcel: { weightKg: 0.13, lengthCm: 35, widthCm: 25, heightCm: 1.1 },
          parcelEstimate: { weightKg: 0.13, lengthCm: 35, widthCm: 25, heightCm: 1.1 },
          parcelSource: "AUTO_STANDARD",
          parcelMeasurementsVerified: false,
          packagingProfileName: "Courier Guy A4 Flyer",
          packedAt: "2026-12-13T09:00:00.000Z",
        }),
      })
    );
    await expect(page.locator(".admin-fulfilment__stage")).toContainText("Packed, measurements not verified");
    await expect(page.locator("[data-fulfilment-approve]")).toContainText("can't be booked");
  });

  test("Milestone 206.2: an order that doesn't fit one flyer is flagged for staff with the hand form open", async ({ page }) => {
    await openOrder(
      page,
      order({
        fulfilment: fulfilment({
          packagingNeedsStaff: true,
          autoPackagingNote: "Does not fit one Courier Guy A4 Flyer. The items stack 4.8 cm thick, which is too thick for one Courier Guy A4 Flyer (35 x 25 cm). Pack it in suitable packaging and enter the measured parcel.",
        }),
      })
    );
    await expect(page.locator(".admin-fulfilment__stage")).toContainText("Needs staff");
    await expect(page.locator(".admin-fulfilment__step").first()).toContainText("Does not fit one Courier Guy A4 Flyer");
    await expect(page.locator("#fulfilmentWeight")).toBeVisible();
  });

  test("exceptional order: the reason is shown, measurements are entered by hand, packaging can be chosen again", async ({ page }) => {
    const calls = await openOrder(page, order({ fulfilment: fulfilment({ autoPackagingNote: "12 Colour Rotating Wax Crayons has no verified weight, so the parcel must be weighed and entered by hand." }) }));
    await expect(page.locator(".admin-fulfilment__warning").first()).toContainText("has no verified weight");
    await expect(page.locator("#fulfilmentWeight")).toBeVisible();
    await page.route(`**/api/admin/orders/${"SG-2026-FUL1"}/fulfilment/auto-packaging`, (route) => {
      calls.recalc = (calls.recalc || 0) + 1;
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ applied: false }, "Still needs staff.") });
    });
    await page.locator('[data-action="fulfilment-recalculate"]').click();
    await expect.poll(() => calls.recalc).toBe(1);
  });

  test("a quote fetched automatically is shown without clicking", async ({ page }) => {
    await openOrder(
      page,
      order({
        fulfilment: fulfilment({
          parcel: { weightKg: 0.168, lengthCm: 32, widthCm: 24, heightCm: 4 },
          parcelSource: "AUTO_STANDARD",
          parcelMeasurementsVerified: true,
          packedAt: "2026-12-13T09:00:00.000Z",
          quote: { options: [{ serviceName: "Economy", serviceLevelCode: "ECO", serviceLevelId: "7", price: 95 }], quotedAt: "2026-12-13T08:02:00.000Z" },
        }),
      })
    );
    await expect(page.locator('input[name="fulfilmentService"]')).toHaveCount(1);
    await expect(page.locator('[data-action="fulfilment-quote"]')).toHaveText("Refresh quote");
  });

  test("awaiting packing: parcel fields start empty (no 0.3 kg default) and save the real values", async ({ page }) => {
    const calls = await openOrder(page, order());
    await expect(page.locator(".admin-fulfilment__stage")).toContainText("Awaiting packing");
    for (const id of ["#fulfilmentWeight", "#fulfilmentLength", "#fulfilmentWidth", "#fulfilmentHeight"]) {
      await expect(page.locator(id)).toHaveValue("");
    }
    await expect(page.locator('[data-action="fulfilment-quote"]')).toHaveCount(0);

    await page.locator("#fulfilmentWeight").fill("0.75");
    await page.locator("#fulfilmentLength").fill("32");
    await page.locator("#fulfilmentWidth").fill("24");
    await page.locator("#fulfilmentHeight").fill("4");
    await page.getByLabel("This order is packed, and these are the final weight and size").check();
    await page.locator("[data-fulfilment-parcel-form] button[type=submit]").click();
    await expect.poll(() => calls.parcel.length).toBe(1);
    expect(calls.parcel[0]).toMatchObject({ weightKg: "0.75", lengthCm: "32", widthCm: "24", heightCm: "4", confirmPacked: true });
  });

  test("choosing packaging fills its outside size only; the weight still has to come from the scale or the estimate", async ({ page }) => {
    await openOrder(page, order(), { profiles: [{ id: "prof1", name: "Single book mailer", packagingWeightKg: 0.045, lengthCm: 33, widthCm: 25, heightCm: 3, packagingCost: 6, isActive: true }] });
    await page.locator("#fulfilmentProfile").selectOption("prof1");
    await expect(page.locator("#fulfilmentLength")).toHaveValue("33");
    await expect(page.locator("#fulfilmentWeight")).toHaveValue("");
  });

  test("contents estimate: bundle parts listed, total from confirmed weights, 'Use estimate' adds the packaging", async ({ page }) => {
    const contents = {
      lines: [
        { label: "Little Hands, Big Faith New Testament", partOf: "New Testament Bible Colouring Book and 24 Acrylic Markers Bundle", quantity: 1, unitWeightGrams: 187, totalWeightGrams: 187, status: "verified" },
        { label: "Acrylic Paint Marker Set (24 Colours)", partOf: "New Testament Bible Colouring Book and 24 Acrylic Markers Bundle", quantity: 1, unitWeightGrams: 250, totalWeightGrams: 250, status: "verified" },
      ],
      knownWeightGrams: 437,
      contentsWeightGrams: 437,
      missingCount: 0,
      unverifiedCount: 0,
      complete: true,
    };
    await openOrder(page, order({ fulfilment: fulfilment({ contents }) }), { profiles: [{ id: "prof1", name: "A4 mailer box", packagingWeightKg: 0.12, lengthCm: 32, widthCm: 24, heightCm: 5, packagingCost: 8, isActive: true }] });
    await expect(page.locator(".admin-fulfilment__contents")).toContainText("437 g");
    await expect(page.locator(".admin-fulfilment__contents")).toContainText("in New Testament Bible Colouring Book and 24 Acrylic Markers Bundle");

    await page.locator('[data-action="fulfilment-use-estimate"]').click();
    await expect(page.locator("[data-fulfilment-estimate-note]")).toContainText("Choose the packaging first");
    await page.locator("#fulfilmentProfile").selectOption("prof1");
    await page.locator('[data-action="fulfilment-use-estimate"]').click();
    await expect(page.locator("#fulfilmentWeight")).toHaveValue("0.557");
    await expect(page.locator("#fulfilmentHeight")).toHaveValue("5");
  });

  test("missing product weights are flagged and leave the total unknown", async ({ page }) => {
    const contents = {
      lines: [
        { label: "ABC Colouring Book", partOf: "ABC Colouring Book and 12 Rotating Crayons Bundle", quantity: 1, unitWeightGrams: 108, totalWeightGrams: 108, status: "verified" },
        { label: "12 Colour Rotating Wax Crayons", partOf: "ABC Colouring Book and 12 Rotating Crayons Bundle", quantity: 1, unitWeightGrams: null, totalWeightGrams: null, status: "missing" },
      ],
      knownWeightGrams: 108,
      contentsWeightGrams: null,
      missingCount: 1,
      unverifiedCount: 0,
      complete: false,
    };
    await openOrder(page, order({ fulfilment: fulfilment({ contents }) }), { profiles: [{ id: "prof1", name: "A4 mailer box", packagingWeightKg: 0.12, lengthCm: 32, widthCm: 24, heightCm: 5, packagingCost: 8, isActive: true }] });
    await expect(page.locator(".admin-fulfilment__contents")).toContainText("at least 108 g");
    await expect(page.locator(".admin-fulfilment__contents .admin-badge--danger")).toHaveText("Not measured");
    await expect(page.locator('[data-action="fulfilment-use-estimate"]')).toHaveCount(0);
  });

  test("ready for dispatch: quote, then approve; above the cost limit needs an extra confirmation", async ({ page }) => {
    const calls = await openOrder(page, order({ fulfilment: fulfilment({ packedAt: "2026-12-13T09:00:00.000Z", parcelSource: "MANUAL", parcelMeasurementsVerified: true, parcel: { weightKg: 0.75, lengthCm: 32, widthCm: 24, heightCm: 4 } }) }));
    await expect(page.locator(".admin-fulfilment__stage")).toContainText("Ready for dispatch");
    await page.locator('[data-action="fulfilment-quote"]').click();
    await expect(page.locator('input[name="fulfilmentService"]')).toHaveCount(2);

    await page.locator('input[name="fulfilmentService"][data-code="OVN"]').check();
    await expect(page.locator("[data-fulfilment-book-summary]")).toContainText("real Courier Guy booking");
    await page.locator('[data-action="fulfilment-book"]').click();
    await expect(page.locator("[data-fulfilment-banner]")).toContainText("above your booking cost limit");
    await expect(page.locator("[data-fulfilment-over-limit]")).toBeVisible();

    await page.locator('[name="confirmOverCostLimit"]').check();
    await page.locator('[data-action="fulfilment-book"]').click();
    await expect.poll(() => calls.book.length).toBe(2);
    expect(calls.book[1]).toMatchObject({ serviceLevelCode: "OVN", confirmOverCostLimit: true });
  });

  test("staff without approval rights see why they cannot book", async ({ page }) => {
    await openOrder(page, order({ fulfilment: fulfilment({ packedAt: "2026-12-13T09:00:00.000Z", parcelSource: "MANUAL", parcelMeasurementsVerified: true, parcel: { weightKg: 1, lengthCm: 30, widthCm: 20, heightCm: 5 }, canApproveDispatch: false }) }));
    await expect(page.getByText("Only an admin can approve a courier booking")).toBeVisible();
    await expect(page.locator('[data-action="fulfilment-book"]')).toBeDisabled();
  });

  test("not connected: the panel says so and quotes are off", async ({ page }) => {
    await openOrder(page, order({ fulfilment: fulfilment({ packedAt: "2026-12-13T09:00:00.000Z", parcelSource: "MANUAL", parcelMeasurementsVerified: true, parcel: { weightKg: 1, lengthCm: 30, widthCm: 20, heightCm: 5 }, courier: { connected: false, bookingEnabled: false, autoBookingEnabled: false, lockerPickerEnabled: false, bookingCostLimit: null } }) }));
    await expect(page.getByText("Courier Guy is not connected yet")).toBeVisible();
    await expect(page.locator('[data-action="fulfilment-quote"]')).toBeDisabled();
  });

  test("an uncertain booking is locked until reconciled", async ({ page }) => {
    page.on("dialog", (dialog) => dialog.accept());
    const calls = await openOrder(page, order({ fulfilment: fulfilment({ packedAt: "2026-12-13T09:00:00.000Z", parcelSource: "MANUAL", parcelMeasurementsVerified: true, parcel: { weightKg: 1, lengthCm: 30, widthCm: 20, heightCm: 5 }, bookingOutcomeUncertain: true }) }));
    await expect(page.locator(".admin-fulfilment__stage")).toContainText("Booking needs checking");
    await expect(page.locator('[data-action="fulfilment-quote"]')).toHaveCount(0);
    await page.locator("#reconcileTracking").fill("TCG777");
    await page.locator("[data-fulfilment-reconcile-created] button[type=submit]").click();
    await expect.poll(() => calls.reconcile.length).toBe(1);
    expect(calls.reconcile[0]).toMatchObject({ outcome: "CREATED", trackingNumber: "TCG777" });
  });

  test("booked: tracking, waybill button, costs and history are shown", async ({ page }) => {
    await openOrder(
      page,
      order({
        shipping: { status: "READY", courierName: "The Courier Guy", trackingNumber: "TCG501", trackingUrl: "https://track.test/TCG501", courierShipmentId: "501", courierServiceName: "Economy", courierServiceCode: "ECO", courierBookedAt: "2026-12-13T10:00:00.000Z" },
        fulfilment: fulfilment({
          packedAt: "2026-12-13T09:00:00.000Z",
          parcel: { weightKg: 1, lengthCm: 30, widthCm: 20, heightCm: 5 },
          costs: { deliveryCharged: 90, estimatedCourierCost: 95, actualCourierCost: 101, packagingCost: 6, profitOrLoss: -17, costExceedsCharge: true },
          events: [{ id: "e1", type: "BOOKED", source: "ADMIN", message: "Courier booked. Tracking TCG501. Cost R101.00.", actorEmail: "owner@example.invalid", createdAt: "2026-12-13T10:00:00.000Z" }],
        }),
      })
    );
    await expect(page.locator(".admin-fulfilment__stage")).toContainText("Courier booked");
    await expect(page.locator(".admin-fulfilment")).toContainText("TCG501");
    await expect(page.locator('[data-action="fulfilment-waybill"]')).toBeVisible();
    await expect(page.getByText("Delivery costs more than the customer paid")).toBeVisible();
    await expect(page.locator(".admin-fulfilment")).toContainText("Courier booked. Tracking TCG501.");
    await expect(page.locator("[data-fulfilment-parcel-form]")).toHaveCount(0);
  });

  test("locker order without a locker: staff enter it, and booking waits for it", async ({ page }) => {
    const calls = await openOrder(
      page,
      order({ deliveryMethod: "COURIER_LOCKER", deliveryAddress: { streetAddress: "", suburb: "", city: "Pretoria", province: "Gauteng", postalCode: "", country: "South Africa", deliveryNotes: null }, fulfilment: fulfilment({ packedAt: "2026-12-13T09:00:00.000Z", parcelSource: "MANUAL", parcelMeasurementsVerified: true, parcel: { weightKg: 1, lengthCm: 30, widthCm: 20, heightCm: 5 } }) })
    );
    await expect(page.getByText("No locker chosen yet")).toBeVisible();
    await expect(page.locator('[data-action="fulfilment-quote"]')).toHaveCount(0);
    await page.locator("#lockerManualId").fill("LKR-01");
    await page.locator("#lockerManualName").fill("Menlyn Maine Locker");
    await page.locator("[data-fulfilment-locker-manual] button[type=submit]").click();
    await expect.poll(() => calls.locker.length).toBe(1);
    expect(calls.locker[0]).toMatchObject({ id: "LKR-01", name: "Menlyn Maine Locker" });
  });

  test("collection order: no courier controls, one button emails the customer", async ({ page }) => {
    page.on("dialog", (dialog) => dialog.accept());
    const calls = await openOrder(page, order({ deliveryMethod: "COLLECTION", deliveryAddress: null, collectionCity: "Thohoyandou", fulfilment: fulfilment() }));
    await expect(page.locator(".admin-fulfilment h3")).toHaveText("Collection");
    await expect(page.locator("[data-fulfilment-parcel-form]")).toHaveCount(0);
    await expect(page.locator('[data-action="fulfilment-quote"]')).toHaveCount(0);
    await page.locator('[data-action="fulfilment-ready-for-collection"]').click();
    await expect.poll(() => calls.ready).toBe(1);
  });

  test("unpaid order: nothing to prepare yet", async ({ page }) => {
    await openOrder(page, order({ paymentStatus: "PENDING", fulfilment: fulfilment() }));
    await expect(page.locator(".admin-fulfilment__stage")).toContainText("Awaiting payment");
    await expect(page.locator("[data-fulfilment-parcel-form]")).toHaveCount(0);
  });

  test("admin order page at 375px has no horizontal scroll", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await openOrder(page, order({ fulfilment: fulfilment({ packedAt: "2026-12-13T09:00:00.000Z", parcelSource: "MANUAL", parcelMeasurementsVerified: true, parcel: { weightKg: 0.75, lengthCm: 32, widthCm: 24, heightCm: 4 } }) }));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.locator(".admin-fulfilment").screenshot({ path: "test-results/m206-admin-fulfilment-mobile.png" });
  });
});

test.describe("Admin order views, Courier Settings and Courier Costs", () => {
  test("Product measurements flags missing weights and shows bundles from their parts", async ({ page }) => {
    await mockAdminAuth(page);
    await page.route("**/api/admin/courier/packaging-profiles", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: envelope({ profiles: [{ id: "mailer", name: "A4 mailer", packagingWeightKg: 0.06, lengthCm: 32, widthCm: 24, heightCm: 4, packagingCost: 6, isActive: true, isVerified: true }, { id: "draft", name: "Draft box", packagingWeightKg: 0.1, lengthCm: 40, widthCm: 30, heightCm: 10, packagingCost: 5, isActive: true, isVerified: false }] }) })
    );
    const saved = [];
    await page.route("**/api/admin/courier/product-measurements/**", (route) => {
      saved.push({ url: route.request().url(), body: route.request().postDataJSON() });
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({}) });
    });
    const m = (grams, verified) => ({ defaultPackagingProfileId: null, shippingWeightGrams: grams, shippingWeightVerified: verified, shippingLengthCm: null, shippingWidthCm: null, shippingHeightCm: null, shippingDimensionsVerified: false });
    await page.route("**/api/admin/courier/product-measurements", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: envelope({
          products: [
            { id: "p1", slug: "abc", name: "ABC Colouring Book", status: "ACTIVE", ...m(108, true), variants: [], bundle: null },
            { id: "p2", slug: "crayons", name: "12 Colour Rotating Wax Crayons", status: "ACTIVE", ...m(null, false), variants: [], bundle: null },
            { id: "p3", slug: "abc-bundle", name: "ABC and Crayons Bundle", status: "ACTIVE", ...m(null, false), variants: [], bundle: { components: [{ label: "ABC Colouring Book", quantity: 1, status: "verified", weightGrams: 108 }, { label: "12 Colour Rotating Wax Crayons", quantity: 1, status: "missing", weightGrams: null }], weightGrams: null } },
          ],
        }),
      })
    );
    await page.goto("/admin/courier-products");
    await expect(page.locator(".admin-page__title")).toHaveText("Product measurements");
    await expect(page.locator(".admin-page__subtitle")).toContainText("1 item has no weight yet");
    await expect(page.locator(".admin-measurement").filter({ hasText: "ABC and Crayons Bundle" })).toContainText("Incomplete");
    const crayons = page.locator("[data-admin-measurement-form]").filter({ hasText: "12 Colour Rotating Wax Crayons" });
    await crayons.locator('[name="shippingWeightGrams"]').fill("95");
    await crayons.locator('[name="shippingWeightVerified"]').check();
    await crayons.locator('[name="defaultPackagingProfileId"]').selectOption("mailer");
    await crayons.locator("button[type=submit]").click();
    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0].url).toContain("/products/p2");
    expect(saved[0].body).toMatchObject({ shippingWeightGrams: "95", shippingWeightVerified: true, defaultPackagingProfileId: "mailer" });
    await expect(page.locator(".admin-measurement").filter({ hasText: "ABC and Crayons Bundle" }).locator('[name="defaultPackagingProfileId"]')).toBeVisible();
  });

  test("orders list shows fulfilment view tabs with counts and filters by view", async ({ page }) => {
    await mockAdminAuth(page);
    const requested = [];
    await page.route("**/api/admin/orders?*", (route) => {
      requested.push(new URL(route.request().url()).searchParams.get("view"));
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: envelope({ orders: [], total: 0, page: 1, limit: 20, totalPages: 1, viewCounts: { awaiting_payment: 3, paid: 8, awaiting_packing: 2, ready_for_dispatch: 1, courier_booked: 0, in_transit: 0, delivered: 0, collection: 4, exceptions: 0 } }),
      });
    });
    await page.goto("/admin/orders?view=awaiting_packing");
    await expect(page.locator(".admin-view-tabs__tab.is-active")).toContainText("Awaiting packing");
    await expect(page.locator(".admin-view-tabs")).toContainText("Customer collection 4");
    expect(requested).toContain("awaiting_packing");
  });

  test("Courier Settings shows connection status without secrets and saves booking rules", async ({ page }) => {
    await mockAdminAuth(page);
    const saved = [];
    await page.route("**/api/admin/courier/settings", (route) => {
      if (route.request().method() === "PUT") {
        saved.push(route.request().postDataJSON());
        return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ settings: {} }) });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: envelope({
          settings: { bookingCostLimit: null, trackingEmailsEnabled: true, staffMayApproveDispatch: false, updatedAt: null },
          packagingProfiles: [],
          status: {
            connected: false,
            apiKeyConfigured: false,
            mode: "production",
            baseUrlHost: "api.shiplogic.test",
            flags: { quotes: false, booking: false, autoBooking: false, statusSync: false, lockerPicker: false },
            dispatchAddress: { company: null, streetAddress: null, localArea: null, city: null, zone: null, code: null },
            dispatchContactConfigured: false,
            approvedServiceCodes: ["LOF", "ECO"],
            webhook: { secretConfigured: false, url: "https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event", lastEventAt: null },
            recentErrors: [],
          },
        }),
      });
    });
    await page.goto("/admin/courier-settings");
    await expect(page.locator(".admin-page__title")).toHaveText("Courier Settings");
    await expect(page.locator(".admin-page")).toContainText("webhooks/courier-guy/tracking-event");
    await expect(page.locator(".admin-page")).toContainText("None saved yet.");
    await page.locator("#courierCostLimit").fill("120");
    await page.locator("[data-admin-courier-settings-form] button[type=submit]").click();
    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0]).toEqual({ defaultPackagingProfileId: null, bookingCostLimit: "120", trackingEmailsEnabled: true, staffMayApproveDispatch: false });
  });

  test("Milestone 206.2: Courier Settings shows the A4 flyer as a bag, the store standard, and saves unknown values as empty", async ({ page }) => {
    await mockAdminAuth(page);
    const saved = { settings: [], profiles: [] };
    const flyer = { id: "courier-guy-a4-flyer", name: "Courier Guy A4 Flyer", packagingType: "FLEXIBLE", packagingWeightKg: null, lengthCm: 35, widthCm: 25, heightCm: null, heightAllowanceCm: null, packagingCost: null, innerLengthCm: null, innerWidthCm: null, innerHeightCm: null, maxContentsWeightKg: null, isActive: true, isVerified: false };
    await page.route("**/api/admin/courier/settings", (route) => {
      if (route.request().method() === "PUT") {
        saved.settings.push(route.request().postDataJSON());
        return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ settings: {} }) });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: envelope({
          settings: { defaultPackagingProfileId: "courier-guy-a4-flyer", bookingCostLimit: null, trackingEmailsEnabled: true, staffMayApproveDispatch: false, updatedAt: null },
          packagingProfiles: [flyer],
          status: {
            connected: false,
            apiKeyConfigured: false,
            mode: "production",
            baseUrlHost: null,
            flags: { quotes: false, booking: false, autoBooking: false, statusSync: false, lockerPicker: false },
            dispatchAddress: { company: null, streetAddress: null, localArea: null, city: null, zone: null, code: null },
            dispatchContactConfigured: false,
            approvedServiceCodes: [],
            webhook: { secretConfigured: false, url: "https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event", lastEventAt: null },
            recentErrors: [],
          },
        }),
      });
    });
    await page.route("**/api/admin/courier/packaging-profiles/*", (route) => {
      saved.profiles.push(route.request().postDataJSON());
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ profile: flyer }) });
    });
    await page.goto("/admin/courier-settings");
    await expect(page.locator("#courierDefaultPackaging")).toHaveValue("courier-guy-a4-flyer");
    const form = page.locator('[data-admin-packaging-profile-form][data-profile-id="courier-guy-a4-flyer"]');
    await expect(form).toContainText("Not verified yet");
    await expect(form.locator('[name="packagingType"]')).toHaveValue("FLEXIBLE");
    await expect(form.locator('[name="heightCm"]')).toBeHidden();
    await expect(form.locator('[name="heightAllowanceCm"]')).toBeVisible();
    await expect(form.locator('[name="innerLengthCm"]')).toBeHidden();
    await expect(form).toContainText("Usable flat length (cm)");
    await form.locator("button[type=submit]").click();
    await expect.poll(() => saved.profiles.length).toBe(1);
    expect(saved.profiles[0]).toMatchObject({ name: "Courier Guy A4 Flyer", packagingType: "FLEXIBLE", packagingWeightKg: null, lengthCm: "35", widthCm: "25", heightCm: null, heightAllowanceCm: null, packagingCost: null, isVerified: false });

    // Switching the type to a box asks for a fixed height instead.
    const blank = page.locator('[data-admin-packaging-profile-form][data-profile-id=""]');
    await expect(blank.locator('[name="heightCm"]')).toBeVisible();
    await blank.locator('[name="packagingType"]').selectOption("FLEXIBLE");
    await expect(blank.locator('[name="heightCm"]')).toBeHidden();
    await expect(blank.locator('[name="heightAllowanceCm"]')).toBeVisible();

    await page.locator("[data-admin-courier-settings-form] button[type=submit]").click();
    await expect.poll(() => saved.settings.length).toBe(1);
    expect(saved.settings[0].defaultPackagingProfileId).toBe("courier-guy-a4-flyer");
  });

  test("Milestone 206.2: Product measurements shows inherited packaging and flags missing book thickness", async ({ page }) => {
    await mockAdminAuth(page);
    await page.route("**/api/admin/courier/packaging-profiles", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: envelope({ profiles: [{ id: "courier-guy-a4-flyer", name: "Courier Guy A4 Flyer", packagingType: "FLEXIBLE", packagingWeightKg: null, lengthCm: 35, widthCm: 25, heightCm: null, isActive: true, isVerified: false }] }) })
    );
    const m = (overrides) => ({ defaultPackagingProfileId: null, shippingWeightGrams: 108, shippingWeightVerified: true, shippingLengthCm: 29.7, shippingWidthCm: 21, shippingHeightCm: null, shippingDimensionsVerified: false, ...overrides });
    await page.route("**/api/admin/courier/product-measurements", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: envelope({
          storeDefaultPackagingProfileId: "courier-guy-a4-flyer",
          products: [
            { id: "p1", slug: "abc", name: "ABC Colouring Book", status: "ACTIVE", ...m({ defaultPackagingProfileId: "courier-guy-a4-flyer" }), variants: [], bundle: null },
            { id: "p2", slug: "new-book", name: "New Book", status: "ACTIVE", ...m({}), variants: [], bundle: null },
            { id: "p3", slug: "paint", name: "Acrylic Paint Markers", status: "ACTIVE", ...m({ defaultPackagingProfileId: "courier-guy-a4-flyer" }), variants: [{ id: "v1", sku: "AP24", label: "24 Colours", ...m({ shippingWeightGrams: 250, shippingHeightCm: 3, shippingLengthCm: 20, shippingWidthCm: 18 }) }], bundle: null },
          ],
        }),
      })
    );
    await page.goto("/admin/courier-products");
    const abc = page.locator("[data-admin-measurement-form]").filter({ hasText: "ABC Colouring Book" });
    await expect(abc).toContainText("Thickness not measured");
    await expect(abc.locator('[name="defaultPackagingProfileId"]')).toHaveValue("courier-guy-a4-flyer");
    await expect(abc).toContainText("Courier Guy A4 Flyer is not verified yet");
    const newBook = page.locator("[data-admin-measurement-form]").filter({ hasText: "New Book" });
    await expect(newBook.locator('[name="defaultPackagingProfileId"] option').first()).toHaveText("Store standard (Courier Guy A4 Flyer)");
    const variant = page.locator("[data-admin-measurement-form]").filter({ hasText: "24 Colours" });
    await expect(variant.locator('[name="defaultPackagingProfileId"] option').first()).toHaveText("Same as the product (Courier Guy A4 Flyer)");
    await expect(variant).toContainText("Size not verified");
  });

  test("Courier Costs shows totals and flags loss-making orders", async ({ page }) => {
    await mockAdminAuth(page);
    await page.route("**/api/admin/courier/costs*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: envelope({
          month: "2026-12",
          rows: [{ orderNumber: "SG-2026-FUL1", createdAt: "2026-12-13T08:00:00.000Z", deliveryMethod: "COURIER_DOOR", costs: { deliveryCharged: 90, estimatedCourierCost: 95, actualCourierCost: 101, packagingCost: 6, profitOrLoss: -17, costExceedsCharge: true } }],
          totals: { deliveryCharged: 90, estimatedCourierCost: 95, actualCourierCost: 101, packagingCost: 6, profitOrLoss: -17, ordersOverCharge: 1 },
        }),
      })
    );
    await page.goto("/admin/courier-costs?month=2026-12");
    await expect(page.locator(".admin-page__title")).toHaveText("Courier Costs");
    await expect(page.locator(".admin-table__row--warning")).toHaveCount(1);
    await expect(page.locator(".admin-page")).toContainText("SG-2026-FUL1");
  });
});
