// Milestone 206: monthly courier spend against what customers paid for
// delivery. Read-only; it never changes prices or fees.

import { getCourierCosts } from "../js/api/adminCourierApi.js";
import { isBackendUnavailable, isUnauthenticated, redirectToAdminLogin, renderAdminConnectionError, renderAdminRedirecting } from "../js/adminGuard.js";
import { renderAdminNav } from "../components/adminNav.js";
import { formatCurrency, formatDate } from "../js/adminFormat.js";
import { escapeHtml } from "../js/search.js";

const DELIVERY_LABELS = { COURIER_DOOR: "Door", COURIER_LOCKER: "Locker" };

function money(value) {
  return value === null || value === undefined ? "Not known" : formatCurrency(value);
}

function shiftMonth(month, delta) {
  const [year, m] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, m - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export async function renderAdminCourierCosts({ query } = {}) {
  try {
    const response = await getCourierCosts(query?.get("month") || "");
    const report = response.data;
    const t = report.totals;

    return `
      <section class="container admin-page">
        ${renderAdminNav("courier")}
        <a class="admin-back-link" href="/admin/courier-settings">&larr; Courier Settings</a>
        <h1 class="admin-page__title">Courier Costs</h1>
        <p class="admin-page__subtitle">Confirmed courier orders placed this month (South African time), with every parcel counted. The same figures as the Profit report and Analytics.</p>
        <div class="admin-pagination">
          <a class="btn btn--secondary btn--sm" href="/admin/courier-costs?month=${shiftMonth(report.month, -1)}">Previous month</a>
          <span class="admin-pagination__label">${escapeHtml(report.month)}</span>
          <a class="btn btn--secondary btn--sm" href="/admin/courier-costs?month=${shiftMonth(report.month, 1)}">Next month</a>
        </div>

        <div class="admin-order-detail__grid">
          <div class="order-confirmation__card">
            <h3>Month totals</h3>
            <div class="order-confirmation__row"><span>Delivery charged to customers</span><span>${formatCurrency(t.deliveryCharged)}</span></div>
            <div class="order-confirmation__row"><span>Courier estimates</span><span>${formatCurrency(t.estimatedCourierCost)}</span></div>
            <div class="order-confirmation__row"><span>Courier actual spend</span><span>${formatCurrency(t.actualCourierCost)}</span></div>
            <div class="order-confirmation__row"><span>Packaging</span><span>${formatCurrency(t.packagingCost)}</span></div>
            <div class="order-confirmation__row admin-total-row"><span>Delivery profit or loss</span><span class="${t.profitOrLoss < 0 ? "admin-fulfilment__loss" : ""}">${formatCurrency(t.profitOrLoss)}</span></div>
            <div class="order-confirmation__row"><span>Orders where delivery cost more than charged</span><span>${t.ordersOverCharge}</span></div>
          </div>
        </div>
        <p class="admin-product-form__hint">Free-delivery orders show a loss by design: the customer paid nothing for delivery. Customer delivery fees are never changed from here.</p>

        ${
          report.rows.length
            ? `
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead><tr><th>Order</th><th>Date</th><th>Method</th><th>Charged</th><th>Estimate</th><th>Actual</th><th>Packaging</th><th>Profit or loss</th></tr></thead>
            <tbody>
              ${report.rows
                .map(
                  (row) => `
                <tr${row.costs.costExceedsCharge ? ' class="admin-table__row--warning"' : ""}>
                  <td><a href="/admin/orders/${encodeURIComponent(row.orderNumber)}">${escapeHtml(row.orderNumber)}</a></td>
                  <td>${formatDate(row.createdAt)}</td>
                  <td>${escapeHtml(DELIVERY_LABELS[row.deliveryMethod] || row.deliveryMethod)}</td>
                  <td>${formatCurrency(row.costs.deliveryCharged)}</td>
                  <td>${money(row.costs.estimatedCourierCost)}</td>
                  <td>${money(row.costs.actualCourierCost)}</td>
                  <td>${money(row.costs.packagingCost)}</td>
                  <td>${money(row.costs.profitOrLoss)}</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>`
            : `<p class="admin-empty">No courier orders this month.</p>`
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
