import { test, expect } from "@playwright/test";

const slugs = ["bundles", "schools-and-wholesale", "kids-colouring-books",
  "bible-colouring-books", "mindfulness-colouring", "markers-and-crayons"];
const route = slug => "/category/" + slug + "/";
async function openFilters(page) {
  const toggle = page.locator('[data-action="toggle-mobile-filters"]');
  if (await toggle.isVisible() && await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
}
async function checkCategory(page, slug) {
  await expect(page.locator("#filter-category")).toHaveValue(slug);
  await expect(page.locator("h1").first()).toBeVisible();
  expect(new URL(page.url()).pathname.replace(/\/$/, "")).toBe(route(slug).slice(0, -1));
  expect(new URL(page.url()).searchParams.has("category")).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
}
for (const width of [360, 1280]) test.describe("Category switching " + width, () => {
  test.use({ viewport: { width, height: 800 }, hasTouch: width === 360 });
  for (const from of slugs) test("switch from " + from, async ({ page }) => {
    for (const to of slugs.filter(s => s !== from)) {
      await page.goto(route(from) + "?price=100-200&stock=in-stock&sort=price-asc&utm_source=review");
      await checkCategory(page, from);
      await openFilters(page);
      await page.selectOption("#filter-category", to);
      await checkCategory(page, to);
      const params = new URL(page.url()).searchParams;
      expect(Object.fromEntries(params)).toMatchObject({price:"100-200", stock:"in-stock", sort:"price-asc", utm_source:"review"});
      await expect(page.locator("#filter-price")).toHaveValue("100-200");
      await expect(page.locator("#filter-stock")).toHaveValue("in-stock");
    }
  });
  test("history, reload, enquiry routes and clear", async ({page}) => {
    await page.goto(route("bundles"));
    await checkCategory(page, "bundles");
    await openFilters(page);
    await page.selectOption("#filter-category", "schools-and-wholesale");
    await checkCategory(page, "schools-and-wholesale");
    await page.reload();
    await checkCategory(page, "schools-and-wholesale");
    await page.goBack();
    await checkCategory(page, "bundles");
    await page.goForward();
    await checkCategory(page, "schools-and-wholesale");
    await expect(page.getByText("Explore school orders", {exact:true})).toHaveAttribute("href","/schools/");
    await expect(page.getByText("ask about wholesale supply", {exact:true})).toHaveAttribute("href","/wholesale/");
    await openFilters(page);
    await page.selectOption("#filter-category", "");
    await expect(page.locator("#filter-category")).toHaveValue("");
    await expect(page).toHaveURL(/\/shop\/?$/);
    for (const path of ["/schools/", "/wholesale/"]) {
      await page.goto(path);
      await page.locator('[data-action="start-enquiry"]').click();
      await expect(page.locator('form[data-enquiry-type] input[name="name"]')).toBeFocused();
    }
  });
});
