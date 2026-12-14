// Admin order detail page. Read-only order summary/items (Version 7,
// Milestone 59) plus, since Milestone 64, a status-update control and
// a read-only audit timeline. Status changes are submitted to the
// existing protected PATCH /api/admin/orders/:orderNumber/status
// route (Milestone 63) — this page never writes anything itself; it
// only lets the admin choose a valid next status and a note, then
// hands that off to the backend, which validates and audits it.
//
// The allowed-transition table below is a client-side UX convenience
// only (so only valid buttons are ever shown) — the backend's own
// table in adminOrderStatus.service.ts is the actual source of truth
// and re-validates independently regardless of what this page sends.

import { getAdminOrder, getAdminOrderStatusHistory } from "../js/api/adminDashboardApi.js";
import { ApiError } from "../js/apiClient.js";
import {
  consumePendingAdminMessage,
  isBackendUnavailable,
  isUnauthenticated,
  redirectToAdminLogin,
  renderAdminConnectionError,
  renderAdminRedirecting,
} from "../js/adminGuard.js";
import { renderAdminNav } from "../components/adminNav.js";
import { getOrderCheckoutDetail } from "../js/api/adminCheckoutApi.js";
import { formatCurrency, formatDate, formatDateTime, humanizeEnum, renderStatusBadge } from "../js/adminFormat.js";
import { escapeHtml } from "../js/search.js";
import { preorderAvailabilityText } from "../js/preorder.js";
import { renderFulfilmentPanel } from "../components/adminFulfilmentPanel.js";
import { listPackagingProfiles } from "../js/api/adminCourierApi.js";

// Version 7, Milestone 168C: matches the labels used in customer-facing
// order confirmation/tracking and the backend's own email templates
// (emailTemplates.ts's formatDeliveryMethodLabel), so admin staff see
// the same wording customers do.
// Version 7, Milestone 168C.1: falls back to a plain "Delivery" label
// for a historical order with no recognisable method rather than
// guessing/mislabelling it as Locker/Door/Collection — the backfill
// migration always sets a real COURIER_DOOR default (see
// prisma/migrations/20260804130000_add_delivery_methods), so this only
// matters as defence-in-depth, never expected in real data.
function formatDeliveryMethodLabel(method) {
  switch (method) {
    case "COURIER_LOCKER":
      return "Courier Guy Locker to Locker";
    case "COURIER_DOOR":
      return "Courier Guy Door to Door";
    case "COLLECTION":
      return "Customer Collection";
    default:
      return method ? humanizeEnum(method) : "Delivery";
  }
}

const ALLOWED_NEXT_STATUSES = {
  PENDING: ["CONFIRMED", "CANCELLED"],
  CONFIRMED: ["PROCESSING", "CANCELLED"],
  PROCESSING: ["READY_FOR_DELIVERY", "CANCELLED"],
  READY_FOR_DELIVERY: ["OUT_FOR_DELIVERY", "CANCELLED"],
  OUT_FOR_DELIVERY: ["DELIVERED"],
  DELIVERED: [],
  CANCELLED: [],
  REFUNDED: [],
};

const NOTE_MAX_LENGTH = 500;

// Version 7, Milestone 106: mirrors backend/prisma/schema.prisma's
// FulfilmentStatus enum exactly — see adminShipping.service.ts for why
// this is the same enum Order.fulfilmentStatus uses.
const SHIPPING_STATUS_OPTIONS = ["NOT_STARTED", "PACKING", "READY", "SHIPPED", "DELIVERED", "RETURNED"];
const COURIER_NAME_MAX_LENGTH = 100;
const TRACKING_NUMBER_MAX_LENGTH = 100;
const TRACKING_URL_MAX_LENGTH = 500;


function renderNotFound(orderNumber) {
  return `
    <section class="container admin-page">
      ${renderAdminNav("orders")}
      <h1 class="admin-page__title">Order Not Found</h1>
      <p class="admin-page__subtitle">No order found with number &ldquo;${escapeHtml(orderNumber)}&rdquo;.</p>
      <a class="btn btn--secondary" href="/admin/orders">Back to Orders</a>
    </section>
  `;
}

// Version 7, Milestone 159: fulfilment staff need to know, per line,
// whether it needs gift wrapping and what (if anything) the gift
// message says — so a "Gift Wrap" column and, where applicable, an
// extra message row are added here. escapeHtml() on the message since
// it's free-typed customer input (same reasoning as cartItem.js).
function renderItemsTable(items) {
  return `
    <div class="admin-table-wrap">
      <table class="admin-table">
        <thead>
          <tr><th>Product</th><th>SKU</th><th>Qty</th><th>Unit Price</th><th>Gift Wrap</th><th>Preorder</th><th>Line Total</th></tr>
        </thead>
        <tbody>
          ${items
            .map(
              (item) => `
            <tr>
              <td>${escapeHtml(item.productName)}${item.variantLabel ? `<span class="admin-table__meta">${escapeHtml(item.variantLabel)}</span>` : ""}${item.variantIsbnSnapshot ? `<span class="admin-table__meta">ISBN: ${escapeHtml(item.variantIsbnSnapshot)}</span>` : ""}</td>
              <td>${escapeHtml(item.sku || "N/A")}</td>
              <td>${item.quantity}</td>
              <td>${formatCurrency(item.unitPrice)}</td>
              <td>
                ${
                  item.isGiftWrapped
                    ? `
                  <span class="badge">Wrapped: ${formatCurrency(item.giftWrapFee)}</span>
                  ${item.giftMessage ? `<p class="admin-table__gift-message">&ldquo;${escapeHtml(item.giftMessage)}&rdquo;</p>` : ""}
                `
                    : "N/A"
                }
              </td>
              <td>
                ${
                  item.isPreorder
                    ? `
                  <span class="badge product-card__badge--preorder">Preorder</span>
                  <p class="admin-table__gift-message">${preorderAvailabilityText(item.preorderReleaseAt)}</p>
                  ${item.preorderDiscountAmount ? `<p class="admin-table__gift-message">Discount: -${formatCurrency(item.preorderDiscountAmount)}</p>` : ""}
                `
                    : "N/A"
                }
              </td>
              <td>${formatCurrency(item.lineTotal)}</td>
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderStatusUpdateSection(order) {
  const nextStatuses = ALLOWED_NEXT_STATUSES[order.status] || [];

  if (nextStatuses.length === 0) {
    return `
      <div class="admin-status-update">
        <h3>Update Order Status</h3>
        <p class="admin-status-final">This order is final. No further status updates are available.</p>
        <p class="admin-status-update__payment-note">Order status updates do not change payment status, payment records or refunds.</p>
      </div>
    `;
  }

  return `
    <div class="admin-status-update" data-order-number="${escapeHtml(order.orderNumber)}" data-current-status="${order.status}">
      <h3>Update Order Status</h3>
      <p class="admin-status-update__hint">Choose the next status for this order.</p>
      <div class="admin-status-update__options">
        ${nextStatuses
          .map(
            (status) => `
          <button type="button" class="btn btn--secondary" data-action="admin-select-next-status" data-status="${status}">
            Move to ${escapeHtml(humanizeEnum(status))}
          </button>
        `
          )
          .join("")}
      </div>

      <form class="admin-status-confirm" data-admin-status-confirm hidden novalidate>
        <p class="admin-status-confirm__text" data-admin-status-confirm-text></p>
        <p class="admin-status-confirm__warning" data-admin-status-cancel-warning hidden>
          Confirm cancellation carefully. This does not refund payment and does not send an email automatically.
        </p>

        <label class="form-field__label" for="adminStatusNote">
          Note <span data-admin-status-note-required hidden>(required for cancellation)</span>
        </label>
        <textarea
          id="adminStatusNote"
          class="form-field__input form-field__textarea"
          maxlength="${NOTE_MAX_LENGTH}"
          rows="3"
        ></textarea>
        <p class="admin-status-note-count"><span data-admin-status-note-count>${NOTE_MAX_LENGTH}</span> characters remaining</p>

        <div class="form-banner form-banner--error" data-admin-status-banner hidden></div>

        <div class="admin-status-confirm__actions">
          <button type="submit" class="btn btn--primary">Confirm Change</button>
          <button type="button" class="btn btn--secondary" data-action="admin-cancel-status-update">Cancel</button>
        </div>
      </form>

      <p class="admin-status-update__payment-note">Order status updates do not change payment status, payment records or refunds.</p>
    </div>
  `;
}

// Version 7, Milestone 106: manual shipping update — submitted to the
// new protected PATCH /api/admin/orders/:orderNumber/shipping route
// (adminShipping.service.ts), which validates and saves it; no
// courier API is called anywhere behind this. Every field is always
// sent (even when blank), since an intentionally-blanked optional
// field (courierName/trackingNumber/trackingUrl/estimatedDelivery)
// means "clear this field" — see that service's own parseOptionalText/
// parseOptionalDate for the matching server-side behaviour.
function renderShippingUpdateForm(order) {
  const shipping = order.shipping;
  if (!shipping) return "";

  // order.shipping.estimatedDelivery is an ISO datetime string (JSON
  // over the wire) — an HTML date input needs just the "YYYY-MM-DD"
  // portion.
  const estimatedDeliveryValue = shipping.estimatedDelivery ? shipping.estimatedDelivery.slice(0, 10) : "";

  return `
    <form class="admin-shipping-form" data-order-number="${escapeHtml(order.orderNumber)}" novalidate>
      <h3>Update Shipping</h3>
      <p class="admin-status-update__hint">Manual entry only. No courier account is connected yet.</p>

      <div class="form-grid">
        <div class="form-field">
          <label class="form-field__label" for="shippingStatus">Shipping Status</label>
          <select id="shippingStatus" name="status" class="form-field__input">
            ${SHIPPING_STATUS_OPTIONS.map(
              (status) => `<option value="${status}" ${status === shipping.status ? "selected" : ""}>${escapeHtml(humanizeEnum(status))}</option>`
            ).join("")}
          </select>
        </div>

        <div class="form-field">
          <label class="form-field__label" for="courierName">Courier Name <span class="form-field__optional">(optional)</span></label>
          <input
            type="text"
            id="courierName"
            name="courierName"
            class="form-field__input"
            value="${escapeHtml(shipping.courierName || "")}"
            maxlength="${COURIER_NAME_MAX_LENGTH}"
            placeholder="e.g. The Courier Guy"
          />
        </div>

        <div class="form-field">
          <label class="form-field__label" for="trackingNumber">Tracking Number <span class="form-field__optional">(optional)</span></label>
          <input
            type="text"
            id="trackingNumber"
            name="trackingNumber"
            class="form-field__input"
            value="${escapeHtml(shipping.trackingNumber || "")}"
            maxlength="${TRACKING_NUMBER_MAX_LENGTH}"
          />
        </div>

        <div class="form-field form-field--full">
          <label class="form-field__label" for="trackingUrl">Tracking URL <span class="form-field__optional">(optional)</span></label>
          <input
            type="url"
            id="trackingUrl"
            name="trackingUrl"
            class="form-field__input"
            value="${escapeHtml(shipping.trackingUrl || "")}"
            maxlength="${TRACKING_URL_MAX_LENGTH}"
            placeholder="https://..."
          />
        </div>

        <div class="form-field">
          <label class="form-field__label" for="estimatedDelivery">Estimated Delivery <span class="form-field__optional">(optional)</span></label>
          <input type="date" id="estimatedDelivery" name="estimatedDelivery" class="form-field__input" value="${estimatedDeliveryValue}" />
        </div>
      </div>

      <div class="form-banner form-banner--error" data-admin-shipping-banner hidden></div>

      <div class="admin-status-confirm__actions">
        <button type="submit" class="btn btn--primary">Save Shipping Details</button>
      </div>
    </form>
  `;
}

// Version 7, Milestone 157: shown instead of the courier quote/booking
// form for a digital-only order — including a historical order that
// still has an old Shipping row from before this milestone
// (order.isDigitalOnly is derived fresh from order.items every time,
// never from whether a Shipping row happens to exist).
function renderDigitalOnlyAdminNotice() {
  return `
    <div class="form-banner form-banner--success">
      Digital-only order, no delivery required.
    </div>
  `;
}

// Version 7, Milestone 172B.4: read-only referral attribution — the
// admin order detail page's own small window into the referral
// programme (backend/src/controllers/adminDashboard.controller.ts
// merges `order.referral` in from referralCommission.service.ts's
// getReferralCommissionFieldsForOrder(), the exact same "small,
// separately-queried augmentation" pattern the fulfilment panel
// above already relies on for its own courier fields). Renders nothing
// at all for an order that wasn't referred, and (a known, documented
// limitation — see that service's own comment) also nothing for a
// genuine self-referral, since no commission row exists to read in
// that case even though the order's own Discount row above still shows
// correctly.
//
// Version 7, Milestone 172B.5: still no lifecycle controls directly on
// THIS page (approve/pay/reverse) — it links out to the real commission
// detail page instead, which is the one place those actions live.
function renderReferralSection(order) {
  if (!order.referral) return "";

  return `
    <div class="order-confirmation__card">
      <h3>Referral</h3>
      <div class="order-confirmation__row"><span>Affiliate</span><span><a href="/admin/referrals/affiliates/${encodeURIComponent(order.referral.affiliateId)}/edit">${escapeHtml(order.referral.affiliateNameSnapshot)}</a></span></div>
      <div class="order-confirmation__row"><span>Referral Code</span><span>${escapeHtml(order.referral.affiliateReferralCodeSnapshot)}</span></div>
      <div class="order-confirmation__row"><span>Discount Applied</span><span>${formatCurrency(order.referral.discountAmount)}</span></div>
      <div class="order-confirmation__row"><span>Commission</span><span>${formatCurrency(order.referral.commissionAmount)} (${escapeHtml(order.referral.commissionStatus)})</span></div>
      <div class="order-confirmation__row"><span></span><span><a href="/admin/referrals/commissions/${encodeURIComponent(order.referral.commissionId)}">View commission detail &rarr;</a></span></div>
    </div>
  `;
}

// Version 7, Milestone 172B.6: manual payment confirmation for Bank
// Transfer/Cash on Delivery orders — the frontend half of
// adminPaymentConfirmation.service.ts. Mirrors every backend rule so
// the button is never shown/enabled in a state the backend would
// reject anyway (a UX convenience only — the backend independently
// re-validates every one of these regardless). PayFast orders never
// show anything here at all: PayFast payment state comes exclusively
// from the verified ITN, never from an admin click.
function renderManualPaymentConfirmation(order) {
  if (order.paymentMethod !== "BANK_TRANSFER" && order.paymentMethod !== "CASH_ON_DELIVERY") return "";
  if (order.paymentStatus === "PAID") return "";
  if (order.status === "CANCELLED" || order.status === "REFUNDED") return "";

  const isCodNotYetDelivered = order.paymentMethod === "CASH_ON_DELIVERY" && order.status !== "DELIVERED";

  return `
    <div class="order-confirmation__row">
      <span></span>
      <span>
        <button
          type="button"
          class="btn btn--primary btn--sm"
          data-action="confirm-manual-payment"
          data-order-number="${escapeHtml(order.orderNumber)}"
          data-payment-method="${escapeHtml(humanizeEnum(order.paymentMethod))}"
          data-amount="${order.total.toFixed(2)}"
          ${isCodNotYetDelivered ? "disabled" : ""}
        >
          Confirm Payment Received
        </button>
        ${isCodNotYetDelivered ? `<p class="admin-product-form__hint">Cash on Delivery payment can only be confirmed once this order is marked Delivered.</p>` : ""}
      </span>
    </div>
  `;
}

function renderStatusHistoryTimeline(history) {
  if (!history || history.length === 0) {
    return `<p class="admin-empty">No status history recorded yet.</p>`;
  }

  return `
    <ul class="admin-status-timeline">
      ${history
        .map(
          (entry) => `
        <li class="admin-status-timeline__item">
          <div class="admin-status-timeline__row">
            ${renderStatusBadge(entry.oldStatus)}
            <span aria-hidden="true">&rarr;</span>
            ${renderStatusBadge(entry.newStatus)}
          </div>
          <p class="admin-status-timeline__meta">
            ${formatDateTime(entry.createdAt)},
            ${escapeHtml(entry.changedByAdminName || "Unknown admin")}
            (${escapeHtml(entry.changedByAdminEmail || "no email on record")}),
            ${escapeHtml(humanizeEnum(entry.source))}
          </p>
          ${entry.note ? `<p class="admin-status-timeline__note">${escapeHtml(entry.note)}</p>` : ""}
        </li>
      `
        )
        .join("")}
    </ul>
  `;
}

// --- Milestone 207: checkout and payment attempts ------------------------------

const CHECKOUT_STATE_TEXT = {
  AWAITING_PAYMENT: "Provisional checkout, waiting for payment. Not a confirmed order yet.",
  CONFIRMED: "Confirmed by a verified payment.",
  EXPIRED: "Checkout ended without payment. Not an order.",
  PAYMENT_EXCEPTION: "A payment needs review. See Payment exceptions.",
};

const ATTEMPT_STATUS_TEXT = {
  INITIATED: "Not yet confirmed either way",
  COMPLETE: "Paid",
  FAILED: "Failed (PayFast)",
  CANCELLED: "Cancelled (PayFast)",
  NOT_PAID_CONFIRMED: "Confirmed not paid",
};

function renderCheckoutPanel(orderNumber, detail) {
  if (!detail) return "";
  const safeOrder = escapeHtml(orderNumber);
  const attempts = detail.attempts || [];
  const events = detail.events || [];
  const openExceptions = (detail.exceptions || []).filter((x) => x.status === "OPEN");
  return `
    <div class="order-confirmation__card admin-checkout-panel">
      <h3>Checkout and payment attempts</h3>
      ${detail.isTestOrder ? `<div class="form-banner form-banner--error">Internal test order${detail.testNote ? `: ${escapeHtml(detail.testNote)}` : ""}. Left out of confirmed orders, revenue, profit and fulfilment.</div>` : ""}
      <p>${detail.checkoutState ? escapeHtml(CHECKOUT_STATE_TEXT[detail.checkoutState] || detail.checkoutState) : "Placed before the Milestone 207 checkout lifecycle (historical order)."}
      ${detail.reservationExpiresAt && detail.checkoutState === "AWAITING_PAYMENT" ? ` Stock held until ${formatDateTime(detail.reservationExpiresAt)}.` : ""}
      ${detail.reservationReleasedAt ? ` Reservation released ${formatDateTime(detail.reservationReleasedAt)}.` : ""}</p>
      ${openExceptions.length ? `<p><a href="/admin/payment-exceptions">${openExceptions.length} open payment exception${openExceptions.length === 1 ? "" : "s"}</a></p>` : ""}
      ${
        attempts.length
          ? `<div class="admin-table-wrap"><table class="admin-table">
              <thead><tr><th>Reference</th><th>Amount</th><th>Started</th><th>Result</th><th></th></tr></thead>
              <tbody>${attempts
                .map(
                  (a) => `<tr>
                    <td>${escapeHtml(a.reference)}</td>
                    <td>${formatCurrency(a.amount)}</td>
                    <td>${formatDateTime(a.initiatedAt)}${a.cancelReturnedAt ? "<br>Returned via cancel link" : ""}</td>
                    <td>${escapeHtml(ATTEMPT_STATUS_TEXT[a.status] || a.status)}${a.resolvedBy ? `<br><small>${escapeHtml(a.resolvedBy)}</small>` : ""}</td>
                    <td>${a.status === "INITIATED" ? `<button type="button" class="btn btn--secondary btn--sm" data-action="confirm-attempt-not-paid" data-reference="${escapeHtml(a.reference)}">Confirm not paid</button>` : ""}</td>
                  </tr>`
                )
                .join("")}</tbody></table></div>`
          : ""
      }
      ${
        events.length
          ? `<details><summary>Checkout history (${events.length})</summary><ul>${events
              .map((e) => `<li>${formatDateTime(e.createdAt)}: ${escapeHtml(e.message)}</li>`)
              .join("")}</ul></details>`
          : ""
      }
      <p>
        <button type="button" class="btn btn--secondary btn--sm" data-action="toggle-test-order" data-order-number="${safeOrder}" data-is-test="${detail.isTestOrder ? "true" : "false"}">${detail.isTestOrder ? "Unmark test order" : "Mark as internal test order"}</button>
      </p>
      <p class="form-banner form-banner--error" data-checkout-panel-error hidden></p>
    </div>
  `;
}

export async function renderAdminOrderDetail({ orderNumber } = {}) {
  if (!orderNumber) return renderNotFound("");

  try {
    const [orderResponse, historyResponse, profilesResponse, checkoutResponse] = await Promise.all([
      getAdminOrder(orderNumber),
      getAdminOrderStatusHistory(orderNumber),
      // Packaging presets are a convenience; the panel works without them.
      listPackagingProfiles().catch(() => null),
      // Milestone 207: payment attempts and checkout history (optional).
      getOrderCheckoutDetail(orderNumber).catch(() => null),
    ]);
    const checkoutDetail = checkoutResponse?.data || null;
    const packagingProfiles = profilesResponse?.data?.profiles || [];
    const order = orderResponse.data;
    const statusHistory = historyResponse.data.statusHistory;

    const successMessage = consumePendingAdminMessage();

    return `
      <section class="container admin-page">
        ${renderAdminNav("orders")}
        <a class="admin-back-link" href="/admin/orders">&larr; Back to Orders</a>
        <h1 class="admin-page__title">
          Order ${escapeHtml(order.orderNumber)}
          ${order.containsPreorder ? `<span class="badge product-card__badge--preorder admin-orders__preorder-badge">Preorder</span>` : ""}
        </h1>
        ${
          order.containsPreorder
            ? `
        <div class="admin-preorder-hold-notice">
          This order contains a preorder item. ${preorderAvailabilityText(order.latestPreorderReleaseAt)} Do not dispatch or book courier shipment before this date unless explicitly authorised. Courier booking is blocked automatically until the release date.
        </div>
        `
            : ""
        }

        ${successMessage ? `<div class="form-banner form-banner--success">${escapeHtml(successMessage)}</div>` : ""}

        ${renderCheckoutPanel(order.orderNumber, checkoutDetail)}

        <div class="admin-order-detail__grid">
          <div class="order-confirmation__card">
            <h3>Order Summary</h3>
            <div class="order-confirmation__row"><span>Order Date</span><span>${formatDateTime(order.createdAt)}</span></div>
            <div class="order-confirmation__row"><span>Order Status</span>${renderStatusBadge(order.status)}</div>
            <div class="order-confirmation__row"><span>Payment Status</span>${renderStatusBadge(order.paymentStatus)}</div>
            <div class="order-confirmation__row"><span>Payment Method</span><span>${escapeHtml(humanizeEnum(order.paymentMethod))}</span></div>
            ${renderManualPaymentConfirmation(order)}
            <div class="order-confirmation__row"><span>Fulfilment Status</span>${renderStatusBadge(order.fulfilmentStatus)}</div>
            <div class="order-confirmation__row"><span>Delivery Method</span><span>${escapeHtml(formatDeliveryMethodLabel(order.deliveryMethod))}</span></div>
          </div>

          <div class="order-confirmation__card">
            <h3>Customer</h3>
            <p>${escapeHtml(order.customer.firstName)} ${escapeHtml(order.customer.lastName)}</p>
            <p>${escapeHtml(order.customer.email)}</p>
            <p>${escapeHtml(order.customer.phone)}</p>
          </div>

          <div class="order-confirmation__card">
            <h3>${order.deliveryMethod === "COLLECTION" ? "Collection Details" : order.deliveryMethod === "COURIER_LOCKER" ? "Locker Area" : "Delivery Address"}</h3>
            ${
              order.deliveryMethod === "COLLECTION"
                ? `<p><strong>Collection location:</strong> ${escapeHtml(order.collectionCity ?? "To be confirmed")}</p>
                   <p>Collection by arrangement.</p>`
                : order.deliveryMethod === "COURIER_LOCKER"
                  ? order.fulfilment?.locker
                    ? `<p><strong>${escapeHtml(order.fulfilment.locker.name || order.fulfilment.locker.id)}</strong></p>
                       ${order.fulfilment.locker.address ? `<p>${escapeHtml(order.fulfilment.locker.address)}</p>` : ""}`
                    : order.deliveryAddress && order.deliveryAddress.city
                      ? `<p>${escapeHtml(order.deliveryAddress.city)}, ${escapeHtml(order.deliveryAddress.province)}</p>
                         <p>No locker chosen at checkout. Choose the nearest Courier Guy locker with the customer in the Fulfilment section before booking.</p>
                         ${order.deliveryAddress.deliveryNotes ? `<p><strong>Notes:</strong> ${escapeHtml(order.deliveryAddress.deliveryNotes)}</p>` : ""}`
                      : `<p>No locker on file yet.</p>`
                  : order.deliveryAddress
                    ? `<p>${escapeHtml(order.deliveryAddress.streetAddress)}</p>
                       <p>${escapeHtml(order.deliveryAddress.suburb)}, ${escapeHtml(order.deliveryAddress.city)}</p>
                       <p>${escapeHtml(order.deliveryAddress.province)}, ${escapeHtml(order.deliveryAddress.postalCode)}</p>
                       <p>${escapeHtml(order.deliveryAddress.country)}</p>
                       ${order.deliveryAddress.deliveryNotes ? `<p><strong>Notes:</strong> ${escapeHtml(order.deliveryAddress.deliveryNotes)}</p>` : ""}`
                    : `<p>No delivery address on file.</p>`
            }
          </div>

          ${
            order.payment
              ? `
          <div class="order-confirmation__card">
            <h3>Payment</h3>
            <div class="order-confirmation__row"><span>Method</span><span>${escapeHtml(humanizeEnum(order.payment.method))}</span></div>
            <div class="order-confirmation__row"><span>Status</span>${renderStatusBadge(order.payment.status)}</div>
            <div class="order-confirmation__row"><span>Amount</span><span>${formatCurrency(order.payment.amount)}</span></div>
            ${order.payment.provider ? `<div class="order-confirmation__row"><span>Provider</span><span>${escapeHtml(order.payment.provider)}</span></div>` : ""}
            ${order.payment.paidAt ? `<div class="order-confirmation__row"><span>Paid At</span><span>${formatDateTime(order.payment.paidAt)}</span></div>` : ""}
          </div>
          `
              : ""
          }

        </div>

        ${
          order.shipping && !order.isDigitalOnly
            ? `
        <div class="order-confirmation__card">
          ${
            order.shipping.trackingUrl
              ? `<div class="order-confirmation__row"><span>Tracking Link</span><a href="${escapeHtml(order.shipping.trackingUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(order.shipping.trackingUrl)}</a></div>`
              : ""
          }
          ${order.shipping.shippedAt ? `<div class="order-confirmation__row"><span>Shipped At</span><span>${formatDateTime(order.shipping.shippedAt)}</span></div>` : ""}
          ${order.shipping.deliveredAt ? `<div class="order-confirmation__row"><span>Delivered At</span><span>${formatDateTime(order.shipping.deliveredAt)}</span></div>` : ""}
          ${renderShippingUpdateForm(order)}
        </div>
        `
            : ""
        }

        <div class="order-confirmation__card">
          ${order.isDigitalOnly ? renderDigitalOnlyAdminNotice() : renderFulfilmentPanel(order, packagingProfiles)}
        </div>

        <div class="order-confirmation__card">
          <h3>Items</h3>
          ${renderItemsTable(order.items)}
          <div class="order-confirmation__row"><span>Subtotal</span><span>${formatCurrency(order.subtotal)}</span></div>
          <div class="order-confirmation__row"><span>Delivery Fee</span><span>${order.deliveryFee === 0 ? "Free" : formatCurrency(order.deliveryFee)}</span></div>
          ${order.preorderDiscountTotal ? `<div class="order-confirmation__row"><span>First Preorder Discount</span><span>-${formatCurrency(order.preorderDiscountTotal)}</span></div>` : ""}
          ${
            order.discountTotal - (order.preorderDiscountTotal || 0) > 0
              ? `<div class="order-confirmation__row"><span>${order.couponCode ? `Coupon Discount (${escapeHtml(order.couponCode)})` : "Referral Discount"}</span><span>-${formatCurrency(order.discountTotal - (order.preorderDiscountTotal || 0))}</span></div>`
              : ""
          }
          <div class="order-confirmation__row admin-total-row"><span>Total</span><span>${formatCurrency(order.total)}</span></div>
        </div>

        ${renderReferralSection(order)}

        <div class="order-confirmation__card">
          ${renderStatusUpdateSection(order)}
        </div>

        <div class="order-confirmation__card">
          <h3>Status History</h3>
          ${renderStatusHistoryTimeline(statusHistory)}
        </div>
      </section>
    `;
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return renderAdminRedirecting();
    }
    if (error instanceof ApiError && error.status === 404) {
      return renderNotFound(orderNumber);
    }
    return renderAdminConnectionError(isBackendUnavailable(error));
  }
}
