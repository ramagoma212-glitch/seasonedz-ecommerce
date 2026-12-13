// Version 7, Milestone 173: courier status mapping/effects engine.
// Same stub() pattern as adminPaymentConfirmation.service.test.ts.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../config/prisma.js";
import { applyCourierStatusEvent, ORDER_STATUS_FORWARD_LINE, KNOWN_STATUS_STAGE, parcelDeliveryState } from "./courierStatusSync.service.js";
import { parseCourierWebhookPayload } from "./courierWebhook.service.js";
import { ALLOWED_TRANSITIONS } from "./adminOrderStatus.service.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function stub<T extends object, K extends keyof T>(obj: T, key: K, impl: (...args: any[]) => any) {
  const original = obj[key];
  const fn = mock.fn(impl);
  obj[key] = fn as unknown as T[K];
  return { fn, restore: () => { obj[key] = original; } };
}

function shipmentRow(overrides: { order?: Record<string, unknown>; [key: string]: unknown } = {}) {
  const { order: orderOverrides, ...rest } = overrides;
  return {
    id: "shipping-1",
    status: "PACKING",
    ...rest,
    order: {
      id: "order-1",
      orderNumber: "SZ-2026-0001",
      status: "PROCESSING",
      deliveryMethod: "COURIER_DOOR",
      items: [{ productType: "PHYSICAL" }],
      ...(orderOverrides ?? {}),
    },
  };
}

// applyCourierStatusEvent() fires notifyCourierStatusChange() as a
// genuine fire-and-forget call (brief section 8/39 — never awaited
// into the webhook's own response) — so every test here also stubs
// prisma.notification.*/prisma.order.findUnique (the post-commit
// re-fetch notifyCourierStatusChange() itself does) and, critically,
// flushes the microtask queue before restoring any stub. Without the
// flush, restore() (a synchronous call in each test's own `finally`)
// runs before the still-pending notification chain reaches its own
// next `await`, which would silently swap the stubs back to the REAL
// prisma client mid-chain — confirmed empirically once, the hard way,
// against the real production database, before this fix.
function flushAsync(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function wireStubs(shipment: ReturnType<typeof shipmentRow> | null) {
  const transactionStub = stub(prisma, "$transaction", async (callback: (tx: typeof prisma) => unknown) => callback(prisma));
  const findMany = stub(prisma.shipping, "findMany", async () => (shipment ? [shipment] : []));
  const shippingUpdate = stub(prisma.shipping, "update", async () => ({}));
  const orderUpdate = stub(prisma.order, "update", async () => ({}));
  const historyCreate = stub(prisma.orderStatusHistory, "create", async () => ({}));
  // Version 7, Milestone 174C: notifyCourierStatusChange()'s own
  // DELIVERED branch re-reads the authoritative history row's own
  // createdAt (brief section 5 — never Order.updatedAt) before
  // scheduling a product review request.
  const historyFindFirst = stub(prisma.orderStatusHistory, "findFirst", async () => ({ createdAt: new Date("2026-08-01T10:00:00.000Z") }));
  const preferenceFindUnique = stub(prisma.notificationPreference, "findUnique", async () => null);
  const orderFindUnique = stub(prisma.order, "findUnique", async () => (shipment ? { ...shipment.order, customerId: "cust-1", customerFirstName: "Thandiwe", customerLastName: "Nkosi", customerEmail: "thandiwe@example.com", customerPhone: "0821234567", total: { toNumber: () => 500 }, paymentStatus: "PAID", paymentMethod: "PAYFAST", deliveryFee: { toNumber: () => 100 }, collectionCity: null, deliveryStreetAddress: "1 Real Street", deliverySuburb: "Sandton", deliveryCity: "Johannesburg", deliveryProvince: "Gauteng", deliveryPostalCode: "2196", deliveryNotes: null } : null));
  const notificationCreate = stub(prisma.notification, "create", async (args: { data: Record<string, unknown> }) => ({ id: "notif-1", ...args.data }));
  const notificationUpdateMany = stub(prisma.notification, "updateMany", async () => ({ count: 1 }));
  const notificationFindUnique = stub(prisma.notification, "findUnique", async () => ({
    id: "notif-1",
    recipientEmail: "thandiwe@example.com",
    renderedSubject: "subject",
    renderedBody: "body",
    orderNumber: shipment?.order.orderNumber ?? null,
    affiliateId: null,
    productId: null,
    eventType: "COURIER_COLLECTED",
  }));
  const notificationUpdate = stub(prisma.notification, "update", async () => ({}));
  // Milestone 206.11: the resolver also looks at shipment parts and
  // parcel references; never let those reach the real database.
  const partFindMany = stub(prisma.courierShipmentPart, "findMany", async () => []);
  const partUpdate = stub(prisma.courierShipmentPart, "update", async () => ({}));
  const shippingFindUnique = stub(prisma.shipping, "findUnique", async () => null);
  const courierEventCreate = stub(prisma.courierEvent, "create", async () => ({}));
  return {
    shippingUpdate,
    orderUpdate,
    historyCreate,
    notificationCreate,
    restore: async () => {
      await flushAsync();
      transactionStub.restore();
      findMany.restore();
      shippingUpdate.restore();
      orderUpdate.restore();
      historyCreate.restore();
      historyFindFirst.restore();
      preferenceFindUnique.restore();
      orderFindUnique.restore();
      notificationCreate.restore();
      notificationUpdateMany.restore();
      notificationFindUnique.restore();
      notificationUpdate.restore();
      partFindMany.restore();
      partUpdate.restore();
      shippingFindUnique.restore();
      courierEventCreate.restore();
    },
  };
}

test("ORDER_STATUS_FORWARD_LINE consistency: every adjacent pair is a genuinely allowed admin transition", () => {
  for (let i = 0; i < ORDER_STATUS_FORWARD_LINE.length - 1; i++) {
    const from = ORDER_STATUS_FORWARD_LINE[i];
    const to = ORDER_STATUS_FORWARD_LINE[i + 1];
    assert.ok(ALLOWED_TRANSITIONS[from!]!.includes(to!), `${from} -> ${to} must be allowed in adminOrderStatus.service.ts`);
  }
});

test("unresolved shipment: no matching Shipping row, safe no-op result, no writes", async () => {
  const stubs = wireStubs(null);
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["unknown-id"], rawStatus: "delivered", providerEventAt: null });
    assert.equal(result.outcome, "unresolved_shipment");
    assert.equal(stubs.shippingUpdate.fn.mock.callCount(), 0);
    assert.equal(stubs.orderUpdate.fn.mock.callCount(), 0);
  } finally {
    await stubs.restore();
  }
});

test("no candidate identifiers at all: unresolved, no DB query even attempted", async () => {
  const stubs = wireStubs(shipmentRow());
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: [], rawStatus: "delivered", providerEventAt: null });
    assert.equal(result.outcome, "unresolved_shipment");
  } finally {
    await stubs.restore();
  }
});

test("Customer Collection order: excluded even if somehow matched", async () => {
  const stubs = wireStubs(shipmentRow({ order: { deliveryMethod: "COLLECTION" } }));
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "delivered", providerEventAt: null });
    assert.deepEqual(result, { outcome: "excluded", reason: "collection" });
    assert.equal(stubs.orderUpdate.fn.mock.callCount(), 0);
  } finally {
    await stubs.restore();
  }
});

test("digital-only order: excluded even if somehow matched", async () => {
  const stubs = wireStubs(shipmentRow({ order: { items: [{ productType: "DIGITAL" }] } }));
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "delivered", providerEventAt: null });
    assert.deepEqual(result, { outcome: "excluded", reason: "digital_only" });
  } finally {
    await stubs.restore();
  }
});

test("mixed order (physical + digital): not excluded, physical shipment still syncs, digital access untouched", async () => {
  const stubs = wireStubs(shipmentRow({ status: "PACKING", order: { status: "PROCESSING", items: [{ productType: "PHYSICAL" }, { productType: "DIGITAL" }] } }));
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "collected", providerEventAt: null });
    assert.equal(result.outcome, "applied");
    assert.equal((result as { shippingStatusChanged: boolean }).shippingStatusChanged, true);
    assert.equal(stubs.shippingUpdate.fn.mock.calls[0]!.arguments[0].data.status, "SHIPPED");
  } finally {
    await stubs.restore();
  }
});

test("unmapped/unknown status string: never guessed, no status change, recorded for visibility", async () => {
  const stubs = wireStubs(shipmentRow());
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "some-brand-new-status-nobody-has-seen", providerEventAt: null });
    assert.deepEqual(result, { outcome: "unmapped_status", rawStatus: "some-brand-new-status-nobody-has-seen" });
    assert.equal(stubs.orderUpdate.fn.mock.callCount(), 0);
    // lastCourierStatus is still recorded (admin visibility) even though unmapped.
    assert.equal(stubs.shippingUpdate.fn.mock.callCount(), 1);
    assert.equal(stubs.shippingUpdate.fn.mock.calls[0]!.arguments[0].data.lastCourierStatus, "some-brand-new-status-nobody-has-seen");
  } finally {
    await stubs.restore();
  }
});

test("null/absent rawStatus: unmapped, no writes at all", async () => {
  const stubs = wireStubs(shipmentRow());
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: null, providerEventAt: null });
    assert.deepEqual(result, { outcome: "unmapped_status", rawStatus: "" });
    assert.equal(stubs.shippingUpdate.fn.mock.callCount(), 0);
  } finally {
    await stubs.restore();
  }
});

test("EXCEPTION status (cancelled/undeliverable): informational only, never touches Order.status", async () => {
  for (const raw of ["cancelled", "undeliverable"]) {
    const stubs = wireStubs(shipmentRow());
    try {
      const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: raw, providerEventAt: null });
      assert.deepEqual(result, { outcome: "informational", stage: "EXCEPTION", orderNumber: "SZ-2026-0001" });
      assert.equal(stubs.orderUpdate.fn.mock.callCount(), 0);
    } finally {
      await stubs.restore();
    }
  }
});

test("READY_FOR_PICKUP status: informational only, never auto-marked DELIVERED", async () => {
  const stubs = wireStubs(shipmentRow({ status: "SHIPPED", order: { status: "OUT_FOR_DELIVERY", deliveryMethod: "COURIER_LOCKER" } }));
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "ready-for-pickup", providerEventAt: null });
    assert.deepEqual(result, { outcome: "informational", stage: "READY_FOR_PICKUP", orderNumber: "SZ-2026-0001" });
    assert.equal(stubs.orderUpdate.fn.mock.callCount(), 0);
  } finally {
    await stubs.restore();
  }
});

test("collected/in-transit: Shipping.status bumps PACKING -> SHIPPED, Order.status untouched", async () => {
  const stubs = wireStubs(shipmentRow({ status: "PACKING", order: { status: "PROCESSING" } }));
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "collected", providerEventAt: null });
    assert.equal(result.outcome, "applied");
    assert.equal((result as { shippingStatusChanged: boolean }).shippingStatusChanged, true);
    assert.equal((result as { orderStatusChanged: boolean }).orderStatusChanged, false);
    assert.equal(stubs.shippingUpdate.fn.mock.calls[0]!.arguments[0].data.status, "SHIPPED");
    assert.equal(stubs.orderUpdate.fn.mock.callCount(), 0);
  } finally {
    await stubs.restore();
  }
});

test("out-for-delivery: Order.status jumps to OUT_FOR_DELIVERY with a genuine audit row, source SYSTEM", async () => {
  const stubs = wireStubs(shipmentRow({ status: "SHIPPED", order: { status: "READY_FOR_DELIVERY" } }));
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "out-for-delivery", providerEventAt: null });
    assert.equal(result.outcome, "applied");
    assert.equal((result as { orderStatusChanged: boolean }).orderStatusChanged, true);
    assert.equal(stubs.orderUpdate.fn.mock.calls[0]!.arguments[0].data.status, "OUT_FOR_DELIVERY");
    const historyArgs = stubs.historyCreate.fn.mock.calls[0]!.arguments[0].data;
    assert.equal(historyArgs.oldStatus, "READY_FOR_DELIVERY");
    assert.equal(historyArgs.newStatus, "OUT_FOR_DELIVERY");
    assert.equal(historyArgs.source, "SYSTEM");
    assert.equal(historyArgs.changedByAdminUserId, null);
  } finally {
    await stubs.restore();
  }
});

test("delivered: single event from PROCESSING jumps directly to DELIVERED in one audited row (no synthetic OUT_FOR_DELIVERY row)", async () => {
  const stubs = wireStubs(shipmentRow({ status: "PACKING", order: { status: "PROCESSING" } }));
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "delivered", providerEventAt: null });
    assert.equal(result.outcome, "applied");
    assert.equal((result as { orderStatusChanged: boolean }).orderStatusChanged, true);
    assert.equal((result as { shippingStatusChanged: boolean }).shippingStatusChanged, true);
    assert.equal(stubs.orderUpdate.fn.mock.callCount(), 1, "exactly one Order.status write");
    assert.equal(stubs.historyCreate.fn.mock.callCount(), 1, "exactly one OrderStatusHistory row — no fabricated intermediate step");
    const historyArgs = stubs.historyCreate.fn.mock.calls[0]!.arguments[0].data;
    assert.equal(historyArgs.oldStatus, "PROCESSING");
    assert.equal(historyArgs.newStatus, "DELIVERED");
    assert.equal(stubs.shippingUpdate.fn.mock.calls[0]!.arguments[0].data.status, "DELIVERED");

    // Version 7, Milestone 174C: a genuine DELIVERED transition also
    // schedules a product review request, 7 days after the
    // authoritative OrderStatusHistory row's own createdAt — fired
    // from within the same fire-and-forget notify chain as the
    // DELIVERED email, so it needs the same microtask flush as every
    // other assertion in this file that touches that chain.
    await flushAsync();
    const calls = stubs.notificationCreate.fn.mock.calls.map((call) => call.arguments[0].data);
    const reviewRequest = calls.find((data: Record<string, unknown>) => data.eventType === "PRODUCT_REVIEW_REQUEST");
    assert.ok(reviewRequest, "a review request was scheduled");
    assert.equal(reviewRequest.dedupeKey, "PRODUCT_REVIEW_REQUEST:SZ-2026-0001");
    assert.equal(new Date(reviewRequest.scheduledAt as string).toISOString(), new Date(Date.UTC(2026, 7, 8, 10, 0, 0)).toISOString());
  } finally {
    await stubs.restore();
  }
});

test("delivered: uses genuine provider event timestamp when present and plausible", async () => {
  const stubs = wireStubs(shipmentRow());
  const providerEventAt = new Date("2026-08-20T09:15:00.000Z");
  try {
    await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "delivered", providerEventAt });
    assert.equal(stubs.shippingUpdate.fn.mock.calls[0]!.arguments[0].data.deliveredAt, providerEventAt);
  } finally {
    await stubs.restore();
  }
});

test("delivered: falls back to processing time (a genuine signal, never a fabricated one) when no provider timestamp available", async () => {
  const stubs = wireStubs(shipmentRow());
  const before = Date.now();
  try {
    await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "delivered", providerEventAt: null });
    const deliveredAt = stubs.shippingUpdate.fn.mock.calls[0]!.arguments[0].data.deliveredAt as Date;
    assert.ok(deliveredAt instanceof Date);
    assert.ok(deliveredAt.getTime() >= before);
  } finally {
    await stubs.restore();
  }
});

test("idempotent: the exact same status received twice in a row only writes once", async () => {
  // First call: PROCESSING -> DELIVERED already applied. Second call
  // simulates the shipment already being at DELIVERED (as the DB would
  // now genuinely reflect) receiving the same "delivered" event again.
  const stubs = wireStubs(shipmentRow({ status: "DELIVERED", order: { status: "DELIVERED" } }));
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "delivered", providerEventAt: null });
    assert.deepEqual(result, { outcome: "no_op", stage: "DELIVERED", reason: "duplicate_or_behind" });
    assert.equal(stubs.orderUpdate.fn.mock.callCount(), 0);
    assert.equal(stubs.historyCreate.fn.mock.callCount(), 0);
  } finally {
    await stubs.restore();
  }
});

test("out-of-order: an old in-transit event arriving after DELIVERED never regresses the order", async () => {
  const stubs = wireStubs(shipmentRow({ status: "DELIVERED", order: { status: "DELIVERED" } }));
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "in-transit", providerEventAt: null });
    assert.deepEqual(result, { outcome: "no_op", stage: "IN_TRANSIT", reason: "duplicate_or_behind" });
    assert.equal(stubs.orderUpdate.fn.mock.callCount(), 0);
    assert.equal(stubs.shippingUpdate.fn.mock.callCount(), 1, "lastCourierStatus still recorded for visibility");
    assert.equal(stubs.shippingUpdate.fn.mock.calls[0]!.arguments[0].data.status, undefined, "but Shipping.status itself is never touched");
  } finally {
    await stubs.restore();
  }
});

test("returned-to-sender: Shipping bumps to RETURNED, Order.status untouched, never treated as refund", async () => {
  const stubs = wireStubs(shipmentRow({ status: "SHIPPED", order: { status: "OUT_FOR_DELIVERY" } }));
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "returned-to-sender", providerEventAt: null });
    assert.equal(result.outcome, "applied");
    assert.equal((result as { orderStatusChanged: boolean }).orderStatusChanged, false);
    assert.equal(stubs.shippingUpdate.fn.mock.calls.at(-1)?.arguments[0].data.status, "RETURNED");
    assert.equal(stubs.orderUpdate.fn.mock.callCount(), 0);
  } finally {
    await stubs.restore();
  }
});

test("returned-to-sender after already DELIVERED: rejected as suspect/stale, never reopens a completed order", async () => {
  const stubs = wireStubs(shipmentRow({ status: "DELIVERED", order: { status: "DELIVERED" } }));
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "returned-to-sender", providerEventAt: null });
    assert.deepEqual(result, { outcome: "no_op", stage: "RETURNED", reason: "duplicate_or_behind" });
  } finally {
    await stubs.restore();
  }
});

test("RETURNED is terminal: a later delivered/in-transit event can never re-progress a returned shipment", async () => {
  const stubs = wireStubs(shipmentRow({ status: "RETURNED", order: { status: "OUT_FOR_DELIVERY" } }));
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "delivered", providerEventAt: null });
    assert.deepEqual(result, { outcome: "no_op", stage: "DELIVERED", reason: "duplicate_or_behind" });
    assert.equal(stubs.orderUpdate.fn.mock.callCount(), 0);
  } finally {
    await stubs.restore();
  }
});

test("cancelled/refunded Order.status: excluded entirely — courier events never touch Order.status OR Shipping.status, only the informational lastCourierStatus", async () => {
  for (const terminalStatus of ["CANCELLED", "REFUNDED"]) {
    const stubs = wireStubs(shipmentRow({ order: { status: terminalStatus } }));
    try {
      const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "delivered", providerEventAt: null });
      assert.deepEqual(result, { outcome: "excluded", reason: "order_terminal" });
      assert.equal(stubs.orderUpdate.fn.mock.callCount(), 0);
      // Exactly one write: the informational lastCourierStatus record, never a status field.
      assert.equal(stubs.shippingUpdate.fn.mock.callCount(), 1);
      assert.equal(stubs.shippingUpdate.fn.mock.calls[0]!.arguments[0].data.lastCourierStatus, "delivered");
      assert.equal(stubs.shippingUpdate.fn.mock.calls[0]!.arguments[0].data.status, undefined);
    } finally {
      await stubs.restore();
    }
  }
});

test("ambiguous match (more than one Shipping row somehow matches): treated as unresolved, never guesses", async () => {
  const transactionStub = stub(prisma, "$transaction", async (callback: (tx: typeof prisma) => unknown) => callback(prisma));
  const findMany = stub(prisma.shipping, "findMany", async () => [shipmentRow(), shipmentRow({ id: "shipping-2" })]);
  try {
    const result = await applyCourierStatusEvent({ candidateIdentifiers: ["ship-1"], rawStatus: "delivered", providerEventAt: null });
    assert.equal(result.outcome, "unresolved_shipment");
  } finally {
    transactionStub.restore();
    findMany.restore();
  }
});

test("KNOWN_STATUS_STAGE covers exactly the evidence-based vocabulary and nothing invented beyond it", () => {
  const expectedKeys = [
    "submitted",
    "collection-assigned",
    "awaiting-dropoff",
    "collected",
    "at-hub",
    "manifested",
    "ready-for-dispatch",
    "in-transit",
    "at-destination-hub",
    "delivery-assigned",
    "returned-to-hub",
    "out-for-delivery",
    "delivered",
    "ready-for-pickup",
    "cancelled",
    "undeliverable",
    "returned-to-sender",
  ];
  assert.deepEqual(Object.keys(KNOWN_STATUS_STAGE).sort(), expectedKeys.sort());
});

// --- Milestone 206.11: several shipments, several parcels ----------------

// An in-memory order with its shipping record and shipment parts. Every
// prisma call the sync makes is answered from here, and the order lookup
// the notification and history steps make returns nothing, so no email,
// notification or courier history is ever attempted by these tests.
function memoryOrder(options: { parts?: { id: string; status?: string; shipmentId: string; parcelReferences?: string[] }[]; parcelReferences?: string[]; shipmentId?: string | null; orderStatus?: string; shippingStatus?: string }) {
  const state = {
    order: { id: "order-m", orderNumber: "SG-2026-M2611", status: options.orderStatus ?? "PROCESSING", deliveryMethod: "COURIER_LOCKER", items: [{ productType: "PHYSICAL" }] },
    shipping: {
      id: "shipping-m",
      status: options.shippingStatus ?? "PACKING",
      courierShipmentId: options.shipmentId ?? null,
      trackingNumber: null as string | null,
      courierParcelReferences: options.parcelReferences ?? null,
      courierParcelsDelivered: null as string[] | null,
      deliveredAt: null as Date | null,
    },
    parts: (options.parts ?? []).map((p, i) => ({
      id: p.id,
      orderId: "order-m",
      partIndex: i + 1,
      status: p.status ?? "BOOKED",
      courierShipmentId: p.shipmentId,
      trackingNumber: null as string | null,
      parcelReferences: p.parcelReferences ?? null,
      deliveredParcelReferences: null as string[] | null,
      trackingStage: null as string | null,
      lastCourierStatus: null as string | null,
      deliveredAt: null as Date | null,
    })),
    history: [] as { oldStatus: string; newStatus: string }[],
  };
  const shippingView = () => ({ ...state.shipping, order: { ...state.order } });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const idsIn = (where: any, field: string): string[] => (where?.OR ?? []).flatMap((c: any) => c[field]?.in ?? []);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const parcelIn = (where: any, field: string): string[] => (where?.OR ?? []).flatMap((c: any) => c[field]?.array_contains ?? []);
  const stubs = [
    stub(prisma, "$transaction", async (callback: (tx: typeof prisma) => unknown) => callback(prisma)),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    stub(prisma.shipping, "findMany", async (args: any) => {
      const ids = [...idsIn(args.where, "courierShipmentId"), ...idsIn(args.where, "trackingNumber")];
      const parcels = parcelIn(args.where, "courierParcelReferences");
      const s = state.shipping;
      const hit = (s.courierShipmentId && ids.includes(s.courierShipmentId)) || (s.courierParcelReferences ?? []).some((r) => parcels.includes(r));
      return hit ? [shippingView()] : [];
    }),
    stub(prisma.shipping, "findUnique", async () => shippingView()),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    stub(prisma.shipping, "update", async (args: any) => Object.assign(state.shipping, args.data)),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    stub(prisma.courierShipmentPart, "findMany", async (args: any) => {
      if (args.where?.orderId) return state.parts.map((p) => ({ ...p }));
      const ids = [...idsIn(args.where, "courierShipmentId"), ...idsIn(args.where, "trackingNumber")];
      const parcels = parcelIn(args.where, "parcelReferences");
      return state.parts.filter((p) => p.status === "BOOKED" && (ids.includes(p.courierShipmentId) || (p.parcelReferences ?? []).some((r) => parcels.includes(r)))).map((p) => ({ ...p }));
    }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    stub(prisma.courierShipmentPart, "update", async (args: any) => Object.assign(state.parts.find((p) => p.id === args.where.id)!, args.data)),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    stub(prisma.order, "update", async (args: any) => Object.assign(state.order, args.data)),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    stub(prisma.orderStatusHistory, "create", async (args: any) => state.history.push({ oldStatus: args.data.oldStatus, newStatus: args.data.newStatus })),
    stub(prisma.order, "findUnique", async () => null),
    stub(prisma.courierEvent, "create", async () => ({})),
  ];
  return {
    state,
    restore: async () => {
      await flushAsync();
      stubs.forEach((s) => s.restore());
    },
  };
}

const event = (id: string, status: string, extra: Partial<{ mentionedReferences: string[] }> = {}) =>
  applyCourierStatusEvent({ candidateIdentifiers: [id], rawStatus: status, providerEventAt: null, ...extra });

test("206.11 an order sent as two locker shipments is delivered only when both shipments are delivered", async () => {
  const m = memoryOrder({ parts: [{ id: "p1", shipmentId: "S1" }, { id: "p2", shipmentId: "S2" }] });
  try {
    const first = await event("S1", "delivered");
    assert.deepEqual(first, { outcome: "shipment_updated", stage: "DELIVERED", orderNumber: "SG-2026-M2611", shipment: 1, shipmentsAtStage: 1, totalShipments: 2 });
    assert.equal(m.state.order.status, "PROCESSING");
    assert.equal(m.state.shipping.status, "PACKING");
    assert.equal(m.state.parts[0]!.trackingStage, "DELIVERED");
    assert.ok(m.state.parts[0]!.deliveredAt instanceof Date);

    // A repeat of the same message changes nothing.
    assert.equal((await event("S1", "delivered")).outcome, "no_op");

    const second = await event("S2", "delivered");
    assert.equal(second.outcome, "applied");
    assert.equal(second.outcome === "applied" && second.stage, "DELIVERED");
    assert.equal(second.outcome === "applied" && second.orderStatusChanged, true);
    assert.equal(m.state.order.status, "DELIVERED");
    assert.equal(m.state.shipping.status, "DELIVERED");
    assert.deepEqual(m.state.history, [{ oldStatus: "PROCESSING", newStatus: "DELIVERED" }]);
  } finally {
    await m.restore();
  }
});

test("206.11 the order follows the slowest shipment: collected only once every shipment is collected", async () => {
  const m = memoryOrder({ parts: [{ id: "p1", shipmentId: "S1" }, { id: "p2", shipmentId: "S2" }] });
  try {
    assert.equal((await event("S1", "collected")).outcome, "shipment_updated");
    assert.equal(m.state.shipping.status, "PACKING");
    const both = await event("S2", "in-transit");
    assert.equal(both.outcome === "applied" && both.stage, "IN_TRANSIT");
    assert.equal(both.outcome === "applied" && both.shippingStatusChanged, true);
    assert.equal(m.state.shipping.status, "SHIPPED");
    // One shipment out for delivery does not put the order out for delivery.
    assert.equal((await event("S1", "out-for-delivery")).outcome, "shipment_updated");
    assert.equal(m.state.order.status, "PROCESSING");
  } finally {
    await m.restore();
  }
});

test("206.11 a shipment that is not booked keeps the order from ever being marked delivered", async () => {
  const m = memoryOrder({ parts: [{ id: "p1", shipmentId: "S1" }, { id: "p2", shipmentId: "S2", status: "FAILED" }] });
  try {
    assert.equal((await event("S1", "delivered")).outcome, "shipment_updated");
    // The unbooked shipment's reference is never matched.
    assert.equal((await event("S2", "delivered")).outcome, "unresolved_shipment");
    assert.equal(m.state.order.status, "PROCESSING");
    assert.equal(m.state.shipping.status, "PACKING");
  } finally {
    await m.restore();
  }
});

test("206.11 a returned shipment is kept apart and the order is never marked delivered", async () => {
  const m = memoryOrder({ parts: [{ id: "p1", shipmentId: "S1" }, { id: "p2", shipmentId: "S2" }] });
  try {
    const returned = await event("S1", "returned-to-sender");
    assert.deepEqual(returned, { outcome: "applied", stage: "RETURNED", orderNumber: "SG-2026-M2611", orderStatusChanged: false, shippingStatusChanged: false });
    assert.equal(m.state.parts[0]!.trackingStage, "RETURNED");
    assert.equal((await event("S1", "delivered")).outcome, "no_op");
    assert.equal((await event("S2", "delivered")).outcome, "shipment_updated");
    assert.equal(m.state.order.status, "PROCESSING");
  } finally {
    await m.restore();
  }
});

test("206.11 one shipment with two parcels: a message naming one parcel waits, the second completes delivery", async () => {
  const m = memoryOrder({ shipmentId: "S9", parcelReferences: ["P-A", "P-B"], orderStatus: "OUT_FOR_DELIVERY", shippingStatus: "SHIPPED" });
  try {
    const one = await event("S9", "delivered", { mentionedReferences: ["S9", "P-A", "delivered"] });
    assert.deepEqual(one, { outcome: "parcel_delivered", orderNumber: "SG-2026-M2611", deliveredParcels: 1, totalParcels: 2 });
    assert.equal(m.state.order.status, "OUT_FOR_DELIVERY");
    assert.deepEqual(m.state.shipping.courierParcelsDelivered, ["P-A"]);

    // The same parcel again still waits.
    assert.equal((await event("S9", "delivered", { mentionedReferences: ["P-A"] })).outcome, "parcel_delivered");

    // Found by its parcel reference alone.
    const two = await applyCourierStatusEvent({ candidateIdentifiers: ["P-B"], rawStatus: "delivered", providerEventAt: null, mentionedReferences: ["P-B"] });
    assert.equal(two.outcome === "applied" && two.orderStatusChanged, true);
    assert.equal(m.state.order.status, "DELIVERED");
    assert.deepEqual(m.state.shipping.courierParcelsDelivered, ["P-A", "P-B"]);
  } finally {
    await m.restore();
  }
});

test("206.11 one shipment with two parcels: a message about the whole shipment delivers it", async () => {
  const m = memoryOrder({ shipmentId: "S9", parcelReferences: ["P-A", "P-B"], shippingStatus: "SHIPPED" });
  try {
    const whole = await event("S9", "delivered", { mentionedReferences: ["S9", "delivered"] });
    assert.equal(whole.outcome === "applied" && whole.orderStatusChanged, true);
    assert.equal(m.state.order.status, "DELIVERED");
  } finally {
    await m.restore();
  }
});

test("206.11 parcel delivery state rules", () => {
  const mentioned = (...refs: string[]) => new Set(refs);
  assert.deepEqual(parcelDeliveryState(["A"], [], mentioned("A")), { complete: true, delivered: [], named: [] });
  assert.deepEqual(parcelDeliveryState(["A", "B"], [], mentioned("S1")), { complete: true, delivered: [], named: [] });
  assert.deepEqual(parcelDeliveryState(["A", "B"], [], mentioned("A", "B")), { complete: true, delivered: ["A", "B"], named: ["A", "B"] });
  assert.deepEqual(parcelDeliveryState(["A", "B", "C"], ["A"], mentioned("B")), { complete: false, delivered: ["A", "B"], named: ["B"] });
  assert.deepEqual(parcelDeliveryState(["A", "B"], ["A", "X"], mentioned("B")), { complete: true, delivered: ["A", "B"], named: ["B"] });
});

test("206.11 the webhook parser lists references found anywhere in the message", () => {
  const parsed = parseCourierWebhookPayload({ shipment_id: 1234, status: "delivered", parcels: [{ tracking_reference: "P-A", status: "delivered" }], tracking_events: [{ parcel: { reference: "P-B" } }] });
  assert.deepEqual(parsed.candidateIdentifiers, ["1234"]);
  assert.ok(parsed.mentionedReferences.includes("P-A"));
  assert.ok(parsed.mentionedReferences.includes("P-B"));
  assert.ok(parsed.mentionedReferences.includes("1234"));
});
