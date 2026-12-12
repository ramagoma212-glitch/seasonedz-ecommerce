// Admin orders list page (Version 7, Milestone 59). Each row links to
// the order detail page, where all actions live. Milestone 206 adds
// fulfilment view tabs.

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

// Milestone 206: fulfilment views. Payment and fulfilment stay separate:
// each tab is a server-side filter (courierFulfilment.service.ts).
const FULFILMENT_VIEWS = [
  ["", "All orders"],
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

  try {
    const response = await getAdminOrders({ page, view: view || undefined });
    const result = response.data;

    return `
      <section class="container admin-page">
        ${renderAdminNav("orders")}
        <h1 class="admin-page__title">Orders</h1>
        ${renderViewTabs(view, result.viewCounts)}
        <p class="admin-page__subtitle">${result.total} order${result.total === 1 ? "" : "s"}${view ? ` in this view` : " total"}</p>
        ${renderOrdersTable(result.orders)}
        ${renderPagination(result, view ? `/admin/orders?view=${view}` : "/admin/orders")}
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
