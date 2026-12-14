// Admin orders list page (Version 7, Milestone 59). Each row links to
// the order detail page, where all actions live. Milestone 206 adds
// fulfilment view tabs. Milestone 207 adds checkout views: the page now
// opens on confirmed orders, and provisional checkouts, abandoned
// checkouts, payment exceptions and test orders each have their own tab.

import { getAdminOrders } from "../js/api/adminDashboardApi.js";
import { isBackendUnavailable, isUnauthenticated, redirectToAdminLogin, renderAdminConnectionError, renderAdminRedirecting } from "../js/adminGuard.js";
import { renderAdminNav } from "../components/adminNav.js";
import { formatCurrency, formatDate, renderStatusBadge } from "../js/adminFormat.js";
import { escapeHtml } from "../js/search.js";

const DELIVERY_LABELS = { COURIER_DOOR: "Door", COURIER_LOCKER: "Locker", COLLECTION: "Collection" };

function renderOrdersTable(orders) {
  if (orders.length === 0) {
    return `<p class="admin-empty">No orders found.</p>`;
  }

  return `
    <div class="admin-table-wrap">
      <table class="admin-table">
        <thead>
          <tr>
            <th>Order</th>
            <th>Customer</th>
            <th>Contact</th>
            <th>Items</th>
            <th>Total</th>
            <th>Payment</th>
            <th>Delivery</th>
            <th>Status</th>
            <th>Date</th>
          </tr>
        </thead>
        <tbody>
          ${orders
            .map(
              (order) => `
            <tr>
              <td>
                <a href="/admin/orders/${encodeURIComponent(order.orderNumber)}">${escapeHtml(order.orderNumber)}</a>
                ${order.containsPreorder ? `<span class="badge product-card__badge--preorder admin-orders__preorder-badge">Preorder</span>` : ""}
                ${renderCheckoutBadge(order)}
              </td>
              <td>${escapeHtml(order.customerName)}</td>
              <td>${escapeHtml(order.customerEmail)}<br>${escapeHtml(order.customerPhone)}</td>
              <td>${order.itemCount}</td>
              <td>${formatCurrency(order.total)}</td>
              <td>${renderStatusBadge(order.paymentStatus)}</td>
              <td>${escapeHtml(DELIVERY_LABELS[order.deliveryMethod] || order.deliveryMethod || "")}</td>
              <td>${renderStatusBadge(order.status)}</td>
              <td>${formatDate(order.createdAt)}</td>
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

// Milestone 207: checkout views (adminDashboard.service.ts whereForCheckoutView).
const CHECKOUT_VIEWS = [
  ["confirmed", "Confirmed orders"],
  ["bank_transfer", "Awaiting bank transfer"],
  ["payment_attempts", "Payment attempts"],
  ["abandoned", "Abandoned checkouts"],
  ["exceptions", "Payment exceptions"],
  ["test", "Internal test orders"],
  ["all", "All records"],
];

const CHECKOUT_STATE_BADGES = {
  AWAITING_PAYMENT: "Awaiting payment",
  EXPIRED: "Checkout expired",
  PAYMENT_EXCEPTION: "Payment exception",
};

function renderCheckoutBadge(order) {
  const parts = [];
  if (order.isTestOrder) parts.push(`<span class="badge">Test</span>`);
  const label = CHECKOUT_STATE_BADGES[order.checkoutState];
  if (label) parts.push(`<span class="badge">${label}</span>`);
  return parts.join(" ");
}

function renderCheckoutTabs(activeCheckoutView, counts = {}) {
  return `
    <nav class="admin-view-tabs" aria-label="Order records">
      ${CHECKOUT_VIEWS.map(([view, label]) => {
        const href = view === "confirmed" ? "/admin/orders" : `/admin/orders?checkoutView=${view}`;
        const count = typeof counts[view] === "number" ? ` <span class="admin-view-tabs__count">${counts[view]}</span>` : "";
        const active = view === activeCheckoutView;
        return `<a class="admin-view-tabs__tab${active ? " is-active" : ""}" href="${href}"${active ? ' aria-current="page"' : ""}>${label}${count}</a>`;
      }).join("")}
    </nav>
  `;
}

// Milestone 206: fulfilment views. Payment and fulfilment stay separate:
// each tab is a server-side filter (courierFulfilment.service.ts).
const FULFILMENT_VIEWS = [
  ["awaiting_payment", "Awaiting payment"],
  ["paid", "Paid"],
  ["awaiting_packing", "Awaiting packing"],
  ["ready_for_dispatch", "Ready for dispatch"],
  ["courier_booked", "Courier booked"],
  ["in_transit", "In transit"],
  ["delivered", "Delivered"],
  ["collection", "Customer collection"],
  ["exceptions", "Delivery exceptions"],
];

function renderViewTabs(activeView, counts = {}) {
  return `
    <nav class="admin-view-tabs" aria-label="Order views">
      ${FULFILMENT_VIEWS.map(([view, label]) => {
        const href = view ? `/admin/orders?view=${view}` : "/admin/orders";
        const count = view && typeof counts[view] === "number" ? ` <span class="admin-view-tabs__count">${counts[view]}</span>` : "";
        return `<a class="admin-view-tabs__tab${view === activeView ? " is-active" : ""}" href="${href}"${view === activeView ? ' aria-current="page"' : ""}>${label}${count}</a>`;
      }).join("")}
    </nav>
  `;
}

function renderPagination(result, basePath) {
  if (result.totalPages <= 1) return "";

  const prevDisabled = result.page <= 1;
  const nextDisabled = result.page >= result.totalPages;

  // Hotfix 106C: real path, not a hash fragment — see adminNav.js's own
  // comment for why this was missed by the Milestone 88A migration.
  return `
    <div class="admin-pagination">
      ${prevDisabled ? `<span class="btn btn--secondary btn--sm is-disabled">Previous</span>` : `<a class="btn btn--secondary btn--sm" href="${pageHref(basePath, result.page - 1)}">Previous</a>`}
      <span class="admin-pagination__label">Page ${result.page} of ${result.totalPages}</span>
      ${nextDisabled ? `<span class="btn btn--secondary btn--sm is-disabled">Next</span>` : `<a class="btn btn--secondary btn--sm" href="${pageHref(basePath, result.page + 1)}">Next</a>`}
    </div>
  `;
}

function pageHref(basePath, page) {
  return `${basePath}${basePath.includes("?") ? "&" : "?"}page=${page}`;
}

export async function renderAdminOrders({ query } = {}) {
  const page = Number(query?.get("page")) || 1;
  const requestedView = query?.get("view") || "";
  const view = FULFILMENT_VIEWS.some(([key]) => key === requestedView) ? requestedView : "";
  // A fulfilment view has its own rules; otherwise a checkout view applies,
  // confirmed orders by default.
  const requestedCheckoutView = query?.get("checkoutView") || "";
  const checkoutView = view ? "" : CHECKOUT_VIEWS.some(([key]) => key === requestedCheckoutView) ? requestedCheckoutView : "confirmed";

  try {
    const response = await getAdminOrders({ page, view: view || undefined, checkoutView: checkoutView || undefined });
    const result = response.data;
    const basePath = view ? `/admin/orders?view=${view}` : checkoutView === "confirmed" ? "/admin/orders" : `/admin/orders?checkoutView=${checkoutView}`;

    return `
      <section class="container admin-page">
        ${renderAdminNav("orders")}
        <h1 class="admin-page__title">Orders</h1>
        ${renderCheckoutTabs(checkoutView, result.checkoutViewCounts)}
        ${renderViewTabs(view, result.viewCounts)}
        <p class="admin-page__subtitle">${result.total} record${result.total === 1 ? "" : "s"} in this view${checkoutView === "abandoned" ? ' &middot; <a href="/admin/abandoned-checkouts">Abandoned checkouts overview</a>' : ""}${checkoutView === "exceptions" ? ' &middot; <a href="/admin/payment-exceptions">Review payment exceptions</a>' : ""}</p>
        ${renderOrdersTable(result.orders)}
        ${renderPagination(result, basePath)}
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
