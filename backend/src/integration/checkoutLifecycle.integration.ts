// Milestone 207: checkout lifecycle integration tests against an ISOLATED,
// local PostgreSQL database. Never part of `npm test` (the file name does
// not end in .test.ts). Run with, for example:
//
//   DATABASE_URL=postgresql://postgres@127.0.0.1:55433/seasonedz_m207_test \
//   DIRECT_URL=postgresql://postgres@127.0.0.1:55433/seasonedz_m207_test \
//   npx tsx --test src/integration/checkoutLifecycle.integration.ts
//
// localDbOnly.ts (imported first) refuses to run against anything but a
// local database and switches email, courier and PayFast to safe values.
import "./localDbOnly.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { Request } from "express";
import { CheckoutState, OrderStatus, PaymentAttemptStatus, PaymentExceptionStatus, PaymentStatus, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { validateOrderRequest } from "../validators/order.validator.js";
import { createOrder, OrderError } from "../services/order.service.js";
import { initiatePayfastPayment, processPayfastNotification, PaymentError } from "../services/payfast.service.js";
import { generatePayfastSignature } from "../utils/payfastSignature.js";
import * as lifecycle from "../services/checkoutLifecycle.service.js";
import { updateOrderStatus } from "../services/adminOrderStatus.service.js";
import { getOrdersForCustomer } from "../services/customerOrder.service.js";
import { isPaidForFulfilment } from "../services/courierGuy.service.js";
import { listOrdersForAdmin, getDashboardOverview } from "../services/adminDashboard.service.js";
import { LOCAL_NOT_SENT_REASON } from "../services/notificationEngine.service.js";

const RUN = randomBytes(3).toString("hex");
let seq = 0;
const uid = (prefix: string) => `${prefix}-${RUN}-${++seq}`;
const fakeReq = {} as Request;
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

after(async () => {
  await settle();
  await prisma.$disconnect();
});

// --- fixtures ------------------------------------------------------------------

let categoryId = "";
async function category(): Promise<string> {
  if (categoryId) return categoryId;
  const row = await prisma.category.create({ data: { name: `Itest ${RUN}`, slug: `itest-${RUN}` } });
  categoryId = row.id;
  return categoryId;
}

async function product(stock: number, price = "100.00") {
  const slug = uid("prod");
  return prisma.product.create({ data: { name: `Itest ${slug}`, slug, price: new Prisma.Decimal(price), stockQuantity: stock, categoryId: await category(), status: "ACTIVE" } as Prisma.ProductUncheckedCreateInput });
}

async function coupon(maxTotalUses: number | null, discountType: "PERCENTAGE" | "FIXED_AMOUNT" = "PERCENTAGE", value = "10") {
  return prisma.coupon.create({ data: { code: uid("CPN").toUpperCase(), discountType, discountValue: new Prisma.Decimal(value), maxTotalUses } });
}

async function setSettings(data: Partial<{ provisionalCheckoutEnabled: boolean; provisionalCheckoutActivatedAt: Date | null; reservationMinutes: number; payfastLookupVerifiedAt: Date | null; bankTransferRemindersEnabled: boolean; bankTransferRemindersEnabledAt: Date | null; bankTransferReminderDays: number }>) {
  await prisma.checkoutSettings.upsert({ where: { id: "default" }, create: { id: "default", ...data }, update: data });
}

function orderInput(slug: string, quantity: number, opts: { email?: string; method?: "PAYFAST" | "BANK_TRANSFER"; couponCode?: string } = {}) {
  const result = validateOrderRequest({
    customer: { firstName: "Itest", lastName: "Customer", email: opts.email ?? `${uid("buyer")}@example.invalid`, phone: "0820000000" },
    deliveryMethod: "COLLECTION",
    collectionCity: "Pretoria",
    paymentMethod: opts.method ?? "PAYFAST",
    items: [{ productSlug: slug, quantity }],
    ...(opts.couponCode ? { couponCode: opts.couponCode } : {}),
  });
  assert.ok(result.isValid && result.value, JSON.stringify(result.errors));
  return result.value!;
}

function itn(mPaymentId: string, amount: string, status: "COMPLETE" | "FAILED" | "CANCELLED", pfPaymentId: string) {
  const fields: Record<string, string> = {
    m_payment_id: mPaymentId,
    pf_payment_id: pfPaymentId,
    payment_status: status,
    item_name: "Itest",
    amount_gross: amount,
    amount_fee: "-2.30",
    amount_net: (Number(amount) - 2.3).toFixed(2),
    merchant_id: "10000100",
  };
  return { ...fields, signature: generatePayfastSignature(fields, process.env.PAYFAST_PASSPHRASE) };
}

async function stockOf(productId: string) {
  return (await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { stockQuantity: true } })).stockQuantity;
}

async function orderRow(orderNumber: string) {
  return prisma.order.findUniqueOrThrow({ where: { orderNumber }, include: { payment: true, paymentAttempts: { orderBy: { sequence: "asc" } }, paymentExceptions: true, checkoutEvents: true, couponRedemption: true } });
}

async function provisionalOrder(stock = 5, quantity = 1, opts: { email?: string; couponCode?: string } = {}) {
  const p = await product(stock);
  const order = await createOrder(orderInput(p.slug, quantity, opts));
  assert.ok(order.provisionalCheckout, "expected a provisional checkout");
  return { p, order, token: order.provisionalCheckout!.token };
}

// --- tests ---------------------------------------------------------------------

test("setup: provisional checkout on, lookup not verified", async () => {
  await setSettings({ provisionalCheckoutEnabled: true, reservationMinutes: 60, payfastLookupVerifiedAt: null, bankTransferRemindersEnabled: false, bankTransferRemindersEnabledAt: null });
  const s = await lifecycle.getCheckoutSettings();
  assert.equal(s.provisionalCheckoutEnabled, true);
});

test("success: provisional order reserves stock, initiation needs the token, ITN COMPLETE confirms exactly once", async () => {
  const { p, order, token } = await provisionalOrder(5, 2);
  assert.equal(await stockOf(p.id), 3);
  let row = await orderRow(order.orderNumber);
  assert.equal(row.checkoutState, CheckoutState.AWAITING_PAYMENT);
  assert.ok(row.reservationExpiresAt && row.reservationExpiresAt > new Date());
  assert.notEqual(row.checkoutTokenHash, token, "only the hash is stored");
  assert.ok(row.checkoutEvents.some((e) => e.type === "CREATED"));

  await assert.rejects(initiatePayfastPayment(order.orderNumber, "checkout"), (e: unknown) => e instanceof PaymentError && e.statusCode === 404);
  await assert.rejects(initiatePayfastPayment(order.orderNumber, "checkout", "wrong-token-wrong-token-wrong"), (e: unknown) => e instanceof PaymentError && e.statusCode === 404);

  const init = await initiatePayfastPayment(order.orderNumber, "checkout", token);
  assert.equal(init.fields.m_payment_id, `${order.orderNumber}-A1`);
  assert.equal(init.fields.amount, "200.00");

  // A second initiation while attempt 1 is unconfirmed is refused.
  await assert.rejects(initiatePayfastPayment(order.orderNumber, "checkout", token), (e: unknown) => e instanceof PaymentError && e.statusCode === 409);

  // Two identical COMPLETE ITNs at once: exactly one promotion.
  const body = itn(`${order.orderNumber}-A1`, "200.00", "COMPLETE", uid("pf"));
  const results = await Promise.all([processPayfastNotification(body, fakeReq), processPayfastNotification(body, fakeReq)]);
  assert.equal(results.filter((r) => r.message === "Payment verified and marked as PAID.").length, 1);
  await settle();

  row = await orderRow(order.orderNumber);
  assert.equal(row.checkoutState, CheckoutState.CONFIRMED);
  assert.equal(row.paymentStatus, PaymentStatus.PAID);
  assert.equal(row.status, OrderStatus.CONFIRMED);
  assert.equal(row.payment?.status, PaymentStatus.PAID);
  assert.equal(row.paymentAttempts[0]?.status, PaymentAttemptStatus.COMPLETE);
  assert.equal(row.checkoutEvents.filter((e) => e.type === "CONFIRMED").length, 1);
  assert.equal(await stockOf(p.id), 3, "stock is not touched again on payment");

  // Fulfilment prepared exactly once (collection: no courier booking).
  const verified = await prisma.courierEvent.count({ where: { orderId: row.id, type: "PAYMENT_VERIFIED" } });
  assert.equal(verified, 1);
  const booked = await prisma.courierEvent.count({ where: { orderId: row.id, type: "BOOKED" } });
  assert.equal(booked, 0);

  // Every notification this local process created is stored as not sent.
  const notes = await prisma.notification.findMany({ where: { orderNumber: order.orderNumber } });
  assert.ok(notes.length >= 1);
  assert.ok(notes.every((n) => n.status === "CANCELLED" && n.lastError === LOCAL_NOT_SENT_REASON));
  assert.ok(notes.some((n) => n.eventType === "ADMIN_NEW_ORDER"), "store is told at confirmation, not creation");
  assert.ok(!notes.some((n) => n.eventType === "ORDER_PLACED"));

  // Status for the customer: paid, with purchased items for the cart.
  const status = await lifecycle.getCheckoutStatus(order.orderNumber, token);
  assert.equal(status.paymentStatus, "PAID");
  assert.deepEqual(status.purchasedItems.map((i) => [i.productSlug, i.quantity]), [[p.slug, 2]]);
  await assert.rejects(lifecycle.getCheckoutStatus(order.orderNumber, "x".repeat(40)), (e: unknown) => e instanceof lifecycle.CheckoutLifecycleError && e.statusCode === 404);
});

test("duplicate ITN vs a genuinely separate second payment", async () => {
  const { order, token } = await provisionalOrder();
  await initiatePayfastPayment(order.orderNumber, "checkout", token);
  const pf1 = uid("pf");
  await processPayfastNotification(itn(`${order.orderNumber}-A1`, "100.00", "COMPLETE", pf1), fakeReq);
  const dup = await processPayfastNotification(itn(`${order.orderNumber}-A1`, "100.00", "COMPLETE", pf1), fakeReq);
  assert.match(dup.message, /duplicate/i);
  let row = await orderRow(order.orderNumber);
  assert.equal(row.paymentExceptions.length, 0);

  const separate = await processPayfastNotification(itn(`${order.orderNumber}-A1`, "100.00", "COMPLETE", uid("pf")), fakeReq);
  assert.match(separate.message, /separate payment/i);
  row = await orderRow(order.orderNumber);
  assert.equal(row.paymentExceptions.length, 1);
  assert.equal(row.paymentExceptions[0]?.type, "SEPARATE_DUPLICATE_PAYMENT");
  assert.equal(row.paymentStatus, PaymentStatus.PAID);
});

test("closed tab or success return settles nothing; FAILED ITN settles the attempt; try again releases exactly once", async () => {
  const { p, order, token } = await provisionalOrder(3, 1);
  await initiatePayfastPayment(order.orderNumber, "checkout", token);
  // Customer closed the tab, or came back through the success link: still uncertain.
  let status = await lifecycle.getCheckoutStatus(order.orderNumber, token);
  assert.equal(status.canStartNewPayment, false);
  assert.equal(status.message, lifecycle.UNCONFIRMED_PAYMENT_MESSAGE);
  status = await lifecycle.getCheckoutStatus(order.orderNumber, token, "success");
  assert.equal(status.canStartNewPayment, false);
  assert.equal(status.latestAttempt?.status, "INITIATED");
  // A cancel return after a success return does not end the attempt either.
  status = await lifecycle.getCheckoutStatus(order.orderNumber, token, "cancel");
  assert.equal(status.canStartNewPayment, false);
  assert.equal(status.latestAttempt?.status, "INITIATED");
  await assert.rejects(lifecycle.releaseForNewCheckout(order.orderNumber, token), (e: unknown) => e instanceof lifecycle.CheckoutLifecycleError && e.statusCode === 409);
  // A new checkout by the same customer is refused while uncertain.
  const email = (await orderRow(order.orderNumber)).customerEmail;
  await assert.rejects(createOrder(orderInput(p.slug, 1, { email })), (e: unknown) => e instanceof OrderError && e.statusCode === 409);

  await processPayfastNotification(itn(`${order.orderNumber}-A1`, "100.00", "CANCELLED", uid("pf")), fakeReq);
  status = await lifecycle.getCheckoutStatus(order.orderNumber, token);
  assert.equal(status.canStartNewPayment, true);
  assert.equal(await stockOf(p.id), 2);

  const [a, b] = await Promise.all([lifecycle.releaseForNewCheckout(order.orderNumber, token), lifecycle.releaseForNewCheckout(order.orderNumber, token).catch(() => ({ released: false }))]);
  assert.equal([a, b].filter((r) => r.released).length, 1, "released exactly once");
  assert.equal(await stockOf(p.id), 3, "stock returned once");
  const row = await orderRow(order.orderNumber);
  assert.equal(row.checkoutState, CheckoutState.EXPIRED);
  assert.ok(row.checkoutEvents.some((e) => e.type === "SUPERSEDED"));
});

test("cancel return is not proof: no new charge until reconciled; expiry never unlocks it; late payments are never lost", async () => {
  // 1. Cancel return records only. Retry and a new checkout (same email) are refused.
  const email = `${uid("cancel")}@example.invalid`;
  const first = await provisionalOrder(5, 2, { email });
  const p = first.p;
  await initiatePayfastPayment(first.order.orderNumber, "checkout", first.token);
  let status = await lifecycle.getCheckoutStatus(first.order.orderNumber, first.token, "cancel");
  assert.equal(status.canStartNewPayment, false);
  assert.equal(status.latestAttempt?.status, "INITIATED");
  assert.equal(status.message, lifecycle.UNCONFIRMED_PAYMENT_MESSAGE);
  let row = await orderRow(first.order.orderNumber);
  assert.ok(row.paymentAttempts[0]?.cancelReturnedAt, "the cancel return is recorded for Admin");
  assert.ok(row.checkoutEvents.some((e) => e.type === "RETURNED_CANCEL"));
  await assert.rejects(lifecycle.releaseForNewCheckout(first.order.orderNumber, first.token), (e: unknown) => e instanceof lifecycle.CheckoutLifecycleError && e.statusCode === 409);
  await assert.rejects(createOrder(orderInput(p.slug, 1, { email })), (e: unknown) => e instanceof OrderError && e.statusCode === 409);
  await assert.rejects(initiatePayfastPayment(first.order.orderNumber, "checkout", first.token), (e: unknown) => e instanceof PaymentError && e.statusCode === 409);

  // 2. The payment had in fact gone through: the ITN still confirms the order. No second charge was possible.
  const late = await processPayfastNotification(itn(`${first.order.orderNumber}-A1`, "200.00", "COMPLETE", uid("pf")), fakeReq);
  assert.equal(late.message, "Payment verified and marked as PAID.");
  row = await orderRow(first.order.orderNumber);
  assert.equal(row.checkoutState, CheckoutState.CONFIRMED);
  assert.equal(await prisma.paymentAttempt.count({ where: { orderId: row.id } }), 1, "only one PayFast attempt ever existed");
  await settle();

  // 3. Admin "Confirm not paid" (after checking PayFast) is a safe reconciliation: retry then works.
  const second = await provisionalOrder(5, 1);
  await initiatePayfastPayment(second.order.orderNumber, "checkout", second.token);
  await lifecycle.getCheckoutStatus(second.order.orderNumber, second.token, "cancel");
  await lifecycle.confirmAttemptNotPaid(`${second.order.orderNumber}-A1`, "admin@example.invalid", "PayFast dashboard shows no payment.");
  status = await lifecycle.getCheckoutStatus(second.order.orderNumber, second.token);
  assert.equal(status.canStartNewPayment, true);
  const released = await lifecycle.releaseForNewCheckout(second.order.orderNumber, second.token);
  assert.equal(released.released, true);

  // 4. Reservation expiry alone never unlocks a new charge.
  const thirdEmail = `${uid("expired")}@example.invalid`;
  const third = await provisionalOrder(5, 1, { email: thirdEmail });
  await initiatePayfastPayment(third.order.orderNumber, "checkout", third.token);
  await prisma.order.update({ where: { orderNumber: third.order.orderNumber }, data: { reservationExpiresAt: new Date(Date.now() - 25 * 60 * 60_000) } });
  await prisma.paymentAttempt.updateMany({ where: { reference: `${third.order.orderNumber}-A1` }, data: { initiatedAt: new Date(Date.now() - 26 * 60 * 60_000) } });
  await lifecycle.runExpirySweep();
  row = await orderRow(third.order.orderNumber);
  assert.equal(row.checkoutState, CheckoutState.EXPIRED, "the stock hold ends");
  assert.equal(row.paymentAttempts[0]?.status, PaymentAttemptStatus.INITIATED, "but the attempt is still unconfirmed");
  status = await lifecycle.getCheckoutStatus(third.order.orderNumber, third.token);
  assert.equal(status.canStartNewPayment, false);
  await assert.rejects(lifecycle.releaseForNewCheckout(third.order.orderNumber, third.token), (e: unknown) => e instanceof lifecycle.CheckoutLifecycleError && e.statusCode === 409);
  await assert.rejects(createOrder(orderInput(third.p.slug, 1, { email: thirdEmail })), (e: unknown) => e instanceof OrderError && e.statusCode === 409);
  // Switching to bank transfer is refused too: it could mean paying twice.
  await assert.rejects(createOrder(orderInput(third.p.slug, 1, { email: thirdEmail.toUpperCase(), method: "BANK_TRANSFER" })), (e: unknown) => e instanceof OrderError && e.statusCode === 409 && /still waiting to hear about/.test(e.message));
  // A payment that still arrives is held for review, never rejected.
  const held = await processPayfastNotification(itn(`${third.order.orderNumber}-A1`, "100.00", "COMPLETE", uid("pf")), fakeReq);
  assert.match(held.message, /late payment recorded/i);
  assert.equal((await orderRow(third.order.orderNumber)).paymentExceptions[0]?.type, "PAID_AFTER_EXPIRY");
  // While that payment is under review, no new paid order either; once the store accepts it, the customer can buy again.
  await assert.rejects(createOrder(orderInput(third.p.slug, 1, { email: thirdEmail })), (e: unknown) => e instanceof OrderError && e.statusCode === 409 && /our team is checking/.test(e.message));
  const exceptionId = (await orderRow(third.order.orderNumber)).paymentExceptions[0]!.id;
  await lifecycle.acceptPaymentException(exceptionId, "admin@example.invalid", "Paid in the PayFast dashboard.");
  assert.equal((await orderRow(third.order.orderNumber)).checkoutState, CheckoutState.CONFIRMED);
  await settle();
  const fourth = await provisionalOrder(5, 1, { email: thirdEmail });
  assert.ok(fourth.order.provisionalCheckout);
});

test("no second paid order by any payment method while a PayFast payment is unresolved", async () => {
  const email = `${uid("anymethod")}@example.invalid`;
  const { p, order, token } = await provisionalOrder(10, 1, { email });
  await initiatePayfastPayment(order.orderNumber, "checkout", token);
  const before = await stockOf(p.id);

  // Unanswered attempt: bank transfer and PayFast are both refused; no order, no stock taken.
  for (const method of ["BANK_TRANSFER", "PAYFAST"] as const) {
    await assert.rejects(createOrder(orderInput(p.slug, 1, { email, method })), (e: unknown) => e instanceof OrderError && e.statusCode === 409, method);
  }
  assert.equal(await stockOf(p.id), before);
  assert.equal(await prisma.order.count({ where: { customerEmail: email } }), 1);

  // Nothing to pay (100% coupon): allowed, nobody can pay twice.
  const free = await coupon(null, "PERCENTAGE", "100");
  const zero = await createOrder(orderInput(p.slug, 1, { email, method: "BANK_TRANSFER", couponCode: free.code }));
  assert.equal((await orderRow(zero.orderNumber)).paymentStatus, PaymentStatus.PAID);

  // Another customer is unaffected.
  const other = await createOrder(orderInput(p.slug, 1, { method: "BANK_TRANSFER" }));
  assert.ok(other.orderNumber);

  // After the store confirms the attempt was not paid, bank transfer works.
  await lifecycle.confirmAttemptNotPaid(`${order.orderNumber}-A1`, "admin@example.invalid", "PayFast dashboard shows no payment.");
  const bank = await createOrder(orderInput(p.slug, 1, { email, method: "BANK_TRANSFER" }));
  assert.equal(bank.provisionalCheckout ?? null, null);

  // A payment held for review (paid after its checkout ended) also blocks a new paid order.
  const heldEmail = `${uid("held")}@example.invalid`;
  const held = await provisionalOrder(10, 1, { email: heldEmail });
  await initiatePayfastPayment(held.order.orderNumber, "checkout", held.token);
  await lifecycle.expireProvisionalOrder((await orderRow(held.order.orderNumber)).id, "test: reservation ended", "EXPIRED");
  await processPayfastNotification(itn(`${held.order.orderNumber}-A1`, "100.00", "COMPLETE", uid("pf")), fakeReq);
  assert.equal((await orderRow(held.order.orderNumber)).checkoutState, CheckoutState.PAYMENT_EXCEPTION);
  await assert.rejects(createOrder(orderInput(held.p.slug, 1, { email: heldEmail, method: "BANK_TRANSFER" })), (e: unknown) => e instanceof OrderError && e.statusCode === 409 && /our team is checking/.test(e.message));
});

test("a new checkout supersedes the customer's earlier provisional order that never reached PayFast", async () => {
  const email = `${uid("same")}@example.invalid`;
  const p = await product(5);
  const first = await createOrder(orderInput(p.slug, 2, { email }));
  assert.equal(await stockOf(p.id), 3);
  const second = await createOrder(orderInput(p.slug, 1, { email }));
  assert.equal(await stockOf(p.id), 4, "first order's 2 returned, second's 1 reserved");
  assert.equal((await orderRow(first.orderNumber)).checkoutState, CheckoutState.EXPIRED);
  assert.equal((await orderRow(second.orderNumber)).checkoutState, CheckoutState.AWAITING_PAYMENT);
});

test("abandonment: expiry releases stock and the coupon exactly once; concurrent sweeps do not double-release", async () => {
  const c = await coupon(1);
  const { p, order } = await provisionalOrder(4, 2, { couponCode: c.code });
  assert.equal(await stockOf(p.id), 2);
  assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id: c.id } })).timesRedeemed, 1);

  await prisma.order.update({ where: { orderNumber: order.orderNumber }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
  await Promise.all([lifecycle.runExpirySweep(), lifecycle.runExpirySweep(), lifecycle.expireProvisionalOrder((await orderRow(order.orderNumber)).id, "parallel", "EXPIRED")]);

  const row = await orderRow(order.orderNumber);
  assert.equal(row.checkoutState, CheckoutState.EXPIRED);
  assert.ok(row.reservationReleasedAt);
  assert.equal(await stockOf(p.id), 4, "restored exactly once");
  assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id: c.id } })).timesRedeemed, 0);
  assert.equal(row.couponRedemption, null);
  assert.ok(row.releasedCouponSnapshot);
  assert.equal(row.checkoutEvents.filter((e) => e.type === "RESERVATION_RELEASED").length, 1);
  // Not a purchase and not a confirmed order.
  const confirmed = await listOrdersForAdmin({ page: 1, limit: 100, checkoutView: "confirmed" });
  assert.ok(!confirmed.orders.some((o) => o.orderNumber === order.orderNumber));
  const abandoned = await listOrdersForAdmin({ page: 1, limit: 100, checkoutView: "abandoned" });
  assert.ok(abandoned.orders.some((o) => o.orderNumber === order.orderNumber));
});

test("an unconfirmed attempt holds the reservation past expiry until the grace period; a lookup can settle it", async () => {
  const { p, order, token } = await provisionalOrder(3, 1);
  await initiatePayfastPayment(order.orderNumber, "checkout", token);
  await prisma.order.update({ where: { orderNumber: order.orderNumber }, data: { reservationExpiresAt: new Date(Date.now() - 60_000) } });
  await prisma.paymentAttempt.updateMany({ where: { reference: `${order.orderNumber}-A1` }, data: { initiatedAt: new Date(Date.now() - 11 * 60_000) } });

  // Lookup not verified: keep holding.
  let sweep = await lifecycle.runExpirySweep();
  assert.ok(sweep.waitingForLookup >= 1);
  assert.equal((await orderRow(order.orderNumber)).checkoutState, CheckoutState.AWAITING_PAYMENT);

  // Lookup verified and PayFast has no such payment: confirmed not paid, then expired.
  await setSettings({ payfastLookupVerifiedAt: new Date() });
  sweep = await lifecycle.runExpirySweep(new Date(), async () => ({ kind: "not_found" }));
  const row = await orderRow(order.orderNumber);
  assert.equal(row.paymentAttempts[0]?.status, PaymentAttemptStatus.NOT_PAID_CONFIRMED);
  assert.equal(row.paymentAttempts[0]?.resolvedBy, "PAYFAST_LOOKUP");
  assert.equal(row.checkoutState, CheckoutState.EXPIRED);
  assert.equal(await stockOf(p.id), 3);
  await setSettings({ payfastLookupVerifiedAt: null });
});

test("10-minute reconciliation period: an attempt cannot be called unpaid, nor paid again, until it has passed", async () => {
  const email = `${uid("tenmin")}@example.invalid`;
  const { order, token } = await provisionalOrder(3, 1, { email });
  await initiatePayfastPayment(order.orderNumber, "checkout", token);
  const stored = await orderRow(order.orderNumber);
  const attempt = stored.paymentAttempts[0]!;
  const ref = { id: stored.id, orderNumber: stored.orderNumber };
  await setSettings({ payfastLookupVerifiedAt: new Date() });
  let asked = 0;
  const notFound = async () => {
    asked += 1;
    return { kind: "not_found" as const };
  };

  // 9 minutes after leaving for PayFast: PayFast is not even asked, the
  // attempt stays uncertain, and neither a retry nor a new checkout is allowed.
  const at9 = new Date(attempt.initiatedAt.getTime() + 9 * 60_000);
  assert.deepEqual(await lifecycle.settleUncertainAttempt(ref, attempt, { now: at9, lookup: notFound, force: true }), { outcome: "skipped" });
  assert.equal(asked, 0);
  assert.equal((await orderRow(order.orderNumber)).paymentAttempts[0]?.status, PaymentAttemptStatus.INITIATED);
  assert.equal((await lifecycle.getCheckoutStatus(order.orderNumber, token)).canStartNewPayment, false);
  await assert.rejects(initiatePayfastPayment(order.orderNumber, "checkout", token), (e: unknown) => e instanceof PaymentError && e.statusCode === 409);
  const q = await product(3);
  await assert.rejects(createOrder(orderInput(q.slug, 1, { email })), (e: unknown) => e instanceof OrderError && e.statusCode === 409);

  // After 10 minutes a lookup that finds no payment may settle it.
  const at11 = new Date(attempt.initiatedAt.getTime() + 11 * 60_000);
  assert.deepEqual(await lifecycle.settleUncertainAttempt(ref, attempt, { now: at11, lookup: notFound, force: true }), { outcome: "not_paid" });
  assert.equal(asked, 1);
  assert.equal((await lifecycle.getCheckoutStatus(order.orderNumber, token)).canStartNewPayment, true);
  await setSettings({ payfastLookupVerifiedAt: null });
});

test("a lookup that finds a payment without an ITN holds the order as a payment exception (never auto-confirmed)", async () => {
  const { p, order, token } = await provisionalOrder(3, 1);
  await initiatePayfastPayment(order.orderNumber, "checkout", token);
  await prisma.order.update({ where: { orderNumber: order.orderNumber }, data: { reservationExpiresAt: new Date(Date.now() - 60_000) } });
  await prisma.paymentAttempt.updateMany({ where: { reference: `${order.orderNumber}-A1` }, data: { initiatedAt: new Date(Date.now() - 11 * 60_000) } });
  await setSettings({ payfastLookupVerifiedAt: new Date() });
  await lifecycle.runExpirySweep(new Date(), async () => ({ kind: "found", pfPaymentId: "PF-FOUND", amountGross: "100.00", status: "COMPLETE" }));
  await setSettings({ payfastLookupVerifiedAt: null });
  const row = await orderRow(order.orderNumber);
  assert.equal(row.checkoutState, CheckoutState.PAYMENT_EXCEPTION);
  assert.equal(row.paymentStatus, PaymentStatus.PENDING, "not marked paid by a lookup");
  assert.equal(row.paymentExceptions[0]?.type, "PAYMENT_FOUND_WITHOUT_NOTIFICATION");
  assert.equal(await stockOf(p.id), 2, "reservation still held");
  // Courier/packaging never treat it as paid.
  assert.equal(isPaidForFulfilment({ paymentStatus: row.paymentStatus, paymentMethod: row.paymentMethod, total: 100, checkoutState: row.checkoutState }), false);
});

test("late payment after expiry: recorded, held, then accepted with stock and coupon re-reserved", async () => {
  const c = await coupon(1, "FIXED_AMOUNT", "20");
  const { p, order, token } = await provisionalOrder(2, 1, { couponCode: c.code });
  await initiatePayfastPayment(order.orderNumber, "checkout", token);
  // Expired after the grace period with the attempt still unconfirmed.
  await prisma.order.update({ where: { orderNumber: order.orderNumber }, data: { reservationExpiresAt: new Date(Date.now() - 25 * 60 * 60_000) } });
  await lifecycle.runExpirySweep();
  let row = await orderRow(order.orderNumber);
  assert.equal(row.checkoutState, CheckoutState.EXPIRED);
  assert.equal(row.paymentAttempts[0]?.status, PaymentAttemptStatus.INITIATED, "never assumed failed");
  assert.equal(await stockOf(p.id), 2);

  const pf = uid("pf");
  const total = row.total.toFixed(2);
  const res = await processPayfastNotification(itn(`${order.orderNumber}-A1`, total, "COMPLETE", pf), fakeReq);
  assert.match(res.message, /late payment/i);
  row = await orderRow(order.orderNumber);
  assert.equal(row.checkoutState, CheckoutState.PAYMENT_EXCEPTION);
  assert.equal(row.paymentStatus, PaymentStatus.PENDING);
  assert.equal(row.paymentAttempts[0]?.status, PaymentAttemptStatus.COMPLETE);
  const exception = row.paymentExceptions.find((x) => x.type === "PAID_AFTER_EXPIRY");
  assert.ok(exception);
  // Same ITN again: no second exception.
  await processPayfastNotification(itn(`${order.orderNumber}-A1`, total, "COMPLETE", pf), fakeReq);
  assert.equal((await orderRow(order.orderNumber)).paymentExceptions.length, 1);

  // Someone else used the coupon meanwhile (its single use is gone).
  await prisma.coupon.update({ where: { id: c.id }, data: { timesRedeemed: 1 } });
  await assert.rejects(lifecycle.acceptPaymentException(exception!.id, "admin@example.invalid", ""), /note/i);
  const accepted = await lifecycle.acceptPaymentException(exception!.id, "admin@example.invalid", "Checked PayFast, money received.");
  assert.equal(accepted.orderNumber, order.orderNumber);
  await settle();
  row = await orderRow(order.orderNumber);
  assert.equal(row.checkoutState, CheckoutState.CONFIRMED);
  assert.equal(row.paymentStatus, PaymentStatus.PAID);
  assert.equal(row.payment?.providerReference, pf);
  assert.equal(await stockOf(p.id), 1, "stock re-reserved");
  assert.ok(row.couponRedemption, "the paid coupon is honoured");
  assert.equal(row.paymentExceptions[0]?.status, PaymentExceptionStatus.RESOLVED);
});

test("late payment when the stock is gone: accept is refused, resolving releases nothing twice", async () => {
  const { p, order, token } = await provisionalOrder(1, 1);
  await initiatePayfastPayment(order.orderNumber, "checkout", token);
  await prisma.order.update({ where: { orderNumber: order.orderNumber }, data: { reservationExpiresAt: new Date(Date.now() - 25 * 60 * 60_000) } });
  await lifecycle.runExpirySweep();
  assert.equal(await stockOf(p.id), 1);
  // The last unit sells to someone else.
  const other = await createOrder(orderInput(p.slug, 1));
  assert.equal(await stockOf(p.id), 0);
  assert.ok(other.orderNumber);
  await processPayfastNotification(itn(`${order.orderNumber}-A1`, "100.00", "COMPLETE", uid("pf")), fakeReq);
  const exception = (await orderRow(order.orderNumber)).paymentExceptions[0]!;
  await assert.rejects(lifecycle.acceptPaymentException(exception.id, "admin@example.invalid", "try"), /Not enough stock/);
  let row = await orderRow(order.orderNumber);
  assert.equal(row.checkoutState, CheckoutState.PAYMENT_EXCEPTION, "refused accept changes nothing");
  await lifecycle.resolvePaymentException(exception.id, "admin@example.invalid", "Refund arranged by hand in PayFast.");
  row = await orderRow(order.orderNumber);
  assert.equal(row.checkoutState, CheckoutState.EXPIRED);
  assert.equal(await stockOf(p.id), 0, "nothing released a second time");
});

test("payment on a cancelled order is recorded as an exception and acknowledged", async () => {
  const p = await product(3);
  const legacy = await createOrder(orderInput(p.slug, 1, { method: "BANK_TRANSFER" }));
  assert.equal(legacy.provisionalCheckout, undefined, "bank transfer is never provisional");
  await prisma.order.update({ where: { orderNumber: legacy.orderNumber }, data: { status: OrderStatus.CANCELLED, paymentMethod: "PAYFAST" } });
  await prisma.payment.update({ where: { orderId: (await orderRow(legacy.orderNumber)).id }, data: { method: "PAYFAST" } });
  const res = await processPayfastNotification(itn(legacy.orderNumber, "100.00", "COMPLETE", uid("pf")), fakeReq);
  assert.match(res.message, /cancelled or refunded/i);
  const row = await orderRow(legacy.orderNumber);
  assert.equal(row.paymentExceptions[0]?.type, "PAID_AFTER_CANCELLATION");
  assert.equal(row.status, OrderStatus.CANCELLED);
});

test("legacy compatibility: a non-provisional PayFast order still confirms from a bare order number ITN", async () => {
  await setSettings({ provisionalCheckoutEnabled: false });
  const p = await product(3);
  const legacy = await createOrder(orderInput(p.slug, 1));
  assert.equal(legacy.provisionalCheckout, undefined);
  const init = await initiatePayfastPayment(legacy.orderNumber, "checkout");
  assert.equal(init.fields.m_payment_id, legacy.orderNumber);
  await processPayfastNotification(itn(legacy.orderNumber, "100.00", "COMPLETE", uid("pf")), fakeReq);
  const row = await orderRow(legacy.orderNumber);
  assert.equal(row.paymentStatus, PaymentStatus.PAID);
  assert.equal(row.checkoutState, null);
  await setSettings({ provisionalCheckoutEnabled: true });
});

test("single-use coupon: two simultaneous checkouts, only one gets it; expiry frees it for the next", async () => {
  const c = await coupon(1);
  const p = await product(10);
  const results = await Promise.allSettled([createOrder(orderInput(p.slug, 1, { couponCode: c.code })), createOrder(orderInput(p.slug, 1, { couponCode: c.code }))]);
  const ok = results.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof createOrder>>>[];
  assert.equal(ok.length, 1);
  assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id: c.id } })).timesRedeemed, 1);
  await lifecycle.expireProvisionalOrder((await orderRow(ok[0]!.value.orderNumber)).id, "test", "EXPIRED");
  const again = await createOrder(orderInput(p.slug, 1, { couponCode: c.code }));
  assert.ok(again.orderNumber);
});

test("last unit of stock: two simultaneous checkouts, one succeeds", async () => {
  const p = await product(1);
  const results = await Promise.allSettled([createOrder(orderInput(p.slug, 1)), createOrder(orderInput(p.slug, 1))]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(await stockOf(p.id), 0);
});

test("zero-total order is never provisional and is confirmed immediately", async () => {
  const c = await coupon(null, "PERCENTAGE", "100");
  const p = await product(3, "50.00");
  const input = orderInput(p.slug, 1, { couponCode: c.code });
  // Collection is free, so 100% off leaves R0.
  const order = await createOrder(input);
  assert.equal(order.provisionalCheckout, undefined);
  const row = await orderRow(order.orderNumber);
  assert.equal(row.paymentStatus, PaymentStatus.PAID);
  assert.equal(row.checkoutState, null);
});

test("admin cancel: a provisional order gives stock back once; a historical order never does", async () => {
  const adminRow = await prisma.adminUser.create({ data: { name: "Integration Admin", email: `${uid("admin")}@example.invalid`, role: "ADMIN" } });
  const admin = { id: adminRow.id, email: adminRow.email, name: adminRow.name, role: adminRow.role } as unknown as Parameters<typeof updateOrderStatus>[3];
  const { p, order } = await provisionalOrder(3, 2);
  await updateOrderStatus(order.orderNumber, "CANCELLED", "Customer asked to cancel.", admin);
  assert.equal(await stockOf(p.id), 3);
  assert.equal((await orderRow(order.orderNumber)).checkoutState, CheckoutState.EXPIRED);

  await setSettings({ provisionalCheckoutEnabled: false });
  const q = await product(3);
  const legacy = await createOrder(orderInput(q.slug, 1, { method: "BANK_TRANSFER" }));
  await setSettings({ provisionalCheckoutEnabled: true });
  await updateOrderStatus(legacy.orderNumber, "CANCELLED", "Test cancel.", admin);
  assert.equal(await stockOf(q.id), 2, "historical order: stock is not restored automatically");
});

test("test orders: excluded from confirmed view, revenue and fulfilment", async () => {
  const { order, token } = await provisionalOrder(3, 1);
  await initiatePayfastPayment(order.orderNumber, "checkout", token);
  await processPayfastNotification(itn(`${order.orderNumber}-A1`, "100.00", "COMPLETE", uid("pf")), fakeReq);
  const before = await getDashboardOverview();
  await lifecycle.setTestOrder(order.orderNumber, true, "Owner's own test purchase.", "admin@example.invalid");
  const afterOverview = await getDashboardOverview();
  assert.equal(Number((before.paidRevenueTotal - afterOverview.paidRevenueTotal).toFixed(2)), 100);
  const confirmed = await listOrdersForAdmin({ page: 1, limit: 200, checkoutView: "confirmed" });
  assert.ok(!confirmed.orders.some((o) => o.orderNumber === order.orderNumber));
  const tests = await listOrdersForAdmin({ page: 1, limit: 200, checkoutView: "test" });
  assert.ok(tests.orders.some((o) => o.orderNumber === order.orderNumber));
  const row = await orderRow(order.orderNumber);
  assert.equal(isPaidForFulfilment({ paymentStatus: row.paymentStatus, paymentMethod: row.paymentMethod, total: 100, isTestOrder: row.isTestOrder }), false);
});

test("customer purchase history shows only confirmed orders", async () => {
  const customer = await prisma.customer.create({ data: { email: `${uid("cust")}@example.invalid`, firstName: "Itest", lastName: "Customer" } as Prisma.CustomerUncheckedCreateInput });
  const p = await product(5);
  const awaiting = await createOrder(orderInput(p.slug, 1, { email: `${uid("h1")}@example.invalid` }), customer.id);
  const paid = await createOrder(orderInput(p.slug, 1, { email: `${uid("h2")}@example.invalid` }), customer.id);
  await initiatePayfastPayment(paid.orderNumber, "checkout", paid.provisionalCheckout!.token);
  await processPayfastNotification(itn(`${paid.orderNumber}-A1`, "100.00", "COMPLETE", uid("pf")), fakeReq);
  const history = await getOrdersForCustomer(customer.id);
  const numbers = history.map((o) => o.orderNumber);
  assert.ok(numbers.includes(paid.orderNumber));
  assert.ok(!numbers.includes(awaiting.orderNumber));
});

test("bank transfer follow-up: only orders after switch-on, once, stored as not sent by a local process", async () => {
  await setSettings({ provisionalCheckoutEnabled: false });
  const p = await product(5);
  const older = await createOrder(orderInput(p.slug, 1, { method: "BANK_TRANSFER" }));
  const enabledAt = new Date();
  await setSettings({ bankTransferRemindersEnabled: true, bankTransferRemindersEnabledAt: enabledAt, bankTransferReminderDays: 3, provisionalCheckoutEnabled: true });
  await prisma.order.update({ where: { orderNumber: older.orderNumber }, data: { createdAt: new Date(enabledAt.getTime() - 60_000) } });
  await setSettings({ provisionalCheckoutEnabled: false });
  const newer = await createOrder(orderInput(p.slug, 1, { method: "BANK_TRANSFER" }));
  await setSettings({ provisionalCheckoutEnabled: true });
  const later = new Date(Date.now() + 4 * 24 * 60 * 60_000);
  const first = await lifecycle.runBankTransferReminderSweep(later);
  const second = await lifecycle.runBankTransferReminderSweep(later);
  assert.ok(first.sent >= 1);
  assert.equal(second.sent, 0);
  assert.ok((await orderRow(newer.orderNumber)).bankTransferReminderSentAt);
  assert.equal((await orderRow(older.orderNumber)).bankTransferReminderSentAt, null, "orders before switch-on are never reminded");
  await settle();
  const note = await prisma.notification.findFirst({ where: { dedupeKey: `BANK_TRANSFER_FOLLOW_UP:${newer.orderNumber}` } });
  assert.equal(note?.status, "CANCELLED");
  assert.equal(note?.lastError, LOCAL_NOT_SENT_REASON);
  await setSettings({ bankTransferRemindersEnabled: false });
});

test("settings: provisional checkout can be switched on without the optional PayFast lookup", async () => {
  await setSettings({ provisionalCheckoutEnabled: false, payfastLookupVerifiedAt: null, provisionalCheckoutActivatedAt: null });
  await assert.rejects(lifecycle.updateCheckoutSettings({ reservationMinutes: 5 }, "admin@example.invalid"), /30 to 1440/);
  const s = await lifecycle.updateCheckoutSettings({ provisionalCheckoutEnabled: true, reservationMinutes: 60 }, "admin@example.invalid");
  assert.equal(s.provisionalCheckoutEnabled, true);
  assert.equal(s.payfastLookupVerifiedAt, null);
  assert.ok(s.provisionalCheckoutActivatedAt);
  assert.equal(s.updatedByAdminEmail, "admin@example.invalid");
});
