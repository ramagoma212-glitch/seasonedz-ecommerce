// Milestone 209 phase 2: pure checks behind the ChatGPT API (no database).
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkProductImage, decodeBase64Image, sniffImage, AGENT_IMAGE_LIMITS } from "./agentImage.js";
import { scrubForAgent, summariseBodyForAudit, HIDDEN } from "./agentPrivacy.js";
import { marginPercent, plainText } from "./agentActions.js";

function png(width: number, height: number, extra = 64): Buffer {
  const b = Buffer.alloc(33 + extra);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

function jpeg(width: number, height: number): Buffer {
  // SOI, an APP0 segment, then SOF0 with the size.
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xe0, 0x00, 0x10]),
    Buffer.alloc(14),
    Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03]),
    Buffer.alloc(40),
  ]);
}

function webpVp8x(width: number, height: number): Buffer {
  const b = Buffer.alloc(40);
  b.write("RIFF", 0, "ascii");
  b.writeUInt32LE(32, 4);
  b.write("WEBP", 8, "ascii");
  b.write("VP8X", 12, "ascii");
  b.writeUIntLE(width - 1, 24, 3);
  b.writeUIntLE(height - 1, 27, 3);
  return b;
}

test("images: the type and size come from the file's own bytes", () => {
  assert.deepEqual(sniffImage(png(800, 600)), { mimeType: "image/png", width: 800, height: 600 });
  assert.deepEqual(sniffImage(jpeg(1200, 900)), { mimeType: "image/jpeg", width: 1200, height: 900 });
  assert.deepEqual(sniffImage(webpVp8x(640, 640)), { mimeType: "image/webp", width: 640, height: 640 });
  assert.throws(() => sniffImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>")), /Only JPEG, PNG or WebP/);
  assert.throws(() => sniffImage(Buffer.from("%PDF-1.7 rest of file")), /Only JPEG, PNG or WebP/);
  assert.throws(() => sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])), /damaged/);
});

test("images: base64 is decoded strictly, data URLs are accepted", () => {
  const raw = png(500, 500);
  assert.ok(decodeBase64Image(raw.toString("base64")).equals(raw));
  assert.ok(decodeBase64Image(`data:image/png;base64,${raw.toString("base64")}`).equals(raw));
  assert.throws(() => decodeBase64Image(""), /required/);
  assert.throws(() => decodeBase64Image("not base64!!"), /not valid base64/);
  assert.throws(() => decodeBase64Image(12), /required/);
});

test("images: size, dimension and shape limits", () => {
  const ok = checkProductImage(png(1000, 800).toString("base64"));
  assert.equal(ok.mimeType, "image/png");
  assert.equal(ok.width, 1000);
  assert.match(ok.sha256, /^[a-f0-9]{64}$/);
  assert.throws(() => checkProductImage(png(200, 800).toString("base64")), /at least 300 x 300/);
  assert.throws(() => checkProductImage(png(9000, 900).toString("base64")), /largest allowed side/);
  assert.throws(() => checkProductImage(png(3000, 600).toString("base64")), /too long and narrow/);
  const huge = Buffer.concat([png(1000, 1000), Buffer.alloc(AGENT_IMAGE_LIMITS.maxBytes)]);
  assert.throws(() => checkProductImage(huge.toString("base64")), /larger than 5 MB/);
});

test("privacy: contact details never pass, even inside a report", () => {
  const out = scrubForAgent({
    orderNumber: "SZ-20261215-0001",
    customerEmail: "someone@example.com",
    customerPhone: "082 123 4567",
    customerFirstName: "Thandi",
    deliveryStreetAddress: "1 Main Road",
    lockerPickupPointAddress: "Mall",
    giftMessage: "Happy birthday",
    trackingNumber: "TCG123",
    ipAddress: "1.2.3.4",
    notes: "Call me on 082 123 4567 or mail me@example.org",
    isbn: "9780306406157",
    total: { toNumber: () => 120.5 },
    placedAt: new Date("2026-12-15T10:00:00.000Z"),
    rows: [{ customerEmail: "x@example.com", product: "Bible colouring book", quantity: 2 }],
  }) as Record<string, unknown>;
  assert.deepEqual(Object.keys(out).sort(), ["isbn", "notes", "orderNumber", "placedAt", "rows", "total"]);
  assert.equal(out.orderNumber, "SZ-20261215-0001", "order numbers stay readable");
  assert.equal(out.isbn, "9780306406157", "barcodes stay readable");
  assert.equal(out.notes, `Call me on ${HIDDEN} or mail ${HIDDEN}`);
  assert.equal(out.total, 120.5);
  assert.equal(out.placedAt, "2026-12-15T10:00:00.000Z");
  assert.deepEqual(out.rows, [{ product: "Bible colouring book", quantity: 2 }]);
  assert.equal(scrubForAgent("+27 82 123 4567"), HIDDEN);
});

test("privacy: the audit log keeps the shape of a request without blobs or contact details", () => {
  const body = summariseBodyForAudit({ productId: "p1", imageBase64: "A".repeat(5000), altText: "Front cover", email: "a@b.co", lines: [{ productId: "p2", stockQuantity: 4 }] });
  assert.deepEqual(body, { productId: "p1", imageBase64: "[5000 characters]", altText: "Front cover", email: HIDDEN, lines: [{ productId: "p2", stockQuantity: 4 }] });
});

test("helpers: margin and plain text previews", () => {
  assert.equal(marginPercent(200, 120), 40);
  assert.equal(marginPercent(200, null), null);
  assert.equal(plainText("<p>Hello <strong>world</strong>&nbsp;today</p>"), "Hello world today");
  assert.equal(plainText("x".repeat(200), 20), `${"x".repeat(17)}...`);
});
