// Milestone 209: Admin > ChatGPT. Every API call is mocked.
import { test, expect } from "@playwright/test";

const envelope = (data, message = "OK") => JSON.stringify({ success: true, message, data });
const KEY = "sz_agent_" + "A".repeat(43);

const OVERVIEW = {
  keys: [{ id: "k1", name: "ChatGPT Sites plugin", keyEnding: "WXYZ", scopes: ["coupons:read", "coupons:request"], createdByAdminEmail: "owner@example.invalid", createdAt: "2026-12-15T08:00:00.000Z", expiresAt: "2027-03-15T08:00:00.000Z", lastUsedAt: null, revokedAt: null, status: "ACTIVE" }],
  requests: [
    { requestId: "r1", type: "CREATE_COUPON", summary: "Coupon SUMMER15: 15% off, valid until 2027-01-15, 50 uses in total, 1 per customer.", status: "PENDING", result: null, reason: null, expiresAt: "2026-12-16T08:00:00.000Z", decidedAt: null, createdAt: "2026-12-15T08:00:00.000Z", keyName: "ChatGPT Sites plugin", decidedByAdminEmail: null },
    { requestId: "r0", type: "CREATE_COUPON", summary: "Coupon OLD10: 10% off.", status: "APPROVED", result: { couponId: "c0", code: "OLD10" }, reason: null, expiresAt: "2026-12-14T08:00:00.000Z", decidedAt: "2026-12-13T09:00:00.000Z", createdAt: "2026-12-13T08:00:00.000Z", keyName: "ChatGPT Sites plugin", decidedByAdminEmail: "owner@example.invalid" },
  ],
  audit: [{ id: "a1", at: "2026-12-15T08:00:00.000Z", actor: "key:ChatGPT Sites plugin", action: "coupons.request", target: "r1", outcome: "OK", detail: null, ipAddress: "203.0.113.9" }],
  permissions: { "coupons:read": "View coupons", "coupons:request": "Request new coupons (each needs your approval in Admin)" },
  couponLimits: { maxPercentage: 50, maxFixedAmount: 200, maxValidityDays: 90, maxTotalUses: 500, maxUsesPerCustomer: 5 },
};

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
      return route.fulfill({ status: 200, contentType: "application/json", body: envelope({ status: "APPROVED", code: "SUMMER15" }) });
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
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    });
  });
}

test.describe("Admin ChatGPT actions", () => {
  test("approve asks for confirmation first", async ({ page }) => {
    const calls = await mock(page);
    await page.goto("/admin/chatgpt");
    page.once("dialog", (d) => d.dismiss());
    await page.locator('[data-action="agent-approve"]').click();
    expect(calls.approved).toEqual([]);
    page.once("dialog", (d) => {
      expect(d.message()).toContain("SUMMER15");
      d.accept();
    });
    await page.locator('[data-action="agent-approve"]').click();
    await expect(page.locator(".form-banner--success")).toContainText("The coupon is live");
    expect(calls.approved).toEqual(["r1"]);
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
