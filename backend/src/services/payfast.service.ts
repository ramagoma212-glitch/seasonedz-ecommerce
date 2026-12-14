// PayFast payment initiation (Milestone 21), ITN/payment verification
// (Milestone 22), and source verification hardening (Version 4,
// Milestone 29).
//
// initiatePayfastPayment() prepares the exact form fields + signature
// a frontend can POST to redirect a customer to PayFast's sandbox or
// production payment page. It never marks an order as paid.
//
// processPayfastNotification() is the only code path in this backend
// allowed to mark an order as paid — and only after verifying the
// notification really came from PayFast (signature, and optionally
// source IP + PayFast server confirmation — see below) and really
// matches the order it claims to (amount, order lookup). A browser
// redirect back from PayFast (return_url/cancel_url) is never treated
// as proof of anything here; those exist purely for customer
// navigation and are handled entirely by the frontend.
//
// Every field/amount used in both directions is sourced from the
// backend's own Order record — never from anything a client sends —
// so the amount PayFast is asked to charge (and later asked to
// confirm) always matches what was actually verified at checkout.
//
// PAYFAST_SOURCE_VERIFICATION_MODE and PAYFAST_VALIDATE_SERVER (both
// default to their safest no-op setting) add two further, independent
// checks on top of the above — never instead of it. See
// backend/VERSION_4_PAYFAST_SOURCE_VERIFICATION.md and
// VERSION_5_PAYFAST_VERIFICATION_STRATEGY_UPDATE.md.
//
// Version 5, Milestone 34: initiatePayfastPayment() takes an optional
// `context` ("checkout" | "retry") distinguishing checkout's own first
// attempt from a later customer-initiated retry — see
// initiationEligibleStatuses below and VERSION_5_RETRY_PENDING_RISK_FIX.md.

import type { Request } from "express";
import { OrderStatus, PaymentMethod, PaymentStatus, Prisma, ProductType } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { payfastConfig } from "../config/payfast.js";
import { env } from "../config/env.js";
import { generatePayfastSignature, verifyPayfastSignature } from "../utils/payfastSignature.js";
import { verifyPayfastSource } from "../utils/payfastSourceVerification.js";
import { validateWithPayfastServer } from "../utils/payfastServerValidation.js";
import { renderPaymentConfirmedEmail, renderPaymentFailedOrCancelledEmail } from "./email/emailTemplates.js";
import type { OrderEmailData } from "./email/email.types.js";
import { prepareFulfilmentForPaidOrder } from "./packaging.service.js";
import { createGuestDownloadToken } from "./digitalDownload.service.js";
import { preferredFrontendBaseUrl } from "../utils/frontendUrl.js";
import * as notificationEngine from "./notificationEngine.service.js";
import { scheduleProductReviewRequestForDigitalOrder } from "./productReviewRequest.service.js";
import { consumePreorderDiscountRedemption } from "./preorderDiscountRedemption.service.js";
import { CheckoutState, PaymentAttemptStatus, PaymentExceptionType } from "@prisma/client";
import {
  attemptReference,
  checkoutTokenMatches,
  expireProvisionalOrder,
  getCheckoutSettings,
  latestAttemptFor,
  parsePaymentReference,
  raisePaymentException,
  recordCheckoutEvent,
  retryStateFor,
  sendPaymentExceptionAlert,
} from "./checkoutLifecycle.service.js";
import { afterProvisionalOrderConfirmed } from "./checkoutConfirmation.service.js";

// Version 5, Milestone 35: the only logging this module does — deliberately
// narrow. Allowed: order number, which check ran, its configured mode,
// and a pass/fail result plus a coarse reason category. Never allowed:
// raw PayFast payload, passphrase, merchant key, signature string, or
// any customer contact/address detail — none of those are ever passed
// to this function, by construction, not just by convention.
function logPayfastVerificationEvent(
  orderNumber: string,
  check: "sourceVerification" | "serverValidation",
  mode: string,
  passed: boolean,
  reason: string
): void {
  console.log(`[PayFast] order=${orderNumber} check=${check} mode=${mode} result=${passed ? "pass" : "fail"} reason=${reason}`);
}

// Shared by both payment initiation (Milestone 21) and ITN
// verification (Milestone 22) — both are "something about this
// payment request/notification is invalid" errors reported the same
// way (a message + an HTTP status code the controller maps directly).
export class PaymentError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "PaymentError";
    this.statusCode = statusCode;
  }
}

export interface PayfastInitiationResult {
  processUrl: string;
  method: "POST";
  fields: Record<string, string>;
}

// Used only by processPayfastNotification's "COMPLETE" guard — an ITN
// must be able to confirm a payment regardless of which initiation
// path started it: checkout's own first attempt (order still PENDING)
// or a customer retry (order FAILED/CANCELLED, and still FAILED/
// CANCELLED right up until this ITN arrives — see
// initiatePayfastPayment, which never touches order.paymentStatus).
// PAID and REFUNDED are deliberately excluded: a paid or refunded order
// is never re-chargeable.
const PAYFAST_COMPLETABLE_STATUSES: PaymentStatus[] = [PaymentStatus.PENDING, PaymentStatus.FAILED, PaymentStatus.CANCELLED];

// Version 5, Milestone 34: initiation eligibility is no longer one
// flat list. Checkout's own first attempt (immediately after creating
// a fresh PAYFAST order, which always starts PENDING) is a
// fundamentally different call than a customer-initiated retry from a
// payment-status page later — allowing PENDING to retry was exactly
// the duplicate-payment risk this milestone removes. See
// VERSION_5_RETRY_PENDING_RISK_FIX.md.
//
// "checkout" may only initiate a PENDING order — that's the one state
// a freshly-created order can be in. "retry" (and any other/missing
// context — see initiatePayfastPayment) may only initiate a FAILED or
// CANCELLED order, never PENDING: a still-PENDING order's first
// attempt might still complete, and starting a second one in parallel
// is exactly the race this fix closes.
export type PayfastInitiationContext = "checkout" | "retry";

const CHECKOUT_ELIGIBLE_STATUSES: PaymentStatus[] = [PaymentStatus.PENDING];
const RETRY_ELIGIBLE_STATUSES: PaymentStatus[] = [PaymentStatus.FAILED, PaymentStatus.CANCELLED];

function initiationEligibleStatuses(context: PayfastInitiationContext | undefined): PaymentStatus[] {
  // Anything other than the literal "checkout" — missing, "retry", or
  // any unrecognized value — safely defaults to the stricter retry set.
  // Only an explicit "checkout" ever unlocks initiating a PENDING order.
  return context === "checkout" ? CHECKOUT_ELIGIBLE_STATUSES : RETRY_ELIGIBLE_STATUSES;
}

// The configured return_url/cancel_url point at this frontend's
// hash-based router (e.g. "http://localhost:5173/#/payment-success"),
// so the payment-success/payment-cancelled pages (Milestone 23) know
// which order to look up. A plain query string appended before the
// "#" would never reach the router at all (everything after "#" is a
// fragment the browser never sends to a server, and the SPA itself
// only ever reads its own route/query out of that fragment) — so the
// order number must be appended *inside* the fragment instead. Simple
// string concatenation is enough: whatever comes after "#" is just a
// string our own router.js parses (path, then "?", then query) — it
// isn't interpreted by the browser, so there's no real URL-parsing
// rule to violate here, unlike a normal (non-fragment) query string.
function appendOrderNumberToUrl(baseUrl: string | undefined, orderNumber: string): string | undefined {
  if (!baseUrl) return undefined;
  const separator = baseUrl.includes("?") ? "&" : "?";
  return `${baseUrl}${separator}orderNumber=${encodeURIComponent(orderNumber)}`;
}

export async function initiatePayfastPayment(orderNumber: string, context?: PayfastInitiationContext, checkoutToken?: unknown): Promise<PayfastInitiationResult> {
  if (!payfastConfig.enabled) {
    throw new PaymentError("PayFast payments are not enabled.", 503);
  }

  const order = await prisma.order.findUnique({
    where: { orderNumber },
    include: { items: true },
  });

  if (!order) {
    throw new PaymentError(`Order not found: ${orderNumber}`, 404);
  }

  if (order.paymentMethod !== PaymentMethod.PAYFAST) {
    throw new PaymentError("This order was not created for PayFast payment.", 400);
  }

  if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.REFUNDED) {
    throw new PaymentError("This order has been cancelled or refunded and cannot be paid.", 400);
  }

  // Milestone 207: a provisional checkout has its own, stricter rules.
  if (order.checkoutState) {
    return initiateProvisionalAttempt(order, checkoutToken);
  }

  // Version 5, Milestone 34: eligibility now depends on context — see
  // initiationEligibleStatuses above. This never creates a new Payment
  // row (the update below reuses the existing one) and never touches
  // stock (already decremented once, at order creation).
  const eligibleStatuses = initiationEligibleStatuses(context);
  if (!eligibleStatuses.includes(order.paymentStatus)) {
    if (context !== "checkout" && order.paymentStatus === PaymentStatus.PENDING) {
      // The specific, customer-facing case this milestone targets: a
      // first attempt is still genuinely in flight. Never phrased as an
      // error — retrying later is exactly what we want the customer to
      // do, just not yet.
      throw new PaymentError(
        "Your payment is still being verified. Please wait a few minutes before trying again or contact Seasonedz Group.",
        400
      );
    }
    throw new PaymentError("This order's payment has already been processed.", 400);
  }

  if (order.total.lte(0)) {
    throw new PaymentError("Order total must be greater than zero.", 400);
  }

  // payfastConfig.enabled === true means config/env.ts already verified
  // these are all set at startup — this check only narrows the types
  // for TypeScript and guards against the config module ever changing.
  if (!payfastConfig.merchantId || !payfastConfig.merchantKey || !payfastConfig.returnUrl || !payfastConfig.cancelUrl || !payfastConfig.notifyUrl) {
    throw new PaymentError("PayFast is not fully configured.", 503);
  }

  const itemCount = order.items.reduce((sum, item) => sum + item.quantity, 0);

  // Insertion order matters here — it must match the order the same
  // fields are later rendered into a <form> and submitted to PayFast,
  // since the signature is computed over this exact sequence.
  const fields: Record<string, string | undefined> = {
    merchant_id: payfastConfig.merchantId,
    merchant_key: payfastConfig.merchantKey,
    return_url: appendOrderNumberToUrl(payfastConfig.returnUrl, order.orderNumber),
    cancel_url: appendOrderNumberToUrl(payfastConfig.cancelUrl, order.orderNumber),
    notify_url: payfastConfig.notifyUrl,
    name_first: order.customerFirstName,
    name_last: order.customerLastName,
    email_address: order.customerEmail,
    cell_number: order.customerPhone || undefined,
    m_payment_id: order.orderNumber,
    amount: order.total.toFixed(2),
    item_name: `Seasonedz Group Order ${order.orderNumber}`,
    item_description: `${itemCount} item(s), Seasonedz Group order ${order.orderNumber}`,
  };

  const signature = generatePayfastSignature(fields, payfastConfig.passphrase);

  const submittedFields: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== "") submittedFields[key] = value;
  }
  submittedFields.signature = signature;

  // Record that a PayFast payment attempt was prepared for this order
  // — paymentStatus stays PENDING and stock is untouched. Only a
  // verified ITN (later milestone) may ever move paymentStatus to PAID.
  await prisma.payment.update({
    where: { orderId: order.id },
    data: {
      provider: "PAYFAST",
      providerReference: order.orderNumber,
    },
  });

  return {
    processUrl: payfastConfig.processUrl,
    method: "POST",
    fields: submittedFields,
  };
}

// ---------------------------------------------------------------------------
// Milestone 207: provisional checkout payment attempts.
// ---------------------------------------------------------------------------
//
// Each attempt gets its own unique m_payment_id ("<orderNumber>-A<n>"), so
// every PayFast payment and ITN can be traced to exactly one attempt. A new
// attempt is only allowed while nothing earlier is financially uncertain,
// and only with the customer's own checkout token.

type OrderForInitiation = Prisma.OrderGetPayload<{ include: { items: true } }>;

function buildPayfastFields(order: OrderForInitiation, mPaymentId: string): Record<string, string> {
  if (!payfastConfig.merchantId || !payfastConfig.merchantKey || !payfastConfig.returnUrl || !payfastConfig.cancelUrl || !payfastConfig.notifyUrl) {
    throw new PaymentError("PayFast is not fully configured.", 503);
  }
  const itemCount = order.items.reduce((sum, item) => sum + item.quantity, 0);
  // Same field order as legacy initiation; only m_payment_id differs.
  const fields: Record<string, string | undefined> = {
    merchant_id: payfastConfig.merchantId,
    merchant_key: payfastConfig.merchantKey,
    return_url: appendOrderNumberToUrl(payfastConfig.returnUrl, order.orderNumber),
    cancel_url: appendOrderNumberToUrl(payfastConfig.cancelUrl, order.orderNumber),
    notify_url: payfastConfig.notifyUrl,
    name_first: order.customerFirstName,
    name_last: order.customerLastName,
    email_address: order.customerEmail,
    cell_number: order.customerPhone || undefined,
    m_payment_id: mPaymentId,
    amount: order.total.toFixed(2),
    item_name: `Seasonedz Group Order ${order.orderNumber}`,
    item_description: `${itemCount} item(s), Seasonedz Group order ${order.orderNumber}`,
  };
  const signature = generatePayfastSignature(fields, payfastConfig.passphrase);
  const submittedFields: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== "") submittedFields[key] = value;
  }
  submittedFields.signature = signature;
  return submittedFields;
}

async function initiateProvisionalAttempt(order: OrderForInitiation, checkoutToken: unknown): Promise<PayfastInitiationResult> {
  // Same answer as an unknown order: a guessed order number reveals nothing.
  if (!checkoutTokenMatches(order.checkoutTokenHash, checkoutToken)) {
    throw new PaymentError(`Order not found: ${order.orderNumber}`, 404);
  }
  if (order.checkoutState !== CheckoutState.AWAITING_PAYMENT) {
    const latest = await latestAttemptFor(order.id);
    throw new PaymentError(retryStateFor(order, latest).reason, 409);
  }
  if (order.total.lte(0)) throw new PaymentError("Order total must be greater than zero.", 400);

  const now = new Date();
  if (order.reservationExpiresAt && order.reservationExpiresAt <= now) {
    const latest = await latestAttemptFor(order.id);
    if (!latest || retryStateFor(order, latest).canStartNewPayment) {
      await expireProvisionalOrder(order.id, "Reservation period ended before payment was started.", "EXPIRED");
      throw new PaymentError("This checkout has expired. Your cart is still saved, so please check out again.", 409);
    }
  }

  const settings = await getCheckoutSettings();
  let reference = "";
  try {
    await prisma.$transaction(async (tx) => {
      const latest = await latestAttemptFor(order.id, tx);
      const retry = retryStateFor(order, latest);
      if (!retry.canStartNewPayment) throw new PaymentError(retry.reason, 409);
      const sequence = (latest?.sequence ?? 0) + 1;
      reference = attemptReference(order.orderNumber, sequence);
      // The unique (orderId, sequence) pair makes two simultaneous
      // initiations for the same order impossible: one fails here.
      await tx.paymentAttempt.create({ data: { orderId: order.id, reference, sequence, amount: order.total } });
      const extended = new Date(now.getTime() + settings.reservationMinutes * 60 * 1000);
      if (!order.reservationExpiresAt || order.reservationExpiresAt < extended) {
        await tx.order.updateMany({ where: { id: order.id, checkoutState: CheckoutState.AWAITING_PAYMENT }, data: { reservationExpiresAt: extended } });
      }
      await tx.payment.update({ where: { orderId: order.id }, data: { provider: "PAYFAST", providerReference: reference } });
      await recordCheckoutEvent(tx, { orderId: order.id, type: "ATTEMPT_STARTED", message: `Payment attempt ${sequence} sent to PayFast.`, attemptReference: reference });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new PaymentError("A payment for this order has just been started. Please wait a moment.", 409);
    }
    throw error;
  }

  return { processUrl: payfastConfig.processUrl, method: "POST", fields: buildPayfastFields(order, reference) };
}

// ---------------------------------------------------------------------------
// ITN (Instant Transaction Notification) verification — Milestone 22.
// ---------------------------------------------------------------------------
//
// This is the *only* place in the backend allowed to set
// paymentStatus: PAID. A customer's browser being redirected back to
// return_url proves nothing — it's just navigation, and PayFast itself
// documents that the ITN (a separate server-to-server POST to
// notify_url) is the only trustworthy confirmation of a payment
// outcome. Every check below exists to make sure this POST really came
// from PayFast and really matches the order it claims to.

function fieldAsString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

export interface PayfastNotifyResult {
  message: string;
}

// Version 7, Milestone 117: maps the raw Order row already loaded
// above (customerFirstName/deliveryStreetAddress/etc. are the Order
// model's own columns, already present with zero extra query needed)
// onto the small OrderEmailData shape the payment-confirmed/failed
// templates need. `items` is deliberately empty — neither template
// renders order line items, and this deliberately doesn't add an
// `include: { items: true }` to the sensitive, already-audited order
// lookup above just to populate a field nothing here reads.
//
// Version 7, Milestone 152: `hasDigitalItems`/`guestDownloadUrl` are
// passed in separately (computed by the caller, which already knows
// whether this order has digital items and whether a guest token was
// generated) rather than derived here — keeps this function's own
// input shape unchanged for every other caller/case (FAILED/CANCELLED
// never need either field).
function toPaymentOrderEmailData(
  order: {
    orderNumber: string;
    customerFirstName: string;
    customerLastName: string;
    customerEmail: string;
    customerPhone: string;
    total: Prisma.Decimal;
    paymentStatus: PaymentStatus;
    paymentMethod: PaymentMethod;
    deliveryMethod: string;
    deliveryFee: Prisma.Decimal;
    collectionCity: string | null;
    deliveryStreetAddress: string | null;
    deliverySuburb: string | null;
    deliveryCity: string | null;
    deliveryProvince: string | null;
    deliveryPostalCode: string | null;
    deliveryNotes: string | null;
    containsPreorder: boolean;
    latestPreorderReleaseAt: Date | null;
  },
  digital?: { hasDigitalItems: boolean; guestDownloadUrl?: string }
): OrderEmailData {
  return {
    orderNumber: order.orderNumber,
    customerFirstName: order.customerFirstName,
    customerLastName: order.customerLastName,
    customerEmail: order.customerEmail,
    customerPhone: order.customerPhone,
    total: order.total.toNumber(),
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    items: [],
    deliveryMethod: order.deliveryMethod,
    deliveryFee: order.deliveryFee.toNumber(),
    collectionCity: order.collectionCity,
    deliveryStreetAddress: order.deliveryStreetAddress,
    deliverySuburb: order.deliverySuburb,
    deliveryCity: order.deliveryCity,
    deliveryProvince: order.deliveryProvince,
    deliveryPostalCode: order.deliveryPostalCode,
    deliveryNotes: order.deliveryNotes,
    containsPreorder: order.containsPreorder,
    latestPreorderReleaseAt: order.latestPreorderReleaseAt,
    hasDigitalItems: digital?.hasDigitalItems,
    guestDownloadUrl: digital?.guestDownloadUrl,
  };
}

// `req` is used only for source verification (Step 5 below), when
// PAYFAST_SOURCE_VERIFICATION_MODE isn't "off" — passed through from
// the controller rather than reconstructed here, since Express's
// Request is what actually carries the resolved req.ip (see app.ts's
// TRUST_PROXY handling and utils/payfastSourceVerification.ts).
export async function processPayfastNotification(rawBody: Record<string, unknown>, req: Request): Promise<PayfastNotifyResult> {
  if (!payfastConfig.enabled) {
    throw new PaymentError("PayFast payments are not enabled.", 503);
  }

  // --- Step 1: basic field presence (Milestone 22, task 5) -----------------
  // amount_fee/amount_net/item_name/email_address are also present on a
  // real PayFast ITN (task 4 lists them for completeness) but aren't
  // read here: there's no schema field to store them in yet (see the
  // Milestone 19 audit's "providerPayload" discussion), and none of
  // them are needed for the verification/eligibility logic below.
  const mPaymentId = fieldAsString(rawBody.m_payment_id);
  const paymentStatusRaw = fieldAsString(rawBody.payment_status);
  const amountGrossRaw = fieldAsString(rawBody.amount_gross);
  const signature = fieldAsString(rawBody.signature);
  const merchantId = fieldAsString(rawBody.merchant_id);
  const pfPaymentId = fieldAsString(rawBody.pf_payment_id);

  const missingFields: string[] = [];
  if (!mPaymentId) missingFields.push("m_payment_id");
  if (!paymentStatusRaw) missingFields.push("payment_status");
  if (!amountGrossRaw) missingFields.push("amount_gross");
  if (!signature) missingFields.push("signature");
  if (!merchantId) missingFields.push("merchant_id");

  if (missingFields.length > 0) {
    throw new PaymentError(`Missing required PayFast notification field(s): ${missingFields.join(", ")}`, 400);
  }

  // Non-null: the check above already confirmed every one of these is
  // present — asserted here so TypeScript's control-flow analysis
  // (which doesn't follow "pushed to an array, therefore defined")
  // doesn't require repeating the same runtime check.
  const verifiedSignature = signature as string;
  const verifiedAmountGrossRaw = amountGrossRaw as string;

  if (merchantId !== payfastConfig.merchantId) {
    throw new PaymentError("PayFast merchant ID does not match.", 400);
  }

  // --- Step 2: signature verification (task 6) ------------------------------
  // Signed over every field PayFast actually posted (in the order it
  // posted them), minus "signature" itself — never just the subset of
  // fields read above, since PayFast signs the whole notification.
  const signatureFields: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(rawBody)) {
    if (key === "signature") continue;
    signatureFields[key] = typeof value === "string" ? value : undefined;
  }

  const signatureValid = verifyPayfastSignature(signatureFields, verifiedSignature, payfastConfig.passphrase);
  if (!signatureValid) {
    // 403, not 400: this specifically means "we can't verify this
    // request actually came from PayFast" — distinct from an
    // otherwise-well-formed request with a business-rule problem.
    throw new PaymentError("Invalid PayFast signature.", 403);
  }

  let amountGross: Prisma.Decimal;
  try {
    amountGross = new Prisma.Decimal(verifiedAmountGrossRaw);
  } catch {
    throw new PaymentError("amount_gross is not a valid number.", 400);
  }

  // --- Step 3: order lookup + amount verification (task 7) -----------------
  // Version 7, Milestone 152: `items` (productType only) added so the
  // COMPLETE branch below can tell whether this order has any digital
  // line items, without a second query — every other branch (FAILED/
  // CANCELLED/default) simply never reads it.
  // Milestone 207: m_payment_id is either a per-attempt reference
  // ("<orderNumber>-A<n>") or, for every legacy order and any ITN still in
  // flight during deployment, the bare order number.
  const parsedReference = parsePaymentReference(mPaymentId as string);
  let order = await prisma.order.findUnique({
    where: { orderNumber: parsedReference.orderNumber },
    include: { payment: true, items: { select: { productType: true } } },
  });
  if (!order && parsedReference.sequence !== null) {
    // An order number that itself ends in "-A<digits>" would be read as an
    // attempt reference; fall back to an exact match before giving up.
    order = await prisma.order.findUnique({
      where: { orderNumber: mPaymentId },
      include: { payment: true, items: { select: { productType: true } } },
    });
  }

  if (!order) {
    throw new PaymentError(`Order not found: ${mPaymentId}`, 404);
  }

  const attempt = order.orderNumber !== mPaymentId ? await prisma.paymentAttempt.findUnique({ where: { reference: mPaymentId as string } }) : null;
  if (order.orderNumber !== mPaymentId && (!attempt || attempt.orderId !== order.id)) {
    throw new PaymentError(`Payment attempt not found: ${mPaymentId}`, 404);
  }

  // Must match exactly — comparing as Decimal (not strings) so
  // "918", "918.0" and "918.00" are all correctly treated as equal.
  if (!amountGross.eq(order.total)) {
    throw new PaymentError("Amount does not match the order total on record.", 400);
  }

  // --- Step 4: eligibility (task 8) -----------------------------------------
  if (order.paymentMethod !== PaymentMethod.PAYFAST) {
    throw new PaymentError("This order was not created for PayFast payment.", 400);
  }

  if (!order.payment) {
    throw new PaymentError("This order has no payment record.", 400);
  }

  if (order.payment.provider !== null && order.payment.provider !== "PAYFAST") {
    throw new PaymentError("This order's payment was not processed via PayFast.", 400);
  }

  // Milestone 207: a cancelled or refunded order is no longer rejected
  // here. Its notification is still fully verified below, and then a
  // completed payment is recorded as a payment exception (see Step 6b)
  // instead of being refused, so no genuine payment is ever lost.

  // --- Step 5: source verification (Version 4, Milestone 29; mode-based since Version 5, Milestone 35) ---
  // "off" (default via legacy PAYFAST_VERIFY_SOURCE=false/unset): this
  // step doesn't run at all — existing behaviour from Milestone 22 is
  // preserved exactly. "monitor": runs the check and logs the outcome,
  // but a failure never blocks — every other check (signature/
  // merchant/amount/server validation/idempotency) still fully
  // applies. "enforce" (default via legacy PAYFAST_VERIFY_SOURCE=true):
  // a source that doesn't resolve back to one of PayFast's own domains
  // is a hard rejection, exactly like the old PAYFAST_VERIFY_SOURCE=true.
  // See utils/payfastSourceVerification.ts for why this can only be
  // meaningfully proven against real PayFast traffic, not crafted local
  // requests, and VERSION_5_PAYFAST_VERIFICATION_STRATEGY_UPDATE.md for
  // why "monitor" exists as a safer step before "enforce".
  if (env.payfastSourceVerificationMode !== "off") {
    const sourceOutcome = await verifyPayfastSource(req, payfastConfig.mode);
    logPayfastVerificationEvent(order.orderNumber, "sourceVerification", env.payfastSourceVerificationMode, sourceOutcome.passed, sourceOutcome.reason);

    if (!sourceOutcome.passed && env.payfastSourceVerificationMode === "enforce") {
      // 403: the same "we can't verify this actually came from
      // PayFast" class of failure as the signature check above.
      throw new PaymentError("PayFast source verification failed.", 403);
    }
    // "monitor" + failed: deliberately falls through — logged above,
    // never blocks.
  }

  // --- Step 6: server validation (Version 4, Milestone 29 — off by default) ---
  // Disabled (the default): skipped entirely. Enabled: PayFast's own
  // "VALID"/"INVALID" confirmation is required before trusting this
  // notification — see utils/payfastServerValidation.ts. A network
  // failure or timeout talking to PayFast is treated exactly the same
  // as an explicit "INVALID", never as a pass. Required (documentation,
  // not enforced here) before PAYFAST_ENABLED can be considered
  // production-ready — see VERSION_5_PAYFAST_VERIFICATION_STRATEGY_UPDATE.md.
  if (env.payfastValidateServer) {
    const serverValid = await validateWithPayfastServer(rawBody, payfastConfig.mode);
    logPayfastVerificationEvent(order.orderNumber, "serverValidation", "enforce", serverValid, serverValid ? "matched" : "not_valid");

    if (!serverValid) {
      // 400, not 403: PayFast's own infrastructure was reachable and
      // responded — this is "the data didn't check out", the same
      // class of failure as the amount/merchant-ID checks above,
      // distinct from "we couldn't verify this is from PayFast" at
      // all (signature/source, which are 403).
      throw new PaymentError("PayFast server validation failed.", 400);
    }
  }

  // --- Step 6b (Milestone 207): cancelled/refunded orders, provisional orders ---
  const providerReferenceForException = (pfPaymentId || mPaymentId) as string;
  if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.REFUNDED) {
    if (paymentStatusRaw !== "COMPLETE") {
      return { message: "Order is cancelled or refunded; notification acknowledged without changes." };
    }
    const detail = `PayFast reported a completed payment (${pfPaymentId ?? "no PayFast id"}, R${amountGross.toFixed(2)}) for order ${order.orderNumber}, which is ${order.status.toLowerCase()}. The money was received. Decide whether to reinstate the order or arrange a refund. Nothing was done automatically.`;
    const raised = await raisePaymentException(prisma, {
      orderId: order.id,
      orderNumber: order.orderNumber,
      type: PaymentExceptionType.PAID_AFTER_CANCELLATION,
      attemptReference: attempt?.reference ?? null,
      pfPaymentId: pfPaymentId ?? null,
      amount: amountGross,
      detail,
    });
    if (attempt) await prisma.paymentAttempt.updateMany({ where: { id: attempt.id, status: { not: PaymentAttemptStatus.COMPLETE } }, data: { status: PaymentAttemptStatus.COMPLETE, pfPaymentId: pfPaymentId ?? null, resolvedAt: new Date(), resolvedBy: "PAYFAST_ITN" } });
    if (raised) sendPaymentExceptionAlert({ orderNumber: order.orderNumber, type: PaymentExceptionType.PAID_AFTER_CANCELLATION, detail, amount: amountGross, pfPaymentId: pfPaymentId ?? null });
    return { message: "Payment recorded for review: the order is cancelled or refunded." };
  }

  if (order.checkoutState) {
    return processProvisionalNotification(order, attempt, paymentStatusRaw as string, pfPaymentId ?? null, mPaymentId as string, amountGross, providerReferenceForException);
  }

  // --- Step 7: status mapping + idempotency (tasks 9-10) --------------------
  // Stock is never touched here — it was already decremented once, at
  // order creation (Milestone 13). Nothing below writes to
  // Product.stockQuantity.
  const providerReference = pfPaymentId || mPaymentId;

  switch (paymentStatusRaw) {
    case "COMPLETE": {
      if (order.paymentStatus === PaymentStatus.PAID) {
        // Idempotent: PayFast documents that the same ITN can be sent
        // more than once. Never re-create records, never touch stock
        // again — just acknowledge safely.
        //
        // Milestone 207: but a genuinely separate second payment (a
        // different PayFast payment id) is not a duplicate notification.
        // It is recorded as an exception for a person, never refunded.
        if (await recordSeparatePaymentIfAny(order, pfPaymentId ?? null, amountGross, attempt?.reference ?? null)) {
          return { message: "A separate payment for an already-paid order was recorded for review." };
        }
        return { message: "Payment already recorded as PAID; duplicate notification acknowledged." };
      }

      // A completed payment must be accepted regardless of which
      // initiation path started it — checkout's own first attempt
      // (PENDING) or a customer retry (FAILED/CANCELLED) — see
      // PAYFAST_COMPLETABLE_STATUSES above.
      if (!PAYFAST_COMPLETABLE_STATUSES.includes(order.paymentStatus)) {
        throw new PaymentError("Order payment status does not allow marking as paid.", 400);
      }

      // Milestone 181, Part F: converted from array-form to callback-
      // form $transaction (still fully atomic — Prisma treats both
      // identically) so consumePreorderDiscountRedemption() can run
      // inside the same transaction as the payment/order update below,
      // exactly like adminPaymentConfirmation.service.ts's own manual
      // confirmation does — see that function's own comment for why
      // Payment.status reaching PAID is the one hook point every
      // payment method's own transaction shares.
      await prisma.$transaction(async (tx) => {
        await tx.payment.update({
          where: { orderId: order.id },
          data: {
            status: PaymentStatus.PAID,
            provider: "PAYFAST",
            providerReference,
            amount: amountGross,
            paidAt: new Date(),
            failureReason: null,
          },
        });
        await tx.order.update({
          where: { id: order.id },
          data: { paymentStatus: PaymentStatus.PAID, status: OrderStatus.CONFIRMED },
        });
        await consumePreorderDiscountRedemption(tx, order.id);
      });

      // Version 7, Milestone 152: same "only reached once, ever, per
      // order" guarantee as the email/booking calls below — a guest
      // download token is only ever created here, on a genuinely new
      // COMPLETE transition, never on a duplicate ITN for an
      // already-PAID order. A logged-in customer's order never gets a
      // token at all (order.customerId is set) — they download via
      // their account instead, which independently re-verifies
      // ownership + PAID status on every request anyway (see
      // digitalDownload.service.ts). A token-creation failure must
      // never affect this ITN's response or the order's paymentStatus,
      // matching every other fire-and-forget side effect here — it
      // just means this one email won't have a working download link,
      // which is safer than failing the whole payment confirmation.
      const hasDigitalItems = order.items.some((item) => item.productType === ProductType.DIGITAL);
      let guestDownloadUrl: string | undefined;
      if (hasDigitalItems && !order.customerId) {
        try {
          const token = await createGuestDownloadToken(order.id);
          guestDownloadUrl = `${preferredFrontendBaseUrl()}/download/${token}`;
        } catch {
          // Swallowed deliberately — see comment above.
        }
      }

      // Version 7, Milestone 117, migrated to the Notification engine in
      // 174B: only reached on a genuinely newly-resolved COMPLETE (the
      // early-return above already handled the idempotent duplicate-
      // notification case) — a repeated ITN for an already-PAID order
      // can never reach this line, so this can never double-send, on
      // top of the engine's own dedupeKey protection. Fire-and-forget,
      // same discipline as order.controller.ts.
      const paidEmailData = { ...toPaymentOrderEmailData(order, { hasDigitalItems, guestDownloadUrl }), paymentStatus: PaymentStatus.PAID };
      void notificationEngine
        .enqueueAndSendNow({
          eventType: "PAYMENT_RECEIVED",
          templateName: "payment-confirmed",
          recipientEmail: paidEmailData.customerEmail,
          orderNumber: order.orderNumber,
          dedupeKey: `PAYMENT_RECEIVED:${order.orderNumber}`,
          rendered: renderPaymentConfirmedEmail(paidEmailData),
        })
        .catch(() => {});

      // Version 7, Milestone 174C: only ever actually schedules
      // anything for a 100%-digital order (the function's own internal
      // check) — a mixed order's review request always waits for
      // delivery instead. See productReviewRequest.service.ts's own
      // header comment for the full "dedupe carefully" reasoning.
      void scheduleProductReviewRequestForDigitalOrder(order.orderNumber, new Date()).catch(() => {});

      // Milestone 206: prepares fulfilment only (records the next step on
      // the order). It never books a courier: booking needs a packed
      // parcel and an authorised approval. Never throws.
      void prepareFulfilmentForPaidOrder(order.orderNumber).catch(() => {});

      return { message: "Payment verified and marked as PAID." };
    }

    case "FAILED": {
      if (order.paymentStatus === PaymentStatus.PAID) {
        // A stale/out-of-order FAILED notification must never
        // downgrade an order that's already genuinely PAID — ITN
        // delivery order isn't guaranteed.
        return { message: "Order already PAID; FAILED notification acknowledged without changes." };
      }

      // order.status deliberately stays as-is (PENDING) rather than
      // becoming CANCELLED — documented decision, see
      // PAYFAST_SETUP.md's "FAILED / CANCELLED order.status decision":
      // a single failed payment attempt shouldn't by itself cancel the
      // whole order, since the customer may still retry payment.
      await prisma.payment.update({
        where: { orderId: order.id },
        data: {
          status: PaymentStatus.FAILED,
          provider: "PAYFAST",
          providerReference,
          failureReason: "PayFast reported payment_status=FAILED.",
        },
      });
      await prisma.order.update({
        where: { id: order.id },
        data: { paymentStatus: PaymentStatus.FAILED },
      });

      // Version 7, Milestone 117, migrated to the Notification engine in
      // 174B: dedupeKey includes providerReference (this specific
      // PayFast payment attempt's own id), not just the order number —
      // a genuine repeated ITN for the same attempt is suppressed by
      // the engine's own uniqueness constraint, while a customer's
      // separate, later retry (a different PayFast payment id) still
      // gets its own genuine notification.
      const failedEmailData = { ...toPaymentOrderEmailData(order), paymentStatus: PaymentStatus.FAILED };
      void notificationEngine
        .enqueueAndSendNow({
          eventType: "PAYMENT_FAILED",
          templateName: "payment-failed-or-cancelled",
          recipientEmail: failedEmailData.customerEmail,
          orderNumber: order.orderNumber,
          dedupeKey: `PAYMENT_FAILED:${order.orderNumber}:${providerReference || "unknown"}`,
          rendered: renderPaymentFailedOrCancelledEmail(failedEmailData),
        })
        .catch(() => {});

      return { message: "Payment marked as FAILED." };
    }

    case "CANCELLED": {
      if (order.paymentStatus === PaymentStatus.PAID) {
        return { message: "Order already PAID; CANCELLED notification acknowledged without changes." };
      }

      // Same documented decision as FAILED above: order.status is left
      // untouched.
      await prisma.payment.update({
        where: { orderId: order.id },
        data: {
          status: PaymentStatus.CANCELLED,
          provider: "PAYFAST",
          providerReference,
        },
      });
      await prisma.order.update({
        where: { id: order.id },
        data: { paymentStatus: PaymentStatus.CANCELLED },
      });

      // Version 7, Milestone 117, migrated to the Notification engine in
      // 174B — same dedupeKey-includes-providerReference reasoning as
      // FAILED above. renderPaymentFailedOrCancelledEmail() already
      // handles both statuses' wording via humanizeEnum(paymentStatus).
      const cancelledEmailData = { ...toPaymentOrderEmailData(order), paymentStatus: PaymentStatus.CANCELLED };
      void notificationEngine
        .enqueueAndSendNow({
          eventType: "PAYMENT_FAILED",
          templateName: "payment-failed-or-cancelled",
          recipientEmail: cancelledEmailData.customerEmail,
          orderNumber: order.orderNumber,
          dedupeKey: `PAYMENT_FAILED:${order.orderNumber}:${providerReference || "unknown"}`,
          rendered: renderPaymentFailedOrCancelledEmail(cancelledEmailData),
        })
        .catch(() => {});

      return { message: "Payment marked as CANCELLED." };
    }

    default: {
      // Any other PayFast status: never mark as paid, but keep a safe
      // record of what was reported for later investigation rather
      // than silently discarding it.
      await prisma.payment.update({
        where: { orderId: order.id },
        data: { failureReason: `Unrecognized PayFast payment_status: ${paymentStatusRaw}` },
      });

      return { message: "Notification acknowledged (unrecognized status, no change made)." };
    }
  }
}

// ---------------------------------------------------------------------------
// Milestone 207: provisional order notifications.
// ---------------------------------------------------------------------------

type NotifiedOrder = Prisma.OrderGetPayload<{ include: { payment: true; items: { select: { productType: true } } } }>;

// A PAID order receiving COMPLETE with a different PayFast payment id is a
// second, separate payment. Returns true when it was recorded as such.
async function recordSeparatePaymentIfAny(order: NotifiedOrder, pfPaymentId: string | null, amountGross: Prisma.Decimal, reference: string | null): Promise<boolean> {
  const storedReference = order.payment?.providerReference ?? null;
  if (!pfPaymentId || !storedReference || storedReference === pfPaymentId) return false;
  // A legacy order paid before PayFast ids were stored keeps its order
  // number as the reference: there is nothing to compare against.
  if (storedReference === order.orderNumber || /-A\d{1,4}$/.test(storedReference)) return false;
  const detail = `Order ${order.orderNumber} was already paid (PayFast payment ${storedReference}). PayFast has now reported a second, separate payment ${pfPaymentId} for R${amountGross.toFixed(2)}. The customer may have paid twice. Check PayFast and decide whether to refund. Nothing was refunded automatically.`;
  const raised = await raisePaymentException(prisma, {
    orderId: order.id,
    orderNumber: order.orderNumber,
    type: PaymentExceptionType.SEPARATE_DUPLICATE_PAYMENT,
    attemptReference: reference,
    pfPaymentId,
    amount: amountGross,
    detail,
  });
  if (raised) sendPaymentExceptionAlert({ orderNumber: order.orderNumber, type: PaymentExceptionType.SEPARATE_DUPLICATE_PAYMENT, detail, amount: amountGross, pfPaymentId });
  return true;
}

async function processProvisionalNotification(
  order: NotifiedOrder,
  attemptRow: { id: string; reference: string; status: PaymentAttemptStatus } | null,
  paymentStatusRaw: string,
  pfPaymentId: string | null,
  mPaymentId: string,
  amountGross: Prisma.Decimal,
  providerReference: string
): Promise<PayfastNotifyResult> {
  // A bare order number on a provisional order means an ITN for the latest attempt.
  const attempt = attemptRow ?? (await latestAttemptFor(order.id));
  const reference = attempt?.reference ?? mPaymentId;
  const now = new Date();

  if (paymentStatusRaw === "COMPLETE") {
    const promoted = await prisma.$transaction(async (tx) => {
      // The conditional update is the exactly-once guarantee: a duplicate
      // ITN, or an expiry racing this one, matches no row here.
      const claim = await tx.order.updateMany({
        where: { id: order.id, checkoutState: CheckoutState.AWAITING_PAYMENT, paymentStatus: { in: PAYFAST_COMPLETABLE_STATUSES } },
        data: { checkoutState: CheckoutState.CONFIRMED, paymentStatus: PaymentStatus.PAID, status: OrderStatus.CONFIRMED, reservationExpiresAt: null },
      });
      if (claim.count === 0) return false;
      await tx.payment.update({
        where: { orderId: order.id },
        data: { status: PaymentStatus.PAID, provider: "PAYFAST", providerReference, amount: amountGross, paidAt: now, failureReason: null },
      });
      if (attempt) {
        await tx.paymentAttempt.update({ where: { id: attempt.id }, data: { status: PaymentAttemptStatus.COMPLETE, pfPaymentId, resolvedAt: now, resolvedBy: "PAYFAST_ITN" } });
      }
      await consumePreorderDiscountRedemption(tx, order.id);
      await recordCheckoutEvent(tx, { orderId: order.id, type: "CONFIRMED", message: `PayFast confirmed payment ${pfPaymentId ?? ""} of R${amountGross.toFixed(2)}. The order is confirmed.`.replace("  ", " "), attemptReference: reference });
      return true;
    });

    if (promoted) {
      // Same customer email, guest download link, review request and
      // fulfilment preparation as every other paid PayFast order, then
      // the store's new-order alert (held back at creation).
      const hasDigitalItems = order.items.some((item) => item.productType === ProductType.DIGITAL);
      let guestDownloadUrl: string | undefined;
      if (hasDigitalItems && !order.customerId) {
        try {
          guestDownloadUrl = `${preferredFrontendBaseUrl()}/download/${await createGuestDownloadToken(order.id)}`;
        } catch {
          // A missing link is safer than failing the confirmation.
        }
      }
      const paidEmailData = { ...toPaymentOrderEmailData(order, { hasDigitalItems, guestDownloadUrl }), paymentStatus: PaymentStatus.PAID };
      void notificationEngine
        .enqueueAndSendNow({
          eventType: "PAYMENT_RECEIVED",
          templateName: "payment-confirmed",
          recipientEmail: paidEmailData.customerEmail,
          orderNumber: order.orderNumber,
          dedupeKey: `PAYMENT_RECEIVED:${order.orderNumber}`,
          rendered: renderPaymentConfirmedEmail(paidEmailData),
        })
        .catch(() => {});
      void scheduleProductReviewRequestForDigitalOrder(order.orderNumber, now).catch(() => {});
      void prepareFulfilmentForPaidOrder(order.orderNumber).catch(() => {});
      void afterProvisionalOrderConfirmed(order.orderNumber, { skipPaymentReceivedEmail: true });
      return { message: "Payment verified and marked as PAID." };
    }

    // Not promoted: work out why from the current state.
    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { payment: true, items: { select: { productType: true } } } });
    if (current.paymentStatus === PaymentStatus.PAID) {
      if (await recordSeparatePaymentIfAny(current, pfPaymentId, amountGross, reference)) {
        return { message: "A separate payment for an already-paid order was recorded for review." };
      }
      await recordCheckoutEvent(prisma, { orderId: order.id, type: "ITN_DUPLICATE", message: "Repeated PayFast notification for a payment already recorded.", attemptReference: reference });
      return { message: "Payment already recorded as PAID; duplicate notification acknowledged." };
    }

    if (current.checkoutState === CheckoutState.PAYMENT_EXCEPTION && pfPaymentId) {
      const known = await prisma.paymentException.findFirst({ where: { orderId: order.id, pfPaymentId }, select: { id: true } });
      if (known) return { message: "Payment already recorded for review; duplicate notification acknowledged." };
    }

    // Paid after the reservation ended (or while held for review). The
    // money is recorded and the order is held for a person to decide.
    const detail = `PayFast confirmed payment ${pfPaymentId ?? "(no PayFast id)"} of R${amountGross.toFixed(2)} for order ${order.orderNumber} after its checkout had ended. Its stock and discounts may have been released. Accept the payment to confirm the order (stock is re-checked), or resolve it after arranging a refund. Nothing was done automatically.`;
    let raised = false;
    await prisma.$transaction(async (tx) => {
      await tx.order.updateMany({ where: { id: order.id, checkoutState: CheckoutState.EXPIRED }, data: { checkoutState: CheckoutState.PAYMENT_EXCEPTION } });
      if (attempt) {
        await tx.paymentAttempt.updateMany({ where: { id: attempt.id, status: { not: PaymentAttemptStatus.COMPLETE } }, data: { status: PaymentAttemptStatus.COMPLETE, pfPaymentId, resolvedAt: now, resolvedBy: "PAYFAST_ITN" } });
      }
      raised = await raisePaymentException(tx, { orderId: order.id, orderNumber: order.orderNumber, type: PaymentExceptionType.PAID_AFTER_EXPIRY, attemptReference: reference, pfPaymentId, amount: amountGross, detail });
    });
    if (raised) sendPaymentExceptionAlert({ orderNumber: order.orderNumber, type: PaymentExceptionType.PAID_AFTER_EXPIRY, detail, amount: amountGross, pfPaymentId });
    return { message: "Late payment recorded for review." };
  }

  if (paymentStatusRaw === "FAILED" || paymentStatusRaw === "CANCELLED") {
    const attemptStatus = paymentStatusRaw === "FAILED" ? PaymentAttemptStatus.FAILED : PaymentAttemptStatus.CANCELLED;
    if (attempt) {
      await prisma.paymentAttempt.updateMany({ where: { id: attempt.id, status: PaymentAttemptStatus.INITIATED }, data: { status: attemptStatus, pfPaymentId, resolvedAt: now, resolvedBy: "PAYFAST_ITN" } });
    }
    await recordCheckoutEvent(prisma, { orderId: order.id, type: `ITN_${paymentStatusRaw}`, message: `PayFast reported this payment attempt as ${paymentStatusRaw.toLowerCase()}.`, attemptReference: reference });
    if (order.paymentStatus === PaymentStatus.PAID) {
      return { message: `Order already PAID; ${paymentStatusRaw} notification acknowledged without changes.` };
    }
    // Only the latest attempt speaks for the order as a whole.
    const latest = await latestAttemptFor(order.id);
    if (!attempt || latest?.id === attempt.id) {
      const status = paymentStatusRaw === "FAILED" ? PaymentStatus.FAILED : PaymentStatus.CANCELLED;
      await prisma.payment.update({
        where: { orderId: order.id },
        data: { status, provider: "PAYFAST", providerReference, ...(status === PaymentStatus.FAILED ? { failureReason: "PayFast reported payment_status=FAILED." } : {}) },
      });
      await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: status } });
    }
    return { message: `Payment attempt marked as ${paymentStatusRaw}.` };
  }

  await prisma.payment.update({ where: { orderId: order.id }, data: { failureReason: `Unrecognized PayFast payment_status: ${paymentStatusRaw}` } });
  return { message: "Notification acknowledged (unrecognized status, no change made)." };
}
