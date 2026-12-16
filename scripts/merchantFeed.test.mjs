// Version 7, Milestone 171I.1: unit tests for the Google Merchant
// Center feed generator's product identifier logic — the part of this
// milestone's own audit that's genuinely unit-testable without needing
// the live API (buildMerchantFeedXml() is a pure function of whatever
// product array it's given). Uses Node's built-in test runner directly
// (no new dependency), same discipline as every backend *.test.ts file
// in this project, just applied to this frontend-adjacent build
// script. Run via `npm run test:feed`.
//
// The live-data-only integration checks (real feed content, no fake
// GTIN in what's actually published today, .co.za URLs, valid XML)
// stay in tests/smoke/nonBrandedSeo.spec.js, which fetches the real
// built dist/google-merchant-feed.xml — this file is specifically
// about proving the identifier PRIORITY LOGIC itself is correct,
// including the gtin path, which is dormant in production today (no
// product in the authoritative database has a gtin field yet — see
// this milestone's own final report) but must still be verified
// correct for whenever real ISBN/GTIN data is added.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildMerchantFeedXml, escapeXml, validateFeedIdentifiers } from "./generate-static-routes.mjs";

function baseProduct(overrides = {}) {
  return {
    slug: "test-product",
    name: "Test Product",
    shortDescription: "A genuine test product description.",
    image: "https://example.supabase.co/storage/product.png",
    stockStatus: "In Stock",
    price: 100,
    category: { name: "Test Category" },
    sku: "SG-TEST-1",
    ...overrides,
  };
}

test("a product with a genuine SKU (no gtin) emits g:mpn, never g:gtin or identifier_exists", () => {
  const xml = buildMerchantFeedXml([baseProduct({ sku: "SG-0001" })]);
  assert.match(xml, /<g:mpn>SG-0001<\/g:mpn>/);
  assert.doesNotMatch(xml, /<g:gtin>/);
  assert.doesNotMatch(xml, /<g:identifier_exists>/);
});

test("a product with neither sku nor gtin emits identifier_exists=no, never a fabricated mpn or gtin", () => {
  const xml = buildMerchantFeedXml([baseProduct({ sku: null })]);
  assert.match(xml, /<g:identifier_exists>no<\/g:identifier_exists>/);
  assert.doesNotMatch(xml, /<g:mpn>/);
  assert.doesNotMatch(xml, /<g:gtin>/);
});

test("a product with a genuine gtin (e.g. a real ISBN-13) emits g:gtin and never mpn or identifier_exists — GTIN always wins when it genuinely exists", () => {
  const xml = buildMerchantFeedXml([baseProduct({ gtin: "9780123456789", sku: "SG-0001" })]);
  assert.match(xml, /<g:gtin>9780123456789<\/g:gtin>/);
  assert.doesNotMatch(xml, /<g:mpn>/);
  assert.doesNotMatch(xml, /<g:identifier_exists>/);
});

test("a gtin with human-entered hyphens is normalised to digits only — never altering the actual identifier value", () => {
  const xml = buildMerchantFeedXml([baseProduct({ gtin: "978-0-123456-78-9" })]);
  assert.match(xml, /<g:gtin>9780123456789<\/g:gtin>/);
});

test("two different products never share the same emitted identifier, and no product id is duplicated", () => {
  const xml = buildMerchantFeedXml([
    baseProduct({ slug: "product-a", sku: "SG-0001" }),
    baseProduct({ slug: "product-b", sku: "SG-0002" }),
  ]);
  const ids = [...xml.matchAll(/<g:id>(.*?)<\/g:id>/g)].map((m) => m[1]);
  const mpns = [...xml.matchAll(/<g:mpn>(.*?)<\/g:mpn>/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(mpns).size, mpns.length);
});

// Version 7, Milestone 171I.2: g:id switched from the product slug to
// the product's own SKU — Google rejects any id over 50 characters, and
// three of the eleven live slugs already exceeded it. The SKU is short,
// stable and already the trusted identifier this file uses as g:mpn.
test("g:id is the product's own SKU, not its slug — even when the slug alone would exceed Google's 50 character limit", () => {
  const longSlug = "little-hands-big-faith-new-testament-bible-colouring-book"; // 59 chars, a real slug that broke Merchant Center
  assert.ok(longSlug.length > 50, "test fixture must reproduce the real over-limit slug");
  const xml = buildMerchantFeedXml([baseProduct({ slug: longSlug, sku: "SG-0004" })]);
  assert.match(xml, /<g:id>SG-0004<\/g:id>/);
  assert.doesNotMatch(xml, new RegExp(`<g:id>${longSlug}`));
  // The customer-facing product URL still uses the slug — only g:id moved.
  assert.match(xml, new RegExp(`<link>https://www\\.seasonedzgroup\\.co\\.za/product/${longSlug}/</link>`));
});

test("g:id stays within Google's 50 character limit for every product, regardless of slug length", () => {
  const xml = buildMerchantFeedXml([
    baseProduct({ slug: "a".repeat(90), sku: "SG-0099" }),
    baseProduct({ slug: "school-starter-colouring-pack", sku: "SG-0010" }),
  ]);
  const ids = [...xml.matchAll(/<g:id>(.*?)<\/g:id>/g)].map((m) => m[1]);
  for (const id of ids) {
    assert.ok(id.length <= 50, `g:id "${id}" exceeds Google's 50 character limit`);
  }
});

test("using SKU as g:id does not turn the SKU into a GTIN — a genuine gtin still wins, and SKU never appears as g:gtin", () => {
  const xml = buildMerchantFeedXml([baseProduct({ sku: "SG-0004", gtin: "9781234567897" })]);
  assert.match(xml, /<g:id>SG-0004<\/g:id>/);
  assert.match(xml, /<g:gtin>9781234567897<\/g:gtin>/);
  assert.doesNotMatch(xml, /<g:gtin>SG-0004<\/g:gtin>/);
  assert.doesNotMatch(xml, /<g:mpn>/, "gtin still wins over mpn per the existing priority logic — unrelated to the g:id change");
});

test("validateFeedIdentifiers passes for genuinely unique, non-empty SKUs (the real 11-product catalogue shape)", () => {
  const products = [
    baseProduct({ slug: "a", sku: "N&M" }),
    baseProduct({ slug: "b", sku: "SG-0010" }),
    baseProduct({ slug: "c", sku: "SG-0009" }),
  ];
  assert.equal(validateFeedIdentifiers(products), true);
});

test("validateFeedIdentifiers fails, and never invents a replacement, when a product has no SKU", () => {
  const products = [baseProduct({ slug: "a", sku: "SG-0001" }), baseProduct({ slug: "b", sku: null })];
  assert.equal(validateFeedIdentifiers(products), false);
});

test("validateFeedIdentifiers fails when two products share the same SKU", () => {
  const products = [baseProduct({ slug: "a", sku: "SG-0001" }), baseProduct({ slug: "b", sku: "SG-0001" })];
  assert.equal(validateFeedIdentifiers(products), false);
});

test("a bundle product (no identifier of its own) never inherits an identifier from an unrelated product — each item's fields come only from that item's own data", () => {
  const bundle = baseProduct({ slug: "bible-book-and-markers-bundle", sku: "SG-0008", gtin: undefined });
  const standaloneBook = baseProduct({ slug: "standalone-bible-book", sku: "SG-0003", gtin: "9781234567897" });
  const xml = buildMerchantFeedXml([bundle, standaloneBook]);

  const items = xml.split("<item>").slice(1);
  const bundleItem = items.find((item) => item.includes("bible-book-and-markers-bundle"));
  const bookItem = items.find((item) => item.includes("standalone-bible-book"));

  assert.doesNotMatch(bundleItem, /<g:gtin>/, "the bundle must never carry the standalone book's ISBN");
  assert.match(bundleItem, /<g:mpn>SG-0008<\/g:mpn>/);
  assert.match(bookItem, /<g:gtin>9781234567897<\/g:gtin>/);
});

test("physical and digital editions of conceptually the same product never share an identifier — each product's own gtin field is used independently", () => {
  const physicalEdition = baseProduct({ slug: "physical-book", productType: "PHYSICAL", gtin: "9781111111111" });
  const digitalEdition = baseProduct({ slug: "digital-book", productType: "DIGITAL", gtin: "9782222222222" });
  const xml = buildMerchantFeedXml([physicalEdition, digitalEdition]);

  const items = xml.split("<item>").slice(1);
  const physicalItem = items.find((item) => item.includes("physical-book"));
  const digitalItem = items.find((item) => item.includes("digital-book"));

  assert.match(physicalItem, /<g:gtin>9781111111111<\/g:gtin>/);
  assert.match(digitalItem, /<g:gtin>9782222222222<\/g:gtin>/);
  assert.doesNotMatch(physicalItem, /9782222222222/);
  assert.doesNotMatch(digitalItem, /9781111111111/);
});

test("feed price matches the product's own price exactly, in ZAR, with no delivery fee folded in", () => {
  const xml = buildMerchantFeedXml([baseProduct({ price: 169.5 })]);
  assert.match(xml, /<g:price>169\.50 ZAR<\/g:price>/);
});

test("feed availability reflects the product's own stock state exactly — Out of Stock is never emitted as in stock", () => {
  const inStockXml = buildMerchantFeedXml([baseProduct({ stockStatus: "In Stock" })]);
  assert.match(inStockXml, /<g:availability>in stock<\/g:availability>/);

  const outOfStockXml = buildMerchantFeedXml([baseProduct({ stockStatus: "Out of Stock" })]);
  assert.match(outOfStockXml, /<g:availability>out of stock<\/g:availability>/);
});

test("every feed product link uses the canonical .co.za domain, never .com/github.io/onrender.com", () => {
  const xml = buildMerchantFeedXml([baseProduct({ slug: "abc-colouring-book-for-kids-with-fun-facts" })]);
  assert.match(xml, /<link>https:\/\/www\.seasonedzgroup\.co\.za\/product\/abc-colouring-book-for-kids-with-fun-facts\/<\/link>/);
  assert.doesNotMatch(xml, /seasonedzgroup\.com/);
  assert.doesNotMatch(xml, /github\.io/);
  assert.doesNotMatch(xml, /onrender\.com/);
});

test("brand is always the genuine Seasonedz Group identity — never a third-party or invented brand", () => {
  const xml = buildMerchantFeedXml([baseProduct()]);
  assert.match(xml, /<g:brand>Seasonedz Group<\/g:brand>/);
});

test("special characters in title/description/sku are XML-escaped, producing valid, well-formed markup — matches the real 'N&M' bundle SKU in production", () => {
  const xml = buildMerchantFeedXml([baseProduct({ name: 'Kids & "Fun" Book <Special>', sku: "N&M" })]);
  assert.match(xml, /Kids &amp; &quot;Fun&quot; Book &lt;Special&gt;/);
  assert.match(xml, /<g:id>N&amp;M<\/g:id>/);
  assert.match(xml, /<g:mpn>N&amp;M<\/g:mpn>/);
  assert.doesNotMatch(xml, /Kids & "Fun"/);
});

test("escapeXml handles every reserved XML character correctly", () => {
  assert.equal(escapeXml(`& < > " '`), "&amp; &lt; &gt; &quot; &apos;");
});

// Milestone 188, Part AP: a variable product emits ONE item per active
// variant (never one item for the bare product), each with its own
// g:id/link/price/availability and a shared g:item_group_id — see this
// file's own header comment above buildVariantItemXml() for why the
// link uses a ?variant= query parameter rather than a separate page.
function variableProduct(overrides = {}) {
  return {
    ...baseProduct(overrides),
    hasVariants: true,
    variants: [
      { id: "var-1", sku: "SG-0001-10", price: 100, stockQuantity: 5, optionValues: { "Pack Size": "10 Colours" }, imageUrl: null },
      { id: "var-2", sku: "SG-0001-20", price: 150, stockQuantity: 0, optionValues: { "Pack Size": "20 Colours" }, imageUrl: null },
    ],
    ...overrides,
  };
}

test("a variable product emits one item per active variant, never one item for the bare product", () => {
  const xml = buildMerchantFeedXml([variableProduct()]);
  const items = xml.split("<item>").slice(1);
  assert.equal(items.length, 2);
});

test("each variant item carries its own g:id/price/availability and a shared g:item_group_id equal to the parent product's SKU", () => {
  const xml = buildMerchantFeedXml([variableProduct()]);
  assert.match(xml, /<g:id>SG-0001-10<\/g:id>/);
  assert.match(xml, /<g:id>SG-0001-20<\/g:id>/);
  assert.match(xml, /<g:price>100\.00 ZAR<\/g:price>/);
  assert.match(xml, /<g:price>150\.00 ZAR<\/g:price>/);
  assert.match(xml, /<g:availability>in stock<\/g:availability>/);
  assert.match(xml, /<g:availability>out of stock<\/g:availability>/);
  const groupIds = [...xml.matchAll(/<g:item_group_id>(.*?)<\/g:item_group_id>/g)].map((m) => m[1]);
  assert.deepEqual(groupIds, ["SG-TEST-1", "SG-TEST-1"]);
});

test("each variant's landing page link is the SAME canonical product URL with a distinct ?variant= query parameter — never a separate per-variant page", () => {
  const xml = buildMerchantFeedXml([variableProduct({ slug: "rotating-crayons" })]);
  assert.match(xml, /<link>https:\/\/www\.seasonedzgroup\.co\.za\/product\/rotating-crayons\/\?variant=var-1<\/link>/);
  assert.match(xml, /<link>https:\/\/www\.seasonedzgroup\.co\.za\/product\/rotating-crayons\/\?variant=var-2<\/link>/);
});

test("a variable product with zero active variants yet emits no items at all, rather than a broken or empty listing", () => {
  const xml = buildMerchantFeedXml([variableProduct({ variants: [] })]);
  assert.equal(xml.includes("<item>"), false);
});

test("validateFeedIdentifiers fails when any active variant of a variable product has no SKU of its own", () => {
  const products = [variableProduct({ variants: [{ id: "var-1", sku: null, price: 100, stockQuantity: 1, optionValues: {} }] })];
  assert.equal(validateFeedIdentifiers(products), false);
});

test("validateFeedIdentifiers fails when a variant SKU collides with another product's or variant's SKU elsewhere in the feed", () => {
  const products = [
    variableProduct({ slug: "product-a", sku: "SG-A" }),
    baseProduct({ slug: "product-b", sku: "SG-0001-10" }),
  ];
  assert.equal(validateFeedIdentifiers(products), false);
});

// Version 7, Milestone 172B: the Merchant Center feed must remain
// direct Seasonedz inventory only — an AffiliateProduct (172B's new,
// fully separate Prisma model) must never be able to appear in it.
// The structural guarantee is that this file's own source code never
// mentions anything affiliate-related at all: buildMerchantFeedXml()
// and getProductsForFeed() only ever read whatever product array
// they're given, and nothing in this script fetches or imports
// affiliate data. A future change that ever wires an affiliate source
// into this file would have to add a reference this test would catch
// immediately.
test("generate-static-routes.mjs (the Merchant feed generator) has no code path into affiliate products", () => {
  const source = readFileSync(fileURLToPath(new URL("./generate-static-routes.mjs", import.meta.url)), "utf8")
    // The address of the public terms page is the one allowed mention: it
    // is a page this script writes, not a product source.
    .replace('"/affiliate-terms",', "");
  assert.doesNotMatch(source.toLowerCase(), /affiliate/, "the Merchant feed generator must never reference anything affiliate-related");
});

// ---------------------------------------------------------------------------
// Milestone 188A: book language edition variants — ISBN/GTIN handling.
// Verified against Google's own Merchant Center documentation: there is
// no separate "isbn" feed attribute — a book's ISBN-13 goes in the
// standard `gtin` attribute (support.google.com/merchants/answer/6324461).
// ---------------------------------------------------------------------------

function languageVariableProduct(overrides = {}) {
  return {
    ...baseProduct(overrides),
    hasVariants: true,
    variants: [
      { id: "var-en", sku: "NT-EN", price: 120, stockQuantity: 20, optionValues: { Language: "English" }, imageUrl: null, isbn: null, gtin: null },
    ],
    ...overrides,
  };
}

test("a variant with only an ISBN emits it as g:gtin — there is no separate g:isbn tag, per Google's own documentation", () => {
  const product = languageVariableProduct();
  product.variants[0].isbn = "9780306406157";
  const xml = buildMerchantFeedXml([product]);
  assert.match(xml, /<g:gtin>9780306406157<\/g:gtin>/);
  assert.doesNotMatch(xml, /<g:isbn>/);
  assert.doesNotMatch(xml, /<g:mpn>/);
});

test("a variant with only a distinct barcode/gtin (no isbn) emits that as g:gtin", () => {
  const product = languageVariableProduct();
  product.variants[0].gtin = "4006381333931";
  const xml = buildMerchantFeedXml([product]);
  assert.match(xml, /<g:gtin>4006381333931<\/g:gtin>/);
});

test("a variant with BOTH a distinct barcode and an isbn submits g:gtin twice, once per value — Google's own documented pattern for two identifiers", () => {
  const product = languageVariableProduct();
  product.variants[0].isbn = "9780306406157";
  product.variants[0].gtin = "4006381333931";
  const xml = buildMerchantFeedXml([product]);
  const gtinMatches = [...xml.matchAll(/<g:gtin>(.*?)<\/g:gtin>/g)].map((m) => m[1]);
  assert.deepEqual(gtinMatches.sort(), ["4006381333931", "9780306406157"].sort());
});

test("a variant whose gtin and isbn happen to be identical emits only ONE g:gtin tag, never a pointless duplicate", () => {
  const product = languageVariableProduct();
  product.variants[0].isbn = "9780306406157";
  product.variants[0].gtin = "9780306406157";
  const xml = buildMerchantFeedXml([product]);
  const gtinMatches = [...xml.matchAll(/<g:gtin>(.*?)<\/g:gtin>/g)].map((m) => m[1]);
  assert.deepEqual(gtinMatches, ["9780306406157"]);
});

test("a variant with neither gtin nor isbn falls back to g:mpn via its own sku, same as a non-book variant", () => {
  const xml = buildMerchantFeedXml([languageVariableProduct()]);
  assert.match(xml, /<g:mpn>NT-EN<\/g:mpn>/);
  assert.doesNotMatch(xml, /<g:gtin>/);
});

// Milestone 213: richer listings.
test("the feed uses the product's own full description as plain text, falling back to the short one", () => {
  const xml = buildMerchantFeedXml([baseProduct({ description: "<p>Trace &amp; colour</p><p>letters <strong>A to Z</strong>,&nbsp;with facts &lt;3 and a certificate at the end.</p>" })]);
  assert.match(xml, /<description>Trace &amp; colour letters A to Z, with facts &lt;3 and a certificate at the end\.<\/description>/);
  assert.match(buildMerchantFeedXml([baseProduct({ description: "" })]), /<description>A genuine test product description\.<\/description>/);
  assert.ok(buildMerchantFeedXml([baseProduct({ description: "x".repeat(6000) })]).match(/<description>(x+)</)[1].length === 5000);
});

test("gallery images are listed once each, never repeating the main image, ten at most", () => {
  const main = baseProduct().image;
  const gallery = [main, ...Array.from({ length: 12 }, (_, i) => `https://example.supabase.co/${i}.png`), "https://example.supabase.co/0.png"];
  const extra = [...buildMerchantFeedXml([baseProduct({ gallery })]).matchAll(/<g:additional_image_link>(.*?)</g)].map((m) => m[1]);
  assert.equal(extra.length, 10);
  assert.equal(new Set(extra).size, 10);
  assert.ok(!extra.includes(main));
});

test("a preorder with a release date is sent as preorder with that date, never as in stock", () => {
  const xml = buildMerchantFeedXml([baseProduct({ isPreorder: true, preorderReleaseAt: "2027-02-01T00:00:00.000Z" })]);
  assert.match(xml, /<g:availability>preorder<\/g:availability>/);
  assert.match(xml, /<g:availability_date>2027-02-01T00:00:00\.000Z<\/g:availability_date>/);
  assert.doesNotMatch(buildMerchantFeedXml([baseProduct()]), /availability_date/);
});
