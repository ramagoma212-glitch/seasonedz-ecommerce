// Milestone 208: business analytics. ADMIN role only (the backend refuses
// staff accounts). Read-only apart from advertising spend entries.
// Missing data always reads "Not available" with its reason, never zero.
// Tables export to CSV (js/adminAnalyticsActions.js).

import { getAnalyticsReport, getAnalyticsStatus, getWeeklySummary } from "../js/api/adminAnalyticsApi.js";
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
import { escapeHtml } from "../js/search.js";

export const ANALYTICS_TABS = [
  { key: "overview", label: "Business Overview" },
  { key: "sales", label: "Sales" },
  { key: "products", label: "Products" },
  { key: "marketing", label: "Marketing" },
  { key: "checkout", label: "Checkout" },
  { key: "delivery", label: "Delivery and Profit" },
  { key: "weekly", label: "Weekly Summary" },
];

const PERIODS = [
  ["today", "Today"],
  ["yesterday", "Yesterday"],
  ["last_7_days", "Last 7 days"],
  ["last_30_days", "Last 30 days"],
  ["this_month", "This month"],
  ["previous_month", "Previous month"],
  ["custom", "Custom dates"],
];

const PLATFORMS = [
  ["GOOGLE_ADS", "Google Ads"],
  ["FACEBOOK", "Facebook"],
  ["INSTAGRAM", "Instagram"],
  ["TIKTOK", "TikTok"],
  ["OTHER", "Other"],
];

const NA = `<span class="analytics-na">Not available</span>`;
const e = (value) => escapeHtml(String(value ?? ""));

export function formatRand(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  const text = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `-R${text}` : `R${text}`;
}

function formatValue(value, unit) {
  if (value === null || value === undefined) return null;
  if (unit === "rand") return formatRand(value);
  if (unit === "percent") return `${Number(value).toFixed(1)}%`;
  return Number(value).toLocaleString("en-US");
}

const cell = (value, unit = "count") => formatValue(value, unit) ?? NA;

function changeText(metric) {
  if (metric.value === null || metric.previous === null) return "";
  if (metric.unit === "percent") {
    const diff = Math.round((metric.value - metric.previous) * 10) / 10;
    return diff === 0 ? "No change" : `${diff > 0 ? "+" : ""}${diff} pts`;
  }
  if (metric.previous === 0) return metric.value === 0 ? "No change" : "New";
  const change = Math.round(((metric.value - metric.previous) / Math.abs(metric.previous)) * 100);
  return change === 0 ? "No change" : `${change > 0 ? "+" : ""}${change}%`;
}

const QUALITY_BADGES = {
  estimated: `<span class="admin-badge admin-badge--neutral" title="Partial coverage, for example only visitors who accepted analytics">Estimated</span>`,
  incomplete: `<span class="admin-badge admin-badge--warning" title="Some costs are missing">Incomplete</span>`,
};

function card(label, metric) {
  const value = formatValue(metric.value, metric.unit);
  const change = changeText(metric);
  const previous = metric.previous === null ? "" : `Previous: ${formatValue(metric.previous, metric.unit)}`;
  return `
    <div class="analytics-card" data-metric-card="${e(label)}">
      <div class="analytics-card__label">${e(label)} ${QUALITY_BADGES[metric.quality] ?? ""}</div>
      <div class="analytics-card__value">${value ?? NA}</div>
      ${value !== null && change ? `<div class="analytics-card__change">${e(change)} <span class="analytics-card__muted">${e(previous)}</span></div>` : ""}
      ${metric.note ? `<div class="analytics-card__note">${e(metric.note)}</div>` : ""}
    </div>
  `;
}

let tableCount = 0;

// columns: [{ label, value(row) -> html string, csv(row) -> plain value }]
function table(id, title, columns, rows, empty = "Nothing in this period.") {
  tableCount += 1;
  const tableId = `analytics-${id}-${tableCount}`;
  return `
    <div class="analytics-table-block">
      <div class="analytics-table-block__head">
        <h3 class="analytics-subtitle">${e(title)}</h3>
        ${rows.length ? `<button type="button" class="btn btn--secondary btn--sm" data-action="analytics-csv" data-table="${tableId}" data-filename="${e(id)}">Download CSV</button>` : ""}
      </div>
      ${
        rows.length
          ? `<div class="admin-table-wrap"><table class="admin-table analytics-table" id="${tableId}">
              <thead><tr>${columns.map((c) => `<th scope="col">${e(c.label)}</th>`).join("")}</tr></thead>
              <tbody>${rows.map((row) => `<tr>${columns.map((c) => `<td data-csv="${e(c.csv ? c.csv(row) : "")}">${c.value(row)}</td>`).join("")}</tr>`).join("")}</tbody>
            </table></div>`
          : `<p class="admin-empty">${e(empty)}</p>`
      }
    </div>
  `;
}

const col = (label, pick, unit = "count") => ({ label, value: (row) => cell(pick(row), unit), csv: (row) => pick(row) ?? "" });
const textCol = (label, pick) => ({ label, value: (row) => e(pick(row) ?? ""), csv: (row) => pick(row) ?? "" });

function notes(list) {
  return list?.length ? `<ul class="analytics-notes">${list.map((n) => `<li>${e(n)}</li>`).join("")}</ul>` : "";
}

function ga4Banner(ga4) {
  if (!ga4 || ga4.status === "ok") return "";
  return `<div class="demo-notice analytics-ga4-notice" data-ga4-status="${e(ga4.status)}"><span class="demo-notice__icon" aria-hidden="true">&#8505;</span><div><strong>Google Analytics: ${ga4.status === "not_configured" ? "not connected" : "not available right now"}.</strong><p>${e(ga4.reason)} Visitors, sessions, product views and conversion rates show as Not available. Sales, costs and checkout figures come from the store's own records and are unaffected.</p></div></div>`;
}

// --- Tabs -------------------------------------------------------------------------------

function renderOverview(data, status) {
  const m = data.metrics;
  const first = [
    ["Revenue", m.revenue],
    ["Confirmed orders", m.confirmedOrders],
    ["Average order value", m.averageOrderValue],
    ["Order contribution", m.contribution],
    ["Margin", m.margin],
    ["Visitors", m.visitors],
    ["Sessions", m.sessions],
    ["Website conversion", m.conversionRate],
  ];
  const second = [
    ["Product revenue", m.productRevenue],
    ["Delivery revenue", m.deliveryRevenue],
    ["Discounts", m.discounts],
    ["Refunds", m.refunds],
    ["Cost of goods", m.costOfGoods],
    ["Courier cost", m.courierCost],
    ["Packaging cost", m.packagingCost],
    ["New customers", m.newCustomers],
    ["Returning customers", m.returningCustomers],
  ];
  const cov = data.costCoverage;
  return `
    <div class="analytics-cards">${first.map(([l, x]) => card(l, x)).join("")}</div>
    <h2 class="admin-section-title">Revenue and costs</h2>
    <div class="analytics-cards analytics-cards--compact">${second.map(([l, x]) => card(l, x)).join("")}</div>
    <p class="analytics-definition">${e(data.contributionDefinition)}</p>
    ${
      cov.orders && cov.ordersWithCompleteCosts < cov.orders
        ? `<div class="form-banner form-banner--error" data-cost-coverage>${cov.orders - cov.ordersWithCompleteCosts} of ${cov.orders} orders are missing costs${cov.productsMissingCost.length ? ` (${e(cov.productsMissingCost.slice(0, 5).join(", "))}${cov.productsMissingCost.length > 5 ? "..." : ""})` : ""}. <a href="/admin/product-costs">Add product costs</a>.</div>`
        : ""
    }
    ${renderGa4Setup(status)}
    ${renderSearchConsole(data.searchConsole)}
  `;
}

function renderSearchConsole(report) {
  if (!report || report.status === "disabled") return "";
  if (report.status !== "ok") return `<p class="analytics-definition">Google Search Console · ${report.status === "empty" ? "No final data for these dates." : "Unavailable. Check API and property access."}</p>`;
  const stats = r => `${e(r.clicks)} clicks · ${e(r.impressions)} impressions · ${e((r.ctr * 100).toFixed(1))}% CTR · average position ${e(r.position.toFixed(1))}`;
  return `<section class="analytics-table-block">
    <h3>Google Search Console · Web</h3>
    <p>${stats(report.totals)}</p>
    <p class="analytics-definition">${e(report.site)} · ${e(report.from)} to ${e(report.to)} (Pacific time). Final data can lag. Fetched ${e(report.fetchedAt)}. Selected queries exclude some private searches and do not add up to the totals.</p>
    <ul>${report.queries.map(row => `<li><strong>${e(row.query)}</strong> · ${stats(row)}</li>`).join("")}</ul>
  </section>`;
}

function renderGa4Setup(status) {
  const ga4 = status?.ga4;
  if (!ga4) return "";
  if (ga4.configured) return `<p class="analytics-definition">Google Analytics connected (property ${e(ga4.propertyId)}, read-only account ${e(ga4.serviceAccountEmail)}).</p>`;
  return `
    <details class="analytics-setup" data-ga4-setup>
      <summary>How to connect Google Analytics (free, about 10 minutes)</summary>
      ${ga4.problem ? `<p class="form-banner form-banner--error">${e(ga4.problem)}</p>` : ""}
      <ol>
        <li>Go to <strong>console.cloud.google.com</strong> with the Google account that owns the GA4 property, and create a project (for example "Seasonedz Analytics").</li>
        <li>APIs and Services &gt; Library: search for <strong>Google Analytics Data API</strong> and click Enable.</li>
        <li>IAM and Admin &gt; Service Accounts &gt; Create service account (for example "seasonedz-reporting"). Skip the optional roles. Open it &gt; Keys &gt; Add key &gt; Create new key &gt; JSON. A file downloads.</li>
        <li>In Google Analytics: Admin &gt; Property access management &gt; + &gt; Add users: enter the service account's email (it ends in iam.gserviceaccount.com), role <strong>Viewer</strong>, untick "Notify new users", Add.</li>
        <li>In Google Analytics: Admin &gt; Property details: copy the <strong>Property ID</strong> (a number, not the G-... Measurement ID). Check that the property's time zone is South Africa.</li>
        <li>In Render, open the backend service &gt; Environment &gt; add <strong>GA4_PROPERTY_ID</strong> (the number) and <strong>GA4_SERVICE_ACCOUNT_JSON</strong> (open the JSON file in Notepad and paste its whole contents). Save; Render restarts the service.</li>
      </ol>
      <p>Never put the JSON file in GitHub, email or chat. The account can only read reports; it cannot change anything.</p>
    </details>
  `;
}

function renderSales(data) {
  const max = Math.max(0, ...data.daily.map((d) => d.revenue));
  const bar = (v) => (max > 0 ? `<span class="analytics-bar" style="width:${Math.round((v / max) * 100)}%"></span>` : "");
  const d = data.discounts;
  return `
    ${table("daily-sales", "Daily sales", [
      textCol("Date", (r) => r.date),
      col("Orders", (r) => r.orders),
      { label: "Revenue", value: (r) => `<span class="analytics-bar-cell">${bar(r.revenue)}<span>${formatRand(r.revenue)}</span></span>`, csv: (r) => r.revenue },
    ], data.daily)}
    <div class="analytics-grid">
      ${table("sales-by-delivery", "By delivery method", [textCol("Method", (r) => r.label), col("Orders", (r) => r.orders), col("Revenue", (r) => r.revenue, "rand"), col("Delivery charged", (r) => r.deliveryCharged, "rand")], data.byDeliveryMethod)}
      ${table("sales-by-payment", "By payment method", [textCol("Payment", (r) => r.label), col("Orders", (r) => r.orders), col("Revenue", (r) => r.revenue, "rand")], data.byPaymentMethod)}
    </div>
    ${table("discounts", "Discounts", [textCol("Type", (r) => r.type), col("Amount", (r) => r.amount, "rand")], [
      { type: "Coupons", amount: d.coupon },
      { type: "Referral links", amount: d.referral },
      { type: "Preorder discount", amount: d.preorder },
      { type: "Other", amount: d.other },
      { type: "Total", amount: d.total },
    ])}
    ${table("refunds", "Refunded orders", [{ label: "Order", value: (r) => `<a href="/admin/orders/${encodeURIComponent(r.orderNumber)}">${e(r.orderNumber)}</a>`, csv: (r) => r.orderNumber }, textCol("Placed", (r) => r.date), col("Total", (r) => r.total, "rand")], data.refunds, "No refunded orders from this period.")}
    ${table("confirmed-orders", "Confirmed orders", [
      { label: "Order", value: (r) => `<a href="/admin/orders/${encodeURIComponent(r.orderNumber)}">${e(r.orderNumber)}</a>`, csv: (r) => r.orderNumber },
      textCol("Date", (r) => r.date),
      textCol("Delivery", (r) => r.deliveryMethod),
      textCol("Payment", (r) => r.paymentMethod),
      col("Items", (r) => r.items),
      col("Discount", (r) => r.discount, "rand"),
      col("Total", (r) => r.total, "rand"),
    ], data.orders, "No confirmed orders in this period.")}
  `;
}

function renderProducts(data) {
  const list = (items, render) => (items.length ? `<ul class="analytics-list">${items.map(render).join("")}</ul>` : `<p class="admin-empty">None.</p>`);
  return `
    ${ga4Banner(data.ga4)}
    <div class="analytics-grid">
      <div><h3 class="analytics-subtitle">Best sellers</h3>${list(data.bestSellers, (p) => `<li>${e(p.name)}: ${p.unitsSold} sold, ${formatRand(p.revenue)}</li>`)}</div>
      <div><h3 class="analytics-subtitle">Not selling</h3>${list(data.underperforming.slice(0, 8), (p) => `<li>${e(p.name)}: ${e(p.reason)}</li>`)}</div>
    </div>
    ${data.productsMissingCost.length ? `<div class="form-banner form-banner--error">No cost price yet: ${e(data.productsMissingCost.join(", "))}. <a href="/admin/product-costs">Add product costs</a>.</div>` : ""}
    ${table("products", "Product performance", [
      { label: "Product", value: (r) => `${e(r.name)}${r.isBundle ? ` <span class="admin-badge admin-badge--neutral">Bundle</span>` : ""}`, csv: (r) => r.name },
      col("Views", (r) => r.views),
      col("Adds to cart", (r) => r.addsToCart),
      col("Add-to-cart rate", (r) => r.addToCartRate, "percent"),
      col("Orders", (r) => r.orders),
      col("Units", (r) => r.unitsSold),
      col("Revenue", (r) => r.revenue, "rand"),
      { label: "Cost", value: (r) => (r.costMissing ? `<span class="admin-badge admin-badge--warning">Cost missing</span>` : cell(r.costOfGoods, "rand")), csv: (r) => (r.costMissing ? "missing" : r.costOfGoods ?? "") },
      col("Contribution", (r) => r.contribution, "rand"),
      col("Margin", (r) => r.margin, "percent"),
      col("Conversion", (r) => r.conversionRate, "percent"),
    ], data.products)}
    ${notes(data.notes)}
  `;
}

function renderMarketing(data) {
  const today = new Date().toISOString().slice(0, 10);
  return `
    ${ga4Banner(data.ga4)}
    ${table("channels", "Traffic and sales by source", [
      textCol("Source", (r) => r.label),
      col("Sessions", (r) => r.sessions),
      col("Visitors", (r) => r.users),
      col("Orders", (r) => r.orders),
      col("Revenue", (r) => r.revenue, "rand"),
      col("Conversion", (r) => r.conversionRate, "percent"),
      col("Ad spend", (r) => r.spend || null, "rand"),
      { label: "Ad return", value: (r) => (r.adReturn === null ? NA : `${Number(r.adReturn).toFixed(2)}x`), csv: (r) => r.adReturn ?? "" },
    ], data.channels, "No traffic or attributed sales in this period.")}
    <p class="analytics-definition">${data.unattributed.orders} order(s) worth ${formatRand(data.unattributed.revenue)} have no source recorded. ${e(data.unattributed.reason)}</p>
    ${table("campaigns", "Campaigns (UTM)", [
      textCol("Campaign", (r) => r.campaign),
      col("Sessions", (r) => r.sessions),
      col("Orders", (r) => r.orders),
      col("Revenue", (r) => r.revenue, "rand"),
      col("Conversion", (r) => r.conversionRate, "percent"),
      col("Ad spend", (r) => r.spend || null, "rand"),
      { label: "Ad return", value: (r) => (r.adReturn === null ? NA : `${Number(r.adReturn).toFixed(2)}x`), csv: (r) => r.adReturn ?? "" },
    ], data.campaigns, "No tagged campaigns in this period. Create tagged links in Marketing Link Builder.")}
    <h3 class="analytics-subtitle">Referral programme</h3>
    <p>${data.referralProgramme.orders} order(s), ${formatRand(data.referralProgramme.revenue)} revenue, ${formatRand(data.referralProgramme.discounts)} referral discounts, ${formatRand(data.referralProgramme.commissions)} commission.</p>
    <h2 class="admin-section-title">Advertising spend</h2>
    <form class="admin-product-form analytics-spend-form" data-analytics-spend-form novalidate>
      <div class="admin-product-form__row">
        <div class="form-field"><label class="form-field__label" for="spendDate">Date</label><input class="form-field__input" type="date" id="spendDate" name="spendDate" max="${today}" required /></div>
        <div class="form-field"><label class="form-field__label" for="spendPlatform">Platform</label><select class="form-field__input" id="spendPlatform" name="platform" required><option value="">Choose</option>${PLATFORMS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
        <div class="form-field"><label class="form-field__label" for="spendCampaign">Campaign <span class="form-field__optional">(optional)</span></label><input class="form-field__input" id="spendCampaign" name="campaign" maxlength="150" placeholder="same name as the UTM campaign" /></div>
        <div class="form-field"><label class="form-field__label" for="spendAmount">Amount spent (R)</label><input class="form-field__input" id="spendAmount" name="amount" inputmode="decimal" required /></div>
      </div>
      <div class="form-field"><label class="form-field__label" for="spendNotes">Notes <span class="form-field__optional">(optional)</span></label><input class="form-field__input" id="spendNotes" name="notes" maxlength="500" /></div>
      <div class="form-banner form-banner--error" data-analytics-spend-banner hidden></div>
      <button type="submit" class="btn btn--primary btn--sm">Save spend</button>
      <p class="form-field__hint">Enter what the platform actually billed. Advertising return is only calculated where revenue could be attributed.</p>
    </form>
    ${table("ad-spend", "Spend entered for this period", [
      textCol("Date", (r) => r.spendDate),
      textCol("Platform", (r) => r.platformLabel),
      textCol("Campaign", (r) => r.campaign),
      col("Amount", (r) => r.amount, "rand"),
      textCol("Notes", (r) => r.notes),
      { label: "", value: (r) => `<button type="button" class="btn btn--secondary btn--sm" data-action="analytics-delete-spend" data-spend-id="${e(r.id)}">Delete</button>`, csv: () => "" },
    ], data.spend.entries, "No advertising spend entered for this period.")}
    ${notes(data.notes)}
  `;
}

function renderCheckout(data) {
  const drop = data.funnel.biggestDrop;
  return `
    ${ga4Banner(data.ga4)}
    ${drop ? `<div class="demo-notice"><span class="demo-notice__icon" aria-hidden="true">&#9888;</span><div><strong>Biggest drop: ${e(drop.label)}</strong><p>Only ${drop.rateFromPrevious}% of the previous step got this far.</p></div></div>` : ""}
    ${table("funnel", "Customer journey", [
      textCol("Step", (r) => r.label),
      col("Count", (r) => r.value),
      { label: "From previous step", value: (r) => (r.rateFromPrevious === null ? "" : `${r.rateFromPrevious}%${r.comparable ? "" : " (different sources)"}`), csv: (r) => r.rateFromPrevious ?? "" },
      textCol("Source", (r) => (r.source === "ga4" ? "Google Analytics" : "Store records")),
    ], data.funnel.steps)}
    <div class="analytics-grid">
      ${table("payment-attempts", "PayFast payment attempts", [textCol("Result", (r) => r.label), col("Count", (r) => r.value)], [
        { label: "Attempts started", value: data.paymentAttempts.total },
        { label: "Confirmed by PayFast", value: data.paymentAttempts.confirmed },
        { label: "Failed or cancelled (PayFast)", value: data.paymentAttempts.failedOrCancelled },
        { label: "Confirmed not paid (admin)", value: data.paymentAttempts.confirmedNotPaid },
        { label: "Still unresolved", value: data.paymentAttempts.unresolved },
      ])}
      ${table("checkout-outcomes", "Checkouts started", [textCol("Outcome", (r) => r.label), col("Count", (r) => r.value)], [
        { label: "Started", value: data.checkoutStarts },
        { label: "Bought within a day", value: data.outcomes.convertedWithin24h },
        { label: "Came back and bought later (recovered)", value: data.outcomes.recoveredLater },
        { label: "Abandoned", value: data.outcomes.abandoned },
        { label: "Still in progress", value: data.outcomes.stillInProgress },
        { label: "Expired provisional checkouts", value: data.outcomes.expiredProvisionalCheckouts },
      ])}
    </div>
    <p>Needs attention now: <a href="/admin/orders?checkoutView=exceptions">${data.attentionNow.openPaymentExceptions} open payment exception(s)</a>, <a href="/admin/orders?checkoutView=payment_attempts">${data.attentionNow.unresolvedPaymentAttempts} unresolved payment attempt(s)</a>, <a href="/admin/orders?checkoutView=abandoned">abandoned checkouts</a>.</p>
    ${table("conversion-by-delivery", "Orders placed and paid, by delivery method", [textCol("Method", (r) => r.label), col("Orders placed", (r) => r.ordersPlaced), col("Paid", (r) => r.confirmed), col("Paid rate", (r) => r.conversionRate, "percent")], data.byDeliveryMethod)}
    ${notes(data.notes)}
  `;
}

function renderDelivery(data) {
  const p = data.profit;
  const money = (label, value, note) => card(label, { value, previous: null, unit: "rand", quality: value === null ? "unavailable" : "measured", note: note ?? null });
  return `
    <div class="analytics-cards">
      ${money("Revenue", p.revenue)}
      ${money("Cost of goods (known)", p.costOfGoodsKnown)}
      ${money("Courier cost (known)", p.courierCostKnown)}
      ${money("Packaging cost", p.packagingCostKnown)}
      ${card("Order contribution", { value: p.contribution, previous: null, unit: "rand", quality: p.orders > p.ordersWithCompleteCosts ? "incomplete" : "measured", note: `${p.ordersWithCompleteCosts} of ${p.orders} orders have complete costs.` })}
      ${card("Margin", { value: p.margin, previous: null, unit: "percent", quality: p.orders > p.ordersWithCompleteCosts ? "incomplete" : "measured", note: null })}
      ${money("Advertising spend entered", p.advertisingSpendEntered)}
      ${money("Contribution after advertising", p.contributionAfterAdvertising, "Still not net profit: fees and overheads are not included.")}
    </div>
    <p class="analytics-definition">${e(data.contributionDefinition)} <a href="/admin/profit">Profit report</a> &middot; <a href="/admin/product-costs">Product costs</a> &middot; <a href="/admin/courier-costs">Courier costs</a></p>
    ${table("delivery-methods", "Delivery methods", [
      textCol("Method", (r) => r.label),
      col("Orders", (r) => r.orders),
      col("Revenue", (r) => r.revenue, "rand"),
      col("Delivery charged", (r) => r.deliveryCharged, "rand"),
      col("Courier cost", (r) => r.courierCost, "rand"),
      col("Average courier cost", (r) => r.averageCourierCost, "rand"),
      col("Packaging", (r) => r.packagingCost, "rand"),
      col("Delivery result", (r) => r.deliveryResult, "rand"),
      col("Missing courier cost", (r) => r.ordersMissingCourierCost),
    ], data.byDeliveryMethod)}
    <p>Free delivery: ${data.freeDelivery.orders} courier order(s), known courier cost ${formatRand(data.freeDelivery.courierCostKnown)}${data.freeDelivery.ordersMissingCost ? ` (${data.freeDelivery.ordersMissingCost} without a cost)` : ""}. Delivery subsidy (courier and packaging above what was charged): ${formatRand(data.deliverySubsidy.amount)} over ${data.deliverySubsidy.ordersCounted} order(s).</p>
    ${table("courier-estimate-vs-actual", "Estimated against actual courier cost", [
      { label: "Order", value: (r) => `<a href="/admin/orders/${encodeURIComponent(r.orderNumber)}">${e(r.orderNumber)}</a>`, csv: (r) => r.orderNumber },
      col("Estimated", (r) => r.estimated, "rand"),
      col("Actual", (r) => r.actual, "rand"),
      col("Difference", (r) => r.difference, "rand"),
    ], data.estimatedVsActual.orders, "No order has both an estimate and a booked cost yet.")}
    <h2 class="admin-section-title">Needs attention</h2>
    <ul class="analytics-list">
      <li>${data.attention.paidCourierOrdersNotBookedYet} paid courier order(s) not booked yet. <a href="/admin/orders?view=awaiting_packing">Open fulfilment</a></li>
      <li>Courier orders without any courier cost: ${data.attention.courierOrdersWithoutCost.length ? e(data.attention.courierOrdersWithoutCost.join(", ")) : "none"}.</li>
      <li>Orders that cost more to deliver than was charged: ${data.attention.ordersCostingMoreThanCharged.length ? data.attention.ordersCostingMoreThanCharged.map((o) => `${e(o.orderNumber)} (${formatRand(o.deliveryResult)})`).join(", ") : "none"}.</li>
      <li>Orders with a product missing its cost: ${data.attention.ordersMissingProductCost.length ? data.attention.ordersMissingProductCost.map((o) => e(o.orderNumber)).join(", ") : "none"}.</li>
    </ul>
  `;
}

function renderWeekly(data) {
  return `
    ${ga4Banner(data.ga4)}
    <p class="admin-page__subtitle">Monday ${e(data.week.from)} to Sunday ${e(data.week.to)}, compared with the week before.</p>
    <dl class="analytics-summary">${data.sections.map((s) => `<dt>${e(s.area)}</dt><dd>${e(s.text)}</dd>`).join("")}</dl>
    <h2 class="admin-section-title">Recommended actions</h2>
    ${
      data.recommendations.length
        ? `<ol class="analytics-recommendations">${data.recommendations.map((r) => `<li data-recommendation><strong>${e(r.title)}</strong> <span class="admin-badge admin-badge--neutral">${e(r.area)}</span><p>${e(r.evidence)}</p><p class="analytics-recommendations__action">${e(r.action)}</p></li>`).join("")}</ol>`
        : `<p class="admin-empty">Nothing needs attention this week.</p>`
    }
    <p class="analytics-definition">${e(data.note)}</p>
  `;
}

// --- Page -------------------------------------------------------------------------------

function periodForm(range, tab) {
  const key = range?.key ?? "last_30_days";
  return `
    <form class="analytics-period" data-analytics-period-form data-tab="${e(tab)}">
      <label class="visually-hidden" for="analyticsPeriod">Period</label>
      <select id="analyticsPeriod" name="period" class="form-field__input">
        ${PERIODS.map(([v, l]) => `<option value="${v}" ${v === key ? "selected" : ""}>${l}</option>`).join("")}
      </select>
      <span class="analytics-period__dates" data-analytics-custom-dates ${key === "custom" ? "" : "hidden"}>
        <label class="visually-hidden" for="analyticsFrom">From</label><input id="analyticsFrom" type="date" name="from" class="form-field__input" value="${e(range?.from ?? "")}" />
        <label class="visually-hidden" for="analyticsTo">To</label><input id="analyticsTo" type="date" name="to" class="form-field__input" value="${e(range?.to ?? "")}" />
      </span>
      <button type="submit" class="btn btn--secondary btn--sm">Show</button>
    </form>
    ${range ? `<p class="analytics-range">${e(range.label)}: ${e(range.from)} to ${e(range.to)} (South African time), compared with ${e(range.previous.from)} to ${e(range.previous.to)}.</p>` : ""}
  `;
}

function tabsNav(active, query) {
  const keep = new URLSearchParams();
  for (const k of ["period", "from", "to"]) if (query?.get(k)) keep.set(k, query.get(k));
  return `
    <nav class="analytics-tabs" aria-label="Analytics sections">
      ${ANALYTICS_TABS.map((t) => {
        const params = new URLSearchParams(keep);
        params.set("tab", t.key);
        return `<a class="analytics-tabs__tab ${t.key === active ? "analytics-tabs__tab--active" : ""}" href="/admin/analytics?${params.toString()}" ${t.key === active ? 'aria-current="page"' : ""}>${e(t.label)}</a>`;
      }).join("")}
    </nav>
  `;
}

export async function renderAdminAnalytics({ query } = {}) {
  tableCount = 0;
  const tab = ANALYTICS_TABS.some((t) => t.key === query?.get("tab")) ? query.get("tab") : "overview";
  const range = { period: query?.get("period") || "last_30_days", from: query?.get("from") || "", to: query?.get("to") || "" };
  try {
    let body;
    let reportRange = null;
    if (tab === "weekly") {
      const { data } = await getWeeklySummary();
      body = renderWeekly(data);
    } else {
      const [report, status] = await Promise.all([getAnalyticsReport(tab, range), tab === "overview" ? getAnalyticsStatus().catch(() => null) : Promise.resolve(null)]);
      const data = report.data;
      reportRange = data.range;
      const renderers = { overview: () => renderOverview(data, status?.data), sales: () => renderSales(data), products: () => renderProducts(data), marketing: () => renderMarketing(data), checkout: () => renderCheckout(data), delivery: () => renderDelivery(data) };
      body = `${tab === "overview" ? ga4Banner(data.ga4) : ""}${renderers[tab]()}`;
    }
    const message = consumePendingAdminMessage();
    return `
      <section class="container admin-page analytics-page" data-analytics-tab="${e(tab)}">
        ${renderAdminNav("analytics")}
        <h1 class="admin-page__title">Analytics</h1>
        ${tabsNav(tab, query)}
        ${tab === "weekly" ? "" : periodForm(reportRange, tab)}
        ${message ? `<div class="form-banner form-banner--success">${e(message)}</div>` : ""}
        ${body}
      </section>
    `;
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return renderAdminRedirecting();
    }
    if (isForbidden(error)) return renderAdminForbidden();
    if (error?.status === 400) {
      return `
        <section class="container admin-page analytics-page">
          ${renderAdminNav("analytics")}
          <h1 class="admin-page__title">Analytics</h1>
          ${tabsNav(tab, query)}
          ${periodForm(null, tab)}
          <div class="form-banner form-banner--error">${e(error.message)}</div>
        </section>
      `;
    }
    return renderAdminConnectionError(isBackendUnavailable(error));
  }
}
