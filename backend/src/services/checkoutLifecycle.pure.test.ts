import { test } from "node:test";
import assert from "node:assert/strict";
import { CheckoutState, OrderStatus, PaymentAttemptStatus, PaymentExceptionType, PaymentStatus } from "@prisma/client";
import {
  attemptReference,
  checkoutTokenMatches,
  createCheckoutToken,
  exceptionDedupeKey,
  hashCheckoutToken,
  parsePaymentReference,
  retryStateFor,
  validateCheckoutSettingsUpdate,
} from "./checkoutLifecycle.service.js";

test("payment references: one per attempt, bare order numbers still accepted", () => {
  assert.equal(attemptReference("SZ-20261214-AB12", 3), "SZ-20261214-AB12-A3");
  assert.deepEqual(parsePaymentReference("SZ-20261214-AB12-A3"), { orderNumber: "SZ-20261214-AB12", sequence: 3 });
  assert.deepEqual(parsePaymentReference("SZ-20261214-AB12"), { orderNumber: "SZ-20261214-AB12", sequence: null });
  assert.deepEqual(parsePaymentReference("SZ-20261214-A12B"), { orderNumber: "SZ-20261214-A12B", sequence: null });
});

test("checkout tokens: only the hash is stored, and only the right token matches", () => {
  const { token, hash } = createCheckoutToken();
  assert.equal(hash, hashCheckoutToken(token));
  assert.notEqual(hash, token);
  assert.equal(checkoutTokenMatches(hash, token), true);
  assert.equal(checkoutTokenMatches(hash, createCheckoutToken().token), false);
  assert.equal(checkoutTokenMatches(null, token), false);
  assert.equal(checkoutTokenMatches(hash, undefined), false);
  assert.equal(checkoutTokenMatches(hash, "short"), false);
  assert.equal(checkoutTokenMatches("not-hex", token), false);
});

const awaiting = { checkoutState: CheckoutState.AWAITING_PAYMENT, paymentStatus: PaymentStatus.PENDING, status: OrderStatus.PENDING };

test("retry rules: never a second charge while a payment is uncertain", () => {
  assert.equal(retryStateFor(awaiting, null).canStartNewPayment, true);
  assert.equal(retryStateFor(awaiting, { status: PaymentAttemptStatus.INITIATED }).canStartNewPayment, false);
  assert.equal(retryStateFor(awaiting, { status: PaymentAttemptStatus.COMPLETE }).canStartNewPayment, false);
  for (const status of [PaymentAttemptStatus.FAILED, PaymentAttemptStatus.CANCELLED, PaymentAttemptStatus.NOT_PAID_CONFIRMED]) {
    assert.equal(retryStateFor(awaiting, { status }).canStartNewPayment, true, status);
  }
  assert.equal(retryStateFor({ ...awaiting, paymentStatus: PaymentStatus.PAID }, null).canStartNewPayment, false);
  assert.equal(retryStateFor({ ...awaiting, checkoutState: CheckoutState.PAYMENT_EXCEPTION }, { status: PaymentAttemptStatus.FAILED }).canStartNewPayment, false);
  // Expiry alone never unlocks a new charge while PayFast has not answered.
  assert.equal(retryStateFor({ ...awaiting, checkoutState: CheckoutState.EXPIRED }, { status: PaymentAttemptStatus.INITIATED }).canStartNewPayment, false);
  assert.equal(retryStateFor({ ...awaiting, checkoutState: CheckoutState.EXPIRED }, { status: PaymentAttemptStatus.NOT_PAID_CONFIRMED }).canStartNewPayment, true);
  assert.equal(retryStateFor({ ...awaiting, checkoutState: CheckoutState.EXPIRED }, null).canStartNewPayment, true);
});

test("settings validation: ranges and types", () => {
  assert.deepEqual(validateCheckoutSettingsUpdate({ reservationMinutes: 60, bankTransferReminderDays: 3, provisionalCheckoutEnabled: true }).value, {
    provisionalCheckoutEnabled: true,
    reservationMinutes: 60,
    bankTransferReminderDays: 3,
  });
  assert.equal(validateCheckoutSettingsUpdate({ reservationMinutes: 29 }).value, undefined);
  assert.equal(validateCheckoutSettingsUpdate({ reservationMinutes: 1441 }).value, undefined);
  assert.equal(validateCheckoutSettingsUpdate({ reservationMinutes: 60.5 }).value, undefined);
  assert.equal(validateCheckoutSettingsUpdate({ bankTransferReminderDays: 0 }).value, undefined);
  assert.equal(validateCheckoutSettingsUpdate({ provisionalCheckoutEnabled: "yes" }).value, undefined);
  assert.equal(validateCheckoutSettingsUpdate(null).value, undefined);
  assert.deepEqual(validateCheckoutSettingsUpdate({}).value, {});
});

test("exception dedupe key: same payment twice is one exception; a different payment is another", () => {
  const base = { type: PaymentExceptionType.PAID_AFTER_EXPIRY, orderNumber: "SZ-1" };
  assert.equal(exceptionDedupeKey({ ...base, pfPaymentId: "9" }), exceptionDedupeKey({ ...base, pfPaymentId: "9", attemptReference: "SZ-1-A1" }));
  assert.notEqual(exceptionDedupeKey({ ...base, pfPaymentId: "9" }), exceptionDedupeKey({ ...base, pfPaymentId: "10" }));
  assert.equal(exceptionDedupeKey({ ...base, attemptReference: "SZ-1-A2" }), "PAID_AFTER_EXPIRY:SZ-1:SZ-1-A2");
});
