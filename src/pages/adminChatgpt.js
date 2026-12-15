// Milestone 209: ChatGPT connection. ADMIN role only.
// Approve or reject what ChatGPT asked for (each request shows exactly what
// would change, before and after), create and revoke access keys, and read
// the activity log. A new key is shown once and never again.

import { getAgentOverview } from "../js/api/adminAgentApi.js";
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
import { formatDateTime } from "../js/adminFormat.js";
import { escapeHtml } from "../js/search.js";

const e = (v) => escapeHtml(String(v ?? ""));
const when = (v) => (v ? formatDateTime(v) : "Never");

const STATUS_BADGES = {
  PENDING: "admin-badge--warning",
  APPROVED: "admin-badge--success",
  ACTIVE: "admin-badge--success",
  REJECTED: "admin-badge--neutral",
  EXPIRED: "admin-badge--neutral",
  REVOKED: "admin-badge--neutral",
  FAILED: "admin-badge--warning",
  OK: "admin-badge--success",
  DENIED: "admin-badge--warning",
  ERROR: "admin-badge--warning",
};
const badge = (s) => `<span class="admin-badge ${STATUS_BADGES[s] ?? "admin-badge--neutral"}">${e(s)}</span>`;

function changesTable(changes) {
  if (!changes?.length) return "";
  return `<div class="admin-table-wrap"><table class="admin-table chatgpt-changes"><thead><tr><th>What</th><th>Now</th><th>Requested</th></tr></thead><tbody>
    ${changes.map((c) => `<tr><td>${e(c.label)}</td><td>${c.from === null ? '<span class="chatgpt-muted">(new)</span>' : e(c.from)}</td><td><strong>${e(c.to ?? "(empty)")}</strong></td></tr>`).join("")}
  </tbody></table></div>`;
}

function warningsList(warnings) {
  if (!warnings?.length) return "";
  return `<ul class="chatgpt-warnings">${warnings.map((w) => `<li>${e(w)}</li>`).join("")}</ul>`;
}

function pendingSection(requests, typeTitles) {
  const pending = requests.filter((r) => r.status === "PENDING");
  if (!pending.length) return `<p class="admin-empty">Nothing is waiting for your approval.</p>`;
  return pending
    .map(
      (r) => `
      <div class="chatgpt-request" data-agent-request="${e(r.requestId)}">
        <p class="chatgpt-request__type">${e(typeTitles[r.type] ?? r.type)}</p>
        <p><strong>${e(r.summary)}</strong></p>
        ${changesTable(r.changes)}
        ${warningsList(r.warnings)}
        ${
          r.file
            ? `<p><button type="button" class="btn btn--secondary btn--sm" data-action="agent-show-image" data-request-id="${e(r.requestId)}">Show the image (${e(r.file.width)} x ${e(r.file.height)})</button></p><div class="chatgpt-image" data-agent-image-slot="${e(r.requestId)}"></div>`
            : ""
        }
        <p class="chatgpt-muted">Requested by ${e(r.keyName)} on ${e(when(r.createdAt))}. Expires ${e(when(r.expiresAt))} if not decided. Before anything changes, Seasonedz checks that the current values are still the ones shown under "Now".</p>
        <div class="chatgpt-actions">
          <button type="button" class="btn btn--primary btn--sm" data-action="agent-approve" data-request-id="${e(r.requestId)}" data-summary="${e(r.summary)}">Approve</button>
          <button type="button" class="btn btn--secondary btn--sm" data-action="agent-reject" data-request-id="${e(r.requestId)}">Reject</button>
        </div>
      </div>`
    )
    .join("");
}

function resultLink(r) {
  const result = r.result ?? {};
  if (result.code) return `<a href="/admin/coupons">Coupon ${e(result.code)}</a>`;
  if (result.productId) return `<a href="/admin/products/${encodeURIComponent(result.productId)}/edit">Open product</a>`;
  if (result.bundleProductId) return `<a href="/admin/products/${encodeURIComponent(result.bundleProductId)}/edit">Open bundle</a>`;
  if (result.campaignBriefId) return `<a href="/admin/content-studio/campaign-briefs/${encodeURIComponent(result.campaignBriefId)}">Open brief</a>`;
  if (Array.isArray(result.updated)) return `${e(result.updated.length)} updated`;
  if (result.categoryId) return "Category saved";
  return "";
}

function keysSection(keys, permissions) {
  return `
    <form class="admin-product-form chatgpt-key-form" data-agent-key-form novalidate>
      <div class="admin-product-form__row">
        <div class="form-field"><label class="form-field__label" for="agentKeyName">Key name</label><input class="form-field__input" id="agentKeyName" name="name" maxlength="60" value="ChatGPT Sites plugin" /></div>
        <div class="form-field"><label class="form-field__label" for="agentKeyExpiry">Expires after</label>
          <select class="form-field__input" id="agentKeyExpiry" name="expiresInDays"><option value="30">30 days</option><option value="90" selected>90 days</option><option value="180">180 days</option><option value="365">1 year</option></select></div>
      </div>
      <fieldset class="form-field"><legend class="form-field__label">Permissions</legend>
        ${Object.entries(permissions).map(([scope, label]) => `<label class="chatgpt-scope"><input type="checkbox" name="scopes" value="${e(scope)}" checked /> ${e(label)} <code>${e(scope)}</code></label>`).join("")}
      </fieldset>
      <div class="form-banner form-banner--error" data-agent-key-banner hidden></div>
      <button type="submit" class="btn btn--primary btn--sm">Create access key</button>
    </form>
    <div data-agent-new-key hidden></div>
    ${
      keys.length
        ? `<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Name</th><th>Ends in</th><th>Permissions</th><th>Status</th><th>Last used</th><th>Expires</th><th></th></tr></thead><tbody>
          ${keys
            .map(
              (k) => `<tr><td>${e(k.name)}</td><td><code>...${e(k.keyEnding)}</code></td><td>${k.scopes.map((s) => `<code>${e(s)}</code>`).join(" ")}</td><td>${badge(k.status)}</td><td>${e(when(k.lastUsedAt))}</td><td>${e(when(k.expiresAt))}</td>
              <td>${k.status === "ACTIVE" ? `<button type="button" class="btn btn--secondary btn--sm" data-action="agent-revoke" data-key-id="${e(k.id)}" data-key-name="${e(k.name)}">Revoke</button>` : ""}</td></tr>`
            )
            .join("")}
        </tbody></table></div>`
        : `<p class="admin-empty">No access keys yet.</p>`
    }
  `;
}

function historySection(requests) {
  const done = requests.filter((r) => r.status !== "PENDING");
  if (!done.length) return `<p class="admin-empty">No decided requests yet.</p>`;
  return `<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Requested</th><th>Request</th><th>Status</th><th>Result</th><th>Decided by</th></tr></thead><tbody>
    ${done
      .map(
        (r) => `<tr><td>${e(when(r.createdAt))}</td><td>${e(r.summary)}</td><td>${badge(r.status)}</td><td>${r.status === "APPROVED" ? resultLink(r) : e(r.reason ?? "")}</td><td>${e(r.decidedByAdminEmail ?? "")}</td></tr>`
      )
      .join("")}
  </tbody></table></div>`;
}

function auditSection(audit) {
  if (!audit.length) return `<p class="admin-empty">No activity yet.</p>`;
  return `<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Time</th><th>Who</th><th>Action</th><th>Result</th><th>Target</th><th>From</th></tr></thead><tbody>
    ${audit.map((a) => `<tr><td>${e(when(a.at))}</td><td>${e(a.actor)}</td><td>${e(a.action)}</td><td>${badge(a.outcome)}</td><td>${e(a.target ?? "")}</td><td>${e(a.ipAddress ?? "")}</td></tr>`).join("")}
  </tbody></table></div>`;
}

export async function renderAdminChatgpt() {
  try {
    const { data } = await getAgentOverview();
    const message = consumePendingAdminMessage();
    const limits = data.couponLimits;
    const other = data.limits ?? {};
    const typeTitles = Object.fromEntries((data.requestTypes ?? []).map((t) => [t.type, t.title]));
    return `
      <section class="container admin-page chatgpt-page">
        ${renderAdminNav("chatgpt")}
        <h1 class="admin-page__title">ChatGPT</h1>
        <p class="admin-page__subtitle">ChatGPT can read products, orders (without customer contact details), reports, coupons and campaign briefs, and ask for changes. Nothing changes in the store until you approve it here.</p>
        ${message ? `<div class="form-banner form-banner--success">${e(message)}</div>` : ""}
        <div class="form-banner form-banner--error" data-agent-banner hidden></div>

        <h2 class="admin-section-title">Waiting for your approval</h2>
        ${pendingSection(data.requests, typeTitles)}

        <h2 class="admin-section-title">Access keys</h2>
        <p class="admin-page__subtitle">A key lets the ChatGPT plugin reach Seasonedz. Put it only in the plugin's secret settings, never in a chat. Revoking it stops access immediately.</p>
        ${keysSection(data.keys, data.permissions)}

        <h2 class="admin-section-title">Recent requests</h2>
        ${historySection(data.requests)}

        <h2 class="admin-section-title">Activity log</h2>
        ${auditSection(data.audit)}

        <p class="chatgpt-muted">Limits for coupons requested through ChatGPT: at most ${limits.maxPercentage}% or R${limits.maxFixedAmount} off, an expiry within ${limits.maxValidityDays} days, at most ${limits.maxTotalUses} uses and ${limits.maxUsesPerCustomer} per customer. Larger discounts are created in Coupons directly.</p>
        <p class="chatgpt-muted">Other limits: a selling price can at most halve or double per request and never drop to or below cost; stock counts up to ${e(other.maxStock ?? 10000)}; at most ${e(other.maxLinesPerRequest ?? 20)} products per price or stock request. New products are always created as hidden drafts. ChatGPT can never refund, confirm payments, book couriers, change delivery fees, manage administrators, see customer contact details or delete anything.</p>
      </section>
    `;
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return renderAdminRedirecting();
    }
    if (isForbidden(error)) return renderAdminForbidden();
    return renderAdminConnectionError(isBackendUnavailable(error));
  }
}
