// Milestone 209: Admin > ChatGPT. Every API call is mocked.
import { test, expect } from "@playwright/test";

const envelope = (data, message = "OK") => JSON.stringify({ success: true, message, data });
const KEY = "sz_agent_" + "A".repeat(43);

const OVERVIEW = {
  keys: [{ id: "k1", name: "ChatGPT Sites plugin", keyEnding: "WXYZ", scopes: ["coupons:read", "coupons:request"], createdByAdminEmail: "owner@example.invalid", createdAt: "2026-12-15T08:00:00.000Z", expiresAt: "2027-03-15T08:00:00.000Z", lastUsedAt: null, revokedAt: null, status: "ACTIVE" }],
  requests: [
    { requestId: "r1", type: "CREATE_COUPON", summary: "Coupon SUMMER15: 15% off, valid until 2027-01-15, 50 uses in total, 1 per customer.", status: "PENDING", changes: [{ label: "Coupon", from: null, to: "SUMMER15, 15% off" }], warnings: ["Customers can use it as soon as you approve."], result: null, reason: null, expiresAt: "2026-12-16T08:00:00.000Z", decidedAt: null, createdAt: "2026-12-15T08:00:00.000Z", keyName: "ChatGPT Sites plugin", decidedByAdminEmail: null, file: null },
    { requestId: "r2", type: "UPDATE_PRICES", summary: 'Price change for "Bible Colouring Book".', status: "PENDING", changes: [{ label: "Bible Colouring Book: selling price", from: "R120.00", to: "R135.00" }], warnings: ["Orders already placed keep the price they were placed at."], result: null, reason: null, expiresAt: "2026-12-16T08:00:00.000Z", decidedAt: null, createdAt: "2026-12-15T08:05:00.000Z", keyName: "ChatGPT Sites plugin", decidedByAdminEmail: null, file: null },
    { requestId: "r3", type: "ADD_PRODUCT_IMAGE", summary: 'Add main image to "Bible Colouring Book" (800 x 800, 120 KB).', status: "PENDING", changes: [{ label: "Alt text", from: null, to: "Front cover" }], warnings: ["It becomes the product's main image."], result: null, reason: null, expiresAt: "2026-12-16T08:00:00.000Z", decidedAt: null, createdAt: "2026-12-15T08:06:00.000Z", keyName: "ChatGPT Sites plugin", decidedByAdminEmail: null, file: { mimeType: "image/png", sizeBytes: 120000, width: 800, height: 800 } },
    { requestId: "r0", type: "CREATE_COUPON", summary: "Coupon OLD10: 10% off.", status: "APPROVED", result: { couponId: "c0", code: "OLD10" }, reason: null, expiresAt: "2026-12-14T08:00:00.000Z", decidedAt: "2026-12-13T09:00:00.000Z", createdAt: "2026-12-13T08:00:00.000Z", keyName: "ChatGPT Sites plugin", decidedByAdminEmail: "owner@example.invalid" },
  ],
  audit: [{ id: "a1", at: "2026-12-15T08:00:00.000Z", actor: "key:ChatGPT Sites plugin", action: "coupons.request", target: "r1", outcome: "OK", detail: null, ipAddress: "203.0.113.9" }],
  permissions: { "coupons:read": "View coupons", "coupons:request": "Request new coupons (each needs your approval in Admin)" },
  couponLimits: { maxPercentage: 50, maxFixedAmount: 200, maxValidityDays: 90, maxTotalUses: 500, maxUsesPerCustomer: 5 },
  limits: { maxStock: 10000, maxLinesPerRequest: 20 },
  requestTypes: [
    { type: "CREATE_COUPON", permission: "coupons:request", title: "Create a coupon", description: "" },
    { type: "UPDATE_PRICES", permission: "pricing:request", title: "Change selling or cost prices", description: "" },
    { type: "ADD_PRODUCT_IMAGE", permission: "catalogue:request", title: "Add a product image", description: "" },
  ],
};

// A 1 x 1 transparent PNG.
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

async function mock(page, { role = "ADMIN" } = {}) {
  const calls = { approved: [], rejected: [], revoked: [], created: [] };
  await page.route("**/api/admin/auth/me", (route) => route.fulfill({ status: 200, contentType: "application/json", body: envelope({ id: "admin-1", email: "owner@example.invalid", role }) }));
  await page.route("**/api/admin/agent**", async (route) => {
    const url = new URL(route.request().url());
    if (role !== "ADMIN") return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ success: false, message: "Only an admin can manage the ChatGPT connection." }) });
    const path = url.pathname.replace(/.*\/api\/admin\/agent/, "");
    if (path === "/keys" && route.request().method() === "POST") {
      calls.created.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, contentType: "application/json", body: envelope({ key: KEY, view: OVERVIEW.keys[0] }) });
    }
    let m = path.match(/^\/requests\/([^/]+)\/(approve|reject)$/);
    if (m) {
      (m[2] === "approve" ? calls.approved : calls.rejected).push(m[1]);
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ status: "APPROVED", code: "SUMMER15" }, "Approved. Coupon SUMMER15 is live.") });
    }
    m = path.match(/^\/requests\/([^/]+)\/file$/);
    if (m) {
      calls.files = [...(calls.files ?? []), m[1]];
      return route.fulfill({ status: 200, contentType: "image/png", body: PIXEL });
    }
    m = path.match(/^\/keys\/([^/]+)\/revoke$/);
    if (m) {
      calls.revoked.push(m[1]);
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope(OVERVIEW.keys[0]) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: envelope(OVERVIEW) });
  });
  return calls;
}

for (const screen of [
  { name: "desktop", use: { viewport: { width: 1280, height: 900 } } },
  { name: "mobile", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
]) {
  test.describe(`Admin ChatGPT (${screen.name})`, () => {
    test.use(screen.use);

    test("shows what is waiting, keys, history and the activity log", async ({ page }) => {
      await mock(page);
      await page.goto("/admin/chatgpt");
      await expect(page.locator("h1")).toHaveText("ChatGPT");
      await expect(page.locator('[data-agent-request="r1"]')).toContainText("Coupon SUMMER15: 15% off");
      await expect(page.locator(".chatgpt-page")).toContainText("...WXYZ");
      await expect(page.locator(".chatgpt-page")).toContainText("Coupon OLD10");
      await expect(page.locator(".chatgpt-page")).toContainText("key:ChatGPT Sites plugin");
      await expect(page.locator(".chatgpt-page")).toContainText("at most 50% or R200 off");
      await expect(page.locator('[data-agent-request="r2"]')).toContainText("Change selling or cost prices");
      await expect(page.locator('[data-agent-request="r2"] .chatgpt-changes')).toContainText("R120.00");
      await expect(page.locator('[data-agent-request="r2"] .chatgpt-changes')).toContainText("R135.00");
      await expect(page.locator('[data-agent-request="r2"] .chatgpt-warnings')).toContainText("keep the price");
      await expect(page.locator(".chatgpt-page")).toContainText("never drop to or below cost");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    });
  });
}

test.describe("Admin ChatGPT actions", () => {
  test("approve asks for confirmation first", async ({ page }) => {
    const calls = await mock(page);
    await page.goto("/admin/chatgpt");
    const approveFirst = page.locator('[data-agent-request="r1"] [data-action="agent-approve"]');
    page.once("dialog", (d) => d.dismiss());
    await approveFirst.click();
    expect(calls.approved).toEqual([]);
    page.once("dialog", (d) => {
      expect(d.message()).toContain("SUMMER15");
      d.accept();
    });
    await approveFirst.click();
    await expect(page.locator(".form-banner--success")).toContainText("Coupon SUMMER15 is live");
    expect(calls.approved).toEqual(["r1"]);
  });

  test("an image request can be previewed before approving", async ({ page }) => {
    const calls = await mock(page);
    await page.goto("/admin/chatgpt");
    await expect(page.locator('[data-agent-request="r3"] .chatgpt-image img')).toHaveCount(0);
    await page.locator('[data-action="agent-show-image"][data-request-id="r3"]').click();
    const img = page.locator('[data-agent-image-slot="r3"] img');
    await expect(img).toHaveAttribute("src", /^blob:/);
    expect(calls.files).toEqual(["r3"]);
    expect(calls.approved).toEqual([]);
  });

  test("a new key is shown once, in the page only, never stored in the browser", async ({ page }) => {
    const calls = await mock(page);
    await page.goto("/admin/chatgpt");
    await page.locator('[data-agent-key-form] button[type="submit"]').click();
    await expect(page.locator("[data-agent-key-value]")).toHaveText(KEY);
    expect(calls.created).toEqual([{ name: "ChatGPT Sites plugin", expiresInDays: 90, scopes: ["coupons:read", "coupons:request"] }]);
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(stored).not.toContain(KEY);
    await page.locator('[data-action="agent-key-done"]').click();
    await expect(page.locator("[data-agent-key-value]")).toHaveCount(0);
  });

  test("revoke asks for confirmation", async ({ page }) => {
    const calls = await mock(page);
    await page.goto("/admin/chatgpt");
    page.once("dialog", (d) => d.accept());
    await page.locator('[data-action="agent-revoke"]').click();
    await expect(page.locator(".form-banner--success")).toContainText("Key revoked");
    expect(calls.revoked).toEqual(["k1"]);
  });

  test("a staff account is refused", async ({ page }) => {
    await mock(page, { role: "STAFF" });
    await page.goto("/admin/chatgpt");
    await expect(page.locator("#main-content")).toContainText("You do not have permission to view this page.");
  });
});
