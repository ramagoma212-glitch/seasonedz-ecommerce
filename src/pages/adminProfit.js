// Milestone 206.7: internal product costs and profit. ADMIN role only
// (the backend refuses staff accounts). Read and record costs; customer
// prices, delivery fees and the free-delivery threshold never change here.

import { getProfitReport, listProductCosts } from "../js/api/adminProfitApi.js";
import {
  consumePendingAdminMessage,
  isBackendUnavailable,
  isForbidden,
  isUnauthenticated,
  redirectToAdminLogin,
  renderAdminConnectionError,
  renderAdminForbidden,
  renderAdminRedirecting,
} from "../js/adminGuard.js";
import { renderAdminNav } from "../components/adminNav.js";
import { formatCurrency, formatDate } from "../js/adminFormat.js";
import { escapeHtml } from "../js/search.js";

// A loss reads "-R38.86", not "R-38.86".
const formatMoney = (value) => (Number(value) < 0 ? `-${formatCurrency(-Number(value))}` : formatCurrency(value));

const METHOD_LABELS = { COURIER_DOOR: "Door", COURIER_LOCKER: "Locker", COLLECTION: "Collection" };

const money = (value) => (value === null || value === undefined ? "Not known" : formatMoney(value));
const inputValue = (value) => (value === null || value === undefined ? "" : Number(value).toFixed(2));

function marginText(margin) {
  if (!margin || margin.amount === null) return `<span class="admin-badge admin-badge--neutral">Cost not entered</span>`;
  const percent = margin.percent === null ? "" : ` (${margin.percent}%)`;
  return `<span class="${margin.amount < 0 ? "admin-fulfilment__loss" : ""}">${formatMoney(margin.amount)}${percent}</span>`;
}

function handleError(error) {
  if (isUnauthenticated(error)) {
    redirectToAdminLogin();
    return renderAdminRedirecting();
  }
  if (isForbidden(error)) return renderAdminForbidden();
  return renderAdminConnectionError(isBackendUnavailable(error));
}

function subNav(active) {
  return `
    <div class="admin-pagination" data-profit-subnav>
      <a class="btn btn--${active === "profit" ? "primary" : "secondary"} btn--sm" href="/admin/profit">Profit report</a>
      <a class="btn btn--${active === "costs" ? "primary" : "secondary"} btn--sm" href="/admin/product-costs">Product costs</a>
      <a class="btn btn--secondary btn--sm" href="/admin/courier-costs">Courier costs</a>
    </div>
  `;
}

// --- Product costs ------------------------------------------------------------------

function costForm({ kind, id, label, price, costPrice, margin, hint, extra = "" }) {
  return `
    <form class="admin-measurement admin-cost-row" data-admin-cost-form data-kind="${kind}" data-id="${escapeHtml(id)}" novalidate>
      <div class="admin-measurement__head"><strong>${escapeHtml(label)}</strong></div>
      ${extra}
      <div class="admin-cost-row__fields">
        <div class="form-field"><span class="form-field__label">Selling price</span><span class="admin-cost-row__value">${price === null ? "Not set" : formatMoney(price)}</span></div>
        <div class="form-field">
          <label class="form-field__label" for="cost-${kind}-${escapeHtml(id)}">Your cost per unit (R)</label>
          <input id="cost-${kind}-${escapeHtml(id)}" type="number" name="costPrice" class="form-field__input" min="0" max="100000" step="0.01" inputmode="decimal" value="${inputValue(costPrice)}" />
        </div>
        <div class="form-field"><span class="form-field__label">Margin</span><span class="admin-cost-row__value" data-cost-margin>${marginText(margin)}</span></div>
        <div class="form-field admin-cost-row__save"><button type="submit" class="btn btn--secondary btn--sm">Save</button></div>
      </div>
      ${hint ? `<p class="admin-fulfilment__muted">${hint}</p>` : ""}
      <div class="form-banner form-banner--error" data-admin-cost-banner hidden></div>
    </form>
  `;
}

function renderCostProduct(p) {
  if (p.bundle) {
    const parts = p.bundle.components
      .map((c) => `<li>${c.quantity} × ${escapeHtml(c.label)}: ${c.unitCost === null ? "cost not entered" : formatMoney(c.unitCost)}</li>`)
      .join("");
    const partsLine = p.bundle.partsCost === null ? "Parts cost: not known until every part has a cost." : `Parts cost: <strong>${formatMoney(p.bundle.partsCost)}</strong>`;
    return costForm({
      kind: "product",
      id: p.id,
      label: `${p.name} (bundle)`,
      price: p.price,
      costPrice: p.costPrice,
      margin: p.margin,
      extra: `<ul class="admin-fulfilment__list">${parts}</ul><p>${partsLine}</p>`,
      hint: "Leave the cost empty to use the parts cost. Enter a cost only if the bundle costs you something different (for example extra packaging).",
    });
  }
  if (p.variants.length) {
    const productForm = costForm({
      kind: "product",
      id: p.id,
      label: `${p.name}: every option`,
      price: null,
      costPrice: p.costPrice,
      margin: null,
      hint: "Used for every option below that has no cost of its own.",
    });
    const variantForms = p.variants
      .map((v) =>
        costForm({
          kind: "variant",
          id: v.id,
          label: `${v.label}${v.isActive ? "" : " (inactive)"}`,
          price: v.price,
          costPrice: v.costPrice,
          margin: v.margin,
          hint: v.costFrom === "product" ? `Using the product cost (${formatMoney(v.effectiveCost)}).` : "",
        })
      )
      .join("");
    return `<h3>${escapeHtml(p.name)}</h3>${productForm}${variantForms}`;
  }
  return costForm({ kind: "product", id: p.id, label: `${p.name}${p.productType === "DIGITAL" ? " (download)" : ""}`, price: p.price, costPrice: p.costPrice, margin: p.margin });
}

export async function renderAdminProductCosts() {
  try {
    const response = await listProductCosts();
    const { products = [], missingCount = 0, standardPackaging = null } = response.data || {};
    const successMessage = consumePendingAdminMessage();
    const singles = products.filter((p) => !p.bundle);
    const bundles = products.filter((p) => p.bundle);
    const packagingLine = standardPackaging
      ? standardPackaging.packagingCost === null
        ? `The store's standard packaging (${escapeHtml(standardPackaging.name)}) has no cost yet. Enter it under <a href="/admin/courier-settings">Courier, Packaging</a>.`
        : `The store's standard packaging (${escapeHtml(standardPackaging.name)}) costs ${formatMoney(standardPackaging.packagingCost)} per parcel.`
      : "";

    return `
      <section class="container admin-page" data-admin-product-costs>
        ${renderAdminNav("profit")}
        <h1 class="admin-page__title">Product costs</h1>
        ${subNav("costs")}
        <p class="admin-page__subtitle">What one unit of each product costs you. Only admins can see this page. Customers never see these costs, and saving a cost never changes a selling price. ${
          missingCount ? `<strong data-cost-missing-count>${missingCount} item${missingCount === 1 ? " has" : "s have"} no cost yet.</strong>` : ""
        }</p>
        ${packagingLine ? `<p class="admin-product-form__hint">${packagingLine}</p>` : ""}
        ${successMessage ? `<div class="form-banner form-banner--success">${escapeHtml(successMessage)}</div>` : ""}
        <h2 class="admin-section-title">Products</h2>
        ${singles.length ? singles.map(renderCostProduct).join("") : `<p class="admin-empty">No products.</p>`}
        <h2 class="admin-section-title">Bundles</h2>
        ${bundles.length ? bundles.map(renderCostProduct).join("") : `<p class="admin-empty">No bundles.</p>`}
      </section>
    `;
  } catch (error) {
    return handleError(error);
  }
}

// --- Profit report ------------------------------------------------------------------

function shiftMonth(month, delta) {
  const [year, m] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, m - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function currentMonth() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

function periodNav(period) {
  if (period === "all") {
    return `
      <div class="admin-pagination">
        <span class="admin-pagination__label">All time</span>
        <a class="btn btn--secondary btn--sm" href="/admin/profit?period=${currentMonth()}">This month</a>
      </div>`;
  }
  return `
    <div class="admin-pagination">
      <a class="btn btn--secondary btn--sm" href="/admin/profit?period=${shiftMonth(period, -1)}">Previous month</a>
      <span class="admin-pagination__label">${escapeHtml(period)}</span>
      <a class="btn btn--secondary btn--sm" href="/admin/profit?period=${shiftMonth(period, 1)}">Next month</a>
      <a class="btn btn--secondary btn--sm" href="/admin/profit?period=all">All time</a>
    </div>`;
}

function courierCell(p) {
  if (p.courierCost === null) return "Not known";
  return `${formatMoney(p.courierCost)}${p.courierCostKind === "estimate" ? " <small>estimate</small>" : ""}`;
}

function orderNotes(row) {
  const notes = [];
  if (row.missingCostItems.length) notes.push(`No cost for: ${row.missingCostItems.map(escapeHtml).join(", ")}`);
  if (row.profit.usesCurrentCosts) notes.push("Uses today's costs (bought before costs were recorded)");
  if (row.deliveryMethod !== "COLLECTION" && row.profit.courierCost === null) notes.push("No courier quote or booking yet");
  return notes.length ? notes.join(". ") : "";
}

function renderOrderRows(rows) {
  if (!rows.length) return `<p class="admin-empty">No paid orders in this period.</p>`;
  return `
    <div class="admin-table-wrap">
      <table class="admin-table admin-table--stack" data-profit-orders>
        <thead><tr><th>Order</th><th>Date</th><th>Method</th><th>Total paid</th><th>Cost of goods</th><th>Delivery charged</th><th>Courier</th><th>Packaging</th><th>Profit</th><th>Notes</th></tr></thead>
        <tbody>
          ${rows
            .map((row) => {
              const p = row.profit;
              return `
            <tr${p.profit !== null && p.profit < 0 ? ' class="admin-table__row--warning"' : ""} data-profit-order="${escapeHtml(row.orderNumber)}">
              <td data-label="Order"><a href="/admin/orders/${encodeURIComponent(row.orderNumber)}">${escapeHtml(row.orderNumber)}</a></td>
              <td data-label="Date">${formatDate(row.createdAt)}</td>
              <td data-label="Method">${escapeHtml(METHOD_LABELS[row.deliveryMethod] || row.deliveryMethod)}</td>
              <td data-label="Total paid">${formatMoney(row.total)}</td>
              <td data-label="Cost of goods">${money(p.costOfGoods)}</td>
              <td data-label="Delivery charged">${row.deliveryMethod === "COLLECTION" ? "Collected" : formatMoney(p.deliveryCharged)}</td>
              <td data-label="Courier">${row.deliveryMethod === "COLLECTION" ? "None" : courierCell(p)}</td>
              <td data-label="Packaging">${row.deliveryMethod === "COLLECTION" ? "None" : money(p.packagingCost)}</td>
              <td data-label="Profit"><strong class="${p.profit !== null && p.profit < 0 ? "admin-fulfilment__loss" : ""}">${money(p.profit)}</strong></td>
              <td data-label="Notes"><small>${orderNotes(row)}</small></td>
            </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    </div>`;
}

function renderProductRows(products) {
  if (!products.length) return "";
  return `
    <h2 class="admin-section-title">Products sold</h2>
    <div class="admin-table-wrap">
      <table class="admin-table admin-table--stack" data-profit-products>
        <thead><tr><th>Product</th><th>Units</th><th>Sales</th><th>Cost of goods</th><th>Gross margin</th></tr></thead>
        <tbody>
          ${products
            .map((p) => {
              const margin = p.costOfGoods === null ? null : Math.round((p.revenue - p.costOfGoods) * 100) / 100;
              return `
            <tr>
              <td data-label="Product">${escapeHtml(p.label)}</td>
              <td data-label="Units">${p.unitsSold}</td>
              <td data-label="Sales">${formatMoney(p.revenue)}</td>
              <td data-label="Cost of goods">${money(p.costOfGoods)}</td>
              <td data-label="Gross margin">${margin === null ? "Not known" : `${formatMoney(margin)}${p.revenue > 0 ? ` (${Math.round((margin / p.revenue) * 1000) / 10}%)` : ""}`}</td>
            </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    </div>
    <p class="admin-fulfilment__muted">Sales are before order discounts; the profit table above uses what customers actually paid.</p>`;
}

export async function renderAdminProfit({ query } = {}) {
  try {
    const response = await getProfitReport(query?.get("period") || "");
    const report = response.data;
    const t = report.totals;
    const d = report.delivery;
    const incomplete = t.orders - t.ordersWithCompleteCosts;

    return `
      <section class="container admin-page" data-admin-profit>
        ${renderAdminNav("profit")}
        <h1 class="admin-page__title">Profit</h1>
        ${subNav("profit")}
        ${periodNav(report.period)}
        <p class="admin-product-form__hint">Paid orders only. Not included yet: PayFast fees, gift wrap materials and referral commissions. Nothing here changes a customer price or delivery fee.</p>

        <div class="admin-order-detail__grid">
          <div class="order-confirmation__card" data-profit-summary>
            <h3>Summary</h3>
            <div class="order-confirmation__row"><span>Paid orders</span><span>${t.orders}</span></div>
            <div class="order-confirmation__row"><span>Customers paid in total</span><span>${formatMoney(t.revenue)}</span></div>
            <div class="order-confirmation__row"><span>For products (after discounts)</span><span>${formatMoney(t.goodsRevenue)}</span></div>
            <div class="order-confirmation__row"><span>For delivery</span><span>${formatMoney(t.deliveryCharged)}</span></div>
            <div class="order-confirmation__row"><span>Cost of goods (where known)</span><span>${formatMoney(t.costOfGoodsKnown)}</span></div>
            <div class="order-confirmation__row"><span>Courier cost (where known)</span><span>${formatMoney(t.courierCostKnown)}</span></div>
            <div class="order-confirmation__row"><span>Packaging (where known)</span><span>${formatMoney(t.packagingCostKnown)}</span></div>
            <div class="order-confirmation__row admin-total-row"><span>Profit on ${t.ordersWithCompleteCosts} order${t.ordersWithCompleteCosts === 1 ? "" : "s"} with every cost known</span><span class="${t.profitOfCompleteOrders < 0 ? "admin-fulfilment__loss" : ""}" data-profit-total>${formatMoney(t.profitOfCompleteOrders)}</span></div>
            ${incomplete ? `<p class="admin-fulfilment__warning" data-profit-incomplete>${incomplete} order${incomplete === 1 ? " is" : "s are"} missing a product cost or courier cost, so ${incomplete === 1 ? "its" : "their"} profit isn't counted. Enter costs under <a href="/admin/product-costs">Product costs</a>.</p>` : ""}
          </div>
          <div class="order-confirmation__card" data-profit-delivery>
            <h3>Delivery: charged against courier cost</h3>
            <div class="order-confirmation__row"><span>Courier orders</span><span>${d.courierOrders}</span></div>
            <div class="order-confirmation__row"><span>Of which free delivery</span><span>${d.freeDeliveryOrders}</span></div>
            <div class="order-confirmation__row"><span>Delivery charged</span><span>${formatMoney(d.deliveryCharged)}</span></div>
            <div class="order-confirmation__row"><span>Courier cost (${d.ordersWithCourierCost} with a quote or booking)</span><span>${formatMoney(d.courierCostKnown)}</span></div>
            <div class="order-confirmation__row admin-total-row"><span>Delivery result (known orders)</span><span class="${d.deliveryResultKnown < 0 ? "admin-fulfilment__loss" : ""}">${formatMoney(d.deliveryResultKnown)}</span></div>
            <div class="order-confirmation__row"><span>Orders where delivery cost more than charged</span><span>${d.ordersCostingMoreThanCharged}</span></div>
            ${d.ordersWithoutCourierCost ? `<p class="admin-fulfilment__muted">${d.ordersWithoutCourierCost} courier order${d.ordersWithoutCourierCost === 1 ? " has" : "s have"} no courier quote or booking yet, so ${d.ordersWithoutCourierCost === 1 ? "its" : "their"} cost isn't known.</p>` : ""}
            <p class="admin-fulfilment__muted">For reference, live quotes on 13 December 2026 for one flyer were R128.86 door to door (Sandton or Cape Town) against the R90 door fee, and R97.01 to a Small locker compartment against the R60 locker fee. Check current prices with <a href="/admin/courier-test-quote">Test quote</a>.</p>
          </div>
        </div>

        <h2 class="admin-section-title">Orders</h2>
        ${renderOrderRows(report.rows)}
        ${renderProductRows(report.products)}
      </section>
    `;
  } catch (error) {
    return handleError(error);
  }
}
