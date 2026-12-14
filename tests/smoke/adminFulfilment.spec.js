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

// Milestone 206.3: one flyer of a multi-parcel plan.
function flyer(index, contents, overrides = {}) {
  return {
    index,
    profileId: "courier-guy-a4-flyer",
    profileName: "Courier Guy A4 Flyer",
    packagingType: "FLEXIBLE",
    weightKg: null,
    lengthCm: 35,
    widthCm: 25,
    heightCm: null,
    contentsWeightGrams: null,
    packagingWeightKg: null,
    heightAllowanceCm: null,
    contents,
    verified: false,
    issues: [],
    ...overrides,
  };
}

const DEFAULT_QUOTE_OPTIONS = [
  { serviceName: "Economy", serviceLevelCode: "ECO", serviceLevelId: "7", price: 95 },
  { serviceName: "Overnight", serviceLevelCode: "OVN", serviceLevelId: "8", price: 160 },
];

async function openOrder(page, orderData, { profiles = [], quoteOptions = DEFAULT_QUOTE_OPTIONS } = {}) {
  const calls = { parcel: [], quote: 0, book: [], reconcile: [], ready: 0, locker: [], allocation: [], waybill: [] };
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
      body: envelope({ options: quoteOptions, bookingCostLimit: 120 }),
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
  await page.route(`**/api/admin/orders/${orderData.orderNumber}/fulfilment/parcel-allocation`, (route) => {
    calls.allocation.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: "application/json", body: envelope({}, "Parcels saved.") });
  });
  await page.route(`**/api/admin/orders/${orderData.orderNumber}/courier/waybill*`, (route) => {
    calls.waybill.push(route.request().url());
    return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ url: "about:blank" }) });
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

  test("Milestone 206.15: an unverified A4 flyer estimate shows what is unknown and asks for the actual packed weight at Pack and confirm", async ({ page }) => {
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
    await expect(page.locator(".admin-fulfilment__stage")).toContainText("weigh it and press Pack and confirm");
    await expect(page.locator('[data-action="fulfilment-recalculate"]')).toBeVisible();
    // The full hand form stays folded away; only the weigh form is shown.
    await expect(page.locator("#fulfilmentWeight")).toBeHidden();
    await expect(page.locator('[data-action="fulfilment-confirm-packed"]')).toHaveCount(0);
    const weigh = page.locator("[data-fulfilment-weigh-form]");
    await expect(weigh).toBeVisible();
    // Sizes come from the plan; the weight is never prefilled from an estimate.
    await expect(page.locator("#fulfilmentWeigh1lengthCm")).toHaveValue("35");
    await expect(page.locator("#fulfilmentWeigh1widthCm")).toHaveValue("25");
    await expect(page.locator("#fulfilmentWeigh1weightKg")).toHaveValue("");
    // Nothing is sent until the actual weight and height are entered.
    await weigh.locator('button[type="submit"]').click();
    await page.waitForTimeout(200);
    expect(calls.parcel.length).toBe(0);
    await page.locator("#fulfilmentWeigh1weightKg").fill("0.13");
    await page.locator("#fulfilmentWeigh1heightCm").fill("1.1");
    await weigh.locator('button[type="submit"]').click();
    await expect.poll(() => calls.parcel.length).toBe(1);
    expect(calls.parcel[0]).toEqual({ weightKg: "0.13", lengthCm: "35", widthCm: "25", heightCm: "1.1", confirmPacked: true });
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

  test("Milestone 206.3: an order split over two flyers lists each parcel's contents, weight and size, and staff weigh each flyer", async ({ page }) => {
    const calls = await openOrder(
      page,
      order({
        fulfilment: fulfilment({
          parcelSource: "AUTO_STANDARD",
          parcelMeasurementsVerified: false,
          packagingProfileName: "Courier Guy A4 Flyer",
          contentsWeightGrams: 2148,
          autoPackagingNote: "Standard packaging: 2 x Courier Guy A4 Flyer for 12 item(s).",
          parcels: [
            flyer(1, [{ key: "i1", label: "ABC Colouring Book", quantity: 9 }], { contentsWeightGrams: 972, issues: ["ABC Colouring Book: thickness unknown", "Courier Guy A4 Flyer: empty weight unknown"] }),
            flyer(2, [{ key: "i1", label: "ABC Colouring Book", quantity: 1 }, { key: "i2:p9:-", label: "12 Colour Rotating Wax Crayons", partOf: "ABC and Crayons Bundle", quantity: 1 }], { contentsWeightGrams: 108, issues: ["12 Colour Rotating Wax Crayons: too light for the scale (it read 0.00), weigh it on a more precise scale"] }),
          ],
          shipmentGroups: [[1, 2]],
          shipments: [],
          allocation: { available: true, reason: null, items: [{ key: "i1", label: "ABC Colouring Book", partOf: null, quantity: 10 }, { key: "i2:p9:-", label: "12 Colour Rotating Wax Crayons", partOf: "ABC and Crayons Bundle", quantity: 1 }] },
          quoteCheck: { cheapestTotal: null, exceedsDeliveryFee: false },
        }),
      })
    );
    const parcels = page.locator("[data-fulfilment-parcels]");
    await expect(page.locator(".admin-fulfilment__parcel")).toContainText("Chosen automatically (standard packaging)");
    await expect(page.locator("[data-fulfilment-parcel-total]")).toHaveText("2 x Courier Guy A4 Flyer");
    await expect(parcels.locator("tbody tr")).toHaveCount(2);
    await expect(parcels.locator('[data-fulfilment-parcel-row="1"]')).toContainText("9 x ABC Colouring Book");
    await expect(parcels.locator('[data-fulfilment-parcel-row="1"]')).toContainText("35 cm × 25 cm × Unknown");
    await expect(parcels.locator('[data-fulfilment-parcel-row="2"]')).toContainText("in ABC and Crayons Bundle");
    await expect(parcels.locator('[data-fulfilment-parcel-row="2"]')).toContainText("read 0.00");
    await expect(parcels.locator('[data-fulfilment-parcel-row="2"]')).toContainText("Not verified");
    await expect(page.locator("[data-fulfilment-shipment-plan]")).toHaveCount(0);
    await expect(page.locator(".admin-fulfilment__step").first()).toContainText("Pack the items into 2 flyers as listed");
    await expect(page.locator("#fulfilmentWeight")).toBeHidden();
    // Milestone 206.15: an unverified plan is packed with the actual weight of each flyer.
    const weigh = page.locator("[data-fulfilment-weigh-form]");
    await expect(weigh.locator("[data-fulfilment-weigh-parcel]")).toHaveCount(2);
    await page.locator("#fulfilmentWeigh1weightKg").fill("1.05");
    await page.locator("#fulfilmentWeigh1heightCm").fill("2");
    await page.locator("#fulfilmentWeigh2weightKg").fill("0.2");
    await page.locator("#fulfilmentWeigh2heightCm").fill("1.5");
    await weigh.locator('button[type="submit"]').click();
    await expect.poll(() => calls.parcel.length).toBe(1);
    expect(calls.parcel[0]).toEqual({
      parcels: [
        { weightKg: "1.05", lengthCm: "35", widthCm: "25", heightCm: "2" },
        { weightKg: "0.2", lengthCm: "35", widthCm: "25", heightCm: "1.5" },
      ],
      confirmPacked: true,
    });
  });

  test("Milestone 206.3: staff choose which items go in each flyer; every item must be placed exactly once", async ({ page }) => {
    const items = [
      { key: "i1", label: "ABC Colouring Book", partOf: null, quantity: 4 },
      { key: "i2", label: "Animal Colouring Book", partOf: null, quantity: 2 },
    ];
    const calls = await openOrder(
      page,
      order({
        fulfilment: fulfilment({
          parcelSource: "STAFF_ALLOCATION",
          packagingProfileName: "Courier Guy A4 Flyer",
          parcels: [flyer(1, [{ key: "i1", label: "ABC Colouring Book", quantity: 4 }]), flyer(2, [{ key: "i2", label: "Animal Colouring Book", quantity: 2 }])],
          shipmentGroups: [[1, 2]],
          shipments: [],
          allocation: { available: true, reason: null, items },
          quoteCheck: { cheapestTotal: null, exceedsDeliveryFee: false },
        }),
      })
    );
    await expect(page.locator(".admin-fulfilment__parcel")).toContainText("Parcels chosen by staff");
    await page.locator("[data-fulfilment-allocation] summary").click();
    const form = page.locator("[data-fulfilment-allocation-form]");
    // Prefilled from the current plan, with one spare parcel column.
    await expect(form.locator('[data-allocation-item="i1"] [data-allocation-parcel="1"]')).toHaveValue("4");
    await expect(form.locator('[data-allocation-item="i2"] [data-allocation-parcel="2"]')).toHaveValue("2");
    await expect(form.locator('[data-allocation-item="i1"] [data-allocation-parcel="3"]')).toHaveCount(1);

    // One book left out: refused before anything is sent.
    await form.locator('[data-allocation-item="i1"] [data-allocation-parcel="1"]').fill("3");
    await form.locator("button[type=submit]").click();
    await expect(form.locator("[data-fulfilment-allocation-error]")).toContainText("ABC Colouring Book: 3 of 4 placed.");
    expect(calls.allocation).toHaveLength(0);

    await form.locator('[data-allocation-item="i1"] [data-allocation-parcel="3"]').fill("1");
    await form.locator("button[type=submit]").click();
    await expect.poll(() => calls.allocation.length).toBe(1);
    expect(calls.allocation[0]).toEqual({
      allocation: [
        { key: "i1", parcel: 1, quantity: 3 },
        { key: "i1", parcel: 3, quantity: 1 },
        { key: "i2", parcel: 2, quantity: 2 },
      ],
    });

    await page.locator('[data-action="fulfilment-allocation-reset"]').click();
    await expect.poll(() => calls.allocation.length).toBe(2);
    expect(calls.allocation[1]).toEqual({ reset: true });
  });

  test("Milestone 206.3: a hand-measured order with several parcels sends every parcel; one parcel keeps the single payload", async ({ page }) => {
    const calls = await openOrder(page, order({ fulfilment: fulfilment({ packagingNeedsStaff: true, autoPackagingNote: "Does not fit one Courier Guy A4 Flyer." }) }));
    await expect(page.locator('[data-fulfilment-manual-parcel="2"]')).toBeHidden();
    await page.locator("#fulfilmentParcelCount").selectOption("2");
    await expect(page.locator('[data-fulfilment-manual-parcel="2"]')).toBeVisible();
    await expect(page.locator('[data-fulfilment-manual-parcel="3"]')).toBeHidden();
    await page.locator("#fulfilmentWeight").fill("1.9");
    await page.locator("#fulfilmentLength").fill("35");
    await page.locator("#fulfilmentWidth").fill("25");
    await page.locator("#fulfilmentHeight").fill("6");
    await page.locator("#fulfilmentP2weightKg").fill("0.4");
    await page.locator("#fulfilmentP2lengthCm").fill("35");
    await page.locator("#fulfilmentP2widthCm").fill("25");
    await page.locator("#fulfilmentP2heightCm").fill("2");
    await page.getByLabel("This order is packed, and these are the final weight and size").check();
    await page.locator("[data-fulfilment-parcel-form] button[type=submit]").click();
    await expect.poll(() => calls.parcel.length).toBe(1);
    expect(calls.parcel[0]).toEqual({
      parcels: [
        { weightKg: "1.9", lengthCm: "35", widthCm: "25", heightCm: "6" },
        { weightKg: "0.4", lengthCm: "35", widthCm: "25", heightCm: "2" },
      ],
      confirmPacked: true,
    });
  });

  test("Milestone 206.3: a split locker order quotes every shipment, can't choose a service over its weight limit, and flags a cost above the delivery fee", async ({ page }) => {
    const verifiedFlyer = (index, label) => flyer(index, [{ key: `i${index}`, label, quantity: 1 }], { weightKg: 1.2, heightCm: 4, verified: true });
    const calls = await openOrder(
      page,
      order({
        deliveryMethod: "COURIER_LOCKER",
        deliveryAddress: { streetAddress: "", suburb: "", city: "Pretoria", province: "Gauteng", postalCode: "", country: "South Africa", deliveryNotes: null },
        fulfilment: fulfilment({
          packedAt: "2026-12-13T09:00:00.000Z",
          parcelSource: "AUTO_STANDARD",
          parcelMeasurementsVerified: true,
          packagingProfileName: "Courier Guy A4 Flyer",
          locker: { id: "LKR-01", name: "Menlyn Maine Locker" },
          parcels: [verifiedFlyer(1, "ABC Colouring Book"), verifiedFlyer(2, "Animal Colouring Book")],
          shipmentGroups: [[1], [2]],
          shipments: [],
          allocation: { available: true, reason: null, items: [] },
          quoteCheck: { cheapestTotal: null, exceedsDeliveryFee: false },
        }),
      }),
      {
        quoteOptions: [
          { serviceName: "Locker to locker", serviceLevelCode: "LOX", serviceLevelId: "11", price: 118, shipments: [{ parcels: [1], price: 59 }, { parcels: [2], price: 59 }] },
          { serviceName: "Locker small", serviceLevelCode: "LXS", serviceLevelId: "12", price: 100, shipments: [{ parcels: [1], price: 50 }, { parcels: [2], price: 50 }], unavailableReason: "Parcel 1 weighs 1.2 kg, more than this service's 1 kg limit." },
        ],
      }
    );
    await expect(page.locator("[data-fulfilment-shipment-plan]")).toContainText("2 separate shipments");
    await expect(page.locator("[data-fulfilment-approve]")).toContainText("all 2 parcels as 2 separate shipments");
    await page.locator('[data-action="fulfilment-quote"]').click();
    await expect.poll(() => calls.quote).toBe(1);
    const lox = page.locator(".admin-courier-quote-option").filter({ hasText: "Locker to locker" });
    await expect(lox).toContainText("R118.00 total");
    await expect(lox.locator("[data-fulfilment-quote-shipments]")).toContainText("Shipment 1 (parcel 1): R59.00; Shipment 2 (parcel 2): R59.00");
    await expect(lox.locator("[data-fulfilment-over-fee]")).toContainText("Costs more than the R90.00 delivery fee");
    const small = page.locator(".admin-courier-quote-option").filter({ hasText: "Locker small" });
    await expect(small.locator('input[name="fulfilmentService"]')).toBeDisabled();
    await expect(small.locator("[data-fulfilment-quote-unavailable]")).toContainText("1 kg limit");
    await lox.locator('input[name="fulfilmentService"]').check();
    await expect(page.locator("[data-fulfilment-book-summary]")).toContainText("2 real Courier Guy bookings, one per shipment");
    await expect(page.locator("[data-fulfilment-book-summary]")).toContainText("R118.00 in total");
  });

  test("Milestone 206.3: a partly booked split order shows each shipment and offers to book only the rest", async ({ page }) => {
    await openOrder(
      page,
      order({
        deliveryMethod: "COURIER_LOCKER",
        fulfilment: fulfilment({
          packedAt: "2026-12-13T09:00:00.000Z",
          parcelSource: "AUTO_STANDARD",
          parcelMeasurementsVerified: true,
          locker: { id: "LKR-01", name: "Menlyn Maine Locker" },
          parcels: [flyer(1, [], { weightKg: 1, heightCm: 3, verified: true }), flyer(2, [], { weightKg: 1, heightCm: 3, verified: true })],
          shipmentGroups: [[1], [2]],
          shipments: [
            { partIndex: 1, parcels: [1], status: "BOOKED", serviceName: "Locker to locker", quotedCost: 59, courierCost: 59, trackingNumber: "TCG901", trackingUrl: null, parcelReferences: [], bookedAt: "2026-12-13T10:00:00.000Z", error: null },
            { partIndex: 2, parcels: [2], status: "FAILED", serviceName: "Locker to locker", quotedCost: 59, courierCost: null, trackingNumber: null, trackingUrl: null, parcelReferences: [], bookedAt: null, error: "Courier Guy did not accept this booking." },
          ],
          allocation: { available: false, reason: "Part of this order is already booked.", items: [] },
          quoteCheck: { cheapestTotal: null, exceedsDeliveryFee: false },
        }),
      })
    );
    await expect(page.locator(".admin-fulfilment__stage")).toContainText("Partly booked");
    await expect(page.locator(".admin-fulfilment__stage")).toContainText("1 of 2 shipments are booked");
    const shipments = page.locator("[data-fulfilment-shipments]");
    await expect(shipments.locator('[data-fulfilment-shipment="1"]')).toContainText("TCG901");
    await expect(shipments.locator('[data-fulfilment-shipment="2"]')).toContainText("Not booked");
    await expect(shipments).toContainText("1 of 2, R59.00");
    await expect(page.locator("[data-fulfilment-allocation-form]")).toHaveCount(0);
    await expect(page.locator("[data-fulfilment-parcel-form]")).toHaveCount(0);
    await expect(page.locator('[data-action="fulfilment-quote"]')).toBeVisible();
  });

  test("Milestone 206.3: a booked split order has one tracking number and waybill per shipment", async ({ page }) => {
    const calls = await openOrder(
      page,
      order({
        deliveryMethod: "COURIER_LOCKER",
        shipping: { status: "READY", courierName: "The Courier Guy", trackingNumber: null, trackingUrl: null, courierShipmentId: null, courierBookedAt: "2026-12-13T10:05:00.000Z" },
        fulfilment: fulfilment({
          packedAt: "2026-12-13T09:00:00.000Z",
          parcelSource: "AUTO_STANDARD",
          parcelMeasurementsVerified: true,
          locker: { id: "LKR-01", name: "Menlyn Maine Locker" },
          parcels: [flyer(1, [], { weightKg: 1, heightCm: 3, verified: true }), flyer(2, [], { weightKg: 1, heightCm: 3, verified: true })],
          shipmentGroups: [[1], [2]],
          shipments: [
            { partIndex: 1, parcels: [1], status: "BOOKED", serviceName: "Locker to locker", quotedCost: 59, courierCost: 59, trackingNumber: "TCG901", trackingUrl: null, parcelReferences: [], bookedAt: "2026-12-13T10:00:00.000Z", error: null },
            { partIndex: 2, parcels: [2], status: "BOOKED", serviceName: "Locker to locker", quotedCost: 59, courierCost: 61, trackingNumber: "TCG902", trackingUrl: null, parcelReferences: ["PCL-2"], bookedAt: "2026-12-13T10:05:00.000Z", error: null },
          ],
          allocation: { available: false, reason: null, items: [] },
          quoteCheck: { cheapestTotal: null, exceedsDeliveryFee: false },
        }),
      })
    );
    await expect(page.locator(".admin-fulfilment__stage")).toContainText("Print every waybill");
    const shipments = page.locator("[data-fulfilment-shipments]");
    await expect(shipments).toContainText("Courier booked: 2 separate shipments");
    await expect(shipments).toContainText("TCG902");
    await expect(shipments).toContainText("PCL-2");
    await expect(shipments).toContainText("2 of 2, R120.00");
    await expect(page.locator('[data-action="fulfilment-waybill"]')).toHaveCount(2);
    await expect(page.locator('[data-action="fulfilment-book"]')).toHaveCount(0);
    const popup = page.waitForEvent("popup").catch(() => null);
    await page.locator('[data-action="fulfilment-waybill"][data-part="2"]').click();
    await expect.poll(() => calls.waybill.length).toBe(1);
    expect(calls.waybill[0]).toContain("/courier/waybill?part=2");
    await popup;
  });

  test("Milestone 206.11: a split order shows each shipment's own courier status and how the order follows them", async ({ page }) => {
    await openOrder(
      page,
      order({
        deliveryMethod: "COURIER_LOCKER",
        shipping: { status: "READY", courierName: "The Courier Guy", trackingNumber: null, trackingUrl: null, courierShipmentId: null, courierBookedAt: "2026-12-13T10:05:00.000Z" },
        fulfilment: fulfilment({
          packedAt: "2026-12-13T09:00:00.000Z",
          parcelSource: "AUTO_STANDARD",
          parcelMeasurementsVerified: true,
          locker: { id: "LKR-01", name: "Menlyn Maine Locker" },
          parcels: [flyer(1, [], { weightKg: 1, heightCm: 3, verified: true }), flyer(2, [], { weightKg: 1, heightCm: 3, verified: true })],
          shipmentGroups: [[1], [2]],
          shipments: [
            { partIndex: 1, parcels: [1], status: "BOOKED", serviceName: "Locker to locker", quotedCost: 59, courierCost: 59, trackingNumber: "TCG901", trackingUrl: null, parcelReferences: [], bookedAt: "2026-12-13T10:00:00.000Z", error: null, lastCourierStatus: "delivered", lastCourierStatusAt: "2026-12-14T09:00:00.000Z", trackingStage: "DELIVERED", deliveredAt: "2026-12-14T09:00:00.000Z" },
            { partIndex: 2, parcels: [2], status: "BOOKED", serviceName: "Locker to locker", quotedCost: 59, courierCost: 61, trackingNumber: "TCG902", trackingUrl: null, parcelReferences: [], bookedAt: "2026-12-13T10:05:00.000Z", error: null, lastCourierStatus: "returned-to-sender", lastCourierStatusAt: "2026-12-14T10:00:00.000Z", trackingStage: "RETURNED", deliveredAt: null },
          ],
          allocation: { available: false, reason: null, items: [] },
          quoteCheck: { cheapestTotal: null, exceedsDeliveryFee: false },
        }),
      })
    );
    const statuses = page.locator("[data-fulfilment-shipment-courier-status]");
    await expect(statuses).toHaveCount(2);
    await expect(page.locator('[data-fulfilment-shipment="1"] [data-fulfilment-shipment-courier-status]')).toHaveText("Delivered");
    await expect(page.locator('[data-fulfilment-shipment="2"] [data-fulfilment-shipment-courier-status]')).toHaveClass(/admin-badge--danger/);
    await expect(page.locator("[data-fulfilment-shipments]")).toContainText("marked delivered only when all of them are delivered");
  });

  test("Milestone 206.11: one shipment with some parcels delivered says the order waits for the rest", async ({ page }) => {
    await openOrder(
      page,
      order({
        deliveryMethod: "COURIER_DOOR",
        shipping: { status: "SHIPPED", courierName: "The Courier Guy", trackingNumber: "TCG777", trackingUrl: null, courierShipmentId: "777", courierBookedAt: "2026-12-13T10:05:00.000Z", lastCourierStatus: "delivered", lastCourierStatusAt: "2026-12-14T09:00:00.000Z" },
        fulfilment: fulfilment({
          packedAt: "2026-12-13T09:00:00.000Z",
          parcelSource: "AUTO_STANDARD",
          parcelMeasurementsVerified: true,
          parcels: [flyer(1, [], { weightKg: 1, heightCm: 3, verified: true }), flyer(2, [], { weightKg: 1, heightCm: 3, verified: true })],
          courierParcelReferences: ["PCL-A", "PCL-B"],
          courierParcelsDelivered: ["PCL-A"],
          allocation: { available: false, reason: null, items: [] },
          quoteCheck: { cheapestTotal: null, exceedsDeliveryFee: false },
        }),
      })
    );
    await expect(page.locator("[data-fulfilment-parcels-delivered]")).toContainText("1 of 2. The order is marked delivered once every parcel is.");
  });

  test("Milestone 206.3: an uncertain shipment of a split order names the shipment to check", async ({ page }) => {
    await openOrder(
      page,
      order({
        deliveryMethod: "COURIER_LOCKER",
        fulfilment: fulfilment({
          packedAt: "2026-12-13T09:00:00.000Z",
          parcelSource: "AUTO_STANDARD",
          parcelMeasurementsVerified: true,
          bookingOutcomeUncertain: true,
          locker: { id: "LKR-01", name: "Menlyn Maine Locker" },
          parcels: [flyer(1, [], { weightKg: 1, heightCm: 3, verified: true }), flyer(2, [], { weightKg: 1, heightCm: 3, verified: true })],
          shipmentGroups: [[1], [2]],
          shipments: [
            { partIndex: 1, parcels: [1], status: "BOOKED", serviceName: "Locker to locker", quotedCost: 59, courierCost: 59, trackingNumber: "TCG901", trackingUrl: null, parcelReferences: [], bookedAt: "2026-12-13T10:00:00.000Z", error: null },
            { partIndex: 2, parcels: [2], status: "UNCERTAIN", serviceName: "Locker to locker", quotedCost: 59, courierCost: null, trackingNumber: null, trackingUrl: null, parcelReferences: [], bookedAt: null, error: "No clear answer from Courier Guy." },
          ],
          allocation: { available: false, reason: null, items: [] },
          quoteCheck: { cheapestTotal: null, exceedsDeliveryFee: false },
        }),
      })
    );
    await expect(page.locator(".admin-fulfilment__stage")).toContainText("Booking needs checking");
    await expect(page.locator("[data-fulfilment-unresolved-part]")).toContainText("Shipment 2 of 2");
    await expect(page.locator('[data-action="fulfilment-quote"]')).toHaveCount(0);
  });

  test("Milestone 206.3: the parcel table, allocation editor and shipments fit a 375px screen", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const items = [{ key: "i1", label: "ABC Colouring Book", partOf: null, quantity: 6 }, { key: "i2", label: "12 Colour Rotating Wax Crayons", partOf: "ABC and Crayons Bundle", quantity: 1 }];
    await openOrder(
      page,
      order({
        deliveryMethod: "COURIER_LOCKER",
        fulfilment: fulfilment({
          parcelSource: "AUTO_STANDARD",
          packagingProfileName: "Courier Guy A4 Flyer",
          locker: { id: "LKR-01", name: "Menlyn Maine Locker" },
          parcels: [flyer(1, [{ key: "i1", label: "ABC Colouring Book", quantity: 5 }], { issues: ["ABC Colouring Book: thickness unknown"] }), flyer(2, [{ key: "i1", label: "ABC Colouring Book", quantity: 1 }, { key: "i2", label: "12 Colour Rotating Wax Crayons", partOf: "ABC and Crayons Bundle", quantity: 1 }])],
          shipmentGroups: [[1], [2]],
          shipments: [],
          allocation: { available: true, reason: null, items },
          quoteCheck: { cheapestTotal: 140, exceedsDeliveryFee: true },
        }),
      })
    );
    await page.locator("[data-fulfilment-allocation] summary").click();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.locator("[data-fulfilment-quote-over-fee]")).toContainText("more than the R90.00 delivery fee");
    await page.locator(".admin-fulfilment").screenshot({ path: "test-results/m206-3-multi-parcel-mobile.png" });
  });

  test("Milestone 206.13: Pack and confirm books automatically when it is on, and shows the waybill is ready", async ({ page }) => {
    const verified = {
      parcel: { weightKg: 0.168, lengthCm: 32, widthCm: 24, heightCm: 4 },
      parcelSource: "AUTO_STANDARD",
      parcelMeasurementsVerified: true,
      packagingProfileName: "Courier Guy A4 Flyer",
    };
    const calls = await openOrder(
      page,
      order({ fulfilment: fulfilment({ ...verified, courier: { connected: true, bookingEnabled: true, autoBookingEnabled: true, autoBookingActive: true, lockerPickerEnabled: true, bookingCostLimit: 150, dailyCourierSpendLimit: 600 } }) })
    );
    await page.unroute(`**/api/admin/orders/SG-2026-FUL1/fulfilment/parcel`);
    await page.route(`**/api/admin/orders/SG-2026-FUL1/fulfilment/parcel`, (route) => {
      calls.parcel.push(route.request().postDataJSON());
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ packed: true, automaticBooking: "BOOKED" }, "Packed and booked with The Courier Guy automatically. Print the waybill below.") });
    });
    const button = page.locator('[data-action="fulfilment-confirm-packed"]');
    await expect(button).toHaveText("Pack and confirm");
    await expect(page.locator(".admin-fulfilment")).toContainText("booked automatically within your limits");
    await button.click();
    await expect.poll(() => calls.parcel.length).toBe(1);
    await expect(page.locator(".form-banner--success")).toContainText("Packed and booked with The Courier Guy automatically");
  });

  test("Milestone 206.15: an order waiting for the pilot says it will book itself later", async ({ page }) => {
    await openOrder(
      page,
      order({
        fulfilment: fulfilment({
          parcel: { weightKg: 0.168, lengthCm: 32, widthCm: 24, heightCm: 4 },
          parcelSource: "MANUAL",
          parcelMeasurementsVerified: true,
          packedAt: "2026-12-20T08:00:00.000Z",
          autoBookingHeldReason: "Waiting for the first automatic booking to be verified (pilot order SG-2026-0001). This order books itself once it is.",
          autoBookingHeldAt: "2026-12-20T08:00:05.000Z",
        }),
      })
    );
    const held = page.locator("[data-fulfilment-auto-held]");
    await expect(held).toContainText("Waiting to book");
    await expect(held).not.toContainText("Needs a person");
    await expect(held).toContainText("pilot order SG-2026-0001");
  });

  test("Milestone 206.13: an order automatic booking left for a person says why; a booked order shows waybill ready and looks up tracking", async ({ page }) => {
    await openOrder(
      page,
      order({
        fulfilment: fulfilment({
          parcel: { weightKg: 0.168, lengthCm: 32, widthCm: 24, heightCm: 4 },
          parcelSource: "AUTO_STANDARD",
          parcelMeasurementsVerified: true,
          packedAt: "2026-12-20T08:00:00.000Z",
          autoBookingHeldReason: "Automatic booking is held: the quote of R160.00 is above the per-order limit of R150.00. Approve it manually if the cost is acceptable.",
          autoBookingHeldAt: "2026-12-20T08:00:05.000Z",
        }),
      })
    );
    const held = page.locator("[data-fulfilment-auto-held]");
    await expect(held).toContainText("Needs a person");
    await expect(held).toContainText("above the per-order limit of R150.00");

    const booked = order({
      orderNumber: "SG-2026-FUL2",
      fulfilmentStatus: "READY",
      shipping: { status: "READY", courierName: "The Courier Guy", courierServiceName: "Economy", courierServiceCode: "ECO", trackingNumber: "TCG123456", trackingUrl: null, estimatedDelivery: null, shippedAt: null, deliveredAt: null, courierShipmentId: "777", courierBookedAt: "2026-12-20T08:00:10.000Z" },
      fulfilment: fulfilment({
        packedAt: "2026-12-20T08:00:00.000Z",
        events: [{ type: "WAYBILL_READY", source: "SYSTEM", message: "Waybill ready to print.", createdAt: "2026-12-20T08:00:20.000Z", actorEmail: null }],
      }),
    });
    await openOrder(page, booked);
    await expect(page.locator('[data-fulfilment-waybill-state="ready"]')).toContainText("Waybill ready to print");
    await expect(page.locator("[data-fulfilment-auto-held]")).toHaveCount(0);
    const lookups = [];
    await page.route("**/api/admin/courier/checks/tracking*", (route) => {
      lookups.push(new URL(route.request().url()).searchParams.get("reference"));
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ attempts: [{ query: "/tracking/shipments?tracking_reference=TCG123456", status: 200 }], ok: true, message: null, status: "collected", events: [], values: {} }) });
    });
    await page.locator('[data-action="fulfilment-tracking-lookup"]').click();
    await expect(page.locator("[data-courier-check-tracking-status]")).toHaveText("collected");
    expect(lookups).toEqual(["TCG123456"]);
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
    // Milestone 207: the page also has a row of checkout record tabs above
    // this one, so the fulfilment row is picked by its own label.
    const fulfilmentTabs = page.locator('nav.admin-view-tabs[aria-label="Order views"]');
    await expect(fulfilmentTabs.locator(".admin-view-tabs__tab.is-active")).toContainText("Awaiting packing");
    await expect(fulfilmentTabs).toContainText("Customer collection 4");
    // A fulfilment view is chosen instead of a checkout record view.
    await expect(page.locator('nav.admin-view-tabs[aria-label="Order records"]')).toBeVisible();
    await expect(page.locator('nav.admin-view-tabs[aria-label="Order records"] .admin-view-tabs__tab.is-active')).toHaveCount(0);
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
    expect(saved[0]).toEqual({ defaultPackagingProfileId: null, bookingCostLimit: "120", dailyCourierSpendLimit: null, trackingEmailsEnabled: true, staffMayApproveDispatch: false, lockerParcelsPerShipment: "1", serviceParcelLimits: [] });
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

  test("Milestone 206.3: Courier Settings saves parcels per locker shipment, service weight limits and the flyer's max packed weight", async ({ page }) => {
    await mockAdminAuth(page);
    const saved = { settings: [], profiles: [] };
    const flyerProfile = { id: "courier-guy-a4-flyer", name: "Courier Guy A4 Flyer", packagingType: "FLEXIBLE", packagingWeightKg: null, lengthCm: 35, widthCm: 25, heightCm: null, heightAllowanceCm: null, packagingCost: null, innerLengthCm: null, innerWidthCm: null, innerHeightCm: null, maxContentsWeightKg: null, maxPackedWeightKg: 2, isActive: true, isVerified: false };
    await page.route("**/api/admin/courier/settings", (route) => {
      if (route.request().method() === "PUT") {
        saved.settings.push(route.request().postDataJSON());
        return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ settings: {} }) });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: envelope({
          settings: { defaultPackagingProfileId: "courier-guy-a4-flyer", bookingCostLimit: null, trackingEmailsEnabled: true, staffMayApproveDispatch: false, lockerParcelsPerShipment: 1, serviceParcelLimits: [{ code: "LOX", maxWeightKg: 2 }], updatedAt: null },
          packagingProfiles: [flyerProfile],
          status: {
            connected: false,
            apiKeyConfigured: false,
            mode: "production",
            baseUrlHost: null,
            flags: { quotes: false, booking: false, autoBooking: false, statusSync: false, lockerPicker: false },
            dispatchAddress: { company: null, streetAddress: null, localArea: null, city: null, zone: null, code: null },
            dispatchContactConfigured: false,
            approvedServiceCodes: [],
            lockerServiceCodes: ["D2LS - ECO", "D2LM - ECO", "D2LL - ECO"],
            webhook: { secretConfigured: false, url: "https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event", lastEventAt: null },
            recentErrors: [],
          },
        }),
      });
    });
    await page.route("**/api/admin/courier/packaging-profiles/*", (route) => {
      saved.profiles.push(route.request().postDataJSON());
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ profile: flyerProfile }) });
    });
    await page.goto("/admin/courier-settings");
    await expect(page.locator("#courierLockerParcels")).toHaveValue("1");
    await expect(page.locator("#courierServiceLimits")).toHaveValue("LOX: 2 kg");
    // Milestone 206.9: locker compartments, smallest first, and size limits.
    await expect(page.locator("[data-courier-locker-codes]")).toHaveText("D2LS - ECO, D2LM - ECO, D2LL - ECO");
    await page.locator("#courierServiceLimits").fill("LOX: 2\neco = 1,5 kg\nd2ls - eco: 4 kg, 50 x 40 x 7 cm\nD2LM - ECO: 50x40x15");
    await page.locator("[data-admin-courier-settings-form] button[type=submit]").click();
    await expect.poll(() => saved.settings.length).toBe(1);
    expect(saved.settings[0]).toMatchObject({
      lockerParcelsPerShipment: "1",
      serviceParcelLimits: [
        { code: "LOX", maxWeightKg: 2 },
        { code: "ECO", maxWeightKg: 1.5 },
        { code: "D2LS - ECO", maxWeightKg: 4, maxSizeCm: [50, 40, 7] },
        { code: "D2LM - ECO", maxSizeCm: [50, 40, 15] },
      ],
    });

    // Saving the flyer keeps its 2 kg packed limit (an update writes every field).
    const form = page.locator('[data-admin-packaging-profile-form][data-profile-id="courier-guy-a4-flyer"]');
    await expect(form.locator('[name="maxPackedWeightKg"]')).toHaveValue("2");
    await form.locator("button[type=submit]").click();
    await expect.poll(() => saved.profiles.length).toBe(1);
    expect(saved.profiles[0]).toMatchObject({ maxPackedWeightKg: "2", packagingWeightKg: null, isVerified: false });
  });

  test("Milestone 206.3: a product that read 0.00 on the scale is flagged and saved without a weight", async ({ page }) => {
    await mockAdminAuth(page);
    await page.route("**/api/admin/courier/packaging-profiles", (route) => route.fulfill({ status: 200, contentType: "application/json", body: envelope({ profiles: [] }) }));
    const saved = [];
    await page.route("**/api/admin/courier/product-measurements/**", (route) => {
      saved.push(route.request().postDataJSON());
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({}) });
    });
    const m = (overrides) => ({ defaultPackagingProfileId: null, shippingWeightGrams: null, shippingWeightVerified: false, shippingWeightBelowScaleResolution: false, shippingLengthCm: null, shippingWidthCm: null, shippingHeightCm: null, shippingDimensionsVerified: false, ...overrides });
    await page.route("**/api/admin/courier/product-measurements", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: envelope({
          products: [
            { id: "p2", slug: "rotating-wax-crayons-12-colours", name: "12 Colour Rotating Wax Crayons", status: "ACTIVE", ...m({ shippingWeightBelowScaleResolution: true }), variants: [], bundle: null },
            { id: "p4", slug: "markers", name: "Dual Tip Markers", status: "ACTIVE", ...m({}), variants: [], bundle: null },
          ],
        }),
      })
    );
    await page.goto("/admin/courier-products");
    const crayons = page.locator("[data-admin-measurement-form]").filter({ hasText: "12 Colour Rotating Wax Crayons" });
    await expect(crayons).toContainText("Too light for the scale (read 0.00)");
    await expect(crayons.locator('[name="shippingWeightBelowScaleResolution"]')).toBeChecked();
    await expect(crayons.locator('[name="shippingWeightGrams"]')).toHaveValue("");
    await crayons.locator("button[type=submit]").click();
    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0]).toMatchObject({ shippingWeightGrams: null, shippingWeightBelowScaleResolution: true });
    const markers = page.locator("[data-admin-measurement-form]").filter({ hasText: "Dual Tip Markers" });
    await expect(markers).toContainText("Weight not measured");
  });

  test("Milestone 206.15: Courier Settings shows the pilot stage and checklist, pauses and resumes, and saves the daily limit", async ({ page }) => {
    await mockAdminAuth(page);
    const saved = [];
    const automationCalls = [];
    const status = {
      connected: true,
      apiKeyConfigured: true,
      mode: "production",
      baseUrlHost: "api.portal.thecourierguy.co.za",
      flags: { quotes: true, booking: true, autoBooking: true, statusSync: true, lockerPicker: true },
      dispatchAddress: { company: "Seasonedz", streetAddress: "99 Nikkel Street", localArea: "Proclamation Hill", city: "Pretoria", zone: "Gauteng", code: "0183" },
      dispatchContactConfigured: true,
      approvedServiceCodes: ["LPF", "ECO"],
      lockerServiceCodes: ["D2LS - ECO"],
      webhook: { secretConfigured: true, url: "https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event", lastEventAt: null },
      recentErrors: [],
    };
    const check = (key, ok) => ({ key, label: key, ok, detail: `${key} detail` });
    let paused = false;
    await page.route("**/api/admin/courier/settings", (route) => {
      if (route.request().method() === "PUT") {
        saved.push(route.request().postDataJSON());
        return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ settings: {} }) });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: envelope({
          settings: { bookingCostLimit: 200, dailyCourierSpendLimit: null, trackingEmailsEnabled: true, staffMayApproveDispatch: false, lockerParcelsPerShipment: 1, serviceParcelLimits: [], updatedAt: null },
          packagingProfiles: [],
          status,
          automation: {
            stage: paused ? "PAUSED" : "PILOT_WAITING",
            active: !paused,
            released: false,
            releasedAt: null,
            paused,
            pausedAt: paused ? "2026-12-20T08:00:00.000Z" : null,
            pausedReason: paused ? "The pilot booking for SG-2026-0001 was refused by Courier Guy." : null,
            pilotAuthorised: true,
            pilotOrderNumber: paused ? "SG-2026-0001" : null,
            spentToday: 0,
            bookingCostLimit: 200,
            dailyCourierSpendLimit: 2000,
            trackingSyncObserveOnly: true,
            trackingReleasedAt: null,
            checks: [check("switches", true), check("limits", true), check("pilot_authorised", true), check("booking", false), check("collection", false), check("waybill", false), check("tracking_lookup", false), check("webhook", false)],
          },
        }),
      });
    });
    await page.route("**/api/admin/courier/automation", (route) => {
      automationCalls.push(route.request().postDataJSON());
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ automation: {} }, "Automatic booking paused.") });
    });
    await page.goto("/admin/courier-settings");
    const card = page.locator("[data-courier-automation]");
    await expect(card).toHaveAttribute("data-stage", "PILOT_WAITING");
    await expect(card).toContainText("Pilot ready");
    await expect(card.locator('[data-courier-automation-check="booking"]')).toHaveAttribute("data-ok", "false");
    await expect(card.locator('[data-courier-automation-check="limits"]')).toHaveAttribute("data-ok", "true");
    const button = card.locator('[data-action="courier-automation"]');
    await expect(button).toHaveText("Pause automatic booking");
    await expect(button).toBeEnabled();

    await page.locator("[data-courier-daily-limit]").fill("2000");
    await page.locator("[data-admin-courier-settings-form] button[type=submit]").click();
    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0].dailyCourierSpendLimit).toBe("2000");
    expect(saved[0].bookingCostLimit).toBe("200");

    // Pausing is immediate, no confirmation.
    await button.click();
    await expect.poll(() => automationCalls.length).toBe(1);
    expect(automationCalls[0]).toEqual({ paused: true });

    paused = true;
    await page.reload();
    await expect(card).toHaveAttribute("data-stage", "PAUSED");
    await expect(card.locator("[data-courier-automation-paused]")).toContainText("was refused by Courier Guy");
    await expect(card).toContainText("Pilot order: SG-2026-0001");
    await expect(button).toHaveText("Resume automatic booking");
    page.once("dialog", (dialog) => dialog.accept());
    await button.click();
    await expect.poll(() => automationCalls.length).toBe(2);
    expect(automationCalls[1]).toEqual({ paused: false });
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
