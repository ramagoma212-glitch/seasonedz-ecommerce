// Milestone 207: the provisional checkout payment lifecycle.
//
// When Admin switches provisional checkout on, a PayFast order is created
// as a provisional payment record (checkoutState AWAITING_PAYMENT): its
// stock, coupon, preorder discount and affiliate commission are reserved
// exactly as before, but it is not a genuine order until a verified ITN
// confirms payment. It never appears in the confirmed Admin view or the
// customer's purchase history, and the customer keeps their cart.
//
// Rules this module enforces (owner approval, Milestone 207 Stage 2):
//  - Every PayFast attempt has its own payment reference (PaymentAttempt).
//  - A return through the cancel URL, a closed browser or an elapsed
//    grace period never counts as a failed payment. Only an ITN, a
//    PayFast lookup, or an admin can settle an attempt as not paid.
//  - No second charge while an earlier attempt is still uncertain.
//  - Reservations are released exactly once (a conditional update claims
//    the release; a second caller matches no row and does nothing).
//  - Late or duplicate payments are always recorded, never refunded
//    automatically. They become payment exceptions for a person.
//  - Historical orders (checkoutState null) are never restocked here.
//
// Background work (expiry, bank transfer follow-ups) only ever runs on the
// production server: see startCheckoutHousekeeping() and config/runtime.ts.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  CheckoutState,
  OrderAffiliateCommissionStatus,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentExceptionStatus,
  PaymentExceptionType,
  PaymentMethod,
  PaymentStatus,
  PreorderDiscountRedemptionStatus,
  Prisma,
  ProductType,
} from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { env } from "../config/env.js";
import { isProductionRuntime } from "../config/runtime.js";
import { preferredFrontendBaseUrl } from "../utils/frontendUrl.js";
import { releasePreorderDiscountRedemption } from "./preorderDiscountRedemption.service.js";
import { reverseCommissionsForOrder } from "./referralCommission.service.js";
import * as notificationEngine from "./notificationEngine.service.js";
import { renderBankTransferFollowUpEmail, renderPaymentExceptionAlertEmail } from "./email/emailTemplates.js";
import { lookupPaymentByReference, type PayfastLookupOutcome } from "./payfastLookup.service.js";

type Tx = Prisma.TransactionClient;

export class CheckoutLifecycleError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "CheckoutLifecycleError";
    this.statusCode = statusCode;
  }
}

export const EXPIRY_RELEASE_REASON = "Checkout expired without payment.";
const UNCERTAIN_ATTEMPT_GRACE_MS = 24 * 60 * 60 * 1000;
// The minimum payment reconciliation period (owner decision, 2026-12-14).
// Until a payment attempt is this old, nothing may treat it as unpaid: a
// lookup is not even asked, the attempt stays uncertain, and no new
// payment can start. Only after it may a lookup that finds no payment
// settle it as not paid. It protects against a payment PayFast is still
// processing, or one its history has not shown yet.
export const LOOKUP_SETTLE_MS = 10 * 60 * 1000;
const LOOKUP_THROTTLE_MS = 20 * 1000;
const HOUSEKEEPING_INTERVAL_MS = 5 * 60 * 1000;
const OPPORTUNISTIC_THROTTLE_MS = 60 * 1000;

// --- Settings ------------------------------------------------------------------

export interface CheckoutSettingsView {
  provisionalCheckoutEnabled: boolean;
  provisionalCheckoutActivatedAt: Date | null;
  reservationMinutes: number;
  bankTransferReminderDays: number;
  bankTransferRemindersEnabled: boolean;
  bankTransferRemindersEnabledAt: Date | null;
  payfastLookupVerifiedAt: Date | null;
  updatedAt: Date | null;
  updatedByAdminEmail: string | null;
}

export const DEFAULT_CHECKOUT_SETTINGS: CheckoutSettingsView = {
  provisionalCheckoutEnabled: false,
  provisionalCheckoutActivatedAt: null,
  reservationMinutes: 60,
  bankTransferReminderDays: 3,
  bankTransferRemindersEnabled: false,
  bankTransferRemindersEnabledAt: null,
  payfastLookupVerifiedAt: null,
  updatedAt: null,
  updatedByAdminEmail: null,
};

export const RESERVATION_MINUTES_RANGE = { min: 30, max: 1440 } as const;
export const REMINDER_DAYS_RANGE = { min: 1, max: 30 } as const;

let missingTableWarned = false;

// Reading never writes: a missing row simply means the defaults (off). A
// missing table (code deployed before its migration) also means "off", so
// checkout keeps working exactly as before instead of failing.
export async function getCheckoutSettings(client: Pick<typeof prisma, "checkoutSettings"> = prisma): Promise<CheckoutSettingsView> {
  let row;
  try {
    row = await client.checkoutSettings.findUnique({ where: { id: "default" } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2021") {
      if (!missingTableWarned) {
        missingTableWarned = true;
        console.warn("[checkout] CheckoutSettings table not found. Apply the Milestone 207 migration. Provisional checkout stays off until then.");
      }
      return { ...DEFAULT_CHECKOUT_SETTINGS };
    }
    throw error;
  }
  if (!row) return { ...DEFAULT_CHECKOUT_SETTINGS };
  return {
    provisionalCheckoutEnabled: row.provisionalCheckoutEnabled,
    provisionalCheckoutActivatedAt: row.provisionalCheckoutActivatedAt,
    reservationMinutes: row.reservationMinutes,
    bankTransferReminderDays: row.bankTransferReminderDays,
    bankTransferRemindersEnabled: row.bankTransferRemindersEnabled,
    bankTransferRemindersEnabledAt: row.bankTransferRemindersEnabledAt,
    payfastLookupVerifiedAt: row.payfastLookupVerifiedAt,
    updatedAt: row.updatedAt,
    updatedByAdminEmail: row.updatedByAdminEmail,
  };
}

export interface CheckoutSettingsUpdate {
  provisionalCheckoutEnabled?: boolean;
  reservationMinutes?: number;
  bankTransferReminderDays?: number;
  bankTransferRemindersEnabled?: boolean;
}

export function validateCheckoutSettingsUpdate(raw: unknown): { value?: CheckoutSettingsUpdate; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object") return { errors: ["Settings must be an object."] };
  const input = raw as Record<string, unknown>;
  const value: CheckoutSettingsUpdate = {};
  for (const key of ["provisionalCheckoutEnabled", "bankTransferRemindersEnabled"] as const) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "boolean") errors.push(`${key} must be true or false.`);
    else value[key] = input[key] as boolean;
  }
  const intField = (key: "reservationMinutes" | "bankTransferReminderDays", range: { min: number; max: number }, label: string) => {
    if (input[key] === undefined) return;
    const n = input[key];
    if (typeof n !== "number" || !Number.isInteger(n) || n < range.min || n > range.max) errors.push(`${label} must be a whole number from ${range.min} to ${range.max}.`);
    else value[key] = n;
  };
  intField("reservationMinutes", RESERVATION_MINUTES_RANGE, "Reservation period (minutes)");
  intField("bankTransferReminderDays", REMINDER_DAYS_RANGE, "Bank transfer reminder (days)");
  return errors.length ? { errors } : { value, errors };
}

export async function updateCheckoutSettings(raw: unknown, adminEmail: string): Promise<CheckoutSettingsView> {
  const { value, errors } = validateCheckoutSettingsUpdate(raw);
  if (!value) throw new CheckoutLifecycleError(errors.join(" "), 400);
  const current = await getCheckoutSettings();
  const now = new Date();

  // The PayFast transaction lookup is optional. Without it, a payment is
  // still confirmed only by PayFast's verified ITN, and an unanswered
  // attempt (including a cancel-link return) waits for an ITN or an
  // admin's "Confirm not paid" before any new charge can start.
  const data: Prisma.CheckoutSettingsUncheckedUpdateInput = { updatedByAdminEmail: adminEmail };
  if (value.reservationMinutes !== undefined) data.reservationMinutes = value.reservationMinutes;
  if (value.bankTransferReminderDays !== undefined) data.bankTransferReminderDays = value.bankTransferReminderDays;
  if (value.provisionalCheckoutEnabled !== undefined) {
    data.provisionalCheckoutEnabled = value.provisionalCheckoutEnabled;
    if (value.provisionalCheckoutEnabled && !current.provisionalCheckoutEnabled) data.provisionalCheckoutActivatedAt = now;
  }
  if (value.bankTransferRemindersEnabled !== undefined) {
    data.bankTransferRemindersEnabled = value.bankTransferRemindersEnabled;
    // Reminders only ever cover orders placed after they were switched on.
    if (value.bankTransferRemindersEnabled && !current.bankTransferRemindersEnabled) data.bankTransferRemindersEnabledAt = now;
  }

  await prisma.checkoutSettings.upsert({
    where: { id: "default" },
    create: { id: "default", ...(data as Prisma.CheckoutSettingsUncheckedCreateInput) },
    update: data,
  });
  return getCheckoutSettings();
}

export async function recordPayfastLookupVerified(adminEmail: string, verified: boolean): Promise<void> {
  const data = { payfastLookupVerifiedAt: verified ? new Date() : null, updatedByAdminEmail: adminEmail };
  await prisma.checkoutSettings.upsert({ where: { id: "default" }, create: { id: "default", ...data }, update: data });
}

// --- Checkout token --------------------------------------------------------------
// The customer's browser holds the raw token; only its SHA-256 hash is stored.
// It is the only key to the status, retry and release endpoints, so a
// guessed order number alone reveals nothing and changes nothing.

export function hashCheckoutToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createCheckoutToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashCheckoutToken(token) };
}

export function checkoutTokenMatches(storedHash: string | null, token: unknown): boolean {
  if (!storedHash || typeof token !== "string" || token.length < 20 || token.length > 200) return false;
  const a = Buffer.from(hashCheckoutToken(token), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

// --- Audit log --------------------------------------------------------------------

export async function recordCheckoutEvent(
  client: Tx | typeof prisma,
  event: { orderId: string; type: string; message: string; attemptReference?: string | null }
): Promise<void> {
  await client.checkoutEvent.create({
    data: { orderId: event.orderId, type: event.type, message: event.message.slice(0, 1000), attemptReference: event.attemptReference ?? null },
  });
}

// --- Payment attempt references ------------------------------------------------------

export function attemptReference(orderNumber: string, sequence: number): string {
  return `${orderNumber}-A${sequence}`;
}

// Accepts both the new per-attempt reference and a bare order number
// (every legacy order, and any ITN still in flight during deployment).
export function parsePaymentReference(reference: string): { orderNumber: string; sequence: number | null } {
  const match = /^(.+)-A(\d{1,4})$/.exec(reference);
  if (match) return { orderNumber: match[1]!, sequence: Number(match[2]) };
  return { orderNumber: reference, sequence: null };
}

export async function latestAttemptFor(orderId: string, client: Tx | typeof prisma = prisma) {
  return client.paymentAttempt.findFirst({ where: { orderId }, orderBy: { sequence: "desc" } });
}

const SETTLED_UNPAID: PaymentAttemptStatus[] = [PaymentAttemptStatus.FAILED, PaymentAttemptStatus.CANCELLED, PaymentAttemptStatus.NOT_PAID_CONFIRMED];

export function isAttemptSettledUnpaid(status: PaymentAttemptStatus): boolean {
  return SETTLED_UNPAID.includes(status);
}

// --- Retry rules (pure) ----------------------------------------------------------------

export interface RetryState {
  canStartNewPayment: boolean;
  reason: string;
}

// Shown while PayFast has not yet told us whether a payment went through.
export const UNCONFIRMED_PAYMENT_MESSAGE =
  "If you completed the payment, your confirmation email will follow shortly and there is nothing more to do. If you did not pay, please contact Seasonedz Group and we will reopen checkout for you. This keeps you from being charged twice.";

export function retryStateFor(
  order: { checkoutState: CheckoutState | null; paymentStatus: PaymentStatus; status: OrderStatus },
  latestAttempt: { status: PaymentAttemptStatus } | null
): RetryState {
  if (order.paymentStatus === PaymentStatus.PAID || order.checkoutState === CheckoutState.CONFIRMED) {
    return { canStartNewPayment: false, reason: "This order is paid." };
  }
  if (order.checkoutState === CheckoutState.PAYMENT_EXCEPTION) {
    return { canStartNewPayment: false, reason: "We received a payment for this order that our team needs to check. We will contact you. Please do not pay again." };
  }
  // An attempt PayFast has not answered blocks any new charge, even after
  // the reservation has ended: expiry and browser redirects never prove
  // that a payment failed.
  if (latestAttempt?.status === PaymentAttemptStatus.INITIATED) {
    return { canStartNewPayment: false, reason: UNCONFIRMED_PAYMENT_MESSAGE };
  }
  if (order.checkoutState === CheckoutState.EXPIRED || order.status === OrderStatus.CANCELLED) {
    return { canStartNewPayment: true, reason: "This checkout has ended. Your cart is still saved, so you can check out again." };
  }
  if (!latestAttempt) return { canStartNewPayment: true, reason: "No payment has been started for this order." };
  if (latestAttempt.status === PaymentAttemptStatus.COMPLETE) {
    return { canStartNewPayment: false, reason: "PayFast reported this payment as complete. We are finishing your order." };
  }
  if (isAttemptSettledUnpaid(latestAttempt.status)) {
    return { canStartNewPayment: true, reason: "Your last payment attempt was not completed. You can try again." };
  }
  return {
    canStartNewPayment: false,
    reason: UNCONFIRMED_PAYMENT_MESSAGE,
  };
}

// --- Reservation release (exactly once) ---------------------------------------------

interface ReleasableOrder {
  id: string;
  orderNumber: string;
}

// Gives back what this order reserved: stock (physical, non-preorder lines,
// to the variant or product it came from), its coupon use, its preorder
// discount and its pending affiliate commission. The caller must already
// have claimed the release with a conditional update in the same
// transaction, which is what makes this run exactly once.
export async function releaseReservedResources(tx: Tx, order: ReleasableOrder, reason: string): Promise<void> {
  const items = await tx.orderItem.findMany({
    where: { orderId: order.id },
    select: { productId: true, variantId: true, quantity: true, productType: true, isPreorderAtPurchase: true, productName: true },
  });
  const restocked: string[] = [];
  for (const item of items) {
    if (item.productType === ProductType.DIGITAL || item.isPreorderAtPurchase) continue;
    if (item.variantId) {
      const result = await tx.productVariant.updateMany({ where: { id: item.variantId }, data: { stockQuantity: { increment: item.quantity } } });
      if (result.count > 0) restocked.push(`${item.quantity} x ${item.productName}`);
      continue;
    }
    if (!item.productId) continue;
    const result = await tx.product.updateMany({ where: { id: item.productId }, data: { stockQuantity: { increment: item.quantity } } });
    if (result.count > 0) restocked.push(`${item.quantity} x ${item.productName}`);
  }

  const redemption = await tx.couponRedemption.findUnique({ where: { orderId: order.id } });
  if (redemption) {
    await tx.coupon.updateMany({ where: { id: redemption.couponId, timesRedeemed: { gt: 0 } }, data: { timesRedeemed: { decrement: 1 } } });
    await tx.couponRedemption.delete({ where: { id: redemption.id } });
    await tx.order.update({
      where: { id: order.id },
      data: {
        releasedCouponSnapshot: {
          couponId: redemption.couponId,
          customerId: redemption.customerId,
          customerEmail: redemption.customerEmail,
          codeSnapshot: redemption.codeSnapshot,
          discountAmountSnapshot: redemption.discountAmountSnapshot.toString(),
          freeDeliverySnapshot: redemption.freeDeliverySnapshot,
        },
      },
    });
  }

  await releasePreorderDiscountRedemption(tx, order.id);
  await reverseCommissionsForOrder(tx, order.id, order.orderNumber, reason);

  const parts = [restocked.length ? `stock returned (${restocked.join(", ")})` : "no stock to return", redemption ? `coupon ${redemption.codeSnapshot} released` : null].filter(Boolean);
  await recordCheckoutEvent(tx, { orderId: order.id, type: "RESERVATION_RELEASED", message: `${reason} Reservation released: ${parts.join("; ")}.` });
}

// Ends a provisional order that was never paid. Returns false (and does
// nothing) when another process already ended it or it was paid.
export async function expireProvisionalOrder(orderId: string, reason: string, eventType = "EXPIRED", now: Date = new Date()): Promise<boolean> {
  return prisma.$transaction(
    async (tx) => {
      const claim = await tx.order.updateMany({
        where: { id: orderId, checkoutState: CheckoutState.AWAITING_PAYMENT, reservationReleasedAt: null, paymentStatus: { not: PaymentStatus.PAID } },
        data: { checkoutState: CheckoutState.EXPIRED, reservationReleasedAt: now },
      });
      if (claim.count === 0) return false;
      const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { id: true, orderNumber: true } });
      await recordCheckoutEvent(tx, { orderId, type: eventType, message: reason });
      await releaseReservedResources(tx, order, EXPIRY_RELEASE_REASON);
      return true;
    },
    { timeout: 20000 }
  );
}

// Admin cancellation of an order created under the new lifecycle gives its
// stock and coupon back, once. Historical orders (checkoutState null) are
// never restocked automatically: the owner decides those separately.
export async function releaseReservationOnAdminCancel(tx: Tx, orderId: string, orderNumber: string): Promise<boolean> {
  const claim = await tx.order.updateMany({
    where: { id: orderId, checkoutState: { not: null }, reservationReleasedAt: null },
    data: { reservationReleasedAt: new Date() },
  });
  // A cancelled checkout that was still waiting for payment is over: it
  // must not stay in the expiry queue.
  await tx.order.updateMany({ where: { id: orderId, checkoutState: CheckoutState.AWAITING_PAYMENT }, data: { checkoutState: CheckoutState.EXPIRED } });
  if (claim.count === 0) return false;
  await releaseReservedResources(tx, { id: orderId, orderNumber }, "Order cancelled by admin.");
  return true;
}

// --- Payment exceptions ----------------------------------------------------------------

const EXCEPTION_LABELS: Record<PaymentExceptionType, string> = {
  PAID_AFTER_EXPIRY: "Paid after the checkout had expired",
  PAID_AFTER_CANCELLATION: "Paid after the order was cancelled",
  SEPARATE_DUPLICATE_PAYMENT: "A second, separate payment for an order that was already paid",
  STOCK_UNAVAILABLE_AFTER_PAYMENT: "Paid, but the stock is no longer available",
  COUPON_UNAVAILABLE_AFTER_PAYMENT: "Paid, but the coupon is no longer available",
  PAYMENT_FOUND_WITHOUT_NOTIFICATION: "PayFast shows a payment, but no payment notification arrived",
};

export function paymentExceptionLabel(type: PaymentExceptionType): string {
  return EXCEPTION_LABELS[type];
}

export interface RaiseExceptionInput {
  orderId: string;
  orderNumber: string;
  type: PaymentExceptionType;
  attemptReference?: string | null;
  pfPaymentId?: string | null;
  amount?: Prisma.Decimal | null;
  detail: string;
}

export function exceptionDedupeKey(input: Pick<RaiseExceptionInput, "type" | "orderNumber" | "pfPaymentId" | "attemptReference">): string {
  return `${input.type}:${input.orderNumber}:${input.pfPaymentId || input.attemptReference || "unknown"}`;
}

// Records the exception once (a repeated ITN for the same payment hits the
// unique dedupeKey and is ignored). Returns true only for a new exception,
// so the admin alert is sent once.
export async function raisePaymentException(client: Tx | typeof prisma, input: RaiseExceptionInput): Promise<boolean> {
  try {
    await client.paymentException.create({
      data: {
        orderId: input.orderId,
        type: input.type,
        dedupeKey: exceptionDedupeKey(input),
        attemptReference: input.attemptReference ?? null,
        pfPaymentId: input.pfPaymentId ?? null,
        amount: input.amount ?? null,
        detail: input.detail.slice(0, 2000),
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return false;
    throw error;
  }
  await recordCheckoutEvent(client, { orderId: input.orderId, type: "EXCEPTION_RAISED", message: `${EXCEPTION_LABELS[input.type]}. ${input.detail}`, attemptReference: input.attemptReference ?? null });
  return true;
}

// Fire-and-forget internal alert. Never throws.
export function sendPaymentExceptionAlert(input: { orderNumber: string; type: PaymentExceptionType; detail: string; amount: Prisma.Decimal | null; pfPaymentId?: string | null }): void {
  if (!env.adminNotificationEmail) return;
  void notificationEngine
    .enqueueAndSendNow({
      eventType: "PAYMENT_EXCEPTION_ALERT",
      templateName: "payment-exception-alert",
      recipientEmail: env.adminNotificationEmail,
      orderNumber: input.orderNumber,
      dedupeKey: `PAYMENT_EXCEPTION_ALERT:${exceptionDedupeKey({ type: input.type, orderNumber: input.orderNumber, pfPaymentId: input.pfPaymentId ?? null, attemptReference: null })}`,
      rendered: renderPaymentExceptionAlertEmail({
        orderNumber: input.orderNumber,
        exceptionLabel: EXCEPTION_LABELS[input.type],
        detail: input.detail,
        amount: input.amount ? input.amount.toNumber() : null,
        adminUrl: `${preferredFrontendBaseUrl()}/admin/payment-exceptions`,
      }),
    })
    .catch(() => {});
}

// --- Lookup-based settlement of an uncertain attempt -----------------------------------

const lastLookupAt = new Map<string, number>();

export interface UncertainAttemptResolution {
  outcome: "not_paid" | "found" | "unavailable" | "skipped";
}

type LookupFn = (reference: string, initiatedAt: Date) => Promise<PayfastLookupOutcome>;

// Asks PayFast about an attempt that never got an ITN. Only used once the
// lookup has been verified in Admin. "found" never confirms an order: it
// holds the reservation and raises an exception for a person.
export async function settleUncertainAttempt(
  order: { id: string; orderNumber: string },
  attempt: { id: string; reference: string; status: PaymentAttemptStatus; initiatedAt: Date; amount: Prisma.Decimal },
  options: { now?: Date; lookup?: LookupFn; force?: boolean } = {}
): Promise<UncertainAttemptResolution> {
  const now = options.now ?? new Date();
  if (attempt.status !== PaymentAttemptStatus.INITIATED) return { outcome: "skipped" };
  if (now.getTime() - attempt.initiatedAt.getTime() < LOOKUP_SETTLE_MS) return { outcome: "skipped" };
  const settings = await getCheckoutSettings();
  if (!settings.payfastLookupVerifiedAt) return { outcome: "unavailable" };
  const last = lastLookupAt.get(attempt.reference) ?? 0;
  if (!options.force && now.getTime() - last < LOOKUP_THROTTLE_MS) return { outcome: "skipped" };
  lastLookupAt.set(attempt.reference, now.getTime());

  const result = await (options.lookup ?? lookupPaymentByReference)(attempt.reference, attempt.initiatedAt);
  if (result.kind === "unavailable") {
    await recordCheckoutEvent(prisma, { orderId: order.id, type: "LOOKUP_UNAVAILABLE", message: `PayFast lookup could not answer: ${result.reason}`, attemptReference: attempt.reference });
    return { outcome: "unavailable" };
  }
  if (result.kind === "not_found") {
    const updated = await prisma.paymentAttempt.updateMany({
      where: { id: attempt.id, status: PaymentAttemptStatus.INITIATED },
      data: { status: PaymentAttemptStatus.NOT_PAID_CONFIRMED, resolvedAt: now, resolvedBy: "PAYFAST_LOOKUP" },
    });
    if (updated.count > 0) {
      await recordCheckoutEvent(prisma, { orderId: order.id, type: "LOOKUP_NOT_PAID", message: "PayFast has no payment for this attempt. It is confirmed as not paid.", attemptReference: attempt.reference });
    }
    return { outcome: "not_paid" };
  }

  // A payment exists at PayFast but no ITN reached us. Hold everything.
  const detail = `PayFast's transaction history shows payment ${result.pfPaymentId ?? "(no PayFast id)"} for reference ${attempt.reference}${result.amountGross ? `, amount ${result.amountGross}` : ""}, but no payment notification was received. The order's reservation is being held. Check the PayFast dashboard, then accept the payment or resolve it.`;
  let raised = false;
  await prisma.$transaction(async (tx) => {
    await tx.order.updateMany({ where: { id: order.id, checkoutState: CheckoutState.AWAITING_PAYMENT }, data: { checkoutState: CheckoutState.PAYMENT_EXCEPTION } });
    raised = await raisePaymentException(tx, {
      orderId: order.id,
      orderNumber: order.orderNumber,
      type: PaymentExceptionType.PAYMENT_FOUND_WITHOUT_NOTIFICATION,
      attemptReference: attempt.reference,
      pfPaymentId: result.pfPaymentId,
      amount: attempt.amount,
      detail,
    });
  });
  if (raised) sendPaymentExceptionAlert({ orderNumber: order.orderNumber, type: PaymentExceptionType.PAYMENT_FOUND_WITHOUT_NOTIFICATION, detail, amount: attempt.amount, pfPaymentId: result.pfPaymentId });
  return { outcome: "found" };
}

// --- Customer-facing status, release, and the "one payment at a time" guard ------------

export interface CheckoutStatusView {
  orderNumber: string;
  state: CheckoutState | "LEGACY";
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  total: number;
  reservationExpiresAt: Date | null;
  latestAttempt: { status: PaymentAttemptStatus; initiatedAt: Date } | null;
  canStartNewPayment: boolean;
  message: string;
  // Only for a paid order: what to take out of the customer's cart.
  purchasedItems: { productSlug: string; variantId: string | null; quantity: number }[];
}

async function loadOrderForToken(orderNumber: string, token: unknown) {
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    select: {
      id: true,
      orderNumber: true,
      checkoutState: true,
      checkoutTokenHash: true,
      status: true,
      paymentStatus: true,
      total: true,
      reservationExpiresAt: true,
      items: { select: { productSlug: true, variantId: true, quantity: true } },
    },
  });
  // Same answer for "no such order" and "wrong token", so neither is revealed.
  if (!order || !checkoutTokenMatches(order.checkoutTokenHash, token)) throw new CheckoutLifecycleError("Checkout not found.", 404);
  return order;
}

export async function getCheckoutStatus(orderNumber: string, token: unknown, returned?: "success" | "cancel"): Promise<CheckoutStatusView> {
  let order = await loadOrderForToken(orderNumber, token);
  let latest = await latestAttemptFor(order.id);

  if (latest && returned) {
    // Recorded for Admin only. A browser coming back through PayFast's
    // success or cancel link proves nothing about the payment, so it never
    // settles an attempt or allows a new charge.
    const field = returned === "cancel" ? "cancelReturnedAt" : "returnedAt";
    if (!latest[field]) {
      await prisma.paymentAttempt.update({ where: { id: latest.id }, data: { [field]: new Date() } });
      await recordCheckoutEvent(prisma, { orderId: order.id, type: returned === "cancel" ? "RETURNED_CANCEL" : "RETURNED_SUCCESS", message: returned === "cancel" ? "Customer came back through the PayFast cancel link." : "Customer came back through the PayFast return link.", attemptReference: latest.reference });
    }
    latest = await latestAttemptFor(order.id);
  }

  if (order.checkoutState === CheckoutState.AWAITING_PAYMENT && latest?.status === PaymentAttemptStatus.INITIATED && isProductionRuntime()) {
    const resolution = await settleUncertainAttempt(order, latest);
    if (resolution.outcome === "not_paid" || resolution.outcome === "found") {
      order = await loadOrderForToken(orderNumber, token);
      latest = await latestAttemptFor(order.id);
    }
  }

  const retry = retryStateFor(order, latest);
  const paid = order.paymentStatus === PaymentStatus.PAID;
  return {
    orderNumber: order.orderNumber,
    state: order.checkoutState ?? "LEGACY",
    orderStatus: order.status,
    paymentStatus: order.paymentStatus,
    total: order.total.toNumber(),
    reservationExpiresAt: order.reservationExpiresAt,
    latestAttempt: latest ? { status: latest.status, initiatedAt: latest.initiatedAt } : null,
    canStartNewPayment: retry.canStartNewPayment,
    message: retry.reason,
    purchasedItems: paid ? order.items.map((item) => ({ productSlug: item.productSlug, variantId: item.variantId, quantity: item.quantity })) : [],
  };
}

// "Try again": the customer starts a fresh checkout from their saved cart
// (so stock, prices, discounts and the locker are all checked again). The
// old provisional order is released first, but only if it is safe to.
export async function releaseForNewCheckout(orderNumber: string, token: unknown): Promise<{ released: boolean }> {
  const order = await loadOrderForToken(orderNumber, token);
  const latest = await latestAttemptFor(order.id);
  const retry = retryStateFor(order, latest);
  if (!retry.canStartNewPayment) throw new CheckoutLifecycleError(retry.reason, 409);
  if (order.checkoutState !== CheckoutState.AWAITING_PAYMENT) return { released: false };
  const released = await expireProvisionalOrder(order.id, "Customer chose to try again. A new checkout replaces this one.", "SUPERSEDED");
  return { released };
}

// Called by createOrder() for a new provisional checkout. Refuses while
// one of this customer's earlier attempts is still uncertain, and releases
// any earlier provisional order of theirs that is safe to release (so its
// stock and single-use coupon are free for the new checkout).
export async function prepareForNewProvisionalCheckout(customerEmail: string): Promise<void> {
  const earlier = await prisma.order.findMany({
    where: { checkoutState: CheckoutState.AWAITING_PAYMENT, customerEmail: { equals: customerEmail.trim(), mode: "insensitive" } },
    select: { id: true, orderNumber: true, checkoutState: true, paymentStatus: true, status: true },
    take: 10,
  });
  for (const order of earlier) {
    let latest = await latestAttemptFor(order.id);
    let retry = retryStateFor(order, latest);
    if (!retry.canStartNewPayment && latest?.status === PaymentAttemptStatus.INITIATED) {
      // The customer may simply have closed the PayFast page and come back.
      // Ask PayFast first (production only, once verified, throttled); only
      // a confirmed "no payment" lets them continue.
      const resolution = await settleUncertainAttempt(order, latest);
      if (resolution.outcome === "not_paid") {
        latest = await latestAttemptFor(order.id);
        retry = retryStateFor(order, latest);
      }
    }
    if (!retry.canStartNewPayment) {
      throw new CheckoutLifecycleError(
        `Your earlier order ${order.orderNumber} has a PayFast payment we are still waiting to hear about. ${UNCONFIRMED_PAYMENT_MESSAGE}`,
        409
      );
    }
    await expireProvisionalOrder(order.id, "The customer started a new checkout. This one is replaced.", "SUPERSEDED");
  }
}

// Called by createOrder() for every new order that has something to pay,
// whatever the payment method (PayFast, bank transfer or any other). While
// one of this customer's PayFast payments is unresolved, a second order
// could mean paying twice, so it is refused. Unresolved means: an attempt
// PayFast has not answered (even after its reservation ended), or a
// payment that arrived and is held for review. It clears only through a
// PayFast notification, an admin's "Confirm not paid" or accepted/resolved
// exception, or a verified lookup. A zero-total order pays nothing and is
// not checked.
export async function assertNoUnresolvedPayment(customerEmail: string, customerId: string | null): Promise<void> {
  const owner: Prisma.OrderWhereInput[] = [{ customerEmail: { equals: customerEmail.trim(), mode: "insensitive" } }];
  if (customerId) owner.push({ customerId });
  const candidates = await prisma.order.findMany({
    where: {
      AND: [
        { OR: owner },
        { OR: [{ checkoutState: CheckoutState.PAYMENT_EXCEPTION }, { paymentAttempts: { some: { status: PaymentAttemptStatus.INITIATED } } }] },
      ],
    },
    select: { id: true, orderNumber: true, checkoutState: true },
    orderBy: { createdAt: "desc" },
    take: 10,
  });
  for (const order of candidates) {
    if (order.checkoutState === CheckoutState.PAYMENT_EXCEPTION) {
      throw new CheckoutLifecycleError(
        `We have received a payment for your earlier order ${order.orderNumber} that our team is checking. To make sure you never pay twice, please contact Seasonedz Group before placing another order.`,
        409
      );
    }
    const latest = await latestAttemptFor(order.id);
    if (latest?.status !== PaymentAttemptStatus.INITIATED) continue;
    const resolution = await settleUncertainAttempt(order, latest);
    if (resolution.outcome === "not_paid") continue;
    throw new CheckoutLifecycleError(
      `Your earlier order ${order.orderNumber} has a PayFast payment we are still waiting to hear about. ${UNCONFIRMED_PAYMENT_MESSAGE}`,
      409
    );
  }
}

export async function isProvisionalCheckoutEnabled(): Promise<boolean> {
  return (await getCheckoutSettings()).provisionalCheckoutEnabled;
}

// --- Background sweeps ------------------------------------------------------------------

export interface ExpirySweepResult {
  examined: number;
  expired: number;
  heldForException: number;
  waitingForLookup: number;
}

export async function runExpirySweep(now: Date = new Date(), lookup?: LookupFn): Promise<ExpirySweepResult> {
  const due = await prisma.order.findMany({
    where: { checkoutState: CheckoutState.AWAITING_PAYMENT, reservationExpiresAt: { lte: now } },
    select: { id: true, orderNumber: true, reservationExpiresAt: true },
    orderBy: { reservationExpiresAt: "asc" },
    take: 50,
  });
  const result: ExpirySweepResult = { examined: due.length, expired: 0, heldForException: 0, waitingForLookup: 0 };

  for (const order of due) {
    const latest = await latestAttemptFor(order.id);
    if (latest?.status === PaymentAttemptStatus.INITIATED) {
      const resolution = await settleUncertainAttempt(order, latest, { now, lookup, force: true });
      if (resolution.outcome === "found") {
        result.heldForException += 1;
        continue;
      }
      if (resolution.outcome !== "not_paid") {
        // Still uncertain. Keep holding the reservation, but not forever:
        // after a further day the stock goes back on sale. The attempt is
        // NOT marked failed, and a payment that still arrives later is
        // recorded as a payment exception.
        const expiredAt = order.reservationExpiresAt?.getTime() ?? now.getTime();
        if (now.getTime() - expiredAt < UNCERTAIN_ATTEMPT_GRACE_MS) {
          result.waitingForLookup += 1;
          continue;
        }
        if (await expireProvisionalOrder(order.id, "Reservation ended. PayFast never confirmed this payment attempt either way, so it is still unconfirmed.", "EXPIRED_UNCONFIRMED", now)) result.expired += 1;
        continue;
      }
    }
    if (await expireProvisionalOrder(order.id, "Reservation period ended without a payment.", "EXPIRED", now)) result.expired += 1;
  }
  return result;
}

export async function runBankTransferReminderSweep(now: Date = new Date()): Promise<{ sent: number }> {
  const settings = await getCheckoutSettings();
  if (!settings.bankTransferRemindersEnabled || !settings.bankTransferRemindersEnabledAt || !env.adminNotificationEmail) return { sent: 0 };
  const cutoff = new Date(now.getTime() - settings.bankTransferReminderDays * 24 * 60 * 60 * 1000);
  const due = await prisma.order.findMany({
    where: {
      paymentMethod: PaymentMethod.BANK_TRANSFER,
      paymentStatus: { not: PaymentStatus.PAID },
      status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
      isTestOrder: false,
      bankTransferReminderSentAt: null,
      createdAt: { gte: settings.bankTransferRemindersEnabledAt, lte: cutoff },
    },
    select: { id: true, orderNumber: true, customerFirstName: true, customerLastName: true, customerEmail: true, customerPhone: true, total: true, createdAt: true },
    take: 20,
  });
  let sent = 0;
  for (const order of due) {
    const claim = await prisma.order.updateMany({ where: { id: order.id, bankTransferReminderSentAt: null }, data: { bankTransferReminderSentAt: now } });
    if (claim.count === 0) continue;
    await recordCheckoutEvent(prisma, { orderId: order.id, type: "BANK_TRANSFER_FOLLOW_UP", message: "Internal bank transfer follow-up reminder sent to the store." });
    void notificationEngine
      .enqueueAndSendNow({
        eventType: "BANK_TRANSFER_FOLLOW_UP",
        templateName: "bank-transfer-follow-up",
        recipientEmail: env.adminNotificationEmail,
        orderNumber: order.orderNumber,
        dedupeKey: `BANK_TRANSFER_FOLLOW_UP:${order.orderNumber}`,
        rendered: renderBankTransferFollowUpEmail({
          orderNumber: order.orderNumber,
          customerName: `${order.customerFirstName} ${order.customerLastName}`.trim(),
          customerEmail: order.customerEmail,
          customerPhone: order.customerPhone,
          total: order.total.toNumber(),
          placedDaysAgo: Math.floor((now.getTime() - order.createdAt.getTime()) / (24 * 60 * 60 * 1000)),
          adminUrl: `${preferredFrontendBaseUrl()}/admin/orders/${encodeURIComponent(order.orderNumber)}`,
        }),
      })
      .catch(() => {});
    sent += 1;
  }
  return { sent };
}

let housekeepingRunning = false;
let lastHousekeepingAt = 0;

export async function runCheckoutHousekeeping(now: Date = new Date()): Promise<void> {
  if (housekeepingRunning) return;
  housekeepingRunning = true;
  lastHousekeepingAt = now.getTime();
  try {
    const expiry = await runExpirySweep(now);
    const reminders = await runBankTransferReminderSweep(now);
    if (expiry.examined || reminders.sent) {
      console.log(`[checkout-housekeeping] examined=${expiry.examined} expired=${expiry.expired} held=${expiry.heldForException} waiting=${expiry.waitingForLookup} bankReminders=${reminders.sent}`);
    }
  } catch (error) {
    console.warn(`[checkout-housekeeping] failed: ${error instanceof Error ? error.message : "unknown error"}`);
  } finally {
    housekeepingRunning = false;
  }
}

// Called from busy request paths (checkout, status checks, Admin lists) so
// expiry still happens promptly if Render's free tier was asleep. Runs at
// most once a minute, never awaited, and only on the production server.
export function triggerOpportunisticHousekeeping(): void {
  if (!isProductionRuntime()) return;
  if (Date.now() - lastHousekeepingAt < OPPORTUNISTIC_THROTTLE_MS) return;
  void runCheckoutHousekeeping();
}

let housekeepingTimer: NodeJS.Timeout | null = null;

// Started once from server.ts. A local development process (which talks to
// the production database) never starts it.
export function startCheckoutHousekeeping(): boolean {
  if (!isProductionRuntime() || housekeepingTimer) return false;
  housekeepingTimer = setInterval(() => void runCheckoutHousekeeping(), HOUSEKEEPING_INTERVAL_MS);
  housekeepingTimer.unref();
  setTimeout(() => void runCheckoutHousekeeping(), 30_000).unref();
  return true;
}

// --- Admin actions --------------------------------------------------------------------

export async function listPaymentExceptions(status: PaymentExceptionStatus | "ALL" = PaymentExceptionStatus.OPEN) {
  const rows = await prisma.paymentException.findMany({
    where: status === "ALL" ? {} : { status },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: { order: { select: { orderNumber: true, customerFirstName: true, customerLastName: true, customerEmail: true, total: true, checkoutState: true, status: true, paymentStatus: true } } },
  });
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    label: EXCEPTION_LABELS[row.type],
    status: row.status,
    attemptReference: row.attemptReference,
    pfPaymentId: row.pfPaymentId,
    amount: row.amount ? row.amount.toNumber() : null,
    detail: row.detail,
    resolutionNote: row.resolutionNote,
    resolvedAt: row.resolvedAt,
    resolvedByAdminEmail: row.resolvedByAdminEmail,
    createdAt: row.createdAt,
    canAcceptPayment: row.status === PaymentExceptionStatus.OPEN && row.order.checkoutState === CheckoutState.PAYMENT_EXCEPTION && (row.type === PaymentExceptionType.PAID_AFTER_EXPIRY || row.type === PaymentExceptionType.PAYMENT_FOUND_WITHOUT_NOTIFICATION),
    order: {
      orderNumber: row.order.orderNumber,
      customerName: `${row.order.customerFirstName} ${row.order.customerLastName}`.trim(),
      customerEmail: row.order.customerEmail,
      total: row.order.total.toNumber(),
      checkoutState: row.order.checkoutState,
      status: row.order.status,
      paymentStatus: row.order.paymentStatus,
    },
  }));
}

export async function countOpenPaymentExceptions(): Promise<number> {
  return prisma.paymentException.count({ where: { status: PaymentExceptionStatus.OPEN } });
}

function requireNote(note: unknown): string {
  const text = typeof note === "string" ? note.trim() : "";
  if (text.length < 3) throw new CheckoutLifecycleError("Please add a short note explaining the decision.", 400);
  return text.slice(0, 1000);
}

// Re-reserves what an expired order had released. Stock must genuinely be
// available (it never goes negative); the coupon is honoured even if it has
// since reached its limit, because the customer already paid that price.
async function reReserveForAcceptedPayment(tx: Tx, orderId: string, orderNumber: string): Promise<string[]> {
  const notes: string[] = [];
  const items = await tx.orderItem.findMany({
    where: { orderId },
    select: { productId: true, variantId: true, quantity: true, productType: true, isPreorderAtPurchase: true, productName: true },
  });
  for (const item of items) {
    if (item.productType === ProductType.DIGITAL || item.isPreorderAtPurchase) continue;
    const result = item.variantId
      ? await tx.productVariant.updateMany({ where: { id: item.variantId, stockQuantity: { gte: item.quantity } }, data: { stockQuantity: { decrement: item.quantity } } })
      : item.productId
        ? await tx.product.updateMany({ where: { id: item.productId, stockQuantity: { gte: item.quantity } }, data: { stockQuantity: { decrement: item.quantity } } })
        : { count: 1 };
    if (result.count === 0) {
      throw new CheckoutLifecycleError(`Not enough stock of "${item.productName}" to fulfil order ${orderNumber}. Adjust the stock first, or resolve this exception without accepting the order (for example after arranging a refund).`, 409);
    }
  }

  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { releasedCouponSnapshot: true } });
  const snapshot = order.releasedCouponSnapshot as null | { couponId: string; customerId: string | null; customerEmail: string; codeSnapshot: string; discountAmountSnapshot: string; freeDeliverySnapshot: boolean };
  if (snapshot) {
    const existing = await tx.couponRedemption.findUnique({ where: { orderId } });
    if (!existing) {
      await tx.coupon.updateMany({ where: { id: snapshot.couponId }, data: { timesRedeemed: { increment: 1 } } });
      await tx.couponRedemption.create({
        data: {
          couponId: snapshot.couponId,
          orderId,
          customerId: snapshot.customerId,
          customerEmail: snapshot.customerEmail,
          codeSnapshot: snapshot.codeSnapshot,
          discountAmountSnapshot: new Prisma.Decimal(snapshot.discountAmountSnapshot),
          freeDeliverySnapshot: snapshot.freeDeliverySnapshot,
        },
      });
      notes.push(`coupon ${snapshot.codeSnapshot} honoured`);
    }
  }

  const commission = await tx.orderAffiliateCommission.findUnique({ where: { orderId }, select: { id: true, status: true, reversalReason: true } });
  if (commission && commission.status === OrderAffiliateCommissionStatus.REVERSED && commission.reversalReason === EXPIRY_RELEASE_REASON) {
    await tx.orderAffiliateCommission.update({ where: { id: commission.id }, data: { status: OrderAffiliateCommissionStatus.PENDING, reversedAt: null, reversalReason: null } });
    notes.push("affiliate commission restored to pending");
  }

  const preorder = await tx.preorderDiscountRedemption.findUnique({ where: { orderId }, select: { id: true, status: true } });
  if (preorder && preorder.status === PreorderDiscountRedemptionStatus.RELEASED) {
    try {
      await tx.preorderDiscountRedemption.update({ where: { id: preorder.id }, data: { status: PreorderDiscountRedemptionStatus.CONSUMED, consumedAt: new Date(), releasedAt: null } });
      notes.push("preorder discount honoured");
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
      notes.push("preorder discount could not be re-marked (the customer has another active one); the paid price is unchanged");
    }
  }
  return notes;
}

export interface AcceptedPaymentResult {
  orderNumber: string;
}

// The admin "accept this payment and confirm the order" action, for a
// payment that arrived after expiry or was found without an ITN.
export async function acceptPaymentException(exceptionId: string, adminEmail: string, rawNote: unknown): Promise<AcceptedPaymentResult> {
  const note = requireNote(rawNote);
  const exception = await prisma.paymentException.findUnique({ where: { id: exceptionId }, include: { order: { select: { id: true, orderNumber: true, checkoutState: true, reservationReleasedAt: true, total: true } } } });
  if (!exception) throw new CheckoutLifecycleError("Payment exception not found.", 404);
  if (exception.status !== PaymentExceptionStatus.OPEN) throw new CheckoutLifecycleError("This exception is already resolved.", 409);
  if (exception.type !== PaymentExceptionType.PAID_AFTER_EXPIRY && exception.type !== PaymentExceptionType.PAYMENT_FOUND_WITHOUT_NOTIFICATION) {
    throw new CheckoutLifecycleError("Only a late or unnotified payment can be accepted as an order. Resolve this one with a note instead.", 400);
  }
  const order = exception.order;
  const now = new Date();

  await prisma.$transaction(
    async (tx) => {
      const claim = await tx.order.updateMany({
        where: { id: order.id, checkoutState: CheckoutState.PAYMENT_EXCEPTION, paymentStatus: { not: PaymentStatus.PAID } },
        data: { checkoutState: CheckoutState.CONFIRMED, paymentStatus: PaymentStatus.PAID, status: OrderStatus.CONFIRMED, reservationExpiresAt: null },
      });
      if (claim.count === 0) throw new CheckoutLifecycleError("This order is no longer waiting for a decision.", 409);

      const notes = order.reservationReleasedAt ? await reReserveForAcceptedPayment(tx, order.id, order.orderNumber) : [];
      if (order.reservationReleasedAt) await tx.order.update({ where: { id: order.id }, data: { reservationReleasedAt: null } });

      await tx.payment.update({
        where: { orderId: order.id },
        data: { status: PaymentStatus.PAID, provider: "PAYFAST", providerReference: exception.pfPaymentId ?? exception.attemptReference ?? order.orderNumber, amount: exception.amount ?? order.total, paidAt: now, failureReason: null },
      });
      if (exception.attemptReference) {
        await tx.paymentAttempt.updateMany({ where: { reference: exception.attemptReference }, data: { status: PaymentAttemptStatus.COMPLETE, pfPaymentId: exception.pfPaymentId, resolvedAt: now, resolvedBy: adminEmail } });
      }
      await tx.paymentException.update({ where: { id: exception.id }, data: { status: PaymentExceptionStatus.RESOLVED, resolutionNote: `Payment accepted and order confirmed. ${note}`, resolvedAt: now, resolvedByAdminEmail: adminEmail } });
      await recordCheckoutEvent(tx, { orderId: order.id, type: "LATE_PAYMENT_ACCEPTED", message: `Payment accepted by ${adminEmail}${notes.length ? ` (${notes.join("; ")})` : ""}. ${note}`, attemptReference: exception.attemptReference });
    },
    { timeout: 20000 }
  );

  const { afterProvisionalOrderConfirmed } = await import("./checkoutConfirmation.service.js");
  await afterProvisionalOrderConfirmed(order.orderNumber);
  return { orderNumber: order.orderNumber };
}

// Resolve without confirming an order (for example after a refund was
// arranged by hand). Never refunds anything itself.
export async function resolvePaymentException(exceptionId: string, adminEmail: string, rawNote: unknown): Promise<void> {
  const note = requireNote(rawNote);
  const exception = await prisma.paymentException.findUnique({ where: { id: exceptionId }, include: { order: { select: { id: true, orderNumber: true, checkoutState: true } } } });
  if (!exception) throw new CheckoutLifecycleError("Payment exception not found.", 404);
  if (exception.status !== PaymentExceptionStatus.OPEN) throw new CheckoutLifecycleError("This exception is already resolved.", 409);
  const now = new Date();

  await prisma.$transaction(
    async (tx) => {
      const updated = await tx.paymentException.updateMany({ where: { id: exception.id, status: PaymentExceptionStatus.OPEN }, data: { status: PaymentExceptionStatus.RESOLVED, resolutionNote: note, resolvedAt: now, resolvedByAdminEmail: adminEmail } });
      if (updated.count === 0) throw new CheckoutLifecycleError("This exception is already resolved.", 409);
      await recordCheckoutEvent(tx, { orderId: exception.orderId, type: "EXCEPTION_RESOLVED", message: `Resolved by ${adminEmail} without confirming an order: ${note}`, attemptReference: exception.attemptReference });

      // When the last open exception of a held order is resolved this way,
      // the order ends as expired and anything still reserved is released.
      if (exception.order.checkoutState === CheckoutState.PAYMENT_EXCEPTION) {
        const stillOpen = await tx.paymentException.count({ where: { orderId: exception.orderId, status: PaymentExceptionStatus.OPEN } });
        if (stillOpen === 0) {
          await tx.order.updateMany({ where: { id: exception.orderId, checkoutState: CheckoutState.PAYMENT_EXCEPTION }, data: { checkoutState: CheckoutState.EXPIRED } });
          const claim = await tx.order.updateMany({ where: { id: exception.orderId, reservationReleasedAt: null }, data: { reservationReleasedAt: now } });
          if (claim.count > 0) await releaseReservedResources(tx, exception.order, EXPIRY_RELEASE_REASON);
        }
      }
    },
    { timeout: 20000 }
  );
}

// An admin who has checked the PayFast dashboard can settle an uncertain
// attempt as not paid, which lets the customer try again.
export async function confirmAttemptNotPaid(reference: string, adminEmail: string, rawNote: unknown): Promise<void> {
  const note = requireNote(rawNote);
  const attempt = await prisma.paymentAttempt.findUnique({ where: { reference } });
  if (!attempt) throw new CheckoutLifecycleError("Payment attempt not found.", 404);
  const updated = await prisma.paymentAttempt.updateMany({
    where: { id: attempt.id, status: PaymentAttemptStatus.INITIATED },
    data: { status: PaymentAttemptStatus.NOT_PAID_CONFIRMED, resolvedAt: new Date(), resolvedBy: adminEmail },
  });
  if (updated.count === 0) throw new CheckoutLifecycleError("Only an attempt that is still unconfirmed can be marked as not paid.", 409);
  await recordCheckoutEvent(prisma, { orderId: attempt.orderId, type: "ADMIN_NOT_PAID", message: `Confirmed as not paid by ${adminEmail} after checking PayFast: ${note}`, attemptReference: reference });
}

export async function setTestOrder(orderNumber: string, isTest: boolean, rawNote: unknown, adminEmail: string): Promise<void> {
  const note = requireNote(rawNote);
  const order = await prisma.order.findUnique({ where: { orderNumber }, select: { id: true } });
  if (!order) throw new CheckoutLifecycleError("Order not found.", 404);
  await prisma.order.update({
    where: { id: order.id },
    data: isTest ? { isTestOrder: true, testMarkedAt: new Date(), testMarkedByAdminEmail: adminEmail, testNote: note } : { isTestOrder: false, testMarkedAt: new Date(), testMarkedByAdminEmail: adminEmail, testNote: `Unmarked: ${note}` },
  });
  await recordCheckoutEvent(prisma, { orderId: order.id, type: isTest ? "TEST_MARKED" : "TEST_UNMARKED", message: `${isTest ? "Marked as an internal test order" : "No longer marked as a test order"} by ${adminEmail}: ${note}` });
}

export async function getOrderCheckoutDetail(orderNumber: string) {
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    select: {
      id: true,
      checkoutState: true,
      reservationExpiresAt: true,
      reservationReleasedAt: true,
      isTestOrder: true,
      testMarkedAt: true,
      testMarkedByAdminEmail: true,
      testNote: true,
      bankTransferReminderSentAt: true,
      paymentAttempts: { orderBy: { sequence: "asc" } },
      checkoutEvents: { orderBy: { createdAt: "asc" }, take: 200 },
      paymentExceptions: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!order) return null;
  return {
    checkoutState: order.checkoutState,
    reservationExpiresAt: order.reservationExpiresAt,
    reservationReleasedAt: order.reservationReleasedAt,
    isTestOrder: order.isTestOrder,
    testMarkedAt: order.testMarkedAt,
    testMarkedByAdminEmail: order.testMarkedByAdminEmail,
    testNote: order.testNote,
    bankTransferReminderSentAt: order.bankTransferReminderSentAt,
    attempts: order.paymentAttempts.map((a) => ({ reference: a.reference, sequence: a.sequence, status: a.status, amount: a.amount.toNumber(), pfPaymentId: a.pfPaymentId, initiatedAt: a.initiatedAt, returnedAt: a.returnedAt, cancelReturnedAt: a.cancelReturnedAt, resolvedAt: a.resolvedAt, resolvedBy: a.resolvedBy })),
    events: order.checkoutEvents.map((e) => ({ type: e.type, message: e.message, attemptReference: e.attemptReference, createdAt: e.createdAt })),
    exceptions: order.paymentExceptions.map((x) => ({ id: x.id, type: x.type, label: EXCEPTION_LABELS[x.type], status: x.status, detail: x.detail, createdAt: x.createdAt, resolutionNote: x.resolutionNote })),
  };
}

// Admin "Abandoned checkouts": provisional orders that expired, plus
// checkout details captured without any order (customer left before
// paying). Read-only; no reminder emails are sent (owner decision).
export async function listAbandonedCheckouts(days = 30) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const [expiredOrders, intents] = await Promise.all([
    prisma.order.findMany({
      where: { checkoutState: CheckoutState.EXPIRED, isTestOrder: false, createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: { orderNumber: true, customerFirstName: true, customerLastName: true, customerEmail: true, total: true, createdAt: true, reservationReleasedAt: true, _count: { select: { items: true } } },
    }),
    prisma.checkoutIntent.findMany({
      where: { createdAt: { gte: since }, status: { in: ["ACTIVE", "REMINDED", "EXPIRED"] } },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: { id: true, email: true, customerId: true, cartSnapshot: true, status: true, createdAt: true, updatedAt: true },
    }),
  ]);
  return {
    expiredOrders: expiredOrders.map((o) => ({ orderNumber: o.orderNumber, customerName: `${o.customerFirstName} ${o.customerLastName}`.trim(), customerEmail: o.customerEmail, total: o.total.toNumber(), itemLines: o._count.items, createdAt: o.createdAt, releasedAt: o.reservationReleasedAt })),
    checkoutIntents: intents.map((i) => ({
      id: i.id,
      email: i.email,
      registered: Boolean(i.customerId),
      itemCount: Array.isArray(i.cartSnapshot) ? (i.cartSnapshot as Array<{ quantity?: number }>).reduce((sum, line) => sum + (Number(line?.quantity) || 0), 0) : 0,
      status: i.status,
      createdAt: i.createdAt,
      lastActivityAt: i.updatedAt,
    })),
    reminderEmailsEnabled: false,
  };
}
