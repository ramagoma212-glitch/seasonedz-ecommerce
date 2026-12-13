// Milestone 206.5: Admin, then Courier, then Test quote. Every API call is
// mocked; nothing reaches the backend, the database or Courier Guy, and
// nothing is booked or charged.
import { test, expect } from "@playwright/test";

function envelope(data, message = "OK") {
  return JSON.stringify({ success: true, message, data });
}

function failure(status, message, errors) {
  return { status, contentType: "application/json", body: JSON.stringify({ success: false, message, errors }) };
}

const FLYER = { id: "courier-guy-a4-flyer", name: "Courier Guy A4 Flyer", packagingType: "FLEXIBLE", packagingWeightKg: null, lengthCm: 35, widthCm: 25, heightCm: null, heightAllowanceCm: 0.5, packagingCost: 4.5, isActive: true, isVerified: false };

function settings({ connected = true } = {}) {
  return envelope({
    settings: { bookingCostLimit: null, trackingEmailsEnabled: true, staffMayApproveDispatch: false, lockerParcelsPerShipment: 1, serviceParcelLimits: [], updatedAt: null },
    packagingProfiles: [FLYER],
    status: {
      connected,
      apiKeyConfigured: connected,
      mode: "production",
      baseUrlHost: "api.portal.thecourierguy.co.za",
      flags: { quotes: connected, booking: false, autoBooking: false, statusSync: false, lockerPicker: false },
      dispatchAddress: { company: "Seasonedz Group", streetAddress: "99 Nikkel Street", localArea: "Proclamation Hill", city: "Pretoria", zone: "Gauteng", code: "0183" },
      dispatchContactConfigured: true,
      approvedServiceCodes: ["LPF", "ECO"],
      webhook: { secretConfigured: true, url: "https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event", lastEventAt: null },
      recentErrors: [],
    },
  });
}

function quoteResult(destination, parcels, options) {
  return {
    options,
    parcels,
    totalWeightKg: Number(parcels.reduce((s, p) => s + p.weightKg, 0).toFixed(3)),
    collectionAddress: { company: "Seasonedz Group", street_address: "99 Nikkel Street", local_area: "Proclamation Hill", city: "Pretoria", zone: "Gauteng", country: "ZA", code: "0183", type: "business" },
    deliveryAddress: { company: "Test quote", street_address: destination.streetAddress, local_area: destination.suburb, city: destination.city, zone: destination.province, country: "ZA", code: destination.postalCode, type: destination.type },
    quotedAt: "2026-12-13T12:00:00.000Z",
  };
}

const opt = (code, name, price, priceExVat, etaFrom, etaTo, extra = {}) => ({ serviceName: name, serviceLevelCode: code, serviceLevelId: null, price, priceExVat, etaFrom, etaTo, providerReference: null, unavailableReason: null, ...extra });

// Opens the page with the admin APIs mocked. `reply` answers the test
// quote request; every admin request URL is recorded.
async function openTestQuote(page, { reply, connected = true } = {}) {
  const calls = { quotes: [], admin: [] };
  await page.route("**/api/admin/**", (route) => {
    const url = new URL(route.request().url());
    calls.admin.push(`${route.request().method()} ${url.pathname}`);
    if (url.pathname.endsWith("/admin/auth/me")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ id: "admin-1", email: "owner@example.invalid", role: "ADMIN" }) });
    }
    if (url.pathname.endsWith("/admin/courier/settings")) return route.fulfill({ status: 200, contentType: "application/json", body: settings({ connected }) });
    if (url.pathname.endsWith("/admin/courier/test-quote")) {
      const body = route.request().postDataJSON();
      calls.quotes.push(body);
      return reply ? reply(route, body) : route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
    }
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
  await page.route("**/api/delivery/settings", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: envelope({ courierLockerFee: 60, courierDoorFee: 90, freeDeliveryThreshold: 350 }) })
  );
  await page.goto("/admin/courier-test-quote");
  await expect(page.locator(".admin-page__title")).toHaveText("Courier Test Quote");
  return calls;
}

const form = (page) => page.locator("[data-courier-test-quote-form]");

test.describe("Admin courier test quote (Milestone 206.5)", () => {
  test("Courier Settings links to Test quote; the page shows the dispatch address and the A4 flyer", async ({ page }) => {
    await openTestQuote(page);
    await page.goto("/admin/courier-settings");
    await page.locator(".admin-page__subtitle a", { hasText: "Test quote" }).click();
    await expect(page).toHaveURL(/\/admin\/courier-test-quote$/);
    await expect(page.locator("[data-test-quote-from]")).toHaveText("Seasonedz Group, 99 Nikkel Street, Proclamation Hill, Pretoria, Gauteng, 0183");
    await expect(page.locator("[data-test-quote-profile] option", { hasText: "Courier Guy A4 Flyer" })).toHaveText("Courier Guy A4 Flyer (35 x 25 cm, not verified)");
    await expect(page.locator("[data-test-quote-not-connected]")).toHaveCount(0);
    await expect(page.locator("[data-test-quote-parcel='1']")).toBeVisible();
    await expect(page.locator("[data-test-quote-parcel='2']")).toBeHidden();
    await expect(page.locator(".admin-page")).not.toContainText(/api key:|Bearer/i);
  });

  test("one flyer to Sandton: sends only test values and shows services, VAT, delivery dates and the profit against the door fee", async ({ page }) => {
    const calls = await openTestQuote(page, {
      reply: (route, body) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: envelope(
            quoteResult(body.destination, [{ weightKg: 0.5, lengthCm: 35, widthCm: 25, heightCm: 3 }], [
              opt("LOF", "Local Overnight Flyer", 117.3, 102, "2026-12-14T00:00:00Z", "2026-12-14T00:00:00Z"),
              opt("LSF", "Local Same Day Flyer", 134.55, 117, "2026-12-13T00:00:00Z", "2026-12-13T00:00:00Z"),
            ])
          ),
        }),
    });
    await page.locator("[data-action='test-quote-preset'][data-preset='sandton']").click();
    await page.locator("[data-test-quote-profile]").selectOption("courier-guy-a4-flyer");
    await page.locator("[data-action='test-quote-fill-profile']").click();
    await expect(page.locator("#testQuoteP1lengthCm")).toHaveValue("35");
    await expect(page.locator("#testQuoteP1widthCm")).toHaveValue("25");
    await page.locator("#testQuoteP1weightKg").fill("0.5");
    await page.locator("#testQuoteP1heightCm").fill("3");
    await page.locator("[data-test-quote-submit]").click();

    await expect(page.locator("[data-test-quote-result]")).toBeVisible();
    expect(calls.quotes).toEqual([
      {
        destination: { streetAddress: "83 Rivonia Road", suburb: "Sandhurst", city: "Sandton", province: "Gauteng", postalCode: "2196", type: "business" },
        parcels: [{ weightKg: "0.5", lengthCm: "35", widthCm: "25", heightCm: "3" }],
      },
    ]);
    const lof = page.locator("[data-test-quote-option='LOF']");
    await expect(lof).toContainText("Local Overnight Flyer");
    await expect(lof).toContainText("R117.30");
    await expect(lof).toContainText("R102.00");
    // Door fee R90, minus R117.30 courier, minus R4.50 flyer cost.
    await expect(lof.locator("[data-test-quote-margin]")).toHaveText("R31.80 shortfall");
    await expect(page.locator("[data-test-quote-cheapest]")).toHaveText("R117.30 (LOF)");
    await expect(page.locator("[data-test-quote-safe]")).toHaveText("Nothing was booked or saved. Courier charges: R0.");
    await expect(page.locator("[data-test-quote-result]")).toContainText("Compared with door delivery at R90.00 and packaging of R4.50.");
    // Only the settings and the test quote are requested: no order, booking or measurement call.
    expect(calls.admin.filter((c) => !/\/admin\/(auth\/me|courier\/settings|courier\/test-quote)$/.test(c))).toEqual([]);
  });

  test("several flyers to Cape Town: every parcel is sent and the comparison follows the chosen customer fee", async ({ page }) => {
    const calls = await openTestQuote(page, {
      reply: (route, body) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: envelope(
            quoteResult(body.destination, body.parcels.map((p) => ({ weightKg: Number(p.weightKg), lengthCm: Number(p.lengthCm), widthCm: Number(p.widthCm), heightCm: Number(p.heightCm) })), [
              opt("ECO", "Economy", 145.2, null, 3, 5),
              opt("OVN", "Overnight", 197, 171.3, "2026-12-15T00:00:00Z", "2026-12-15T00:00:00Z", { unavailableReason: "A parcel weighs 1.8 kg, more than the 1.5 kg this service allows per parcel." }),
            ])
          ),
        }),
    });
    await page.locator("[data-action='test-quote-preset'][data-preset='cape-town']").click();
    await page.locator("[data-test-quote-parcel-count]").selectOption("2");
    await expect(page.locator("[data-test-quote-parcel='2']")).toBeVisible();
    await expect(page.locator("[data-test-quote-parcel='3']")).toBeHidden();
    for (const [n, w, h] of [[1, "1.8", "4"], [2, "0.9", "3"]]) {
      await page.locator(`#testQuoteP${n}weightKg`).fill(w);
      await page.locator(`#testQuoteP${n}lengthCm`).fill("35");
      await page.locator(`#testQuoteP${n}widthCm`).fill("25");
      await page.locator(`#testQuoteP${n}heightCm`).fill(h);
    }
    await page.locator("[data-test-quote-fee]").selectOption("locker");
    await page.locator("[data-test-quote-submit]").click();

    await expect(page.locator("[data-test-quote-result]")).toBeVisible();
    expect(calls.quotes[0].parcels).toEqual([
      { weightKg: "1.8", lengthCm: "35", widthCm: "25", heightCm: "4" },
      { weightKg: "0.9", lengthCm: "35", widthCm: "25", heightCm: "3" },
    ]);
    expect(calls.quotes[0].destination).toMatchObject({ city: "Cape Town", province: "Western Cape", postalCode: "8001" });
    await expect(page.locator("[data-test-quote-parcel-total]")).toHaveText("2 (total 2.7 kg)");
    const eco = page.locator("[data-test-quote-option='ECO']");
    await expect(eco).toContainText("Not given");
    await expect(eco).toContainText("3 days to 5 days");
    await expect(eco.locator("[data-test-quote-margin]")).toHaveText("R85.20 shortfall");
    await expect(page.locator("[data-test-quote-option='OVN'] [data-test-quote-unavailable]")).toContainText("1.5 kg");
    await expect(page.locator("[data-test-quote-cheapest]")).toHaveText("R145.20 (ECO)");

    // Same answer, compared with free delivery instead.
    await page.locator("[data-test-quote-fee]").selectOption("free");
    await page.locator("[data-test-quote-submit]").click();
    await expect(page.locator("[data-test-quote-option='ECO'] [data-test-quote-margin]")).toHaveText("R145.20 shortfall");
    expect(calls.quotes).toHaveLength(2);
  });

  test("errors are explained: rejected API key, address problem, invalid details, Courier Guy down, too many requests, server unreachable", async ({ page }) => {
    const replies = [
      (route) => route.fulfill(failure(502, "Courier Guy rejected the API key (HTTP 401). Check COURIER_GUY_API_KEY and COURIER_GUY_BASE_URL in Render.", [{ field: "kind", message: "AUTHENTICATION" }])),
      (route) => route.fulfill(failure(422, 'Courier Guy could not price this address or parcel (HTTP 422). Courier Guy said: "delivery_address.code is invalid"', [{ field: "kind", message: "ADDRESS" }])),
      (route) => route.fulfill(failure(400, "Check the highlighted test quote details.", [{ field: "kind", message: "VALIDATION" }, { field: "destination.postalCode", message: "Postal code must be 4 digits." }])),
      (route) => route.fulfill(failure(502, "Courier Guy is busy or having problems (HTTP 503). Nothing was charged. Try again in a few minutes.", [{ field: "kind", message: "UNAVAILABLE" }])),
      (route) => route.fulfill(failure(429, "Too many requests. Please try again later.")),
      (route) => route.abort("failed"),
    ];
    let i = 0;
    await openTestQuote(page, { reply: (route) => replies[i++](route) });
    await page.locator("[data-action='test-quote-preset'][data-preset='sandton']").click();
    await page.locator("#testQuoteP1weightKg").fill("0.5");

    const expectError = async (title, text) => {
      await page.locator("[data-test-quote-submit]").click();
      const box = page.locator("[data-test-quote-error]");
      await expect(box).toBeVisible();
      await expect(box.locator("[data-test-quote-error-title]")).toHaveText(title);
      if (text) await expect(box).toContainText(text);
      await expect(box).toContainText("Nothing was booked or charged.");
      await expect(page.locator("[data-test-quote-results]")).toBeEmpty();
      await expect(page.locator("[data-test-quote-submit]")).toBeEnabled();
    };
    await expectError("Courier Guy rejected the API key", "COURIER_GUY_API_KEY");
    await expectError("Courier Guy could not use this address or parcel", "delivery_address.code is invalid");
    await expectError("Some details need fixing", "Postal code must be 4 digits.");
    await expectError("Courier Guy is not answering right now", "HTTP 503");
    await expectError("Too many test quotes", "Too many requests");
    await expectError("The test quote did not work", "Could not reach the Seasonedz server");
    // Still on the page, not sent to the admin login.
    await expect(page).toHaveURL(/\/admin\/courier-test-quote$/);
  });

  test("warns when quotes are switched off in Render", async ({ page }) => {
    await openTestQuote(page, { connected: false });
    await expect(page.locator("[data-test-quote-not-connected]")).toContainText("switched off or not fully set up in Render");
  });

  test("fits a 375px phone screen", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await openTestQuote(page, {
      reply: (route, body) =>
        route.fulfill({ status: 200, contentType: "application/json", body: envelope(quoteResult(body.destination, [{ weightKg: 0.5, lengthCm: 35, widthCm: 25, heightCm: 3 }], [opt("LOF", "Local Overnight Flyer", 117.3, 102, null, null)])) }),
    });
    await page.locator("[data-action='test-quote-preset'][data-preset='sandton']").click();
    await page.locator("#testQuoteP1weightKg").fill("0.5");
    await page.locator("[data-test-quote-submit]").click();
    await expect(page.locator("[data-test-quote-result]")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  // --- Milestone 206.6 -------------------------------------------------------------
  const LIVE_SANDTON_TWO = (body) => ({
    ...quoteResult(body.destination, [{ weightKg: 1.8, lengthCm: 35, widthCm: 25, heightCm: 4 }, { weightKg: 0.9, lengthCm: 35, widthCm: 25, heightCm: 3 }], [
      opt("LPF", "Local Priority Flyer", 128.86, 112.05, "2026-12-14T00:00:00Z", "2026-12-15T00:00:00Z"),
      opt("LPP", "Local Priority Parcel", 148.18, 128.85, "2026-12-14T00:00:00Z", "2026-12-15T00:00:00Z"),
      opt("LSP", "Local Same Day Parcel", 154.34, 134.21, "2026-12-14T00:00:00Z", "2026-12-14T00:00:00Z"),
      opt("LSF", "Local Same Day Flyer", 154.34, 134.21, "2026-12-14T00:00:00Z", "2026-12-14T00:00:00Z"),
      opt("SDX", "Same Day Express", 1203.01, 1046.1, "2026-12-14T00:00:00Z", "2026-12-14T00:00:00Z"),
    ]),
    preferredServiceCodes: ["LPF", "ECO"],
    preferredOption: { code: "LPF", price: 128.86 },
    diagnostics: {
      sentParcels: [
        { submitted_length_cm: 35, submitted_width_cm: 25, submitted_height_cm: 4, submitted_weight_kg: 1.8 },
        { submitted_length_cm: 35, submitted_width_cm: 25, submitted_height_cm: 3, submitted_weight_kg: 0.9 },
      ],
      providerSummary: { message: "ok" },
      services: [{ code: "LPF", name: "Local Priority Flyer", values: { rate: 128.86, "base_rate.total_calculated_weight": 2.7, "base_rate.group_name": "Flyer" } }],
    },
  });

  async function runSandtonTwo(page) {
    await page.locator("[data-action='test-quote-preset'][data-preset='sandton']").click();
    await page.locator("[data-test-quote-parcel-count]").selectOption("2");
    await page.locator("#testQuoteP1weightKg").fill("1.8");
    await page.locator("#testQuoteP2weightKg").fill("0.9");
    await page.locator("[data-test-quote-submit]").click();
    await expect(page.locator("[data-test-quote-result]")).toBeVisible();
  }

  test("206.6: LPF is marked as the proposed preferred service and the breakdown shows both parcels were sent", async ({ page }) => {
    await openTestQuote(page, { reply: (route, body) => route.fulfill({ status: 200, contentType: "application/json", body: envelope(LIVE_SANDTON_TWO(body)) }) });
    await runSandtonTwo(page);
    await expect(page.locator("[data-test-quote-option='LPF'] [data-test-quote-preferred-badge]")).toHaveText("Proposed preferred");
    await expect(page.locator("[data-test-quote-preferred-badge]")).toHaveCount(1);
    await expect(page.locator("[data-test-quote-preferred]")).toHaveText("LPF at R128.86");
    const details = page.locator("[data-test-quote-details]");
    await details.locator("summary").click();
    await expect(details.locator("[data-test-quote-sent-count]")).toHaveText("Sent to Courier Guy: 2 parcels");
    await expect(details.locator("[data-test-quote-sent] li")).toHaveText(["Parcel 1: 1.8 kg, 35 x 25 x 4 cm", "Parcel 2: 0.9 kg, 35 x 25 x 3 cm"]);
    await expect(details).toContainText("base_rate.total_calculated_weight");
    await expect(details).toContainText("2.7");
  });

  for (const width of [1280, 1024]) {
    test(`206.6: on a ${width}px laptop screen the whole price table fits, including the profit or shortfall column`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openTestQuote(page, { reply: (route, body) => route.fulfill({ status: 200, contentType: "application/json", body: envelope(LIVE_SANDTON_TWO(body)) }) });
      await runSandtonTwo(page);
      const fits = await page.locator("[data-test-quote-result] .admin-table-wrap").evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
      expect(fits).toBe(true);
      await expect(page.locator("[data-test-quote-option='SDX'] [data-test-quote-margin]")).toBeInViewport({ ratio: 1 }).catch(async () => {
        await page.locator("[data-test-quote-option='SDX']").scrollIntoViewIfNeeded();
        await expect(page.locator("[data-test-quote-option='SDX'] [data-test-quote-margin]")).toBeInViewport({ ratio: 1 });
      });
    });
  }

  test("206.6: on a 375px phone each service is a stacked card with labels and nothing scrolls sideways", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await openTestQuote(page, { reply: (route, body) => route.fulfill({ status: 200, contentType: "application/json", body: envelope(LIVE_SANDTON_TWO(body)) }) });
    await runSandtonTwo(page);
    await expect(page.locator("[data-test-quote-table] thead")).toBeHidden();
    const wrapFits = await page.locator("[data-test-quote-result] .admin-table-wrap").evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(wrapFits).toBe(true);
    const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(pageOverflow).toBeLessThanOrEqual(1);
    const label = await page.locator("[data-test-quote-option='LPF'] td[data-label='vs customer fee']").evaluate((el) => getComputedStyle(el, "::before").content);
    expect(label).toContain("vs customer fee");
    await expect(page.locator("[data-test-quote-option='LPF'] [data-test-quote-margin]")).toHaveText("R38.86 shortfall");
  });
});
