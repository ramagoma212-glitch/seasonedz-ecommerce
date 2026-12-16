// Milestone 213: pages arrive with their real content in the HTML, the app
// takes over without redrawing them, and the growth pages work.
import { test, expect } from "@playwright/test";

const PRODUCT = "/product/abc-colouring-book-for-kids-with-fun-facts/";

test.describe("Prerendered pages", () => {
  for (const [path, heading, link] of [
    ["/", "Colouring Books Made With Purpose", 'href="/category/bible-colouring-books"'],
    ["/shop/", "Colouring Books, Markers", `href="${PRODUCT.slice(0, -1)}`],
    ["/category/bible-colouring-books/", "Bible Colouring Books", 'href="/product/'],
    [PRODUCT, "ABC Colouring Book", "Add to Cart"],
    ["/schools/", "Colouring Books for Schools, Preschools and Sunday Schools", "Ask for a group quote"],
    ["/blog/alphabet-tracing-for-beginners/", "Alphabet Tracing for Beginners", 'href="/free-printables"'],
  ]) {
    test(`${path} has its heading, content and links before any JavaScript runs`, async ({ request }) => {
      const html = await (await request.get(path)).text();
      const main = html.match(/<main[^>]*>([\s\S]*)<\/main>/)?.[1] || "";
      expect(main.match(/<h1[\s>]/g)).toHaveLength(1);
      expect(main).toContain(heading);
      expect(main).toContain(link);
      expect(main).not.toMatch(/skeleton|undefined|\[object Object\]/);
      expect(html).toContain("site-footer");
      // The admin area's code is never part of a customer's download.
      expect(html).not.toMatch(/assets\/admin/);
    });
  }

  test("private and unknown addresses still get the empty app shell", async ({ request }) => {
    const html = await (await request.get("/checkout")).text();
    expect(html).toContain('<div id="app"></div>');
    expect(html).not.toContain('rel="preload"');
  });

  test("the app keeps the page it was given instead of redrawing it, and it works", async ({ page }) => {
    await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => (window.firstElement = document.querySelector("#main-content > *"))));
    await page.goto(PRODUCT);
    await page.locator('[data-action="qty-increase"]').click();
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => document.querySelector("#main-content > *") === window.firstElement)).toBe(true);
    await expect(page.locator(".quantity-selector__input")).toHaveValue("2");
    await page.locator(".product-details__add-to-cart").click();
    await expect(page.locator('[data-badge="cart"]')).toHaveText("2");
    await expect(page.locator(".site-header")).toHaveCount(1);
    await expect(page.locator(".site-footer")).toHaveCount(1);
    await page.locator('.product-details__breadcrumb a[href="/"]').click();
    await expect(page.locator("h1")).toHaveText("Colouring Books Made With Purpose");
  });

  test("a slow page never overwrites the one opened after it", async ({ page }) => {
    let release;
    const held = new Promise((resolve) => (release = resolve));
    await page.route("**/reviews**", async (route) => {
      await held;
      await route.abort();
    });
    await page.goto("/faq/");
    await page.locator('.site-footer a[href="/shop"]').first().click();
    await page.locator(".product-card a[href^='/product/']").first().click();
    await page.locator('.site-footer a[href="/about"]').first().click();
    await expect(page.locator("h1")).toHaveText("About Seasonedz Group");
    release();
    await page.waitForTimeout(500);
    await expect(page.locator("h1")).toHaveText("About Seasonedz Group");
    await expect(page).toHaveTitle(/^About/);
  });
});

test.describe("Growth pages", () => {
  test("free printables open real PDFs without a sign-up and lead to the paid books", async ({ page, request }) => {
    await page.goto("/free-printables/");
    const links = page.getByRole("link", { name: "Print This Sheet (PDF)" });
    await expect(links).toHaveCount(4);
    for (const link of await links.all()) {
      const file = await request.get(await link.getAttribute("href"));
      expect(file.status()).toBe(200);
      expect((await file.body()).subarray(0, 5).toString()).toBe("%PDF-");
    }
    await expect(page.locator('.printable-card__more a[href^="/product/"], .printable-card__more a[href^="/category/"]')).toHaveCount(4);
    await expect(page.locator(".newsletter-form")).toBeVisible();
  });

  for (const path of ["/schools/", "/wholesale/"]) {
    test(`${path} offers the form and a ready-written WhatsApp message`, async ({ page }) => {
      await page.goto(path);
      const whatsapp = page.getByRole("link", { name: "Ask on WhatsApp" });
      await expect(whatsapp).toHaveAttribute("href", /^https:\/\/wa\.me\/27728445644\?text=Hello%20Seasonedz/);
      await page.locator('[data-action="start-enquiry"]').click();
      await expect(page.locator('form[data-enquiry-type] input[name="name"]')).toBeFocused();
    });
  }

  test("phones: the cookie banner leaves the main button usable, with equal Accept and Reject", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await page.goto("/");
    const banner = await page.locator("[data-cookie-consent-banner]").boundingBox();
    expect(banner.height).toBeLessThan(740 * 0.27);
    const cta = await page.getByRole("link", { name: "Shop Colouring Books", exact: true }).boundingBox();
    expect(cta.y + cta.height).toBeLessThan(banner.y);
    const accept = await page.locator('[data-cookie-consent-banner] [data-action="cookie-accept"]').boundingBox();
    const reject = await page.locator('[data-cookie-consent-banner] [data-action="cookie-reject"]').boundingBox();
    expect(Math.abs(accept.width - reject.width)).toBeLessThan(2);
    expect(Math.abs(accept.height - reject.height)).toBeLessThan(5);
  });

  test("phones: Add to Cart stays on screen while the product details are read", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await page.goto(PRODUCT);
    await page.locator(".product-details__title").scrollIntoViewIfNeeded();
    await page.evaluate(() => document.querySelector(".product-details__title").scrollIntoView({ block: "center" }));
    await expect(page.locator(".product-details__add-to-cart")).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });

  test("the announcement bar is readable white text", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".announcement-bar__text")).toHaveCSS("color", "rgb(255, 255, 255)");
  });
});
