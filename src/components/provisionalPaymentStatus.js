// Milestone 207: the payment result for a provisional PayFast checkout,
// shared by the payment success, cancelled and failed pages.
//
// The page a customer lands on proves nothing (PayFast's return and cancel
// links are only navigation). What is shown here always comes from the
// backend's own checkout status, which only a verified PayFast
// notification, a PayFast lookup or an admin can change. "Try again" is
// only offered once the backend says the last attempt is settled as not
// paid, so a customer can never be charged twice.

import { getCheckoutStatus } from "../js/api/checkoutApi.js";
import { ApiError } from "../js/apiClient.js";
import { clearProvisionalCheckout, clearCheckoutDraft, settlePaidOrderInCart } from "../js/provisionalCheckout.js";
import { clearPendingPayment } from "../js/pendingPayment.js";
import { clearReferralAttributionIfPendingForOrder } from "../js/referral.js";
import { clearCheckoutLocker } from "../js/lockerChoice.js";
import { getCart } from "../js/cart.js";
import { getOrderByNumber } from "../js/api/ordersApi.js";
import { trackPurchase } from "../js/analytics.js";
import { escapeHtml } from "../js/search.js";

function formatRand(amount) {
  return `R${Number(amount || 0).toFixed(2)}`;
}

function formatTime(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit" });
}

function summaryCard(status) {
  return `
    <div class="order-confirmation__card">
      <div class="order-confirmation__row"><span>Order Number</span><span>${escapeHtml(status.orderNumber)}</span></div>
      <div class="order-confirmation__row"><span>Amount</span><span>${formatRand(status.total)}</span></div>
    </div>
  `;
}

async function trackPurchaseOnce(orderNumber) {
  try {
    const response = await getOrderByNumber(orderNumber);
    trackPurchase(response.data);
  } catch {
    // Best effort only.
  }
}

function renderPaid(status) {
  const firstTime = settlePaidOrderInCart(status.orderNumber, status.purchasedItems);
  clearProvisionalCheckout(status.orderNumber);
  clearPendingPayment();
  clearReferralAttributionIfPendingForOrder(status.orderNumber);
  if (getCart().length === 0) {
    clearCheckoutDraft();
    clearCheckoutLocker();
  }
  if (firstTime) void trackPurchaseOnce(status.orderNumber);
  return `
    <div class="order-confirmation__success">
      <div class="order-confirmation__icon" aria-hidden="true">&#10003;</div>
      <h1>Payment Confirmed</h1>
      <p>Thank you. Your order has been received and the items you paid for have been removed from your cart.</p>
    </div>
    ${summaryCard(status)}
    <div class="order-confirmation__actions">
      <a class="btn btn--primary" href="/order-confirmation?order=${encodeURIComponent(status.orderNumber)}">View Full Order Details</a>
      <a class="btn btn--secondary" href="/track-order?order=${encodeURIComponent(status.orderNumber)}">Track Order</a>
    </div>
  `;
}

function renderConfirming(status, pagePath) {
  const until = status.reservationExpiresAt ? ` Your items are held for you until ${formatTime(status.reservationExpiresAt)}.` : "";
  return `
    <div class="demo-notice" role="status">
      <span class="demo-notice__icon" aria-hidden="true">&#8505;</span>
      <div>
        <strong>We are confirming your payment</strong>
        <p>${escapeHtml(status.message)}${escapeHtml(until)} Your cart is still saved.</p>
      </div>
    </div>
    ${summaryCard(status)}
    <div class="order-confirmation__actions">
      <a class="btn btn--primary" href="${pagePath}?orderNumber=${encodeURIComponent(status.orderNumber)}">Check Again</a>
      <a class="btn btn--secondary" href="/contact">Contact Seasonedz Group</a>
    </div>
  `;
}

function renderTryAgain(status, heading) {
  return `
    <div class="form-banner form-banner--error" role="alert">
      ${escapeHtml(heading)} You have not been charged for this attempt.
    </div>
    <p class="stub-page__text">${escapeHtml(status.message)} Your cart, delivery choice and details are saved. Prices, stock and discounts are checked again when you continue.</p>
    ${summaryCard(status)}
    <div class="order-confirmation__actions">
      <button type="button" class="btn btn--primary" data-action="provisional-try-again" data-order-number="${escapeHtml(status.orderNumber)}">Try again</button>
      <a class="btn btn--secondary" href="/cart">Review Cart</a>
      <a class="btn btn--secondary" href="/contact">Contact Seasonedz Group</a>
    </div>
    <p class="form-banner form-banner--error" data-try-again-error hidden></p>
  `;
}

function renderUnderReview(status) {
  return `
    <div class="demo-notice" role="status">
      <span class="demo-notice__icon" aria-hidden="true">&#8505;</span>
      <div>
        <strong>Your payment is being reviewed</strong>
        <p>${escapeHtml(status.message)}</p>
      </div>
    </div>
    ${summaryCard(status)}
    <div class="order-confirmation__actions">
      <a class="btn btn--secondary" href="/contact">Contact Seasonedz Group</a>
    </div>
  `;
}

// `returned` is "success" or "cancel" for the PayFast return links (recorded
// for Admin only), null otherwise. `pagePath` is the page's own path, for
// "Check Again".
export async function renderProvisionalPaymentResult(record, { returned = null, pagePath, unsuccessfulHeading }) {
  try {
    const response = await getCheckoutStatus(record.orderNumber, record.token, returned);
    const status = response.data;
    if (status.paymentStatus === "PAID") return renderPaid(status);
    if (status.state === "PAYMENT_EXCEPTION") return renderUnderReview(status);
    if (status.canStartNewPayment) return renderTryAgain(status, unsuccessfulHeading);
    return renderConfirming(status, pagePath);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      // The token no longer matches anything (for example an old record).
      clearProvisionalCheckout(record.orderNumber);
      return `
        <div class="form-banner form-banner--error">We could not find this checkout. Your cart is still saved.</div>
        <div class="order-confirmation__actions"><a class="btn btn--primary" href="/cart">Review Cart</a></div>
      `;
    }
    return `
      <div class="form-banner form-banner--error">We could not connect to the order system right now. Please check again in a moment. Your cart is still saved.</div>
      <div class="order-confirmation__actions">
        <a class="btn btn--secondary" href="${pagePath}?orderNumber=${encodeURIComponent(record.orderNumber)}">Check Again</a>
      </div>
    `;
  }
}
