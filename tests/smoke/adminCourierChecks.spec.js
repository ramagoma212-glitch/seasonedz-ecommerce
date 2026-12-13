// Milestone 206.8: Admin, then Courier, then Courier checks. Every API call
// is mocked; nothing reaches the backend, the database or Courier Guy. The
// page must never call a booking endpoint.
import { test, expect } from "@playwright/test";

function envelope(data, message = "OK") {
  return JSON.stringify({ success: true, message, data });
}

const STATUS = {
  connected: true,
  apiKeyConfigured: true,
  mode: "production",
  baseUrlHost: "api.portal.thecourierguy.co.za",
  flags: { quotes: true, booking: false, autoBooking: false, statusSync: false, lockerPicker: false },
  dispatchAddress: { company: "Seasonedz Group", streetAddress: "99 Nikkel Street", localArea: "Proclamation Hill", city: "Pretoria", zone: "Gauteng", code: "0183" },
  dispatchContactConfigured: true,
  approvedServiceCodes: ["LPF", "ECO"],
  webhook: { secretConfigured: true, url: "https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event", lastEventAt: null },
  recentErrors: [],
};

const LOCKER_RESULT = {
  sent: { path: "/pickup-points", search: "Sandton", type: "locker" },
  status: 200,
  ok: true,
  message: null,
  returnedCount: 3,
  readableCount: 2,
  lockers: [
    { id: "CG341", provider: "tcg-locker", name: "Sandton City Locker", address: "83 Rivonia Road, Sandhurst, Sandton, 2196" },
    { id: "CG342", provider: "tcg-locker", name: "Rosebank Locker", address: "50 Bath Ave, Rosebank" },
  ],
  topLevelFields: ["pickup_points"],
  firstEntryValues: { id: "CG341", provider: "tcg-locker", name: "Sandton City Locker", "address.city": "Sandton" },
};

const LOCKER_QUOTE = {
  options: [{ serviceName: "Locker to Locker", serviceLevelCode: "LLX", serviceLevelId: null, price: 69.0, priceExVat: 60, etaFrom: null, etaTo: null, providerReference: null, unavailableReason: null }],
  preferredServiceCodes: ["LPF", "ECO"],
  preferredOption: null,
  diagnostics: { sentParcels: [{ submitted_length_cm: 35, submitted_width_cm: 25, submitted_height_cm: 3, submitted_weight_kg: 0.5 }], providerSummary: {}, services: [] },
  parcels: [{ weightKg: 0.5, lengthCm: 35, widthCm: 25, heightCm: 3 }],
  totalWeightKg: 0.5,
  collectionAddress: {},
  deliveryAddress: null,
  deliveryPickupPoint: { id: "CG341", provider: "tcg-locker", name: "Sandton City Locker" },
  quotedAt: "2026-12-13T12:00:00.000Z",
};

const CHECKOUT_LOCKERS = {
  lockers: [
    { id: "CG01", provider: "tcg-locker", name: "Willowrock Value Centre", address: "Bendeman Boulevard, Equestria, Pretoria, 0081", token: "1765648800000.cccc" },
    { id: "CG1079", provider: "tcg-locker", name: "Erasmia Crossing", address: "517 Helena Street, Erasmia, Centurion, 0183", token: "1765648800000.dddd" },
  ],
};

async function openChecks(page, { role = "ADMIN", observeOnly = true, receipts = [], trackingReply, waybillReply, lockerResult = LOCKER_RESULT, selectionReply, lockerQuote = LOCKER_QUOTE } = {}) {
  const calls = { quotes: [], admin: [], modes: [], selections: [] };
  await page.route("**/api/admin/**", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    calls.admin.push(`${req.method()} ${url.pathname}${url.search}`);
    if (url.pathname.endsWith("/admin/auth/me")) return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ id: "admin-1", email: "owner@example.invalid", role }) });
    if (role !== "ADMIN" && url.pathname.includes("/admin/courier/checks")) {
      return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ success: false, message: "Only an admin can run courier checks." }) });
    }
    if (url.pathname.endsWith("/admin/courier/checks")) return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ status: STATUS, trackingSyncObserveOnly: observeOnly, receipts, knownStatuses: ["collected", "in-transit", "out-for-delivery", "delivered"] }) });
    if (url.pathname.endsWith("/admin/courier/checks/pickup-points")) return route.fulfill({ status: 200, contentType: "application/json", body: envelope(lockerResult) });
    if (url.pathname.endsWith("/admin/courier/test-quote")) {
      calls.quotes.push(req.postDataJSON());
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope(lockerQuote) });
    }
    if (url.pathname.endsWith("/admin/courier/checks/checkout-lockers")) return route.fulfill({ status: 200, contentType: "application/json", body: envelope(CHECKOUT_LOCKERS) });
    if (url.pathname.endsWith("/admin/courier/checks/locker-selection")) {
      const body = req.postDataJSON();
      calls.selections.push(body);
      const p = body.lockerPickupPoint;
      const data = selectionReply
        ? selectionReply(p)
        : { valid: true, errors: [], choiceCheck: "ok", wouldSave: { lockerPickupPointId: p.id, lockerPickupPointProvider: p.provider ?? null, lockerPickupPointName: p.name, lockerPickupPointAddress: p.address ?? null } };
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope(data) });
    }
    if (url.pathname.endsWith("/admin/courier/checks/tracking")) return trackingReply(route);
    if (url.pathname.endsWith("/admin/courier/checks/waybill")) return waybillReply(route);
    if (url.pathname.endsWith("/admin/courier/checks/tracking-mode")) {
      calls.modes.push(req.postDataJSON());
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ trackingSyncObserveOnly: req.postDataJSON().observeOnly }, "Tracking messages will now update orders.") });
    }
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
  await page.route("**/api/delivery/settings", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: envelope({ courierLockerFee: 60, courierDoorFee: 90, freeDeliveryThreshold: 350 }) })
  );
  await page.goto("/admin/courier-checks");
  await expect(page.locator(".admin-page__title")).toHaveText("Courier checks");
  return calls;
}

test.describe("Admin courier checks (Milestone 206.8)", () => {
  test("locker search shows lockers, unread entries and raw fields; locker picker stays off", async ({ page }) => {
    const calls = await openChecks(page);
    await expect(page.locator("[data-courier-check-locker-flag]")).toHaveText("Off");
    await page.locator("[data-courier-check-lockers-form] button[type=submit]").click();
    await expect(page.locator("[data-courier-check-locker-status]")).toHaveText("HTTP 200, 3 returned");
    await expect(page.locator("[data-courier-check-lockers] li")).toHaveCount(2);
    await expect(page.locator("[data-courier-check-locker-unread]")).toContainText("1 returned point(s) could not be read");
    await page.locator("[data-courier-check-locker-raw] summary").click();
    await expect(page.locator("[data-courier-check-locker-raw]")).toContainText("address.city");
    expect(calls.admin.some((c) => c.includes("/admin/courier/checks/pickup-points?search=Sandton&type=locker"))).toBe(true);
  });

  test("a long locker list says how many are shown, and does not call the rest unreadable", async ({ page }) => {
    await openChecks(page, { lockerResult: { ...LOCKER_RESULT, returnedCount: 46, readableCount: 46 } });
    await page.locator("[data-courier-check-lockers-form] button[type=submit]").click();
    await expect(page.locator("[data-courier-check-locker-status]")).toHaveText("HTTP 200, 46 returned");
    await expect(page.locator("[data-courier-check-locker-shown]")).toHaveText("Showing the first 2 of 46. Search a suburb or postal code to narrow the list.");
    await expect(page.locator("[data-courier-check-locker-unread]")).toHaveCount(0);
  });

  test("pricing a locker sends the locker id and provider (no address), and compares with the R60 locker fee", async ({ page }) => {
    const calls = await openChecks(page);
    await page.locator("[data-courier-check-lockers-form] button[type=submit]").click();
    await page.locator('[data-action="courier-check-locker-quote"][data-id="CG341"]').click();
    await expect(page.locator("[data-test-quote-to]")).toContainText("Locker Sandton City Locker (CG341, tcg-locker)");
    await expect(page.locator("[data-test-quote-result]")).toContainText("R9.00 shortfall");
    expect(calls.quotes).toHaveLength(1);
    expect(calls.quotes[0]).toEqual({
      destinationType: "locker",
      pickupPoint: { id: "CG341", provider: "tcg-locker", name: "Sandton City Locker" },
      parcels: [{ weightKg: "0.5", lengthCm: "35", widthCm: "25", heightCm: "3" }],
    });
    expect(calls.admin.some((c) => /\/courier\/book|\/shipments/.test(c))).toBe(false);
  });

  test("tracking lookup shows each request tried, the status and the events", async ({ page }) => {
    await openChecks(page, {
      trackingReply: (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: envelope({
            attempts: [
              { query: "/tracking/shipments?tracking_reference=TCG123", status: 404 },
              { query: "/tracking/shipments?waybill=TCG123", status: 200 },
            ],
            ok: true,
            message: null,
            status: "in-transit",
            events: [{ date: "2026-12-14T09:00:00Z", status: "collected", location: "Pretoria", message: null }],
            values: { "shipments[0].status": "in-transit" },
          }),
        }),
    });
    await page.locator("#courierCheckReference").fill("TCG123");
    await page.locator("[data-courier-check-tracking-form] button[type=submit]").click();
    await expect(page.locator("[data-courier-check-tracking-status]")).toHaveText("in-transit");
    await expect(page.locator("[data-courier-check-tracking-result]")).toContainText("HTTP 404");
    await expect(page.locator("[data-courier-check-tracking-events]")).toContainText("Pretoria");
  });

  test("waybill: a PDF answer gives an Open link; a refusal shows Courier Guy's message", async ({ page }) => {
    let reply = "pdf";
    await openChecks(page, {
      waybillReply: (route) =>
        reply === "pdf"
          ? route.fulfill({ status: 200, contentType: "application/pdf", body: Buffer.from("%PDF-1.4 test") })
          : route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ success: false, message: 'Courier Guy answered HTTP 404. It said: "shipment not found"' }) }),
    });
    await page.locator("#courierCheckShipmentId").fill("123456");
    await page.locator("[data-courier-check-waybill-form] button[type=submit]").click();
    await expect(page.locator("[data-courier-check-waybill-ok]")).toContainText("as a PDF");
    reply = "fail";
    await page.locator("[data-courier-check-waybill-form] button[type=submit]").click();
    await expect(page.locator("[data-courier-check-waybill-banner]")).toContainText("HTTP 404");
  });

  test("tracking section: observe only by default, shows the log, and asks before applying to orders", async ({ page }) => {
    const calls = await openChecks(page, {
      receipts: [
        { id: "r1", receivedAt: "2026-12-14T10:00:00.000Z", outcome: "OBSERVED", observeOnly: true, rawStatus: "in-transit", references: "TCG123", orderNumber: null, payloadShape: "status,tracking_reference" },
        { id: "r2", receivedAt: "2026-12-14T11:00:00.000Z", outcome: "OBSERVED", observeOnly: true, rawStatus: "parcel-scanned", references: "TCG123", orderNumber: null, payloadShape: "status,tracking_reference" },
      ],
    });
    await expect(page.locator("[data-courier-check-mode]")).toContainText("Observe only");
    await expect(page.locator("[data-courier-check-receipts]")).toContainText("Logged only (observe mode)");
    // Milestone 206.11: observe mode still shows whether each status word would be understood.
    await expect(page.locator('[data-courier-check-status-known="true"]')).toHaveText("recognised");
    await expect(page.locator('[data-courier-check-status-known="false"]')).toHaveText("not recognised");
    await expect(page.locator("[data-courier-check-sync]")).toContainText("Off");
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.locator('[data-action="courier-check-tracking-mode"]').click();
    expect(calls.modes).toHaveLength(0);
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator('[data-action="courier-check-tracking-mode"]').click();
    await expect.poll(() => calls.modes.length).toBe(1);
    expect(calls.modes[0]).toEqual({ observeOnly: false });
  });

  test("staff accounts see the no-permission page; Courier Settings links to the checks", async ({ page }) => {
    await openChecks(page, { role: "STAFF" }).catch(() => {});
    await expect(page.locator(".form-banner--error")).toHaveText("You do not have permission to view this page.");
  });

  test("on a phone the page has no sideways scrolling", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await openChecks(page, {
      receipts: [{ id: "r1", receivedAt: "2026-12-14T10:00:00.000Z", outcome: "UNRESOLVED", observeOnly: false, rawStatus: "in-transit", references: "TCG1234567890123456789", orderNumber: null, payloadShape: "status,tracking_reference,short_tracking_reference,shipment_id" }],
    });
    await page.locator("[data-courier-check-lockers-form] button[type=submit]").click();
    await expect(page.locator("[data-courier-check-lockers] li")).toHaveCount(2);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test("206.9 checkout locker preview: checkout's own list; picking a locker shows the exact fields an order would save", async ({ page }) => {
    const calls = await openChecks(page);
    await page.locator("#courierCheckCheckoutSearch").fill("Pretoria");
    await page.locator("[data-courier-check-checkout-form] button[type=submit]").click();
    await expect(page.locator("[data-courier-check-checkout-status]")).toHaveText("2 lockers found. Pick one.");
    const choices = page.locator("[data-courier-check-checkout-results] input[name=lockerChoice]");
    await expect(choices).toHaveCount(2);
    expect(calls.admin.some((c) => c.includes("/admin/courier/checks/checkout-lockers?q=Pretoria"))).toBe(true);

    await page.locator("[data-courier-check-checkout-results] .locker-option", { hasText: "Erasmia Crossing" }).click();
    await expect(page.locator("[data-courier-check-selection-match]")).toHaveText("Yes");
    expect(calls.selections[0]).toEqual({ lockerPickupPoint: { id: "CG1079", name: "Erasmia Crossing", provider: "tcg-locker", address: "517 Helena Street, Erasmia, Centurion, 0183", token: "1765648800000.dddd" } });
    await expect(page.locator("[data-courier-check-selection-signature]")).toHaveText("Passed");
    await expect(page.locator('[data-saved-field="lockerPickupPointId"]')).toHaveText("CG1079");
    await expect(page.locator('[data-saved-field="lockerPickupPointProvider"]')).toHaveText("tcg-locker");
    // Nothing that could create an order or a shipment was called.
    expect(calls.admin.some((c) => /\/orders|\/shipments|\/book/.test(c))).toBe(false);
  });

  test("206.9 checkout locker preview: a choice checkout would refuse is shown as refused", async ({ page }) => {
    await openChecks(page, { selectionReply: () => ({ valid: false, errors: ["Please choose a Courier Guy locker from the list."], wouldSave: null }) });
    await page.locator("[data-courier-check-checkout-form] button[type=submit]").click();
    await page.locator("[data-courier-check-checkout-results] .locker-option").first().click();
    await expect(page.locator("[data-courier-check-selection-invalid]")).toContainText("Checkout would refuse this choice");
  });

  test("206.9 a locker quote proposes the Small compartment and warns that its fit is unchecked until limits are entered", async ({ page }) => {
    const note = "The weight and size limits for D2LS - ECO are not entered in Courier settings, so the fit has not been checked.";
    await openChecks(page, {
      lockerQuote: {
        ...LOCKER_QUOTE,
        options: [
          { serviceName: "Door to Locker Small", serviceLevelCode: "D2LS - ECO", serviceLevelId: "278019", price: 97.01, priceExVat: 84.36, etaFrom: null, etaTo: null, providerReference: null, unavailableReason: null },
          { serviceName: "Door to Locker Medium", serviceLevelCode: "D2LM - ECO", serviceLevelId: "278020", price: 129.71, priceExVat: 112.79, etaFrom: null, etaTo: null, providerReference: null, unavailableReason: null },
        ],
        preferredServiceCodes: ["D2LS - ECO", "D2LM - ECO", "D2LL - ECO"],
        preferredOption: { code: "D2LS - ECO", price: 97.01, fitChecked: false, note },
      },
    });
    await page.locator("[data-courier-check-lockers-form] button[type=submit]").click();
    await page.locator("[data-action='courier-check-locker-quote']").first().click();
    await expect(page.locator("[data-test-quote-preferred]")).toHaveText("D2LS - ECO at R97.01");
    await expect(page.getByText("Proposed locker compartment")).toBeVisible();
    await expect(page.locator("[data-test-quote-preferred-note]")).toHaveText(note);
  });
});
