// Milestone 207: abandoned checkouts, read-only. Provisional checkouts that
// ended without payment, and checkout details customers entered without
// placing an order. No reminder emails are sent (owner decision).

import { getAbandonedCheckouts } from "../js/api/adminCheckoutApi.js";
import { isBackendUnavailable, isUnauthenticated, redirectToAdminLogin, renderAdminConnectionError, renderAdminRedirecting } from "../js/adminGuard.js";
import { renderAdminNav } from "../components/adminNav.js";
import { formatCurrency, formatDate } from "../js/adminFormat.js";
import { escapeHtml } from "../js/search.js";

const INTENT_STATUS = { ACTIVE: "Left at checkout", REMINDED: "Reminded earlier", EXPIRED: "Expired" };

export async function renderAdminAbandonedCheckouts() {
  try {
    const { data } = await getAbandonedCheckouts();
    const orders = data.expiredOrders;
    const intents = data.checkoutIntents;
    return `
      <section class="container admin-page">
        ${renderAdminNav("orders")}
        <h1 class="admin-page__title">Abandoned checkouts</h1>
        <p class="admin-page__subtitle">Last 30 days. Reminder emails are switched off; this page is for information only.</p>

        <h2 class="admin-section-title">Checkouts that ended without payment (${orders.length})</h2>
        ${
          orders.length
            ? `<div class="admin-table-wrap"><table class="admin-table">
                <thead><tr><th>Checkout</th><th>Customer</th><th>Lines</th><th>Total</th><th>Started</th><th>Released</th></tr></thead>
                <tbody>${orders
                  .map(
                    (o) => `<tr>
                      <td><a href="/admin/orders/${encodeURIComponent(o.orderNumber)}">${escapeHtml(o.orderNumber)}</a></td>
                      <td>${escapeHtml(o.customerName)}<br>${escapeHtml(o.customerEmail)}</td>
                      <td>${o.itemLines}</td>
                      <td>${formatCurrency(o.total)}</td>
                      <td>${formatDate(o.createdAt)}</td>
                      <td>${o.releasedAt ? formatDate(o.releasedAt) : ""}</td>
                    </tr>`
                  )
                  .join("")}</tbody></table></div>`
            : `<p class="admin-empty">None.</p>`
        }

        <h2 class="admin-section-title">Details entered without an order (${intents.length})</h2>
        ${
          intents.length
            ? `<div class="admin-table-wrap"><table class="admin-table">
                <thead><tr><th>Email</th><th>Account</th><th>Items</th><th>Status</th><th>First seen</th><th>Last activity</th></tr></thead>
                <tbody>${intents
                  .map(
                    (i) => `<tr>
                      <td>${escapeHtml(i.email)}</td>
                      <td>${i.registered ? "Registered" : "Guest"}</td>
                      <td>${i.itemCount}</td>
                      <td>${escapeHtml(INTENT_STATUS[i.status] || i.status)}</td>
                      <td>${formatDate(i.createdAt)}</td>
                      <td>${formatDate(i.lastActivityAt)}</td>
                    </tr>`
                  )
                  .join("")}</tbody></table></div>`
            : `<p class="admin-empty">None.</p>`
        }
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
