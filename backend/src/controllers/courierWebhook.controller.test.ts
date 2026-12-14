// Version 7, Milestone 173A: bearer-token webhook authentication.
// courierGuyConfig is a plain mutable object (safe to stub directly,
// same as every other config object in this codebase's tests);
// applyCourierStatusEvent itself is a real ES module export and cannot
// be monkey-patched (Node freezes module namespace objects) — so these
// tests exercise the REAL sync service underneath, stubbing prisma the
// same way courierStatusSync.service.test.ts does. Its own
// mapping/effects logic is fully covered there (idempotency, delivered
// mapping, unknown-status safety, Collection/digital exclusion,
// affiliate DELIVERED integration — none of it touched by this
// milestone); this file is only about the HTTP/auth boundary.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { prisma } from "../config/prisma.js";
import { courierGuyConfig } from "../config/courierGuy.js";
import { courierGuyTrackingWebhookHandler } from "./courierWebhook.controller.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function stub<T extends object, K extends keyof T>(obj: T, key: K, value: any) {
  const original = obj[key];
  obj[key] = value;
  return () => { obj[key] = original; };
}

function fakeRes() {
  const res: { statusCode?: number; body?: unknown; ended?: boolean } & Partial<Response> = {};
  res.status = mock.fn((code: number) => {
    res.statusCode = code;
    return res as Response;
  }) as unknown as Response["status"];
  res.json = mock.fn((body: unknown) => {
    res.body = body;
    return res as Response;
  }) as unknown as Response["json"];
  res.end = mock.fn(() => {
    res.ended = true;
    return res as Response;
  }) as unknown as Response["end"];
  return res;
}

function fakeReq(overrides: { headers?: Record<string, string>; query?: Record<string, string>; params?: Record<string, string>; body?: unknown } = {}) {
  return {
    headers: overrides.headers ?? {},
    query: overrides.query ?? {},
    params: overrides.params ?? {},
    body: overrides.body ?? {},
  } as unknown as Request;
}

const REAL_SECRET = "a".repeat(32);

// Milestone 206.8: tracking is applied only when observe-only mode is
// off, so these tests switch it off (settings stubbed, never read from a
// database) and stub the receipt log.
const receiptRows: Record<string, unknown>[] = [];
function stubSettings(observeOnly: boolean) {
  return stub(prisma.courierSettings, "findUnique", async () => ({
    id: "default",
    bookingCostLimit: null,
    trackingEmailsEnabled: true,
    staffMayApproveDispatch: false,
    lockerParcelsPerShipment: 1,
    serviceParcelLimits: null,
    trackingSyncObserveOnly: observeOnly,
    defaultPackagingProfileId: null,
    updatedByAdminUserId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  }));
}

function withSyncEnabled(observeOnly = false) {
  const restoreEnabled = stub(courierGuyConfig, "statusSyncEnabled", true);
  const restoreSecret = stub(courierGuyConfig, "webhookSecret", REAL_SECRET);
  const restoreSettings = stubSettings(observeOnly);
  receiptRows.length = 0;
  const restoreReceipt = stub(prisma.courierWebhookReceipt, "create", async ({ data }: { data: Record<string, unknown> }) => {
    receiptRows.push(data);
    return data;
  });
  return () => {
    restoreEnabled();
    restoreSecret();
    restoreSettings();
    restoreReceipt();
  };
}

test("sync disabled entirely: 404 regardless of any header, no database query", async () => {
  const restoreEnabled = stub(courierGuyConfig, "statusSyncEnabled", false);
  const restoreSecret = stub(courierGuyConfig, "webhookSecret", REAL_SECRET);
  const findMany = mock.fn(async () => {
    throw new Error("should never be called");
  });
  const restoreFindMany = stub(prisma.shipping, "findMany", findMany);
  // Milestone 206.11: unmatched messages are also checked against shipment parts.
  const restoreParts = stub(prisma.courierShipmentPart, "findMany", async () => []);

  const req = fakeReq({ headers: { authorization: `Bearer ${REAL_SECRET}` } });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 404);
    assert.equal(findMany.mock.callCount(), 0);
  } finally {
    restoreEnabled();
    restoreSecret();
    restoreFindMany();
    restoreParts();
  }
});

test("no secret configured at all: 404, never crashes comparing against undefined", async () => {
  const restoreEnabled = stub(courierGuyConfig, "statusSyncEnabled", true);
  const restoreSecret = stub(courierGuyConfig, "webhookSecret", undefined);

  const req = fakeReq({ headers: { authorization: "Bearer anything" } });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 404);
  } finally {
    restoreEnabled();
    restoreSecret();
  }
});

test("missing Authorization header: 401, no database query", async () => {
  const restore = withSyncEnabled();
  const findMany = mock.fn(async () => {
    throw new Error("should never be called — auth must reject first");
  });
  const restoreFindMany = stub(prisma.shipping, "findMany", findMany);
  // Milestone 206.11: unmatched messages are also checked against shipment parts.
  const restoreParts = stub(prisma.courierShipmentPart, "findMany", async () => []);

  const req = fakeReq({ headers: {} });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 401);
    assert.equal(findMany.mock.callCount(), 0);
  } finally {
    restore();
    restoreFindMany();
    restoreParts();
  }
});

test("wrong bearer token: 401, no database query", async () => {
  const restore = withSyncEnabled();
  const findMany = mock.fn(async () => {
    throw new Error("should never be called");
  });
  const restoreFindMany = stub(prisma.shipping, "findMany", findMany);
  // Milestone 206.11: unmatched messages are also checked against shipment parts.
  const restoreParts = stub(prisma.courierShipmentPart, "findMany", async () => []);

  const req = fakeReq({ headers: { authorization: "Bearer wrong-token-entirely" } });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 401);
    assert.equal(findMany.mock.callCount(), 0);
  } finally {
    restore();
    restoreFindMany();
    restoreParts();
  }
});

test("empty bearer token (\"Bearer \" with nothing after): 401", async () => {
  const restore = withSyncEnabled();
  const req = fakeReq({ headers: { authorization: "Bearer " } });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 401);
  } finally {
    restore();
  }
});

test("empty bearer token (whitespace only after Bearer): 401", async () => {
  const restore = withSyncEnabled();
  const req = fakeReq({ headers: { authorization: "Bearer    " } });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 401);
  } finally {
    restore();
  }
});

test("Basic auth scheme: rejected with 401, never accepted as an alternative", async () => {
  const restore = withSyncEnabled();
  const req = fakeReq({ headers: { authorization: `Basic ${Buffer.from(`user:${REAL_SECRET}`).toString("base64")}` } });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 401);
  } finally {
    restore();
  }
});

test("malformed Authorization header (no scheme, just the raw token): 401", async () => {
  const restore = withSyncEnabled();
  const req = fakeReq({ headers: { authorization: REAL_SECRET } });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 401);
  } finally {
    restore();
  }
});

test("malformed Authorization header (\"Bearer\" with no space/token at all): 401", async () => {
  const restore = withSyncEnabled();
  const req = fakeReq({ headers: { authorization: "Bearer" } });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 401);
  } finally {
    restore();
  }
});

test("the old Milestone 173 pattern — secret as a URL path param — no longer authenticates anything", async () => {
  const restore = withSyncEnabled();
  // Simulates a stale/misremembered caller still trying the old
  // /courier-guy/:webhookSecret/tracking-event shape — even if a
  // caller populated req.params this way, the handler must never read
  // req.params at all for authentication any more.
  const req = fakeReq({ params: { webhookSecret: REAL_SECRET }, headers: {} });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 401);
  } finally {
    restore();
  }
});

test("the secret supplied as a query string parameter does not authenticate", async () => {
  const restore = withSyncEnabled();
  const req = fakeReq({ query: { secret: REAL_SECRET, webhookSecret: REAL_SECRET, token: REAL_SECRET }, headers: {} });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 401);
  } finally {
    restore();
  }
});

test("the secret supplied in the request body does not authenticate", async () => {
  const restore = withSyncEnabled();
  const req = fakeReq({ body: { webhookSecret: REAL_SECRET, secret: REAL_SECRET }, headers: {} });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 401);
  } finally {
    restore();
  }
});

test("correct bearer token: real sync service is invoked and a 200 is returned even for an unresolved-shipment outcome", async () => {
  const restore = withSyncEnabled();
  // $transaction stubbed to run its callback against the plain prisma
  // object instead of opening a real transaction — see
  // courierStatusSync.service.test.ts for why this is required.
  const restoreTransaction = stub(prisma, "$transaction", async (callback: (tx: typeof prisma) => unknown) => callback(prisma));
  const findMany = mock.fn(async () => []); // genuinely unresolved — no matching Shipping row
  const restoreFindMany = stub(prisma.shipping, "findMany", findMany);
  // Milestone 206.11: unmatched messages are also checked against shipment parts.
  const restoreParts = stub(prisma.courierShipmentPart, "findMany", async () => []);

  const req = fakeReq({ headers: { authorization: `Bearer ${REAL_SECRET}` }, body: { id: "ship-1", status: "delivered" } });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.ok(findMany.mock.callCount() >= 1, "payload processing proceeded unchanged after valid authentication");
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { received: true });
    assert.equal(next.mock.callCount(), 0);
  } finally {
    restore();
    restoreTransaction();
    restoreFindMany();
    restoreParts();
  }
});

test("bearer scheme is case-insensitive (\"bearer\"/\"BEARER\"), matching RFC 7235", async () => {
  const restore = withSyncEnabled();
  const restoreTransaction = stub(prisma, "$transaction", async (callback: (tx: typeof prisma) => unknown) => callback(prisma));
  const restoreFindMany = stub(prisma.shipping, "findMany", async () => []);
  const restoreParts = stub(prisma.courierShipmentPart, "findMany", async () => []);

  try {
    for (const scheme of ["bearer", "BEARER", "Bearer"]) {
      const req = fakeReq({ headers: { authorization: `${scheme} ${REAL_SECRET}` } });
      const res = fakeRes();
      const next = mock.fn();
      await courierGuyTrackingWebhookHandler(req, res as Response, next);
      assert.equal(res.statusCode, 200, `scheme "${scheme}" should authenticate`);
    }
  } finally {
    restore();
    restoreTransaction();
    restoreFindMany();
    restoreParts();
  }
});

test("correct secret, an unexpected internal error from the sync service: passed to next(), never a raw 500 leak or a crash", async () => {
  const restore = withSyncEnabled();
  const boom = new Error("unexpected database failure");
  const restoreTransaction = stub(prisma, "$transaction", async () => {
    throw boom;
  });

  const req = fakeReq({ headers: { authorization: `Bearer ${REAL_SECRET}` } });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(next.mock.callCount(), 1);
    assert.equal(next.mock.calls[0]!.arguments[0], boom);
    assert.equal(res.statusCode, undefined, "no response sent — next() owns the error response");
  } finally {
    restore();
    restoreTransaction();
  }
});

test("Authorization header value is never echoed back in any response", async () => {
  const restore = withSyncEnabled();
  const req = fakeReq({ headers: { authorization: "Bearer wrong-token-value-should-never-appear-anywhere" } });
  const res = fakeRes();
  const next = mock.fn();

  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 401);
    assert.ok(!JSON.stringify(res.body ?? {}).includes("wrong-token-value-should-never-appear-anywhere"));
  } finally {
    restore();
  }
});


// --- Milestone 206.8: observe-only mode -------------------------------------------------

test("206.8 observe only: an authenticated message matching an order is logged with that order, and nothing is changed or emailed", async () => {
  const restore = withSyncEnabled(true);
  const findMany = mock.fn(async () => [{ id: "ship-1", status: "SHIPPED", order: { id: "o1", orderNumber: "SG-2026-AAAA", status: "SHIPPED", deliveryMethod: "COURIER_DOOR", items: [] } }]);
  const restoreFindMany = stub(prisma.shipping, "findMany", findMany);
  // Milestone 206.11: unmatched messages are also checked against shipment parts.
  const restoreParts = stub(prisma.courierShipmentPart, "findMany", async () => []);
  const forbidden = mock.fn(async () => {
    throw new Error("observe only must never write an order, shipping row or courier event");
  });
  const restoreTx = stub(prisma, "$transaction", forbidden);
  const restoreShippingUpdate = stub(prisma.shipping, "update", forbidden);
  const restoreOrderUpdate = stub(prisma.order, "update", forbidden);
  const req = fakeReq({ headers: { authorization: `Bearer ${REAL_SECRET}` }, body: { tracking_reference: "TCG123456", status: "delivered" } });
  const res = fakeRes();
  const next = mock.fn();
  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, next);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { received: true });
    assert.equal(next.mock.callCount(), 0);
    assert.equal(forbidden.mock.callCount(), 0);
    assert.equal(receiptRows.length, 1);
    assert.equal(receiptRows[0]!.outcome, "OBSERVED");
    assert.equal(receiptRows[0]!.observeOnly, true);
    assert.equal(receiptRows[0]!.orderNumber, "SG-2026-AAAA");
    assert.equal(receiptRows[0]!.rawStatus, "delivered");
    assert.match(String(receiptRows[0]!.references), /TCG123456/);
    assert.doesNotMatch(JSON.stringify(receiptRows[0]), new RegExp(REAL_SECRET));
  } finally {
    restore();
    restoreFindMany();
    restoreParts();
    restoreTx();
    restoreShippingUpdate();
    restoreOrderUpdate();
  }
});

test("206.8 observe only is the fail-safe: if the setting can't be read, the message is only logged", async () => {
  const restore = withSyncEnabled(false);
  const restoreBroken = stub(prisma.courierSettings, "findUnique", async () => {
    throw new Error("database unavailable");
  });
  const restoreFindMany = stub(prisma.shipping, "findMany", async () => []);
  const restoreParts = stub(prisma.courierShipmentPart, "findMany", async () => []);
  const forbidden = mock.fn(async () => {
    throw new Error("must not apply");
  });
  const restoreTx = stub(prisma, "$transaction", forbidden);
  const req = fakeReq({ headers: { authorization: `Bearer ${REAL_SECRET}` }, body: { tracking_reference: "UNKNOWN1", status: "in-transit" } });
  const res = fakeRes();
  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, mock.fn());
    assert.equal(res.statusCode, 200);
    assert.equal(forbidden.mock.callCount(), 0);
    assert.equal(receiptRows[0]!.outcome, "OBSERVED");
    assert.equal(receiptRows[0]!.orderNumber, null);
  } finally {
    restoreBroken();
    restore();
    restoreFindMany();
    restoreParts();
    restoreTx();
  }
});

test("206.8 observe only: a wrong secret is still 401 and nothing is logged", async () => {
  const restore = withSyncEnabled(true);
  const req = fakeReq({ headers: { authorization: "Bearer wrong" }, body: { tracking_reference: "TCG1" } });
  const res = fakeRes();
  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, mock.fn());
    assert.equal(res.statusCode, 401);
    assert.equal(receiptRows.length, 0);
  } finally {
    restore();
  }
});

test("206.8 apply mode: an unmatched message is logged as UNRESOLVED", async () => {
  const restore = withSyncEnabled(false);
  const restoreTx = stub(prisma, "$transaction", async (cb: (tx: typeof prisma) => unknown) => cb(prisma));
  const restoreFindMany = stub(prisma.shipping, "findMany", async () => []);
  const restoreParts = stub(prisma.courierShipmentPart, "findMany", async () => []);
  const req = fakeReq({ headers: { authorization: `Bearer ${REAL_SECRET}` }, body: { tracking_reference: "NOPE1", status: "in-transit" } });
  const res = fakeRes();
  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, mock.fn());
    assert.equal(res.statusCode, 200);
    assert.equal(receiptRows.length, 1);
    assert.equal(receiptRows[0]!.outcome, "UNRESOLVED");
    assert.equal(receiptRows[0]!.observeOnly, false);
  } finally {
    restore();
    restoreTx();
    restoreFindMany();
    restoreParts();
  }
});

// --- Milestone 206.15: tracking release after a verified genuine message ----------------

test("206.15 with the pilot authorised, a matched, recognised message for a booked order switches tracking on and is applied", async () => {
  const restore = withSyncEnabled(true);
  const row: Record<string, unknown> = { trackingSyncObserveOnly: true, autoPilotAuthorisedAt: new Date() };
  const restoreSettings = stub(prisma.courierSettings, "findUnique", async () => ({ id: "default", trackingEmailsEnabled: true, staffMayApproveDispatch: false, lockerParcelsPerShipment: 1, serviceParcelLimits: null, updatedAt: new Date(), ...row }));
  const restoreUpdateMany = stub(prisma.courierSettings, "updateMany", async ({ data }: { data: Record<string, unknown> }) => {
    Object.assign(row, data);
    return { count: 1 };
  });
  const restoreFindMany = stub(prisma.shipping, "findMany", async () => [{ id: "ship-1", status: "READY", order: { id: "o1", orderNumber: "SG-2026-AAAA", status: "PROCESSING", deliveryMethod: "COURIER_DOOR", items: [] } }]);
  const restoreParts = stub(prisma.courierShipmentPart, "findMany", async () => []);
  const restoreOrder = stub(prisma.order, "findUnique", async () => ({ id: "o1", shipping: { courierShipmentId: "777" }, courierShipmentParts: [] }));
  const events: string[] = [];
  const restoreEvent = stub(prisma.courierEvent, "create", async ({ data }: { data: { type: string } }) => {
    events.push(data.type);
    return data;
  });
  const { automationAlerts } = await import("../services/courierAutomation.service.js");
  const restoreAlert = stub(automationAlerts, "send", async () => {});
  // The apply step itself is covered by courierStatusSync tests; here it only has to be reached.
  const restoreTx = stub(prisma, "$transaction", async () => ({ outcome: "unresolved_shipment" }));
  const req = fakeReq({ headers: { authorization: `Bearer ${REAL_SECRET}` }, body: { tracking_reference: "TCG123456", status: "collected" } });
  const res = fakeRes();
  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, mock.fn());
    assert.equal(res.statusCode, 200);
    assert.equal(row.trackingSyncObserveOnly, false);
    assert.ok(events.includes("TRACKING_RELEASED"));
    // Logged once, as applied (not observed).
    assert.equal(receiptRows.length, 1);
    assert.equal(receiptRows[0]!.observeOnly, false);
  } finally {
    restore();
    restoreSettings();
    restoreUpdateMany();
    restoreFindMany();
    restoreParts();
    restoreOrder();
    restoreEvent();
    restoreAlert();
    restoreTx();
  }
});

test("206.15 an unrecognised status keeps tracking observe only; the message is only logged", async () => {
  const restore = withSyncEnabled(true);
  const restoreSettings = stub(prisma.courierSettings, "findUnique", async () => ({ id: "default", trackingSyncObserveOnly: true, autoPilotAuthorisedAt: new Date(), trackingEmailsEnabled: true, staffMayApproveDispatch: false, lockerParcelsPerShipment: 1, serviceParcelLimits: null, updatedAt: new Date() }));
  const updateMany = mock.fn(async () => ({ count: 1 }));
  const restoreUpdateMany = stub(prisma.courierSettings, "updateMany", updateMany);
  const restoreFindMany = stub(prisma.shipping, "findMany", async () => [{ id: "ship-1", status: "READY", order: { id: "o1", orderNumber: "SG-2026-AAAA", status: "PROCESSING", deliveryMethod: "COURIER_DOOR", items: [] } }]);
  const restoreParts = stub(prisma.courierShipmentPart, "findMany", async () => []);
  const restoreOrder = stub(prisma.order, "findUnique", async () => ({ id: "o1", shipping: { courierShipmentId: "777" }, courierShipmentParts: [] }));
  const restoreEvent = stub(prisma.courierEvent, "create", async ({ data }: { data: unknown }) => data);
  const { automationAlerts } = await import("../services/courierAutomation.service.js");
  const alerts = mock.fn(async () => {});
  const restoreAlert = stub(automationAlerts, "send", alerts);
  const forbidden = mock.fn(async () => {
    throw new Error("must not apply");
  });
  const restoreTx = stub(prisma, "$transaction", forbidden);
  const req = fakeReq({ headers: { authorization: `Bearer ${REAL_SECRET}` }, body: { tracking_reference: "TCG123456", status: "parcel-scanned-somewhere" } });
  const res = fakeRes();
  try {
    await courierGuyTrackingWebhookHandler(req, res as Response, mock.fn());
    assert.equal(res.statusCode, 200);
    assert.equal(updateMany.mock.callCount(), 0);
    assert.equal(forbidden.mock.callCount(), 0);
    assert.equal(alerts.mock.callCount(), 1);
    assert.equal(receiptRows[0]!.outcome, "OBSERVED");
  } finally {
    restore();
    restoreSettings();
    restoreUpdateMany();
    restoreFindMany();
    restoreParts();
    restoreOrder();
    restoreEvent();
    restoreAlert();
    restoreTx();
  }
});
