// Milestone 207: payments that need a person. A late payment, a payment
// on a cancelled order, a second separate payment, or a payment PayFast
// shows without a notification. Nothing here refunds anyone: an admin
// either accepts the payment (confirming the order, stock re-checked) or
// resolves it with a note after handling it by hand.

import { getPaymentExceptions } from "../js/api/adminCheckoutApi.js";
import { consumePendingAdminMessage, isBackendUnavailable, isUnauthenticated, redirectToAdminLogin, renderAdminConnectionError, renderAdminRedirecting } from "../js/adminGuard.js";
import { renderAdminNav } from "../components/adminNav.js";
import { formatCurrency, formatDate } from "../js/adminFormat.js";
import { escapeHtml } from "../js/search.js";

function renderException(x) {
  const open = x.status === "OPEN";
  return `
    <article class="admin-card" data-payment-exception="${escapeHtml(x.id)}">
      <h2 class="admin-section-title">${escapeHtml(x.label)}</h2>
      <p>
        <a href="/admin/orders/${encodeURIComponent(x.order.orderNumber)}">${escapeHtml(x.order.orderNumber)}</a>
        &middot; ${escapeHtml(x.order.customerName)} (${escapeHtml(x.order.customerEmail)})
        &middot; Order total ${formatCurrency(x.order.total)}${x.amount !== null ? ` &middot; Payment ${formatCurrency(x.amount)}` : ""}
      </p>
      <p>${escapeHtml(x.detail)}</p>
      <p class="admin-page__subtitle">Raised ${formatDate(x.createdAt)}${x.pfPaymentId ? ` &middot; PayFast payment ${escapeHtml(x.pfPaymentId)}` : ""}${x.attemptReference ? ` &middot; Attempt ${escapeHtml(x.attemptReference)}` : ""}</p>
      ${
        open
          ? `
        <form class="admin-product-form" data-payment-exception-form="${escapeHtml(x.id)}" novalidate>
          <div class="form-field">
            <label class="form-field__label" for="note-${escapeHtml(x.id)}">Decision note (required)</label>
            <textarea id="note-${escapeHtml(x.id)}" class="form-field__input" name="note" rows="2" maxlength="1000" placeholder="What you checked and what you decided"></textarea>
          </div>
          <div class="form-banner form-banner--error" data-payment-exception-banner hidden></div>
          ${x.canAcceptPayment ? `<button type="submit" class="btn btn--primary" data-exception-action="accept">Accept payment and confirm order</button>` : ""}
          <button type="submit" class="btn btn--secondary" data-exception-action="resolve">Resolve without confirming</button>
        </form>`
          : `<p><strong>Resolved</strong> ${x.resolvedAt ? formatDate(x.resolvedAt) : ""} by ${escapeHtml(x.resolvedByAdminEmail || "")}: ${escapeHtml(x.resolutionNote || "")}</p>`
      }
    </article>
  `;
}

export async function renderAdminPaymentExceptions({ query } = {}) {
  const showAll = query?.get("status") === "ALL";
  try {
    const response = await getPaymentExceptions(showAll ? "ALL" : "OPEN");
    const { exceptions } = response.data;
    const message = consumePendingAdminMessage();
    return `
      <section class="container admin-page">
        ${renderAdminNav("orders")}
        <h1 class="admin-page__title">Payment exceptions</h1>
        <p class="admin-page__subtitle">
          Payments that need a person to decide. Nothing is refunded, cancelled or sent to a customer automatically.
          ${showAll ? `<a href="/admin/payment-exceptions">Show open only</a>` : `<a href="/admin/payment-exceptions?status=ALL">Show resolved too</a>`}
        </p>
        ${message ? `<div class="form-banner form-banner--success">${escapeHtml(message)}</div>` : ""}
        ${exceptions.length ? exceptions.map(renderException).join("") : `<p class="admin-empty">${showAll ? "No payment exceptions yet." : "No open payment exceptions."}</p>`}
      </section>
    `;
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return renderAdminRedirecting();
    }
    return renderAdminConnectionError(isBackendUnavailable(error));
  }
}
