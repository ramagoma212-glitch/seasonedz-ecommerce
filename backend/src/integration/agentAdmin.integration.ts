// Milestone 209 phase 2: every new ChatGPT capability end to end over real
// HTTP, against a LOCAL database (see localDbOnly.ts). For each one:
// limits are enforced, nothing changes before the owner approves, approval
// goes through the normal Admin services, a change made in the meantime
// stops the approval, and no customer contact details ever leave.
import "./localDbOnly.js";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { prisma } from "../config/prisma.js";
import { createApp } from "../app.js";
import * as agent from "../services/agentAccess.service.js";
import { agentImageStorage } from "../services/agent/agentActions.js";
import type { UploadProductImageInput } from "../services/adminProductImage.service.js";

const RUN = randomBytes(3).toString("hex").toLowerCase();
const OWNER = "owner@example.invalid";
let server: Server;
let base = "";
let key = "";
let readOnlyKey = "";
let categoryId = "";
const ids: Record<string, string> = {};

const ALL_SCOPES = ["coupons:read", "coupons:request", "catalogue:read", "catalogue:request", "pricing:request", "stock:request", "orders:read", "reports:read", "campaigns:read", "campaigns:request"];

async function call(path: string, apiKey: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(`${base}${path}`, {
    method: init.method ?? "GET",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await response.text();
  let body: { success: boolean; message: string; data: any };
  try {
    body = JSON.parse(text);
  } catch {
    body = { success: false, message: text, data: null };
  }
  return { status: response.status, body, text };
}

const ask = (type: string, data: unknown, apiKey = key) => call("/requests", apiKey, { method: "POST", body: { type, data } });
const approve = (id: string) => agent.approveAgentRequest(id, OWNER);

function png(width: number, height: number, padding = 2000): string {
  const b = Buffer.alloc(33 + padding);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b.write(RUN, 40, "ascii");
  return b.toString("base64");
}

const measured = { weightGrams: 350, lengthCm: 30, widthCm: 21, heightCm: 1.5, verified: true };

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/agent/v1`;
  key = (await agent.createAgentKey({ name: `Full ${RUN}`, scopes: ALL_SCOPES, expiresInDays: 30 }, OWNER)).key;
  readOnlyKey = (await agent.createAgentKey({ name: `Catalogue read ${RUN}`, scopes: ["catalogue:read"], expiresInDays: 30 }, OWNER)).key;

  const category = await prisma.category.create({ data: { name: `Books ${RUN}`, slug: `books-${RUN}` } });
  categoryId = category.id;
  const common = { categoryId, shortDescription: "A colouring book.", description: "<p>Forty pages to colour.</p>", ...{ shippingWeightGrams: 300, shippingLengthCm: 30, shippingWidthCm: 21, shippingHeightCm: 1 } };
  const book = await prisma.product.create({ data: { ...common, name: `Book ${RUN}`, slug: `book-${RUN}`, sku: `BOOK-${RUN}`, price: 100, costPrice: 40, oldPrice: 130, stockQuantity: 5, status: "DRAFT" } });
  ids.book = book.id;
  await prisma.productImage.create({ data: { productId: book.id, url: "https://example.invalid/book.jpg", altText: "Book cover", isPrimary: true } });
  const crayons = await prisma.product.create({ data: { ...common, name: `Crayons ${RUN}`, slug: `crayons-${RUN}`, sku: `CRAY-${RUN}`, price: 50, costPrice: 20, stockQuantity: 0, status: "ACTIVE" } });
  ids.crayons = crayons.id;
  const noImage = await prisma.product.create({ data: { categoryId, name: `Bare ${RUN}`, slug: `bare-${RUN}`, sku: `BARE-${RUN}`, price: 80, stockQuantity: 3, status: "DRAFT" } });
  ids.bare = noImage.id;
  const markers = await prisma.product.create({
    data: { ...common, name: `Markers ${RUN}`, slug: `markers-${RUN}`, sku: `MARK-${RUN}`, price: 60, stockQuantity: 0, status: "ACTIVE", hasVariants: true, variantOptions: [{ name: "Pack", values: ["10", "20"] }] },
  });
  ids.markers = markers.id;
  ids.markers10 = (await prisma.productVariant.create({ data: { productId: markers.id, optionValues: { Pack: "10" }, price: 60, costPrice: 25, stockQuantity: 7, sku: `MARK10-${RUN}` } })).id;
});

// A fresh key per test: each key may make 30 calls a minute, and these
// tests make more than that in total.
let keyNumber = 0;
beforeEach(async () => {
  keyNumber += 1;
  key = (await agent.createAgentKey({ name: `Full ${RUN} ${keyNumber}`, scopes: ALL_SCOPES, expiresInDays: 30 }, OWNER)).key;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
});

test("capabilities, permissions and the browser block", async () => {
  const caps = await call("/capabilities", key);
  assert.equal(caps.status, 200);
  const types = caps.body.data.requestTypes.map((t: { type: string }) => t.type);
  for (const t of ["CREATE_PRODUCT", "UPDATE_PRODUCT_DETAILS", "UPDATE_PRICES", "UPDATE_STOCK", "SET_PRODUCT_STATUS", "ADD_PRODUCT_IMAGE", "CREATE_CATEGORY", "UPDATE_CATEGORY", "SET_BUNDLE_COMPONENTS", "CREATE_COUPON", "DEACTIVATE_COUPON", "CREATE_CAMPAIGN_BRIEF", "UPDATE_CAMPAIGN_BRIEF", "SET_CAMPAIGN_BRIEF_STATUS"]) {
    assert.ok(types.includes(t), t);
  }
  assert.ok(caps.body.data.neverAvailable.includes("refunds"));

  assert.equal((await call("/products", readOnlyKey)).status, 200);
  const denied = await ask("UPDATE_STOCK", { productId: ids.book, stockQuantity: 9 }, readOnlyKey);
  assert.equal(denied.status, 403);
  assert.match(denied.body.message, /stock:request/);
  assert.equal((await call("/orders", readOnlyKey)).status, 403);
  assert.equal((await call("/reports/overview", readOnlyKey)).status, 403);
  assert.equal((await ask("DELETE_EVERYTHING", {})).status, 400);
  const browser = await fetch(`${base}/products`, { headers: { Authorization: `Bearer ${key}`, Origin: "https://evil.example" } });
  assert.equal(browser.status, 403);
});

test("create a product: validated, nothing before approval, created as a hidden draft with cost, size and bundle", async () => {
  const sku = `NEW-${RUN}`;
  const good = { name: `New book ${RUN}`, sku, categoryId, shortDescription: "Short text.", description: "<p>Long <strong>text</strong>.</p><script>alert(1)</script>", price: 150, costPrice: 60, stockQuantity: 12, measurements: measured, bundleComponents: [{ productId: ids.book, quantity: 2 }] };

  for (const [change, pattern] of [
    [{ measurements: undefined }, /measurements.weightGrams is required/],
    [{ costPrice: 200 }, /sells at a loss/],
    [{ price: 60000 }, /at most R50000/],
    [{ sku: `BOOK-${RUN}` }, /already used/],
    [{ shortDescription: "" }, /shortDescription is required/],
    [{ bundleComponents: [{ productId: ids.markers, quantity: 1 }] }, /variantId is required/],
  ] as const) {
    const r = await ask("CREATE_PRODUCT", { ...good, ...change });
    assert.ok(r.status === 400 || r.status === 409, `${JSON.stringify(change)} -> ${r.status} ${r.body.message}`);
    assert.match(r.body.message, pattern);
  }

  const requested = await ask("CREATE_PRODUCT", good);
  assert.equal(requested.status, 200, requested.body.message);
  assert.equal(requested.body.data.status, "PENDING_OWNER_APPROVAL");
  assert.ok(requested.body.data.changes.some((c: { label: string; to: string }) => c.label === "Selling price" && c.to === "R150.00"));
  assert.equal(await prisma.product.count({ where: { sku } }), 0, "nothing exists before approval");
  assert.equal((await ask("CREATE_PRODUCT", good)).status, 409, "the same request cannot wait twice");

  const approved = await approve(requested.body.data.requestId);
  const product = await prisma.product.findUniqueOrThrow({ where: { id: approved.productId as string }, include: { bundleComponents: true } });
  assert.equal(product.status, "DRAFT");
  assert.equal(product.productType, "PHYSICAL");
  assert.equal(product.price.toNumber(), 150);
  assert.equal(product.costPrice?.toNumber(), 60);
  assert.equal(product.shippingWeightGrams, 350);
  assert.equal(product.shippingWeightVerified, true);
  assert.ok(!product.description?.includes("<script"), "the description is sanitised like in Admin");
  assert.deepEqual(product.bundleComponents.map((c) => [c.componentProductId, c.quantity]), [[ids.book, 2]]);
  const check = await call(`/requests/${requested.body.data.requestId}`, key);
  assert.equal(check.body.data.status, "APPROVED");
  ids.created = product.id;
});

test("edit details and SEO; a change made in the meantime stops the approval", async () => {
  const book = await prisma.product.findUniqueOrThrow({ where: { id: ids.book }, include: { images: true } });
  const blocked = await ask("UPDATE_PRODUCT_DETAILS", { productId: ids.book, changes: { price: 1 } });
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.message, /cannot be changed here/);

  const r = await ask("UPDATE_PRODUCT_DETAILS", { productId: `book-${RUN}`, changes: { name: `Book ${RUN} (2nd edition)`, shortDescription: "Better short text." }, imageAltTexts: [{ imageId: book.images[0]!.id, altText: "Front cover of the book" }] });
  assert.equal(r.status, 200, r.body.message);
  assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: ids.book } })).name, `Book ${RUN}`, "unchanged before approval");
  await approve(r.body.data.requestId);
  const after = await prisma.product.findUniqueOrThrow({ where: { id: ids.book }, include: { images: true } });
  assert.equal(after.name, `Book ${RUN} (2nd edition)`);
  assert.equal(after.shortDescription, "Better short text.");
  assert.equal(after.images[0]!.altText, "Front cover of the book");
  assert.equal(after.slug, `book-${RUN}`, "the web address never changes");

  const stale = await ask("UPDATE_PRODUCT_DETAILS", { productId: ids.book, changes: { shortDescription: "From ChatGPT." } });
  await prisma.product.update({ where: { id: ids.book }, data: { shortDescription: "Edited in Admin meanwhile." } });
  await assert.rejects(approve(stale.body.data.requestId), /changed since the request/);
  assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: ids.book } })).shortDescription, "Edited in Admin meanwhile.");
  assert.equal((await call(`/requests/${stale.body.data.requestId}`, key)).body.data.status, "FAILED");
});

test("prices: halving/doubling limit, never at or below cost, options supported", async () => {
  for (const [line, pattern] of [
    [{ productId: ids.book, price: 250 }, /at most halve or double/],
    [{ productId: ids.book, price: 39 }, /at most halve or double|at or below its cost/],
    [{ productId: ids.book, price: 55, costPrice: 60 }, /at or below its cost/],
    [{ productId: ids.book, price: 140 }, /"was" price/],
    [{ productId: ids.markers, variantId: ids.markers10, oldPrice: 90 }, /no "was" price/],
  ] as const) {
    const r = await ask("UPDATE_PRICES", line);
    assert.equal(r.status, 400, `${JSON.stringify(line)}: ${r.body.message}`);
    assert.match(r.body.message, pattern);
  }
  const r = await ask("UPDATE_PRICES", { lines: [{ productId: ids.book, price: 120, oldPrice: null, costPrice: 45 }, { productId: ids.markers, variantId: ids.markers10, price: 65 }] });
  assert.equal(r.status, 200, r.body.message);
  assert.equal(r.body.data.changes.length, 4);
  await approve(r.body.data.requestId);
  const book = await prisma.product.findUniqueOrThrow({ where: { id: ids.book } });
  assert.equal(book.price.toNumber(), 120);
  assert.equal(book.oldPrice, null);
  assert.equal(book.costPrice?.toNumber(), 45);
  assert.equal((await prisma.productVariant.findUniqueOrThrow({ where: { id: ids.markers10 } })).price.toNumber(), 65);

  const stale = await ask("UPDATE_PRICES", { productId: ids.book, price: 125 });
  await prisma.product.update({ where: { id: ids.book }, data: { price: 121 } });
  await assert.rejects(approve(stale.body.data.requestId), /changed since the request/);
  assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: ids.book } })).price.toNumber(), 121);
});

test("stock: per option for products with options; a sale in the meantime stops the approval", async () => {
  const needsOption = await ask("UPDATE_STOCK", { productId: ids.markers, stockQuantity: 5 });
  assert.equal(needsOption.status, 400);
  assert.match(needsOption.body.message, /variantId/);
  assert.equal((await ask("UPDATE_STOCK", { productId: ids.book, stockQuantity: 20000 })).status, 400);

  const r = await ask("UPDATE_STOCK", { lines: [{ productId: ids.book, stockQuantity: 25 }, { productId: ids.markers, variantId: ids.markers10, stockQuantity: 3 }] });
  assert.equal(r.status, 200, r.body.message);
  await prisma.product.update({ where: { id: ids.book }, data: { stockQuantity: 4 } }); // an order took one
  await assert.rejects(approve(r.body.data.requestId), /stock of .* changed since the request \(it was 5, it is now 4\)/);
  assert.equal((await prisma.productVariant.findUniqueOrThrow({ where: { id: ids.markers10 } })).stockQuantity, 7, "nothing at all was changed");

  const fresh = await ask("UPDATE_STOCK", { lines: [{ productId: ids.book, stockQuantity: 25 }, { productId: ids.markers, variantId: ids.markers10, stockQuantity: 3 }] });
  await approve(fresh.body.data.requestId);
  assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: ids.book } })).stockQuantity, 25);
  assert.equal((await prisma.productVariant.findUniqueOrThrow({ where: { id: ids.markers10 } })).stockQuantity, 3);
});

test("activation needs an image, descriptions, a visible category and courier measurements", async () => {
  const bare = await ask("SET_PRODUCT_STATUS", { productId: ids.bare, status: "ACTIVE" });
  assert.equal(bare.status, 400);
  for (const gap of [/main product image/, /short description/, /shipping weight/, /length, width and height/]) assert.match(bare.body.message, gap);

  const go = await ask("SET_PRODUCT_STATUS", { productId: ids.book, status: "ACTIVE" });
  assert.equal(go.status, 200, go.body.message);
  assert.equal((await ask("SET_PRODUCT_STATUS", { productId: ids.book, status: "ACTIVE" })).status, 409, "one status request at a time");
  await approve(go.body.data.requestId);
  assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: ids.book } })).status, "ACTIVE");

  const off = await ask("SET_PRODUCT_STATUS", { productId: ids.book, status: "DRAFT" });
  await approve(off.body.data.requestId);
  assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: ids.book } })).status, "DRAFT");
});

test("images: checked, held privately, never in the audit log, uploaded only on approval", async () => {
  const uploads: UploadProductImageInput[] = [];
  const original = agentImageStorage.upload;
  agentImageStorage.upload = async (input) => {
    uploads.push(input);
    return prisma.productImage.create({ data: { productId: input.productId, url: `https://example.invalid/${RUN}.png`, altText: String(input.altText), isPrimary: input.kind === "main" }, select: { id: true, productId: true, variantId: true, url: true, altText: true, sortOrder: true, isPrimary: true, createdAt: true } });
  };
  try {
    const svg = await call("/product-images/requests", key, { method: "POST", body: { productId: ids.bare, altText: "x", imageBase64: Buffer.from("<svg></svg>").toString("base64") } });
    assert.equal(svg.status, 400);
    assert.match(svg.body.message, /Only JPEG, PNG or WebP/);
    const small = await call("/product-images/requests", key, { method: "POST", body: { productId: ids.bare, altText: "x", imageBase64: png(100, 100) } });
    assert.match(small.body.message, /at least 300 x 300/);
    assert.equal((await call("/product-images/requests", readOnlyKey, { method: "POST", body: { productId: ids.bare, altText: "x", imageBase64: png(600, 600) } })).status, 403);

    const image = png(800, 800);
    const r = await call("/product-images/requests", key, { method: "POST", body: { productId: ids.bare, altText: "Bare product photo", kind: "main", fileName: "photo.png", imageBase64: image } });
    assert.equal(r.status, 200, r.body.message);
    const id = r.body.data.requestId as string;
    assert.equal(uploads.length, 0, "nothing is uploaded before approval");
    const held = await agent.getAgentRequestFile(id);
    assert.equal(held.mimeType, "image/png");
    assert.ok(held.data.equals(Buffer.from(image, "base64")));
    const audit = JSON.stringify(await prisma.agentAuditLog.findMany({ orderBy: { createdAt: "desc" }, take: 20 }));
    assert.ok(!audit.includes(image.slice(0, 200)), "image data never reaches the audit log");

    await approve(id);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0]!.mimetype, "image/png");
    assert.equal(uploads[0]!.productId, ids.bare);
    assert.equal(await prisma.agentPendingFile.count({ where: { requestId: id } }), 0, "the held copy is deleted after approval");

    // A realistic 2.5 MB photo passes the image route's own larger limit
    // (every other route keeps the 1 MB limit).
    const big = await call("/product-images/requests", key, { method: "POST", body: { productId: ids.bare, altText: "Large photo", imageBase64: png(2400, 2400, 2_500_000) } });
    assert.equal(big.status, 200, big.body.message);
    await agent.rejectAgentRequest(big.body.data.requestId, OWNER, "Test");
    const tooBig = await fetch(`${base}/requests`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify({ type: "CREATE_CATEGORY", data: { name: "x".repeat(1_100_000) } }) });
    assert.notEqual(tooBig.status, 200, "other routes keep the 1 MB limit");

    const rejected = await call("/product-images/requests", key, { method: "POST", body: { productId: ids.bare, altText: "Another", imageBase64: png(700, 700) } });
    await agent.rejectAgentRequest(rejected.body.data.requestId, OWNER, "No");
    assert.equal(await prisma.agentPendingFile.count({ where: { requestId: rejected.body.data.requestId } }), 0, "a rejected image is deleted");
  } finally {
    agentImageStorage.upload = original;
  }
});

test("categories and bundles", async () => {
  const create = await ask("CREATE_CATEGORY", { name: `Gift sets ${RUN}`, description: "Ready-made gifts." });
  assert.equal(create.status, 200, create.body.message);
  assert.equal((await ask("CREATE_CATEGORY", { name: `books ${RUN}` })).status, 409);
  const made = await approve(create.body.data.requestId);
  const category = await prisma.category.findUniqueOrThrow({ where: { id: made.categoryId as string } });
  assert.equal(category.slug, `gift-sets-${RUN}`);

  const hide = await ask("UPDATE_CATEGORY", { categoryId, changes: { isActive: false } });
  assert.equal(hide.status, 400);
  assert.match(hide.body.message, /live product/);
  const rename = await ask("UPDATE_CATEGORY", { categoryId: category.id, changes: { name: `Gift boxes ${RUN}`, sortOrder: 3 } });
  await approve(rename.body.data.requestId);
  const renamed = await prisma.category.findUniqueOrThrow({ where: { id: category.id } });
  assert.equal(renamed.name, `Gift boxes ${RUN}`);
  assert.equal(renamed.slug, `gift-sets-${RUN}`, "the web address never changes");

  assert.match((await ask("SET_BUNDLE_COMPONENTS", { bundleProductId: ids.created, components: [{ productId: ids.created }] })).body.message, /cannot contain itself/);
  assert.match((await ask("SET_BUNDLE_COMPONENTS", { bundleProductId: ids.crayons, components: [{ productId: ids.created }] })).body.message, /itself a bundle/);
  const bundle = await ask("SET_BUNDLE_COMPONENTS", { bundleProductId: ids.created, components: [{ productId: ids.book, quantity: 1 }, { productId: ids.markers, variantId: ids.markers10, quantity: 2 }] });
  assert.equal(bundle.status, 200, bundle.body.message);
  await approve(bundle.body.data.requestId);
  const parts = await prisma.productBundleComponent.findMany({ where: { bundleProductId: ids.created }, orderBy: { quantity: "asc" } });
  assert.deepEqual(parts.map((p) => [p.componentProductId, p.componentVariantId, p.quantity]), [[ids.book, null, 1], [ids.markers, ids.markers10, 2]]);
});

test("coupons: deactivate through approval", async () => {
  const coupon = await prisma.coupon.create({ data: { code: `OFF${RUN}`.toUpperCase(), discountType: "PERCENTAGE", discountValue: 10 } });
  const r = await ask("DEACTIVATE_COUPON", { code: coupon.code.toLowerCase() });
  assert.equal(r.status, 200, r.body.message);
  assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id: coupon.id } })).isActive, true);
  await approve(r.body.data.requestId);
  assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id: coupon.id } })).isActive, false);
  assert.equal((await ask("DEACTIVATE_COUPON", { code: coupon.code })).status, 400);
});

test("orders and reports never contain customer contact details", async () => {
  const orderNumber = `SZ-T-${RUN}`;
  await prisma.order.create({
    data: {
      orderNumber,
      customerEmail: `private.${RUN}@example.com`,
      customerPhone: "0821234567",
      customerFirstName: "Private",
      customerLastName: `Person${RUN}`,
      deliveryStreetAddress: `12 Secret Street ${RUN}`,
      deliveryCity: "Johannesburg",
      paymentMethod: "PAYFAST",
      paymentStatus: "PAID",
      status: "CONFIRMED",
      subtotal: 120,
      deliveryFee: 90,
      total: 210,
      items: { create: [{ productName: `Book ${RUN}`, productSlug: `book-${RUN}`, quantity: 1, unitPrice: 120, lineTotal: 120, giftMessage: `Love from ${RUN}` }] },
    },
  });
  const list = await call(`/orders?limit=100`, key);
  const one = await call(`/orders/${orderNumber}`, key);
  assert.equal(one.status, 200);
  assert.equal(one.body.data.paymentStatus, "PAID");
  assert.equal(one.body.data.totals.total, 210);
  assert.equal(one.body.data.items[0].quantity, 1);
  for (const text of [list.text, one.text]) {
    assert.ok(text.includes(orderNumber));
    for (const secret of [`private.${RUN}@example.com`, "0821234567", `Person${RUN}`, `Secret Street ${RUN}`, `Love from ${RUN}`]) assert.ok(!text.includes(secret), `leaked ${secret}`);
  }

  for (const name of ["overview", "sales", "products", "checkout", "delivery", "weekly", "profit", "product-costs", "analytics-status", "marketing"]) {
    const report = await call(`/reports/${name}${name === "profit" ? "?period=all" : "?period=last_30_days"}`, key);
    assert.equal(report.status, 200, `${name}: ${report.body.message}`);
    assert.ok(!report.text.includes(`private.${RUN}@example.com`), `${name} leaked an email address`);
  }
  assert.equal((await call("/reports/refunds", key)).status, 404);
  const wrongPeriod = await call("/reports/sales?period=last-30-days", key);
  assert.equal(wrongPeriod.status, 400, "an unknown period is refused, never silently replaced");
  assert.match(wrongPeriod.body.message, /last_30_days/);
  assert.equal((await call("/reports/sales?from=2026-12-01&to=2026-12-10", key)).body.data.data.range.key, "custom");
  assert.equal((await call("/reports/profit?period=2026-12", key)).status, 200);
  assert.equal((await call("/reports/profit?period=last_month", key)).status, 400);
});

test("campaign briefs: create, edit and move stage through approval; nothing is posted", async () => {
  const audience = await prisma.audience.create({ data: { name: `Parents ${RUN}` } });
  const pillar = await prisma.contentPillar.create({ data: { name: `Faith ${RUN}` } });
  const options = await call("/campaigns/options", key);
  assert.ok(options.body.data.audiences.some((a: { id: string }) => a.id === audience.id));

  const r = await ask("CREATE_CAMPAIGN_BRIEF", { productId: ids.book, audienceId: audience.id, pillarId: pillar.id, platforms: ["INSTAGRAM", "FACEBOOK"], goal: "SALES", callToAction: "Order today" });
  assert.equal(r.status, 200, r.body.message);
  assert.match(r.body.data.warnings.join(" "), /nothing is posted/);
  const made = await approve(r.body.data.requestId);
  const briefId = made.campaignBriefId as string;
  assert.equal((await prisma.campaignBrief.findUniqueOrThrow({ where: { id: briefId } })).status, "DRAFT");

  const edit = await ask("UPDATE_CAMPAIGN_BRIEF", { campaignBriefId: briefId, changes: { callToAction: "Order before Friday" } });
  await approve(edit.body.data.requestId);
  assert.equal((await prisma.campaignBrief.findUniqueOrThrow({ where: { id: briefId } })).callToAction, "Order before Friday");

  assert.equal((await ask("SET_CAMPAIGN_BRIEF_STATUS", { campaignBriefId: briefId, status: "PUBLISHED" })).status, 400);
  const stage = await ask("SET_CAMPAIGN_BRIEF_STATUS", { campaignBriefId: briefId, status: "READY_FOR_ZEELY" });
  await approve(stage.body.data.requestId);
  assert.equal((await prisma.campaignBrief.findUniqueOrThrow({ where: { id: briefId } })).status, "READY_FOR_ZEELY");
  assert.equal((await call(`/campaigns/${briefId}`, key)).status, 200);
});

test("revoking a key rejects its waiting requests and deletes held images", async () => {
  const temp = await agent.createAgentKey({ name: `Temp ${RUN}`, scopes: ["catalogue:request"], expiresInDays: 1 }, OWNER);
  const r = await call("/product-images/requests", temp.key, { method: "POST", body: { productId: ids.crayons, altText: "Crayons", imageBase64: png(640, 640) } });
  assert.equal(r.status, 200, r.body.message);
  await agent.revokeAgentKey(temp.view.id, OWNER);
  const row = await prisma.agentActionRequest.findUniqueOrThrow({ where: { id: r.body.data.requestId } });
  assert.equal(row.status, "REJECTED");
  assert.equal(await prisma.agentPendingFile.count({ where: { requestId: row.id } }), 0);
  assert.equal((await call("/me", temp.key)).status, 401);
});
