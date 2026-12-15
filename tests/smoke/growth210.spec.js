import { test, expect } from "@playwright/test";

test.describe("Small screen shop entry points", () => {
  test.use({ viewport: { width: 360, height: 800 }, hasTouch: true });
  for (const path of ["/category/bundles/", "/product/abc-colouring-book-for-kids-with-fun-facts/"]) {
    test(path, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "local", "Review build only");
      await page.goto(path);
      await expect(page.locator("h1").first()).toBeVisible();
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://www.seasonedzgroup.co.za" + path);
      const layout = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        headingMs: Math.round(performance.now())
      }));
      await testInfo.attach("local-layout.json", { body: JSON.stringify(layout), contentType: "application/json" });
      expect(layout.overflow).toBeLessThanOrEqual(1);
      if (path.startsWith("/product/")) {
        await expect(page.locator('.product-details__add-to-cart[data-action="add-to-cart"]').first()).toBeVisible();
      }
    });
  }
});
